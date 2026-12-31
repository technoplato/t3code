import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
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

/** Restarts one login has under way at a time, so a refusal stops the rest from piling on. */
const STARTS_PER_LOGIN = 2;
/** Frees a login whose restarted thread shows no sign of life. */
const START_EXPIRY_MS = 2 * 60_000;
const RETRY_MS = 60_000;
const MAX_RETRY_MS = 30 * 60_000;

interface LoginStart {
  readonly instanceId: ProviderInstanceId;
  readonly failedRunId: RunId | null;
  readonly expiresAtMs: number;
}

interface FailedStart {
  readonly runId: RunId | null;
  readonly early: boolean;
  readonly count: number;
  readonly atMs: number;
  readonly retryAtMs: number;
}

/** Whether a restarted thread is shown to be working, or ended. */
const settlesStart = (event: OrchestrationV2DomainEvent, start: LoginStart) => {
  switch (event.type) {
    case "turn-item.updated":
      return (
        event.payload.runId !== start.failedRunId &&
        event.payload.type !== "user_message" &&
        event.payload.type !== "error"
      );
    case "run.updated":
      return event.payload.id !== start.failedRunId && event.payload.completedAt !== null;
    case "runtime-request.updated":
    case "thread.archived":
    case "thread.deleted":
      return true;
    default:
      return false;
  }
};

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
  const starts = new Map<ThreadId, LoginStart>();
  const failures = new Map<ThreadId, FailedStart>();
  let queuesDue = true;
  let queuesWait = false;
  let queuesWakeAt = Infinity;
  let watchesPool = true;
  const poolChanged = Effect.suspend(() => {
    if (!watchesPool) return Effect.void;
    queuesDue = true;
    return due.invalidate;
  });
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) => {
      if (affectsLimitedQueue(event)) queuesDue = true;
      const start = starts.get(event.threadId);
      if (start !== undefined && settlesStart(event, start)) {
        starts.delete(event.threadId);
        queuesDue = true;
        return due.invalidate;
      }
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
    const changes: ReadonlyArray<Stream.Stream<unknown>> = [
      routing.streamChanges,
      ...(Option.isSome(registry) ? [registry.value.streamChanges] : []),
    ];
    yield* forkParked(
      Effect.gen(function* () {
        for (const stream of changes) {
          yield* Effect.forkScoped(
            Stream.runForEach(stream, () => poolChanged),
            { startImmediately: true },
          );
        }
        // A sweep may have run before these listened, and missed a change.
        yield* poolChanged;
        return yield* Effect.never;
      }).pipe(Effect.scoped),
    );
  }
  const claimLogin = (
    threadId: ThreadId,
    instanceId: ProviderInstanceId,
    failedRunId: RunId | null,
    nowMs: number,
  ) => {
    const others = [...starts].filter(
      ([id, start]) => id !== threadId && start.instanceId === instanceId,
    );
    if (others.length >= STARTS_PER_LOGIN) return false;
    starts.set(threadId, { instanceId, failedRunId, expiresAtMs: nowMs + START_EXPIRY_MS });
    return true;
  };
  const startFailed = (threadId: ThreadId, runId: RunId | null, early: boolean, nowMs: number) => {
    starts.delete(threadId);
    const previous = failures.get(threadId);
    const count = previous?.runId === runId && previous.early === early ? previous.count + 1 : 1;
    failures.set(threadId, {
      runId,
      early,
      count,
      atMs: nowMs,
      retryAtMs: nowMs + Math.min(RETRY_MS * 2 ** (count - 1), MAX_RETRY_MS),
    });
  };
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    watchesPool = true;
    for (const [threadId, start] of starts) {
      if (start.expiresAtMs <= nowMs) starts.delete(threadId);
    }
    const preferences = yield* settings.getSettings;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
      includePendingResumes: routing !== undefined,
    });
    const candidateIds = new Set(candidates.map((thread) => thread.id));
    let acted = false;
    let loginsFull = false;
    let threadsWait = false;
    let threadsWakeAt = Infinity;
    for (const thread of candidates) {
      const pool =
        routing !== undefined && thread.limitRecovery?.autoResume === true
          ? yield* routing.pooledLoginAvailability(thread)
          : null;
      const failure = failures.get(thread.id);
      const retryId = failure?.runId === thread.latestRunId ? failure.atMs : undefined;
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
        { pool, retryId },
      );
      if (command === null) {
        threadsWait ||= pool !== null;
        for (const wakeAt of [pool?.availableAtMs, pool?.ownHeldUntilMs]) {
          if (wakeAt != null && wakeAt > nowMs) threadsWakeAt = Math.min(threadsWakeAt, wakeAt);
        }
        continue;
      }
      const early = command.type === "message.dispatch" && command.usageLimitPoolReady === true;
      if (command.type === "message.dispatch") {
        // The restart at the reset does not wait out a failed early one.
        if (retryId !== undefined && failure!.early === early && failure!.retryAtMs > nowMs) {
          threadsWait = true;
          threadsWakeAt = Math.min(threadsWakeAt, failure!.retryAtMs);
          continue;
        }
        const instanceId = command.modelSelection?.instanceId ?? thread.providerInstanceId;
        if (!claimLogin(thread.id, instanceId, thread.latestRunId, nowMs)) {
          loginsFull = true;
          continue;
        }
      }
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
          return;
        }
        const { storedEvents } = yield* threads.dispatch(command);
        failures.delete(thread.id);
        // Accepted without a run: the thread changed first, so the login is free again.
        if (!storedEvents.some(({ event }) => event.type === "run.created")) {
          starts.delete(thread.id);
        }
      }).pipe(
        Effect.catchCause((cause) => {
          if (command.type === "message.dispatch") {
            startFailed(thread.id, thread.latestRunId, early, nowMs);
          }
          return Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          });
        }),
      );
    }
    for (const threadId of failures.keys()) {
      if (!candidateIds.has(threadId)) failures.delete(threadId);
    }
    if (routing !== undefined && (queuesDue || nowMs >= queuesWakeAt)) {
      queuesDue = false;
      queuesWait = false;
      queuesWakeAt = Infinity;
      for (const threadId of yield* projections.getRecoveryThreadIds("queued-runs")) {
        let claimed = false;
        yield* orchestrator
          .resumeLimitedQueue(threadId, {
            claimLogin: (instanceId) => {
              claimed = claimLogin(threadId, instanceId, null, nowMs);
              if (claimed) acted = true;
              else {
                loginsFull = true;
                queuesDue = true;
              }
              return claimed;
            },
            onWait: (availableAtMs) => {
              queuesWait = true;
              queuesWakeAt = Math.min(queuesWakeAt, availableAtMs ?? Infinity);
            },
          })
          .pipe(
            Effect.catchCause((cause) => {
              if (claimed) starts.delete(threadId);
              return Effect.logWarning("orchestration-v2.limit-recovery.queue-failed", {
                threadId,
                cause,
              });
            }),
          );
      }
    }
    watchesPool = threadsWait || queuesWait || loginsFull;
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    const startsWakeAt = loginsFull
      ? Math.min(...[...starts.values()].map((start) => start.expiresAtMs))
      : Infinity;
    yield* due.record(
      readVersion,
      Math.min(wakeAt ?? Infinity, threadsWakeAt, startsWakeAt, queuesWakeAt),
      nowMs,
    );
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
