import {
  hasUnresolvedConfiguredCaptain,
  type CaptainQuickAction,
} from "@t3tools/client-runtime/captain-quick-actions";
import type { AppQuickActionSlot } from "@t3tools/contracts/settings";
import type { AppShortcutItem } from "app-t3platform";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { AppLink } from "../../navigation/appLinks.ts";
import { appShortcutItemsEqual, buildAppShortcutItems, shortcutLink } from "./appShortcuts.ts";

const INITIAL_SHORTCUT_SYNC_DELAY_MS = 800;

export interface AppShortcutsPlatform {
  readonly setAppShortcutListener: (listener: ((href: string) => void) | undefined) => void;
  readonly setAppShortcuts: (items: AppShortcutItem[]) => void;
}

export interface AppShortcutsControllerDeps {
  readonly platform: AppShortcutsPlatform;
  readonly openLink: (link: AppLink) => void;
  readonly registry: Pick<AtomRegistry.AtomRegistry, "get" | "subscribe">;
  readonly captainsAtom: Atom.Atom<ReadonlyArray<CaptainQuickAction>>;
  readonly configuredSlotsAtom?: Atom.Atom<ReadonlyArray<AppQuickActionSlot>> | undefined;
  readonly unreadCountAtom: Atom.Atom<number>;
  readonly readyAtom?: Atom.Atom<boolean> | undefined;
}

export interface AppShortcutsController {
  readonly republish: () => void;
  readonly dispose: () => void;
}

/**
 * Pure runtime controller for Nitro app-icon quick actions: routes taps, defers publishing past
 * cold start and hydration, subscribes to captains + configured slots + unread count, and dedupes.
 */
export function createAppShortcutsController(
  deps: AppShortcutsControllerDeps,
): AppShortcutsController {
  const {
    platform,
    openLink,
    registry,
    captainsAtom,
    configuredSlotsAtom,
    unreadCountAtom,
    readyAtom,
  } = deps;
  try {
    platform.setAppShortcutListener((rawHref) => {
      const link = shortcutLink(rawHref);
      if (link !== null) openLink(link);
    });
  } catch {}

  let disposed = false;
  let lastPublishedItems: ReadonlyArray<AppShortcutItem> | null = null;
  let unsubscribeCaptains: (() => void) | null = null;
  let unsubscribeConfigured: (() => void) | null = null;
  let unsubscribeReady: (() => void) | null = null;
  let unsubscribeUnread: (() => void) | null = null;

  const publish = (force = false) => {
    if (disposed) return;
    const captains = registry.get(captainsAtom);
    const configuredSlots = configuredSlotsAtom ? registry.get(configuredSlotsAtom) : [];
    // Hold the initial publish until shells & settings hydrate so cold start never flashes utilities.
    if (
      lastPublishedItems === null &&
      (captains.length === 0 || hasUnresolvedConfiguredCaptain(captains, configuredSlots)) &&
      readyAtom !== undefined &&
      !registry.get(readyAtom)
    ) {
      return;
    }
    const normalizedCount = Math.max(0, Math.floor(registry.get(unreadCountAtom)));
    const nextItems = buildAppShortcutItems(
      undefined,
      normalizedCount,
      captains,
      undefined,
      configuredSlots,
    );
    if (
      !force &&
      lastPublishedItems !== null &&
      appShortcutItemsEqual(lastPublishedItems, nextItems)
    ) {
      return;
    }
    try {
      platform.setAppShortcuts(nextItems);
      lastPublishedItems = nextItems;
    } catch {
      lastPublishedItems = null;
    }
  };

  // Defer publishing shortcuts past cold launch.
  const initTimer = setTimeout(() => {
    if (disposed) return;
    unsubscribeCaptains = registry.subscribe(captainsAtom, () => publish(), {
      immediate: true,
    });
    if (configuredSlotsAtom !== undefined) {
      unsubscribeConfigured = registry.subscribe(configuredSlotsAtom, () => publish());
    }
    if (readyAtom !== undefined) {
      unsubscribeReady = registry.subscribe(readyAtom, () => publish());
    }
    unsubscribeUnread = registry.subscribe(unreadCountAtom, () => publish());
  }, INITIAL_SHORTCUT_SYNC_DELAY_MS);

  return {
    republish: () => publish(true),
    dispose: () => {
      disposed = true;
      clearTimeout(initTimer);
      unsubscribeCaptains?.();
      unsubscribeCaptains = null;
      unsubscribeConfigured?.();
      unsubscribeConfigured = null;
      unsubscribeReady?.();
      unsubscribeReady = null;
      unsubscribeUnread?.();
      unsubscribeUnread = null;
      try {
        platform.setAppShortcutListener(undefined);
      } catch {}
    },
  };
}
