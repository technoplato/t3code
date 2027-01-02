import { buildCaptainQuickActions } from "@t3tools/client-runtime/captain-quick-actions";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  buildQuickActions,
  NEW_CHAT_SHORTCUT_HREF,
  QUOTA_SHORTCUT_HREF,
  quickActionsEqual,
  RECENTS_SHORTCUT_HREF,
  shortcutHref,
  UNREAD_NOTIFICATIONS_SHORTCUT_HREF,
} from "./appShortcuts";

const ENV_ID = EnvironmentId.make("a0dbf765-2746-4963-b6a6-1b6d112c00ed");

function sampleCaptains(count: number) {
  const all = buildCaptainQuickActions([
    {
      environmentId: ENV_ID,
      id: ThreadId.make("mcp:launch:chief01"),
      title: "captain of captains",
      captainKind: "chief",
      threadSearch: { activityAt: 100, opens: null },
    },
    {
      environmentId: ENV_ID,
      id: ThreadId.make("thread-alpha"),
      title: "captain alpha",
      subtitle: "workspace-a",
      projectId: ProjectId.make("proj-alpha"),
      projectIcon: { kind: "lucide", name: "terminal", color: "blue" },
      threadSearch: { activityAt: 500, opens: null },
    },
    {
      environmentId: ENV_ID,
      id: ThreadId.make("thread-beta"),
      title: "captain beta",
      subtitle: "workspace-b",
      projectId: ProjectId.make("proj-beta"),
      projectIcon: { kind: "lucide", name: "smartphone", color: "teal" },
      threadSearch: { activityAt: 400, opens: null },
    },
    {
      environmentId: ENV_ID,
      id: ThreadId.make("thread-gamma"),
      title: "captain gamma",
      projectId: ProjectId.make("proj-gamma"),
      projectIcon: { kind: "emoji", emoji: "🎙️" },
      threadSearch: { activityAt: 300, opens: null },
    },
    {
      environmentId: ENV_ID,
      id: ThreadId.make("thread-delta"),
      title: "captain delta",
      subtitle: "workspace-d",
      projectId: ProjectId.make("proj-delta"),
      projectIcon: { kind: "emoji", emoji: "🗄️" },
      threadSearch: { activityAt: 200, opens: null },
    },
  ]);
  return all.slice(0, count);
}

describe("shortcutHref", () => {
  it("accepts quick-action destinations and legacy/captain thread shortcuts, rejecting arbitrary paths", () => {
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
      shortcutHref({
        id: "x",
        title: "x",
        params: { href: `/threads/${ENV_ID}/mcp%3Alaunch%3Achief01` },
      }),
    ).toBe(`/threads/${ENV_ID}/mcp%3Alaunch%3Achief01`);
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
  it("keeps the exact 4 fallback iOS actions when zero active captains exist", () => {
    const actions = buildQuickActions("ios", undefined, 3, []);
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

    const caughtUp = buildQuickActions("ios", undefined, 0, []);
    expect(caughtUp[3]?.subtitle).toBe("All caught up");
  });

  it("places 1-2 active captains closest to the icon and keeps Show quota at outer slot 3", () => {
    const actions = buildQuickActions("ios", undefined, 5, sampleCaptains(2));
    expect(actions).toEqual([
      {
        id: `thread:/threads/${ENV_ID}/mcp%3Alaunch%3Achief01`,
        title: "captain of captains",
        subtitle: "Chief of captains",
        icon: "symbol:crown",
        params: { href: `/threads/${ENV_ID}/mcp%3Alaunch%3Achief01` },
      },
      {
        id: `thread:/threads/${ENV_ID}/thread-alpha`,
        title: "captain alpha",
        subtitle: "workspace-a",
        icon: "symbol:terminal",
        params: { href: `/threads/${ENV_ID}/thread-alpha` },
      },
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
    ]);
    for (const action of actions) {
      expect(shortcutHref(action)).toBe(action.params?.href);
    }
  });

  it("reserves Show quota at index 3 by default even with 5+ captains and uses distinct SF Symbols", () => {
    const actions = buildQuickActions("ios", undefined, 1, sampleCaptains(5));
    expect(actions).toEqual([
      {
        id: `thread:/threads/${ENV_ID}/mcp%3Alaunch%3Achief01`,
        title: "captain of captains",
        subtitle: "Chief of captains",
        icon: "symbol:crown",
        params: { href: `/threads/${ENV_ID}/mcp%3Alaunch%3Achief01` },
      },
      {
        id: `thread:/threads/${ENV_ID}/thread-alpha`,
        title: "captain alpha",
        subtitle: "workspace-a",
        icon: "symbol:terminal",
        params: { href: `/threads/${ENV_ID}/thread-alpha` },
      },
      {
        id: `thread:/threads/${ENV_ID}/thread-beta`,
        title: "captain beta",
        subtitle: "workspace-b",
        icon: "symbol:iphone",
        params: { href: `/threads/${ENV_ID}/thread-beta` },
      },
      {
        id: "usage",
        title: "Show quota",
        icon: "symbol:chart.bar.xaxis",
        params: { href: "/settings/usage?tab=limits" },
      },
    ]);
    const icons = actions.map((action) => action.icon);
    expect(new Set(icons).size).toBe(4);
  });

  it("honors custom configuredSlots on iOS so 4 explicit captains can replace Chief and Quota", () => {
    const actions = buildQuickActions("ios", undefined, 0, sampleCaptains(5), 4, [
      { kind: "captain", threadId: ThreadId.make("thread-alpha"), environmentId: ENV_ID },
      { kind: "captain", threadId: ThreadId.make("thread-beta"), environmentId: ENV_ID },
      { kind: "captain", threadId: ThreadId.make("thread-gamma"), environmentId: ENV_ID },
      { kind: "captain", threadId: ThreadId.make("thread-delta"), environmentId: ENV_ID },
    ]);
    expect(actions.map((action) => [action.title, action.icon])).toEqual([
      ["captain alpha", "symbol:terminal"],
      ["captain beta", "symbol:iphone"],
      ["captain gamma", "symbol:mic"],
      ["captain delta", "symbol:folder"],
    ]);
  });

  it("uses the Android launcher icon and clamps safely to platform maxCount", () => {
    const fallback = buildQuickActions("android", undefined, 2, []);
    expect(fallback).toEqual([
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

    const clampedToTwo = buildQuickActions("android", undefined, 0, sampleCaptains(5), 2);
    expect(clampedToTwo).toEqual([
      {
        id: `thread:/threads/${ENV_ID}/mcp%3Alaunch%3Achief01`,
        title: "captain of captains",
        icon: "shortcut_icon",
        params: { href: `/threads/${ENV_ID}/mcp%3Alaunch%3Achief01` },
      },
      {
        id: "usage",
        title: "Show quota",
        icon: "shortcut_icon",
        params: { href: "/settings/usage?tab=limits" },
      },
    ]);

    expect(buildQuickActions("android", undefined, 0, sampleCaptains(5), 0)).toEqual([]);
    expect(buildQuickActions("android", undefined, 0, sampleCaptains(5), 10)).toHaveLength(4);
    expect(quickActionsEqual(clampedToTwo, [...clampedToTwo])).toBe(true);
  });

  it("suppresses duplicate iOS subtitles and localizes blank captain titles", () => {
    const captains = buildCaptainQuickActions(
      [
        {
          environmentId: ENV_ID,
          id: ThreadId.make("thread-dup"),
          title: "workspace-a",
          subtitle: "workspace-a",
        },
        {
          environmentId: ENV_ID,
          id: ThreadId.make("thread-blank"),
          title: "   ",
        },
      ],
      { fallbackTitle: "" },
    );

    const actions = buildQuickActions("ios", undefined, 0, captains);
    expect(actions[0]).toMatchObject({ title: "Captain" });
    expect("subtitle" in actions[0]!).toBe(false);
    expect(actions[1]).toMatchObject({ title: "workspace-a" });
    expect("subtitle" in actions[1]!).toBe(false);
  });
});
