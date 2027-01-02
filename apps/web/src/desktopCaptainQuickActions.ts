import {
  captainQuickActionsEqual,
  createCaptainQuickActionsAtom,
  type CaptainQuickAction,
} from "@t3tools/client-runtime/captain-quick-actions";
import type { DesktopBridge } from "@t3tools/contracts/ipc";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { environmentProjects } from "./state/projects";
import { serverEnvironment } from "./state/server";
import { environmentThreadShells } from "./state/threads";

/** All active captains across connected environments (no 4-item mobile cap) for desktop Dock / Jump List. */
export const desktopCaptainQuickActionsAtom = createCaptainQuickActionsAtom({
  listedCaptainsAtom: environmentThreadShells.listedCaptainsAtom,
  navigationThreadShellsAtom: environmentThreadShells.navigationThreadShellsAtom,
  projectsAtom: environmentProjects.projectsAtom,
  captainModeEnabledForEnvironment: (get, environmentId) =>
    get(serverEnvironment.configValueAtom(environmentId))?.settings.captainModeEnabled !== false,
  label: "web:desktop-captain-quick-actions",
});

export function startDesktopCaptainQuickActions(
  registry: Pick<AtomRegistry.AtomRegistry, "subscribe">,
  options?: {
    readonly bridge?: Pick<DesktopBridge, "setCaptainQuickActions"> | undefined;
    readonly captainsAtom?: Atom.Atom<ReadonlyArray<CaptainQuickAction>> | undefined;
  },
): () => void {
  const bridge =
    options?.bridge ?? (typeof window === "undefined" ? undefined : window.desktopBridge);
  const setCaptainQuickActions = bridge?.setCaptainQuickActions;
  if (typeof setCaptainQuickActions !== "function") {
    return () => {};
  }

  let lastPublished: ReadonlyArray<CaptainQuickAction> | null = null;

  return registry.subscribe(
    options?.captainsAtom ?? desktopCaptainQuickActionsAtom,
    (captains) => {
      if (lastPublished !== null && captainQuickActionsEqual(lastPublished, captains)) {
        return;
      }
      lastPublished = captains;
      void setCaptainQuickActions(captains).catch(() => {
        if (lastPublished === captains) {
          lastPublished = null;
        }
      });
    },
    { immediate: true },
  );
}
