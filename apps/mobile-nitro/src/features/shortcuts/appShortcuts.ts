import { unreadNotificationCountSubtitle } from "@t3tools/client-runtime/state/unread-notifications";
import type { AppShortcutItem } from "app-t3platform";
import { msg } from "gt-i18n";

import { m, type MessageResolver } from "../../i18n/messages.ts";
import { parseAppLink, type AppLink } from "../../navigation/appLinks.ts";

const NEW_CHAT_SHORTCUT_ID = "new-task";
const NEW_CHAT_SHORTCUT_HREF = "/new";
const QUOTA_SHORTCUT_ID = "usage";
const QUOTA_SHORTCUT_HREF = "/settings/usage?tab=limits";
const LEGACY_USAGE_SHORTCUT_HREF = "/settings/usage";
const RECENTS_SHORTCUT_ID = "recents";
const RECENTS_SHORTCUT_HREF = "/history";
const RECENTS_SHORTCUT_ALIAS_HREF = "/recents";
const UNREAD_NOTIFICATIONS_SHORTCUT_ID = "unread-notifications";
const UNREAD_NOTIFICATIONS_SHORTCUT_HREF = "/settings/unread-notifications";
const THREAD_SHORTCUT_HREF_PATTERN = /^\/threads\/[^/?#]+\/[^/?#]+$/;

/** Launcher shortcuts survive updates; allowlist destinations so malformed or stale paths cannot navigate. */
export function shortcutHref(href: string | null | undefined): string | null {
  if (typeof href !== "string") return null;
  const trimmed = href.trim();
  return trimmed === NEW_CHAT_SHORTCUT_HREF ||
    trimmed === QUOTA_SHORTCUT_HREF ||
    trimmed === LEGACY_USAGE_SHORTCUT_HREF ||
    trimmed === RECENTS_SHORTCUT_HREF ||
    trimmed === RECENTS_SHORTCUT_ALIAS_HREF ||
    trimmed === UNREAD_NOTIFICATIONS_SHORTCUT_HREF ||
    THREAD_SHORTCUT_HREF_PATTERN.test(trimmed)
    ? trimmed
    : null;
}

/** New chat from outside the app (icon, shortcut, control): the project chooser comes first. */
export const NEW_CHAT_FROM_OUTSIDE = {
  kind: "new-chat",
  chooseProject: true,
} as const satisfies AppLink;

/** Where a quick action goes, or null for a path the app icon may not open. */
export function shortcutLink(rawHref: string | null | undefined): AppLink | null {
  const href = shortcutHref(rawHref);
  if (href === null) return null;
  return href === NEW_CHAT_SHORTCUT_HREF ? NEW_CHAT_FROM_OUTSIDE : parseAppLink(href);
}

/**
 * App-icon Quick Actions ordered for closest-to-icon priority on iOS (very bottom when in the
 * Dock/bottom rows): 1st New chat, 2nd Show quota, 3rd Show recents, 4th Unread notifications.
 */
export function buildAppShortcutItems(
  resolve: MessageResolver = m,
  unreadCount = 0,
): AppShortcutItem[] {
  const unreadSubtitle = unreadNotificationCountSubtitle(unreadCount, resolve);
  return [
    {
      id: NEW_CHAT_SHORTCUT_ID,
      title: resolve(msg("New chat")),
      subtitle: "",
      href: NEW_CHAT_SHORTCUT_HREF,
      icon: "square.and.pencil",
    },
    {
      id: QUOTA_SHORTCUT_ID,
      title: resolve(msg("Show quota")),
      subtitle: "",
      href: QUOTA_SHORTCUT_HREF,
      icon: "chart.bar.xaxis",
    },
    {
      id: RECENTS_SHORTCUT_ID,
      title: resolve(msg("Show recents")),
      subtitle: "",
      href: RECENTS_SHORTCUT_HREF,
      icon: "clock.arrow.circlepath",
    },
    {
      id: UNREAD_NOTIFICATIONS_SHORTCUT_ID,
      title: resolve(msg("Unread notifications")),
      subtitle: unreadSubtitle,
      href: UNREAD_NOTIFICATIONS_SHORTCUT_HREF,
      icon: "bell.badge",
    },
  ];
}
