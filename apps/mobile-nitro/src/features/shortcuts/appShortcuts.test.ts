import { buildCaptainQuickActions } from "@t3tools/client-runtime/captain-quick-actions";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import {
  appShortcutItemsEqual,
  buildAppShortcutItems,
  shortcutHref,
  shortcutLink,
} from "./appShortcuts.ts";

const ENV_ID = EnvironmentId.make("a0dbf765-2746-4963-b6a6-1b6d112c00ed");

function sampleCaptains(count: number) {
  return buildCaptainQuickActions([
    {
      environmentId: ENV_ID,
      id: ThreadId.make("mcp:launch:chief01"),
      title: "captain of captains",
      captainKind: "chief",
      threadSearch: { activityAt: 100, opens: null },
    },
    {
      environmentId: ENV_ID,
      id: ThreadId.make("thread-t3"),
      title: "captain t3",
      subtitle: "t3code",
      threadSearch: { activityAt: 500, opens: null },
    },
    {
      environmentId: ENV_ID,
      id: ThreadId.make("thread-tandem"),
      title: "captain tandem",
      subtitle: "Tandem",
      threadSearch: { activityAt: 400, opens: null },
    },
    {
      environmentId: ENV_ID,
      id: ThreadId.make("thread-silvia"),
      title: "captain silvia",
      threadSearch: { activityAt: 300, opens: null },
    },
    {
      environmentId: ENV_ID,
      id: ThreadId.make("thread-death"),
      title: "captain death",
      subtitle: "death",
      threadSearch: { activityAt: 200, opens: null },
    },
  ]).slice(0, count);
}

describe("appShortcuts", () => {
  it("allowlists quick-action destinations and captain thread shortcuts including mcp:launch:*", () => {
    expect(shortcutHref("/new")).toBe("/new");
    expect(shortcutHref("/settings/usage?tab=limits")).toBe("/settings/usage?tab=limits");
    expect(shortcutHref("/settings/usage")).toBe("/settings/usage");
    expect(shortcutHref("/history")).toBe("/history");
    expect(shortcutHref("/recents")).toBe("/recents");
    expect(shortcutHref("/settings/unread-notifications")).toBe("/settings/unread-notifications");
    expect(shortcutHref("/threads/env-1/thread-1")).toBe("/threads/env-1/thread-1");
    expect(shortcutHref(`/threads/${ENV_ID}/mcp%3Alaunch%3Achief01`)).toBe(
      `/threads/${ENV_ID}/mcp%3Alaunch%3Achief01`,
    );
    expect(shortcutHref("/threads/env-1/thread-1?prompt=bad")).toBeNull();
    expect(shortcutHref("/settings/labs")).toBeNull();
    expect(shortcutHref("https://evil.example")).toBeNull();
    expect(shortcutHref(null)).toBeNull();
  });

  it("resolves New chat and captain thread links including URL-encoded mcp:launch:* IDs", () => {
    const newChat = buildAppShortcutItems()[0];
    expect(shortcutLink(newChat?.href)).toEqual({ kind: "new-chat", chooseProject: true });
    expect(shortcutLink("/threads/env-1/thread-1")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-1",
    });
    expect(shortcutLink(`/threads/${ENV_ID}/mcp%3Alaunch%3Achief01`)).toEqual({
      kind: "thread",
      environmentId: ENV_ID,
      threadId: "mcp:launch:chief01",
    });
    expect(shortcutLink("/settings/labs")).toBeNull();
  });

  it("keeps the 4 fallback actions when zero active captains exist", () => {
    expect(buildAppShortcutItems(undefined, 4, [])).toEqual([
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

    expect(buildAppShortcutItems(undefined, 0, [])[3]?.subtitle).toBe("All caught up");
  });

  it("places 1-3 captains closest to the icon at index 0..N-1 and fills outer slots with fallbacks", () => {
    const items = buildAppShortcutItems(undefined, 2, sampleCaptains(2));
    expect(items).toEqual([
      {
        id: `thread:/threads/${ENV_ID}/mcp%3Alaunch%3Achief01`,
        title: "captain of captains",
        subtitle: "Chief of captains",
        href: `/threads/${ENV_ID}/mcp%3Alaunch%3Achief01`,
        icon: "crown",
      },
      {
        id: `thread:/threads/${ENV_ID}/thread-t3`,
        title: "captain t3",
        subtitle: "t3code",
        href: `/threads/${ENV_ID}/thread-t3`,
        icon: "star.circle",
      },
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
    ]);
    for (const item of items) {
      expect(shortcutLink(item.href)).not.toBeNull();
    }
  });

  it("caps 5+ captains to the top 4 (Chief at index 0 closest to icon)", () => {
    const items = buildAppShortcutItems(undefined, 0, sampleCaptains(5));
    expect(items.map((item) => [item.title, item.subtitle, item.icon])).toEqual([
      ["captain of captains", "Chief of captains", "crown"],
      ["captain t3", "t3code", "star.circle"],
      ["captain tandem", "Tandem", "star.circle"],
      ["captain silvia", "Captain", "star.circle"],
    ]);
    expect(appShortcutItemsEqual(items, [...items])).toBe(true);
  });

  it("suppresses duplicate subtitles and localizes blank captain titles", () => {
    const captains = buildCaptainQuickActions(
      [
        {
          environmentId: ENV_ID,
          id: ThreadId.make("thread-dup"),
          title: "t3code",
          subtitle: "t3code",
        },
        {
          environmentId: ENV_ID,
          id: ThreadId.make("thread-blank"),
          title: "   ",
        },
      ],
      { fallbackTitle: "" },
    );

    const items = buildAppShortcutItems(undefined, 0, captains);
    expect(items[0]).toMatchObject({ title: "Captain", subtitle: "" });
    expect(items[1]).toMatchObject({ title: "t3code", subtitle: "" });
  });
});
