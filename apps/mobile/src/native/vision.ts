/** True when running as an iPad/iOS app on Apple Vision Pro (`ProcessInfo.isiOSAppOnVision`). */
export const IS_RUNNING_ON_VISION: boolean = false;

export const NATIVE_HOVER_EFFECT_SUPPORTED: boolean = false;

export function isRunningOnVision(): boolean {
  return IS_RUNNING_ON_VISION;
}

/** One-shot pairing URLs injected at process launch by a paired developer host (`devicectl -e`). */
export function consumeBootstrapPairingUrls(): ReadonlyArray<string> {
  return [];
}
