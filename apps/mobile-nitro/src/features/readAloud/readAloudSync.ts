import { useAtomValue } from "@effect/atom-react";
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
import * as Equal from "effect/Equal";
import * as Atom from "effect/reactivity/Atom";

import { environmentPresentations } from "../../state/environments.ts";
import {
  preferencesAtom,
  preferencesLoadedAtom,
  readPreferences,
  savePreferences,
} from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  environmentSession,
  readEnvironmentScope,
  serverEnvironment,
  sessionHasScope,
} from "../../state/server.ts";
import { readAloudController } from "./playback.ts";

interface NitroReadAloudSyncTarget {
  readonly environmentId: EnvironmentId;
  readonly canWrite: boolean;
  readonly settings: ReadAloudSettings | null;
  readonly updatedAt: number;
}

const nitroReadAloudSyncTargetsAtom = Atom.make((get): ReadonlyArray<NitroReadAloudSyncTarget> => {
  const presentations = get(environmentPresentations.presentationsAtom);
  const targets: NitroReadAloudSyncTarget[] = [];
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase !== "connected") continue;
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    if (settings === null) continue;
    const canWrite = sessionHasScope(
      get(environmentSession.sessionStateAtom(environmentId)),
      AuthSettingsWriteScope,
    );
    targets.push({
      environmentId,
      canWrite,
      settings: settings.readAloud,
      updatedAt: settings.readAloudUpdatedAt,
    });
  }
  return targets;
}).pipe(Atom.withLabel("nitro:read-aloud-sync-targets"));

const nitroServerReadAloudCandidatesAtom = Atom.make((get): ReadonlyArray<ReadAloudSyncCandidate> =>
  get(nitroReadAloudSyncTargetsAtom).map((target) => ({
    settings: target.settings,
    updatedAt: target.updatedAt,
  })),
).pipe(Atom.withLabel("nitro:read-aloud-synced-candidates"));

let rememberedProvider: ActiveReadAloudProvider | null = null;

function rememberActiveProvider(settings: ReadAloudSettings): void {
  if (settings.provider !== "off") {
    rememberedProvider = settings.provider;
  }
}

export function readNitroReadAloudSyncState(): ResolvedReadAloudSettings {
  const prefs = readPreferences();
  const resolved = resolveSyncedReadAloudSettings({
    local: { settings: prefs.readAloud, updatedAt: prefs.readAloudUpdatedAt },
    synced: appAtomRegistry.get(nitroServerReadAloudCandidatesAtom),
  });
  rememberActiveProvider(resolved.settings);
  return resolved;
}

export function useNitroReadAloudSettings(): ReadAloudSettings {
  const localReadAloud = useAtomValue(preferencesAtom, (prefs) => prefs.readAloud);
  const localUpdatedAt = useAtomValue(preferencesAtom, (prefs) => prefs.readAloudUpdatedAt);
  const synced = useAtomValue(nitroServerReadAloudCandidatesAtom);
  return resolveSyncedReadAloudSettings({
    local: { settings: localReadAloud, updatedAt: localUpdatedAt },
    synced,
  }).settings;
}

/** Saves Read Aloud settings locally and replicates them to all connected writable environments. */
export function saveNitroReadAloudSettings(
  patch: Partial<ReadAloudSettings>,
): ResolvedReadAloudSettings {
  const current = readNitroReadAloudSyncState();
  const nextSettings: ReadAloudSettings = { ...current.settings, ...patch };
  rememberActiveProvider(nextSettings);
  const stamped = stampReadAloudSettings(nextSettings, current.updatedAt);

  void savePreferences({
    readAloud: stamped.settings,
    readAloudUpdatedAt: stamped.updatedAt,
  });

  const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase !== "connected") continue;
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
export function toggleNitroReadAloud(): ResolvedReadAloudSettings {
  const current = readNitroReadAloudSyncState();
  const next = toggleReadAloudSettings(current.settings, rememberedProvider);
  if (next.provider === "off") {
    readAloudController.stop();
  }
  return saveNitroReadAloudSettings(next);
}

/** Ensures Read Aloud is enabled before starting playback from Command K, persisting if toggled on. */
export function enableNitroReadAloud(): ReadAloudSettings {
  const current = readNitroReadAloudSyncState();
  if (current.settings.provider !== "off") {
    rememberActiveProvider(current.settings);
    return current.settings;
  }
  const next = enableReadAloudSettings(current.settings, rememberedProvider);
  return saveNitroReadAloudSettings(next).settings;
}

const syncedServerVersions = new Map<EnvironmentId, number>();

function reconcileNitroReadAloudSettingsSync(): void {
  if (!appAtomRegistry.get(preferencesLoadedAtom)) return;
  const targets = appAtomRegistry.get(nitroReadAloudSyncTargetsAtom);
  const connectedIds = new Set(targets.map((target) => target.environmentId));
  for (const environmentId of syncedServerVersions.keys()) {
    if (!connectedIds.has(environmentId)) syncedServerVersions.delete(environmentId);
  }
  if (targets.length === 0) return;

  const prefs = readPreferences();
  const resolved = resolveSyncedReadAloudSettings({
    local: { settings: prefs.readAloud, updatedAt: prefs.readAloudUpdatedAt },
    synced: targets.map((target) => ({ settings: target.settings, updatedAt: target.updatedAt })),
  });
  rememberActiveProvider(resolved.settings);

  if (
    resolved.source === "synced" &&
    (resolved.updatedAt > prefs.readAloudUpdatedAt ||
      !Equal.equals(resolved.settings, prefs.readAloud))
  ) {
    void savePreferences({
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
    if (syncedServerVersions.get(target.environmentId) === resolved.updatedAt) continue;
    syncedServerVersions.set(target.environmentId, resolved.updatedAt);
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

/** Keeps Read Aloud settings synchronized between local preferences and connected environments. */
export function installNitroReadAloudSettingsSync(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(nitroReadAloudSyncTargetsAtom, reconcileNitroReadAloudSettingsSync),
    appAtomRegistry.subscribe(preferencesAtom, reconcileNitroReadAloudSettingsSync),
    appAtomRegistry.subscribe(preferencesLoadedAtom, reconcileNitroReadAloudSettingsSync),
  ];
  reconcileNitroReadAloudSettingsSync();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
