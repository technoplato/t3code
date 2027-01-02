import {
  BUILTIN_QUICK_ACTION_SF_SYMBOLS,
  captainQuickActionsEqual,
  createCaptainQuickActionsAtom,
  createCaptainQuickActionsReadyAtom,
  createConfiguredAppQuickActionsAtom,
  createConfiguredAppQuickActionsStateAtom,
  type CaptainQuickAction,
} from "@t3tools/client-runtime/captain-quick-actions";
import { MAX_DESKTOP_CAPTAIN_QUICK_ACTIONS, type DesktopBridge } from "@t3tools/contracts/ipc";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { environmentCatalog } from "./connection/catalog";
import { environmentProjects } from "./state/projects";
import { serverEnvironment } from "./state/server";
import { allEnvironmentShellsBootstrappedAtom, environmentShell } from "./state/shell";
import { environmentThreadShells } from "./state/threads";

const DESKTOP_DOCK_RESERVED_SYMBOLS: ReadonlyArray<string> = [
  BUILTIN_QUICK_ACTION_SF_SYMBOLS["new-task"],
  BUILTIN_QUICK_ACTION_SF_SYMBOLS.usage,
];

export const configuredDesktopQuickActionsStateAtom = createConfiguredAppQuickActionsStateAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  label: "web:configured-app-quick-actions-state",
});

export const configuredDesktopQuickActionsAtom = createConfiguredAppQuickActionsAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  label: "web:configured-app-quick-actions",
});

/** All active captains across connected environments (up to desktop IPC cap) for Dock / Jump List. */
export const desktopCaptainQuickActionsAtom = createCaptainQuickActionsAtom({
  listedCaptainsAtom: environmentThreadShells.listedCaptainsAtom,
  navigationThreadShellsAtom: environmentThreadShells.navigationThreadShellsAtom,
  projectsAtom: environmentProjects.projectsAtom,
  captainModeEnabledForEnvironment: (get, environmentId) =>
    get(serverEnvironment.configValueAtom(environmentId))?.settings.captainModeEnabled === true,
  configuredSlotsAtom: configuredDesktopQuickActionsAtom,
  reservedSymbols: DESKTOP_DOCK_RESERVED_SYMBOLS,
  fallbackTitle: "",
  maxCount: MAX_DESKTOP_CAPTAIN_QUICK_ACTIONS,
  label: "web:desktop-captain-quick-actions",
});

export const desktopCaptainQuickActionsReadyAtom = createCaptainQuickActionsReadyAtom({
  baseReadyAtom: allEnvironmentShellsBootstrappedAtom,
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  shellStateValueAtom: environmentShell.stateValueAtom,
  connectionStateAtom: environmentCatalog.stateAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  listedCaptainsAtom: environmentThreadShells.listedCaptainsAtom,
  label: "web:desktop-captain-quick-actions-ready",
});

export function startDesktopCaptainQuickActions(
  registry: Pick<AtomRegistry.AtomRegistry, "get" | "subscribe">,
  options?: {
    readonly bridge?: Pick<DesktopBridge, "setCaptainQuickActions"> | undefined;
    readonly captainsAtom?: Atom.Atom<ReadonlyArray<CaptainQuickAction>> | undefined;
    readonly readyAtom?: Atom.Atom<boolean> | undefined;
  },
): () => void {
  const bridge =
    options?.bridge ?? (typeof window === "undefined" ? undefined : window.desktopBridge);
  const setCaptainQuickActions = bridge?.setCaptainQuickActions;
  if (typeof setCaptainQuickActions !== "function") {
    return () => {};
  }

  const captainsAtom = options?.captainsAtom ?? desktopCaptainQuickActionsAtom;
  const readyAtom = options?.readyAtom ?? desktopCaptainQuickActionsReadyAtom;
  let lastPublished: ReadonlyArray<CaptainQuickAction> | null = null;

  const publish = () => {
    const rawCaptains = registry.get(captainsAtom);
    const captains =
      rawCaptains.length > MAX_DESKTOP_CAPTAIN_QUICK_ACTIONS
        ? rawCaptains.slice(0, MAX_DESKTOP_CAPTAIN_QUICK_ACTIONS)
        : rawCaptains;
    // Hold the initial empty publish until environments hydrate so cold launches do not wipe OS menus.
    if (lastPublished === null && captains.length === 0 && !registry.get(readyAtom)) {
      return;
    }
    if (lastPublished !== null && captainQuickActionsEqual(lastPublished, captains)) {
      return;
    }
    lastPublished = captains;
    void setCaptainQuickActions(captains).catch(() => {
      if (lastPublished === captains) {
        lastPublished = null;
      }
    });
  };

  const unsubscribeCaptains = registry.subscribe(captainsAtom, publish, { immediate: true });
  const unsubscribeReady = registry.subscribe(readyAtom, publish);
  return () => {
    unsubscribeCaptains();
    unsubscribeReady();
  };
}
