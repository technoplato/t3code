import {
  MAX_MOBILE_QUICK_ACTIONS,
  resolveMobileQuickActionEntries,
  type CaptainQuickAction,
  type ResolvedMobileQuickActionEntry,
} from "@t3tools/client-runtime/captain-quick-actions";
import { unreadNotificationCountSubtitle } from "@t3tools/client-runtime/state/unread-notifications";
import type { AppQuickActionSlot } from "@t3tools/contracts/settings";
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

function entryToAction(
  entry: ResolvedMobileQuickActionEntry,
  ios: boolean,
  m: M,
  unreadSubtitle: string,
): Action {
  if (entry.kind === "captain") {
    const { captain } = entry;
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
      icon: ios ? `symbol:${captain.sfSymbol}` : captain.androidIcon,
      params: { href: captain.href },
    };
  }

  const icon = ios ? `symbol:${entry.sfSymbol}` : entry.androidIcon;
  switch (entry.id) {
    case "new-task":
      return {
        id: NEW_CHAT_SHORTCUT_ID,
        title: m(msg("New chat")),
        icon,
        params: { href: NEW_CHAT_SHORTCUT_HREF },
      };
    case "usage":
      return {
        id: QUOTA_SHORTCUT_ID,
        title: m(msg("Show quota")),
        icon,
        params: { href: QUOTA_SHORTCUT_HREF },
      };
    case "recents":
      return {
        id: RECENTS_SHORTCUT_ID,
        title: m(msg("Show recents")),
        icon,
        params: { href: RECENTS_SHORTCUT_HREF },
      };
    case "unread-notifications":
      return {
        id: UNREAD_NOTIFICATIONS_SHORTCUT_ID,
        title: m(msg("Unread notifications")),
        ...(ios ? { subtitle: unreadSubtitle } : {}),
        icon,
        params: { href: UNREAD_NOTIFICATIONS_SHORTCUT_HREF },
      };
  }
}

/**
 * App-icon Quick Actions ordered closest to the icon on iOS (index 0 at bottom in Dock/lower rows).
 * By default reserves the outer slot (`limit - 1`) for `Show quota` whenever `limit >= 2` and
 * captains exist; when `configuredSlots` is set, honors the user's explicit selection and order.
 */
export function buildQuickActions(
  platform: "ios" | "android",
  m: M = mSource,
  unreadCount = 0,
  captains: ReadonlyArray<CaptainQuickAction> = [],
  maxCount = MAX_MOBILE_QUICK_ACTIONS,
  configuredSlots: ReadonlyArray<AppQuickActionSlot> = [],
): Action[] {
  const entries = resolveMobileQuickActionEntries({
    captains,
    configuredSlots,
    maxCount,
  });
  if (entries.length === 0) return [];

  const ios = platform === "ios";
  const unreadSubtitle = unreadNotificationCountSubtitle(unreadCount, m);
  return entries.map((entry) => entryToAction(entry, ios, m, unreadSubtitle));
}
