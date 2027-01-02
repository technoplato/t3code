import {
  clampMobileQuickActionCount,
  MAX_MOBILE_QUICK_ACTIONS,
  type CaptainQuickAction,
} from "@t3tools/client-runtime/captain-quick-actions";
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

export function quickActionsEqual(
  left: ReadonlyArray<Action>,
  right: ReadonlyArray<Action>,
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  return left.every((action, index) => {
    const other = right[index]!;
    return (
      action.id === other.id &&
      action.title === other.title &&
      action.subtitle === other.subtitle &&
      action.icon === other.icon &&
      action.params?.href === other.params?.href
    );
  });
}

/**
 * App-icon Quick Actions ordered closest to the icon on iOS (index 0 at bottom in Dock/lower rows).
 * Ranked captains occupy `0..min(captains.length, maxCount) - 1`; outer slots fall back to defaults.
 */
export function buildQuickActions(
  platform: "ios" | "android",
  m: M = mSource,
  unreadCount = 0,
  captains: ReadonlyArray<CaptainQuickAction> = [],
  maxCount = MAX_MOBILE_QUICK_ACTIONS,
): Action[] {
  const limit = clampMobileQuickActionCount(maxCount);
  if (limit === 0) return [];

  const ios = platform === "ios";
  const captainActions: Action[] = captains.slice(0, limit).map((captain) => {
    const displayTitle = captain.title.trim() || m(msg("Captain"));
    const candidateSubtitle =
      captain.subtitle && captain.subtitle !== displayTitle
        ? captain.subtitle
        : captain.captainKind === "chief"
          ? m(msg("Chief of captains"))
          : captain.subtitle === displayTitle
            ? undefined
            : m(msg("Captain"));
    const subtitle = candidateSubtitle !== displayTitle ? candidateSubtitle : undefined;
    return {
      id: captain.id,
      title: displayTitle,
      ...(ios && subtitle !== undefined ? { subtitle } : {}),
      icon: ios
        ? captain.captainKind === "chief"
          ? "symbol:crown"
          : "symbol:star.circle"
        : SHORTCUT_ICON,
      params: { href: captain.href },
    };
  });

  const remaining = limit - captainActions.length;
  if (remaining <= 0) return captainActions;

  const unreadSubtitle = unreadNotificationCountSubtitle(unreadCount, m);
  const fallbackActions: Action[] = [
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

  return [...captainActions, ...fallbackActions.slice(0, remaining)];
}
