import { useAtomValue } from "@effect/atom-react";
import {
  createReadAloudSettingsSync,
  createReadAloudSyncTargetsAtom,
  type ReadAloudCopy,
} from "@t3tools/client-runtime/read-aloud-sync";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { resolveSyncedReadAloudSettings } from "@t3tools/shared/serverSettings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { readAloudController } from "./playback";

const syncTargetsAtom = createReadAloudSyncTargetsAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  stateAtom: environmentCatalog.stateAtom,
  settingsValueAtom: serverEnvironment.settingsValueAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
});

/** This device's copy, or null until preferences load. */
const localReadAloudAtom = Atom.make((get): ReadAloudCopy | null => {
  const preferences = get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(preferences)
    ? {
        settings: preferences.value.readAloud ?? null,
        updatedAt: preferences.value.readAloudUpdatedAt ?? 0,
      }
    : null;
}).pipe(Atom.withLabel("mobile-read-aloud-local"));

const resolvedReadAloudAtom = Atom.make(
  (get) =>
    resolveSyncedReadAloudSettings({ local: get(localReadAloudAtom), synced: get(syncTargetsAtom) })
      .settings,
).pipe(Atom.withLabel("mobile-read-aloud-settings"));

const sync = createReadAloudSettingsSync({
  readLocal: () => appAtomRegistry.get(localReadAloudAtom),
  writeLocal: ({ settings, updatedAt }) =>
    runAtomCommand(
      appAtomRegistry,
      saveMobilePreferences,
      { readAloud: settings, readAloudUpdatedAt: updatedAt },
      { reportFailure: false },
    ),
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
  changes: [syncTargetsAtom, mobilePreferencesAtom].map(
    (atom: Atom.Atom<unknown>) => (listener) => appAtomRegistry.subscribe(atom, listener),
  ),
});

/** Saves the choice on this device and on every connected environment this session may change. */
export const saveMobileReadAloudSettings = sync.save;
export const readMobileReadAloudSyncState = sync.read;
export const toggleMobileReadAloud = sync.toggle;
export const enableMobileReadAloud = sync.enable;
export const startMobileReadAloudSettingsSync = sync.start;

/** The saved and server-synced read-aloud settings, or the defaults until preferences load. */
export function useReadAloudSettings(): ReadAloudSettings {
  return useAtomValue(resolvedReadAloudAtom);
}
