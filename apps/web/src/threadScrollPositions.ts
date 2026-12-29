import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EMPTY_THREAD_SCROLL_POSITIONS,
  findThreadScrollPosition,
  isSameThreadScrollTarget,
  mergeThreadScrollPositions,
  normalizeThreadScrollPosition,
  ThreadScrollPositions,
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

import { environmentCatalog } from "./connection/catalog";
import {
  readLocalStorageValue,
  subscribeLocalStorageKey,
  writeLocalStorageValue,
} from "./hooks/useLocalStorage";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { environmentSummaries } from "./state/presentation";
import { serverEnvironment } from "./state/server";
import { environmentSession, readEnvironmentScope, sessionHasScope } from "./state/session";

export const THREAD_SCROLL_POSITIONS_STORAGE_KEY = "t3code:thread-scroll-positions:v1";

export { ThreadScrollPositions, type ThreadScrollPositionEntry };

// Synchronous mirror so switching threads rapidly never loses a write if storage is blocked.
let optimisticLocalPositions: ReadonlyArray<ThreadScrollPositionEntry> =
  EMPTY_THREAD_SCROLL_POSITIONS;
const removedThreadTimestamps = new Map<string, number>();

function scopedKey(ref: ScopedThreadRef): string {
  return `${ref.environmentId}:${ref.threadId}`;
}

function readLocalThreadScrollPositions(): ReadonlyArray<ThreadScrollPositionEntry> {
  const persisted = readLocalStorageValue(
    THREAD_SCROLL_POSITIONS_STORAGE_KEY,
    EMPTY_THREAD_SCROLL_POSITIONS,
    ThreadScrollPositions,
  );
  return mergeThreadScrollPositions([persisted, optimisticLocalPositions]);
}

function readConnectedServerScrollPositions(): ReadonlyArray<
  ReadonlyArray<ThreadScrollPositionEntry>
> {
  const connectedIds = appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom);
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
export function readMergedThreadScrollPosition(
  ref: ScopedThreadRef,
): ThreadScrollPositionEntry | null {
  const merged = mergeThreadScrollPositions([
    readLocalThreadScrollPositions(),
    ...readConnectedServerScrollPositions(),
  ]);
  const entry = findThreadScrollPosition(merged, ref);
  if (entry === null) return null;
  const removedAt = removedThreadTimestamps.get(scopedKey(ref));
  if (removedAt !== undefined && entry.updatedAt <= removedAt) return null;
  return entry;
}

function syncRecordedThreadScrollPosition(
  entry: ThreadScrollPositionEntry,
  localPositions: ReadonlyArray<ThreadScrollPositionEntry>,
): void {
  const connectedIds = appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom);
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

function syncRemovedThreadScrollPosition(ref: ScopedThreadRef): void {
  const connectedIds = appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom);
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

export function recordThreadScrollPosition(rawEntry: ThreadScrollPositionEntry): void {
  const entry = normalizeThreadScrollPosition(rawEntry);
  const existing = readMergedThreadScrollPosition(entry);
  if (isSameThreadScrollTarget(existing, entry)) {
    return;
  }

  removedThreadTimestamps.delete(scopedKey(entry));
  optimisticLocalPositions = withThreadScrollPosition(optimisticLocalPositions, entry);
  let updatedPositions: ReadonlyArray<ThreadScrollPositionEntry> | null = null;
  writeLocalStorageValue(
    THREAD_SCROLL_POSITIONS_STORAGE_KEY,
    (positions) => {
      updatedPositions = withThreadScrollPosition(positions, entry);
      return updatedPositions;
    },
    EMPTY_THREAD_SCROLL_POSITIONS,
    ThreadScrollPositions,
  );
  const nextLocalPositions =
    updatedPositions ?? withThreadScrollPosition(readLocalThreadScrollPositions(), entry);
  syncRecordedThreadScrollPosition(entry, nextLocalPositions);
}

export function removeThreadScrollPosition(ref: ScopedThreadRef): void {
  removedThreadTimestamps.set(scopedKey(ref), Date.now());
  optimisticLocalPositions = withoutThreadScrollPosition(optimisticLocalPositions, ref);
  writeLocalStorageValue(
    THREAD_SCROLL_POSITIONS_STORAGE_KEY,
    (positions) => withoutThreadScrollPosition(positions, ref),
    EMPTY_THREAD_SCROLL_POSITIONS,
    ThreadScrollPositions,
  );
  syncRemovedThreadScrollPosition(ref);
}

const attemptedScrollSeedGenerations = new Map<EnvironmentId, number>();

const threadScrollPositionSyncTargetsAtom = Atom.make((get) =>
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
).pipe(Atom.withLabel("web-thread-scroll-positions-sync-targets"));

function seedEmptyServersWithThreadScrollPositions(): void {
  const targets = appAtomRegistry.get(threadScrollPositionSyncTargetsAtom);
  if (targets.length === 0) return;

  const localPositions = readLocalThreadScrollPositions();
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
export function startThreadScrollPositionSync(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(
      threadScrollPositionSyncTargetsAtom,
      seedEmptyServersWithThreadScrollPositions,
    ),
    subscribeLocalStorageKey(
      THREAD_SCROLL_POSITIONS_STORAGE_KEY,
      seedEmptyServersWithThreadScrollPositions,
    ),
  ];
  seedEmptyServersWithThreadScrollPositions();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
