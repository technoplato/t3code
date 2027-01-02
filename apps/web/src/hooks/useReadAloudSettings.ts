import {
  enableReadAloudSettings,
  resolveSyncedReadAloudSettings,
  stampReadAloudSettings,
  toggleReadAloudSettings,
  type ActiveReadAloudProvider,
  type ReadAloudSyncCandidate,
  type ResolvedReadAloudSettings,
} from "@t3tools/client-runtime/read-aloud";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_READ_ALOUD_SETTINGS, type ReadAloudSettings } from "@t3tools/contracts/readAloud";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { useAtomValue } from "@effect/atom-react";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readAloudController } from "../speech/readAloud";
import { environmentSummaries } from "../state/presentation";
import { serverEnvironment } from "../state/server";
import { environmentSession, readEnvironmentScope, sessionHasScope } from "../state/session";
import {
  getClientSettings,
  isClientSettingsHydrated,
  subscribeClientSettings,
  subscribeClientSettingsHydration,
  updateClientSettings,
  useClientSettings,
} from "./useSettings";

interface ReadAloudSyncTarget {
  readonly environmentId: EnvironmentId;
  readonly generation: number;
  readonly canWrite: boolean;
  readonly settings: ReadAloudSettings | null;
  readonly updatedAt: number;
}

const readAloudSyncTargetsAtom = Atom.make((get): ReadonlyArray<ReadAloudSyncTarget> =>
  [...get(environmentCatalog.catalogValueAtom).entries.keys()].flatMap((environmentId) => {
    const generation = Option.match(
      AsyncResult.value(get(environmentCatalog.stateAtom(environmentId))),
      {
        onNone: () => null,
        onSome: (connection) => (connection.phase === "connected" ? connection.generation : null),
      },
    );
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    const canWrite = sessionHasScope(
      get(environmentSession.sessionStateAtom(environmentId)),
      AuthSettingsWriteScope,
    );
    return generation === null || settings === null
      ? []
      : [
          {
            environmentId,
            generation,
            canWrite,
            settings: settings.readAloud,
            updatedAt: settings.readAloudUpdatedAt,
          },
        ];
  }),
).pipe(Atom.withLabel("web-read-aloud-sync-targets"));

const serverReadAloudCandidatesAtom = Atom.make((get): ReadonlyArray<ReadAloudSyncCandidate> =>
  get(readAloudSyncTargetsAtom).map((target) => ({
    settings: target.settings,
    updatedAt: target.updatedAt,
  })),
).pipe(Atom.withLabel("web-read-aloud-synced-candidates"));

const selectLocalReadAloud = (clientSettings: ClientSettings) => ({
  settings: clientSettings.readAloud,
  updatedAt: clientSettings.readAloudUpdatedAt,
});

let rememberedProvider: ActiveReadAloudProvider | null = null;

function rememberActiveProvider(settings: ReadAloudSettings): void {
  if (settings.provider !== "off") {
    rememberedProvider = settings.provider;
  }
}

export function readReadAloudSyncState(): ResolvedReadAloudSettings {
  const client = getClientSettings();
  const resolved = resolveSyncedReadAloudSettings({
    local: { settings: client.readAloud, updatedAt: client.readAloudUpdatedAt },
    synced: appAtomRegistry.get(serverReadAloudCandidatesAtom),
  });
  rememberActiveProvider(resolved.settings);
  return resolved;
}

export function useReadAloudSettings(): ReadAloudSettings {
  const local = useClientSettings(selectLocalReadAloud);
  const synced = useAtomValue(serverReadAloudCandidatesAtom);
  return resolveSyncedReadAloudSettings({ local, synced }).settings;
}

/** Saves Read Aloud settings locally and replicates them to all connected writable environments. */
export function saveReadAloudSettings(
  patch: Partial<ReadAloudSettings>,
): ResolvedReadAloudSettings {
  const current = readReadAloudSyncState();
  const nextSettings: ReadAloudSettings = { ...current.settings, ...patch };
  rememberActiveProvider(nextSettings);
  const stamped = stampReadAloudSettings(nextSettings, current.updatedAt);

  void updateClientSettings({
    readAloud: stamped.settings,
    readAloudUpdatedAt: stamped.updatedAt,
  });

  const connectedIds = appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom);
  for (const environmentId of connectedIds) {
    if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) continue;
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      {
        environmentId,
        input: {
          patch: {
            readAloud: stamped.settings,
            readAloudUpdatedAt: stamped.updatedAt,
          },
        },
      },
      { reportFailure: false },
    );
  }
  return stamped;
}

/** Toggles Read Aloud on or off, stopping active playback when turning it off. */
export function toggleReadAloud(): ResolvedReadAloudSettings {
  const current = readReadAloudSyncState();
  const next = toggleReadAloudSettings(current.settings, rememberedProvider);
  if (next.provider === "off") {
    readAloudController.stop();
  }
  return saveReadAloudSettings(next);
}

/** Ensures Read Aloud is enabled before starting playback from Command K, persisting if toggled on. */
export function enableReadAloud(): ReadAloudSettings {
  const current = readReadAloudSyncState();
  if (current.settings.provider !== "off") {
    rememberActiveProvider(current.settings);
    return current.settings;
  }
  const next = enableReadAloudSettings(current.settings, rememberedProvider);
  return saveReadAloudSettings(next).settings;
}

const syncedServerVersions = new Map<EnvironmentId, string>();

function reconcileReadAloudSettingsSync(): void {
  if (!isClientSettingsHydrated()) return;
  const targets = appAtomRegistry.get(readAloudSyncTargetsAtom);
  if (targets.length === 0) return;

  const client = getClientSettings();
  const resolved = resolveSyncedReadAloudSettings({
    local: { settings: client.readAloud, updatedAt: client.readAloudUpdatedAt },
    synced: targets.map((target) => ({ settings: target.settings, updatedAt: target.updatedAt })),
  });
  rememberActiveProvider(resolved.settings);

  if (
    resolved.source === "synced" &&
    (resolved.updatedAt > client.readAloudUpdatedAt ||
      !Equal.equals(resolved.settings, client.readAloud))
  ) {
    void updateClientSettings({
      readAloud: resolved.settings,
      readAloudUpdatedAt: resolved.updatedAt,
    });
  }

  const hasExplicitValue =
    resolved.updatedAt > 0 ||
    resolved.source === "synced" ||
    !Equal.equals(resolved.settings, DEFAULT_READ_ALOUD_SETTINGS);
  if (!hasExplicitValue) return;

  for (const target of targets) {
    if (!target.canWrite) continue;
    const serverNeedsUpdate = target.settings === null || target.updatedAt < resolved.updatedAt;
    if (!serverNeedsUpdate) continue;
    const syncKey = `${target.generation}:${resolved.updatedAt}`;
    if (syncedServerVersions.get(target.environmentId) === syncKey) continue;
    syncedServerVersions.set(target.environmentId, syncKey);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      {
        environmentId: target.environmentId,
        input: {
          patch: {
            readAloud: resolved.settings,
            readAloudUpdatedAt: resolved.updatedAt,
          },
        },
      },
      { reportFailure: false },
    );
  }
}

/** Keeps Read Aloud settings synchronized between local persistence and connected environments. */
export function startReadAloudSettingsSync(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(readAloudSyncTargetsAtom, reconcileReadAloudSettingsSync),
    subscribeClientSettings(reconcileReadAloudSettingsSync),
    subscribeClientSettingsHydration(reconcileReadAloudSettingsSync),
  ];
  reconcileReadAloudSettingsSync();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
