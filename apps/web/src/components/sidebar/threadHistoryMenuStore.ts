import {
  DEFAULT_THREAD_HISTORY_SORT_ORDER,
  EMPTY_THREAD_HISTORY_FILTERS,
  toggleThreadHistoryFilter,
  type ThreadHistoryFilterKey,
  type ThreadHistoryFilterSelection,
  type ThreadHistorySortOrder,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import { useSyncExternalStore } from "react";

import { closeOpenModelPickers } from "../../modelPickerVisibility";

export type ThreadHistoryMenuTriggerOwner = "trigger" | "chat-header";
export type ThreadHistoryMenuOwner = ThreadHistoryMenuTriggerOwner | "fallback";

interface ThreadHistoryMenuState {
  readonly open: boolean;
  readonly owner: ThreadHistoryMenuOwner;
  readonly openToken: number;
  readonly filters: ThreadHistoryFilterSelection;
  readonly projectKey: string | null;
  readonly sortOrder: ThreadHistorySortOrder;
  readonly fullScreen: boolean;
  readonly expandAll: boolean;
}

const listeners = new Set<() => void>();
const triggerElements = new Map<ThreadHistoryMenuTriggerOwner, HTMLElement>();
let state: ThreadHistoryMenuState = {
  open: false,
  owner: "trigger",
  openToken: 0,
  filters: EMPTY_THREAD_HISTORY_FILTERS,
  projectKey: null,
  sortOrder: DEFAULT_THREAD_HISTORY_SORT_ORDER,
  fullScreen: true,
  expandAll: false,
};

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

function isTriggerElementVisible(element: HTMLElement | null | undefined): boolean {
  if (element === null || element === undefined || !element.isConnected) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0;
}

function resolveOpenOwner(
  preferredOwner: ThreadHistoryMenuTriggerOwner | null,
): ThreadHistoryMenuOwner {
  if (preferredOwner !== null) return preferredOwner;
  for (const candidate of ["trigger", "chat-header"] as const) {
    if (isTriggerElementVisible(triggerElements.get(candidate))) {
      return candidate;
    }
  }
  return "fallback";
}

export function registerThreadHistoryTrigger(
  element: HTMLElement | null,
  owner: ThreadHistoryMenuTriggerOwner = "trigger",
): void {
  if (element === null) {
    triggerElements.delete(owner);
  } else {
    triggerElements.set(owner, element);
  }
}

function openThreadHistoryMenu(
  source: ThreadHistoryMenuTriggerOwner | "shortcut" = "shortcut",
): void {
  closeOpenModelPickers();
  state = {
    ...state,
    open: true,
    owner: resolveOpenOwner(source === "shortcut" ? null : source),
    openToken: state.openToken + 1,
  };
  notify();
}

export function isThreadHistoryMenuOpen(): boolean {
  return state.open;
}

export function closeThreadHistoryMenu(): void {
  if (!state.open) return;
  state = { ...state, open: false };
  notify();
}

export function toggleThreadHistoryMenu(
  source: ThreadHistoryMenuTriggerOwner | "shortcut" = "shortcut",
): void {
  if (state.open) {
    closeThreadHistoryMenu();
  } else {
    openThreadHistoryMenu(source);
  }
}

export function setThreadHistoryMenuOpen(
  open: boolean,
  source: ThreadHistoryMenuTriggerOwner | "shortcut" = "trigger",
): void {
  if (open) {
    openThreadHistoryMenu(source);
  } else {
    closeThreadHistoryMenu();
  }
}

export function toggleThreadHistoryMenuFilter(key: ThreadHistoryFilterKey): void {
  state = {
    ...state,
    filters: toggleThreadHistoryFilter(state.filters, key),
  };
  notify();
}

export function clearThreadHistoryMenuFilters(): void {
  if (state.filters.length === 0) return;
  state = {
    ...state,
    filters: EMPTY_THREAD_HISTORY_FILTERS,
  };
  notify();
}

export function toggleThreadHistoryMenuProject(projectKey: string): void {
  state = {
    ...state,
    projectKey: state.projectKey === projectKey ? null : projectKey,
  };
  notify();
}

export function clearThreadHistoryMenuProject(): void {
  if (state.projectKey === null) return;
  state = {
    ...state,
    projectKey: null,
  };
  notify();
}

export function setThreadHistoryMenuSortOrder(sortOrder: ThreadHistorySortOrder): void {
  if (state.sortOrder === sortOrder) return;
  state = {
    ...state,
    sortOrder,
  };
  notify();
}

export function resetThreadHistoryMenuSortOrder(): void {
  if (state.sortOrder === DEFAULT_THREAD_HISTORY_SORT_ORDER) return;
  state = {
    ...state,
    sortOrder: DEFAULT_THREAD_HISTORY_SORT_ORDER,
  };
  notify();
}

export function toggleThreadHistoryMenuFullScreen(): void {
  state = {
    ...state,
    fullScreen: !state.fullScreen,
  };
  notify();
}

export function toggleThreadHistoryMenuExpandAll(): void {
  state = {
    ...state,
    expandAll: !state.expandAll,
  };
  notify();
}

export function resetThreadHistoryMenuStateForTests(): void {
  triggerElements.clear();
  state = {
    open: false,
    owner: "trigger",
    openToken: 0,
    filters: EMPTY_THREAD_HISTORY_FILTERS,
    projectKey: null,
    sortOrder: DEFAULT_THREAD_HISTORY_SORT_ORDER,
    fullScreen: true,
    expandAll: false,
  };
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ThreadHistoryMenuState {
  return state;
}

export function useThreadHistoryMenuState(): ThreadHistoryMenuState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
