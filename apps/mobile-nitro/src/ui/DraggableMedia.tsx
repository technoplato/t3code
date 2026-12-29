import { DraggableMediaView } from "app-t3uikit";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef } from "react";
import { Platform } from "nitro-ui-core";
import { registerView, type SharedViewProps, viewPropsSetters } from "nitro-ui-renderer";

import { type NitroLazyMediaDragUrlResolver, registerNitroMediaDragUrlResolver } from "./uikit.ts";

export interface NitroMediaDragConfig {
  readonly url?: string | null | undefined;
  readonly resolverId?: string | null | undefined;
  readonly dragTarget?: string | null | undefined;
  readonly fileName?: string | undefined;
  readonly mimeType?: string | undefined;
  readonly dragEnabled?: boolean | undefined;
  readonly cornerRadius?: number | undefined;
}

interface NativeDraggableMediaProps extends SharedViewProps {
  url?: string;
  resolverId?: string;
  dragTarget?: string;
  fileName?: string;
  mimeType?: string;
  dragEnabled?: boolean;
  dragCornerRadius?: number;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    DraggableMediaView: { view: DraggableMediaView; props: NativeDraggableMediaProps };
  }
}

const NativeDraggableMedia = registerView("DraggableMediaView", () => new DraggableMediaView(), {
  ...viewPropsSetters,
  url: (view, value) => {
    view.url = value ?? "";
  },
  resolverId: (view, value) => {
    view.resolverId = value ?? "";
  },
  dragTarget: (view, value) => {
    view.dragTarget = value ?? "";
  },
  fileName: (view, value) => {
    view.fileName = value ?? "";
  },
  mimeType: (view, value) => {
    view.mimeType = value ?? "";
  },
  dragEnabled: (view, value) => {
    view.dragEnabled = value ?? true;
  },
  dragCornerRadius: (view, value) => {
    view.dragCornerRadius = value ?? 10;
  },
});

export function useNitroMediaDragUrlResolver(
  resolver: NitroLazyMediaDragUrlResolver | null | undefined,
): string | null {
  const id = useId();
  const resolverRef = useRef(resolver);
  useLayoutEffect(() => {
    resolverRef.current = resolver;
  });
  const enabled = Platform.OS === "ios" && resolver != null;
  useEffect(() => {
    if (!enabled) return;
    return registerNitroMediaDragUrlResolver(id, async (target) => {
      const current = resolverRef.current;
      return current ? await current(target) : null;
    });
  }, [enabled, id]);
  return enabled ? id : null;
}

export function DraggableMedia(
  props: Omit<SharedViewProps, "children"> &
    NitroMediaDragConfig & {
      readonly children?: ReactNode;
    },
) {
  const {
    url,
    resolverId,
    dragTarget,
    fileName,
    mimeType,
    dragEnabled = true,
    cornerRadius = 10,
    ...viewProps
  } = props;
  return (
    <NativeDraggableMedia
      {...viewProps}
      url={url ?? ""}
      resolverId={resolverId ?? ""}
      dragTarget={dragTarget ?? ""}
      fileName={fileName ?? ""}
      mimeType={mimeType ?? ""}
      dragEnabled={dragEnabled}
      dragCornerRadius={cornerRadius}
    />
  );
}
