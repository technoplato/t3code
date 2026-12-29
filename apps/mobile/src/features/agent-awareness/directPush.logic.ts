import { resolveThreadAlertKinds } from "@t3tools/client-runtime/state/thread-alert-kinds";
import { deriveUnreadNotificationFromShell } from "@t3tools/client-runtime/state/unread-notifications";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  DirectPushApsEnvironment,
  DirectPushPlatform,
  DirectPushRegisterDeviceRequest,
} from "@t3tools/contracts/directPush";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

export const DIRECT_PUSH_PREFERENCES_VERSION = 2;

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

export function buildDirectPushRegisterDeviceRequest(input: {
  readonly deviceId: string;
  readonly label: string;
  readonly platform: DirectPushPlatform;
  readonly bundleId: string;
  readonly apsEnvironment: DirectPushApsEnvironment;
  readonly pushToken: string;
  readonly notificationsEnabled: boolean;
  readonly liveActivitiesEnabled: boolean;
  readonly liveActivityPushToStartToken: string | null;
  readonly notificationsOnlyWhenNeeded: boolean;
}): DirectPushRegisterDeviceRequest {
  return {
    deviceId: input.deviceId,
    label: input.label,
    platform: input.platform,
    bundleId: input.bundleId,
    apsEnvironment: input.apsEnvironment,
    pushToken: input.pushToken,
    notificationsEnabled: input.notificationsEnabled,
    liveActivitiesEnabled: input.liveActivitiesEnabled,
    liveActivityPushToStartToken: input.liveActivityPushToStartToken,
    preferencesVersion: DIRECT_PUSH_PREFERENCES_VERSION,
    ...resolveThreadAlertKinds(input.notificationsOnlyWhenNeeded),
  };
}
