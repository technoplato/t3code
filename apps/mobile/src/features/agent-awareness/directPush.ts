import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DirectPushRegisterDeviceRequest } from "@t3tools/contracts/directPush";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { createEnvironmentCommand } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { AppState, Platform } from "react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import { runtime } from "../../lib/runtime";
import { isRunningOnVision } from "../../native/vision";
import * as MobilePreferences from "../../persistence/mobile-preferences";
import * as MobileStorage from "../../persistence/mobile-storage";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { environmentShell } from "../../state/shell";
import {
  clearAppleThreadNotifications,
  getAppleApsEnvironment,
  getCachedApplePushToken,
  syncAppleBadgeCount,
} from "./applePushNative";
import { supportsAgentAwarenessPush } from "./capabilities";
import {
  getDirectAppleLiveActivitiesEnabled,
  getDirectApplePushToStartToken,
  installDirectAppleLiveActivities,
} from "./directLiveActivity";
import {
  buildDirectPushRegisterDeviceRequest,
  isThreadUnreadForBadge,
  resolveAppleDirectPushPlatform,
  shouldClearLocalThreadNotification,
} from "./directPush.logic";
import { requestAgentNotificationPermission } from "./notificationPermissions";
import { resolveApsEnvironment } from "./registrationPayload";

export interface DirectApplePushState {
  readonly supported: boolean;
  readonly permissionGranted: boolean;
  readonly hasPushToken: boolean;
  readonly registeredEnvironmentCount: number;
  readonly apnsConfiguredOnAnyServer: boolean;
}

const registerDirectPushCommand = createEnvironmentCommand(connectionAtomRuntime, {
  label: "directPush.registerDevice",
  execute: (payload: DirectPushRegisterDeviceRequest) =>
    executeConnectedEnvironmentHttpRequest({
      group: "directPush",
      method: "POST",
      url: (urls) => urls.registerDevice(),
      timeoutMs: 10_000,
      request: ({ client, headers }) => client.registerDevice({ headers, payload }),
    }),
});

let currentState: DirectApplePushState = {
  supported: Platform.OS === "ios" && supportsAgentAwarenessPush(),
  permissionGranted: false,
  hasPushToken: false,
  registeredEnvironmentCount: 0,
  apnsConfiguredOnAnyServer: false,
};

const listeners = new Set<() => void>();
let autoPromptAttempted = false;
let observedTokenHex: string | null = null;
const registeredSignatureByEnv = new Map<EnvironmentId, string>();
const apnsConfiguredByEnv = new Map<EnvironmentId, boolean>();
let refreshInFlight: Promise<DirectApplePushState> | null = null;

function emitState(next: DirectApplePushState): void {
  if (
    currentState.supported === next.supported &&
    currentState.permissionGranted === next.permissionGranted &&
    currentState.hasPushToken === next.hasPushToken &&
    currentState.registeredEnvironmentCount === next.registeredEnvironmentCount &&
    currentState.apnsConfiguredOnAnyServer === next.apnsConfiguredOnAnyServer
  ) {
    return;
  }
  currentState = next;
  for (const listener of listeners) {
    listener();
  }
}

export function getDirectApplePushState(): DirectApplePushState {
  return currentState;
}

export function subscribeDirectApplePushState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function resolveAppleDeviceLabel(): string {
  return (
    Constants.deviceName?.trim() ||
    Device.modelName?.trim() ||
    (isRunningOnVision() ? "visionOS" : Platform.OS === "ios" && Platform.isPad ? "iPad" : "iPhone")
  );
}

async function resolveNativeApplePushToken(): Promise<string | null> {
  if (observedTokenHex) return observedTokenHex;
  try {
    const token = await Notifications.getDevicePushTokenAsync();
    if (token?.type === "ios" && typeof token.data === "string" && token.data.trim().length > 0) {
      observedTokenHex = token.data.trim();
      return observedTokenHex;
    }
  } catch {
    // Fall back to natively cached delegate token if available.
  }
  const cached = getCachedApplePushToken();
  if (cached) {
    observedTokenHex = cached;
    return cached;
  }
  return null;
}

async function loadPersistentDeviceId(): Promise<string | null> {
  try {
    return await runtime.runPromise(
      Effect.flatMap(MobileStorage.MobileStorage, (s) => s.loadOrCreateAgentAwarenessDeviceId),
    );
  } catch {
    return null;
  }
}

async function loadNotificationsOnlyWhenNeeded(): Promise<boolean> {
  const current = appAtomRegistry.get(mobilePreferencesAtom);
  if (AsyncResult.isSuccess(current) && !current.waiting) {
    return current.value.notificationsOnlyWhenNeeded === true;
  }
  try {
    const loaded = await runtime.runPromise(
      MobilePreferences.MobilePreferencesStore.pipe(Effect.flatMap((store) => store.load)),
    );
    return loaded.notificationsOnlyWhenNeeded === true;
  } catch {
    return AsyncResult.isSuccess(current)
      ? current.value.notificationsOnlyWhenNeeded === true
      : false;
  }
}

async function runDirectPushRefresh(options?: {
  readonly promptIfUndetermined?: boolean;
  readonly force?: boolean;
}): Promise<DirectApplePushState> {
  if (Platform.OS !== "ios" || !supportsAgentAwarenessPush()) {
    return currentState;
  }

  const connectedEnvs = appAtomRegistry.get(connectedEnvironmentIdsAtom);
  if (connectedEnvs.length === 0) {
    return currentState;
  }

  let permissions = await Notifications.getPermissionsAsync().catch(() => null);
  const shouldPrompt =
    permissions !== null &&
    !permissions.granted &&
    permissions.canAskAgain &&
    (options?.promptIfUndetermined === true ||
      (!autoPromptAttempted && permissions.status === Notifications.PermissionStatus.UNDETERMINED));

  if (shouldPrompt) {
    autoPromptAttempted = true;
    await runtime.runPromiseExit(requestAgentNotificationPermission);
    permissions = await Notifications.getPermissionsAsync().catch(() => permissions);
  }

  const permissionGranted = permissions?.granted === true;
  if (!permissionGranted) {
    emitState({
      supported: true,
      permissionGranted: false,
      hasPushToken: Boolean(observedTokenHex),
      registeredEnvironmentCount: 0,
      apnsConfiguredOnAnyServer: false,
    });
    return currentState;
  }

  const [deviceId, pushToken, notificationsOnlyWhenNeeded] = await Promise.all([
    loadPersistentDeviceId(),
    resolveNativeApplePushToken(),
    loadNotificationsOnlyWhenNeeded(),
  ]);
  const bundleId = Constants.expoConfig?.ios?.bundleIdentifier?.trim() ?? "";

  if (!deviceId || !pushToken || !bundleId) {
    emitState({
      supported: true,
      permissionGranted: true,
      hasPushToken: Boolean(pushToken),
      registeredEnvironmentCount: registeredSignatureByEnv.size,
      apnsConfiguredOnAnyServer: [...apnsConfiguredByEnv.values()].some(Boolean),
    });
    return currentState;
  }

  const apsEnvironment =
    getAppleApsEnvironment() ?? resolveApsEnvironment(Constants.expoConfig?.extra?.appVariant);
  const payload = buildDirectPushRegisterDeviceRequest({
    deviceId,
    label: resolveAppleDeviceLabel(),
    platform: resolveAppleDirectPushPlatform({
      isVision: isRunningOnVision(),
      isPad: Platform.OS === "ios" && Platform.isPad,
    }),
    bundleId,
    apsEnvironment,
    pushToken,
    notificationsEnabled: true,
    liveActivitiesEnabled: getDirectAppleLiveActivitiesEnabled(),
    liveActivityPushToStartToken: getDirectApplePushToStartToken(),
    notificationsOnlyWhenNeeded,
  });
  const signature = JSON.stringify(payload);

  const connectedSet = new Set(connectedEnvs);
  for (const envId of registeredSignatureByEnv.keys()) {
    if (!connectedSet.has(envId)) {
      registeredSignatureByEnv.delete(envId);
      apnsConfiguredByEnv.delete(envId);
    }
  }

  for (const environmentId of connectedEnvs) {
    if (!options?.force && registeredSignatureByEnv.get(environmentId) === signature) {
      continue;
    }
    const exit = await Effect.runPromiseExit(
      registerDirectPushCommand.run(appAtomRegistry, {
        environmentId,
        input: payload,
      }),
    );
    if (Exit.isSuccess(exit)) {
      registeredSignatureByEnv.set(environmentId, signature);
      apnsConfiguredByEnv.set(environmentId, exit.value.apnsConfigured);
    }
  }

  emitState({
    supported: true,
    permissionGranted: true,
    hasPushToken: true,
    registeredEnvironmentCount: registeredSignatureByEnv.size,
    apnsConfiguredOnAnyServer: [...apnsConfiguredByEnv.values()].some(Boolean),
  });
  return currentState;
}

export function refreshDirectApplePushRegistration(options?: {
  readonly promptIfUndetermined?: boolean;
  readonly force?: boolean;
}): Promise<DirectApplePushState> {
  if (refreshInFlight && !options?.force && !options?.promptIfUndetermined) {
    return refreshInFlight;
  }
  const promise = runDirectPushRefresh(options).finally(() => {
    if (refreshInFlight === promise) {
      refreshInFlight = null;
    }
  });
  refreshInFlight = promise;
  return promise;
}

/**
 * Starts direct Apple APNs registration against every connected T3 Code server and keeps
 * delivered Notification Center alerts and app badge counts cleaned up as threads are read
 * on this or any other device.
 */
export function installDirectApplePush(): () => void {
  if (Platform.OS !== "ios" || !supportsAgentAwarenessPush()) {
    return () => {};
  }

  const shellUnsubscribers = new Map<EnvironmentId, () => void>();
  const unreadThreadsByEnv = new Map<EnvironmentId, Set<ThreadId>>();
  let lastSyncedBadge: number | null = null;

  const syncTotalBadge = () => {
    let totalUnread = 0;
    for (const set of unreadThreadsByEnv.values()) {
      totalUnread += set.size;
    }
    if (totalUnread !== lastSyncedBadge) {
      lastSyncedBadge = totalUnread;
      void syncAppleBadgeCount(totalUnread);
    }
  };

  const reconcilePresentedForEnvironment = async (
    environmentId: EnvironmentId,
    unreadThreadIds: ReadonlySet<ThreadId>,
  ) => {
    try {
      const presented = await Notifications.getPresentedNotificationsAsync();
      for (const item of presented) {
        const data = item.request.content.data as Record<string, unknown> | undefined;
        if (!data) continue;
        const notifEnvId = typeof data.environmentId === "string" ? data.environmentId : null;
        const notifThreadId = typeof data.threadId === "string" ? data.threadId : null;
        if (notifEnvId !== environmentId || !notifThreadId) continue;
        if (!unreadThreadIds.has(notifThreadId as ThreadId)) {
          await clearAppleThreadNotifications(environmentId, notifThreadId);
        }
      }
    } catch {
      // Best-effort local reconciliation
    }
  };

  const observeEnvironmentThreads = (
    environmentId: EnvironmentId,
    threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  ) => {
    const isInitialSnapshot = !unreadThreadsByEnv.has(environmentId);
    const previousUnread = unreadThreadsByEnv.get(environmentId) ?? new Set<ThreadId>();
    const nextUnread = new Set<ThreadId>();
    for (const shell of threads) {
      if (isThreadUnreadForBadge(shell)) {
        nextUnread.add(shell.id);
      }
      if (previousUnread.has(shell.id) && shouldClearLocalThreadNotification(shell)) {
        void clearAppleThreadNotifications(environmentId, shell.id);
      }
    }
    for (const oldThreadId of previousUnread) {
      if (!nextUnread.has(oldThreadId) && !threads.some((t) => t.id === oldThreadId)) {
        void clearAppleThreadNotifications(environmentId, oldThreadId);
      }
    }
    unreadThreadsByEnv.set(environmentId, nextUnread);
    if (isInitialSnapshot) {
      void reconcilePresentedForEnvironment(environmentId, nextUnread);
    }
    syncTotalBadge();
  };

  const reconcileEnvironmentWatchers = () => {
    const connectedEnvs = appAtomRegistry.get(connectedEnvironmentIdsAtom);
    const active = new Set(connectedEnvs);
    for (const [envId, unsub] of shellUnsubscribers) {
      if (!active.has(envId)) {
        unsub();
        shellUnsubscribers.delete(envId);
        unreadThreadsByEnv.delete(envId);
      }
    }
    for (const envId of connectedEnvs) {
      if (shellUnsubscribers.has(envId)) continue;
      const unsub = appAtomRegistry.subscribe(
        environmentShell.stateValueAtom(envId),
        (shellState) => {
          if (shellState.status === "live" && Option.isSome(shellState.snapshot)) {
            observeEnvironmentThreads(envId, shellState.snapshot.value.threads);
          }
        },
        { immediate: true },
      );
      shellUnsubscribers.set(envId, unsub);
    }
    syncTotalBadge();
    if (connectedEnvs.length > 0) {
      void refreshDirectApplePushRegistration();
    }
  };

  const unsubConnectedEnvs = appAtomRegistry.subscribe(
    connectedEnvironmentIdsAtom,
    reconcileEnvironmentWatchers,
    { immediate: true },
  );

  let lastObservedOnlyWhenNeeded: boolean | undefined;
  const unsubPreferences = appAtomRegistry.subscribe(
    mobilePreferencesAtom,
    (result) => {
      if (!AsyncResult.isSuccess(result) || result.waiting) return;
      const next = result.value.notificationsOnlyWhenNeeded === true;
      if (lastObservedOnlyWhenNeeded === next) return;
      const changed = lastObservedOnlyWhenNeeded !== undefined;
      lastObservedOnlyWhenNeeded = next;
      if (changed) {
        void refreshDirectApplePushRegistration({ force: true });
      }
    },
    { immediate: true },
  );

  const tokenSub = Notifications.addPushTokenListener((token) => {
    if (token.type === "ios" && typeof token.data === "string" && token.data.trim().length > 0) {
      observedTokenHex = token.data.trim();
      void refreshDirectApplePushRegistration({ force: true });
    }
  });

  const appStateSub = AppState.addEventListener("change", (nextState) => {
    if (nextState === "active") {
      void refreshDirectApplePushRegistration();
      for (const [envId, unread] of unreadThreadsByEnv) {
        void reconcilePresentedForEnvironment(envId, unread);
      }
    }
  });

  const disposeLiveActivities = installDirectAppleLiveActivities({
    onDeviceRegistrationChange: () => {
      void refreshDirectApplePushRegistration({ force: true });
    },
  });

  return () => {
    disposeLiveActivities();
    unsubPreferences();
    unsubConnectedEnvs();
    tokenSub.remove();
    appStateSub.remove();
    for (const unsub of shellUnsubscribers.values()) {
      unsub();
    }
    shellUnsubscribers.clear();
    unreadThreadsByEnv.clear();
  };
}
