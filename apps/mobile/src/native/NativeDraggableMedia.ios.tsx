import { requireNativeView } from "expo";
import type { ViewProps } from "react-native";

import type { NativeDraggableMediaProps } from "./NativeDraggableMedia";

type NativeDraggableMediaViewProps = ViewProps & {
  readonly uri: string | null;
  readonly fileName?: string | undefined;
  readonly mimeType?: string | undefined;
  readonly dragEnabled?: boolean | undefined;
  readonly cornerRadius?: number | undefined;
};

function resolveDraggableMediaView() {
  try {
    return requireNativeView<NativeDraggableMediaViewProps>("T3NativeControls", "DraggableMedia");
  } catch {
    return null;
  }
}

const NativeView = resolveDraggableMediaView();

export function NativeDraggableMedia(props: NativeDraggableMediaProps) {
  if (!NativeView || !props.uri || props.dragEnabled === false) return null;
  return (
    <NativeView
      uri={props.uri}
      fileName={props.fileName}
      mimeType={props.mimeType}
      dragEnabled={props.dragEnabled ?? true}
      cornerRadius={props.cornerRadius ?? 0}
      pointerEvents="none"
      style={{ position: "absolute", width: 0, height: 0 }}
    />
  );
}
