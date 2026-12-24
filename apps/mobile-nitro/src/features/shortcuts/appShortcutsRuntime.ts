import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";

import { parseAppLink } from "../../navigation/appLinks.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { t3Platform } from "../../platform/native.ts";
import { buildAppShortcutItems, shortcutHref } from "./appShortcuts.ts";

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
      const link = parseAppLink(href);
      if (link !== null) openAppLink(link);
    });
  } catch {}

  const publish = () => {
    try {
      platform.setAppShortcuts(buildAppShortcutItems());
    } catch {}
  };
  installedRepublish = publish;

  // Defer publishing shortcuts past cold launch.
  const initTimer = setTimeout(publish, INITIAL_SHORTCUT_SYNC_DELAY_MS);

  return () => {
    clearTimeout(initTimer);
    if (installedRepublish === publish) installedRepublish = null;
    try {
      platform.setAppShortcutListener(undefined);
    } catch {}
  };
}
