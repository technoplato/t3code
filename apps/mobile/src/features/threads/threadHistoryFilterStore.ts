import {
  EMPTY_THREAD_HISTORY_FILTERS,
  toggleThreadHistoryFilter,
  type ThreadHistoryFilterKey,
  type ThreadHistoryFilterSelection,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let selectedFilters: ThreadHistoryFilterSelection = EMPTY_THREAD_HISTORY_FILTERS;

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

export function toggleMobileThreadHistoryFilter(key: ThreadHistoryFilterKey): void {
  selectedFilters = toggleThreadHistoryFilter(selectedFilters, key);
  notify();
}

export function clearMobileThreadHistoryFilters(): void {
  if (selectedFilters.length === 0) return;
  selectedFilters = EMPTY_THREAD_HISTORY_FILTERS;
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ThreadHistoryFilterSelection {
  return selectedFilters;
}

export function useMobileThreadHistoryFilters(): ThreadHistoryFilterSelection {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
