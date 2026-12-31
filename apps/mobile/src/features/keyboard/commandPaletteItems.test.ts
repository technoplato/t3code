import { describe, expect, it } from "vite-plus/test";

import {
  filterCommandPaletteItems,
  filterCommandPaletteSubmenuItems,
  type CommandPaletteItem,
} from "./commandPaletteItems";

const NOW = Date.UTC(2026, 9, 23);

function item(
  key: string,
  title: string,
  kind: CommandPaletteItem["kind"],
  searchTerms: string[] = [],
  extra: Partial<CommandPaletteItem> = {},
): CommandPaletteItem {
  return {
    key,
    title,
    kind,
    searchTerms,
    ...(kind === "thread" ? { threadSearch: { title, activityAt: NOW } } : {}),
    run: () => {},
    ...extra,
  };
}

const items = [
  item("new", "New thread in…", "action", ["project", "create"]),
  item("settings", "Open settings", "action", ["preferences"]),
  item("snooze", "Snooze for…", "submenu", ["snooze", "later"], {
    submenuItems: [
      item("snooze:hour", "In 1 hour", "action", ["snooze", "hour"], {
        nestedTitle: "Snooze for In 1 hour",
      }),
      item("snooze:tomorrow", "Tomorrow", "action", ["snooze", "tomorrow"], {
        nestedTitle: "Snooze for Tomorrow",
      }),
    ],
  }),
  item("thinking", "Thinking", "submenu", ["thinking", "reasoning"], {
    submenuItems: [
      item("thinking:expanded", "Expanded", "action", ["expand thinking", "expanded"], {
        nestedTitle: "Expand thinking",
      }),
      item("thinking:hidden", "Hidden", "action", ["hide thinking", "hidden"], {
        nestedTitle: "Hide thinking",
      }),
    ],
  }),
  item("project", "Mobile app", "project", ["/workspaces/mobile", "new thread"]),
  item("siva:one", "Keyboard shortcuts", "thread"),
  item("mac:one", "Mobile app layout", "thread"),
];
const keys = (results: ReadonlyArray<{ readonly key: string }>) =>
  results.map((entry) => entry.key);

describe("filterCommandPaletteItems", () => {
  it("ranks like the web palette, whole words first, with every token required", () => {
    // A thread active today outranks a project that matches as well, but not
    // one whose whole name was typed.
    expect(keys(filterCommandPaletteItems(items, "mobile", [], NOW))).toEqual([
      "mac:one",
      "project",
    ]);
    expect(keys(filterCommandPaletteItems(items, " MOBILE app ", [], NOW))).toEqual([
      "project",
      "mac:one",
    ]);
    expect(keys(filterCommandPaletteItems(items, "keyboard short", [], NOW))).toEqual(["siva:one"]);
  });

  it("lists message matches after the other results, once, except in actions-only mode", () => {
    const results = filterCommandPaletteItems(items, "layout", ["siva:one", "mac:one"], NOW);
    expect(results.map((entry) => [entry.key, entry.fromMessages ?? false])).toEqual([
      ["mac:one", false],
      ["siva:one", true],
    ]);
    expect(filterCommandPaletteItems(items, "> layout", ["siva:one"], NOW)).toEqual([]);
  });

  it("surfaces submenu choices directly from root search and filters inside an open submenu", () => {
    // Typing just the submenu stem keeps the submenu row rather than flooding presets.
    expect(keys(filterCommandPaletteItems(items, "snooze", [], NOW))).toEqual(["snooze"]);
    // Typing past the stem surfaces the exact preset from root.
    expect(keys(filterCommandPaletteItems(items, "snooze tomorrow", [], NOW))).toContain(
      "snooze:tomorrow",
    );
    expect(keys(filterCommandPaletteItems(items, "expand thinking", [], NOW))).toContain(
      "thinking:expanded",
    );

    const snoozeChildren = items.find((entry) => entry.key === "snooze")?.submenuItems ?? [];
    expect(keys(filterCommandPaletteSubmenuItems(snoozeChildren, ""))).toEqual([
      "snooze:hour",
      "snooze:tomorrow",
    ]);
    expect(keys(filterCommandPaletteSubmenuItems(snoozeChildren, "tom"))).toEqual([
      "snooze:tomorrow",
    ]);
  });

  it("ranks captains strictly at the top for empty and search queries without duplicates", () => {
    const withCaptains = [
      ...items,
      item("mac:cap-t3", "Captain Mobile", "thread", [], {
        captainKind: "project",
        threadSearch: { title: "Captain Mobile", activityAt: NOW, captainKind: "project" },
      }),
      item("mac:chief", "Chief Mobile", "thread", [], {
        captainKind: "chief",
        threadSearch: { title: "Chief Mobile", activityAt: NOW - 10_000, captainKind: "chief" },
      }),
    ];

    expect(keys(filterCommandPaletteItems(withCaptains, "", [], NOW)).slice(0, 3)).toEqual([
      "mac:chief",
      "mac:cap-t3",
      "new",
    ]);
    const searched = filterCommandPaletteItems(withCaptains, "mobile", ["mac:cap-t3"], NOW);
    expect(keys(searched).slice(0, 2)).toEqual(["mac:chief", "mac:cap-t3"]);
    expect(new Set(keys(searched)).size).toBe(searched.length);
    expect(filterCommandPaletteItems(withCaptains, ">mobile", [], NOW)).toEqual([]);
  });
});
