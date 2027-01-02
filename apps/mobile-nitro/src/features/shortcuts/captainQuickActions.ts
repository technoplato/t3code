import {
  createCaptainQuickActionsAtom,
  MAX_MOBILE_QUICK_ACTIONS,
} from "@t3tools/client-runtime/captain-quick-actions";

import { serverEnvironment } from "../../state/server.ts";
import { environmentProjects, environmentThreadShells } from "../../state/threads.ts";

export const captainQuickActionsAtom = createCaptainQuickActionsAtom({
  listedCaptainsAtom: environmentThreadShells.listedCaptainsAtom,
  navigationThreadShellsAtom: environmentThreadShells.navigationThreadShellsAtom,
  projectsAtom: environmentProjects.projectsAtom,
  captainModeEnabledForEnvironment: (get, environmentId) =>
    get(serverEnvironment.configValueAtom(environmentId))?.settings.captainModeEnabled !== false,
  maxCount: MAX_MOBILE_QUICK_ACTIONS,
  label: "nitro:captain-quick-actions",
});
