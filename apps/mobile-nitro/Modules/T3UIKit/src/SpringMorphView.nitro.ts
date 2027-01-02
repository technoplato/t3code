import { Android, iOS } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";

export * from "#nitro/SpringMorphView";

/**
 * Native spring-morphing container with system UIHoverStyle support on iOS/visionOS.
 * Animates layout frame/cornerRadius changes and press scale on the native UI thread via
 * UIView.animate(springDuration:bounce:) on iOS and AndroidX SpringAnimation on Android,
 * honoring Reduce Motion / Animator Duration Scale.
 */
@iOS({ language: "swift", implementation: { className: "HybridSpringMorphView" } })
@Android({ language: "kotlin", implementation: { className: "HybridSpringMorphView" } })
export declare class SpringMorphView extends View {
  public constructor();
  /** Animates frame/size changes with a spring when true. */
  animateMorph: boolean;
  /** Corner radius in logical pt/dp synced smoothly across morph transitions. */
  morphCornerRadius: number;
  /** Applies a crisp 0.94 press/pinch spring scale when true. */
  pressed: boolean;
  /** Enables native UIHoverStyle on iOS/visionOS. */
  hoverEnabled: boolean;
  /** Hover highlight shape: `"capsule"`, `"circle"`, `"rect"`, or `"automatic"`. */
  hoverShape: string;
  /** Hover highlight effect: `"automatic"`, `"highlight"`, or `"lift"`. */
  hoverEffect: string;
  /** Corner radius used when `hoverShape === "rect"`. */
  hoverCornerRadius: number;
  /** Hides this view and its descendants from VoiceOver (iOS) and TalkBack (Android). */
  accessibilityHidden: boolean;
}
