import type { Action } from "expo-quick-actions";
import { type M, mSource, msg } from "gt-react-native";
import type { NavigationState } from "@react-navigation/native";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";

import type { RecentThreadShortcut } from "../../persistence/imperative";
import type {
  UnreadNotificationItem,
  UnreadNotificationKind,
} from "../agent-awareness/unreadNotifications.logic";

const MAX_RECENT_THREAD_SHORTCUTS = 3;
const MAX_IOS_UNREAD_THREAD_SHORTCUTS = 3;

const NEW_TASK_SHORTCUT_ID = "new-task";
const NEW_TASK_SHORTCUT_HREF = "/new";

export const UNREAD_NOTIFICATIONS_SHORTCUT_ID = "unread-notifications";
export const UNREAD_NOTIFICATIONS_SHORTCUT_HREF = "/settings/unread-notifications";

const SHORTCUT_ICON = "shortcut_icon";

const THREAD_SHORTCUT_HREF_PATTERN = /^\/threads\/[^/?#]+\/[^/?#]+$/;

function threadShortcutHref(thread: RecentThreadShortcut): string {
  return `/threads/${encodeURIComponent(thread.environmentId)}/${encodeURIComponent(thread.threadId)}`;
}

function firstRouteParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return value ?? null;
}

/** Never throw: malformed deep-link or restored ids can fail schema constructors during root-stack render. */
export function activeThreadRef(state: NavigationState): ScopedThreadRef | null {
  const route = state.routes[state.index];
  if (route?.name !== "Thread") {
    return null;
  }

  try {
    const params = route.params as
      | {
          readonly environmentId?: string | string[];
          readonly threadId?: string | string[];
        }
      | undefined;
    const environmentId = firstRouteParam(params?.environmentId)?.trim();
    const threadId = firstRouteParam(params?.threadId)?.trim();
    if (!environmentId || !threadId) {
      return null;
    }

    return {
      environmentId: EnvironmentId.make(environmentId),
      threadId: ThreadId.make(threadId),
    };
  } catch {
    return null;
  }
}

function threadShortcutLabel(thread: RecentThreadShortcut, m: M): string {
  const title = thread.title.trim();
  return title.length > 0
    ? title
    : m(msg({ context: "fallback name for an untitled thread" })`Thread`);
}

/** Launcher shortcuts survive updates; allowlist destinations so malformed or stale paths cannot navigate. */
export function shortcutHref(action: Action): string | null {
  const href = action.params?.href;
  if (typeof href !== "string") {
    return null;
  }

  return href === NEW_TASK_SHORTCUT_HREF ||
    href === UNREAD_NOTIFICATIONS_SHORTCUT_HREF ||
    THREAD_SHORTCUT_HREF_PATTERN.test(href)
    ? href
    : null;
}

export function withRecentThreadShortcut(
  current: ReadonlyArray<RecentThreadShortcut>,
  opened: RecentThreadShortcut,
): ReadonlyArray<RecentThreadShortcut> {
  const existing = current.find(
    (thread) =>
      thread.environmentId === opened.environmentId && thread.threadId === opened.threadId,
  );
  const title = opened.title.trim().length > 0 ? opened.title : (existing?.title ?? opened.title);
  if (current[0] === existing && existing !== undefined && existing.title === title) {
    return current;
  }

  return [
    { environmentId: opened.environmentId, threadId: opened.threadId, title },
    ...current.filter((thread) => thread !== existing),
  ].slice(0, MAX_RECENT_THREAD_SHORTCUTS);
}

export function buildShortcutActions(recents: ReadonlyArray<RecentThreadShortcut>, m: M): Action[] {
  return [
    {
      id: NEW_TASK_SHORTCUT_ID,
      title: m(msg("New task")),
      icon: SHORTCUT_ICON,
      params: { href: NEW_TASK_SHORTCUT_HREF },
    },
    ...recents.slice(0, MAX_RECENT_THREAD_SHORTCUTS).map((thread): Action => ({
      // URI-encoded hrefs avoid env/thread id collisions that plain hyphen joins allow.
      id: `thread:${threadShortcutHref(thread)}`,
      title: threadShortcutLabel(thread, m),
      icon: SHORTCUT_ICON,
      params: { href: threadShortcutHref(thread) },
    })),
  ];
}

function iosUnreadKindIcon(kind: UnreadNotificationKind): Action["icon"] {
  switch (kind) {
    case "approval":
      return "symbol:exclamationmark.shield";
    case "input":
      return "symbol:questionmark.bubble";
    case "plan":
      return "symbol:doc.text";
    case "failure":
      return "symbol:exclamationmark.circle";
    case "completion":
      return "symbol:checkmark.circle";
  }
}

function iosUnreadKindLabel(kind: UnreadNotificationKind, m: M = mSource): string {
  switch (kind) {
    case "approval":
      return m(msg("Approval needed"));
    case "input":
      return m(msg("Input needed"));
    case "plan":
      return m(msg("Plan ready"));
    case "failure":
      return m(msg("Thread failed"));
    case "completion":
      return m(msg("Thread completed"));
  }
}

/**
 * iOS Home Screen Quick Actions shown on long-press of the app icon:
 * always offers "Unread notifications" (opening the dedicated Settings screen)
 * plus up to 3 top unread threads for direct one-tap jumps.
 */
export function buildIosUnreadNotificationQuickActions(
  unread: ReadonlyArray<UnreadNotificationItem>,
  m: M = mSource,
): Action[] {
  const count = unread.length;
  const overviewSubtitle = count > 0 ? m(msg`${{ count }} unread`) : m(msg("All caught up"));

  return [
    {
      id: UNREAD_NOTIFICATIONS_SHORTCUT_ID,
      title: m(msg("Unread notifications")),
      subtitle: overviewSubtitle,
      icon: "symbol:bell.badge",
      params: { href: UNREAD_NOTIFICATIONS_SHORTCUT_HREF },
    },
    ...unread.slice(0, MAX_IOS_UNREAD_THREAD_SHORTCUTS).map((item): Action => {
      const title =
        item.title.length > 0
          ? item.title
          : m(msg({ context: "fallback name for an untitled thread" })`Thread`);
      const statusLabel = iosUnreadKindLabel(item.kind, m);
      const subtitle = item.projectTitle ? `${statusLabel} · ${item.projectTitle}` : statusLabel;
      return {
        id: `unread:${item.deepLink}`,
        title,
        subtitle,
        icon: iosUnreadKindIcon(item.kind),
        params: { href: item.deepLink },
      };
    }),
  ];
}
