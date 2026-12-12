import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  THREAD_NAVIGATION_HISTORY_LIMIT,
  ThreadNavigationHistory,
  ThreadNavigationHistoryEntry,
} from "@t3tools/contracts/settings";

import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./shell.ts";

// Long enough that a route passing over a thread on its way elsewhere is not a visit.
export const THREAD_VISIT_DWELL_MS = 400;

export const ThreadVisit = ThreadNavigationHistoryEntry;
export type ThreadVisit = ThreadNavigationHistoryEntry;
export type ThreadVisitDetails = Omit<ThreadVisit, "visitedAt">;

export { THREAD_NAVIGATION_HISTORY_LIMIT, ThreadNavigationHistory };
export const EMPTY_THREAD_NAVIGATION_HISTORY: ReadonlyArray<ThreadVisit> = Object.freeze([]);

function isSameThread(left: ScopedThreadRef, right: ScopedThreadRef): boolean {
  return left.environmentId === right.environmentId && left.threadId === right.threadId;
}

function isSubagentThreadId(threadId: string): boolean {
  return threadId.startsWith("thread:subagent:") || threadId.startsWith("thread:delegated-task:");
}

function isSubagentThreadShell(
  shell: Pick<EnvironmentThreadShell, "id"> & {
    readonly lineage?: Pick<EnvironmentThreadShell["lineage"], "relationshipToParent"> | undefined;
  },
): boolean {
  return shell.lineage?.relationshipToParent === "subagent" || isSubagentThreadId(shell.id);
}

/** Moves the thread to the top, most recent first. */
export function withThreadVisit(
  history: ReadonlyArray<ThreadVisit>,
  visit: ThreadVisitDetails,
  visitedAt: number,
): ReadonlyArray<ThreadVisit> {
  const head = history[0];
  // A thread already on top is being re-read, such as for a new title, not visited again.
  const entry = {
    environmentId: visit.environmentId,
    threadId: visit.threadId,
    projectId: visit.projectId,
    title: visit.title,
    visitedAt: head !== undefined && isSameThread(head, visit) ? head.visitedAt : visitedAt,
  };
  return [entry, ...history.filter((other) => !isSameThread(other, visit))].slice(
    0,
    THREAD_NAVIGATION_HISTORY_LIMIT,
  );
}

export function withoutThreadVisit(
  history: ReadonlyArray<ThreadVisit>,
  ref: ScopedThreadRef,
): ReadonlyArray<ThreadVisit> {
  return history.filter((entry) => !isSameThread(entry, ref));
}

/**
 * Merges thread visit histories from multiple sources (local storage, synced server settings, and
 * server-tracked shell opens), keeping the most recent visit per thread.
 */
export function mergeThreadNavigationHistories(
  histories: ReadonlyArray<ReadonlyArray<ThreadVisit>>,
): ReadonlyArray<ThreadVisit> {
  const byKey = new Map<string, ThreadVisit>();
  for (const list of histories) {
    for (const entry of list) {
      const key = threadKey(entry);
      const existing = byKey.get(key);
      if (existing === undefined || entry.visitedAt > existing.visitedAt) {
        byKey.set(key, entry);
      }
    }
  }
  return [...byKey.values()]
    .sort((left, right) => right.visitedAt - left.visitedAt)
    .slice(0, THREAD_NAVIGATION_HISTORY_LIMIT);
}

/**
 * Converts server-tracked thread opens (`shell.opens.openedAt`) into visit entries so history is
 * immediately populated across devices even before explicit history settings sync or on older
 * servers.
 */
export function shellOpensToThreadVisits(
  shells: ReadonlyArray<
    Pick<
      EnvironmentThreadShell,
      "environmentId" | "id" | "projectId" | "title" | "archivedAt" | "deletedAt" | "opens"
    > & {
      readonly lineage?:
        | Pick<EnvironmentThreadShell["lineage"], "relationshipToParent">
        | undefined;
    }
  >,
): ReadonlyArray<ThreadVisit> {
  const visits: ThreadVisit[] = [];
  for (const shell of shells) {
    if (shell.deletedAt !== null || shell.archivedAt !== null) continue;
    if (isSubagentThreadShell(shell)) continue;
    const openedAt = shell.opens?.openedAt;
    if (typeof openedAt !== "number" || !Number.isFinite(openedAt) || openedAt <= 0) continue;
    visits.push({
      environmentId: shell.environmentId,
      threadId: shell.id,
      projectId: shell.projectId,
      title: shell.title,
      visitedAt: openedAt,
    });
  }
  return visits
    .sort((left, right) => right.visitedAt - left.visitedAt)
    .slice(0, THREAD_NAVIGATION_HISTORY_LIMIT);
}

export type ThreadHistoryRowShell = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "projectId" | "title" | "archivedAt" | "deletedAt"
> & {
  readonly lineage?: Pick<EnvironmentThreadShell["lineage"], "relationshipToParent"> | undefined;
};

export type ThreadHistoryRow<TShell extends ThreadHistoryRowShell = ThreadHistoryRowShell> =
  ThreadVisit & {
    readonly shell: TShell | undefined;
  };

/**
 * The history rows to show, most recent first. A listed thread shows its live title; one the
 * shell leaves out (an older settled thread) shows the title it had when visited.
 */
export function resolveThreadHistoryRows<
  TShell extends ThreadHistoryRowShell = ThreadHistoryRowShell,
>(input: {
  history: ReadonlyArray<ThreadVisit>;
  shells: ReadonlyArray<TShell>;
  hiddenThreadKeys: ReadonlySet<string>;
  hidingAnywhere: boolean;
  currentThread: ScopedThreadRef | null;
}): ReadonlyArray<ThreadHistoryRow<TShell>> {
  const shellByKey = new Map(
    input.shells.map((shell) => [
      threadKey({ environmentId: shell.environmentId, threadId: shell.id }),
      shell,
    ]),
  );
  return input.history.flatMap<ThreadHistoryRow<TShell>>((entry) => {
    if (input.currentThread !== null && isSameThread(entry, input.currentThread)) return [];
    if (isSubagentThreadId(entry.threadId)) return [];
    const key = threadKey(entry);
    if (input.hiddenThreadKeys.has(key)) return [];
    const shell = shellByKey.get(key);
    // An unlisted thread's tags are unknown, so while any environment hides threads it stays out.
    if (shell === undefined) return input.hidingAnywhere ? [] : [{ ...entry, shell: undefined }];
    if (shell.deletedAt !== null || shell.archivedAt !== null) return [];
    if (isSubagentThreadShell(shell)) return [];
    return [{ ...entry, projectId: shell.projectId, title: shell.title, shell }];
  });
}
