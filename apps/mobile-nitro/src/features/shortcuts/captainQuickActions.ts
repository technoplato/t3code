import {
  createCaptainQuickActionsAtom,
  createCaptainQuickActionsReadyAtom,
  createConfiguredAppQuickActionsAtom,
  createConfiguredAppQuickActionsStateAtom,
} from "@t3tools/client-runtime/captain-quick-actions";
import { MAX_DESKTOP_CAPTAIN_QUICK_ACTIONS } from "@t3tools/contracts/ipc";

import { environmentCatalog, environmentShell } from "../../state/environments.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentProjects, environmentThreadShells } from "../../state/threads.ts";

export const configuredAppQuickActionsStateAtom = createConfiguredAppQuickActionsStateAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  label: "nitro:configured-app-quick-actions-state",
});

export const configuredAppQuickActionsAtom = createConfiguredAppQuickActionsAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  label: "nitro:configured-app-quick-actions",
});

export const captainQuickActionsAtom = createCaptainQuickActionsAtom({
  listedCaptainsAtom: environmentThreadShells.listedCaptainsAtom,
  navigationThreadShellsAtom: environmentThreadShells.navigationThreadShellsAtom,
  projectsAtom: environmentProjects.projectsAtom,
  captainModeEnabledForEnvironment: (get, environmentId) =>
    get(serverEnvironment.configValueAtom(environmentId))?.settings.captainModeEnabled === true,
  configuredSlotsAtom: configuredAppQuickActionsAtom,
  fallbackTitle: "",
  maxCount: MAX_DESKTOP_CAPTAIN_QUICK_ACTIONS,
  label: "nitro:captain-quick-actions",
});

export const captainQuickActionsReadyAtom = createCaptainQuickActionsReadyAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  shellStateValueAtom: environmentShell.stateValueAtom,
  connectionStateAtom: environmentCatalog.stateAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  listedCaptainsAtom: environmentThreadShells.listedCaptainsAtom,
  label: "nitro:captain-quick-actions-ready",
});
