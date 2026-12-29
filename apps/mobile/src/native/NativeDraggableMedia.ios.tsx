import { requireNativeView } from "expo";
import type { ViewProps } from "react-native";

import type { NativeDraggableMediaProps } from "./NativeDraggableMedia";

type NativeDraggableMediaViewProps = ViewProps & {
  readonly uri?: string | null | undefined;
  readonly resolverId?: string | null | undefined;
  readonly dragTarget?: string | null | undefined;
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
  const hasDirectUri = Boolean(props.uri);
  const hasLazySource = Boolean(props.resolverId) && Boolean(props.dragTarget);
  if (!NativeView || props.dragEnabled === false || (!hasDirectUri && !hasLazySource)) {
    return null;
  }
  return (
    <NativeView
      uri={props.uri ?? null}
      resolverId={props.resolverId ?? undefined}
      dragTarget={props.dragTarget ?? undefined}
      fileName={props.fileName}
      mimeType={props.mimeType}
      dragEnabled={props.dragEnabled ?? true}
      cornerRadius={props.cornerRadius ?? 0}
      pointerEvents="none"
      style={{ position: "absolute", width: 0, height: 0 }}
    />
  );
}
