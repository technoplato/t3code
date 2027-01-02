import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import {
  THREAD_NAVIGATION_HISTORY_LIMIT,
  ThreadNavigationHistory,
  ThreadNavigationHistoryEntry,
} from "@t3tools/contracts/settings";

import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./shell.ts";
import { resolveLastUserMessageTimestampMs } from "./threadInbox.ts";
import { toSortableTimestamp } from "./threadSort.ts";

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

export function isSubagentThreadId(threadId: string): boolean {
  return threadId.startsWith("thread:subagent:") || threadId.startsWith("thread:delegated-task:");
}

export function isExcludedFromThreadHistoryShell(
  shell: Pick<EnvironmentThreadShell, "id"> & {
    readonly hidden?: boolean | undefined;
    readonly lineage?:
      | Pick<
          EnvironmentThreadShell["lineage"],
          "relationshipToParent" | "sideChat" | "workflowStep"
        >
      | undefined;
  },
): boolean {
  return (
    shell.hidden === true ||
    (shell.lineage !== undefined && !isListedThreadLineage(shell.lineage)) ||
    isSubagentThreadId(shell.id)
  );
}

/** Moves the thread to the top, most recent first. */
export function withThreadVisit(
  history: ReadonlyArray<ThreadVisit>,
  visit: ThreadVisitDetails,
  visitedAt: number,
  options?: { readonly refreshTimestamp?: boolean },
): ReadonlyArray<ThreadVisit> {
  const head = history[0];
  // Keep head's timestamp on metadata-only refreshes (e.g. generated titles), but refresh it on explicit revisits.
  const keepHeadTimestamp =
    options?.refreshTimestamp !== true && head !== undefined && isSameThread(head, visit);
  const entry = {
    environmentId: visit.environmentId,
    threadId: visit.threadId,
    projectId: visit.projectId,
    title: visit.title,
    visitedAt: keepHeadTimestamp ? head.visitedAt : visitedAt,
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
  options?: { readonly limit?: number | null },
): ReadonlyArray<ThreadVisit> {
  const byKey = new Map<string, ThreadVisit>();
  for (const list of histories) {
    for (const entry of list) {
      if (isSubagentThreadId(entry.threadId)) continue;
      const key = threadKey(entry);
      const existing = byKey.get(key);
      if (existing === undefined || entry.visitedAt > existing.visitedAt) {
        byKey.set(key, entry);
      }
    }
  }
  const sorted = [...byKey.values()].sort((left, right) => right.visitedAt - left.visitedAt);
  if (options?.limit === null) return sorted;
  return sorted.slice(0, options?.limit ?? THREAD_NAVIGATION_HISTORY_LIMIT);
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
      readonly hidden?: boolean | undefined;
      readonly lineage?:
        | Pick<
            EnvironmentThreadShell["lineage"],
            "relationshipToParent" | "sideChat" | "workflowStep"
          >
        | undefined;
    }
  >,
  options?: {
    readonly hiddenThreadKeys?: ReadonlySet<string>;
    readonly limit?: number | null;
  },
): ReadonlyArray<ThreadVisit> {
  const visits: ThreadVisit[] = [];
  for (const shell of shells) {
    if (shell.deletedAt !== null || shell.archivedAt !== null) continue;
    if (isExcludedFromThreadHistoryShell(shell)) continue;
    if (
      options?.hiddenThreadKeys?.has(
        threadKey({ environmentId: shell.environmentId, threadId: shell.id }),
      )
    ) {
      continue;
    }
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
  const sorted = visits.sort((left, right) => right.visitedAt - left.visitedAt);
  if (options?.limit === null) return sorted;
  return sorted.slice(0, options?.limit ?? THREAD_NAVIGATION_HISTORY_LIMIT);
}

export type ThreadHistorySortOrder = "visited" | "last_user_message" | "created_at";
export const DEFAULT_THREAD_HISTORY_SORT_ORDER: ThreadHistorySortOrder = "visited";

export type ThreadHistoryRowShell = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "projectId" | "title" | "archivedAt" | "deletedAt"
> &
  Partial<
    Pick<
      EnvironmentThreadShell,
      "opens" | "createdAt" | "latestUserAuthoredMessageAt" | "latestUserMessageAt"
    >
  > & {
    readonly hidden?: boolean | undefined;
    readonly lineage?:
      | Pick<
          EnvironmentThreadShell["lineage"],
          "relationshipToParent" | "sideChat" | "workflowStep"
        >
      | undefined;
  };

export type ThreadHistoryRow<TShell extends ThreadHistoryRowShell = ThreadHistoryRowShell> =
  ThreadVisit & {
    readonly shell: TShell | undefined;
    readonly isCurrent: boolean;
  };

function shellOpenedAtMs(shell: ThreadHistoryRowShell | undefined): number {
  const openedAt = shell?.opens?.openedAt;
  return typeof openedAt === "number" && Number.isFinite(openedAt) && openedAt > 0 ? openedAt : 0;
}

/**
 * The history rows to show, with the active thread featured first (`isCurrent: true`) and remaining
 * threads ordered strictly by deduplicated most-recent visit/open timestamp (`visitedAt`, merged
 * with server-tracked `shell.opens.openedAt`). Background message or run activity never reorders
 * history or injects unvisited threads.
 */
export function resolveThreadHistoryRows<
  TShell extends ThreadHistoryRowShell = ThreadHistoryRowShell,
>(input: {
  history: ReadonlyArray<ThreadVisit>;
  shells: ReadonlyArray<TShell>;
  hiddenThreadKeys: ReadonlySet<string>;
  hidingAnywhere: boolean;
  currentThread: ScopedThreadRef | null;
  sortOrder?: ThreadHistorySortOrder | undefined;
}): ReadonlyArray<ThreadHistoryRow<TShell>> {
  const shellByKey = new Map(
    input.shells.map((shell) => [
      threadKey({ environmentId: shell.environmentId, threadId: shell.id }),
      shell,
    ]),
  );
  const dedupedHistory = new Map<string, ThreadVisit>();
  for (const entry of input.history) {
    const key = threadKey(entry);
    const existing = dedupedHistory.get(key);
    if (existing === undefined || entry.visitedAt > existing.visitedAt) {
      dedupedHistory.set(key, entry);
    }
  }

  const seenKeys = new Set<string>();
  const rows: Array<ThreadHistoryRow<TShell>> = [];

  for (const [key, entry] of dedupedHistory) {
    seenKeys.add(key);
    if (isSubagentThreadId(entry.threadId)) continue;
    if (input.hiddenThreadKeys.has(key)) continue;
    const isCurrent = input.currentThread !== null && isSameThread(entry, input.currentThread);
    const shell = shellByKey.get(key);
    // An unlisted thread's tags are unknown, so while any environment hides threads it stays out.
    if (shell === undefined) {
      if (!input.hidingAnywhere) rows.push({ ...entry, shell: undefined, isCurrent });
      continue;
    }
    if (shell.deletedAt !== null || shell.archivedAt !== null) continue;
    if (isExcludedFromThreadHistoryShell(shell)) continue;
    rows.push({
      ...entry,
      projectId: shell.projectId,
      title: shell.title,
      visitedAt: Math.max(entry.visitedAt, shellOpenedAtMs(shell)),
      shell,
      isCurrent,
    });
  }

  if (input.currentThread !== null) {
    const currentKey = threadKey(input.currentThread);
    if (!seenKeys.has(currentKey) && !input.hiddenThreadKeys.has(currentKey)) {
      const shell = shellByKey.get(currentKey);
      if (
        shell !== undefined &&
        shell.deletedAt === null &&
        shell.archivedAt === null &&
        !isExcludedFromThreadHistoryShell(shell)
      ) {
        rows.push({
          environmentId: shell.environmentId,
          threadId: shell.id,
          projectId: shell.projectId,
          title: shell.title,
          visitedAt: shellOpenedAtMs(shell),
          shell,
          isCurrent: true,
        });
      }
    }
  }

  const sortOrder = input.sortOrder ?? DEFAULT_THREAD_HISTORY_SORT_ORDER;

  return rows
    .sort((left, right) => {
      if (left.isCurrent !== right.isCurrent) return left.isCurrent ? -1 : 1;
      if (sortOrder === "last_user_message") {
        const leftUserMs = resolveLastUserMessageTimestampMs(left.shell);
        const rightUserMs = resolveLastUserMessageTimestampMs(right.shell);
        const leftHasUser = leftUserMs !== null ? 1 : 0;
        const rightHasUser = rightUserMs !== null ? 1 : 0;
        if (leftHasUser !== rightHasUser) return rightHasUser - leftHasUser;
        if (leftUserMs !== null && rightUserMs !== null && leftUserMs !== rightUserMs) {
          return rightUserMs - leftUserMs;
        }
        const leftCreatedMs = toSortableTimestamp(left.shell?.createdAt) ?? 0;
        const rightCreatedMs = toSortableTimestamp(right.shell?.createdAt) ?? 0;
        if (leftCreatedMs !== rightCreatedMs) return rightCreatedMs - leftCreatedMs;
        return right.visitedAt - left.visitedAt;
      }
      if (sortOrder === "created_at") {
        const leftCreatedMs = toSortableTimestamp(left.shell?.createdAt);
        const rightCreatedMs = toSortableTimestamp(right.shell?.createdAt);
        const leftHasCreated = leftCreatedMs !== null ? 1 : 0;
        const rightHasCreated = rightCreatedMs !== null ? 1 : 0;
        if (leftHasCreated !== rightHasCreated) return rightHasCreated - leftHasCreated;
        if (leftCreatedMs !== null && rightCreatedMs !== null && leftCreatedMs !== rightCreatedMs) {
          return rightCreatedMs - leftCreatedMs;
        }
        return right.visitedAt - left.visitedAt;
      }
      return right.visitedAt - left.visitedAt;
    })
    .slice(0, THREAD_NAVIGATION_HISTORY_LIMIT);
}

export type ThreadHistoryFilterKey = "done" | "unread" | "working" | "snoozed";

const THREAD_HISTORY_FILTER_KEYS: ReadonlyArray<ThreadHistoryFilterKey> = Object.freeze([
  "done",
  "unread",
  "working",
  "snoozed",
]);

export type ThreadHistoryFilterSelection = ReadonlyArray<ThreadHistoryFilterKey>;

export const EMPTY_THREAD_HISTORY_FILTERS: ThreadHistoryFilterSelection = Object.freeze([]);

export interface ThreadHistoryFilterSubject {
  readonly statusKind:
    | "preparing"
    | "working"
    | "waiting"
    | "approval"
    | "input"
    | "request"
    | "limited"
    | "failed"
    | "woke"
    | "stopped"
    | "done"
    | null;
  readonly readState: "unread" | "read" | null;
  readonly isSnoozed: boolean;
}

export interface ThreadHistoryFilterCounts {
  readonly total: number;
  readonly done: number;
  readonly unread: number;
  readonly working: number;
  readonly snoozed: number;
}

const WORK_STATUS_FILTER_KEYS: ReadonlySet<ThreadHistoryFilterKey> = new Set(["done", "working"]);

function isWorkingStatusKind(statusKind: ThreadHistoryFilterSubject["statusKind"]): boolean {
  return statusKind === "working" || statusKind === "preparing" || statusKind === "waiting";
}

function normalizeFilterSelection(
  selection: ReadonlyArray<ThreadHistoryFilterKey>,
): ThreadHistoryFilterSelection {
  if (selection.length === 0) return EMPTY_THREAD_HISTORY_FILTERS;
  const active = new Set(selection);
  return THREAD_HISTORY_FILTER_KEYS.filter((key) => active.has(key));
}

/** Toggles one history filter key independently while preserving canonical key order. */
export function toggleThreadHistoryFilter(
  selection: ThreadHistoryFilterSelection,
  key: ThreadHistoryFilterKey,
): ThreadHistoryFilterSelection {
  const next = new Set(selection);
  if (next.has(key)) {
    next.delete(key);
  } else {
    next.add(key);
  }
  return normalizeFilterSelection([...next]);
}

/**
 * Faceted multi-filter: independent axes (status, unread, snoozed) intersect (AND),
 * while mutually exclusive work states (`done`, `working`) union (OR).
 */
export function matchesThreadHistoryFilter(
  subject: ThreadHistoryFilterSubject,
  selection: ThreadHistoryFilterSelection,
): boolean {
  if (selection.length === 0) return true;

  const active = new Set(selection);
  const wantDone = active.has("done");
  const wantWorking = active.has("working");
  if (wantDone || wantWorking) {
    const matchesStatus =
      (wantDone && subject.statusKind === "done") ||
      (wantWorking && isWorkingStatusKind(subject.statusKind));
    if (!matchesStatus) return false;
  }

  if (active.has("unread") && subject.readState !== "unread") {
    return false;
  }

  if (active.has("snoozed") && !subject.isSnoozed) {
    return false;
  }

  return true;
}

export function filterThreadHistoryItems<T>(
  items: ReadonlyArray<T>,
  selection: ThreadHistoryFilterSelection,
  getSubject: (item: T) => ThreadHistoryFilterSubject,
): ReadonlyArray<T> {
  if (selection.length === 0) return items;
  return items.filter((item) => matchesThreadHistoryFilter(getSubject(item), selection));
}

/**
 * Computes live faceted counts for each top-level filter chip: each chip's count reflects how many
 * threads match that chip combined with active filters on the other orthogonal axes.
 */
export function countThreadHistoryFilterMatches<T>(
  items: ReadonlyArray<T>,
  selection: ThreadHistoryFilterSelection,
  getSubject: (item: T) => ThreadHistoryFilterSubject,
): ThreadHistoryFilterCounts {
  const subjects = items.map(getSubject);
  const active = new Set(selection);

  const countForKey = (key: ThreadHistoryFilterKey): number => {
    const probe: ThreadHistoryFilterKey[] = [key];
    if (WORK_STATUS_FILTER_KEYS.has(key)) {
      if (active.has("unread")) probe.push("unread");
      if (active.has("snoozed")) probe.push("snoozed");
    } else if (key === "unread") {
      if (active.has("done")) probe.push("done");
      if (active.has("working")) probe.push("working");
      if (active.has("snoozed")) probe.push("snoozed");
    } else if (key === "snoozed") {
      if (active.has("done")) probe.push("done");
      if (active.has("working")) probe.push("working");
      if (active.has("unread")) probe.push("unread");
    }
    let count = 0;
    for (const subject of subjects) {
      if (matchesThreadHistoryFilter(subject, probe)) count += 1;
    }
    return count;
  };

  return {
    total: subjects.length,
    done: countForKey("done"),
    unread: countForKey("unread"),
    working: countForKey("working"),
    snoozed: countForKey("snoozed"),
  };
}
