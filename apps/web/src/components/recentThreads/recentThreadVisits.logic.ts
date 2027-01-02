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
 * drafts (merged across window and synced histories by most recent visit). Unvisited threads are
 * never injected.
 */
export function recentThreadList(input: RecentThreadListInput): {
  readonly keys: readonly string[];
  readonly ownCount: number;
} {
  const merged = new Map<string, number>();

  for (const list of [input.windowVisits, input.syncedVisits]) {
    for (const entry of list) {
      if (!input.openableKeys.has(entry.key)) continue;
      const existing = merged.get(entry.key);
      if (existing === undefined || entry.visitedAt > existing) {
        merged.set(entry.key, entry.visitedAt);
      }
    }
  }

  const currentKey =
    input.currentKey != null && input.openableKeys.has(input.currentKey) ? input.currentKey : null;
  if (currentKey !== null && !merged.has(currentKey)) {
    merged.set(currentKey, 0);
  }

  const keys = [...merged.entries()]
    .sort(([leftKey, leftVisitedAt], [rightKey, rightVisitedAt]) => {
      if (currentKey !== null) {
        if (leftKey === currentKey && rightKey !== currentKey) return -1;
        if (rightKey === currentKey && leftKey !== currentKey) return 1;
      }
      return rightVisitedAt - leftVisitedAt;
    })
    .slice(0, THREAD_NAVIGATION_HISTORY_LIMIT)
    .map(([key]) => key);

  return { keys, ownCount: keys.length };
}
