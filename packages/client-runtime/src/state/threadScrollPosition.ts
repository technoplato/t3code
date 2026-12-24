import type { ClientViewItem } from "@t3tools/contracts/background";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  THREAD_SCROLL_POSITIONS_LIMIT,
  ThreadScrollPositionEntry,
  ThreadScrollPositions,
} from "@t3tools/contracts/settings";

import { threadKey } from "./entities.ts";

/** Delay after scrolling settles before syncing the position across devices. */
export const THREAD_SCROLL_SYNC_DEBOUNCE_MS = 450;

export { THREAD_SCROLL_POSITIONS_LIMIT, ThreadScrollPositionEntry, ThreadScrollPositions };
export const EMPTY_THREAD_SCROLL_POSITIONS: ReadonlyArray<ThreadScrollPositionEntry> =
  Object.freeze([]);

function isSameThread(left: ScopedThreadRef, right: ScopedThreadRef): boolean {
  return left.environmentId === right.environmentId && left.threadId === right.threadId;
}

function clampFraction(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.round(Math.min(Math.max(value, 0), 1) * 100) / 100;
}

export function normalizeThreadScrollPosition(
  entry: ThreadScrollPositionEntry,
): ThreadScrollPositionEntry {
  const updatedAt = Number.isFinite(entry.updatedAt) ? Math.floor(entry.updatedAt) : 0;
  if (entry.atEnd) {
    return {
      environmentId: entry.environmentId,
      threadId: entry.threadId,
      atEnd: true,
      updatedAt,
    };
  }
  const trimmedId = entry.itemId?.trim();
  const normalizedFrom = clampFraction(entry.from);
  return {
    environmentId: entry.environmentId,
    threadId: entry.threadId,
    atEnd: false,
    ...(trimmedId ? { itemId: trimmedId } : {}),
    ...(trimmedId && normalizedFrom !== undefined ? { from: normalizedFrom } : {}),
    updatedAt,
  };
}

/** Inserts or updates a thread's scroll position using LWW by `updatedAt`, newest first. */
export function withThreadScrollPosition(
  positions: ReadonlyArray<ThreadScrollPositionEntry>,
  incoming: ThreadScrollPositionEntry,
): ReadonlyArray<ThreadScrollPositionEntry> {
  const normalized = normalizeThreadScrollPosition(incoming);
  const existing = positions.find((entry) => isSameThread(entry, normalized));
  if (existing !== undefined && existing.updatedAt > normalized.updatedAt) {
    return positions;
  }
  return [normalized, ...positions.filter((entry) => !isSameThread(entry, normalized))]
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, THREAD_SCROLL_POSITIONS_LIMIT);
}

export function withoutThreadScrollPosition(
  positions: ReadonlyArray<ThreadScrollPositionEntry>,
  ref: ScopedThreadRef,
): ReadonlyArray<ThreadScrollPositionEntry> {
  return positions.filter((entry) => !isSameThread(entry, ref));
}

/**
 * Merges remembered scroll positions across local storage and every connected server,
 * keeping the newest `updatedAt` entry per thread.
 */
export function mergeThreadScrollPositions(
  lists: ReadonlyArray<ReadonlyArray<ThreadScrollPositionEntry>>,
): ReadonlyArray<ThreadScrollPositionEntry> {
  const byKey = new Map<string, ThreadScrollPositionEntry>();
  for (const list of lists) {
    for (const raw of list) {
      const entry = normalizeThreadScrollPosition(raw);
      const key = threadKey(entry);
      const existing = byKey.get(key);
      if (existing === undefined || entry.updatedAt > existing.updatedAt) {
        byKey.set(key, entry);
      }
    }
  }
  return [...byKey.values()]
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, THREAD_SCROLL_POSITIONS_LIMIT);
}

export function findThreadScrollPosition(
  positions: ReadonlyArray<ThreadScrollPositionEntry>,
  ref: ScopedThreadRef,
): ThreadScrollPositionEntry | null {
  return positions.find((entry) => isSameThread(entry, ref)) ?? null;
}

/** Extracts a cross-device scroll anchor from the top-most visible item reported by the viewport. */
export function threadScrollAnchorFromViewItems(
  items: ReadonlyArray<Pick<ClientViewItem, "id" | "from">>,
): { readonly itemId: string; readonly from: number } | null {
  const first = items[0];
  if (!first) return null;
  const trimmed = first.id.trim();
  if (trimmed.length === 0) return null;
  return {
    itemId: trimmed,
    from: clampFraction(first.from) ?? 0,
  };
}

export function isSameThreadScrollTarget(
  left: ThreadScrollPositionEntry | null,
  right: ThreadScrollPositionEntry | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.environmentId === right.environmentId &&
    left.threadId === right.threadId &&
    left.atEnd === right.atEnd &&
    left.itemId === right.itemId &&
    left.from === right.from
  );
}

export type ThreadOpeningLifecycleState =
  | "needs-action"
  | "failed-unread"
  | "working"
  | "woke"
  | "stopped"
  | "done";

export interface ThreadOpeningAssistantMessage {
  readonly id: string;
  readonly runId?: string | null | undefined;
  readonly createdAt?: string | null | undefined;
}

export interface ThreadOpeningRunInfo {
  readonly runId?: string | null | undefined;
  readonly status?: string | null | undefined;
  readonly requestedAt?: string | null | undefined;
  readonly startedAt?: string | null | undefined;
  readonly completedAt: string | null;
}

export interface ThreadOpeningAnswerInput {
  readonly latestRun: ThreadOpeningRunInfo | null;
  readonly lastVisitedAt: string | null | undefined;
  /** Chronological assistant messages (oldest -> newest). Falls back to `latestAssistantMessage`. */
  readonly assistantMessages?: ReadonlyArray<ThreadOpeningAssistantMessage> | undefined;
  readonly latestAssistantMessage?: ThreadOpeningAssistantMessage | null | undefined;
  readonly savedScrollPosition: ThreadScrollPositionEntry | null;
  /** True when the live shell has a newer run/status than the loaded detail feed. */
  readonly detailBehindShell?: boolean | undefined;
  /** Lifecycle classification at opening time; defaults to `"done"` when omitted. */
  readonly lifecycle?: ThreadOpeningLifecycleState | undefined;
}

function parseTimestampMs(value: string | null | undefined): number {
  if (!value) return Number.NaN;
  return Date.parse(value);
}

/**
 * Classifies a thread's lifecycle at opening time so web and mobile resolve
 * opening navigation through the exact same ADT.
 */
export function classifyThreadOpeningLifecycle(input: {
  readonly hasPendingApprovals?: boolean | undefined;
  readonly hasPendingUserInput?: boolean | undefined;
  readonly pendingSubagentRequest?: string | null | undefined;
  readonly pendingGuestMessageCount?: number | undefined;
  readonly runtimeStatus?: string | null | undefined;
  readonly runtimeLastErrorClass?: string | null | undefined;
  readonly latestRun: {
    readonly status?: string | null | undefined;
    readonly requestedAt?: string | null | undefined;
    readonly startedAt?: string | null | undefined;
    readonly completedAt?: string | null | undefined;
  } | null;
  readonly lastVisitedAt: string | null | undefined;
  readonly wokeUnseen?: boolean | undefined;
}): ThreadOpeningLifecycleState {
  if (
    input.hasPendingApprovals ||
    input.hasPendingUserInput ||
    input.pendingSubagentRequest != null ||
    (input.pendingGuestMessageCount ?? 0) > 0
  ) {
    return "needs-action";
  }
  if (
    input.runtimeStatus === "preparing" ||
    input.runtimeStatus === "queued" ||
    input.runtimeStatus === "starting" ||
    input.runtimeStatus === "running" ||
    input.runtimeStatus === "waiting" ||
    input.runtimeStatus === "idle" ||
    input.latestRun?.status === "preparing" ||
    input.latestRun?.status === "queued" ||
    input.latestRun?.status === "starting" ||
    input.latestRun?.status === "running" ||
    input.latestRun?.status === "waiting"
  ) {
    return "working";
  }
  if (input.runtimeStatus === "failed" || input.latestRun?.status === "failed") {
    if (input.runtimeLastErrorClass === "usage_limit") {
      return "failed-unread";
    }
    const failedAt =
      input.latestRun?.completedAt ?? input.latestRun?.startedAt ?? input.latestRun?.requestedAt;
    const failedAtMs = parseTimestampMs(failedAt);
    const visitedAtMs = parseTimestampMs(input.lastVisitedAt);
    if (
      !input.lastVisitedAt ||
      Number.isNaN(failedAtMs) ||
      Number.isNaN(visitedAtMs) ||
      failedAtMs > visitedAtMs
    ) {
      return "failed-unread";
    }
  }
  if (input.latestRun?.status === "interrupted" || input.latestRun?.status === "cancelled") {
    return "stopped";
  }
  if (input.wokeUnseen) {
    return "woke";
  }
  return "done";
}

/** Keeps the final (terminal) assistant message per run in chronological order so folded progress updates are skipped. */
function terminalOpeningAssistantMessages(
  input: Pick<ThreadOpeningAnswerInput, "assistantMessages" | "latestAssistantMessage">,
): ReadonlyArray<ThreadOpeningAssistantMessage> {
  const raw =
    input.assistantMessages !== undefined
      ? input.assistantMessages
      : input.latestAssistantMessage != null
        ? [input.latestAssistantMessage]
        : [];
  if (raw.length <= 1) return raw;
  const lastIndexByRunId = new Map<string, number>();
  for (let index = 0; index < raw.length; index += 1) {
    const runId = raw[index]?.runId;
    if (runId) lastIndexByRunId.set(runId, index);
  }
  const result: Array<ThreadOpeningAssistantMessage> = [];
  for (let index = 0; index < raw.length; index += 1) {
    const message = raw[index];
    if (!message) continue;
    if (message.runId && lastIndexByRunId.get(message.runId) !== index) continue;
    result.push(message);
  }
  return result;
}

function rememberedOpeningTarget(
  saved: ThreadScrollPositionEntry | null,
): Extract<ThreadOpeningTarget, { readonly kind: "remembered" }> | null {
  if (saved !== null && !saved.atEnd && saved.itemId && saved.itemId.trim().length > 0) {
    return {
      kind: "remembered",
      itemId: saved.itemId.trim(),
      from: clampFraction(saved.from) ?? 0,
      updatedAt: saved.updatedAt,
    };
  }
  return null;
}

/**
 * Finds the first unread terminal assistant answer chronologically (oldest unread turn first).
 * Never matches an older already-read message when a newer completed run hasn't synced yet.
 */
function findFirstUnreadAssistantMessage(
  input: ThreadOpeningAnswerInput,
): ThreadOpeningAssistantMessage | null {
  if (input.detailBehindShell === true) return null;
  const messages = terminalOpeningAssistantMessages(input);
  if (messages.length === 0) return null;

  const runStatus = input.latestRun?.status;
  if (runStatus === "interrupted" || runStatus === "cancelled" || runStatus === "failed") {
    return null;
  }

  // Older servers that do not track visits leave `lastVisitedAt` undefined.
  if (input.lastVisitedAt === undefined) return null;

  const lastVisitedAtMs =
    input.lastVisitedAt === null ? Number.NaN : parseTimestampMs(input.lastVisitedAt);
  const savedUpdatedAtMs =
    input.savedScrollPosition !== null && Number.isFinite(input.savedScrollPosition.updatedAt)
      ? input.savedScrollPosition.updatedAt
      : Number.NaN;
  const watermarks = [lastVisitedAtMs, savedUpdatedAtMs].filter((ms) => Number.isFinite(ms));
  const effectiveWatermarkMs = watermarks.length > 0 ? Math.max(...watermarks) : null;

  const completedAtMs = parseTimestampMs(input.latestRun?.completedAt);
  if (effectiveWatermarkMs === null) {
    // Never visited yet and no cross-device scroll recorded: start at the first terminal answer.
    return messages[0] ?? null;
  }

  const latestRunId = input.latestRun?.runId ?? null;
  const latestRunCompletedUnread =
    Number.isFinite(completedAtMs) && completedAtMs > effectiveWatermarkMs;

  for (const message of messages) {
    const createdAtMs = parseTimestampMs(message.createdAt);
    if (Number.isFinite(createdAtMs) && createdAtMs > effectiveWatermarkMs) {
      return message;
    }
    if (
      latestRunCompletedUnread &&
      ((latestRunId !== null && message.runId === latestRunId) ||
        (latestRunId === null && message.runId == null && !Number.isFinite(createdAtMs)))
    ) {
      return message;
    }
  }
  return null;
}

/**
 * True when the thread has a new assistant answer that arrived after the user's last visit
 * (and after any cross-device scroll recorded on that thread).
 */
export function hasNewAnswerSinceLastVisit(input: ThreadOpeningAnswerInput): boolean {
  return findFirstUnreadAssistantMessage(input) !== null;
}

export type ThreadOpeningTarget =
  | { readonly kind: "explicit" }
  | { readonly kind: "new-answer"; readonly itemId: string; readonly from: null }
  | { readonly kind: "woke-answer"; readonly itemId: string; readonly from: null }
  | {
      readonly kind: "remembered";
      readonly itemId: string;
      readonly from: number;
      readonly updatedAt: number;
    }
  | { readonly kind: "end" };

/** Resolves a thread's opening landing target across all lifecycle states (explicit > action/failure/working > woke > unread answer > remembered > end). */
export function resolveThreadOpeningTarget(
  input: ThreadOpeningAnswerInput & { readonly hasExplicitJump: boolean },
): ThreadOpeningTarget {
  if (input.hasExplicitJump) {
    return { kind: "explicit" };
  }

  const lifecycle = input.lifecycle ?? "done";
  const remembered = rememberedOpeningTarget(input.savedScrollPosition);

  switch (lifecycle) {
    case "needs-action":
    case "failed-unread":
      return { kind: "end" };

    case "working": {
      const runStartedAtMs = parseTimestampMs(
        input.latestRun?.startedAt ?? input.latestRun?.requestedAt,
      );
      if (
        remembered !== null &&
        Number.isFinite(runStartedAtMs) &&
        remembered.updatedAt >= runStartedAtMs
      ) {
        return remembered;
      }
      return { kind: "end" };
    }

    case "stopped":
      return remembered ?? { kind: "end" };

    case "woke": {
      if (remembered !== null) {
        return remembered;
      }
      const messages = terminalOpeningAssistantMessages(input);
      const latest = messages.at(-1) ?? null;
      if (latest !== null) {
        return {
          kind: "woke-answer",
          itemId: latest.id,
          from: null,
        };
      }
      return { kind: "end" };
    }

    case "done": {
      const firstUnread = findFirstUnreadAssistantMessage(input);
      if (firstUnread !== null) {
        return {
          kind: "new-answer",
          itemId: firstUnread.id,
          from: null,
        };
      }
      return remembered ?? { kind: "end" };
    }
  }
}
