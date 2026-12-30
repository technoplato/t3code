import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProviderRouting from "../provider/ProviderRoutingService.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@t3tools/shared/observability";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

// A run that ends or a message that queues can leave a queue waiting on a spent login.
const affectsLimitedQueue = (event: OrchestrationV2DomainEvent) =>
  event.type === "run.created" ||
  (event.type === "run.updated" &&
    (event.payload.status === "queued" || event.payload.completedAt !== null));

/** Paused threads one login takes per sweep, so a refusal can stop the rest from piling on. */
const STARTS_PER_LOGIN = 2;

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const routing = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderRouting.ProviderRoutingService),
  );
  const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const due = DueHint.make();
  let queuesDue = true;
  let queuesWait = false;
  let queuesWakeAt = Infinity;
  let threadsWait = false;
  const poolChanged = Effect.suspend(() => {
    if (!queuesWait && !threadsWait) return Effect.void;
    queuesDue = true;
    return due.invalidate;
  });
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) => {
      if (affectsLimitedQueue(event)) queuesDue = true;
      return affectsLimitRecovery(event) ? due.invalidate : Effect.void;
    }),
  );
  yield* forkParked(
    Stream.runForEach(settings.streamChanges, () => {
      queuesDue = true;
      return due.invalidate;
    }),
  );
  // Quota readings, added accounts and cleared cooldowns can open a login before any reset.
  if (routing !== undefined) {
    yield* forkParked(Stream.runForEach(routing.streamChanges, () => poolChanged));
    if (Option.isSome(registry)) {
      yield* forkParked(Stream.runForEach(registry.value.streamChanges, () => poolChanged));
    }
  }
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
      includePendingResumes: routing !== undefined,
    });
    let acted = false;
    let poolWakeAt = Infinity;
    threadsWait = false;
    const starts = new Map<ProviderInstanceId, number>();
    const claimLogin = (instanceId: ProviderInstanceId) => {
      acted = true;
      const taken = starts.get(instanceId) ?? 0;
      if (taken >= STARTS_PER_LOGIN) return false;
      starts.set(instanceId, taken + 1);
      return true;
    };
    for (const thread of candidates) {
      const pool =
        routing !== undefined && thread.limitRecovery?.autoResume === true
          ? yield* routing.pooledLoginAvailability(thread)
          : null;
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
        pool?.ready,
      );
      if (command === null) {
        threadsWait ||= pool !== null;
        if (pool?.ready === false)
          poolWakeAt = Math.min(poolWakeAt, pool.availableAtMs ?? Infinity);
        continue;
      }
      if (
        command.type === "message.dispatch" &&
        !claimLogin(pool?.instanceId ?? thread.providerInstanceId)
      ) {
        continue;
      }
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    if (routing !== undefined && (queuesDue || nowMs >= queuesWakeAt)) {
      queuesDue = false;
      queuesWait = false;
      queuesWakeAt = Infinity;
      for (const threadId of yield* projections.getRecoveryThreadIds("queued-runs")) {
        yield* orchestrator
          .resumeLimitedQueue(threadId, {
            claimLogin: (instanceId) => {
              const claimed = claimLogin(instanceId);
              if (!claimed) queuesDue = true;
              return claimed;
            },
            onWait: (availableAtMs) => {
              queuesWait = true;
              queuesWakeAt = Math.min(queuesWakeAt, availableAtMs ?? Infinity);
            },
          })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.limit-recovery.queue-failed", {
                threadId,
                cause,
              }),
            ),
          );
      }
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, Math.min(wakeAt ?? Infinity, poolWakeAt, queuesWakeAt), nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
