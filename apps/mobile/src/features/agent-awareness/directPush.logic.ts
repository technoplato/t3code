import { deriveUnreadNotificationFromShell } from "@t3tools/client-runtime/state/unread-notifications";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DirectPushPlatform } from "@t3tools/contracts/directPush";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

const BADGE_ENVIRONMENT_ID = EnvironmentId.make("badge");

function toEpochMs(value: DateTime.Utc | null | undefined): number | null {
  return value == null ? null : DateTime.toEpochMillis(value);
}

/**
 * True when a thread currently needs user attention or has an unread completed/failed run,
 * used to reconcile the Apple icon badge count across all connected environments.
 */
export function isThreadUnreadForBadge(shell: OrchestrationV2ThreadShell): boolean {
  return deriveUnreadNotificationFromShell({ environmentId: BADGE_ENVIRONMENT_ID, shell }) !== null;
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
