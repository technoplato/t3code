import {
  CommandId,
  MessageId,
  type OrchestrationV2ProviderFailure,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { resolveInstanceRoutingTier } from "@t3tools/shared/modelRouting";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderRouting from "../provider/ProviderRoutingService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const MAX_CONSECUTIVE_FAILOVERS = 8;

function classifyFailoverReason(
  failure: OrchestrationV2ProviderFailure,
  tier: "credits" | "subscription" | "excluded",
): "usage_limit" | "credit_exhausted" | "model_unsupported" | null {
  if (failure.code === "credit_balance_exhausted") {
    return "credit_exhausted";
  }
  if (failure.class === "usage_limit") {
    return tier === "credits" ? "credit_exhausted" : "usage_limit";
  }
  if (failure.code === "model_unsupported" && tier === "credits") {
    return "model_unsupported";
  }
  return null;
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const routingOption = yield* Effect.serviceOption(ProviderRouting.ProviderRoutingService);
    if (Option.isNone(routingOption)) return;
    const routing = routingOption.value;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const settingsService = yield* ServerSettings.ServerSettingsService;

    const handleFailedRun = Effect.fn("ProviderFailoverWorker.handleFailedRun")(function* (
      threadId: Parameters<typeof orchestrator.getThreadRecords>[0],
      runId: string,
    ) {
      const settings = yield* settingsService.getSettings.pipe(
        Effect.orElseSucceed(() => undefined),
      );
      if (!settings?.modelRouting.enabled || !settings.modelRouting.autoFailoverOnLimit) {
        return;
      }

      const projection = yield* orchestrator
        .getThreadRecords(threadId, ["runs", "turnItems", "runtimeRequests"])
        .pipe(Effect.orElseSucceed(() => undefined));
      if (!projection) return;

      const { thread, runs, turnItems, runtimeRequests } = projection;
      if (
        thread.archivedAt !== null ||
        thread.deletedAt !== null ||
        thread.settledOverride === "settled"
      ) {
        return;
      }
      if (runtimeRequests.some((request) => request.status === "pending")) {
        return;
      }

      const sortedRuns = runs.toSorted((left, right) => left.ordinal - right.ordinal);
      const latestRun = sortedRuns.at(-1);
      if (!latestRun || latestRun.id !== runId || latestRun.status !== "failed") {
        return;
      }

      const errorItems = turnItems.filter(
        (item) => item.runId === latestRun.id && item.type === "error",
      );
      const latestError = errorItems.at(-1);
      if (!latestError || latestError.type !== "error") return;

      const failedInstanceId = latestRun.providerInstanceId;
      const tier = resolveInstanceRoutingTier(
        failedInstanceId,
        settings.providerInstances[failedInstanceId],
        undefined,
        settings.modelRouting,
      );
      const reason = classifyFailoverReason(latestError.failure, tier);
      if (reason === null) return;

      yield* routing.recordLimitHit({
        instanceId: failedInstanceId,
        model: latestRun.modelSelection.model,
        resetAt: latestError.failure.resetAt ?? null,
        reason,
      });

      const triedInstances = new Set<ProviderInstanceId>([failedInstanceId]);
      let consecutiveFailures = 0;
      for (let index = sortedRuns.length - 1; index >= 0; index -= 1) {
        const candidate = sortedRuns[index]!;
        if (candidate.status !== "failed") break;
        consecutiveFailures += 1;
        triedInstances.add(candidate.providerInstanceId);
      }
      if (consecutiveFailures > MAX_CONSECUTIVE_FAILOVERS) {
        return;
      }

      const resolved = yield* routing.resolveModelSelection({
        modelSelection: latestRun.modelSelection,
        projectId: thread.projectId,
        excludeInstanceIds: triedInstances,
      });
      if (
        !resolved.choice ||
        resolved.choice.reason === "fallback" ||
        resolved.choice.instanceId === failedInstanceId
      ) {
        return;
      }

      const identity = `${thread.id}:${latestRun.id}:${resolved.choice.instanceId}`;
      yield* threads
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`routing-failover:${identity}`),
          messageId: MessageId.make(`routing-failover:${identity}`),
          threadId: thread.id,
          modelSelection: resolved.modelSelection,
          text: "Continue where you left off.",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.provider-failover.dispatch-failed", {
              threadId: thread.id,
              runId: latestRun.id,
              fromInstanceId: failedInstanceId,
              toInstanceId: resolved.choice?.instanceId,
              cause,
            }),
          ),
        );
    });

    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
        if (event.type !== "run.updated" || event.payload.status !== "failed") {
          return Effect.void;
        }
        return handleFailedRun(event.threadId, event.payload.id).pipe(
          Effect.ignoreCause({ log: true }),
        );
      }),
    );
  }),
);
