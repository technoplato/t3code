import { describe, expect, it } from "vite-plus/test";

import {
  buildQuickActions,
  NEW_CHAT_SHORTCUT_HREF,
  QUOTA_SHORTCUT_HREF,
  RECENTS_SHORTCUT_HREF,
  shortcutHref,
  UNREAD_NOTIFICATIONS_SHORTCUT_HREF,
} from "./appShortcuts";

describe("shortcutHref", () => {
  it("accepts quick-action destinations and legacy thread/settings shortcuts, rejecting arbitrary paths", () => {
    expect(shortcutHref({ id: "x", title: "x", params: { href: NEW_CHAT_SHORTCUT_HREF } })).toBe(
      "/new",
    );
    expect(shortcutHref({ id: "x", title: "x", params: { href: QUOTA_SHORTCUT_HREF } })).toBe(
      "/settings/usage?tab=limits",
    );
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/settings/usage" } })).toBe(
      "/settings/usage",
    );
    expect(shortcutHref({ id: "x", title: "x", params: { href: RECENTS_SHORTCUT_HREF } })).toBe(
      "/history",
    );
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/recents" } })).toBe("/recents");
    expect(
      shortcutHref({
        id: "x",
        title: "x",
        params: { href: UNREAD_NOTIFICATIONS_SHORTCUT_HREF },
      }),
    ).toBe("/settings/unread-notifications");
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/threads/env-1/thread-2" } })).toBe(
      "/threads/env-1/thread-2",
    );
    expect(
      shortcutHref({ id: "x", title: "x", params: { href: "/threads/env%201/thread%2F2" } }),
    ).toBe("/threads/env%201/thread%2F2");
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/settings/labs" } })).toBeNull();
    expect(
      shortcutHref({ id: "x", title: "x", params: { href: "https://evil.example" } }),
    ).toBeNull();
  });
});

describe("buildQuickActions", () => {
  it("orders iOS actions for closest-to-icon priority: New chat, Show quota, Show recents, Unread notifications", () => {
    const actions = buildQuickActions("ios", undefined, 3);
    expect(actions).toEqual([
      {
        id: "new-task",
        title: "New chat",
        icon: "symbol:square.and.pencil",
        params: { href: "/new" },
      },
      {
        id: "usage",
        title: "Show quota",
        icon: "symbol:chart.bar.xaxis",
        params: { href: "/settings/usage?tab=limits" },
      },
      {
        id: "recents",
        title: "Show recents",
        icon: "symbol:clock.arrow.circlepath",
        params: { href: "/history" },
      },
      {
        id: "unread-notifications",
        title: "Unread notifications",
        subtitle: "3 unread",
        icon: "symbol:bell.badge",
        params: { href: "/settings/unread-notifications" },
      },
    ]);
    for (const action of actions) {
      expect(shortcutHref(action)).toBe(action.params?.href);
    }

    const caughtUp = buildQuickActions("ios", undefined, 0);
    expect(caughtUp[3]?.subtitle).toBe("All caught up");
  });

  it("uses the Android launcher icon and keeps the same four options", () => {
    const actions = buildQuickActions("android", undefined, 2);
    expect(actions).toEqual([
      {
        id: "new-task",
        title: "New chat",
        icon: "shortcut_icon",
        params: { href: "/new" },
      },
      {
        id: "usage",
        title: "Show quota",
        icon: "shortcut_icon",
        params: { href: "/settings/usage?tab=limits" },
      },
      {
        id: "recents",
        title: "Show recents",
        icon: "shortcut_icon",
        params: { href: "/history" },
      },
      {
        id: "unread-notifications",
        title: "Unread notifications",
        icon: "shortcut_icon",
        params: { href: "/settings/unread-notifications" },
      },
    ]);
  });
});
