import { THREAD_NAVIGATION_HISTORY_LIMIT } from "@t3tools/client-runtime/state/thread-navigation-history";

export interface RecentThreadVisit {
  readonly key: string;
  readonly visitedAt: number;
}

export interface RecentThreadListInput {
  /** This window's immediate visits (including visited unsent drafts), most recent first. */
  readonly windowVisits: ReadonlyArray<RecentThreadVisit>;
  /** Cross-device synced visits resolved from `threadNavigationHistory`. */
  readonly syncedVisits: ReadonlyArray<RecentThreadVisit>;
  /** Only openable, non-subagent, non-archived, non-hidden keys may appear. */
  readonly openableKeys: ReadonlySet<string>;
  /** Active thread or draft key, featured first when currently open. */
  readonly currentKey?: string | null;
}

/**
 * Builds the `Ctrl+Tab` switcher order strictly from user-visited threads and visited unsent
 * drafts: this window's visits come first in their own MRU order (so remote device opens or clock
 * skew never hijack quick `Ctrl+Tab` toggling), followed by cross-device synced-only visits sorted
 * by recency. Unvisited threads are never injected.
 */
export function recentThreadList(input: RecentThreadListInput): {
  readonly keys: readonly string[];
  readonly ownCount: number;
} {
  const currentKey =
    input.currentKey != null && input.openableKeys.has(input.currentKey) ? input.currentKey : null;

  const windowOrdered: string[] = [];
  const seen = new Set<string>();
  if (currentKey !== null) {
    windowOrdered.push(currentKey);
    seen.add(currentKey);
  }
  for (const entry of input.windowVisits) {
    if (!input.openableKeys.has(entry.key) || seen.has(entry.key)) continue;
    windowOrdered.push(entry.key);
    seen.add(entry.key);
  }

  const syncedOnly = new Map<string, number>();
  for (const entry of input.syncedVisits) {
    if (!input.openableKeys.has(entry.key) || seen.has(entry.key)) continue;
    const existing = syncedOnly.get(entry.key);
    if (existing === undefined || entry.visitedAt > existing) {
      syncedOnly.set(entry.key, entry.visitedAt);
    }
  }
  const syncedOrdered = [...syncedOnly.entries()]
    .sort(([, leftAt], [, rightAt]) => rightAt - leftAt)
    .map(([key]) => key);

  const keys = [...windowOrdered, ...syncedOrdered].slice(0, THREAD_NAVIGATION_HISTORY_LIMIT);

  return { keys, ownCount: Math.min(windowOrdered.length, keys.length) };
}
