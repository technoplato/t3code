import { useLocale, useMessages } from "gt-react";
import { useState } from "react";
import {
  deriveTimelineEntriesFromVisibleTurnItemsWithState,
  type TimelineEntriesInput,
  type TimelineEntriesProjection,
  type TimelineEntry,
} from "../session-logic";
import type { ChatMessage } from "../types";

function sameRefArray<T>(
  left: ReadonlyArray<T> | undefined,
  right: ReadonlyArray<T> | undefined,
): boolean {
  if (left === right) return true;
  if ((left?.length ?? 0) === 0 && (right?.length ?? 0) === 0) return true;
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
  if ((left?.length ?? 0) === 0 && (right?.length ?? 0) === 0) return true;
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
  if ((left?.size ?? 0) === 0 && (right?.size ?? 0) === 0) return true;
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

interface ProjectedTimeline {
  readonly threadKey: string | null;
  readonly locale: string;
  readonly customResolve: TimelineEntriesInput["resolve"];
  readonly projection: TimelineEntriesProjection;
}

function createTimelineProjector() {
  let current: ProjectedTimeline | undefined;
  // Require both the snapshot rows and the remembered timeline to stay alive so
  // neither cache extends the lifetime of the other.
  const byRows = new WeakMap<
    TimelineEntriesInput["visibleTurnItems"],
    WeakMap<ReadonlyArray<TimelineEntry>, ProjectedTimeline>
  >();
  return (
    threadKey: string | null,
    locale: string,
    customResolve: TimelineEntriesInput["resolve"],
    input: TimelineEntriesInput,
    remembered: ReadonlyArray<TimelineEntry> | null | undefined,
  ) => {
    if (current?.threadKey !== threadKey) {
      if (current && remembered !== undefined) {
        const { input: before, entries } = current.projection;
        if (
          entries.length > 0 &&
          before.optimisticMessages.length === 0 &&
          (before.anchoredMessages?.length ?? 0) === 0 &&
          (before.attachmentUrlById?.size ?? 0) === 0
        ) {
          byRows.set(before.visibleTurnItems, new WeakMap([[entries, current]]));
        }
      }
      const cached = remembered ? byRows.get(input.visibleTurnItems)?.get(remembered) : undefined;
      current =
        cached && cached.locale === locale && cached.customResolve === customResolve
          ? cached
          : undefined;
    }
    const previous =
      current?.threadKey === threadKey &&
      current.locale === locale &&
      current.customResolve === customResolve
        ? current.projection
        : null;
    if (previous && sameTimelineEntriesInput(previous.input, input)) return previous.entries;
    const projection = deriveTimelineEntriesFromVisibleTurnItemsWithState(input, previous);
    current = { threadKey, locale, customResolve, projection };
    return projection.entries;
  };
}

export function useIncrementalTimelineEntries(
  threadKey: string | null,
  timelineInput: TimelineEntriesInput,
  remembered?: ReadonlyArray<TimelineEntry> | null,
): TimelineEntriesProjection["entries"] {
  // Keyed on the locale: without a GTProvider, useMessages() returns a new function every render.
  const locale = useLocale();
  const resolve = useMessages();
  const [project] = useState(createTimelineProjector);
  return project(
    threadKey,
    locale,
    timelineInput.resolve,
    {
      ...timelineInput,
      resolve: timelineInput.resolve ?? resolve,
      locale,
    },
    remembered,
  );
}
