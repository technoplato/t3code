export type HoverEffectShape = "capsule" | "circle" | "rect" | "automatic";
export type HoverEffectStyle = "automatic" | "highlight" | "lift";

export interface HoverEffectProps {
  readonly enabled?: boolean;
  readonly shape?: HoverEffectShape;
  readonly cornerRadius?: number;
  readonly effect?: HoverEffectStyle;
}

/**
 * Non-interactive child marker that attaches a system `UIHoverStyle` on iOS/visionOS.
 * No-op on non-iOS platforms.
 */
export function HoverEffect(_props: HoverEffectProps) {
  return null;
}
