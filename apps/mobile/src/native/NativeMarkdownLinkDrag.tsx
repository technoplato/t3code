export interface NativeMarkdownDraggableLinkMeta {
  readonly fileName: string;
  readonly mimeType?: string | undefined;
}

export interface NativeMarkdownLinkDragProps {
  readonly resolverId: string | null;
  readonly links: Readonly<Record<string, NativeMarkdownDraggableLinkMeta>>;
  readonly dragEnabled?: boolean | undefined;
}

export function NativeMarkdownLinkDrag(_props: NativeMarkdownLinkDragProps) {
  return null;
}
