import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EMPTY_THREAD_SCROLL_POSITIONS,
  findThreadScrollPosition,
  isSameThreadScrollTarget,
  mergeThreadScrollPositions,
  normalizeThreadScrollPosition,
  withoutThreadScrollPosition,
  withThreadScrollPosition,
  type ThreadScrollPositionEntry,
} from "@t3tools/client-runtime/state/thread-scroll-position";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "./atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "./preferences";
import { connectedEnvironmentIdsAtom } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession, readEnvironmentScope, sessionHasScope } from "./session";

// Synchronous in-memory mirror so a fast swipe-back + reopen never races AsyncStorage persistence.
let optimisticLocalPositions: ReadonlyArray<ThreadScrollPositionEntry> =
  EMPTY_THREAD_SCROLL_POSITIONS;
const removedThreadTimestamps = new Map<string, number>();

function scopedKey(ref: ScopedThreadRef): string {
  return `${ref.environmentId}:${ref.threadId}`;
}

function readLocalMobileThreadScrollPositions(): ReadonlyArray<ThreadScrollPositionEntry> {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  const persisted = AsyncResult.isSuccess(preferences)
    ? (preferences.value.threadScrollPositions ?? EMPTY_THREAD_SCROLL_POSITIONS)
    : EMPTY_THREAD_SCROLL_POSITIONS;
  return mergeThreadScrollPositions([persisted, optimisticLocalPositions]);
}

function readConnectedServerScrollPositions(): ReadonlyArray<
  ReadonlyArray<ThreadScrollPositionEntry>
> {
  const connectedIds = appAtomRegistry.get(connectedEnvironmentIdsAtom);
  const lists: Array<ReadonlyArray<ThreadScrollPositionEntry>> = [];
  for (const environmentId of connectedIds) {
    const positions = appAtomRegistry.get(
      serverEnvironment.settingsValueAtom(environmentId),
    )?.threadScrollPositions;
    if (positions !== undefined && positions.length > 0) {
      lists.push(positions);
    }
  }
  return lists;
}

/** Reads the newest remembered scroll position for `ref` across local storage and all connected servers. */
export function readMergedMobileThreadScrollPosition(
  ref: ScopedThreadRef,
): ThreadScrollPositionEntry | null {
  const merged = mergeThreadScrollPositions([
    readLocalMobileThreadScrollPositions(),
    ...readConnectedServerScrollPositions(),
  ]);
  const entry = findThreadScrollPosition(merged, ref);
  if (entry === null) return null;
  const removedAt = removedThreadTimestamps.get(scopedKey(ref));
  if (removedAt !== undefined && entry.updatedAt <= removedAt) return null;
  return entry;
}

function syncRecordedMobileThreadScrollPosition(
  entry: ThreadScrollPositionEntry,
  localPositions: ReadonlyArray<ThreadScrollPositionEntry>,
): void {
  const connectedIds = appAtomRegistry.get(connectedEnvironmentIdsAtom);
  if (connectedIds.length === 0) return;

  let mergedSeed: ReadonlyArray<ThreadScrollPositionEntry> | null = null;
  for (const environmentId of connectedIds) {
    if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) continue;
    const serverPositions = appAtomRegistry.get(
      serverEnvironment.settingsValueAtom(environmentId),
    )?.threadScrollPositions;
    const shouldSeed = serverPositions !== undefined && serverPositions.length === 0;
    const positions = shouldSeed
      ? (mergedSeed ??= mergeThreadScrollPositions([
          localPositions,
          ...readConnectedServerScrollPositions(),
        ]))
      : [entry];
    if (positions.length === 0) continue;
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch: { recordThreadScrollPositions: positions } } },
      { reportFailure: false },
    );
  }
}

function syncRemovedMobileThreadScrollPosition(ref: ScopedThreadRef): void {
  const connectedIds = appAtomRegistry.get(connectedEnvironmentIdsAtom);
  for (const environmentId of connectedIds) {
    if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) continue;
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch: { removeThreadScrollPosition: ref } } },
      { reportFailure: false },
    );
  }
}

export function recordMobileThreadScrollPosition(rawEntry: ThreadScrollPositionEntry): void {
  const entry = normalizeThreadScrollPosition(rawEntry);
  const existing = readMergedMobileThreadScrollPosition(entry);
  if (isSameThreadScrollTarget(existing, entry)) {
    return;
  }

  removedThreadTimestamps.delete(scopedKey(entry));
  optimisticLocalPositions = withThreadScrollPosition(optimisticLocalPositions, entry);
  const nextLocalPositions = withThreadScrollPosition(
    readLocalMobileThreadScrollPositions(),
    entry,
  );

  void runAtomCommand(
    appAtomRegistry,
    saveMobilePreferences,
    {
      transform: (current) => ({
        threadScrollPositions: withThreadScrollPosition(
          current.threadScrollPositions ?? EMPTY_THREAD_SCROLL_POSITIONS,
          entry,
        ),
      }),
    },
    { reportFailure: false },
  );
  syncRecordedMobileThreadScrollPosition(entry, nextLocalPositions);
}

export function removeMobileThreadScrollPosition(ref: ScopedThreadRef): void {
  removedThreadTimestamps.set(scopedKey(ref), Date.now());
  optimisticLocalPositions = withoutThreadScrollPosition(optimisticLocalPositions, ref);
  void runAtomCommand(
    appAtomRegistry,
    saveMobilePreferences,
    {
      transform: (current) => ({
        threadScrollPositions: withoutThreadScrollPosition(
          current.threadScrollPositions ?? EMPTY_THREAD_SCROLL_POSITIONS,
          ref,
        ),
      }),
    },
    { reportFailure: false },
  );
  syncRemovedMobileThreadScrollPosition(ref);
}

const attemptedScrollSeedGenerations = new Map<EnvironmentId, number>();

const mobileThreadScrollPositionSyncTargetsAtom = Atom.make((get) =>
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
      : [{ environmentId, generation, canWrite, positions: settings.threadScrollPositions }];
  }),
).pipe(Atom.withLabel("mobile-thread-scroll-positions-sync-targets"));

function seedEmptyServersWithMobileThreadScrollPositions(): void {
  const targets = appAtomRegistry.get(mobileThreadScrollPositionSyncTargetsAtom);
  if (targets.length === 0) return;

  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences)) return;
  const localPositions = mergeThreadScrollPositions([
    preferences.value.threadScrollPositions ?? EMPTY_THREAD_SCROLL_POSITIONS,
    optimisticLocalPositions,
  ]);
  const seed = mergeThreadScrollPositions([
    localPositions,
    ...targets.map((target) => target.positions),
  ]);
  if (seed.length === 0) return;

  for (const { environmentId, generation, canWrite, positions } of targets) {
    if (!canWrite || positions.length > 0) continue;
    if (attemptedScrollSeedGenerations.get(environmentId) === generation) continue;
    attemptedScrollSeedGenerations.set(environmentId, generation);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch: { recordThreadScrollPositions: seed } } },
      { reportFailure: false },
    );
  }
}

/** Seeds connected servers that have no saved scroll positions yet, once per connection. */
export function startMobileThreadScrollPositionSync(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(
      mobileThreadScrollPositionSyncTargetsAtom,
      seedEmptyServersWithMobileThreadScrollPositions,
    ),
    appAtomRegistry.subscribe(
      mobilePreferencesAtom,
      seedEmptyServersWithMobileThreadScrollPositions,
    ),
  ];
  seedEmptyServersWithMobileThreadScrollPositions();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
