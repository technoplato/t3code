import type { Theme } from "../../ui/theme.ts";

export interface CachedRequestDockStyles {
  readonly dockTray: { readonly background: string };
  readonly dockTopBorder: { readonly background: string };
  readonly unifiedCard: {
    readonly background: string;
    readonly cornerRadius: number;
    readonly borderColor: string;
  };
  readonly cardDivider: { readonly background: string };
  readonly iconActive: string;
  readonly iconSubtle: string;
}

const requestDockStylesCache = new WeakMap<Theme, CachedRequestDockStyles>();

/** Cached theme styles for docked request trays and unified request cards (zero per-render allocation). */
export function getRequestDockStyles(theme: Theme): CachedRequestDockStyles {
  let cached = requestDockStylesCache.get(theme);
  if (cached === undefined) {
    cached = {
      dockTray: { background: theme.screen },
      dockTopBorder: { background: theme.borderSubtle },
      unifiedCard: {
        background: theme.cardAlt,
        cornerRadius: 20,
        borderColor: theme.border,
      },
      cardDivider: { background: theme.borderSubtle },
      iconActive: theme.icon,
      iconSubtle: theme.iconSubtle,
    };
    requestDockStylesCache.set(theme, cached);
  }
  return cached;
}

export const DOCK_TOP_BORDER_LAYOUT = { height: 1 } as const;
export const UNIFIED_CARD_LAYOUT = {
  borderWidth: 1,
  overflow: "hidden",
} as const;
export const CARD_DIVIDER_LAYOUT = { height: 1 } as const;
export const STANDALONE_CARD_LAYOUT = {
  gap: 10,
  padding: 16,
  borderWidth: 1,
} as const;
export const EMBEDDED_CARD_LAYOUT = {
  gap: 10,
  padding: 16,
} as const;
export const HEADER_BUTTON_LAYOUT = {
  width: 44,
  height: 44,
  alignItems: "center",
  justifyContent: "center",
} as const;
export const CAPTAIN_HEADER_ROW_LAYOUT = {
  flexDirection: "row",
  alignItems: "center",
  minHeight: 44,
  paddingLeft: 14,
  paddingRight: 4,
} as const;
export const CAPTAIN_TITLE_PRESSABLE_LAYOUT = {
  flex: 1,
  minWidth: 0,
  minHeight: 44,
  flexDirection: "row",
  alignItems: "center",
  gap: 8,
  paddingTop: 8,
  paddingBottom: 8,
} as const;
export const CAPTAIN_TITLE_TEXT_LAYOUT = {
  flexShrink: 1,
  minWidth: 0,
} as const;
export const CHILD_APPROVAL_HEADER_LAYOUT = {
  minHeight: 44,
  justifyContent: "center",
  paddingLeft: 16,
  paddingRight: 16,
  paddingTop: 10,
  paddingBottom: 10,
} as const;
export const ACTION_BODY_LAYOUT = {
  padding: 16,
} as const;
export const APPROVAL_LIST_CONTENT_LAYOUT = {
  gap: 10,
} as const;
