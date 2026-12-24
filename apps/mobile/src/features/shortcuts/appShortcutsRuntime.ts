import { getMessages, mSource } from "gt-react-native";
import * as QuickActions from "expo-quick-actions";
import { Platform } from "react-native";
import type { NavigationState } from "@react-navigation/native";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { whenRootNavigationReady } from "../../lib/rootNavigation";
import { consumeAndroidLaunchIntent } from "../../native/androidLaunchIntent";
import { buildQuickActions, shortcutHref } from "./appShortcuts";

let installedRepublish: (() => void) | null = null;

export function republishAppShortcuts(): void {
  installedRepublish?.();
}

/**
 * App-lifetime quick actions. `navigate` must queue until navigation is ready:
 * a cold-start shortcut arrives as the launch action, and pushing it over the
 * initial Home route makes back return home instead of exiting the app.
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
      navigate(href);
    }
  });

  if (Platform.OS !== "ios" && Platform.OS !== "android") {
    return () => {
      disposed = true;
      subscription.remove();
    };
  }

  const platform = Platform.OS;
  const publish = () => {
    void getMessages()
      .catch(() => mSource)
      .then((messages) => {
        if (disposed) return;
        return QuickActions.setItems(buildQuickActions(platform, messages));
      })
      .catch((error: unknown) => {
        console.warn("[app-shortcuts] failed to update quick actions", error);
      });
  };
  installedRepublish = publish;
  publish();

  return () => {
    disposed = true;
    if (installedRepublish === publish) installedRepublish = null;
    subscription.remove();
  };
}
