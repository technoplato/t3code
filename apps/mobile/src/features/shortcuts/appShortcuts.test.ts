import { buildCaptainQuickActions } from "@t3tools/client-runtime/captain-quick-actions";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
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

  it("places 1-3 active captains at index 0..N-1 closest to the icon and fills outer slots with fallbacks", () => {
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
        id: `thread:/threads/${ENV_ID}/thread-t3`,
        title: "captain t3",
        subtitle: "t3code",
        icon: "symbol:star.circle",
        params: { href: `/threads/${ENV_ID}/thread-t3` },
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

  it("fills all 4 slots with top 4 ranked captains (Chief at index 0) when 5+ captains exist", () => {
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
        id: `thread:/threads/${ENV_ID}/thread-t3`,
        title: "captain t3",
        subtitle: "t3code",
        icon: "symbol:star.circle",
        params: { href: `/threads/${ENV_ID}/thread-t3` },
      },
      {
        id: `thread:/threads/${ENV_ID}/thread-tandem`,
        title: "captain tandem",
        subtitle: "Tandem",
        icon: "symbol:star.circle",
        params: { href: `/threads/${ENV_ID}/thread-tandem` },
      },
      {
        id: `thread:/threads/${ENV_ID}/thread-silvia`,
        title: "captain silvia",
        subtitle: "Captain",
        icon: "symbol:star.circle",
        params: { href: `/threads/${ENV_ID}/thread-silvia` },
      },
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
        id: `thread:/threads/${ENV_ID}/thread-t3`,
        title: "captain t3",
        icon: "shortcut_icon",
        params: { href: `/threads/${ENV_ID}/thread-t3` },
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

    const actions = buildQuickActions("ios", undefined, 0, captains);
    expect(actions[0]).toMatchObject({ title: "Captain" });
    expect("subtitle" in actions[0]!).toBe(false);
    expect(actions[1]).toMatchObject({ title: "t3code" });
    expect("subtitle" in actions[1]!).toBe(false);
  });
});
