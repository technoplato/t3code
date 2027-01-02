import {
  MAX_MOBILE_QUICK_ACTIONS,
  resolveMobileQuickActionEntries,
  type CaptainQuickAction,
  type ResolvedMobileQuickActionEntry,
} from "@t3tools/client-runtime/captain-quick-actions";
import { unreadNotificationCountSubtitle } from "@t3tools/client-runtime/state/unread-notifications";
import type { AppQuickActionSlot } from "@t3tools/contracts/settings";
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

function entryToAppShortcutItem(
  entry: ResolvedMobileQuickActionEntry,
  resolve: MessageResolver,
  unreadSubtitle: string,
): AppShortcutItem {
  if (entry.kind === "captain") {
    const { captain } = entry;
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
      icon: captain.sfSymbol,
    };
  }

  switch (entry.id) {
    case "new-task":
      return {
        id: NEW_CHAT_SHORTCUT_ID,
        title: resolve(msg("New chat")),
        subtitle: "",
        href: NEW_CHAT_SHORTCUT_HREF,
        icon: entry.sfSymbol,
      };
    case "usage":
      return {
        id: QUOTA_SHORTCUT_ID,
        title: resolve(msg("Show quota")),
        subtitle: "",
        href: QUOTA_SHORTCUT_HREF,
        icon: entry.sfSymbol,
      };
    case "recents":
      return {
        id: RECENTS_SHORTCUT_ID,
        title: resolve(msg("Show recents")),
        subtitle: "",
        href: RECENTS_SHORTCUT_HREF,
        icon: entry.sfSymbol,
      };
    case "unread-notifications":
      return {
        id: UNREAD_NOTIFICATIONS_SHORTCUT_ID,
        title: resolve(msg("Unread notifications")),
        subtitle: unreadSubtitle,
        href: UNREAD_NOTIFICATIONS_SHORTCUT_HREF,
        icon: entry.sfSymbol,
      };
  }
}

/**
 * App-icon Quick Actions ordered closest to the icon (iOS index 0 at bottom in Dock; Android
 * `setRank(index)`). By default reserves the outer slot (`limit - 1`) for `Show quota` whenever
 * `limit >= 2` and captains exist; when `configuredSlots` is set, honors the user's explicit slots.
 */
export function buildAppShortcutItems(
  resolve: MessageResolver = m,
  unreadCount = 0,
  captains: ReadonlyArray<CaptainQuickAction> = [],
  maxCount = MAX_MOBILE_QUICK_ACTIONS,
  configuredSlots: ReadonlyArray<AppQuickActionSlot> = [],
): AppShortcutItem[] {
  const entries = resolveMobileQuickActionEntries({
    captains,
    configuredSlots,
    maxCount,
  });
  if (entries.length === 0) return [];

  const unreadSubtitle = unreadNotificationCountSubtitle(unreadCount, resolve);
  return entries.map((entry) => entryToAppShortcutItem(entry, resolve, unreadSubtitle));
}
