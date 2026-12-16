import {
  EMPTY_THREAD_HISTORY_FILTERS,
  toggleThreadHistoryFilter,
  type ThreadHistoryFilterKey,
  type ThreadHistoryFilterSelection,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let selectedFilters: ThreadHistoryFilterSelection = EMPTY_THREAD_HISTORY_FILTERS;
let selectedProjectKey: string | null = null;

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

export function useMobileThreadHistoryFilters(): ThreadHistoryFilterSelection {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useMobileThreadHistoryProject(): string | null {
  return useSyncExternalStore(subscribe, getProjectSnapshot, getProjectSnapshot);
}
