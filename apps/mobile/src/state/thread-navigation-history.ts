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

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "./atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "./preferences";
import { connectedEnvironmentIdsAtom } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession, readEnvironmentScope, sessionHasScope } from "./session";

export function useMobileThreadNavigationHistory(): ReadonlyArray<ThreadVisit> {
  const preferences = useAtomValue(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences)) {
    return EMPTY_THREAD_NAVIGATION_HISTORY;
  }
  return preferences.value.threadNavigationHistory ?? EMPTY_THREAD_NAVIGATION_HISTORY;
}

function readLocalMobileThreadNavigationHistory(): ReadonlyArray<ThreadVisit> {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences)) {
    return EMPTY_THREAD_NAVIGATION_HISTORY;
  }
  return preferences.value.threadNavigationHistory ?? EMPTY_THREAD_NAVIGATION_HISTORY;
}

function readConnectedServerHistories(): ReadonlyArray<ReadonlyArray<ThreadVisit>> {
  const connectedIds = appAtomRegistry.get(connectedEnvironmentIdsAtom);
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

function syncRecordedMobileThreadVisits(
  entry: ThreadVisit,
  localHistory: ReadonlyArray<ThreadVisit>,
): void {
  const connectedIds = appAtomRegistry.get(connectedEnvironmentIdsAtom);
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

function syncRemovedMobileThreadVisit(ref: ScopedThreadRef): void {
  const connectedIds = appAtomRegistry.get(connectedEnvironmentIdsAtom);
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

export function recordMobileThreadVisit(
  visit: ThreadVisitDetails,
  options?: { readonly refreshTimestamp?: boolean },
): void {
  if (isSubagentThreadId(visit.threadId)) return;
  const now = Date.now();
  const nextLocalHistory = withThreadVisit(
    readLocalMobileThreadNavigationHistory(),
    visit,
    now,
    options,
  );
  void runAtomCommand(
    appAtomRegistry,
    saveMobilePreferences,
    {
      transform: (current) => ({
        threadNavigationHistory: withThreadVisit(
          current.threadNavigationHistory ?? EMPTY_THREAD_NAVIGATION_HISTORY,
          visit,
          now,
          options,
        ),
      }),
    },
    { reportFailure: false },
  );
  const entry = nextLocalHistory[0];
  if (entry !== undefined) {
    syncRecordedMobileThreadVisits(entry, nextLocalHistory);
  }
}

/**
 * Only for a thread known to be gone. A thread the shell merely stops listing (settled, or its
 * environment offline) keeps its entry.
 */
export function removeMobileThreadVisit(ref: ScopedThreadRef): void {
  void runAtomCommand(
    appAtomRegistry,
    saveMobilePreferences,
    {
      transform: (current) => ({
        threadNavigationHistory: withoutThreadVisit(
          current.threadNavigationHistory ?? EMPTY_THREAD_NAVIGATION_HISTORY,
          ref,
        ),
      }),
    },
    { reportFailure: false },
  );
  syncRemovedMobileThreadVisit(ref);
}

const attemptedHistorySeedGenerations = new Map<EnvironmentId, number>();

const mobileThreadNavigationHistorySyncTargetsAtom = Atom.make((get) =>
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
).pipe(Atom.withLabel("mobile-thread-navigation-history-sync-targets"));

function seedEmptyServersWithMobileThreadNavigationHistory(): void {
  const targets = appAtomRegistry.get(mobileThreadNavigationHistorySyncTargetsAtom);
  if (targets.length === 0) return;

  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences)) return;
  const localHistory = preferences.value.threadNavigationHistory ?? EMPTY_THREAD_NAVIGATION_HISTORY;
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
export function startMobileThreadNavigationHistorySync(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(
      mobileThreadNavigationHistorySyncTargetsAtom,
      seedEmptyServersWithMobileThreadNavigationHistory,
    ),
    appAtomRegistry.subscribe(
      mobilePreferencesAtom,
      seedEmptyServersWithMobileThreadNavigationHistory,
    ),
  ];
  seedEmptyServersWithMobileThreadNavigationHistory();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

/**
 * Records `visit` immediately whenever a thread becomes visible (including returning to a mounted
 * thread via Back/Split View), and updates metadata in-place when its title or project changes.
 */
export function useRecordMobileThreadVisit(visit: ThreadVisitDetails | null, shown: boolean): void {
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists the visit immediately on thread entry or return and refreshes metadata in-place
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
      recordMobileThreadVisit(
        { environmentId, threadId, projectId, title },
        { refreshTimestamp: true },
      );
    } else if (metadataChanged) {
      recordMobileThreadVisit(
        { environmentId, threadId, projectId, title },
        { refreshTimestamp: false },
      );
    }
  }, [key, shown, environmentId, threadId, projectId, title]);
}
