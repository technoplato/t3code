import {
  FOCUSED_THREAD_MAX_RECENT,
  FOCUSED_THREAD_SCHEMA_VERSION,
  FOCUSED_THREAD_STALE_AFTER_SECONDS,
  type FocusedThreadCaptainKind,
  type FocusedThreadEntry,
  type FocusedThreadSnapshot,
  type FocusedThreadTandemListen,
} from "@t3tools/contracts/background";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { threadLinkHref } from "@t3tools/shared/threadLinks";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { ViewClientDescription } from "./clientViewHydration.ts";
import type { TrackedClientView } from "./clientViewRegistry.ts";

export const FOCUSED_THREAD_FILE_NAME = "focused-thread.json";
const MAX_PARENT_CAPTAIN_DEPTH = 16;

/** Server-owned orchestration metadata for one thread; never trusted from client reports. */
export interface FocusedThreadSummary {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly projectTitle: string | null;
  readonly title: string;
  readonly captain: { readonly kind?: FocusedThreadCaptainKind | undefined } | null;
  readonly lineage: {
    readonly parentThreadId: ThreadId | null;
    readonly relationshipToParent: "fork" | "subagent" | null;
  };
  readonly deletedAt: DateTime.Utc | null;
}

interface ResolvedParentCaptain {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly kind: FocusedThreadCaptainKind;
}

function isoFromMs(ms: number): string {
  const safeMs = Number.isFinite(ms) ? Math.max(0, Math.trunc(ms)) : 0;
  return DateTime.formatIso(DateTime.makeUnsafe(safeMs));
}

export function emptyFocusedThreadSnapshot(input: {
  readonly environmentId: EnvironmentId | null;
  readonly serverPid: number;
  readonly nowMs: number;
  readonly tandemListen?: FocusedThreadTandemListen | undefined;
}): FocusedThreadSnapshot {
  return {
    schemaVersion: FOCUSED_THREAD_SCHEMA_VERSION,
    updatedAt: isoFromMs(input.nowMs),
    staleAfterSeconds: FOCUSED_THREAD_STALE_AFTER_SECONDS,
    serverPid: input.serverPid,
    environmentId: input.environmentId,
    focusedThreadId: null,
    threadUri: null,
    projectId: null,
    projectTitle: null,
    title: null,
    captain: false,
    captainKind: null,
    parentCaptainThreadId: null,
    parentCaptainTitle: null,
    parentCaptainKind: null,
    surface: null,
    appActive: false,
    visible: false,
    lastActiveAt: null,
    leaseExpiresAt: null,
    device: null,
    recentFocused: [],
    ...(input.tandemListen === undefined ? {} : { tandemListen: input.tandemListen }),
  };
}

/**
 * Walks `parentThreadId` across delegated/subagent ancestors (cycle-safe, depth-capped) to find
 * the owning captain thread. Returns `null` when the thread itself is a captain or has none.
 */
const resolveParentCaptain = Effect.fnUntraced(function* (
  shell: FocusedThreadSummary,
  readThreadSummary: (threadId: ThreadId) => Effect.Effect<FocusedThreadSummary | null>,
): Effect.fn.Return<{
  readonly parentCaptain: ResolvedParentCaptain | null;
  readonly visitedThreadIds: ReadonlyArray<ThreadId>;
}> {
  if (shell.captain !== null || shell.lineage.relationshipToParent !== "subagent") {
    return { parentCaptain: null, visitedThreadIds: [shell.id] };
  }
  const visited = new Set<ThreadId>([shell.id]);
  let cursor: FocusedThreadSummary = shell;
  for (let depth = 0; depth < MAX_PARENT_CAPTAIN_DEPTH; depth += 1) {
    if (cursor.lineage.relationshipToParent !== "subagent") break;
    const parentId = cursor.lineage.parentThreadId;
    if (parentId === null || visited.has(parentId)) break;
    visited.add(parentId);
    const parent = yield* readThreadSummary(parentId);
    if (parent === null || parent.deletedAt !== null) break;
    if (parent.captain !== null) {
      return {
        parentCaptain: {
          threadId: parent.id,
          title: parent.title,
          kind: parent.captain.kind ?? "project",
        },
        visitedThreadIds: [...visited],
      };
    }
    cursor = parent;
  }
  return { parentCaptain: null, visitedThreadIds: [...visited] };
});

interface BuiltFocusedThreadSnapshot {
  readonly snapshot: FocusedThreadSnapshot;
  /** Local threads (focused views + walked ancestors) whose metadata changes affect this snapshot. */
  readonly watchedThreadIds: ReadonlySet<ThreadId>;
  /** Local projects whose renames/updates affect `projectTitle` in this snapshot. */
  readonly watchedProjectIds: ReadonlySet<ProjectId>;
}

interface BuildFocusedThreadSnapshotInput {
  readonly rankedViews: ReadonlyArray<TrackedClientView>;
  readonly localEnvironmentId: EnvironmentId;
  readonly serverPid: number;
  readonly nowMs: number;
  readonly tandemListen?: FocusedThreadTandemListen | undefined;
  readonly readThreadSummary: (threadId: ThreadId) => Effect.Effect<FocusedThreadSummary | null>;
  readonly describeClient: (tracked: TrackedClientView) => Effect.Effect<ViewClientDescription>;
}

/** Projects all live ranked views into the v1 focused-thread contract with server-derived facts. */
export const buildFocusedThreadSnapshot = Effect.fn("FocusedThreadProjection.build")(function* (
  input: BuildFocusedThreadSnapshotInput,
): Effect.fn.Return<BuiltFocusedThreadSnapshot> {
  const summaryCache = new Map<ThreadId, FocusedThreadSummary | null>();
  const readCachedSummary = (threadId: ThreadId) => {
    if (summaryCache.has(threadId)) {
      return Effect.succeed(summaryCache.get(threadId) ?? null);
    }
    return input.readThreadSummary(threadId).pipe(
      Effect.tap((summary) =>
        Effect.sync(() => {
          summaryCache.set(threadId, summary);
        }),
      ),
    );
  };

  const watchedThreadIds = new Set<ThreadId>();
  const watchedProjectIds = new Set<ProjectId>();
  const recentFocused: Array<FocusedThreadEntry> = [];
  let winnerEnvironmentId: EnvironmentId | null = null;

  for (const tracked of input.rankedViews) {
    if (recentFocused.length >= FOCUSED_THREAD_MAX_RECENT) break;
    const { view } = tracked;
    const isLocal = view.environmentId === input.localEnvironmentId;

    let projectId: ProjectId | null = null;
    let projectTitle: string | null = null;
    let title: string | null = null;
    let captain = false;
    let captainKind: FocusedThreadCaptainKind | null = null;
    let parentCaptain: ResolvedParentCaptain | null = null;

    if (isLocal) {
      // Watch the reported local thread id before checking existence so `thread.created` refreshes immediately.
      watchedThreadIds.add(view.threadId);
      const summary = yield* readCachedSummary(view.threadId);
      if (summary === null || summary.deletedAt !== null) {
        // Never emit a local thread id that does not exist in orchestration state.
        continue;
      }
      projectId = summary.projectId;
      watchedProjectIds.add(summary.projectId);
      projectTitle = summary.projectTitle;
      title = summary.title;
      captain = summary.captain !== null;
      captainKind = summary.captain !== null ? (summary.captain.kind ?? "project") : null;
      const resolved = yield* resolveParentCaptain(summary, readCachedSummary);
      parentCaptain = resolved.parentCaptain;
      for (const id of resolved.visitedThreadIds) watchedThreadIds.add(id);
    }

    const client = yield* input.describeClient(tracked);
    if (winnerEnvironmentId === null) {
      winnerEnvironmentId = view.environmentId;
    }

    recentFocused.push({
      windowId: view.windowId,
      focusedThreadId: view.threadId,
      threadUri: threadLinkHref(view),
      projectId,
      projectTitle,
      title,
      captain,
      captainKind,
      parentCaptainThreadId: parentCaptain?.threadId ?? null,
      parentCaptainTitle: parentCaptain?.title ?? null,
      parentCaptainKind: parentCaptain?.kind ?? null,
      surface: client.clientKind,
      appActive: view.focused,
      visible: tracked.visible,
      lastActiveAt: isoFromMs(tracked.rankedGestureAtMs),
      leaseExpiresAt: isoFromMs(tracked.expiresAtMs),
      device: {
        clientId: client.client.clientId,
        deviceName: client.deviceName,
        formFactor: client.client.formFactor,
        os: client.client.os,
      },
    });
  }

  const winner = recentFocused[0];
  if (winner === undefined) {
    return {
      snapshot: emptyFocusedThreadSnapshot({
        environmentId: input.localEnvironmentId,
        serverPid: input.serverPid,
        nowMs: input.nowMs,
        ...(input.tandemListen === undefined ? {} : { tandemListen: input.tandemListen }),
      }),
      watchedThreadIds,
      watchedProjectIds,
    };
  }

  return {
    snapshot: {
      schemaVersion: FOCUSED_THREAD_SCHEMA_VERSION,
      updatedAt: isoFromMs(input.nowMs),
      staleAfterSeconds: FOCUSED_THREAD_STALE_AFTER_SECONDS,
      serverPid: input.serverPid,
      environmentId: winnerEnvironmentId ?? input.localEnvironmentId,
      focusedThreadId: winner.focusedThreadId,
      threadUri: winner.threadUri,
      projectId: winner.projectId,
      projectTitle: winner.projectTitle,
      title: winner.title,
      captain: winner.captain,
      captainKind: winner.captainKind,
      parentCaptainThreadId: winner.parentCaptainThreadId,
      parentCaptainTitle: winner.parentCaptainTitle,
      parentCaptainKind: winner.parentCaptainKind,
      surface: winner.surface,
      appActive: winner.appActive,
      visible: winner.visible,
      lastActiveAt: winner.lastActiveAt,
      leaseExpiresAt: winner.leaseExpiresAt,
      device: winner.device,
      recentFocused,
      ...(input.tandemListen === undefined ? {} : { tandemListen: input.tandemListen }),
    },
    watchedThreadIds,
    watchedProjectIds,
  };
});

/**
 * Key for SSE emission: strips `updatedAt`, `leaseExpiresAt`, and `lastActiveAt` so lease-only
 * renewals and same-rank gesture bumps update disk silently without spamming SSE subscribers.
 */
export function focusedThreadSemanticKey(snapshot: FocusedThreadSnapshot): string {
  return JSON.stringify({
    schemaVersion: snapshot.schemaVersion,
    staleAfterSeconds: snapshot.staleAfterSeconds,
    serverPid: snapshot.serverPid,
    environmentId: snapshot.environmentId,
    focusedThreadId: snapshot.focusedThreadId,
    threadUri: snapshot.threadUri,
    projectId: snapshot.projectId,
    projectTitle: snapshot.projectTitle,
    title: snapshot.title,
    captain: snapshot.captain,
    captainKind: snapshot.captainKind,
    parentCaptainThreadId: snapshot.parentCaptainThreadId,
    parentCaptainTitle: snapshot.parentCaptainTitle,
    parentCaptainKind: snapshot.parentCaptainKind,
    surface: snapshot.surface,
    appActive: snapshot.appActive,
    visible: snapshot.visible,
    device: snapshot.device,
    tandemListen: snapshot.tandemListen ?? null,
    recentFocused: snapshot.recentFocused.map((entry) => ({
      windowId: entry.windowId,
      focusedThreadId: entry.focusedThreadId,
      threadUri: entry.threadUri,
      projectId: entry.projectId,
      projectTitle: entry.projectTitle,
      title: entry.title,
      captain: entry.captain,
      captainKind: entry.captainKind,
      parentCaptainThreadId: entry.parentCaptainThreadId,
      parentCaptainTitle: entry.parentCaptainTitle,
      parentCaptainKind: entry.parentCaptainKind,
      surface: entry.surface,
      appActive: entry.appActive,
      visible: entry.visible,
      device: entry.device,
    })),
  });
}

/**
 * Key for atomic disk writes: strips only `updatedAt` so lease renewals (`leaseExpiresAt`) and
 * active gestures (`lastActiveAt`) refresh `focused-thread.json`, while no-op wakes skip disk I/O.
 */
export function focusedThreadFileKey(snapshot: FocusedThreadSnapshot): string {
  const { updatedAt: _updatedAt, ...rest } = snapshot;
  return JSON.stringify(rest);
}
