import * as Expo from "expo";
import { Platform } from "react-native";

interface T3ApplePushNativeModule {
  getApsEnvironment?(): "sandbox" | "production" | null;
  getCachedDeviceToken?(): string | null;
  clearThreadNotifications?(
    environmentId: string,
    threadId: string,
    collapseId: string | null,
  ): Promise<number>;
  syncBadgeCount?(count: number): Promise<void>;
}

let cachedNative: T3ApplePushNativeModule | null | undefined;

function getNativeModule(): T3ApplePushNativeModule | null {
  if (cachedNative !== undefined) return cachedNative;
  if (Platform.OS !== "ios") {
    cachedNative = null;
    return null;
  }
  try {
    const loader = (Expo as { requireOptionalNativeModule?: <T>(name: string) => T | null })
      .requireOptionalNativeModule;
    cachedNative =
      typeof loader === "function" ? loader<T3ApplePushNativeModule>("T3ApplePush") : null;
  } catch {
    cachedNative = null;
  }
  return cachedNative;
}

export function getAppleApsEnvironment(): "sandbox" | "production" | null {
  try {
    const value = getNativeModule()?.getApsEnvironment?.();
    return value === "sandbox" || value === "production" ? value : null;
  } catch {
    return null;
  }
}

export function getCachedApplePushToken(): string | null {
  try {
    const value = getNativeModule()?.getCachedDeviceToken?.();
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
  } catch {
    return null;
  }
}

export async function clearAppleThreadNotifications(
  environmentId: string,
  threadId: string,
  collapseId: string | null = null,
): Promise<number> {
  const native = getNativeModule();
  if (!native?.clearThreadNotifications) return 0;
  try {
    return await native.clearThreadNotifications(environmentId, threadId, collapseId);
  } catch {
    return 0;
  }
}

export async function syncAppleBadgeCount(count: number): Promise<void> {
  const native = getNativeModule();
  if (!native?.syncBadgeCount) return;
  try {
    await native.syncBadgeCount(Math.max(0, Math.floor(count)));
  } catch {
    // non-fatal badge update
  }
}
