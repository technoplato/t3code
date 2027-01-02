import {
  createReadAloudSettingsSync,
  createReadAloudSyncTargetsAtom,
} from "@t3tools/client-runtime/read-aloud-sync";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { resolveSyncedReadAloudSettings } from "@t3tools/shared/serverSettings";
import { useAtomValue } from "@effect/atom-react";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readAloudController } from "../speech/readAloud";
import { serverEnvironment } from "../state/server";
import { environmentSession } from "../state/session";
import {
  getClientSettings,
  isClientSettingsHydrated,
  subscribeClientSettings,
  subscribeClientSettingsHydration,
  updateClientSettings,
  useClientSettings,
} from "./useSettings";

const syncTargetsAtom = createReadAloudSyncTargetsAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  stateAtom: environmentCatalog.stateAtom,
  settingsValueAtom: serverEnvironment.settingsValueAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
});

const selectLocalReadAloud = (clientSettings: ClientSettings) => ({
  settings: clientSettings.readAloud,
  updatedAt: clientSettings.readAloudUpdatedAt,
});

const sync = createReadAloudSettingsSync({
  readLocal: () =>
    isClientSettingsHydrated() ? selectLocalReadAloud(getClientSettings()) : null,
  writeLocal: ({ settings, updatedAt }) =>
    updateClientSettings({ readAloud: settings, readAloudUpdatedAt: updatedAt }),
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
  changes: [
    (listener) => appAtomRegistry.subscribe(syncTargetsAtom, listener),
    subscribeClientSettings,
    subscribeClientSettingsHydration,
  ],
});

/** Saves the choice on this device and on every connected environment this session may change. */
export const saveReadAloudSettings = sync.save;
export const readReadAloudSyncState = sync.read;
export const toggleReadAloud = sync.toggle;
export const enableReadAloud = sync.enable;
export const startReadAloudSettingsSync = sync.start;

export function useReadAloudSettings(): ReadAloudSettings {
  const local = useClientSettings(selectLocalReadAloud);
  const synced = useAtomValue(syncTargetsAtom);
  return resolveSyncedReadAloudSettings({ local, synced }).settings;
}
