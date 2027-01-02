import {
  clampMobileQuickActionCount,
  hasUnresolvedConfiguredCaptain,
  MAX_MOBILE_QUICK_ACTIONS,
} from "@t3tools/client-runtime/captain-quick-actions";
import { requireOptionalNativeModule } from "expo";
import type { Action } from "expo-quick-actions";
import * as QuickActions from "expo-quick-actions";
import { getMessages, mSource } from "gt-react-native";
import { AppState, Platform } from "react-native";

import { whenRootNavigationReady } from "../../lib/rootNavigation";
import { consumeAndroidLaunchIntent } from "../../native/androidLaunchIntent";
import { appAtomRegistry } from "../../state/atom-registry";
import { unreadNotificationCountAtom } from "../agent-awareness/unreadNotifications";
import {
  allowedShortcutHref,
  buildQuickActions,
  quickActionsEqual,
  shortcutHref,
} from "./appShortcuts";
import {
  captainQuickActionsAtom,
  captainQuickActionsReadyAtom,
  configuredAppQuickActionsAtom,
} from "./captainQuickActions";

interface AppIntentNavigationModule {
  consumePendingAppIntentHrefs?(): ReadonlyArray<string>;
  stopAppIntentNavigation?(): void;
  addListener?(
    event: "appIntentNavigate",
    listener: (event: { readonly href?: string }) => void,
  ): { remove(): void };
}

let installedRepublish: (() => void) | null = null;

export function republishAppShortcuts(): void {
  installedRepublish?.();
}

/**
 * App-lifetime quick actions and iOS App Intents / Control Center controls. `navigate` must queue
 * until navigation is ready: a cold-start shortcut arrives as the launch action, and pushing it
 * over the initial Home route makes back return home instead of exiting the app.
 */
export function installAppShortcuts(navigate: (href: string) => void): () => void {
  let disposed = false;
  let initialNavigationSuperseded = false;
  const initialHref = QuickActions.initial ? shortcutHref(QuickActions.initial) : null;
  if (initialHref !== null) {
    // Wait for root navigation readiness so Android's ReactContext has an attached currentActivity.
    whenRootNavigationReady(() => {
      if (disposed) return;
      void consumeAndroidLaunchIntent("shortcut")
        .then((shouldNavigate) => {
          if (!disposed && !initialNavigationSuperseded && shouldNavigate) {
            navigate(initialHref);
          }
        })
        .catch((error: unknown) => {
          console.warn("[app-shortcuts] failed to consume launch shortcut intent", error);
          if (!disposed && !initialNavigationSuperseded) navigate(initialHref);
        });
    });
  }
  const subscription = QuickActions.addListener((action) => {
    const href = shortcutHref(action);
    if (href !== null) {
      initialNavigationSuperseded = true;
      pendingAppIntentSuperseded = true;
      navigate(href);
    }
  });

  let pendingAppIntentSuperseded = false;
  let appIntentSubscription: { remove(): void } | null = null;
  let appIntentModule: AppIntentNavigationModule | null = null;
  if (Platform.OS === "ios") {
    appIntentModule = requireOptionalNativeModule<AppIntentNavigationModule>("T3NativeControls");
    appIntentSubscription =
      appIntentModule?.addListener?.("appIntentNavigate", (event) => {
        const href = allowedShortcutHref(event?.href);
        if (href !== null) {
          initialNavigationSuperseded = true;
          pendingAppIntentSuperseded = true;
          navigate(href);
        }
      }) ?? null;
    const pendingHrefs = appIntentModule?.consumePendingAppIntentHrefs?.() ?? [];
    const latestPendingHref = pendingHrefs
      .map((candidate) => allowedShortcutHref(candidate))
      .findLast((candidate): candidate is string => candidate !== null);
    if (latestPendingHref !== undefined) {
      initialNavigationSuperseded = true;
      whenRootNavigationReady(() => {
        if (!disposed && !pendingAppIntentSuperseded) navigate(latestPendingHref);
      });
    }
  }

  if (Platform.OS !== "ios" && Platform.OS !== "android") {
    return () => {
      disposed = true;
      subscription.remove();
    };
  }

  const platform = Platform.OS;
  let lastPublishedItems: ReadonlyArray<Action> | null = null;
  let pendingAndroidPublish = false;
  let pendingAndroidForce = false;
  let publishGeneration = 0;

  const publish = (force = false) => {
    if (disposed) return;
    const maxCount =
      platform === "android"
        ? clampMobileQuickActionCount(QuickActions.maxCount)
        : MAX_MOBILE_QUICK_ACTIONS;
    if (maxCount === 0) return;

    // ExpoQuickActionsModule.kt accesses `currentActivity!!`; defer while backgrounded on Android.
    if (platform === "android" && AppState.currentState !== "active") {
      pendingAndroidPublish = true;
      pendingAndroidForce ||= force;
      return;
    }

    const captains = appAtomRegistry.get(captainQuickActionsAtom);
    const configuredSlots = appAtomRegistry.get(configuredAppQuickActionsAtom);
    // Hold the initial publish until shells & settings hydrate so cold start never flashes utilities.
    if (
      lastPublishedItems === null &&
      (captains.length === 0 || hasUnresolvedConfiguredCaptain(captains, configuredSlots)) &&
      !appAtomRegistry.get(captainQuickActionsReadyAtom)
    ) {
      return;
    }
    const unreadCount =
      platform === "ios"
        ? Math.max(0, Math.floor(appAtomRegistry.get(unreadNotificationCountAtom)))
        : 0;
    const generation = ++publishGeneration;
    void getMessages()
      .catch(() => mSource)
      .then((messages) => {
        if (disposed || generation !== publishGeneration) return;
        if (platform === "android" && AppState.currentState !== "active") {
          pendingAndroidPublish = true;
          pendingAndroidForce ||= force;
          return;
        }
        const nextItems = buildQuickActions(
          platform,
          messages,
          unreadCount,
          captains,
          maxCount,
          configuredSlots,
        );
        if (
          !force &&
          lastPublishedItems !== null &&
          quickActionsEqual(lastPublishedItems, nextItems)
        ) {
          pendingAndroidPublish = false;
          pendingAndroidForce = false;
          return;
        }
        lastPublishedItems = nextItems;
        pendingAndroidPublish = false;
        pendingAndroidForce = false;
        return QuickActions.setItems(nextItems);
      })
      .catch((error: unknown) => {
        if (generation === publishGeneration) {
          lastPublishedItems = null;
        }
        console.warn("[app-shortcuts] failed to update quick actions", error);
      });
  };

  const republish = () => {
    publish(true);
  };
  installedRepublish = republish;

  const unsubscribeCaptains = appAtomRegistry.subscribe(captainQuickActionsAtom, () => publish(), {
    immediate: true,
  });
  const unsubscribeConfigured = appAtomRegistry.subscribe(configuredAppQuickActionsAtom, () =>
    publish(),
  );
  const unsubscribeReady = appAtomRegistry.subscribe(captainQuickActionsReadyAtom, () => publish());
  const unsubscribeUnread =
    platform === "ios"
      ? appAtomRegistry.subscribe(unreadNotificationCountAtom, () => publish())
      : () => {};
  const appStateSubscription =
    platform === "android"
      ? AppState.addEventListener("change", (nextState) => {
          if (nextState === "active" && pendingAndroidPublish) {
            const force = pendingAndroidForce;
            pendingAndroidPublish = false;
            pendingAndroidForce = false;
            publish(force);
          }
        })
      : null;

  return () => {
    disposed = true;
    if (installedRepublish === republish) installedRepublish = null;
    subscription.remove();
    appIntentSubscription?.remove();
    appIntentModule?.stopAppIntentNavigation?.();
    unsubscribeCaptains();
    unsubscribeConfigured();
    unsubscribeReady();
    unsubscribeUnread();
    appStateSubscription?.remove();
  };
}
