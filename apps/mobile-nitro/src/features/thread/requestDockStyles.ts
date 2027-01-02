import { createElement, type ComponentType, type ReactNode, type Ref } from "react";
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
export const DOCK_HIDDEN_BORDER_LAYOUT = { height: 0 } as const;
export const DOCK_FLOATING_INNER_LAYOUT = { gap: 6 } as const;
export const DOCK_FULLSCREEN_INNER_LAYOUT = {
  flex: 1,
  justifyContent: "flex-end",
  gap: 6,
} as const;
export const COMPOSER_CHROME_WRAPPER_LAYOUT = { gap: 6 } as const;
export const COMPOSER_CHROME_FULLSCREEN_LAYOUT = {
  flex: 1,
  minHeight: 0,
  justifyContent: "flex-end",
  gap: 6,
} as const;

export interface VisibleThreadStatusPillsInput {
  readonly hasAgentPill: boolean;
  readonly queuedCount: number;
  readonly showLastRead?: boolean;
  readonly showStepButtons?: boolean;
  readonly hasTrailingAction?: boolean;
}

/** Shared visibility predicate for ThreadStatusPills so docked cards only reserve height when pills show. */
export function hasVisibleThreadStatusPills(input: VisibleThreadStatusPillsInput): boolean {
  return (
    input.hasAgentPill ||
    input.queuedCount > 0 ||
    input.showLastRead === true ||
    input.showStepButtons === true ||
    input.hasTrailingAction === true
  );
}

export interface DockedUserInputCollapseState {
  readonly requestId: string;
  readonly collapsed: boolean;
}

/**
 * Single-source-of-truth collapsed predicate for the active standalone PendingUserInputCard.
 * Scoped by requestId so a newly arriving question always opens expanded even if an older one
 * was collapsed.
 */
export function isDockedUserInputCollapsed(
  activeRequestId: string | null,
  state: DockedUserInputCollapseState | null,
): boolean {
  return (
    activeRequestId !== null &&
    state !== null &&
    state.requestId === activeRequestId &&
    state.collapsed
  );
}

export interface RequestDockTrayViewProps<TLayout, TViewRef> {
  readonly ref?: Ref<TViewRef> | undefined;
  readonly layout?: TLayout;
  readonly style?: { readonly background: string } | undefined;
  readonly children?: ReactNode;
}

/**
 * Pure structural renderer for Nitro's request dock tray. Always keeps the exact same
 * outer -> [border, inner] element tree so toggling opaque/floating or fullscreen updates styles
 * in place without ever unmounting/remounting the composer editor or pending request cards.
 */
export function renderRequestDockTray<TLayout, TViewRef>(props: {
  readonly ViewComponent: ComponentType<RequestDockTrayViewProps<TLayout, TViewRef>>;
  readonly dockStyles: CachedRequestDockStyles;
  readonly opaque: boolean;
  readonly outerLayout: TLayout;
  readonly innerLayout: TLayout;
  readonly outerRef?: Ref<TViewRef> | undefined;
  readonly children: ReactNode;
}) {
  const { ViewComponent, dockStyles, opaque } = props;
  return createElement(
    ViewComponent,
    {
      ref: props.outerRef,
      layout: props.outerLayout,
      style: opaque ? dockStyles.dockTray : undefined,
    },
    createElement(ViewComponent, {
      layout: (opaque ? DOCK_TOP_BORDER_LAYOUT : DOCK_HIDDEN_BORDER_LAYOUT) as TLayout,
      style: opaque ? dockStyles.dockTopBorder : undefined,
    }),
    createElement(ViewComponent, { layout: props.innerLayout }, props.children),
  );
}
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
