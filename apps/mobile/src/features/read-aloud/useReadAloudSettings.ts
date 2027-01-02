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
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentSession, readEnvironmentScope, sessionHasScope } from "../../state/session";
import { readAloudController } from "./playback";

interface MobileReadAloudSyncTarget {
  readonly environmentId: EnvironmentId;
  readonly generation: number;
  readonly canWrite: boolean;
  readonly settings: ReadAloudSettings | null;
  readonly updatedAt: number;
}

const mobileReadAloudSyncTargetsAtom = Atom.make((get): ReadonlyArray<MobileReadAloudSyncTarget> =>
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
).pipe(Atom.withLabel("mobile-read-aloud-sync-targets"));

const mobileServerReadAloudCandidatesAtom = Atom.make(
  (get): ReadonlyArray<ReadAloudSyncCandidate> =>
    get(mobileReadAloudSyncTargetsAtom).map((target) => ({
      settings: target.settings,
      updatedAt: target.updatedAt,
    })),
).pipe(Atom.withLabel("mobile-read-aloud-synced-candidates"));

let rememberedProvider: ActiveReadAloudProvider | null = null;

function rememberActiveProvider(settings: ReadAloudSettings): void {
  if (settings.provider !== "off") {
    rememberedProvider = settings.provider;
  }
}

export function readMobileReadAloudSyncState(): ResolvedReadAloudSettings {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  const local = AsyncResult.isSuccess(preferences)
    ? {
        settings: preferences.value.readAloud ?? null,
        updatedAt: preferences.value.readAloudUpdatedAt ?? 0,
      }
    : { settings: null, updatedAt: 0 };
  const resolved = resolveSyncedReadAloudSettings({
    local,
    synced: appAtomRegistry.get(mobileServerReadAloudCandidatesAtom),
  });
  rememberActiveProvider(resolved.settings);
  return resolved;
}

/** The saved and server-synced read-aloud settings, or the defaults until preferences load. */
export function useReadAloudSettings(): ReadAloudSettings {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const synced = useAtomValue(mobileServerReadAloudCandidatesAtom);
  const local = AsyncResult.isSuccess(preferences)
    ? {
        settings: preferences.value.readAloud ?? null,
        updatedAt: preferences.value.readAloudUpdatedAt ?? 0,
      }
    : { settings: null, updatedAt: 0 };
  return resolveSyncedReadAloudSettings({ local, synced }).settings;
}

/** Saves Read Aloud settings locally and replicates them to all connected writable environments. */
export function saveMobileReadAloudSettings(
  patch: Partial<ReadAloudSettings>,
): ResolvedReadAloudSettings {
  const current = readMobileReadAloudSyncState();
  const nextSettings: ReadAloudSettings = { ...current.settings, ...patch };
  rememberActiveProvider(nextSettings);
  const stamped = stampReadAloudSettings(nextSettings, current.updatedAt);

  void runAtomCommand(
    appAtomRegistry,
    saveMobilePreferences,
    {
      readAloud: stamped.settings,
      readAloudUpdatedAt: stamped.updatedAt,
    },
    { reportFailure: false },
  );

  const connectedIds = appAtomRegistry.get(connectedEnvironmentIdsAtom);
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
export function toggleMobileReadAloud(): ResolvedReadAloudSettings {
  const current = readMobileReadAloudSyncState();
  const next = toggleReadAloudSettings(current.settings, rememberedProvider);
  if (next.provider === "off") {
    readAloudController.stop();
  }
  return saveMobileReadAloudSettings(next);
}

/** Ensures Read Aloud is enabled before starting playback from Command K, persisting if toggled on. */
export function enableMobileReadAloud(): ReadAloudSettings {
  const current = readMobileReadAloudSyncState();
  if (current.settings.provider !== "off") {
    rememberActiveProvider(current.settings);
    return current.settings;
  }
  const next = enableReadAloudSettings(current.settings, rememberedProvider);
  return saveMobileReadAloudSettings(next).settings;
}

const syncedServerVersions = new Map<EnvironmentId, string>();

function reconcileMobileReadAloudSettingsSync(): void {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences)) return;
  const targets = appAtomRegistry.get(mobileReadAloudSyncTargetsAtom);
  if (targets.length === 0) return;

  const localSettings = preferences.value.readAloud ?? null;
  const localUpdatedAt = preferences.value.readAloudUpdatedAt ?? 0;
  const resolved = resolveSyncedReadAloudSettings({
    local: { settings: localSettings, updatedAt: localUpdatedAt },
    synced: targets.map((target) => ({ settings: target.settings, updatedAt: target.updatedAt })),
  });
  rememberActiveProvider(resolved.settings);

  if (
    resolved.source === "synced" &&
    (resolved.updatedAt > localUpdatedAt || !Equal.equals(resolved.settings, localSettings))
  ) {
    void runAtomCommand(
      appAtomRegistry,
      saveMobilePreferences,
      {
        readAloud: resolved.settings,
        readAloudUpdatedAt: resolved.updatedAt,
      },
      { reportFailure: false },
    );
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

/** Keeps Read Aloud settings synchronized between mobile preferences and connected environments. */
export function startMobileReadAloudSettingsSync(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(mobileReadAloudSyncTargetsAtom, reconcileMobileReadAloudSettingsSync),
    appAtomRegistry.subscribe(mobilePreferencesAtom, reconcileMobileReadAloudSettingsSync),
  ];
  reconcileMobileReadAloudSettingsSync();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
