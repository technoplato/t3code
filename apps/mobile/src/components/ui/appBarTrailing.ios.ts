import {
  IOS_HEADER_SLOT_METRICS,
  computePreferredHeaderTitleWidth,
  partitionHeaderTrailingItems,
} from "@t3tools/client-runtime/header-layout";

import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "./AppBar.types";
import type { AppSymbolName } from "./AppSymbol";

export function resolveIosBarWidth(input: {
  readonly windowWidth: number;
  readonly horizontalSafeArea: number;
  readonly usesSplitView: boolean;
  readonly contentPaneWidth: number;
  readonly auxiliaryPaneVisible: boolean;
  readonly inspectorWidth: number;
  readonly ownsInspectorBar: boolean;
}): number {
  const usableWindowWidth = Math.max(0, input.windowWidth - input.horizontalSafeArea);
  if (input.ownsInspectorBar) {
    return input.inspectorWidth > 0 ? input.inspectorWidth : usableWindowWidth;
  }
  if (input.usesSplitView && input.contentPaneWidth > 0) {
    const inspectorTaken = input.auxiliaryPaneVisible ? Math.max(0, input.inspectorWidth) : 0;
    return Math.max(0, input.contentPaneWidth - inspectorTaken);
  }
  if (usableWindowWidth > 0) {
    return usableWindowWidth;
  }
  return Math.max(0, input.contentPaneWidth);
}

export function computePreferredTitleMenuWidth(input: {
  readonly barWidth: number;
  readonly leadingCount: number;
  readonly trailingCount: number;
  readonly trailingSlotWidth?: number;
  readonly fixedSpacerWidth?: number;
}): number {
  return computePreferredHeaderTitleWidth({
    barWidth: input.barWidth,
    leadingCount: input.leadingCount,
    trailingCount: input.trailingCount,
    ...(input.trailingSlotWidth === undefined
      ? {}
      : { trailingSlotWidth: input.trailingSlotWidth }),
    ...(input.fixedSpacerWidth === undefined ? {} : { fixedSpacerWidth: input.fixedSpacerWidth }),
  });
}

export function resolveIosAppBarTrailing(input: {
  readonly actions: ReadonlyArray<AppBarAction>;
  readonly menus: ReadonlyArray<AppBarMenu>;
  readonly barWidth: number;
  readonly leadingCount: number;
  readonly reservedTrailingCount: number;
  readonly hasTitle: boolean;
  readonly forceOverflowAll: boolean;
  readonly fontScale?: number;
  readonly moreActionsTitle: string;
  readonly resolveIcon: (icon: AppSymbolName) => string;
}): {
  readonly visibleActions: ReadonlyArray<AppBarAction>;
  readonly visibleMenus: ReadonlyArray<AppBarMenu>;
} {
  const allItemsShareBackground =
    input.actions.length + input.menus.length > 0 &&
    [...input.actions, ...input.menus].every((item) => item.separateBackground === false);
  const partitioned = partitionHeaderTrailingItems({
    actions: input.actions,
    menus: input.menus,
    barWidth: input.barWidth,
    chromeOverheadWidth: IOS_HEADER_SLOT_METRICS.chromeOverheadWidth,
    leadingWidth: input.leadingCount * IOS_HEADER_SLOT_METRICS.leadingSlotWidth,
    minTitleWidth: IOS_HEADER_SLOT_METRICS.minTitleWidth,
    minPinnedTitleWidth: IOS_HEADER_SLOT_METRICS.minPinnedTitleWidth,
    trailingSlotWidth: IOS_HEADER_SLOT_METRICS.trailingSlotWidth,
    ...(allItemsShareBackground
      ? { pinnedTrailingSlotWidth: IOS_HEADER_SLOT_METRICS.pinnedTrailingSlotWidth }
      : {}),
    reservedTrailingCount: input.reservedTrailingCount,
    hasTitle: input.hasTitle,
    forceOverflowAll: input.forceOverflowAll,
    ...(input.fontScale === undefined ? {} : { fontScale: input.fontScale }),
  });

  if (!partitioned.showOverflowButton) {
    return {
      visibleActions: partitioned.visibleActions,
      visibleMenus: partitioned.visibleMenus,
    };
  }

  return buildOverflowResult({
    visibleActions: partitioned.visibleActions,
    overflowActions: partitioned.overflowActions,
    directMenus: partitioned.visibleMenus,
    overflowMenus: partitioned.overflowMenus,
    moreActionsTitle: input.moreActionsTitle,
    resolveIcon: input.resolveIcon,
  });
}

function buildOverflowResult(input: {
  readonly visibleActions: ReadonlyArray<AppBarAction>;
  readonly overflowActions: ReadonlyArray<AppBarAction>;
  readonly directMenus: ReadonlyArray<AppBarMenu>;
  readonly overflowMenus: ReadonlyArray<AppBarMenu>;
  readonly moreActionsTitle: string;
  readonly resolveIcon: (icon: AppSymbolName) => string;
}): {
  readonly visibleActions: ReadonlyArray<AppBarAction>;
  readonly visibleMenus: ReadonlyArray<AppBarMenu>;
} {
  const allItemsShareBackground = [
    ...input.visibleActions,
    ...input.overflowActions,
    ...input.directMenus,
    ...input.overflowMenus,
  ].every((item) => item.separateBackground === false);

  const overflowItems: AppBarMenuItem[] = [
    ...input.overflowActions.map((action) => ({
      id: action.identifier ?? action.accessibilityLabel,
      title: action.accessibilityLabel,
      icon: input.resolveIcon(action.icon),
      subtitle: action.subtitle,
      disabled: action.disabled || action.loading,
      selected: action.selected,
      destructive: action.destructive,
      onPress: action.onPress,
    })),
    ...input.overflowMenus.map((menu) => ({
      id: menu.identifier ?? menu.title,
      title: menu.title,
      icon: input.resolveIcon(menu.icon),
      items: menu.items,
    })),
  ];

  const overflowMenu: AppBarMenu = {
    identifier: "app-bar-more-actions",
    title: input.moreActionsTitle,
    icon: "ellipsis",
    ...(allItemsShareBackground ? { separateBackground: false } : undefined),
    items: overflowItems,
  };

  return {
    visibleActions: input.visibleActions,
    visibleMenus: [...input.directMenus, overflowMenu],
  };
}
