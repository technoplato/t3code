import { describe, expect, it } from "vite-plus/test";

import { EnvironmentId, ThreadId } from "@t3tools/contracts";

import type { RecentThreadShortcut } from "../../persistence/imperative";
import type { UnreadNotificationItem } from "../agent-awareness/unreadNotifications.logic";
import {
  buildIosUnreadNotificationQuickActions,
  shortcutHref,
  UNREAD_NOTIFICATIONS_SHORTCUT_HREF,
  withRecentThreadShortcut,
} from "./appShortcuts";

function thread(suffix: string, title = `Thread ${suffix}`): RecentThreadShortcut {
  return { environmentId: `env-${suffix}`, threadId: `thread-${suffix}`, title };
}

describe("withRecentThreadShortcut", () => {
  it("moves a reopened thread to the front without duplicating it", () => {
    const next = withRecentThreadShortcut([thread("a"), thread("b")], thread("b"));
    expect(next.map((entry) => entry.threadId)).toEqual(["thread-b", "thread-a"]);
  });
});

describe("shortcutHref", () => {
  it("accepts exactly the destinations shortcuts can produce", () => {
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/new" } })).toBe("/new");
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
  });
});

describe("buildIosUnreadNotificationQuickActions", () => {
  it("always exposes Unread notifications first and includes up to 3 top unread threads", () => {
    const empty = buildIosUnreadNotificationQuickActions([]);
    expect(empty).toHaveLength(1);
    expect(empty[0]?.params?.href).toBe("/settings/unread-notifications");
    expect(empty[0]?.icon).toBe("symbol:bell.badge");

    const unread: UnreadNotificationItem[] = [1, 2, 3, 4].map((index) => ({
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make(`thread-${index}`),
      title: `Task ${index}`,
      preview: null,
      kind: index === 1 ? "approval" : "completion",
      timestampMs: 1_700_000_000 + index,
      projectTitle: "t3code",
      environmentLabel: "M5",
      deepLink: `/threads/env-1/thread-${index}`,
      canMarkRead: index !== 1,
    }));

    const actions = buildIosUnreadNotificationQuickActions(unread);
    expect(actions).toHaveLength(4);
    expect(actions[0]?.params?.href).toBe("/settings/unread-notifications");
    expect(actions[0]?.subtitle).toBe("4 unread");
    expect(actions[1]?.title).toBe("Task 1");
    expect(actions[1]?.icon).toBe("symbol:exclamationmark.shield");
    expect(actions[1]?.params?.href).toBe("/threads/env-1/thread-1");
    expect(actions[3]?.params?.href).toBe("/threads/env-1/thread-3");
  });
});
