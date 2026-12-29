import { ContextMenuView, type MenuItem } from "app-t3uikit";
import { type ReactNode, useCallback, useLayoutEffect, useRef } from "react";
import { registerView, type SharedViewProps, viewPropsSetters } from "nitro-ui-renderer";

import type { NitroMediaDragConfig } from "./DraggableMedia.tsx";

interface NativeProps extends SharedViewProps {
  items?: MenuItem[];
  menuTitle?: string;
  dragUrl?: string;
  dragResolverId?: string;
  dragTarget?: string;
  dragFileName?: string;
  dragMimeType?: string;
  dragCornerRadius?: number;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    ContextMenuView: { view: ContextMenuView; props: NativeProps };
  }
}

const NativeContextMenu = registerView("ContextMenuView", () => new ContextMenuView(), {
  ...viewPropsSetters,
  items: (view, value) => {
    view.items = value ?? [];
  },
  menuTitle: (view, value) => {
    view.menuTitle = value ?? "";
  },
  dragUrl: (view, value) => {
    view.dragUrl = value ?? "";
  },
  dragResolverId: (view, value) => {
    view.dragResolverId = value ?? "";
  },
  dragTarget: (view, value) => {
    view.dragTarget = value ?? "";
  },
  dragFileName: (view, value) => {
    view.dragFileName = value ?? "";
  },
  dragMimeType: (view, value) => {
    view.dragMimeType = value ?? "";
  },
  dragCornerRadius: (view, value) => {
    view.dragCornerRadius = value ?? 16;
  },
});

/** A native menu entry; one with `children` is a submenu. */
export type MenuEntry = {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly systemImage?: string;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly on?: boolean;
  readonly children?: ReadonlyArray<MenuEntry>;
};

function flattenUnder(entries: ReadonlyArray<MenuEntry>, parent: string, items: MenuItem[]): void {
  for (const entry of entries) {
    items.push({
      id: entry.id,
      title: entry.title,
      subtitle: entry.subtitle ?? "",
      systemImage: entry.systemImage ?? "",
      parent,
      destructive: entry.destructive ?? false,
      disabled: entry.disabled ?? false,
      on: entry.on ?? false,
    });
    if (entry.children !== undefined) flattenUnder(entry.children, entry.id, items);
  }
}

/** The native menu's flat form: submenu entries are named by their children's `parent`. */
export function flattenMenu(entries: ReadonlyArray<MenuEntry>): MenuItem[] {
  const items: MenuItem[] = [];
  flattenUnder(entries, "", items);
  return items;
}

/**
 * Long press opens a native context menu that lifts its children, like apps/mobile's
 * `shouldOpenOnLongPress` menus. Taps still reach the children.
 */
export function ContextMenu(
  props: Omit<SharedViewProps, "children"> & {
    readonly items: ReadonlyArray<MenuEntry> | (() => ReadonlyArray<MenuEntry>);
    readonly title?: string;
    readonly drag?: NitroMediaDragConfig | undefined;
    readonly onSelect: (id: string) => void;
    readonly children?: ReactNode;
  },
) {
  const { items, title, drag, onSelect, ...viewProps } = props;
  const handler = useRef(onSelect);
  const provider = useRef(items);
  const lazy = typeof items === "function";
  useLayoutEffect(() => {
    handler.current = onSelect;
    provider.current = items;
  });
  const ref = useCallback(
    (view: ContextMenuView | null) => {
      if (view === null) return;
      view.setOnSelect((id) => handler.current(id));
      if (lazy) {
        view.setItemProvider(() => {
          const current = provider.current;
          return flattenMenu(typeof current === "function" ? current() : current);
        });
      }
      return () => {
        if (lazy) view.setItemProvider(undefined);
        view.setOnSelect(undefined);
      };
    },
    [lazy],
  );
  const dragEnabled = drag !== undefined && drag.dragEnabled !== false;
  return (
    <NativeContextMenu
      {...viewProps}
      {...(lazy ? {} : { items: flattenMenu(items) })}
      menuTitle={title ?? ""}
      dragUrl={dragEnabled ? (drag.url ?? "") : ""}
      dragResolverId={dragEnabled ? (drag.resolverId ?? "") : ""}
      dragTarget={dragEnabled ? (drag.dragTarget ?? "") : ""}
      dragFileName={dragEnabled ? (drag.fileName ?? "") : ""}
      dragMimeType={dragEnabled ? (drag.mimeType ?? "") : ""}
      dragCornerRadius={drag?.cornerRadius ?? 16}
      ref={ref}
    />
  );
}
