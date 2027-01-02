import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { isSubagentThreadId } from "@t3tools/client-runtime/state/thread-navigation-history";

export interface WindowThreadVisit {
  readonly key: string;
  readonly visitedAt: number;
}

/** This window's thread and draft visits, most recent first. Lives in memory only. */
let visits: readonly WindowThreadVisit[] = [];
let lastVisitTimestamp = 0;

function nextVisitTimestamp(): number {
  const now = Date.now();
  lastVisitTimestamp = now > lastVisitTimestamp ? now : lastVisitTimestamp + 1;
  return lastVisitTimestamp;
}

export function readThreadVisits(): readonly string[] {
  return visits.map((entry) => entry.key);
}

export function readThreadVisitEntries(): readonly WindowThreadVisit[] {
  return visits;
}

export function recordThreadVisit(threadKey: string): void {
  const ref = parseScopedThreadKey(threadKey);
  if (ref !== null && isSubagentThreadId(ref.threadId)) return;
  const visitedAt = nextVisitTimestamp();
  visits = [{ key: threadKey, visitedAt }, ...visits.filter((entry) => entry.key !== threadKey)];
}

export function removeWindowThreadVisit(threadKey: string): void {
  if (!visits.some((entry) => entry.key === threadKey)) return;
  visits = visits.filter((entry) => entry.key !== threadKey);
}

export function resetThreadVisitsForTests(): void {
  visits = [];
  lastVisitTimestamp = 0;
}

let switcherOpen = false;
const switcherOpenListeners = new Set<() => void>();

export function isRecentThreadSwitcherOpen(): boolean {
  return switcherOpen;
}

export function setRecentThreadSwitcherOpen(open: boolean): void {
  if (open === switcherOpen) return;
  switcherOpen = open;
  for (const listener of switcherOpenListeners) listener();
}

export function subscribeToRecentThreadSwitcherOpen(listener: () => void): () => void {
  switcherOpenListeners.add(listener);
  return () => switcherOpenListeners.delete(listener);
}
