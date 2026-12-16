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
> &
  Partial<
    Pick<
      EnvironmentThreadShell,
      "latestRun" | "latestUserMessageAt" | "opens" | "delegatedFrom" | "handoff"
    >
  > & {
    readonly lineage?: Pick<EnvironmentThreadShell["lineage"], "relationshipToParent"> | undefined;
  };

export type ThreadHistoryRow<TShell extends ThreadHistoryRowShell = ThreadHistoryRowShell> =
  ThreadVisit & {
    readonly shell: TShell | undefined;
    readonly isCurrent: boolean;
  };

function parseHistoryActivityMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

/**
 * Latest real conversation activity timestamp for a thread shell (completion, run start/request,
 * or user message). Silent metadata edits (`updatedAt`) are ignored so renaming/pinning never
 * pushes an old thread ahead of recently active conversations.
 */
export function resolveThreadHistoryActivityMs(
  shell: ThreadHistoryRowShell | undefined,
): number | null {
  if (shell === undefined) return null;
  let latest = Number.NEGATIVE_INFINITY;
  for (const candidate of [
    shell.latestRun?.completedAt,
    shell.latestRun?.startedAt,
    shell.latestRun?.requestedAt,
    shell.latestUserMessageAt,
  ]) {
    const ms = parseHistoryActivityMs(candidate);
    if (ms !== null && ms > latest) latest = ms;
  }
  return Number.isFinite(latest) ? latest : null;
}

function threadHistoryRowChronologicalAt<TShell extends ThreadHistoryRowShell>(
  row: ThreadHistoryRow<TShell>,
): number {
  const activityMs = resolveThreadHistoryActivityMs(row.shell) ?? 0;
  const openedAt =
    typeof row.shell?.opens?.openedAt === "number" && Number.isFinite(row.shell.opens.openedAt)
      ? row.shell.opens.openedAt
      : 0;
  return Math.max(row.visitedAt, openedAt, activityMs);
}

/**
 * The history rows to show, with the active thread featured first (`isCurrent: true`) and remaining
 * threads ordered chronologically by the latest of visit time and live thread activity (such as a
 * newly finished run or recent message).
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
  const seenKeys = new Set<string>();
  const rows: Array<ThreadHistoryRow<TShell>> = [];

  for (const entry of input.history) {
    const key = threadKey(entry);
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
    if (isSubagentThreadShell(shell)) continue;
    rows.push({ ...entry, projectId: shell.projectId, title: shell.title, shell, isCurrent });
  }

  for (const shell of input.shells) {
    const key = threadKey({ environmentId: shell.environmentId, threadId: shell.id });
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const isCurrent =
      input.currentThread !== null &&
      isSameThread({ environmentId: shell.environmentId, threadId: shell.id }, input.currentThread);
    if (shell.deletedAt !== null || shell.archivedAt !== null) continue;
    if (!isCurrent && (shell.delegatedFrom != null || shell.handoff?.state === "departed")) {
      continue;
    }
    if (isSubagentThreadShell(shell)) continue;
    if (input.hiddenThreadKeys.has(key)) continue;
    const activityMs = resolveThreadHistoryActivityMs(shell);
    if (!isCurrent && activityMs === null) continue;
    const openedAt =
      typeof shell.opens?.openedAt === "number" &&
      Number.isFinite(shell.opens.openedAt) &&
      shell.opens.openedAt > 0
        ? shell.opens.openedAt
        : 0;
    rows.push({
      environmentId: shell.environmentId,
      threadId: shell.id,
      projectId: shell.projectId,
      title: shell.title,
      visitedAt: openedAt,
      shell,
      isCurrent,
    });
  }

  return rows
    .sort((left, right) => {
      if (left.isCurrent !== right.isCurrent) return left.isCurrent ? -1 : 1;
      return (
        threadHistoryRowChronologicalAt(right) - threadHistoryRowChronologicalAt(left) ||
        right.visitedAt - left.visitedAt
      );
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
