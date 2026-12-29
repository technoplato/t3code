import { requireNativeView } from "expo";
import type { ViewProps } from "react-native";

import type { NativeMarkdownLinkDragProps } from "./NativeMarkdownLinkDrag";

type NativeMarkdownLinkDragViewProps = ViewProps & {
  readonly resolverId?: string | undefined;
  readonly links?: Readonly<Record<string, Readonly<Record<string, string>>>> | undefined;
  readonly dragEnabled?: boolean | undefined;
};

function resolveMarkdownLinkDragView() {
  try {
    return requireNativeView<NativeMarkdownLinkDragViewProps>(
      "T3NativeControls",
      "MarkdownLinkDrag",
    );
  } catch {
    return null;
  }
}

const NativeView = resolveMarkdownLinkDragView();

export function NativeMarkdownLinkDrag(props: NativeMarkdownLinkDragProps) {
  if (!NativeView || props.dragEnabled === false || !props.resolverId) {
    return null;
  }
  const entries = Object.entries(props.links);
  if (entries.length === 0) return null;
  const serialized: Record<string, Record<string, string>> = {};
  for (const [url, meta] of entries) {
    serialized[url] = meta.mimeType
      ? { fileName: meta.fileName, mimeType: meta.mimeType }
      : { fileName: meta.fileName };
  }
  return (
    <NativeView
      resolverId={props.resolverId}
      links={serialized}
      dragEnabled={props.dragEnabled ?? true}
      pointerEvents="none"
      style={{ position: "absolute", width: 0, height: 0 }}
    />
  );
}
