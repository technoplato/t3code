import {
  createCaptainQuickActionsAtom,
  createCaptainQuickActionsReadyAtom,
  MAX_MOBILE_QUICK_ACTIONS,
} from "@t3tools/client-runtime/captain-quick-actions";

import { environmentCatalog, environmentShell } from "../../state/environments.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentProjects, environmentThreadShells } from "../../state/threads.ts";

export const captainQuickActionsAtom = createCaptainQuickActionsAtom({
  listedCaptainsAtom: environmentThreadShells.listedCaptainsAtom,
  navigationThreadShellsAtom: environmentThreadShells.navigationThreadShellsAtom,
  projectsAtom: environmentProjects.projectsAtom,
  captainModeEnabledForEnvironment: (get, environmentId) =>
    get(serverEnvironment.configValueAtom(environmentId))?.settings.captainModeEnabled === true,
  fallbackTitle: "",
  maxCount: MAX_MOBILE_QUICK_ACTIONS,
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
