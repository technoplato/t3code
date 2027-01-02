export type ChatHeaderTier = "wide" | "compact" | "narrow";

/** Minimum usable inner width (px) for the full single-row desktop chat header. */
export const CHAT_HEADER_WIDE_MIN_WIDTH = 580;

/** Extra width (px) required for the wide single-row tier while an inline guest-share pill is active. */
export const CHAT_HEADER_GUEST_SHARE_EXTRA_WIDTH = 160;

/** Minimum usable inner width (px) for the 2-line compact header with visible panel controls. */
export const CHAT_HEADER_COMPACT_MIN_WIDTH = 380;

/**
 * Width (px) saved in the chat header when the inline right panel owns the window's top-right
 * controls (leaving only 1 thread-panel toggle instead of 3 panel toggles over the chat header).
 */
export const CHAT_HEADER_INLINE_RIGHT_PANEL_SAVINGS = 72;

export interface ResolveChatHeaderTierInput {
  /**
   * Usable inner width inside `<header data-chat-header>` (the ChatHeader container's width,
   * already excluding macOS traffic-light/sidebar inset, pop-out inset, and Windows `.wco` inset,
   * and before ChatHeader's own panel-controls padding reservation).
   * Non-positive values (unmeasured / SSR) fall back to `"wide"`.
   */
  readonly innerWidth: number;
  readonly hasGuestShare?: boolean | undefined;
  readonly inlineRightPanelOwnsTitleBar?: boolean | undefined;
}

export interface ChatHeaderLayoutPlan {
  readonly tier: ChatHeaderTier;
  /** Inline `project / title`, stacked compact subtitle, or compact favicon + overflow menu info. */
  readonly projectPlacement: "inline" | "subtitle" | "menu";
  /** Collapse History, Artifacts, Share, and GuestShare into a single overflow menu trigger. */
  readonly collapseThreadTools: boolean;
  /** Collapse fixed panel layout controls into the overflow menu so `pr-0` reclaims full width. */
  readonly collapsePanelControls: boolean;
  /** Move the `From <machine>` origin badge out of the inline title row into tooltip / overflow menu. */
  readonly collapseLinkOrigin: boolean;
  /** Allow long thread/captain titles to wrap cleanly across two tight lines at narrow widths. */
  readonly allowTwoLineTitle: boolean;
}

export function resolveChatHeaderTier(input: ResolveChatHeaderTierInput): ChatHeaderTier {
  if (!Number.isFinite(input.innerWidth) || input.innerWidth <= 0) {
    return "wide";
  }
  if (input.innerWidth < CHAT_HEADER_COMPACT_MIN_WIDTH) {
    return "narrow";
  }
  const panelSavings = input.inlineRightPanelOwnsTitleBar
    ? CHAT_HEADER_INLINE_RIGHT_PANEL_SAVINGS
    : 0;
  const wideMinWidth =
    CHAT_HEADER_WIDE_MIN_WIDTH -
    panelSavings +
    (input.hasGuestShare ? CHAT_HEADER_GUEST_SHARE_EXTRA_WIDTH : 0);
  if (input.innerWidth < wideMinWidth) {
    return "compact";
  }
  return "wide";
}

export function planChatHeaderLayout(input: ResolveChatHeaderTierInput): ChatHeaderLayoutPlan {
  const tier = resolveChatHeaderTier(input);
  if (tier === "narrow") {
    return {
      tier,
      projectPlacement: "menu",
      collapseThreadTools: true,
      collapsePanelControls: true,
      collapseLinkOrigin: true,
      allowTwoLineTitle: true,
    };
  }
  if (tier === "compact") {
    return {
      tier,
      projectPlacement: "subtitle",
      collapseThreadTools: true,
      collapsePanelControls: false,
      collapseLinkOrigin: true,
      allowTwoLineTitle: false,
    };
  }
  return {
    tier,
    projectPlacement: "inline",
    collapseThreadTools: false,
    collapsePanelControls: false,
    collapseLinkOrigin: false,
    allowTwoLineTitle: false,
  };
}

/**
 * Native navigation-bar geometry constants shared by `apps/mobile` and `apps/mobile-nitro`.
 */
export const IOS_HEADER_SLOT_METRICS = {
  barOuterMargins: 32,
  titleHorizontalGaps: 24,
  chromeOverheadWidth: 56,
  leadingSlotWidth: 48,
  trailingSlotWidth: 56,
  /** Width per button inside a shared iOS Liquid Glass pill (no inter-pill gap). */
  pinnedTrailingSlotWidth: 44,
  minTitleWidth: 176,
  minPinnedTitleWidth: 148,
  titleMenuMinWidth: 140,
  titleMenuMaxWidth: 480,
} as const;

export const ANDROID_HEADER_SLOT_METRICS = {
  barOuterMargins: 16,
  titleHorizontalGaps: 12,
  chromeOverheadWidth: 28,
  leadingSlotWidth: 48,
  trailingSlotWidth: 48,
  minTitleWidth: 176,
  minPinnedTitleWidth: 152,
} as const;

export interface ResolveHeaderTrailingSlotsInput {
  /** Total width of the navigation bar in logical px/pt/dp. Non-positive values stay uncollapsed. */
  readonly barWidth: number;
  /** Bar outer horizontal margins + title-to-button horizontal gaps. */
  readonly chromeOverheadWidth: number;
  /** Width already consumed by leading controls (back, sidebar toggle, close). */
  readonly leadingWidth: number;
  /** Target minimum readable width reserved for the title before unpacking extra trailing buttons. */
  readonly minTitleWidth: number;
  /**
   * Hard floor for title width below which even high-priority ("pinned") actions fold into the
   * single overflow menu button (e.g. 320pt iPad Slide Over or large Dynamic Type).
   * Defaults to `Math.round(minTitleWidth * 0.84)`.
   */
  readonly minPinnedTitleWidth?: number | undefined;
  /** Width of one trailing button slot. */
  readonly trailingSlotWidth: number;
  /**
   * Width of one slot when evaluating whether pinned high-priority actions fit beside the overflow
   * button (e.g. 44pt inside a shared iOS Liquid Glass pill). Defaults to `trailingSlotWidth`.
   */
  readonly pinnedTrailingSlotWidth?: number | undefined;
  /** Fixed trailing controls rendered outside overflow (e.g. confirm, close inspector, search/filter). */
  readonly reservedTrailingCount: number;
  /** Whether the bar displays a title (when false, title width is not reserved). */
  readonly hasTitle: boolean;
  /** High-priority actions (e.g. History) kept ahead of normal actions while room allows. */
  readonly pinnedCount: number;
  /** Standard overflowable items (actions + menus) packed in priority order. */
  readonly overflowableCount: number;
  /** Items forced into the overflow menu (`overflowOnly: true`). */
  readonly explicitOverflowCount: number;
  /** Collapse all non-pinned overflowable items regardless of bar width (e.g. iPhone Duo rail). */
  readonly forceOverflowAll: boolean;
  /**
   * Text / Dynamic Type scale factor (1.0 default, 1.35 xxxLarge, 2.14 accessibility-large).
   * Gently scales the reserved title width (clamped to `[1, 1.5]`) so larger text gets more room.
   */
  readonly fontScale?: number | undefined;
}

export interface HeaderTrailingSlotPlan {
  readonly directPinnedCount: number;
  readonly directOverflowableCount: number;
  readonly showOverflowButton: boolean;
  readonly availableSlots: number;
}

export function resolveHeaderTrailingSlots(
  input: ResolveHeaderTrailingSlotsInput,
): HeaderTrailingSlotPlan {
  const pinnedCount = Math.max(0, Math.floor(input.pinnedCount));
  const overflowableCount = Math.max(0, Math.floor(input.overflowableCount));
  const explicitOverflowCount = Math.max(0, Math.floor(input.explicitOverflowCount));
  const reservedTrailingCount = Math.max(0, Math.floor(input.reservedTrailingCount));
  const totalNonExplicit = pinnedCount + overflowableCount;
  const totalCandidates = totalNonExplicit + explicitOverflowCount;

  if (totalCandidates === 0) {
    return {
      directPinnedCount: 0,
      directOverflowableCount: 0,
      showOverflowButton: false,
      availableSlots: 0,
    };
  }

  if (input.forceOverflowAll) {
    if (explicitOverflowCount === 0 && overflowableCount <= 1) {
      return {
        directPinnedCount: pinnedCount,
        directOverflowableCount: overflowableCount,
        showOverflowButton: false,
        availableSlots: pinnedCount + overflowableCount,
      };
    }
    return {
      directPinnedCount: pinnedCount,
      directOverflowableCount: 0,
      showOverflowButton: true,
      availableSlots: pinnedCount + 1,
    };
  }

  if (!Number.isFinite(input.barWidth) || input.barWidth <= 0) {
    return {
      directPinnedCount: pinnedCount,
      directOverflowableCount: overflowableCount,
      showOverflowButton: explicitOverflowCount > 0,
      availableSlots: totalNonExplicit + (explicitOverflowCount > 0 ? 1 : 0),
    };
  }

  const clampedFontScale =
    input.fontScale !== undefined && Number.isFinite(input.fontScale)
      ? Math.min(1.5, Math.max(1, input.fontScale))
      : 1;
  const scaledMinTitleWidth = input.hasTitle ? input.minTitleWidth * clampedFontScale : 0;
  const basePinnedFloor = input.minPinnedTitleWidth ?? Math.round(input.minTitleWidth * 0.84);
  const scaledMinPinnedTitleWidth = input.hasTitle ? basePinnedFloor * clampedFontScale : 0;
  const slotWidth = Math.max(1, input.trailingSlotWidth);
  const pinnedSlotWidth = Math.max(1, input.pinnedTrailingSlotWidth ?? slotWidth);
  const nonTrailingOverhead = input.chromeOverheadWidth + Math.max(0, input.leadingWidth);

  const reservedTrailingWidth = reservedTrailingCount * slotWidth;
  const slotsAtMinTitle = Math.floor(
    (input.barWidth - nonTrailingOverhead - reservedTrailingWidth - scaledMinTitleWidth) /
      slotWidth,
  );
  const slotsAtPinnedFloor = Math.floor(
    (input.barWidth - nonTrailingOverhead - reservedTrailingWidth - scaledMinPinnedTitleWidth) /
      pinnedSlotWidth,
  );

  // Never wrap a single non-explicit item inside an ellipsis menu (saves zero slots).
  if (explicitOverflowCount === 0 && totalCandidates <= 1) {
    return {
      directPinnedCount: pinnedCount,
      directOverflowableCount: overflowableCount,
      showOverflowButton: false,
      availableSlots: Math.max(1, slotsAtMinTitle),
    };
  }

  // Everything fits directly beside the title without violating the target title width.
  if (explicitOverflowCount === 0 && totalCandidates <= slotsAtMinTitle) {
    return {
      directPinnedCount: pinnedCount,
      directOverflowableCount: overflowableCount,
      showOverflowButton: false,
      availableSlots: slotsAtMinTitle,
    };
  }

  const overflowSlotCount = 1;
  const maxDirectPinned =
    pinnedCount > 0
      ? Math.max(0, Math.min(pinnedCount, slotsAtPinnedFloor - overflowSlotCount))
      : 0;

  // Ultra-narrow bars (e.g. 320pt iPad Slide Over, 2 leading buttons, or large Dynamic Type):
  // fold pinned secondary actions into the single overflow button so the title stays readable.
  if (maxDirectPinned < pinnedCount) {
    // Never wrap a single non-explicit item inside an ellipsis menu (saves zero slots).
    if (explicitOverflowCount === 0 && pinnedCount - maxDirectPinned + overflowableCount <= 1) {
      return {
        directPinnedCount: pinnedCount,
        directOverflowableCount: overflowableCount,
        showOverflowButton: false,
        availableSlots: Math.max(pinnedCount + overflowableCount, slotsAtPinnedFloor),
      };
    }
    return {
      directPinnedCount: maxDirectPinned,
      directOverflowableCount: 0,
      showOverflowButton: true,
      availableSlots: Math.max(1, maxDirectPinned + overflowSlotCount),
    };
  }

  // Never wrap a single non-explicit overflowable item in an ellipsis menu alongside pinned items.
  if (explicitOverflowCount === 0 && overflowableCount <= 1) {
    return {
      directPinnedCount: pinnedCount,
      directOverflowableCount: overflowableCount,
      showOverflowButton: false,
      availableSlots: Math.max(pinnedCount + overflowableCount, slotsAtMinTitle),
    };
  }

  const directOverflowableCount = Math.max(
    0,
    Math.min(overflowableCount, slotsAtMinTitle - pinnedCount - overflowSlotCount),
  );
  if (explicitOverflowCount === 0 && directOverflowableCount >= overflowableCount) {
    return {
      directPinnedCount: pinnedCount,
      directOverflowableCount: overflowableCount,
      showOverflowButton: false,
      availableSlots: slotsAtMinTitle,
    };
  }

  return {
    directPinnedCount: pinnedCount,
    directOverflowableCount,
    showOverflowButton: true,
    availableSlots: Math.max(pinnedCount + overflowSlotCount, slotsAtMinTitle),
  };
}

export interface PartitionHeaderTrailingItemsInput<
  TAction extends {
    readonly visibilityPriority?: "high" | "default";
    readonly overflowOnly?: boolean;
  },
  TMenu,
> {
  readonly actions: ReadonlyArray<TAction>;
  readonly menus: ReadonlyArray<TMenu>;
  readonly barWidth: number;
  readonly chromeOverheadWidth: number;
  readonly leadingWidth: number;
  readonly minTitleWidth: number;
  readonly minPinnedTitleWidth?: number | undefined;
  readonly trailingSlotWidth: number;
  readonly pinnedTrailingSlotWidth?: number | undefined;
  readonly reservedTrailingCount: number;
  readonly hasTitle: boolean;
  readonly forceOverflowAll: boolean;
  readonly fontScale?: number | undefined;
}

export interface PartitionedHeaderTrailingItems<TAction, TMenu> {
  readonly visibleActions: ReadonlyArray<TAction>;
  readonly overflowActions: ReadonlyArray<TAction>;
  readonly visibleMenus: ReadonlyArray<TMenu>;
  readonly overflowMenus: ReadonlyArray<TMenu>;
  readonly showOverflowButton: boolean;
  readonly plan: HeaderTrailingSlotPlan;
}

export function partitionHeaderTrailingItems<
  TAction extends {
    readonly visibilityPriority?: "high" | "default";
    readonly overflowOnly?: boolean;
  },
  TMenu,
>(
  input: PartitionHeaderTrailingItemsInput<TAction, TMenu>,
): PartitionedHeaderTrailingItems<TAction, TMenu> {
  const pinnedActions = input.actions.filter(
    (action) => action.visibilityPriority === "high" && action.overflowOnly !== true,
  );
  const explicitOverflowActions = input.actions.filter((action) => action.overflowOnly === true);
  const overflowableActions = input.actions.filter(
    (action) => action.visibilityPriority !== "high" && action.overflowOnly !== true,
  );

  const plan = resolveHeaderTrailingSlots({
    barWidth: input.barWidth,
    chromeOverheadWidth: input.chromeOverheadWidth,
    leadingWidth: input.leadingWidth,
    minTitleWidth: input.minTitleWidth,
    ...(input.minPinnedTitleWidth === undefined
      ? {}
      : { minPinnedTitleWidth: input.minPinnedTitleWidth }),
    trailingSlotWidth: input.trailingSlotWidth,
    ...(input.pinnedTrailingSlotWidth === undefined
      ? {}
      : { pinnedTrailingSlotWidth: input.pinnedTrailingSlotWidth }),
    reservedTrailingCount: input.reservedTrailingCount,
    hasTitle: input.hasTitle,
    pinnedCount: pinnedActions.length,
    overflowableCount: overflowableActions.length + input.menus.length,
    explicitOverflowCount: explicitOverflowActions.length,
    forceOverflowAll: input.forceOverflowAll,
    ...(input.fontScale === undefined ? {} : { fontScale: input.fontScale }),
  });

  if (!plan.showOverflowButton) {
    return {
      visibleActions: input.actions,
      overflowActions: [],
      visibleMenus: input.menus,
      overflowMenus: [],
      showOverflowButton: false,
      plan,
    };
  }

  const directPinned = pinnedActions.slice(0, plan.directPinnedCount);
  const foldedPinned = pinnedActions.slice(plan.directPinnedCount);
  const directOverflowableActions = overflowableActions.slice(0, plan.directOverflowableCount);
  const remainingDirectSlots = Math.max(
    0,
    plan.directOverflowableCount - directOverflowableActions.length,
  );
  const visibleMenus = input.menus.slice(0, remainingDirectSlots);
  const overflowMenus = input.menus.slice(visibleMenus.length);

  const visibleActionSet = new Set<TAction>([...directPinned, ...directOverflowableActions]);
  const foldedPinnedSet = new Set<TAction>(foldedPinned);
  const remainingOverflowActions = input.actions.filter(
    (action) => !visibleActionSet.has(action) && !foldedPinnedSet.has(action),
  );

  return {
    visibleActions: [...directPinned, ...directOverflowableActions],
    overflowActions: [...foldedPinned, ...remainingOverflowActions],
    visibleMenus,
    overflowMenus,
    showOverflowButton: true,
    plan,
  };
}

export function computePreferredHeaderTitleWidth(input: {
  readonly barWidth: number;
  readonly defaultBarWidth?: number;
  readonly chromeOverheadWidth?: number;
  readonly leadingCount: number;
  readonly leadingSlotWidth?: number;
  readonly trailingCount: number;
  readonly trailingSlotWidth?: number;
  readonly fixedSpacerWidth?: number;
  readonly minWidth?: number;
  readonly maxWidth?: number;
}): number {
  const effectiveBarWidth = input.barWidth > 0 ? input.barWidth : (input.defaultBarWidth ?? 402);
  const chromeOverhead = input.chromeOverheadWidth ?? IOS_HEADER_SLOT_METRICS.chromeOverheadWidth;
  const leadingSlotWidth = input.leadingSlotWidth ?? IOS_HEADER_SLOT_METRICS.leadingSlotWidth;
  const trailingSlotWidth = input.trailingSlotWidth ?? IOS_HEADER_SLOT_METRICS.trailingSlotWidth;
  const minWidth = input.minWidth ?? IOS_HEADER_SLOT_METRICS.titleMenuMinWidth;
  const maxWidth = input.maxWidth ?? IOS_HEADER_SLOT_METRICS.titleMenuMaxWidth;
  const reserved =
    chromeOverhead +
    input.leadingCount * leadingSlotWidth +
    input.trailingCount * trailingSlotWidth +
    (input.fixedSpacerWidth ?? 0);
  const available = Math.round(effectiveBarWidth - reserved);
  return Math.max(minWidth, Math.min(maxWidth, available));
}
