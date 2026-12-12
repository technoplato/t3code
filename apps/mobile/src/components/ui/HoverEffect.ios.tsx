import { requireNativeView } from "expo";
import type { ViewProps } from "react-native";

import { NATIVE_HOVER_EFFECT_SUPPORTED } from "../../native/vision";

export type HoverEffectShape = "capsule" | "circle" | "rect" | "automatic";
export type HoverEffectStyle = "automatic" | "highlight" | "lift";

export interface HoverEffectProps {
  readonly enabled?: boolean;
  readonly shape?: HoverEffectShape;
  readonly cornerRadius?: number;
  readonly effect?: HoverEffectStyle;
}

interface NativeHoverEffectProps extends ViewProps {
  readonly enabled?: boolean;
  readonly shape?: HoverEffectShape;
  readonly cornerRadius?: number;
  readonly effect?: HoverEffectStyle;
}

function resolveHoverEffectView() {
  if (!NATIVE_HOVER_EFFECT_SUPPORTED) return null;
  try {
    return requireNativeView<NativeHoverEffectProps>("T3NativeControls", "HoverEffect");
  } catch {
    return null;
  }
}

const NativeHoverEffect = resolveHoverEffectView();

/**
 * Non-interactive child marker that attaches a system `UIHoverStyle` to its parent view
 * (such as a React Native `Pressable`) for out-of-process visionOS eye-gaze and iPad pointer
 * highlighting without altering Flexbox layout or reading gaze position.
 */
export function HoverEffect(props: HoverEffectProps) {
  if (!NativeHoverEffect || props.enabled === false) return null;
  return (
    <NativeHoverEffect
      pointerEvents="none"
      enabled
      shape={props.shape ?? "rect"}
      cornerRadius={props.cornerRadius ?? 12}
      effect={props.effect ?? "automatic"}
      style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
    />
  );
}
