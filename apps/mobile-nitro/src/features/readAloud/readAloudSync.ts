import { useAtomValue } from "@effect/atom-react";
import {
  createReadAloudSettingsSync,
  createReadAloudSyncTargetsAtom,
} from "@t3tools/client-runtime/read-aloud-sync";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { resolveSyncedReadAloudSettings } from "@t3tools/shared/serverSettings";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../../state/environmentCatalog.ts";
import {
  preferencesAtom,
  preferencesLoadedAtom,
  savePreferences,
} from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, serverEnvironment } from "../../state/server.ts";
import { readAloudController } from "./playback.ts";

const syncTargetsAtom = createReadAloudSyncTargetsAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  stateAtom: environmentCatalog.stateAtom,
  settingsValueAtom: serverEnvironment.settingsValueAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
});

/** This device's copy, or null until preferences load. */
const localReadAloudAtom = Atom.make((get) => {
  const { readAloud, readAloudUpdatedAt } = get(preferencesAtom);
  return get(preferencesLoadedAtom)
    ? { settings: readAloud, updatedAt: readAloudUpdatedAt }
    : null;
}).pipe(Atom.withLabel("nitro:read-aloud-local"));

const resolvedReadAloudAtom = Atom.make(
  (get) =>
    resolveSyncedReadAloudSettings({ local: get(localReadAloudAtom), synced: get(syncTargetsAtom) })
      .settings,
).pipe(Atom.withLabel("nitro:read-aloud-settings"));

const sync = createReadAloudSettingsSync({
  readLocal: () => appAtomRegistry.get(localReadAloudAtom),
  writeLocal: ({ settings, updatedAt }) =>
    savePreferences({ readAloud: settings, readAloudUpdatedAt: updatedAt }),
  readTargets: () => appAtomRegistry.get(syncTargetsAtom),
  writeTarget: async (environmentId, { settings, updatedAt }) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      {
        environmentId,
        input: { patch: { readAloud: settings, readAloudUpdatedAt: updatedAt } },
      },
      { reportFailure: false },
    );
    return result._tag === "Success";
  },
  onOff: () => readAloudController.stop(),
  changes: [syncTargetsAtom, localReadAloudAtom].map(
    (atom: Atom.Atom<unknown>) => (listener) => appAtomRegistry.subscribe(atom, listener),
  ),
});

/** Saves the choice on this device and on every connected environment this session may change. */
export const saveNitroReadAloudSettings = sync.save;
export const readNitroReadAloudSyncState = sync.read;
export const toggleNitroReadAloud = sync.toggle;
export const enableNitroReadAloud = sync.enable;
export const installNitroReadAloudSettingsSync = sync.start;

export function useNitroReadAloudSettings(): ReadAloudSettings {
  return useAtomValue(resolvedReadAloudAtom);
}
