import type { DirectPushPlatform } from "@t3tools/contracts/directPush";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

function toEpochMs(value: DateTime.Utc | null | undefined): number | null {
  return value == null ? null : DateTime.toEpochMillis(value);
}

/**
 * True when a thread currently needs user attention or has an unread completed/failed run,
 * used to reconcile the Apple icon badge count across all connected environments.
 */
export function isThreadUnreadForBadge(shell: OrchestrationV2ThreadShell): boolean {
  if (
    shell.archivedAt !== null ||
    shell.deletedAt !== null ||
    shell.settledOverride === "settled" ||
    shell.lineage.relationshipToParent === "subagent"
  ) {
    return false;
  }
  if (shell.pendingRuntimeRequest !== null) return true;
  if (shell.hasActionableProposedPlan && shell.status !== "running") return true;
  if (
    (shell.status === "completed" || shell.status === "failed") &&
    shell.latestRunStopRequested !== true
  ) {
    const completedAtMs = toEpochMs(shell.latestRunCompletedAt);
    if (completedAtMs === null) return false;
    const lastVisitedAtMs = toEpochMs(shell.lastVisitedAt);
    return lastVisitedAtMs === null || lastVisitedAtMs < completedAtMs;
  }
  return false;
}

/**
 * True when a thread's delivered notifications on this device should be cleaned up
 * (read on any device, archived, deleted, settled, or actively running again).
 */
export function shouldClearLocalThreadNotification(shell: OrchestrationV2ThreadShell): boolean {
  if (
    shell.archivedAt !== null ||
    shell.deletedAt !== null ||
    shell.settledOverride === "settled"
  ) {
    return true;
  }
  if (shell.pendingRuntimeRequest !== null) return false;
  if (shell.status === "running" || shell.status === "preparing" || shell.status === "starting") {
    return true;
  }
  const completedAtMs = toEpochMs(shell.latestRunCompletedAt);
  const lastVisitedAtMs = toEpochMs(shell.lastVisitedAt);
  return completedAtMs !== null && lastVisitedAtMs !== null && lastVisitedAtMs >= completedAtMs;
}

export function resolveAppleDirectPushPlatform(input: {
  readonly isVision: boolean;
  readonly isPad: boolean;
}): DirectPushPlatform {
  if (input.isVision) return "visionos";
  if (input.isPad) return "ipados";
  return "ios";
}
