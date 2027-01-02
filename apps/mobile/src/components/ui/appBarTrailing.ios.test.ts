import { describe, expect, it, vi } from "vite-plus/test";

import type { AppBarAction, AppBarMenu } from "./AppBar.types";
import type { AppSymbolName } from "./AppSymbol";
import {
  computePreferredTitleMenuWidth,
  resolveIosAppBarTrailing,
  resolveIosBarWidth,
} from "./appBarTrailing.ios";

const resolveIcon = (icon: AppSymbolName) => (typeof icon === "string" ? icon : icon.ios);

function threadBarInputs() {
  const noop = vi.fn();
  const actions: AppBarAction[] = [
    {
      identifier: "thread-history",
      accessibilityLabel: "History",
      icon: "clock.arrow.circlepath",
      visibilityPriority: "high",
      separateBackground: false,
      onPress: noop,
    },
    {
      identifier: "thread-artifacts",
      accessibilityLabel: "Artifacts & Media",
      icon: "photo.on.rectangle.angled",
      separateBackground: false,
      onPress: noop,
    },
    {
      identifier: "thread-files",
      accessibilityLabel: "Open files",
      icon: "folder",
      separateBackground: false,
      onPress: noop,
    },
  ];
  const menus: AppBarMenu[] = [
    {
      identifier: "thread-git",
      title: "Git controls",
      icon: "point.topleft.down.curvedto.point.bottomright.up",
      separateBackground: false,
      items: [{ id: "git-review", title: "Review changes", onPress: noop }],
    },
    {
      identifier: "thread-terminal",
      title: "Terminal",
      icon: "terminal",
      separateBackground: false,
      items: [{ id: "terminal-new", title: "Open new terminal", onPress: noop }],
    },
  ];
  return { actions, menus };
}

describe("resolveIosAppBarTrailing", () => {
  it.each([375, 390, 402, 440])(
    "pins History and overflows all other thread controls on portrait iPhone (%ipt)",
    (barWidth) => {
      const { actions, menus } = threadBarInputs();
      const result = resolveIosAppBarTrailing({
        actions,
        menus,
        barWidth,
        leadingCount: 1,
        reservedTrailingCount: 0,
        hasTitle: true,
        forceOverflowAll: false,
        moreActionsTitle: "More actions",
        resolveIcon,
      });

      expect(result.visibleActions.map((item) => item.identifier)).toEqual(["thread-history"]);
      expect(result.visibleMenus).toHaveLength(1);
      const overflow = result.visibleMenus[0]!;
      expect(overflow.identifier).toBe("app-bar-more-actions");
      expect(overflow.icon).toBe("ellipsis");
      expect(overflow.separateBackground).toBe(false);
      expect(overflow.items.map((item) => item.id)).toEqual([
        "thread-artifacts",
        "thread-files",
        "thread-git",
        "thread-terminal",
      ]);
    },
  );

  it.each([390, 402, 440])(
    "keeps pinned History directly visible even with 2 leading buttons (threadBelow / split) on %ipt bar",
    (barWidth) => {
      const { actions, menus } = threadBarInputs();
      const result = resolveIosAppBarTrailing({
        actions,
        menus,
        barWidth,
        leadingCount: 2,
        reservedTrailingCount: 0,
        hasTitle: true,
        forceOverflowAll: false,
        moreActionsTitle: "More actions",
        resolveIcon,
      });

      expect(result.visibleActions.map((item) => item.identifier)).toEqual(["thread-history"]);
      expect(result.visibleMenus.map((menu) => menu.identifier)).toEqual(["app-bar-more-actions"]);
      expect(result.visibleMenus[0]?.items.map((item) => item.id)).toEqual([
        "thread-artifacts",
        "thread-files",
        "thread-git",
        "thread-terminal",
      ]);
    },
  );

  it("falls back to 56pt trailing slots when any item does not share the glass pill", () => {
    const { actions, menus } = threadBarInputs();
    const separatedActions = actions.map((item, idx) =>
      idx === 1 ? { ...item, separateBackground: true } : item,
    );
    const result = resolveIosAppBarTrailing({
      actions: separatedActions,
      menus,
      barWidth: 390,
      leadingCount: 2,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: false,
      moreActionsTitle: "More actions",
      resolveIcon,
    });
    expect(result.visibleActions).toEqual([]);
    expect(result.visibleMenus.map((menu) => menu.identifier)).toEqual(["app-bar-more-actions"]);
  });

  it("unpacks extra controls progressively as horizontal room grows and drops overflow once all fit", () => {
    const { actions, menus } = threadBarInputs();

    // 460pt, 1 leading -> 3 slots: History + Artifacts + More actions (Files, Git, Terminal)
    const medium = resolveIosAppBarTrailing({
      actions,
      menus,
      barWidth: 460,
      leadingCount: 1,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: false,
      moreActionsTitle: "More actions",
      resolveIcon,
    });
    expect(medium.visibleActions.map((item) => item.identifier)).toEqual([
      "thread-history",
      "thread-artifacts",
    ]);
    expect(medium.visibleMenus.map((menu) => menu.identifier)).toEqual(["app-bar-more-actions"]);
    expect(medium.visibleMenus[0]?.items.map((item) => item.id)).toEqual([
      "thread-files",
      "thread-git",
      "thread-terminal",
    ]);

    // 520pt, 1 leading -> 4 slots: History + Artifacts + Files + More actions (Git, Terminal)
    const mediumWide = resolveIosAppBarTrailing({
      actions,
      menus,
      barWidth: 520,
      leadingCount: 1,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: false,
      moreActionsTitle: "More actions",
      resolveIcon,
    });
    expect(mediumWide.visibleActions.map((item) => item.identifier)).toEqual([
      "thread-history",
      "thread-artifacts",
      "thread-files",
    ]);
    expect(mediumWide.visibleMenus.map((menu) => menu.identifier)).toEqual([
      "app-bar-more-actions",
    ]);
    expect(mediumWide.visibleMenus[0]?.items.map((item) => item.id)).toEqual([
      "thread-git",
      "thread-terminal",
    ]);

    // 750pt (landscape iPhone) or 814pt (iPad split) -> all 5 direct, no overflow menu
    const wide = resolveIosAppBarTrailing({
      actions,
      menus,
      barWidth: 814,
      leadingCount: 2,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: false,
      moreActionsTitle: "More actions",
      resolveIcon,
    });
    expect(wide.visibleActions.map((item) => item.identifier)).toEqual([
      "thread-history",
      "thread-artifacts",
      "thread-files",
    ]);
    expect(wide.visibleMenus.map((menu) => menu.identifier)).toEqual([
      "thread-git",
      "thread-terminal",
    ]);
  });

  it("never wraps a single non-high item in an ellipsis menu when room fits pinned + 1", () => {
    const { actions } = threadBarInputs();
    const result = resolveIosAppBarTrailing({
      actions: actions.slice(0, 2),
      menus: [],
      barWidth: 390,
      leadingCount: 1,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: false,
      moreActionsTitle: "More actions",
      resolveIcon,
    });

    expect(result.visibleActions.map((item) => item.identifier)).toEqual([
      "thread-history",
      "thread-artifacts",
    ]);
    expect(result.visibleMenus).toEqual([]);
  });

  it("folds pinned History into More actions on 320pt iPad Slide Over (1 or 2 leading) so the title keeps readable width", () => {
    const { actions, menus } = threadBarInputs();
    for (const leadingCount of [1, 2]) {
      const result = resolveIosAppBarTrailing({
        actions,
        menus,
        barWidth: 320,
        leadingCount,
        reservedTrailingCount: 0,
        hasTitle: true,
        forceOverflowAll: false,
        moreActionsTitle: "More actions",
        resolveIcon,
      });

      expect(result.visibleActions).toEqual([]);
      expect(result.visibleMenus).toHaveLength(1);
      expect(result.visibleMenus[0]?.identifier).toBe("app-bar-more-actions");
      expect(result.visibleMenus[0]?.items.map((item) => item.id)).toEqual([
        "thread-history",
        "thread-artifacts",
        "thread-files",
        "thread-git",
        "thread-terminal",
      ]);
    }
  });

  it("folds pinned History into More actions on portrait iPhone at xxxLarge (1.35x) and accessibility-large (2.14x) Dynamic Type", () => {
    const { actions, menus } = threadBarInputs();
    for (const fontScale of [1.35, 2.14]) {
      const result = resolveIosAppBarTrailing({
        actions,
        menus,
        barWidth: 390,
        leadingCount: 1,
        reservedTrailingCount: 0,
        hasTitle: true,
        forceOverflowAll: false,
        fontScale,
        moreActionsTitle: "More actions",
        resolveIcon,
      });

      expect(result.visibleActions).toEqual([]);
      expect(result.visibleMenus).toHaveLength(1);
      expect(result.visibleMenus[0]?.items[0]?.id).toBe("thread-history");
    }
  });

  it("keeps Duo forceOverflowAll collapsing all non-high items while pinning History", () => {
    const { actions, menus } = threadBarInputs();
    const result = resolveIosAppBarTrailing({
      actions,
      menus,
      barWidth: 900,
      leadingCount: 1,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: true,
      moreActionsTitle: "More actions",
      resolveIcon,
    });

    expect(result.visibleActions.map((item) => item.identifier)).toEqual(["thread-history"]);
    expect(result.visibleMenus.map((menu) => menu.identifier)).toEqual(["app-bar-more-actions"]);
  });

  it("keeps overflowOnly actions inside the overflow menu even on wide bars", () => {
    const { actions, menus } = threadBarInputs();
    const withOverflowOnly: AppBarAction[] = [
      actions[0]!,
      {
        identifier: "thread-search",
        accessibilityLabel: "Search threads",
        icon: "magnifyingglass",
        overflowOnly: true,
        separateBackground: false,
        onPress: vi.fn(),
      },
      {
        identifier: "thread-new",
        accessibilityLabel: "New thread",
        icon: "square.and.pencil",
        overflowOnly: true,
        separateBackground: false,
        onPress: vi.fn(),
      },
      ...actions.slice(1),
    ];

    const wide = resolveIosAppBarTrailing({
      actions: withOverflowOnly,
      menus,
      barWidth: 900,
      leadingCount: 1,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: false,
      moreActionsTitle: "More actions",
      resolveIcon,
    });
    expect(wide.visibleActions.map((item) => item.identifier)).toEqual([
      "thread-history",
      "thread-artifacts",
      "thread-files",
    ]);
    expect(wide.visibleMenus.map((menu) => menu.identifier)).toEqual([
      "thread-git",
      "thread-terminal",
      "app-bar-more-actions",
    ]);
    expect(wide.visibleMenus.at(-1)?.items.map((item) => item.id)).toEqual([
      "thread-search",
      "thread-new",
    ]);
  });
});

describe("resolveIosBarWidth and computePreferredTitleMenuWidth", () => {
  it("subtracts the inspector width in split view and computes exact remaining title width", () => {
    const splitWidth = resolveIosBarWidth({
      windowWidth: 1194,
      horizontalSafeArea: 0,
      usesSplitView: true,
      contentPaneWidth: 814,
      auxiliaryPaneVisible: true,
      inspectorWidth: 320,
      ownsInspectorBar: false,
    });
    expect(splitWidth).toBe(494);

    // 402pt iPhone with Back (1) + [More | History] (2) -> 402 - 32 - 24 - 48 - 112 = 186pt
    expect(
      computePreferredTitleMenuWidth({
        barWidth: 402,
        leadingCount: 1,
        trailingCount: 2,
      }),
    ).toBe(186);

    // 390pt iPhone with 2 leading buttons (threadBelow) + 2 shared-pill trailing buttons (44pt each)
    expect(
      computePreferredTitleMenuWidth({
        barWidth: 390,
        leadingCount: 2,
        trailingCount: 2,
        trailingSlotWidth: 44,
      }),
    ).toBe(150);
  });
});
