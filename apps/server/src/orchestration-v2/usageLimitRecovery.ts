import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ServerCommand,
  OrchestrationV2LimitRecovery,
} from "@t3tools/contracts/orchestrationV2";
import {
  limitedThreadResumeAtMs,
  type PooledLoginAvailability,
} from "@t3tools/shared/modelRouting";
import * as DateTime from "effect/DateTime";
import type * as ProjectionStore from "./ProjectionStore.ts";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;

/** The user moved the thread to another model, so its paused work is no longer the server's to restart. */
export const limitRecoveryLeftModel = (recovery: OrchestrationV2LimitRecovery, model: string) =>
  recovery.model !== undefined && recovery.model !== model;

/** A snooze the recovery set ends with the limit; one the user chose still holds the thread. */
export function limitRecoverySnoozed(
  recovery: OrchestrationV2LimitRecovery,
  snoozedUntil: DateTime.Utc | null | undefined,
  nowMs: number,
  early: boolean,
): boolean {
  if (snoozedUntil == null) return false;
  const untilMs = DateTime.toEpochMillis(snoozedUntil);
  const ownSnooze = recovery.snooze === true && untilMs === Date.parse(recovery.resetAt);
  return untilMs > nowMs && !(early && ownSnooze);
}

export function limitRecoveryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
  options: {
    readonly pool?: PooledLoginAvailability | null;
    /** Set after a failed restart: a rejected command id stays rejected. */
    readonly retryId?: number | undefined;
  } = {},
): OrchestrationV2ServerCommand | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <=
      DateTime.toEpochMillis(
        thread.latestRunCompletedAt ?? thread.latestRunRequestedAt ?? thread.updatedAt,
      )
  )
    return null;
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    // A per-thread resume of the run a refused continuation retries still applies.
    const resumes =
      autoResume ||
      (recovery?.autoResume === true && recovery.runId === thread.refusedContinuationOfRunId);
    if (!resumes && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume: resumes,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  const { pool = null, retryId } = options;
  const early = resetMs > nowMs;
  const refused = thread.refusedContinuationOfRunId !== undefined;
  if (
    nowMs < limitedThreadResumeAtMs(resetMs, pool, refused) ||
    !recovery.autoResume ||
    limitRecoveryLeftModel(recovery, thread.modelSelection.model) ||
    limitRecoverySnoozed(recovery, thread.snoozedUntil, nowMs, early)
  )
    return null;
  // An early restart that is refused must not use up the id of the one at the reset.
  const deliveryIdentity = [
    ...(early ? ["early"] : []),
    identity,
    recovery.requestId ?? "legacy",
    ...(retryId === undefined ? [] : [retryId]),
  ].join(":");
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-resume:${deliveryIdentity}`),
    messageId: MessageId.make(`limit-resume:${deliveryIdentity}`),
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(early ? { usageLimitPoolReady: true as const } : {}),
    ...(pool === null
      ? {}
      : {
          modelSelection: {
            ...thread.modelSelection,
            instanceId: pool.ready ? pool.instanceId : thread.modelSelection.instanceId,
          },
          loginRouted: true as const,
        }),
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}
