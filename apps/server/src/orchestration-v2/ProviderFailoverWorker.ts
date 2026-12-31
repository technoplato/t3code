import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderFailure } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { resolveInstanceRoutingTier } from "@t3tools/shared/modelRouting";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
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
const BROKEN_SESSION_RECOVERY_CODES = new Set(["INVALID_MEDIA", "INVALID_THINKING_SIGNATURE"]);

function brokenSessionRecoveryPrompt(code: string): string {
  if (code === "INVALID_MEDIA") {
    return "Continue where you left off. Note: a binary file or media item in the previous provider session was unreadable or encrypted and rejected by the model, so inspect binary documents with text or CLI extraction tools instead of loading them directly.";
  }
  return "Continue where you left off.";
}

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
      if (!settings?.modelRouting.autoFailoverOnLimit) {
        return;
      }

      const projection = yield* orchestrator
        .getThreadRecords(threadId, ["runs", "turnItems", "runtimeRequests", "providerThreads"])
        .pipe(Effect.orElseSucceed(() => undefined));
      if (!projection) return;

      const { thread, runs, turnItems, runtimeRequests, providerThreads } = projection;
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

      const failureCode = latestError.failure.code;
      if (failureCode !== null && BROKEN_SESSION_RECOVERY_CODES.has(failureCode)) {
        const providerThread =
          latestRun.providerThreadId === null
            ? undefined
            : providerThreads.find((candidate) => candidate.id === latestRun.providerThreadId);
        const alreadyRecovery = String(latestRun.userMessageId).startsWith("session-recovery:");
        const previousRun = sortedRuns.at(-2);
        const previousRunAlsoBroken =
          previousRun !== undefined &&
          previousRun.status === "failed" &&
          turnItems.some(
            (item) =>
              item.runId === previousRun.id &&
              item.type === "error" &&
              item.failure.code !== null &&
              BROKEN_SESSION_RECOVERY_CODES.has(item.failure.code),
          );
        const latestUserMessage = turnItems.find(
          (item) => item.runId === latestRun.id && item.type === "user_message",
        );
        const userSentAttachments =
          latestUserMessage?.type === "user_message" && latestUserMessage.attachments.length > 0;
        if (
          providerThread?.status === "error" &&
          !alreadyRecovery &&
          !previousRunAlsoBroken &&
          !userSentAttachments
        ) {
          const identity = `${thread.id}:${latestRun.id}`;
          yield* threads
            .dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`session-recovery:${identity}`),
              messageId: MessageId.make(`session-recovery:${identity}`),
              threadId: thread.id,
              modelSelection: latestRun.modelSelection,
              text: brokenSessionRecoveryPrompt(failureCode),
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "agent",
              creationSource: "server",
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.broken-session-recovery.dispatch-failed", {
                  threadId: thread.id,
                  runId: latestRun.id,
                  code: failureCode,
                  cause,
                }),
              ),
            );
        }
        return;
      }

      if (!settings.modelRouting.enabled) {
        return;
      }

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
        modelScoped: latestError.failure.limitWindow?.modelScoped,
      });

      const triedInstances = new Set<ProviderInstanceId>([failedInstanceId]);
      let consecutiveFailures = 0;
      let unattended = false;
      for (let index = sortedRuns.length - 1; index >= 0; index -= 1) {
        const candidate = sortedRuns[index]!;
        if (candidate.status !== "failed") break;
        consecutiveFailures += 1;
        triedInstances.add(candidate.providerInstanceId);
        unattended ||= candidate.usageLimitContinuationOfRunId !== undefined;
      }
      if (consecutiveFailures > MAX_CONSECUTIVE_FAILOVERS) {
        return;
      }

      const resolved = yield* routing.resolveModelSelection({
        modelSelection: latestRun.modelSelection,
        projectId: thread.projectId,
        excludeInstanceIds: triedInstances,
        unattended,
      });
      if (
        !resolved.choice ||
        resolved.choice.reason === "fallback" ||
        resolved.choice.instanceId === failedInstanceId
      ) {
        return;
      }

      // Checking credit can take a while, and usage-limit recovery may have continued the run.
      const current = yield* orchestrator
        .getThreadRecords(threadId, ["runs"])
        .pipe(Effect.orElseSucceed(() => undefined));
      if (current === undefined || latestExecutedRun(current.runs)?.id !== latestRun.id) return;

      const identity = `${thread.id}:${latestRun.id}:${resolved.choice.instanceId}`;
      yield* threads
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`routing-failover:${identity}`),
          messageId: MessageId.make(`routing-failover:${identity}`),
          threadId: thread.id,
          modelSelection: resolved.modelSelection,
          failoverOfRunId: latestRun.id,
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
