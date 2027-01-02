import {
  createCaptainQuickActionsAtom,
  createCaptainQuickActionsReadyAtom,
  createConfiguredAppQuickActionsAtom,
  createConfiguredAppQuickActionsStateAtom,
} from "@t3tools/client-runtime/captain-quick-actions";
import { MAX_DESKTOP_CAPTAIN_QUICK_ACTIONS } from "@t3tools/contracts/ipc";

import { environmentCatalog } from "../../connection/catalog";
import { environmentProjects } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { environmentShell, shellCachesReadAtom } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";

export const configuredAppQuickActionsStateAtom = createConfiguredAppQuickActionsStateAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  label: "mobile:configured-app-quick-actions-state",
});

export const configuredAppQuickActionsAtom = createConfiguredAppQuickActionsAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  label: "mobile:configured-app-quick-actions",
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
  label: "mobile:captain-quick-actions",
});

export const captainQuickActionsReadyAtom = createCaptainQuickActionsReadyAtom({
  baseReadyAtom: shellCachesReadAtom,
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  shellStateValueAtom: environmentShell.stateValueAtom,
  connectionStateAtom: environmentCatalog.stateAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  listedCaptainsAtom: environmentThreadShells.listedCaptainsAtom,
  label: "mobile:captain-quick-actions-ready",
});
