import { useSyncExternalStore } from "react";

import { closeOpenModelPickers } from "../../modelPickerVisibility";

export type ThreadHistoryMenuTriggerOwner = "trigger" | "chat-header";
export type ThreadHistoryMenuOwner = ThreadHistoryMenuTriggerOwner | "fallback";

interface ThreadHistoryMenuState {
  readonly open: boolean;
  readonly owner: ThreadHistoryMenuOwner;
  readonly openToken: number;
}

const listeners = new Set<() => void>();
const triggerElements = new Map<ThreadHistoryMenuTriggerOwner, HTMLElement>();
let state: ThreadHistoryMenuState = {
  open: false,
  owner: "trigger",
  openToken: 0,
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

export function resetThreadHistoryMenuStateForTests(): void {
  triggerElements.clear();
  state = { open: false, owner: "trigger", openToken: 0 };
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
