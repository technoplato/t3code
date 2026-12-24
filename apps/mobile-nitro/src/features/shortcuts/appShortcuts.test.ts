import { describe, expect, it } from "vite-plus/test";
import { buildAppShortcutItems, shortcutHref } from "./appShortcuts.ts";

describe("appShortcuts", () => {
  it("allowlists quick-action destinations and legacy thread shortcuts", () => {
    expect(shortcutHref("/new")).toBe("/new");
    expect(shortcutHref("/settings/usage?tab=limits")).toBe("/settings/usage?tab=limits");
    expect(shortcutHref("/settings/usage")).toBe("/settings/usage");
    expect(shortcutHref("/history")).toBe("/history");
    expect(shortcutHref("/recents")).toBe("/recents");
    expect(shortcutHref("/threads/env-1/thread-1")).toBe("/threads/env-1/thread-1");
    expect(shortcutHref("/threads/env-1/thread-1?prompt=bad")).toBeNull();
    expect(shortcutHref("/settings/labs")).toBeNull();
    expect(shortcutHref("https://evil.example")).toBeNull();
    expect(shortcutHref(null)).toBeNull();
  });

  it("builds New chat, Show quota, and Show recents without hardcoded threads", () => {
    expect(buildAppShortcutItems()).toEqual([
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
    ]);
  });
});
