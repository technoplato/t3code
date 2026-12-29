import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EMPTY_THREAD_SCROLL_POSITIONS,
  findThreadScrollPosition,
  isSameThreadScrollTarget,
  mergeThreadScrollPositions,
  normalizeThreadScrollPosition,
  withThreadScrollPosition,
  type ThreadScrollPositionEntry,
} from "@t3tools/client-runtime/state/thread-scroll-position";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { environmentPresentations } from "./environments.ts";
import { readPreferences, savePreferences } from "./preferences.ts";
import { appAtomRegistry } from "./registry.ts";
import { readEnvironmentScope, serverEnvironment } from "./server.ts";

let optimisticLocalPositions: ReadonlyArray<ThreadScrollPositionEntry> =
  EMPTY_THREAD_SCROLL_POSITIONS;

function readLocalNitroThreadScrollPositions(): ReadonlyArray<ThreadScrollPositionEntry> {
  return mergeThreadScrollPositions([
    readPreferences().threadScrollPositions ?? EMPTY_THREAD_SCROLL_POSITIONS,
    optimisticLocalPositions,
  ]);
}

function readConnectedServerScrollPositions(): ReadonlyArray<
  ReadonlyArray<ThreadScrollPositionEntry>
> {
  const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  const lists: Array<ReadonlyArray<ThreadScrollPositionEntry>> = [];
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase !== "connected") continue;
    const positions = appAtomRegistry.get(
      serverEnvironment.settingsValueAtom(environmentId),
    )?.threadScrollPositions;
    if (positions !== undefined && positions.length > 0) {
      lists.push(positions);
    }
  }
  return lists;
}

/** Reads the newest remembered scroll position for `ref` across local preferences and connected servers. */
export function readMergedNitroThreadScrollPosition(
  ref: ScopedThreadRef,
): ThreadScrollPositionEntry | null {
  const merged = mergeThreadScrollPositions([
    readLocalNitroThreadScrollPositions(),
    ...readConnectedServerScrollPositions(),
  ]);
  return findThreadScrollPosition(merged, ref);
}

export function recordNitroThreadScrollPosition(rawEntry: ThreadScrollPositionEntry): void {
  const entry = normalizeThreadScrollPosition(rawEntry);
  const existing = readMergedNitroThreadScrollPosition(entry);
  if (isSameThreadScrollTarget(existing, entry)) {
    return;
  }

  optimisticLocalPositions = withThreadScrollPosition(optimisticLocalPositions, entry);
  const nextLocalPositions = withThreadScrollPosition(readLocalNitroThreadScrollPositions(), entry);
  void savePreferences({ threadScrollPositions: nextLocalPositions });

  const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  let mergedSeed: ReadonlyArray<ThreadScrollPositionEntry> | null = null;
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase !== "connected") continue;
    if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) continue;
    const serverPositions = appAtomRegistry.get(
      serverEnvironment.settingsValueAtom(environmentId),
    )?.threadScrollPositions;
    const shouldSeed = serverPositions !== undefined && serverPositions.length === 0;
    const positions = shouldSeed
      ? (mergedSeed ??= mergeThreadScrollPositions([
          nextLocalPositions,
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
