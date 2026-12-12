import { createContext, use, type ComponentProps, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";

import { cn } from "../../lib/cn";
import { useHoverGesture } from "../../lib/useHoverGesture";
import { IS_RUNNING_ON_VISION } from "../../native/vision";
import { HoverEffect } from "./HoverEffect";

/** Set by `<Menu shouldOpenOnLongPress>` while a menu interaction is preparing or open. */
export const MenuInteractionHighlightContext = createContext(false);

export function RowPressable({
  children,
  className,
  interactionClassName = "bg-row-hover",
  interactionOpacity = 1,
  ...props
}: Omit<ComponentProps<typeof Pressable>, "children"> & {
  readonly children: ReactNode;
  readonly interactionClassName?: string;
  readonly interactionOpacity?: number;
}) {
  // On Vision Pro, UIHoverStyle renders system out-of-process gaze & pointer highlights;
  // disabling the JS pointer-hover gesture avoids duplicate highlighting (HIG E1/E2/E6).
  const { hovered, hoverGesture } = useHoverGesture(
    (props.disabled ?? false) || IS_RUNNING_ON_VISION,
  );
  const menuActive = use(MenuInteractionHighlightContext);
  return (
    <GestureDetector gesture={hoverGesture}>
      <Pressable {...props} className={cn("relative overflow-hidden", className)}>
        {({ pressed }) => {
          const engaged = !props.disabled && (pressed || menuActive);
          const showHoverOverlay = !props.disabled && (hovered || engaged);
          return (
            <>
              <HoverEffect
                shape="rect"
                cornerRadius={12}
                effect="highlight"
                enabled={IS_RUNNING_ON_VISION && !props.disabled}
              />
              <View
                pointerEvents="none"
                className={cn("absolute inset-0", interactionClassName)}
                style={{ opacity: showHoverOverlay ? interactionOpacity : 0 }}
              />
              <View
                pointerEvents="none"
                className="absolute inset-0 bg-foreground"
                style={{ opacity: engaged ? 0.1 : 0 }}
              />
              {children}
            </>
          );
        }}
      </Pressable>
    </GestureDetector>
  );
}
