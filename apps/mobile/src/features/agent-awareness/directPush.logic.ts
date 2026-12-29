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

/**
 * Direct Push defaults to quiet completions ("Only when a thread needs you" ON) when the user
 * has not saved an explicit choice, while honoring an explicit `false` opt-in.
 */
export function resolveDirectPushOnlyWhenNeeded(
  notificationsOnlyWhenNeeded: boolean | undefined,
): boolean {
  return notificationsOnlyWhenNeeded ?? true;
}

export interface DirectPushRefreshOptions {
  readonly promptIfUndetermined?: boolean;
  readonly force?: boolean;
}

/**
 * Serializes Direct Push refreshes into a single-flight loop so concurrent triggers coalesce
 * into at most one trailing re-run that reads the latest confirmed preference and never races
 * out-of-order POSTs onto the server.
 */
export function createSerializedDirectPushRefresher<T>(
  run: (options: DirectPushRefreshOptions) => Promise<T>,
): (options?: DirectPushRefreshOptions) => Promise<T> {
  let inFlight: Promise<T> | null = null;
  let rerunRequested = false;
  let pendingPrompt = false;
  let pendingForce = false;

  const execute = async (initial: DirectPushRefreshOptions): Promise<T> => {
    let next = initial;
    for (;;) {
      const result = await run(next);
      if (!rerunRequested) {
        return result;
      }
      next = {
        promptIfUndetermined: pendingPrompt,
        force: pendingForce,
      };
      rerunRequested = false;
      pendingPrompt = false;
      pendingForce = false;
    }
  };

  return (options?: DirectPushRefreshOptions): Promise<T> => {
    const normalized: DirectPushRefreshOptions = {
      promptIfUndetermined: options?.promptIfUndetermined === true,
      force: options?.force === true,
    };
    if (inFlight !== null) {
      rerunRequested = true;
      pendingPrompt = pendingPrompt || normalized.promptIfUndetermined === true;
      pendingForce = pendingForce || normalized.force === true;
      return inFlight;
    }
    const promise = execute(normalized).finally(() => {
      if (inFlight === promise) {
        inFlight = null;
      }
    });
    inFlight = promise;
    return promise;
  };
}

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
