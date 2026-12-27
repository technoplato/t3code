import { parseAppLink } from "../../navigation/appLinks.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { unreadNotificationCountAtom } from "../../state/unreadNotifications.ts";
import { buildAppShortcutItems, NEW_CHAT_SHORTCUT_HREF, shortcutHref } from "./appShortcuts.ts";

const INITIAL_SHORTCUT_SYNC_DELAY_MS = 800;

let installedRepublish: (() => void) | null = null;

/** Republishes current quick actions so localized titles follow the UI language. */
export function republishAppShortcuts(): void {
  installedRepublish?.();
}

/**
 * Installs app-lifetime quick action handling (cold & warm start) and deferred shortcut
 * publishing for both iOS and Android.
 */
export function installAppShortcuts(): () => void {
  const platform = t3Platform();
  try {
    platform.setAppShortcutListener((rawHref) => {
      const href = shortcutHref(rawHref);
      if (href === null) return;
      const link =
        href === NEW_CHAT_SHORTCUT_HREF
          ? ({ kind: "new-chat", chooseProject: true } as const)
          : parseAppLink(href);
      if (link !== null) openAppLink(link);
    });
  } catch {}

  let disposed = false;
  let lastPublishedCount: number | null = null;
  let unsubscribeUnread: (() => void) | null = null;

  const publish = (unreadCount: number, force = false) => {
    if (disposed) return;
    const normalizedCount = Math.max(0, Math.floor(unreadCount));
    if (!force && lastPublishedCount === normalizedCount) return;
    lastPublishedCount = normalizedCount;
    try {
      platform.setAppShortcuts(buildAppShortcutItems(undefined, normalizedCount));
    } catch {}
  };

  const republish = () => {
    publish(appAtomRegistry.get(unreadNotificationCountAtom), true);
  };
  installedRepublish = republish;

  // Defer publishing shortcuts past cold launch.
  const initTimer = setTimeout(() => {
    if (disposed) return;
    unsubscribeUnread = appAtomRegistry.subscribe(
      unreadNotificationCountAtom,
      (count) => publish(count),
      { immediate: true },
    );
  }, INITIAL_SHORTCUT_SYNC_DELAY_MS);

  return () => {
    disposed = true;
    clearTimeout(initTimer);
    unsubscribeUnread?.();
    unsubscribeUnread = null;
    if (installedRepublish === republish) installedRepublish = null;
    try {
      platform.setAppShortcutListener(undefined);
    } catch {}
  };
}
