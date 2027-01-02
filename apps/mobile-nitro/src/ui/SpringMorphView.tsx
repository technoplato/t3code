import { SpringMorphView as NativeSpringMorphView } from "app-t3uikit";
import type { ReactNode } from "react";
import { registerView, type SharedViewProps, viewPropsSetters } from "nitro-ui-renderer";

export type NativeHoverShape = "capsule" | "circle" | "rect" | "automatic";
export type NativeHoverEffect = "automatic" | "highlight" | "lift";

interface NativeSpringMorphProps extends SharedViewProps {
  animateMorph?: boolean;
  morphCornerRadius?: number;
  pressed?: boolean;
  hoverEnabled?: boolean;
  hoverShape?: NativeHoverShape;
  hoverEffect?: NativeHoverEffect;
  hoverCornerRadius?: number;
  accessibilityHidden?: boolean;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    SpringMorphView: { view: NativeSpringMorphView; props: NativeSpringMorphProps };
  }
}

const NativeSpringMorphHost = registerView("SpringMorphView", () => new NativeSpringMorphView(), {
  ...viewPropsSetters,
  animateMorph: (view, value) => {
    view.animateMorph = value ?? true;
  },
  morphCornerRadius: (view, value) => {
    view.morphCornerRadius = value ?? 0;
  },
  pressed: (view, value) => {
    view.pressed = value ?? false;
  },
  hoverEnabled: (view, value) => {
    view.hoverEnabled = value ?? false;
  },
  hoverShape: (view, value) => {
    view.hoverShape = value ?? "capsule";
  },
  hoverEffect: (view, value) => {
    view.hoverEffect = value ?? "automatic";
  },
  hoverCornerRadius: (view, value) => {
    view.hoverCornerRadius = value ?? 12;
  },
  accessibilityHidden: (view, value) => {
    view.accessibilityHidden = value ?? false;
  },
});

export interface SpringMorphViewProps extends Pick<
  SharedViewProps,
  "layout" | "style" | "isUserInteractionEnabled"
> {
  readonly animateMorph?: boolean;
  readonly morphCornerRadius?: number;
  readonly pressed?: boolean;
  readonly hoverEnabled?: boolean;
  readonly hoverShape?: NativeHoverShape;
  readonly hoverEffect?: NativeHoverEffect;
  readonly hoverCornerRadius?: number;
  readonly accessibilityHidden?: boolean;
  readonly children?: ReactNode;
}

/**
 * Native spring-morphing container (UIView.animate(springDuration:bounce:) on iOS,
 * AndroidX SpringAnimation on Android) with first-class UIHoverStyle support on iOS/visionOS.
 */
export function SpringMorphView(props: SpringMorphViewProps) {
  return (
    <NativeSpringMorphHost
      animateMorph={props.animateMorph ?? true}
      morphCornerRadius={props.morphCornerRadius ?? 0}
      pressed={props.pressed ?? false}
      hoverEnabled={props.hoverEnabled ?? false}
      hoverShape={props.hoverShape ?? "capsule"}
      hoverEffect={props.hoverEffect ?? "automatic"}
      hoverCornerRadius={props.hoverCornerRadius ?? 12}
      accessibilityHidden={props.accessibilityHidden ?? false}
      isUserInteractionEnabled={props.isUserInteractionEnabled}
      layout={props.layout}
      style={props.style}
    >
      {props.children}
    </NativeSpringMorphHost>
  );
}
