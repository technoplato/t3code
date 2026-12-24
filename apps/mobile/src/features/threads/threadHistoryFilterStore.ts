import {
  DEFAULT_THREAD_HISTORY_SORT_ORDER,
  EMPTY_THREAD_HISTORY_FILTERS,
  toggleThreadHistoryFilter,
  type ThreadHistoryFilterKey,
  type ThreadHistoryFilterSelection,
  type ThreadHistorySortOrder,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let selectedFilters: ThreadHistoryFilterSelection = EMPTY_THREAD_HISTORY_FILTERS;
let selectedProjectKey: string | null = null;
let selectedSortOrder: ThreadHistorySortOrder = DEFAULT_THREAD_HISTORY_SORT_ORDER;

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

export function toggleMobileThreadHistoryProject(projectKey: string): void {
  selectedProjectKey = selectedProjectKey === projectKey ? null : projectKey;
  notify();
}

export function clearMobileThreadHistoryProject(): void {
  if (selectedProjectKey === null) return;
  selectedProjectKey = null;
  notify();
}

export function setMobileThreadHistorySortOrder(sortOrder: ThreadHistorySortOrder): void {
  if (selectedSortOrder === sortOrder) return;
  selectedSortOrder = sortOrder;
  notify();
}

export function resetMobileThreadHistorySortOrder(): void {
  if (selectedSortOrder === DEFAULT_THREAD_HISTORY_SORT_ORDER) return;
  selectedSortOrder = DEFAULT_THREAD_HISTORY_SORT_ORDER;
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

function getProjectSnapshot(): string | null {
  return selectedProjectKey;
}

function getSortOrderSnapshot(): ThreadHistorySortOrder {
  return selectedSortOrder;
}

export function useMobileThreadHistoryFilters(): ThreadHistoryFilterSelection {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useMobileThreadHistoryProject(): string | null {
  return useSyncExternalStore(subscribe, getProjectSnapshot, getProjectSnapshot);
}

export function useMobileThreadHistorySortOrder(): ThreadHistorySortOrder {
  return useSyncExternalStore(subscribe, getSortOrderSnapshot, getSortOrderSnapshot);
}
