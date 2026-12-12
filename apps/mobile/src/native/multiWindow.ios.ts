import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

import { IS_RUNNING_ON_VISION } from "./vision";

interface T3NativeControlsMultiWindowModule {
  readonly supportsMultipleScenes?: boolean;
  readonly openWindow?: (url: string | null) => Promise<void>;
  readonly clearSceneSplashScreens?: () => Promise<void>;
}

const nativeControls =
  requireOptionalNativeModule<T3NativeControlsMultiWindowModule>("T3NativeControls");

export function supportsMultipleWindows(): boolean {
  return (
    Platform.OS === "ios" &&
    (Platform.isPad || IS_RUNNING_ON_VISION) &&
    nativeControls?.supportsMultipleScenes === true &&
    typeof nativeControls.openWindow === "function"
  );
}

function buildMobileThreadWindowUrl(ref: {
  readonly environmentId: string;
  readonly threadId: string;
}): string {
  return `t3code://threads/${encodeURIComponent(ref.environmentId)}/${encodeURIComponent(ref.threadId)}`;
}

export async function openNewWindow(url?: string): Promise<void> {
  if (!supportsMultipleWindows() || typeof nativeControls?.openWindow !== "function") {
    return;
  }
  await nativeControls.openWindow(url ?? null);
}

export async function openThreadInNewWindow(ref: {
  readonly environmentId: string;
  readonly threadId: string;
}): Promise<void> {
  await openNewWindow(buildMobileThreadWindowUrl(ref));
}

export async function clearSceneSplashScreens(): Promise<void> {
  if (typeof nativeControls?.clearSceneSplashScreens !== "function") {
    return;
  }
  await nativeControls.clearSceneSplashScreens().catch(() => {});
}
