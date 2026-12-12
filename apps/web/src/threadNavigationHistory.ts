import { threadKey } from "@t3tools/client-runtime/state/entities";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EMPTY_THREAD_NAVIGATION_HISTORY,
  mergeThreadNavigationHistories,
  resolveThreadHistoryRows,
  shellOpensToThreadVisits,
  THREAD_NAVIGATION_HISTORY_LIMIT,
  THREAD_VISIT_DWELL_MS,
  ThreadNavigationHistory,
  withoutThreadVisit,
  withThreadVisit,
  type ThreadVisit,
  type ThreadVisitDetails,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useState } from "react";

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

export const THREAD_NAVIGATION_HISTORY_STORAGE_KEY = "t3code:thread-history:v1";

export {
  EMPTY_THREAD_NAVIGATION_HISTORY,
  mergeThreadNavigationHistories,
  resolveThreadHistoryRows,
  shellOpensToThreadVisits,
  THREAD_NAVIGATION_HISTORY_LIMIT,
  ThreadNavigationHistory,
  withoutThreadVisit,
  withThreadVisit,
  type ThreadVisit,
  type ThreadVisitDetails,
};

function readConnectedServerHistories(): ReadonlyArray<ReadonlyArray<ThreadVisit>> {
  const connectedIds = appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom);
  const histories: Array<ReadonlyArray<ThreadVisit>> = [];
  for (const environmentId of connectedIds) {
    const history = appAtomRegistry.get(
      serverEnvironment.settingsValueAtom(environmentId),
    )?.threadNavigationHistory;
    if (history !== undefined && history.length > 0) {
      histories.push(history);
    }
  }
  return histories;
}

function syncRecordedThreadVisits(
  entry: ThreadVisit,
  localHistory: ReadonlyArray<ThreadVisit>,
): void {
  const connectedIds = appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom);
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

function syncRemovedThreadVisit(ref: ScopedThreadRef): void {
  const connectedIds = appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom);
  for (const environmentId of connectedIds) {
    if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) continue;
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch: { removeThreadNavigationVisit: ref } } },
      { reportFailure: false },
    );
  }
}

function recordThreadVisit(visit: ThreadVisitDetails): void {
  let updatedHistory: ReadonlyArray<ThreadVisit> | null = null;
  const now = Date.now();
  writeLocalStorageValue(
    THREAD_NAVIGATION_HISTORY_STORAGE_KEY,
    (history) => {
      updatedHistory = withThreadVisit(history, visit, now);
      return updatedHistory;
    },
    EMPTY_THREAD_NAVIGATION_HISTORY,
    ThreadNavigationHistory,
  );
  const nextHistory =
    updatedHistory ?? withThreadVisit(EMPTY_THREAD_NAVIGATION_HISTORY, visit, now);
  const entry = nextHistory[0];
  if (entry !== undefined) {
    syncRecordedThreadVisits(entry, nextHistory);
  }
}

/**
 * Only for a thread known to be gone. A thread the shell merely stops listing (settled, or its
 * environment offline) keeps its entry.
 */
export function removeThreadVisit(ref: ScopedThreadRef): void {
  writeLocalStorageValue(
    THREAD_NAVIGATION_HISTORY_STORAGE_KEY,
    (history) => withoutThreadVisit(history, ref),
    EMPTY_THREAD_NAVIGATION_HISTORY,
    ThreadNavigationHistory,
  );
  syncRemovedThreadVisit(ref);
}

const attemptedHistorySeedGenerations = new Map<EnvironmentId, number>();

const threadNavigationHistorySyncTargetsAtom = Atom.make((get) =>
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
).pipe(Atom.withLabel("web-thread-navigation-history-sync-targets"));

function seedEmptyServersWithThreadNavigationHistory(): void {
  const targets = appAtomRegistry.get(threadNavigationHistorySyncTargetsAtom);
  if (targets.length === 0) return;

  const localHistory = readLocalStorageValue(
    THREAD_NAVIGATION_HISTORY_STORAGE_KEY,
    EMPTY_THREAD_NAVIGATION_HISTORY,
    ThreadNavigationHistory,
  );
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
export function startThreadNavigationHistorySync(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(
      threadNavigationHistorySyncTargetsAtom,
      seedEmptyServersWithThreadNavigationHistory,
    ),
    subscribeLocalStorageKey(
      THREAD_NAVIGATION_HISTORY_STORAGE_KEY,
      seedEmptyServersWithThreadNavigationHistory,
    ),
  ];
  seedEmptyServersWithThreadNavigationHistory();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

/**
 * Records `visit` once the route has stayed on it, and again when its title or project changes.
 * `shown` is false while the thread sits behind Settings or Usage, or has no view yet.
 */
export function useRecordThreadVisit(visit: ThreadVisitDetails | null, shown: boolean): void {
  const key = visit === null ? null : threadKey(visit);
  // Sticks once the thread shows, so opening Settings over it does not cancel the wait.
  const [arrivedKey, setArrivedKey] = useState<string | null>(null);
  const nextArrivedKey = key !== null && (shown || arrivedKey === key) ? key : null;
  if (nextArrivedKey !== arrivedKey) setArrivedKey(nextArrivedKey);

  const environmentId = visit?.environmentId;
  const threadId = visit?.threadId;
  const projectId = visit?.projectId;
  const title = visit?.title;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes the visit to localStorage after the dwell; leaving the thread first cancels it
  useEffect(() => {
    if (
      arrivedKey === null ||
      environmentId === undefined ||
      threadId === undefined ||
      projectId === undefined ||
      title === undefined
    ) {
      return;
    }
    const timer = setTimeout(
      () => recordThreadVisit({ environmentId, threadId, projectId, title }),
      THREAD_VISIT_DWELL_MS,
    );
    return () => clearTimeout(timer);
  }, [arrivedKey, environmentId, threadId, projectId, title]);
}
