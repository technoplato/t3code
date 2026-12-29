import { unreadNotificationCountSubtitle } from "@t3tools/client-runtime/state/unread-notifications";
import type { Action } from "expo-quick-actions";
import { type M, mSource, msg } from "gt-react-native";

export const NEW_CHAT_SHORTCUT_ID = "new-task";
export const NEW_CHAT_SHORTCUT_HREF = "/new";

export const QUOTA_SHORTCUT_ID = "usage";
export const QUOTA_SHORTCUT_HREF = "/settings/usage?tab=limits";
const LEGACY_USAGE_SHORTCUT_HREF = "/settings/usage";

export const RECENTS_SHORTCUT_ID = "recents";
export const RECENTS_SHORTCUT_HREF = "/history";
const RECENTS_SHORTCUT_ALIAS_HREF = "/recents";

export const UNREAD_NOTIFICATIONS_SHORTCUT_ID = "unread-notifications";
export const UNREAD_NOTIFICATIONS_SHORTCUT_HREF = "/settings/unread-notifications";

const SHORTCUT_ICON = "shortcut_icon";

const THREAD_SHORTCUT_HREF_PATTERN = /^\/threads\/[^/?#]+\/[^/?#]+$/;

/** Allowlist shortcut and App Intent destinations so stale or malformed paths cannot navigate. */
export function allowedShortcutHref(href: unknown): string | null {
  if (typeof href !== "string") {
    return null;
  }

  return href === NEW_CHAT_SHORTCUT_HREF ||
    href === QUOTA_SHORTCUT_HREF ||
    href === LEGACY_USAGE_SHORTCUT_HREF ||
    href === RECENTS_SHORTCUT_HREF ||
    href === RECENTS_SHORTCUT_ALIAS_HREF ||
    href === UNREAD_NOTIFICATIONS_SHORTCUT_HREF ||
    THREAD_SHORTCUT_HREF_PATTERN.test(href)
    ? href
    : null;
}

/** Launcher shortcuts survive updates; allowlist destinations so malformed or stale paths cannot navigate. */
export function shortcutHref(action: Action): string | null {
  return allowedShortcutHref(action.params?.href);
}

/**
 * App-icon Quick Actions shown on long-press (iOS/iPadOS Home Screen & Dock, Android Launcher).
 * iOS renders index 0 closest to the icon (very bottom when in the Dock/bottom rows, top when near
 * the top edge): 1st New chat, 2nd Show quota, 3rd Show recents, 4th Unread notifications.
 */
export function buildQuickActions(
  platform: "ios" | "android",
  m: M = mSource,
  unreadCount = 0,
): Action[] {
  const ios = platform === "ios";
  const unreadSubtitle = unreadNotificationCountSubtitle(unreadCount, m);
  return [
    {
      id: NEW_CHAT_SHORTCUT_ID,
      title: m(msg("New chat")),
      icon: ios ? "symbol:square.and.pencil" : SHORTCUT_ICON,
      params: { href: NEW_CHAT_SHORTCUT_HREF },
    },
    {
      id: QUOTA_SHORTCUT_ID,
      title: m(msg("Show quota")),
      icon: ios ? "symbol:chart.bar.xaxis" : SHORTCUT_ICON,
      params: { href: QUOTA_SHORTCUT_HREF },
    },
    {
      id: RECENTS_SHORTCUT_ID,
      title: m(msg("Show recents")),
      icon: ios ? "symbol:clock.arrow.circlepath" : SHORTCUT_ICON,
      params: { href: RECENTS_SHORTCUT_HREF },
    },
    {
      id: UNREAD_NOTIFICATIONS_SHORTCUT_ID,
      title: m(msg("Unread notifications")),
      ...(ios ? { subtitle: unreadSubtitle } : {}),
      icon: ios ? "symbol:bell.badge" : SHORTCUT_ICON,
      params: { href: UNREAD_NOTIFICATIONS_SHORTCUT_HREF },
    },
  ];
}
