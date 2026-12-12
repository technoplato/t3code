import { requireOptionalNativeModule } from "expo";

interface T3NativeControlsVisionModule {
  readonly isRunningOnVision?: boolean;
  readonly ViewPrototypes?: { readonly T3NativeControls_HoverEffect?: unknown };
  readonly consumeBootstrapPairingUrls?: () => ReadonlyArray<string>;
}

function resolveNativeControls(): T3NativeControlsVisionModule | null {
  try {
    return requireOptionalNativeModule<T3NativeControlsVisionModule>("T3NativeControls");
  } catch {
    return null;
  }
}

const nativeControls = resolveNativeControls();

/** True when running as an iPad/iOS app on Apple Vision Pro (`ProcessInfo.isiOSAppOnVision`). */
export const IS_RUNNING_ON_VISION: boolean = nativeControls?.isRunningOnVision === true;

export const NATIVE_HOVER_EFFECT_SUPPORTED: boolean = Boolean(
  nativeControls?.ViewPrototypes?.T3NativeControls_HoverEffect,
);

export function isRunningOnVision(): boolean {
  return IS_RUNNING_ON_VISION;
}

/** One-shot pairing URLs injected at process launch by a paired developer host (`devicectl -e`). */
export function consumeBootstrapPairingUrls(): ReadonlyArray<string> {
  try {
    const raw = nativeControls?.consumeBootstrapPairingUrls?.();
    return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}
