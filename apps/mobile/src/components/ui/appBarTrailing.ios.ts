import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "./AppBar.types";
import type { AppSymbolName } from "./AppSymbol";

// iOS 26/27 Liquid Glass bar geometry measured on a 402pt iPhone (leading ~48pt, trailing ~56pt,
// outer margins 32pt, title gaps 24pt, minimum readable title + chevron 176pt).
const IOS_BAR_OUTER_MARGINS = 32;
const IOS_TITLE_HORIZONTAL_GAPS = 24;
const IOS_LEADING_BUTTON_WIDTH = 48;
const IOS_TRAILING_BUTTON_WIDTH = 56;
const IOS_MIN_TITLE_WIDTH = 176;
const IOS_TITLE_MENU_MIN_WIDTH = 140;
const IOS_TITLE_MENU_MAX_WIDTH = 480;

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
  readonly fixedSpacerWidth?: number;
}): number {
  const effectiveBarWidth = input.barWidth > 0 ? input.barWidth : 402;
  const reserved =
    IOS_BAR_OUTER_MARGINS +
    IOS_TITLE_HORIZONTAL_GAPS +
    input.leadingCount * IOS_LEADING_BUTTON_WIDTH +
    input.trailingCount * IOS_TRAILING_BUTTON_WIDTH +
    (input.fixedSpacerWidth ?? 0);
  const available = Math.round(effectiveBarWidth - reserved);
  return Math.max(IOS_TITLE_MENU_MIN_WIDTH, Math.min(IOS_TITLE_MENU_MAX_WIDTH, available));
}

export function resolveIosAppBarTrailing(input: {
  readonly actions: ReadonlyArray<AppBarAction>;
  readonly menus: ReadonlyArray<AppBarMenu>;
  readonly barWidth: number;
  readonly leadingCount: number;
  readonly reservedTrailingCount: number;
  readonly hasTitle: boolean;
  readonly forceOverflowAll: boolean;
  readonly moreActionsTitle: string;
  readonly resolveIcon: (icon: AppSymbolName) => string;
}): {
  readonly visibleActions: ReadonlyArray<AppBarAction>;
  readonly visibleMenus: ReadonlyArray<AppBarMenu>;
} {
  const pinnedActions = input.actions.filter(
    (action) => action.visibilityPriority === "high" && action.overflowOnly !== true,
  );
  const explicitOverflowActions = input.actions.filter((action) => action.overflowOnly === true);
  const overflowableActions = input.actions.filter(
    (action) => action.visibilityPriority !== "high" && action.overflowOnly !== true,
  );
  const overflowableCount =
    overflowableActions.length + explicitOverflowActions.length + input.menus.length;
  const totalCandidates = pinnedActions.length + overflowableCount;

  if (overflowableCount === 0) {
    return { visibleActions: input.actions, visibleMenus: input.menus };
  }

  const orderOverflowActions = (directSet: ReadonlySet<AppBarAction>) =>
    input.actions.filter(
      (action) =>
        action.overflowOnly === true ||
        (action.visibilityPriority !== "high" && !directSet.has(action)),
    );

  if (input.forceOverflowAll) {
    if (
      explicitOverflowActions.length === 0 &&
      overflowableActions.length === 0 &&
      input.menus.length <= 1
    ) {
      return { visibleActions: pinnedActions, visibleMenus: input.menus };
    }
    return buildOverflowResult({
      pinnedActions,
      directActions: [],
      overflowActions: orderOverflowActions(new Set()),
      directMenus: [],
      overflowMenus: input.menus,
      moreActionsTitle: input.moreActionsTitle,
      resolveIcon: input.resolveIcon,
    });
  }

  if (input.barWidth <= 0) {
    if (explicitOverflowActions.length === 0) {
      return { visibleActions: input.actions, visibleMenus: input.menus };
    }
    return buildOverflowResult({
      pinnedActions,
      directActions: overflowableActions,
      overflowActions: explicitOverflowActions,
      directMenus: input.menus,
      overflowMenus: [],
      moreActionsTitle: input.moreActionsTitle,
      resolveIcon: input.resolveIcon,
    });
  }

  const titleReservation = input.hasTitle ? IOS_MIN_TITLE_WIDTH + IOS_TITLE_HORIZONTAL_GAPS : 0;
  const availableTrailingWidth =
    input.barWidth -
    IOS_BAR_OUTER_MARGINS -
    input.leadingCount * IOS_LEADING_BUTTON_WIDTH -
    titleReservation;
  const rawSlots = Math.floor(availableTrailingWidth / IOS_TRAILING_BUTTON_WIDTH);
  const availableForActionsAndMenus = Math.max(
    pinnedActions.length + 1,
    rawSlots - input.reservedTrailingCount,
  );

  // Everything fits directly beside the title without crowding it (when no item requests overflowOnly).
  if (explicitOverflowActions.length === 0 && totalCandidates <= availableForActionsAndMenus) {
    return { visibleActions: input.actions, visibleMenus: input.menus };
  }

  // Never wrap a single non-overflowOnly item in an ellipsis menu (saves zero slots and adds a tap).
  if (explicitOverflowActions.length === 0 && overflowableCount <= 1) {
    return { visibleActions: input.actions, visibleMenus: input.menus };
  }

  // Reserve 1 slot for the ellipsis overflow button itself; pack any remaining slots in priority order.
  const directOverflowableSlots = Math.max(
    0,
    availableForActionsAndMenus - pinnedActions.length - 1,
  );
  const directActions = overflowableActions.slice(0, directOverflowableSlots);
  const overflowActions = orderOverflowActions(new Set(directActions));
  const remainingDirectSlots = Math.max(0, directOverflowableSlots - directActions.length);
  const directMenus = input.menus.slice(0, remainingDirectSlots);
  const overflowMenus = input.menus.slice(directMenus.length);

  return buildOverflowResult({
    pinnedActions,
    directActions,
    overflowActions,
    directMenus,
    overflowMenus,
    moreActionsTitle: input.moreActionsTitle,
    resolveIcon: input.resolveIcon,
  });
}

function buildOverflowResult(input: {
  readonly pinnedActions: ReadonlyArray<AppBarAction>;
  readonly directActions: ReadonlyArray<AppBarAction>;
  readonly overflowActions: ReadonlyArray<AppBarAction>;
  readonly directMenus: ReadonlyArray<AppBarMenu>;
  readonly overflowMenus: ReadonlyArray<AppBarMenu>;
  readonly moreActionsTitle: string;
  readonly resolveIcon: (icon: AppSymbolName) => string;
}): {
  readonly visibleActions: ReadonlyArray<AppBarAction>;
  readonly visibleMenus: ReadonlyArray<AppBarMenu>;
} {
  const visibleActions = [...input.pinnedActions, ...input.directActions];
  const allItemsShareBackground = [
    ...visibleActions,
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
    visibleActions,
    visibleMenus: [...input.directMenus, overflowMenu],
  };
}
