import {
  clampMobileQuickActionCount,
  MAX_MOBILE_QUICK_ACTIONS,
  type CaptainQuickAction,
} from "@t3tools/client-runtime/captain-quick-actions";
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

export function appShortcutItemsEqual(
  left: ReadonlyArray<AppShortcutItem>,
  right: ReadonlyArray<AppShortcutItem>,
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  return left.every((item, index) => {
    const other = right[index]!;
    return (
      item.id === other.id &&
      item.title === other.title &&
      item.subtitle === other.subtitle &&
      item.href === other.href &&
      item.icon === other.icon
    );
  });
}

/**
 * App-icon Quick Actions ordered closest to the icon (iOS index 0 at bottom in Dock; Android
 * `setRank(index)`). Ranked captains take `0..min(captains.length, maxCount) - 1`; outer slots fall back.
 */
export function buildAppShortcutItems(
  resolve: MessageResolver = m,
  unreadCount = 0,
  captains: ReadonlyArray<CaptainQuickAction> = [],
  maxCount = MAX_MOBILE_QUICK_ACTIONS,
): AppShortcutItem[] {
  const limit = clampMobileQuickActionCount(maxCount);
  if (limit === 0) return [];

  const captainItems: AppShortcutItem[] = captains.slice(0, limit).map((captain) => {
    const displayTitle = captain.title.trim() || resolve(msg("Captain"));
    const candidateSubtitle =
      captain.subtitle && captain.subtitle !== displayTitle
        ? captain.subtitle
        : captain.captainKind === "chief"
          ? resolve(msg("Chief of captains"))
          : captain.subtitle === displayTitle
            ? ""
            : resolve(msg("Captain"));
    const subtitle = candidateSubtitle !== displayTitle ? candidateSubtitle : "";
    return {
      id: captain.id,
      title: displayTitle,
      subtitle,
      href: captain.href,
      icon: captain.captainKind === "chief" ? "crown" : "star.circle",
    };
  });

  const remaining = limit - captainItems.length;
  if (remaining <= 0) return captainItems;

  const unreadSubtitle = unreadNotificationCountSubtitle(unreadCount, resolve);
  const fallbackItems: AppShortcutItem[] = [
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

  return [...captainItems, ...fallbackItems.slice(0, remaining)];
}
