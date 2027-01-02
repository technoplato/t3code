import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EMPTY_THREAD_NAVIGATION_HISTORY,
  isSubagentThreadId,
  mergeThreadNavigationHistories,
  withoutThreadVisit,
  withThreadVisit,
  type ThreadVisit,
  type ThreadVisitDetails,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useRef } from "react";

import { environmentCatalog, environmentPresentations } from "./environments.ts";
import { preferencesAtom, readPreferences, savePreferences } from "./preferences.ts";
import { appAtomRegistry } from "./registry.ts";
import {
  environmentSession,
  readEnvironmentScope,
  serverEnvironment,
  sessionHasScope,
} from "./server.ts";

let optimisticLocalHistory: ReadonlyArray<ThreadVisit> = EMPTY_THREAD_NAVIGATION_HISTORY;

function readLocalNitroThreadNavigationHistory(): ReadonlyArray<ThreadVisit> {
  return mergeThreadNavigationHistories([
    optimisticLocalHistory,
    readPreferences().threadNavigationHistory ?? EMPTY_THREAD_NAVIGATION_HISTORY,
  ]);
}

function readConnectedEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  const ids: EnvironmentId[] = [];
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase === "connected") {
      ids.push(environmentId);
    }
  }
  return ids;
}

function readConnectedServerHistories(): ReadonlyArray<ReadonlyArray<ThreadVisit>> {
  const histories: Array<ReadonlyArray<ThreadVisit>> = [];
  for (const environmentId of readConnectedEnvironmentIds()) {
    const history = appAtomRegistry.get(
      serverEnvironment.settingsValueAtom(environmentId),
    )?.threadNavigationHistory;
    if (history !== undefined && history.length > 0) {
      histories.push(history);
    }
  }
  return histories;
}

function syncRecordedNitroThreadVisits(
  entry: ThreadVisit,
  localHistory: ReadonlyArray<ThreadVisit>,
): void {
  const connectedIds = readConnectedEnvironmentIds();
  if (connectedIds.length === 0) return;

  let mergedSeed: ReadonlyArray<ThreadVisit> | null = null;
  for (const environmentId of connectedIds) {
    if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) continue;
    const serverHistory = appAtomRegistry.get(
      serverEnvironment.settingsValueAtom(environmentId),
    )?.threadNavigationHistory;
    const shouldSeed = serverHistory !== undefined && serverHistory.length === 0;
    const visits = shouldSeed
      ? (mergedSeed ??= mergeThreadNavigationHistories([
          localHistory,
          ...readConnectedServerHistories(),
        ]))
      : [entry];
    if (visits.length === 0) continue;
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch: { recordThreadNavigationVisits: visits } } },
      { reportFailure: false },
    );
  }
}

function syncRemovedNitroThreadVisit(ref: ScopedThreadRef): void {
  for (const environmentId of readConnectedEnvironmentIds()) {
    if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) continue;
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch: { removeThreadNavigationVisit: ref } } },
      { reportFailure: false },
    );
  }
}

export function useNitroThreadNavigationHistory(): ReadonlyArray<ThreadVisit> {
  return useAtomValue(
    preferencesAtom,
    (prefs) => prefs.threadNavigationHistory ?? EMPTY_THREAD_NAVIGATION_HISTORY,
  );
}

export function recordNitroThreadVisit(
  visit: ThreadVisitDetails,
  options?: { readonly refreshTimestamp?: boolean },
): void {
  if (isSubagentThreadId(visit.threadId)) return;
  const now = Date.now();
  const nextLocalHistory = withThreadVisit(
    readLocalNitroThreadNavigationHistory(),
    visit,
    now,
    options,
  );
  optimisticLocalHistory = nextLocalHistory;
  void savePreferences({ threadNavigationHistory: nextLocalHistory });
  const entry = nextLocalHistory[0];
  if (entry !== undefined) {
    syncRecordedNitroThreadVisits(entry, nextLocalHistory);
  }
}

/**
 * Only for a thread known to be permanently deleted. A thread the shell merely stops listing
 * (settled, or its environment offline) keeps its entry.
 */
export function removeNitroThreadVisit(ref: ScopedThreadRef): void {
  const nextLocalHistory = withoutThreadVisit(readLocalNitroThreadNavigationHistory(), ref);
  optimisticLocalHistory = nextLocalHistory;
  void savePreferences({ threadNavigationHistory: nextLocalHistory });
  syncRemovedNitroThreadVisit(ref);
}

export function resetNitroThreadNavigationHistoryForTests(): void {
  optimisticLocalHistory = EMPTY_THREAD_NAVIGATION_HISTORY;
}

const attemptedHistorySeedGenerations = new Map<EnvironmentId, number>();

const nitroThreadNavigationHistorySyncTargetsAtom = Atom.make((get) =>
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
      : [{ environmentId, generation, canWrite, history: settings.threadNavigationHistory }];
  }),
).pipe(Atom.withLabel("nitro:thread-navigation-history-sync-targets"));

function seedEmptyServersWithNitroThreadNavigationHistory(): void {
  const targets = appAtomRegistry.get(nitroThreadNavigationHistorySyncTargetsAtom);
  if (targets.length === 0) return;

  const localHistory = readLocalNitroThreadNavigationHistory();
  const seed = mergeThreadNavigationHistories([
    localHistory,
    ...targets.map((target) => target.history),
  ]);
  if (seed.length === 0) return;

  for (const { environmentId, generation, canWrite, history } of targets) {
    if (!canWrite || history.length > 0) continue;
    if (attemptedHistorySeedGenerations.get(environmentId) === generation) continue;
    attemptedHistorySeedGenerations.set(environmentId, generation);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch: { recordThreadNavigationVisits: seed } } },
      { reportFailure: false },
    );
  }
}

/** Seeds connected servers that have no saved history yet, once per connection. */
export function startNitroThreadNavigationHistorySync(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(
      nitroThreadNavigationHistorySyncTargetsAtom,
      seedEmptyServersWithNitroThreadNavigationHistory,
    ),
    appAtomRegistry.subscribe(
      preferencesAtom,
      seedEmptyServersWithNitroThreadNavigationHistory,
    ),
  ];
  seedEmptyServersWithNitroThreadNavigationHistory();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

/**
 * Records `visit` immediately whenever a thread becomes visible (including returning via Back or
 * app foreground), and updates metadata in-place when its title or project changes.
 */
export function useRecordNitroThreadVisit(visit: ThreadVisitDetails | null, shown: boolean): void {
  const key = visit === null ? null : threadKey(visit);
  const environmentId = visit?.environmentId;
  const threadId = visit?.threadId;
  const projectId = visit?.projectId;
  const title = visit?.title;
  const lastStateRef = useRef<{
    key: string | null;
    shown: boolean;
    projectId: ProjectId | undefined;
    title: string | undefined;
  }>({ key: null, shown: false, projectId: undefined, title: undefined });

  useEffect(() => {
    if (
      !shown ||
      key === null ||
      environmentId === undefined ||
      threadId === undefined ||
      projectId === undefined ||
      title === undefined
    ) {
      lastStateRef.current.shown = false;
      return;
    }
    const previous = lastStateRef.current;
    const isNewArrival = !previous.shown || previous.key !== key;
    const metadataChanged =
      previous.key === key && (previous.projectId !== projectId || previous.title !== title);
    lastStateRef.current = { key, shown: true, projectId, title };
    if (isNewArrival) {
      recordNitroThreadVisit(
        { environmentId, threadId, projectId, title },
        { refreshTimestamp: true },
      );
    } else if (metadataChanged) {
      recordNitroThreadVisit(
        { environmentId, threadId, projectId, title },
        { refreshTimestamp: false },
      );
    }
  }, [key, shown, environmentId, threadId, projectId, title]);
}
