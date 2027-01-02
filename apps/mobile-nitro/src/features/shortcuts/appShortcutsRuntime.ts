import { openAppLink } from "../../navigation/rootNavigation.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { unreadNotificationCountAtom } from "../../state/unreadNotifications.ts";
import { createAppShortcutsController } from "./appShortcutsController.ts";
import {
  captainQuickActionsAtom,
  captainQuickActionsReadyAtom,
  configuredAppQuickActionsAtom,
} from "./captainQuickActions.ts";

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
  const controller = createAppShortcutsController({
    platform: t3Platform(),
    openLink: openAppLink,
    registry: appAtomRegistry,
    captainsAtom: captainQuickActionsAtom,
    configuredSlotsAtom: configuredAppQuickActionsAtom,
    unreadCountAtom: unreadNotificationCountAtom,
    readyAtom: captainQuickActionsReadyAtom,
  });
  installedRepublish = controller.republish;
  return () => {
    if (installedRepublish === controller.republish) installedRepublish = null;
    controller.dispose();
  };
}
