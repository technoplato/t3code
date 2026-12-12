import { requireNativeView } from "expo";
import type { ViewProps } from "react-native";

export interface AllowInteractivePopProps {
  readonly enabled?: boolean;
}

interface NativeInteractivePopProps extends ViewProps {
  readonly enabled?: boolean;
}

function resolveInteractivePopView() {
  try {
    return requireNativeView<NativeInteractivePopProps>("T3NativeControls", "InteractivePop");
  } catch {
    return null;
  }
}

const NativeInteractivePop = resolveInteractivePopView();

/**
 * Keeps UIKit's interactive swipe-back gestures enabled while the screen replaces the system
 * back button (`headerBackVisible: false`) with a custom leading back button carrying a menu.
 */
export function AllowInteractivePop(props: AllowInteractivePopProps) {
  if (!NativeInteractivePop || props.enabled === false) return null;
  return (
    <NativeInteractivePop
      pointerEvents="none"
      enabled
      style={{ position: "absolute", width: 0, height: 0 }}
    />
  );
}
