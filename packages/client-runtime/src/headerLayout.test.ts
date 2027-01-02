import { describe, expect, it } from "vite-plus/test";

import {
  ANDROID_HEADER_SLOT_METRICS,
  IOS_HEADER_SLOT_METRICS,
  computePreferredHeaderTitleWidth,
  partitionHeaderTrailingItems,
  planChatHeaderLayout,
  resolveChatHeaderTier,
  resolveHeaderTrailingSlots,
} from "./headerLayout.ts";

describe("planChatHeaderLayout / resolveChatHeaderTier", () => {
  it.each([
    {
      name: "320px web (56px left + 12px right => 252px inner)",
      innerWidth: 252,
      expectedTier: "narrow",
      expectedProjectPlacement: "menu",
      collapseThreadTools: true,
      collapsePanelControls: true,
      allowTwoLineTitle: true,
    },
    {
      name: "400px macOS Electron collapsed sidebar (134px left + 12px right => 254px inner)",
      innerWidth: 254,
      expectedTier: "narrow",
      expectedProjectPlacement: "menu",
      collapseThreadTools: true,
      collapsePanelControls: true,
      allowTwoLineTitle: true,
    },
    {
      name: "400px Windows .wco Electron (56px left + 150px right => 194px inner)",
      innerWidth: 194,
      expectedTier: "narrow",
      expectedProjectPlacement: "menu",
      collapseThreadTools: true,
      collapsePanelControls: true,
      allowTwoLineTitle: true,
    },
    {
      name: "400px web (56px left + 12px right => 332px inner)",
      innerWidth: 332,
      expectedTier: "narrow",
      expectedProjectPlacement: "menu",
      collapseThreadTools: true,
      collapsePanelControls: true,
      allowTwoLineTitle: true,
    },
    {
      name: "360px split column beside inline right panel (320px inner)",
      innerWidth: 320,
      inlineRightPanelOwnsTitleBar: true,
      expectedTier: "narrow",
      expectedProjectPlacement: "menu",
      collapseThreadTools: true,
      collapsePanelControls: true,
      allowTwoLineTitle: true,
    },
    {
      name: "520px web (56px left + 12px right => 452px inner)",
      innerWidth: 452,
      expectedTier: "compact",
      expectedProjectPlacement: "subtitle",
      collapseThreadTools: true,
      collapsePanelControls: false,
      allowTwoLineTitle: false,
    },
    {
      name: "580px macOS Electron (134px left + 12px right => 434px inner)",
      innerWidth: 434,
      expectedTier: "compact",
      expectedProjectPlacement: "subtitle",
      collapseThreadTools: true,
      collapsePanelControls: false,
      allowTwoLineTitle: false,
    },
    {
      name: "900px macOS Electron (134px left + 20px right => 746px inner)",
      innerWidth: 746,
      expectedTier: "wide",
      expectedProjectPlacement: "inline",
      collapseThreadTools: false,
      collapsePanelControls: false,
      allowTwoLineTitle: false,
    },
    {
      name: "640px inner with active GuestShareIndicator collapses thread tools into compact",
      innerWidth: 640,
      hasGuestShare: true,
      expectedTier: "compact",
      expectedProjectPlacement: "subtitle",
      collapseThreadTools: true,
      collapsePanelControls: false,
      allowTwoLineTitle: false,
    },
    {
      name: "760px inner with active GuestShareIndicator stays wide",
      innerWidth: 760,
      hasGuestShare: true,
      expectedTier: "wide",
      expectedProjectPlacement: "inline",
      collapseThreadTools: false,
      collapsePanelControls: false,
      allowTwoLineTitle: false,
    },
    {
      name: "520px inner when inline right panel owns top-right controls stays wide",
      innerWidth: 520,
      inlineRightPanelOwnsTitleBar: true,
      expectedTier: "wide",
      expectedProjectPlacement: "inline",
      collapseThreadTools: false,
      collapsePanelControls: false,
      allowTwoLineTitle: false,
    },
    {
      name: "unmeasured (0px) defaults safely to wide",
      innerWidth: 0,
      expectedTier: "wide",
      expectedProjectPlacement: "inline",
      collapseThreadTools: false,
      collapsePanelControls: false,
      allowTwoLineTitle: false,
    },
  ])("$name", (scenario) => {
    const plan = planChatHeaderLayout({
      innerWidth: scenario.innerWidth,
      hasGuestShare: scenario.hasGuestShare,
      inlineRightPanelOwnsTitleBar: scenario.inlineRightPanelOwnsTitleBar,
    });
    expect(plan.tier).toBe(scenario.expectedTier);
    expect(plan.projectPlacement).toBe(scenario.expectedProjectPlacement);
    expect(plan.collapseThreadTools).toBe(scenario.collapseThreadTools);
    expect(plan.collapsePanelControls).toBe(scenario.collapsePanelControls);
    expect(plan.allowTwoLineTitle).toBe(scenario.allowTwoLineTitle);
  });

  it("handles NaN / negative widths safely", () => {
    expect(resolveChatHeaderTier({ innerWidth: Number.NaN })).toBe("wide");
    expect(resolveChatHeaderTier({ innerWidth: -10 })).toBe("wide");
  });
});

describe("resolveHeaderTrailingSlots / partitionHeaderTrailingItems", () => {
  const sampleActions = [
    { id: "history", visibilityPriority: "high" as const },
    { id: "artifacts" },
    { id: "files" },
  ];
  const sampleMenus = [{ id: "git" }, { id: "terminal" }];

  it("folds pinned History into More actions on 320pt iPad Slide Over (1 or 2 leading buttons)", () => {
    for (const leadingCount of [1, 2]) {
      const partitioned = partitionHeaderTrailingItems({
        actions: sampleActions,
        menus: sampleMenus,
        barWidth: 320,
        chromeOverheadWidth: IOS_HEADER_SLOT_METRICS.chromeOverheadWidth,
        leadingWidth: leadingCount * IOS_HEADER_SLOT_METRICS.leadingSlotWidth,
        minTitleWidth: IOS_HEADER_SLOT_METRICS.minTitleWidth,
        minPinnedTitleWidth: IOS_HEADER_SLOT_METRICS.minPinnedTitleWidth,
        trailingSlotWidth: IOS_HEADER_SLOT_METRICS.trailingSlotWidth,
        reservedTrailingCount: 0,
        hasTitle: true,
        forceOverflowAll: false,
      });

      expect(partitioned.visibleActions).toEqual([]);
      expect(partitioned.visibleMenus).toEqual([]);
      expect(partitioned.showOverflowButton).toBe(true);
      expect(partitioned.overflowActions.map((item) => item.id)).toEqual([
        "history",
        "artifacts",
        "files",
      ]);
      expect(partitioned.overflowMenus.map((item) => item.id)).toEqual(["git", "terminal"]);
    }
  });

  it("folds pinned History into More actions on 390pt iPhone at large Dynamic Type (xxxLarge / 214%)", () => {
    for (const fontScale of [1.35, 2.14]) {
      const partitioned = partitionHeaderTrailingItems({
        actions: sampleActions,
        menus: sampleMenus,
        barWidth: 390,
        chromeOverheadWidth: IOS_HEADER_SLOT_METRICS.chromeOverheadWidth,
        leadingWidth: IOS_HEADER_SLOT_METRICS.leadingSlotWidth,
        minTitleWidth: IOS_HEADER_SLOT_METRICS.minTitleWidth,
        minPinnedTitleWidth: IOS_HEADER_SLOT_METRICS.minPinnedTitleWidth,
        trailingSlotWidth: IOS_HEADER_SLOT_METRICS.trailingSlotWidth,
        reservedTrailingCount: 0,
        hasTitle: true,
        forceOverflowAll: false,
        fontScale,
      });

      expect(partitioned.visibleActions).toEqual([]);
      expect(partitioned.showOverflowButton).toBe(true);
      expect(partitioned.overflowActions[0]?.id).toBe("history");
    }
  });

  it("keeps History + More on 375–440pt portrait iPhone at default font scale", () => {
    for (const barWidth of [375, 390, 402, 440]) {
      const partitioned = partitionHeaderTrailingItems({
        actions: sampleActions,
        menus: sampleMenus,
        barWidth,
        chromeOverheadWidth: IOS_HEADER_SLOT_METRICS.chromeOverheadWidth,
        leadingWidth: IOS_HEADER_SLOT_METRICS.leadingSlotWidth,
        minTitleWidth: IOS_HEADER_SLOT_METRICS.minTitleWidth,
        minPinnedTitleWidth: IOS_HEADER_SLOT_METRICS.minPinnedTitleWidth,
        trailingSlotWidth: IOS_HEADER_SLOT_METRICS.trailingSlotWidth,
        pinnedTrailingSlotWidth: IOS_HEADER_SLOT_METRICS.pinnedTrailingSlotWidth,
        reservedTrailingCount: 0,
        hasTitle: true,
        forceOverflowAll: false,
      });

      expect(partitioned.visibleActions.map((item) => item.id)).toEqual(["history"]);
      expect(partitioned.visibleMenus).toEqual([]);
      expect(partitioned.showOverflowButton).toBe(true);
    }
  });

  it("keeps pinned History directly visible with 2 leading buttons (threadBelow / split) at 390–440pt", () => {
    for (const barWidth of [390, 402, 410, 440]) {
      const partitioned = partitionHeaderTrailingItems({
        actions: sampleActions,
        menus: sampleMenus,
        barWidth,
        chromeOverheadWidth: IOS_HEADER_SLOT_METRICS.chromeOverheadWidth,
        leadingWidth: 2 * IOS_HEADER_SLOT_METRICS.leadingSlotWidth,
        minTitleWidth: IOS_HEADER_SLOT_METRICS.minTitleWidth,
        minPinnedTitleWidth: IOS_HEADER_SLOT_METRICS.minPinnedTitleWidth,
        trailingSlotWidth: IOS_HEADER_SLOT_METRICS.trailingSlotWidth,
        pinnedTrailingSlotWidth: IOS_HEADER_SLOT_METRICS.pinnedTrailingSlotWidth,
        reservedTrailingCount: 0,
        hasTitle: true,
        forceOverflowAll: false,
      });

      expect(partitioned.visibleActions.map((item) => item.id)).toEqual(["history"]);
      expect(partitioned.showOverflowButton).toBe(true);
    }
  });

  it("caps Android 360dp phone to History + More (folding Artifacts, Files, Git, Terminal) and folds History at 1.35x+", () => {
    const standard = partitionHeaderTrailingItems({
      actions: sampleActions,
      menus: sampleMenus,
      barWidth: 360,
      chromeOverheadWidth: ANDROID_HEADER_SLOT_METRICS.chromeOverheadWidth,
      leadingWidth: ANDROID_HEADER_SLOT_METRICS.leadingSlotWidth,
      minTitleWidth: ANDROID_HEADER_SLOT_METRICS.minTitleWidth,
      minPinnedTitleWidth: ANDROID_HEADER_SLOT_METRICS.minPinnedTitleWidth,
      trailingSlotWidth: ANDROID_HEADER_SLOT_METRICS.trailingSlotWidth,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: false,
      fontScale: 1,
    });
    expect(standard.visibleActions.map((item) => item.id)).toEqual(["history"]);
    expect(standard.visibleMenus).toEqual([]);
    expect(standard.showOverflowButton).toBe(true);
    expect(standard.overflowActions.map((item) => item.id)).toEqual(["artifacts", "files"]);
    expect(standard.overflowMenus.map((item) => item.id)).toEqual(["git", "terminal"]);

    const largeText = partitionHeaderTrailingItems({
      actions: sampleActions,
      menus: sampleMenus,
      barWidth: 360,
      chromeOverheadWidth: ANDROID_HEADER_SLOT_METRICS.chromeOverheadWidth,
      leadingWidth: ANDROID_HEADER_SLOT_METRICS.leadingSlotWidth,
      minTitleWidth: ANDROID_HEADER_SLOT_METRICS.minTitleWidth,
      minPinnedTitleWidth: ANDROID_HEADER_SLOT_METRICS.minPinnedTitleWidth,
      trailingSlotWidth: ANDROID_HEADER_SLOT_METRICS.trailingSlotWidth,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: false,
      fontScale: 1.35,
    });
    expect(largeText.visibleActions).toEqual([]);
    expect(largeText.showOverflowButton).toBe(true);
    expect(largeText.overflowActions.map((item) => item.id)).toEqual([
      "history",
      "artifacts",
      "files",
    ]);
  });

  it("unpacks all controls on wide tablets (>=640dp Android / >=814pt iPad)", () => {
    const androidTablet = partitionHeaderTrailingItems({
      actions: sampleActions,
      menus: sampleMenus,
      barWidth: 640,
      chromeOverheadWidth: ANDROID_HEADER_SLOT_METRICS.chromeOverheadWidth,
      leadingWidth: ANDROID_HEADER_SLOT_METRICS.leadingSlotWidth,
      minTitleWidth: ANDROID_HEADER_SLOT_METRICS.minTitleWidth,
      minPinnedTitleWidth: ANDROID_HEADER_SLOT_METRICS.minPinnedTitleWidth,
      trailingSlotWidth: ANDROID_HEADER_SLOT_METRICS.trailingSlotWidth,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: false,
    });
    expect(androidTablet.showOverflowButton).toBe(false);
    expect(androidTablet.visibleActions.map((item) => item.id)).toEqual([
      "history",
      "artifacts",
      "files",
    ]);
    expect(androidTablet.visibleMenus.map((item) => item.id)).toEqual(["git", "terminal"]);
  });

  it("never wraps a single non-explicit trailing item in an ellipsis menu", () => {
    const single = resolveHeaderTrailingSlots({
      barWidth: 320,
      chromeOverheadWidth: IOS_HEADER_SLOT_METRICS.chromeOverheadWidth,
      leadingWidth: IOS_HEADER_SLOT_METRICS.leadingSlotWidth,
      minTitleWidth: IOS_HEADER_SLOT_METRICS.minTitleWidth,
      trailingSlotWidth: IOS_HEADER_SLOT_METRICS.trailingSlotWidth,
      reservedTrailingCount: 0,
      hasTitle: true,
      pinnedCount: 0,
      overflowableCount: 1,
      explicitOverflowCount: 0,
      forceOverflowAll: false,
    });
    expect(single.showOverflowButton).toBe(false);
    expect(single.directOverflowableCount).toBe(1);

    // 2 pinned items with slotsAtMinTitle == 1 and slotsAtPinnedFloor == 2 must stay direct
    // instead of rendering [pinned0, ...] with a single pinned item wrapped in the ellipsis menu.
    const twoPinned = resolveHeaderTrailingSlots({
      barWidth: 375,
      chromeOverheadWidth: IOS_HEADER_SLOT_METRICS.chromeOverheadWidth,
      leadingWidth: IOS_HEADER_SLOT_METRICS.leadingSlotWidth,
      minTitleWidth: IOS_HEADER_SLOT_METRICS.minTitleWidth,
      minPinnedTitleWidth: IOS_HEADER_SLOT_METRICS.minPinnedTitleWidth,
      trailingSlotWidth: IOS_HEADER_SLOT_METRICS.trailingSlotWidth,
      reservedTrailingCount: 0,
      hasTitle: true,
      pinnedCount: 2,
      overflowableCount: 0,
      explicitOverflowCount: 0,
      forceOverflowAll: false,
    });
    expect(twoPinned.showOverflowButton).toBe(false);
    expect(twoPinned.directPinnedCount).toBe(2);
    expect(twoPinned.directOverflowableCount).toBe(0);
  });

  it("charges reservedTrailingCount at standard trailingSlotWidth, not shared-pill width", () => {
    // 390pt bar, 1 leading (48pt), chrome (56pt), minPinnedTitle (148pt) => 138pt remaining.
    // Charging 1 reserved trailing button at 56pt leaves 82pt (< 2 * 44pt = 88pt), so History folds
    // into overflow rather than squeezing the title below minPinnedTitleWidth.
    const partitioned = partitionHeaderTrailingItems({
      actions: sampleActions,
      menus: sampleMenus,
      barWidth: 390,
      chromeOverheadWidth: IOS_HEADER_SLOT_METRICS.chromeOverheadWidth,
      leadingWidth: IOS_HEADER_SLOT_METRICS.leadingSlotWidth,
      minTitleWidth: IOS_HEADER_SLOT_METRICS.minTitleWidth,
      minPinnedTitleWidth: IOS_HEADER_SLOT_METRICS.minPinnedTitleWidth,
      trailingSlotWidth: IOS_HEADER_SLOT_METRICS.trailingSlotWidth,
      pinnedTrailingSlotWidth: IOS_HEADER_SLOT_METRICS.pinnedTrailingSlotWidth,
      reservedTrailingCount: 1,
      hasTitle: true,
      forceOverflowAll: false,
    });
    expect(partitioned.visibleActions).toEqual([]);
    expect(partitioned.showOverflowButton).toBe(true);
  });

  it("computes preferred header title width clamped cleanly", () => {
    expect(
      computePreferredHeaderTitleWidth({
        barWidth: 402,
        leadingCount: 1,
        trailingCount: 2,
      }),
    ).toBe(186);
    expect(
      computePreferredHeaderTitleWidth({
        barWidth: 320,
        leadingCount: 2,
        trailingCount: 1,
      }),
    ).toBe(140);
  });
});
