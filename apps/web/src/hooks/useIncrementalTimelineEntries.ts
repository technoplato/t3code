import { useLocale, useMessages } from "gt-react";
import { useState } from "react";
import {
  deriveTimelineEntriesFromVisibleTurnItemsWithState,
  type TimelineEntriesInput,
  type TimelineEntriesProjection,
} from "../session-logic";
import type { ChatMessage } from "../types";

function sameRefArray<T>(
  left: ReadonlyArray<T> | undefined,
  right: ReadonlyArray<T> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (!Object.is(left[index], right[index])) return false;
  }
  return true;
}

function sameChatMessages(
  left: ReadonlyArray<ChatMessage> | undefined,
  right: ReadonlyArray<ChatMessage> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === b) continue;
    if (
      a === undefined ||
      b === undefined ||
      a.id !== b.id ||
      a.role !== b.role ||
      a.text !== b.text ||
      a.createdAt !== b.createdAt ||
      a.updatedAt !== b.updatedAt ||
      a.streaming !== b.streaming ||
      a.runId !== b.runId ||
      !sameRefArray(a.attachments, b.attachments)
    ) {
      return false;
    }
  }
  return true;
}

function sameStringMap(
  left: ReadonlyMap<string, string> | undefined,
  right: ReadonlyMap<string, string> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.size !== right.size) return false;
  for (const [key, value] of left) {
    if (right.get(key) !== value) return false;
  }
  return true;
}

// Derived arrays (e.g. filtered turn items or anchored feedback messages) can be
// rebuilt during render; comparing them by content keeps the render-phase state
// update below from repeating in a loop.
export function sameTimelineEntriesInput(
  left: TimelineEntriesInput,
  right: TimelineEntriesInput,
): boolean {
  return (
    sameRefArray(left.visibleTurnItems, right.visibleTurnItems) &&
    sameRefArray(left.optimisticMessages, right.optimisticMessages) &&
    sameChatMessages(left.anchoredMessages, right.anchoredMessages) &&
    sameStringMap(left.attachmentUrlById, right.attachmentUrlById) &&
    sameRefArray(left.attempts, right.attempts) &&
    sameRefArray(left.nodes, right.nodes) &&
    sameRefArray(left.plans, right.plans)
  );
}

export function useIncrementalTimelineEntries(
  threadKey: string | null,
  timelineInput: TimelineEntriesInput,
): TimelineEntriesProjection["entries"] {
  // Keyed on the locale: without a GTProvider, useMessages() returns a new function every render.
  const locale = useLocale();
  const resolve = useMessages();
  const input = { ...timelineInput, resolve: timelineInput.resolve ?? resolve };
  const [state, setState] = useState(() => ({
    threadKey,
    locale,
    projection: deriveTimelineEntriesFromVisibleTurnItemsWithState(input),
  }));
  const reusable = state.threadKey === threadKey && state.locale === locale;
  if (reusable && sameTimelineEntriesInput(state.projection.input, input)) {
    return state.projection.entries;
  }
  const projection = deriveTimelineEntriesFromVisibleTurnItemsWithState(
    input,
    reusable ? state.projection : null,
  );
  setState({ threadKey, locale, projection });
  return projection.entries;
}
