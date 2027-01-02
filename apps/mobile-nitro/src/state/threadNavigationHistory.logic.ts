import {
  isSubagentThreadId,
  mergeThreadNavigationHistories,
  withoutThreadVisit,
  withThreadVisit,
  type ThreadVisit,
  type ThreadVisitDetails,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

export interface NitroConnectedHistoryServer {
  readonly environmentId: EnvironmentId;
  readonly canWrite: boolean;
  readonly history: ReadonlyArray<ThreadVisit> | undefined;
}

export interface NitroThreadHistoryPatch {
  readonly environmentId: EnvironmentId;
  readonly visits: ReadonlyArray<ThreadVisit>;
  readonly isSeed: boolean;
}

export interface NitroThreadVisitRecordPlan {
  readonly skipped: boolean;
  readonly nextLocalHistory: ReadonlyArray<ThreadVisit>;
  readonly serverPatches: ReadonlyArray<NitroThreadHistoryPatch>;
}

export function planNitroThreadVisitRecord(input: {
  readonly visit: ThreadVisitDetails;
  readonly now: number;
  readonly localHistory: ReadonlyArray<ThreadVisit>;
  readonly connectedServers: ReadonlyArray<NitroConnectedHistoryServer>;
  readonly options?: { readonly refreshTimestamp?: boolean };
}): NitroThreadVisitRecordPlan {
  if (isSubagentThreadId(input.visit.threadId)) {
    return {
      skipped: true,
      nextLocalHistory: input.localHistory,
      serverPatches: [],
    };
  }

  const nextLocalHistory = withThreadVisit(
    input.localHistory,
    input.visit,
    input.now,
    input.options,
  );
  const entry = nextLocalHistory[0];
  if (entry === undefined || input.connectedServers.length === 0) {
    return { skipped: false, nextLocalHistory, serverPatches: [] };
  }

  let mergedSeed: ReadonlyArray<ThreadVisit> | null = null;
  const serverPatches: NitroThreadHistoryPatch[] = [];

  for (const server of input.connectedServers) {
    if (!server.canWrite) continue;
    const shouldSeed = server.history !== undefined && server.history.length === 0;
    const visits = shouldSeed
      ? (mergedSeed ??= mergeThreadNavigationHistories([
          nextLocalHistory,
          ...input.connectedServers
            .map((candidate) => candidate.history)
            .filter(
              (history): history is ReadonlyArray<ThreadVisit> =>
                history !== undefined && history.length > 0,
            ),
        ]))
      : [entry];
    if (visits.length === 0) continue;
    serverPatches.push({ environmentId: server.environmentId, visits, isSeed: shouldSeed });
  }

  return { skipped: false, nextLocalHistory, serverPatches };
}

export function planNitroThreadVisitRemoval(input: {
  readonly ref: ScopedThreadRef;
  readonly localHistory: ReadonlyArray<ThreadVisit>;
  readonly connectedServers: ReadonlyArray<
    Pick<NitroConnectedHistoryServer, "environmentId" | "canWrite">
  >;
}): {
  readonly nextLocalHistory: ReadonlyArray<ThreadVisit>;
  readonly targetEnvironmentIds: ReadonlyArray<EnvironmentId>;
} {
  return {
    nextLocalHistory: withoutThreadVisit(input.localHistory, input.ref),
    targetEnvironmentIds: input.connectedServers
      .filter((server) => server.canWrite)
      .map((server) => server.environmentId),
  };
}

export interface NitroHistorySeedTarget {
  readonly environmentId: EnvironmentId;
  readonly generation: number;
  readonly canWrite: boolean;
  readonly history: ReadonlyArray<ThreadVisit>;
}

export function planNitroThreadHistorySeed(input: {
  readonly localHistory: ReadonlyArray<ThreadVisit>;
  readonly targets: ReadonlyArray<NitroHistorySeedTarget>;
  readonly attemptedGenerations: ReadonlyMap<EnvironmentId, number>;
}): ReadonlyArray<{
  readonly environmentId: EnvironmentId;
  readonly generation: number;
  readonly visits: ReadonlyArray<ThreadVisit>;
}> {
  if (input.targets.length === 0) return [];
  const seed = mergeThreadNavigationHistories([
    input.localHistory,
    ...input.targets.map((target) => target.history),
  ]);
  if (seed.length === 0) return [];

  const plans: Array<{
    readonly environmentId: EnvironmentId;
    readonly generation: number;
    readonly visits: ReadonlyArray<ThreadVisit>;
  }> = [];
  for (const target of input.targets) {
    if (!target.canWrite || target.history.length > 0) continue;
    if (input.attemptedGenerations.get(target.environmentId) === target.generation) continue;
    plans.push({
      environmentId: target.environmentId,
      generation: target.generation,
      visits: seed,
    });
  }
  return plans;
}

export interface NitroVisitEffectState {
  readonly key: string | null;
  readonly shown: boolean;
  readonly projectId: ProjectId | undefined;
  readonly title: string | undefined;
}

export function decideNitroThreadVisitEffect(
  previous: NitroVisitEffectState,
  current: {
    readonly key: string | null;
    readonly shown: boolean;
    readonly projectId: ProjectId | undefined;
    readonly title: string | undefined;
  },
): {
  readonly nextState: NitroVisitEffectState;
  readonly refreshTimestamp: boolean | null;
} {
  if (
    !current.shown ||
    current.key === null ||
    current.projectId === undefined ||
    current.title === undefined
  ) {
    return {
      nextState: { ...previous, shown: false },
      refreshTimestamp: null,
    };
  }
  const isNewArrival = !previous.shown || previous.key !== current.key;
  const metadataChanged =
    previous.key === current.key &&
    (previous.projectId !== current.projectId || previous.title !== current.title);
  const nextState: NitroVisitEffectState = {
    key: current.key,
    shown: true,
    projectId: current.projectId,
    title: current.title,
  };
  if (isNewArrival) {
    return { nextState, refreshTimestamp: true };
  }
  if (metadataChanged) {
    return { nextState, refreshTimestamp: false };
  }
  return { nextState, refreshTimestamp: null };
}
