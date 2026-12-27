import { requireOptionalNativeModule } from "expo";
import { getMessages, mSource } from "gt-react-native";
import * as QuickActions from "expo-quick-actions";
import { Platform } from "react-native";

import { whenRootNavigationReady } from "../../lib/rootNavigation";
import { consumeAndroidLaunchIntent } from "../../native/androidLaunchIntent";
import { appAtomRegistry } from "../../state/atom-registry";
import { unreadNotificationCountAtom } from "../agent-awareness/unreadNotifications";
import { allowedShortcutHref, buildQuickActions, shortcutHref } from "./appShortcuts";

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
  let lastPublishedCount: number | null = null;
  let publishGeneration = 0;

  const publish = (unreadCount: number, force = false) => {
    const normalizedCount = Math.max(0, Math.floor(unreadCount));
    if (!force && lastPublishedCount === normalizedCount) return;
    lastPublishedCount = normalizedCount;
    const generation = ++publishGeneration;
    void getMessages()
      .catch(() => mSource)
      .then((messages) => {
        if (disposed || generation !== publishGeneration) return;
        return QuickActions.setItems(buildQuickActions(platform, messages, normalizedCount));
      })
      .catch((error: unknown) => {
        console.warn("[app-shortcuts] failed to update quick actions", error);
      });
  };

  const republish = () => {
    publish(appAtomRegistry.get(unreadNotificationCountAtom), true);
  };
  installedRepublish = republish;

  const unsubscribeUnread =
    platform === "ios"
      ? appAtomRegistry.subscribe(unreadNotificationCountAtom, (count) => publish(count), {
          immediate: true,
        })
      : (() => {
          publish(0);
          return () => {};
        })();

  return () => {
    disposed = true;
    if (installedRepublish === republish) installedRepublish = null;
    subscription.remove();
    appIntentSubscription?.remove();
    appIntentModule?.stopAppIntentNavigation?.();
    unsubscribeUnread();
  };
}
