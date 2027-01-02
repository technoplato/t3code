import { describe, expect, it, vi } from "vite-plus/test";

import {
  OVERFLOW_ACTION_PREFIX,
  OVERFLOW_MENU_PREFIX,
  planNitroNavigationBarTrailing,
  type NitroHeaderMenu,
} from "./navigationBarLayout.ts";

function threadMenus(): NitroHeaderMenu[] {
  const noop = vi.fn();
  return [
    {
      id: "git",
      title: "Git controls",
      icon: "point.topleft.down.curvedto.point.bottomright.up",
      items: [{ id: "git-review", title: "Review changes", icon: "doc.text", onPress: noop }],
    },
    {
      id: "terminal",
      title: "Terminal",
      icon: "terminal",
      items: [{ id: "terminal-new", title: "New terminal", icon: "plus", onPress: noop }],
    },
  ];
}

describe("planNitroNavigationBarTrailing", () => {
  it("folds Files, Git, Terminal, Browser into More actions on 390pt iPhone so title keeps >= 230pt", () => {
    const result = planNitroNavigationBarTrailing({
      os: "ios",
      barWidth: 390,
      leadingCount: 1,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: false,
      fontScale: 1,
      actions: [
        { id: "browser", title: "View browser", systemImage: "globe" },
        { id: "files", title: "Files", systemImage: "folder" },
      ],
      menus: threadMenus(),
      menusFirst: false,
      androidMenuButtons: false,
      moreActionsTitle: "More actions",
    });

    expect(result.effectiveActions).toEqual([]);
    expect(result.effectiveMenuTitle).toBe("More actions");
    expect(result.effectiveMenuItems.map((item) => item.id)).toEqual([
      `${OVERFLOW_ACTION_PREFIX}browser`,
      `${OVERFLOW_ACTION_PREFIX}files`,
      `${OVERFLOW_MENU_PREFIX}git\x1FGit controls\x1Fpoint.topleft.down.curvedto.point.bottomright.up\x1Fgit-review`,
      `${OVERFLOW_MENU_PREFIX}terminal\x1FTerminal\x1Fterminal\x1Fterminal-new`,
    ]);
  });

  it("encodes iOS folded submenu metadata with \\x1F even when titles or item ids contain colons", () => {
    const noop = vi.fn();
    const result = planNitroNavigationBarTrailing({
      os: "ios",
      barWidth: 390,
      leadingCount: 1,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: false,
      fontScale: 1,
      actions: [{ id: "files", title: "Files", systemImage: "folder" }],
      menus: [
        {
          id: "git",
          title: "Git: main",
          icon: "arrow.triangle.branch",
          items: [{ id: "git:review:all", title: "Review: all", icon: "doc.text", onPress: noop }],
        },
      ],
      menusFirst: false,
      androidMenuButtons: false,
      moreActionsTitle: "More actions",
    });

    expect(result.effectiveMenuItems.map((item) => item.id)).toEqual([
      `${OVERFLOW_ACTION_PREFIX}files`,
      `${OVERFLOW_MENU_PREFIX}git\x1FGit: main\x1Farrow.triangle.branch\x1Fgit:review:all`,
    ]);
  });

  it("keeps all direct buttons on wide iPad split (814pt)", () => {
    const result = planNitroNavigationBarTrailing({
      os: "ios",
      barWidth: 814,
      leadingCount: 2,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: false,
      fontScale: 1,
      actions: [{ id: "files", title: "Files", systemImage: "folder" }],
      menus: threadMenus(),
      menusFirst: false,
      androidMenuButtons: false,
      moreActionsTitle: "More actions",
    });

    expect(result.effectiveActions.map((action) => action.id)).toEqual([
      "files",
      "__menu__:git",
      "__menu__:terminal",
    ]);
    expect(result.effectiveMenuTitle).toBeUndefined();
  });

  it("caps Android 360dp phone to 1 direct action + More (leaving >= 188dp for title) and folds all at 1.35x text scale", () => {
    const actions = [
      { id: "files", title: "Files", systemImage: "folder" },
      { id: "git", title: "Git", systemImage: "arrow.triangle.branch" },
      { id: "terminal", title: "Terminal", systemImage: "terminal" },
    ];
    const standard = planNitroNavigationBarTrailing({
      os: "android",
      barWidth: 360,
      leadingCount: 1,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: false,
      fontScale: 1,
      actions,
      menus: threadMenus(),
      menusFirst: false,
      androidMenuButtons: false,
      moreActionsTitle: "More actions",
    });
    expect(standard.effectiveActions.map((action) => action.id)).toEqual(["files"]);
    expect(standard.effectiveMenuItems.map((item) => item.id)).toEqual([
      `${OVERFLOW_ACTION_PREFIX}git`,
      `${OVERFLOW_ACTION_PREFIX}terminal`,
      "git-review",
      "terminal-new",
    ]);

    const largeText = planNitroNavigationBarTrailing({
      os: "android",
      barWidth: 360,
      leadingCount: 1,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: false,
      fontScale: 1.35,
      actions,
      menus: threadMenus(),
      menusFirst: false,
      androidMenuButtons: false,
      moreActionsTitle: "More actions",
    });
    expect(largeText.effectiveActions).toEqual([]);
    expect(largeText.effectiveMenuItems.map((item) => item.id)).toEqual([
      `${OVERFLOW_ACTION_PREFIX}files`,
      `${OVERFLOW_ACTION_PREFIX}git`,
      `${OVERFLOW_ACTION_PREFIX}terminal`,
      "git-review",
      "terminal-new",
    ]);
  });

  it("pins History directly on 390pt iPhone (1 or 2 leading) and 360dp Android while folding at 320pt or 1.35x", () => {
    const actions = [
      { id: "history", title: "History", systemImage: "clock.arrow.circlepath" },
      { id: "files", title: "Files", systemImage: "folder" },
    ];
    for (const leadingCount of [1, 2]) {
      const ios = planNitroNavigationBarTrailing({
        os: "ios",
        barWidth: 390,
        leadingCount,
        reservedTrailingCount: 0,
        hasTitle: true,
        forceOverflowAll: false,
        fontScale: 1,
        actions,
        menus: threadMenus(),
        menusFirst: false,
        androidMenuButtons: false,
        moreActionsTitle: "More actions",
      });
      expect(ios.effectiveActions.map((action) => action.id)).toEqual(["history"]);
      expect(ios.effectiveMenuTitle).toBe("More actions");
    }

    const slideOver = planNitroNavigationBarTrailing({
      os: "ios",
      barWidth: 320,
      leadingCount: 1,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: false,
      fontScale: 1,
      actions,
      menus: threadMenus(),
      menusFirst: false,
      androidMenuButtons: false,
      moreActionsTitle: "More actions",
    });
    expect(slideOver.effectiveActions).toEqual([]);
    expect(slideOver.effectiveMenuItems[0]?.id).toBe(`${OVERFLOW_ACTION_PREFIX}history`);

    const android = planNitroNavigationBarTrailing({
      os: "android",
      barWidth: 360,
      leadingCount: 1,
      reservedTrailingCount: 0,
      hasTitle: true,
      forceOverflowAll: false,
      fontScale: 1,
      actions,
      menus: threadMenus(),
      menusFirst: false,
      androidMenuButtons: false,
      moreActionsTitle: "More actions",
    });
    expect(android.effectiveActions.map((action) => action.id)).toEqual(["history"]);
  });
});
