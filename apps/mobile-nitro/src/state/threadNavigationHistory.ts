import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EMPTY_THREAD_NAVIGATION_HISTORY,
  type ThreadVisit,
  type ThreadVisitDetails,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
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
import {
  decideNitroThreadVisitEffect,
  planNitroThreadHistorySeed,
  planNitroThreadVisitRecord,
  planNitroThreadVisitRemoval,
  type NitroConnectedHistoryServer,
  type NitroVisitEffectState,
} from "./threadNavigationHistory.logic.ts";

function readLocalNitroThreadNavigationHistory(): ReadonlyArray<ThreadVisit> {
  return readPreferences().threadNavigationHistory ?? EMPTY_THREAD_NAVIGATION_HISTORY;
}

function readConnectedHistoryServers(): ReadonlyArray<NitroConnectedHistoryServer> {
  const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  const servers: NitroConnectedHistoryServer[] = [];
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase !== "connected") continue;
    servers.push({
      environmentId,
      canWrite: readEnvironmentScope(environmentId, AuthSettingsWriteScope),
      history: appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))
        ?.threadNavigationHistory,
    });
  }
  return servers;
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
  const plan = planNitroThreadVisitRecord({
    visit,
    now: Date.now(),
    localHistory: readLocalNitroThreadNavigationHistory(),
    connectedServers: readConnectedHistoryServers(),
    ...(options === undefined ? {} : { options }),
  });
  if (plan.skipped) return;
  const seedPatches = plan.serverPatches.filter((patch) => patch.isSeed);
  if (seedPatches.length > 0) {
    const generationsByEnv = new Map(
      appAtomRegistry
        .get(nitroThreadNavigationHistorySyncTargetsAtom)
        .map((target) => [target.environmentId, target.generation]),
    );
    for (const patch of seedPatches) {
      const generation = generationsByEnv.get(patch.environmentId);
      if (generation !== undefined) {
        attemptedHistorySeedGenerations.set(patch.environmentId, generation);
      }
    }
  }
  void savePreferences({ threadNavigationHistory: plan.nextLocalHistory });
  for (const patch of plan.serverPatches) {
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      {
        environmentId: patch.environmentId,
        input: { patch: { recordThreadNavigationVisits: patch.visits } },
      },
      { reportFailure: false },
    );
  }
}

/**
 * Only for a thread known to be permanently deleted. A thread the shell merely stops listing
 * (settled, or its environment offline) keeps its entry.
 */
export function removeNitroThreadVisit(ref: ScopedThreadRef): void {
  const plan = planNitroThreadVisitRemoval({
    ref,
    localHistory: readLocalNitroThreadNavigationHistory(),
    connectedServers: readConnectedHistoryServers(),
  });
  void savePreferences({ threadNavigationHistory: plan.nextLocalHistory });
  for (const environmentId of plan.targetEnvironmentIds) {
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch: { removeThreadNavigationVisit: ref } } },
      { reportFailure: false },
    );
  }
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
  const plans = planNitroThreadHistorySeed({
    localHistory: readLocalNitroThreadNavigationHistory(),
    targets: appAtomRegistry.get(nitroThreadNavigationHistorySyncTargetsAtom),
    attemptedGenerations: attemptedHistorySeedGenerations,
  });
  for (const plan of plans) {
    attemptedHistorySeedGenerations.set(plan.environmentId, plan.generation);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      {
        environmentId: plan.environmentId,
        input: { patch: { recordThreadNavigationVisits: plan.visits } },
      },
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
    appAtomRegistry.subscribe(preferencesAtom, seedEmptyServersWithNitroThreadNavigationHistory),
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
  const lastStateRef = useRef<NitroVisitEffectState>({
    key: null,
    shown: false,
    projectId: undefined,
    title: undefined,
  });

  useEffect(() => {
    const decision = decideNitroThreadVisitEffect(lastStateRef.current, {
      key,
      shown,
      projectId,
      title,
    });
    lastStateRef.current = decision.nextState;
    if (
      decision.refreshTimestamp === null ||
      environmentId === undefined ||
      threadId === undefined ||
      projectId === undefined ||
      title === undefined
    ) {
      return;
    }
    recordNitroThreadVisit(
      { environmentId, threadId, projectId, title },
      { refreshTimestamp: decision.refreshTimestamp },
    );
  }, [key, shown, environmentId, threadId, projectId, title]);
}
