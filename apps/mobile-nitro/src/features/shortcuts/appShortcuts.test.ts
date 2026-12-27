import { describe, expect, it } from "vite-plus/test";
import { buildAppShortcutItems, shortcutHref, shortcutLink } from "./appShortcuts.ts";

describe("appShortcuts", () => {
  it("allowlists quick-action destinations and legacy thread shortcuts", () => {
    expect(shortcutHref("/new")).toBe("/new");
    expect(shortcutHref("/settings/usage?tab=limits")).toBe("/settings/usage?tab=limits");
    expect(shortcutHref("/settings/usage")).toBe("/settings/usage");
    expect(shortcutHref("/history")).toBe("/history");
    expect(shortcutHref("/recents")).toBe("/recents");
    expect(shortcutHref("/settings/unread-notifications")).toBe("/settings/unread-notifications");
    expect(shortcutHref("/threads/env-1/thread-1")).toBe("/threads/env-1/thread-1");
    expect(shortcutHref("/threads/env-1/thread-1?prompt=bad")).toBeNull();
    expect(shortcutHref("/settings/labs")).toBeNull();
    expect(shortcutHref("https://evil.example")).toBeNull();
    expect(shortcutHref(null)).toBeNull();
  });

  it("asks for the project first when New chat is started from the app icon", () => {
    const newChat = buildAppShortcutItems()[0];
    expect(shortcutLink(newChat?.href)).toEqual({ kind: "new-chat", chooseProject: true });
    expect(shortcutLink("/threads/env-1/thread-1")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-1",
    });
    expect(shortcutLink("/settings/labs")).toBeNull();
  });

  it("builds New chat, Show quota, Show recents, and Unread notifications with live subtitle", () => {
    expect(buildAppShortcutItems(undefined, 4)).toEqual([
      {
        id: "new-task",
        title: "New chat",
        subtitle: "",
        href: "/new",
        icon: "square.and.pencil",
      },
      {
        id: "usage",
        title: "Show quota",
        subtitle: "",
        href: "/settings/usage?tab=limits",
        icon: "chart.bar.xaxis",
      },
      {
        id: "recents",
        title: "Show recents",
        subtitle: "",
        href: "/history",
        icon: "clock.arrow.circlepath",
      },
      {
        id: "unread-notifications",
        title: "Unread notifications",
        subtitle: "4 unread",
        href: "/settings/unread-notifications",
        icon: "bell.badge",
      },
    ]);

    expect(buildAppShortcutItems(undefined, 0)[3]?.subtitle).toBe("All caught up");
  });
});
