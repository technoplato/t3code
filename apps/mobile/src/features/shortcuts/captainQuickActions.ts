import {
  createCaptainQuickActionsAtom,
  MAX_MOBILE_QUICK_ACTIONS,
} from "@t3tools/client-runtime/captain-quick-actions";

import { environmentProjects } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";

export const captainQuickActionsAtom = createCaptainQuickActionsAtom({
  listedCaptainsAtom: environmentThreadShells.listedCaptainsAtom,
  navigationThreadShellsAtom: environmentThreadShells.navigationThreadShellsAtom,
  projectsAtom: environmentProjects.projectsAtom,
  captainModeEnabledForEnvironment: (get, environmentId) =>
    get(serverEnvironment.configValueAtom(environmentId))?.settings.captainModeEnabled !== false,
  maxCount: MAX_MOBILE_QUICK_ACTIONS,
  label: "mobile:captain-quick-actions",
});
