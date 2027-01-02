import {
  ANDROID_HEADER_SLOT_METRICS,
  IOS_HEADER_SLOT_METRICS,
  partitionHeaderTrailingItems,
} from "@t3tools/client-runtime/header-layout";
import type { NavigationAction, NavigationMenuItem } from "app-t3uikit";

export const OVERFLOW_ACTION_PREFIX = "__overflow_action__:";
export const OVERFLOW_MENU_PREFIX = "__overflow_menu__:";

export interface NitroHeaderMenuItem {
  readonly id: string;
  readonly title: string;
  readonly icon: string;
  readonly subtitle?: string;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly onPress: () => void;
}

export interface NitroHeaderMenu {
  readonly id: string;
  readonly title: string;
  readonly icon: string;
  readonly items: ReadonlyArray<NitroHeaderMenuItem>;
}

const HIGH_PRIORITY_ACTION_IDS = new Set([
  "history",
  "back-to-agents",
  "maximize",
  "host-pressure",
]);

function toNativeMenuItem(item: NitroHeaderMenuItem, id = item.id): NavigationMenuItem {
  return {
    id,
    title: item.title,
    systemImage: item.icon,
    ...(item.subtitle === undefined ? {} : { subtitle: item.subtitle }),
    destructive: item.destructive === true,
    disabled: item.disabled === true,
    on: item.selected === true,
  };
}

export function planNitroNavigationBarTrailing(input: {
  readonly os: "ios" | "android";
  readonly barWidth: number;
  readonly leadingCount: number;
  readonly reservedTrailingCount: number;
  readonly hasTitle: boolean;
  readonly forceOverflowAll: boolean;
  readonly fontScale: number;
  readonly actions: ReadonlyArray<NavigationAction>;
  readonly menus: ReadonlyArray<NitroHeaderMenu>;
  readonly explicitMenu?: {
    readonly title: string;
    readonly items: ReadonlyArray<NitroHeaderMenuItem>;
  };
  readonly menusFirst: boolean;
  readonly androidMenuButtons: boolean;
  readonly moreActionsTitle: string;
}): {
  readonly effectiveActions: NavigationAction[];
  readonly effectiveMenuItems: NavigationMenuItem[];
  readonly effectiveMenuTitle: string | undefined;
} {
  const nonEmptyMenus = input.menus.filter((entry) => entry.items.length > 0);
  const inlineMenusSupported = input.os === "ios" || input.androidMenuButtons;
  const candidateMenus = inlineMenusSupported ? nonEmptyMenus : [];
  const alwaysOverflowMenus = inlineMenusSupported ? [] : nonEmptyMenus;
  const hasExplicitOverflow =
    (input.explicitMenu?.items.length ?? 0) > 0 || alwaysOverflowMenus.length > 0;

  const metrics = input.os === "ios" ? IOS_HEADER_SLOT_METRICS : ANDROID_HEADER_SLOT_METRICS;

  const decoratedActions = input.actions.map((action) => ({
    action,
    visibilityPriority: HIGH_PRIORITY_ACTION_IDS.has(action.id)
      ? ("high" as const)
      : ("default" as const),
  }));

  const partitioned = partitionHeaderTrailingItems({
    actions: [
      ...decoratedActions,
      ...(hasExplicitOverflow
        ? [
            {
              action: null,
              visibilityPriority: "default" as const,
              overflowOnly: true,
            },
          ]
        : []),
    ],
    menus: candidateMenus,
    barWidth: input.barWidth,
    chromeOverheadWidth: metrics.chromeOverheadWidth,
    leadingWidth: input.leadingCount * metrics.leadingSlotWidth,
    minTitleWidth: metrics.minTitleWidth,
    minPinnedTitleWidth: metrics.minPinnedTitleWidth,
    trailingSlotWidth: metrics.trailingSlotWidth,
    ...(input.os === "ios"
      ? { pinnedTrailingSlotWidth: IOS_HEADER_SLOT_METRICS.pinnedTrailingSlotWidth }
      : {}),
    reservedTrailingCount: input.reservedTrailingCount,
    hasTitle: input.hasTitle,
    forceOverflowAll: input.forceOverflowAll,
    fontScale: input.fontScale,
  });

  const directActions = partitioned.visibleActions
    .map((entry) => entry.action)
    .filter((action): action is NavigationAction => action !== null);
  const overflowActions = partitioned.overflowActions
    .map((entry) => entry.action)
    .filter((action): action is NavigationAction => action !== null);
  const directMenus = partitioned.visibleMenus;
  const overflowMenus = partitioned.overflowMenus;

  const inlineMenuActions: NavigationAction[] = directMenus.map((entry) => ({
    id: `__menu__:${entry.id}`,
    title: entry.title,
    systemImage: entry.icon,
  }));

  const effectiveActions: NavigationAction[] = [
    ...(input.menusFirst ? inlineMenuActions : []),
    ...directActions,
    ...(input.menusFirst ? [] : inlineMenuActions),
  ];

  const encodedDirectMenuItems: NavigationMenuItem[] = directMenus.flatMap((entry) =>
    entry.items.map((item) => toNativeMenuItem(item, `__menu__:${entry.id}:${item.id}`)),
  );

  const overflowActionItems: NavigationMenuItem[] = overflowActions.map((action) => ({
    id: `${OVERFLOW_ACTION_PREFIX}${action.id}`,
    title: action.title,
    systemImage: action.systemImage,
    destructive: false,
    disabled: false,
    on: false,
  }));

  const overflowMenuEntries: NavigationMenuItem[] = overflowMenus.flatMap((entry) =>
    entry.items.map((item) =>
      toNativeMenuItem(
        item,
        input.os === "ios"
          ? `${OVERFLOW_MENU_PREFIX}${entry.id}\x1F${entry.title}\x1F${entry.icon}\x1F${item.id}`
          : item.id,
      ),
    ),
  );

  const alwaysOverflowMenuEntries: NavigationMenuItem[] = alwaysOverflowMenus.flatMap((entry) =>
    entry.items.map((item) => toNativeMenuItem(item)),
  );

  const explicitMenuEntries: NavigationMenuItem[] =
    input.explicitMenu === undefined
      ? []
      : input.explicitMenu.items.map((item) => toNativeMenuItem(item));

  const effectiveMenuItems: NavigationMenuItem[] = [
    ...overflowActionItems,
    ...explicitMenuEntries,
    ...overflowMenuEntries,
    ...alwaysOverflowMenuEntries,
    ...encodedDirectMenuItems,
  ];

  const hasOverflowEntries =
    overflowActionItems.length > 0 ||
    explicitMenuEntries.length > 0 ||
    overflowMenuEntries.length > 0 ||
    alwaysOverflowMenuEntries.length > 0;

  const effectiveMenuTitle = hasOverflowEntries
    ? (input.explicitMenu?.title ??
      (overflowActionItems.length > 0 || overflowMenus.length > 0
        ? input.moreActionsTitle
        : alwaysOverflowMenus[0]?.title))
    : undefined;

  return {
    effectiveActions,
    effectiveMenuItems,
    effectiveMenuTitle,
  };
}
