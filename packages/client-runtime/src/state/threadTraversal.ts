import type { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { GuestMessageAttribution } from "@t3tools/contracts/composerContext";
import {
  isCompactionCommandMessage,
  type OrchestrationV2Actor,
  type OrchestrationV2CreationSource,
} from "@t3tools/contracts/orchestrationV2";
import type { ThreadScrollPositionEntry } from "@t3tools/contracts/settings";

import { resolveUserMessagePresentation } from "../userMessage.ts";

export type ThreadTraversalFilter = "all" | "user" | "assistant";

export interface TraversableMessageFields {
  readonly id?: string;
  readonly role: string;
  readonly text: string;
  readonly streaming?: boolean | undefined;
  readonly attachments?: ReadonlyArray<unknown> | undefined;
  readonly createdAt?: string | null | undefined;
  readonly createdBy?: OrchestrationV2Actor | undefined;
  readonly creationSource?: OrchestrationV2CreationSource | undefined;
  readonly scheduledTaskId?: ScheduledTaskId | undefined;
  readonly context?: { readonly guest?: GuestMessageAttribution | undefined } | undefined;
}

export type TraversableRowInput =
  | {
      readonly type: string;
      readonly id?: string;
      readonly itemId?: string;
      readonly createdAt?: string | null | undefined;
      readonly message?: TraversableMessageFields | object | undefined;
      readonly pendingMessage?: unknown;
      readonly data?: { readonly entry?: TraversableRowInput | undefined } | undefined;
    }
  | {
      readonly kind: string;
      readonly id?: string;
      readonly itemId?: string;
      readonly createdAt?: string | null | undefined;
      readonly message?: TraversableMessageFields | object | undefined;
      readonly suppressEmptyResponse?: boolean | undefined;
    };

function clampFraction(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) return 0;
  return Math.round(Math.min(Math.max(value, 0), 1) * 100) / 100;
}

function parseFiniteTimestampMs(value: string | number | null | undefined): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function maxTimestampMs(left: number | null, right: number | null): number | null {
  if (left === null) return right;
  if (right === null) return left;
  return Math.max(left, right);
}

function unwrapRowInput(item: TraversableRowInput | null | undefined): TraversableRowInput | null {
  if (!item) return null;
  if ("type" in item && item.data?.entry !== undefined) {
    return item.data.entry;
  }
  return item;
}

function isTraversableMessageFields(message: unknown): message is TraversableMessageFields {
  return (
    typeof message === "object" &&
    message !== null &&
    "role" in message &&
    typeof message.role === "string" &&
    "text" in message &&
    typeof message.text === "string"
  );
}

function isTraversableMessage(
  message: TraversableMessageFields,
  filter: ThreadTraversalFilter,
  options: {
    readonly isPendingLocal: boolean;
    readonly suppressEmptyResponse: boolean;
  },
): boolean {
  if (message.role === "assistant") {
    if (filter === "user") return false;
    const hasText = message.text.trim().length > 0;
    const hasAttachments = (message.attachments?.length ?? 0) > 0;
    if (!message.streaming && !hasText && !hasAttachments) {
      return false;
    }
    if (!message.streaming && options.suppressEmptyResponse && !hasText && !hasAttachments) {
      return false;
    }
    return true;
  }

  if (message.role === "user") {
    if (
      !options.isPendingLocal &&
      isCompactionCommandMessage({
        role: "user",
        text: message.text,
        attachments: message.attachments ?? [],
      })
    ) {
      return false;
    }
    if (filter === "assistant") return false;
    if (filter === "user") {
      const { attribution } = resolveUserMessagePresentation({
        role: message.role,
        text: message.text,
        ...(message.id !== undefined ? { id: message.id } : {}),
        ...(message.createdBy !== undefined ? { createdBy: message.createdBy } : {}),
        ...(message.creationSource !== undefined ? { creationSource: message.creationSource } : {}),
        scheduledTaskId: message.scheduledTaskId,
        context: message.context,
      });
      if (attribution === "agent" || attribution === "automation" || attribution === "t3code") {
        return false;
      }
    }
    return true;
  }

  return false;
}

/**
 * Shared message-stepping predicate across Web, Mobile, and Mobile-Nitro.
 * Steps across visible user messages (excluding compaction commands), non-empty/attachment/streaming
 * assistant messages, and `sent-message` rows while skipping collapsed tool/work/thinking/fold rows.
 */
export function isTraversableThreadItem(
  rawItem: TraversableRowInput | null | undefined,
  filter: ThreadTraversalFilter = "all",
): boolean {
  const item = unwrapRowInput(rawItem);
  if (item === null) return false;

  const discriminator = "type" in item ? item.type : item.kind;
  if (discriminator === "sent-message") {
    return filter === "all" || filter === "assistant";
  }
  if (discriminator !== "message" || !isTraversableMessageFields(item.message)) {
    return false;
  }

  const isPendingLocal = "type" in item && item.pendingMessage !== undefined;
  const suppressEmptyResponse = "kind" in item && item.suppressEmptyResponse === true;
  return isTraversableMessage(item.message, filter, {
    isPendingLocal,
    suppressEmptyResponse,
  });
}

export interface ThreadTraversalItemSummary {
  /** Canonical jump/view item id (`message.id` or `sent-message` `itemId`/`id`). */
  readonly itemId: string;
  /** Optional list row key when distinct from `itemId` (e.g. `"entry-<id>"` on web). */
  readonly rowId?: string | undefined;
  /** Epoch milliseconds when available. */
  readonly createdAtMs: number | null;
}

/** Extracts a traversal summary for `rawItem`, or `null` if the row is not traversable. */
export function extractTraversableThreadItemSummary(
  rawItem: TraversableRowInput | null | undefined,
): ThreadTraversalItemSummary | null {
  if (!isTraversableThreadItem(rawItem, "all")) return null;
  const item = unwrapRowInput(rawItem);
  if (item === null) return null;
  const outerRowId =
    rawItem && "id" in rawItem && typeof rawItem.id === "string" ? rawItem.id : undefined;
  const discriminator = "type" in item ? item.type : item.kind;

  if (discriminator === "sent-message") {
    const itemId =
      (typeof item.itemId === "string" && item.itemId.trim().length > 0
        ? item.itemId.trim()
        : null) ??
      (typeof item.id === "string" && item.id.trim().length > 0 ? item.id.trim() : null);
    if (itemId === null) return null;
    const rowId = outerRowId ?? item.id;
    return {
      itemId,
      ...(rowId !== undefined && rowId !== itemId ? { rowId } : {}),
      createdAtMs: parseFiniteTimestampMs(item.createdAt),
    };
  }

  if (discriminator === "message" && isTraversableMessageFields(item.message)) {
    const itemId =
      (typeof item.message.id === "string" && item.message.id.trim().length > 0
        ? item.message.id.trim()
        : null) ??
      (typeof item.id === "string" && item.id.trim().length > 0 ? item.id.trim() : null);
    if (itemId === null) return null;
    const rowId = outerRowId ?? item.id;
    return {
      itemId,
      ...(rowId !== undefined && rowId !== itemId ? { rowId } : {}),
      createdAtMs: parseFiniteTimestampMs(item.message.createdAt ?? item.createdAt),
    };
  }

  return null;
}

export function collectTraversableThreadItems(
  rows: ReadonlyArray<TraversableRowInput>,
): ThreadTraversalItemSummary[] {
  const summaries: ThreadTraversalItemSummary[] = [];
  for (const row of rows) {
    const summary = extractTraversableThreadItemSummary(row);
    if (summary !== null) {
      summaries.push(summary);
    }
  }
  return summaries;
}

export function latestTraversableActivityMs(
  items: ReadonlyArray<ThreadTraversalItemSummary>,
  fallbackUpdatedAt?: string | number | null | undefined,
): number | null {
  let latest: number | null = parseFiniteTimestampMs(fallbackUpdatedAt);
  for (const item of items) {
    latest = maxTimestampMs(latest, item.createdAtMs);
  }
  return latest;
}

export interface ThreadTraversalItemAnchor {
  readonly itemId: string;
  readonly rowId?: string | undefined;
  readonly from: number;
}

export type ThreadTraversalOriginAnchor =
  | ({ readonly kind: "item" } & ThreadTraversalItemAnchor)
  | { readonly kind: "end" };

export type ThreadLastReadTarget =
  | ({ readonly kind: "item" } & ThreadTraversalItemAnchor)
  | {
      readonly kind: "before-loaded-history";
      readonly watermarkMs: number;
    };

export interface ThreadTraversalState {
  /** Pre-visit or mid-session unread boundary timestamp (epoch ms). */
  readonly unreadWatermarkMs: number | null;
  /** Non-end saved scroll anchor captured before `visitThread` / opening auto-end overwrote it. */
  readonly initialSavedAnchor: ThreadTraversalItemAnchor | null;
  /** True once `initialSavedAnchor` has actually appeared in the viewport during this visit. */
  readonly seenInitialSavedAnchor: boolean;
  /** Origin position captured before jumping so the user can bounce back (`[ ↩ ]` or `cd -`). */
  readonly originAnchor: ThreadTraversalOriginAnchor | null;
  /** True while paging `loadEarlierHistory` to locate an off-page `unreadWatermarkMs` boundary. */
  readonly pendingLastReadPagination: boolean;
  /** Latest activity timestamp seen while actively viewing the bottom (`viewing && isAtEnd`). */
  readonly seenAtEndMs: number | null;
  /** Snapshot of latest seen activity when viewing turned false (`viewing: true -> false`). */
  readonly backgroundedWatermarkMs: number | null;
  /** Whether the window/app is currently viewing this thread. */
  readonly viewing: boolean;
}

export interface CreateInitialThreadTraversalInput {
  readonly preVisitLastVisitedAt: string | null | undefined;
  readonly savedScrollPosition?: ThreadScrollPositionEntry | null | undefined;
  readonly initialLatestActivityMs?: number | string | null | undefined;
  readonly viewing?: boolean | undefined;
}

function savedScrollItemAnchor(
  saved: ThreadScrollPositionEntry | null | undefined,
): ThreadTraversalItemAnchor | null {
  if (!saved || saved.atEnd) return null;
  const trimmed = saved.itemId?.trim();
  if (!trimmed) return null;
  return {
    itemId: trimmed,
    from: clampFraction(saved.from),
  };
}

function normalizeItemAnchor(
  anchor: ThreadTraversalItemAnchor | null | undefined,
): ThreadTraversalItemAnchor | null {
  if (!anchor) return null;
  const trimmed = anchor.itemId.trim();
  if (trimmed.length === 0) return null;
  const trimmedRowId = anchor.rowId?.trim();
  return {
    itemId: trimmed,
    ...(trimmedRowId && trimmedRowId !== trimmed ? { rowId: trimmedRowId } : {}),
    from: clampFraction(anchor.from),
  };
}

function isAnchorVisible(
  anchor: { readonly itemId: string; readonly rowId?: string | undefined },
  visibleItemIds: ReadonlySet<string>,
): boolean {
  return (
    visibleItemIds.has(anchor.itemId) ||
    (anchor.rowId !== undefined && visibleItemIds.has(anchor.rowId))
  );
}

/**
 * Snapshots pre-open `lastVisitedAt` and `savedScrollPosition` BEFORE `ThreadVisitTracker` /
 * `visitThread` overwrites `shell.lastVisitedAt = shell.updatedAt`.
 */
export function createInitialThreadTraversalState(
  input: CreateInitialThreadTraversalInput,
): ThreadTraversalState {
  const preVisitMs = parseFiniteTimestampMs(input.preVisitLastVisitedAt);
  const saved = input.savedScrollPosition ?? null;
  const savedUpdatedAtMs =
    saved !== null && saved.atEnd && Number.isFinite(saved.updatedAt) && saved.updatedAt > 0
      ? saved.updatedAt
      : null;
  const unreadWatermarkMs = maxTimestampMs(preVisitMs, savedUpdatedAtMs);
  const initialSavedAnchor = savedScrollItemAnchor(saved);
  const initialLatestMs = parseFiniteTimestampMs(input.initialLatestActivityMs);
  const viewing = input.viewing ?? true;

  return {
    unreadWatermarkMs,
    initialSavedAnchor,
    seenInitialSavedAnchor: false,
    originAnchor: null,
    pendingLastReadPagination: false,
    seenAtEndMs: viewing ? initialLatestMs : null,
    backgroundedWatermarkMs: viewing ? null : (unreadWatermarkMs ?? initialLatestMs),
    viewing,
  };
}

export type ThreadTraversalEvent =
  | {
      readonly type: "capturePreVisit";
      readonly preVisitLastVisitedAt: string | null | undefined;
      readonly savedScrollPosition?: ThreadScrollPositionEntry | null | undefined;
    }
  | {
      readonly type: "syncViewport";
      readonly isAtEnd: boolean;
      readonly latestActivityMs: number | null;
      readonly visibleItemIds?: ReadonlySet<string> | undefined;
      readonly viewing?: boolean | undefined;
    }
  | {
      readonly type: "refocused";
      readonly previousWatermarkMs?: number | string | null | undefined;
      readonly latestActivityMs: number | string | null | undefined;
    }
  | {
      readonly type: "newMessageWhileDetached";
      readonly previousLatestActivityMs: number | string | null | undefined;
      readonly latestActivityMs: number | string | null | undefined;
    }
  | {
      readonly type: "userScrolled";
      readonly visibleItemIds: ReadonlySet<string>;
      readonly isAtEnd: boolean;
    }
  | {
      readonly type: "willJumpToEnd";
      readonly currentAnchor: ThreadTraversalItemAnchor | null;
      readonly isAtEnd: boolean;
    }
  | {
      readonly type: "willJumpToLastRead";
      readonly currentAnchor: ThreadTraversalItemAnchor | null;
      readonly isAtEnd: boolean;
      readonly requiresPagination?: boolean | undefined;
    }
  | {
      readonly type: "didResolveLastReadPagination";
    }
  | {
      readonly type: "cancelLastReadPagination";
    }
  | {
      readonly type: "willReturnToOrigin";
      readonly currentAnchor: ThreadTraversalItemAnchor | null;
      readonly isAtEnd: boolean;
    }
  | {
      readonly type: "userSentMessage";
    };

export function transitionThreadTraversalState(
  state: ThreadTraversalState,
  event: ThreadTraversalEvent,
): ThreadTraversalState {
  switch (event.type) {
    case "capturePreVisit": {
      if (state.unreadWatermarkMs !== null || state.initialSavedAnchor !== null) {
        return state;
      }
      const preVisitMs = parseFiniteTimestampMs(event.preVisitLastVisitedAt);
      const saved = event.savedScrollPosition ?? null;
      const savedUpdatedAtMs =
        saved !== null && saved.atEnd && Number.isFinite(saved.updatedAt) && saved.updatedAt > 0
          ? saved.updatedAt
          : null;
      const unreadWatermarkMs = maxTimestampMs(preVisitMs, savedUpdatedAtMs);
      const initialSavedAnchor = savedScrollItemAnchor(saved);
      if (unreadWatermarkMs === null && initialSavedAnchor === null) {
        return state;
      }
      return {
        ...state,
        unreadWatermarkMs,
        initialSavedAnchor,
      };
    }

    case "syncViewport": {
      const nextViewing = event.viewing ?? state.viewing;
      let unreadWatermarkMs = state.unreadWatermarkMs;
      let initialSavedAnchor = state.initialSavedAnchor;
      let seenInitialSavedAnchor = state.seenInitialSavedAnchor;
      let seenAtEndMs = state.seenAtEndMs;
      let backgroundedWatermarkMs = state.backgroundedWatermarkMs;

      if (
        initialSavedAnchor !== null &&
        !seenInitialSavedAnchor &&
        event.visibleItemIds !== undefined &&
        isAnchorVisible(initialSavedAnchor, event.visibleItemIds)
      ) {
        seenInitialSavedAnchor = true;
      }

      if (state.viewing && !nextViewing) {
        backgroundedWatermarkMs = seenAtEndMs ?? event.latestActivityMs ?? unreadWatermarkMs;
      } else if (!state.viewing && nextViewing) {
        const baseline = backgroundedWatermarkMs ?? seenAtEndMs;
        if (
          baseline !== null &&
          event.latestActivityMs !== null &&
          event.latestActivityMs > baseline
        ) {
          unreadWatermarkMs = baseline;
          initialSavedAnchor = null;
          seenInitialSavedAnchor = false;
        }
        backgroundedWatermarkMs = null;
      }

      if (nextViewing) {
        if (event.isAtEnd) {
          seenAtEndMs = maxTimestampMs(seenAtEndMs, event.latestActivityMs);
        } else if (
          seenAtEndMs !== null &&
          event.latestActivityMs !== null &&
          event.latestActivityMs > seenAtEndMs &&
          (unreadWatermarkMs === null || unreadWatermarkMs < seenAtEndMs)
        ) {
          unreadWatermarkMs = seenAtEndMs;
          initialSavedAnchor = null;
          seenInitialSavedAnchor = false;
        }
      }

      if (
        unreadWatermarkMs === state.unreadWatermarkMs &&
        initialSavedAnchor === state.initialSavedAnchor &&
        seenInitialSavedAnchor === state.seenInitialSavedAnchor &&
        seenAtEndMs === state.seenAtEndMs &&
        backgroundedWatermarkMs === state.backgroundedWatermarkMs &&
        nextViewing === state.viewing
      ) {
        return state;
      }

      return {
        ...state,
        unreadWatermarkMs,
        initialSavedAnchor,
        seenInitialSavedAnchor,
        seenAtEndMs,
        backgroundedWatermarkMs,
        viewing: nextViewing,
      };
    }

    case "refocused": {
      const previousMs =
        parseFiniteTimestampMs(event.previousWatermarkMs) ??
        state.backgroundedWatermarkMs ??
        state.seenAtEndMs;
      const latestMs = parseFiniteTimestampMs(event.latestActivityMs);
      if (previousMs === null || latestMs === null || latestMs <= previousMs) {
        if (state.viewing && state.backgroundedWatermarkMs === null) return state;
        return {
          ...state,
          viewing: true,
          backgroundedWatermarkMs: null,
        };
      }
      return {
        ...state,
        viewing: true,
        backgroundedWatermarkMs: null,
        unreadWatermarkMs: previousMs,
        initialSavedAnchor: null,
        seenInitialSavedAnchor: false,
      };
    }

    case "newMessageWhileDetached": {
      const previousMs =
        parseFiniteTimestampMs(event.previousLatestActivityMs) ?? state.seenAtEndMs;
      const latestMs = parseFiniteTimestampMs(event.latestActivityMs);
      if (previousMs === null || latestMs === null || latestMs <= previousMs) {
        return state;
      }
      // Latch the first detached arrival boundary until the user visits the end again.
      if (
        state.unreadWatermarkMs !== null &&
        (state.seenAtEndMs === null || state.unreadWatermarkMs >= state.seenAtEndMs) &&
        state.unreadWatermarkMs <= previousMs
      ) {
        return state;
      }
      return {
        ...state,
        unreadWatermarkMs: previousMs,
        initialSavedAnchor: null,
        seenInitialSavedAnchor: false,
      };
    }

    case "userScrolled": {
      let originAnchor = state.originAnchor;
      let initialSavedAnchor = state.initialSavedAnchor;
      let seenInitialSavedAnchor = state.seenInitialSavedAnchor;

      if (
        initialSavedAnchor !== null &&
        !seenInitialSavedAnchor &&
        isAnchorVisible(initialSavedAnchor, event.visibleItemIds)
      ) {
        seenInitialSavedAnchor = true;
      }

      if (initialSavedAnchor !== null && seenInitialSavedAnchor && event.isAtEnd) {
        initialSavedAnchor = null;
        seenInitialSavedAnchor = false;
      }

      if (
        originAnchor?.kind === "item" &&
        !event.isAtEnd &&
        isAnchorVisible(originAnchor, event.visibleItemIds)
      ) {
        originAnchor = null;
      }

      if (
        originAnchor === state.originAnchor &&
        initialSavedAnchor === state.initialSavedAnchor &&
        seenInitialSavedAnchor === state.seenInitialSavedAnchor &&
        !state.pendingLastReadPagination
      ) {
        return state;
      }

      return {
        ...state,
        originAnchor,
        initialSavedAnchor,
        seenInitialSavedAnchor,
        pendingLastReadPagination: false,
      };
    }

    case "willJumpToEnd": {
      const normalized = event.isAtEnd ? null : normalizeItemAnchor(event.currentAnchor);
      const nextOrigin: ThreadTraversalOriginAnchor | null =
        normalized !== null ? { kind: "item", ...normalized } : state.originAnchor;
      if (nextOrigin === state.originAnchor && !state.pendingLastReadPagination) {
        return state;
      }
      return {
        ...state,
        originAnchor: nextOrigin,
        pendingLastReadPagination: false,
      };
    }

    case "willJumpToLastRead": {
      const normalized = event.isAtEnd ? null : normalizeItemAnchor(event.currentAnchor);
      const nextOrigin: ThreadTraversalOriginAnchor | null = event.isAtEnd
        ? { kind: "end" }
        : normalized !== null
          ? { kind: "item", ...normalized }
          : state.originAnchor;
      return {
        ...state,
        originAnchor: nextOrigin,
        pendingLastReadPagination: event.requiresPagination === true,
      };
    }

    case "didResolveLastReadPagination":
    case "cancelLastReadPagination": {
      if (!state.pendingLastReadPagination) return state;
      return {
        ...state,
        pendingLastReadPagination: false,
      };
    }

    case "willReturnToOrigin": {
      if (state.originAnchor === null) return state;
      if (state.originAnchor.kind === "end") {
        return {
          ...state,
          originAnchor: null,
          pendingLastReadPagination: false,
        };
      }
      if (event.isAtEnd) {
        return {
          ...state,
          originAnchor: { kind: "end" },
          pendingLastReadPagination: false,
        };
      }
      const current = normalizeItemAnchor(event.currentAnchor);
      return {
        ...state,
        originAnchor: current !== null ? { kind: "item", ...current } : null,
        pendingLastReadPagination: false,
      };
    }

    case "userSentMessage": {
      if (
        state.unreadWatermarkMs === null &&
        state.initialSavedAnchor === null &&
        state.originAnchor === null &&
        !state.pendingLastReadPagination
      ) {
        return state;
      }
      return {
        ...state,
        unreadWatermarkMs: null,
        initialSavedAnchor: null,
        seenInitialSavedAnchor: false,
        originAnchor: null,
        pendingLastReadPagination: false,
      };
    }
  }
}

/**
 * Resolves the underlying `ThreadLastReadTarget` before viewport-visibility & origin deduplication.
 * Useful when completing a multi-page `pendingLastReadPagination` jump once the boundary loads.
 */
export function resolveRawThreadLastReadTarget(input: {
  readonly state: ThreadTraversalState;
  readonly traversableItems: ReadonlyArray<ThreadTraversalItemSummary>;
  readonly hasMoreHistory: boolean;
}): ThreadLastReadTarget | null {
  const { state, traversableItems, hasMoreHistory } = input;

  if (state.initialSavedAnchor !== null) {
    const matching = traversableItems.find(
      (item) =>
        item.itemId === state.initialSavedAnchor!.itemId ||
        (item.rowId !== undefined && item.rowId === state.initialSavedAnchor!.itemId),
    );
    return {
      kind: "item",
      itemId: matching?.itemId ?? state.initialSavedAnchor.itemId,
      ...(matching?.rowId !== undefined ? { rowId: matching.rowId } : {}),
      from: state.initialSavedAnchor.from,
    };
  }

  const watermarkMs = state.unreadWatermarkMs;
  if (watermarkMs === null || !Number.isFinite(watermarkMs)) {
    return null;
  }

  if (traversableItems.length === 0) {
    return hasMoreHistory ? { kind: "before-loaded-history", watermarkMs } : null;
  }

  let hasNewerThanWatermark = false;
  let lastAtOrBeforeWatermark: ThreadTraversalItemSummary | null = null;
  for (const item of traversableItems) {
    if (item.createdAtMs === null) continue;
    if (item.createdAtMs <= watermarkMs) {
      lastAtOrBeforeWatermark = item;
    } else {
      hasNewerThanWatermark = true;
    }
  }

  if (!hasNewerThanWatermark) {
    return null;
  }

  if (lastAtOrBeforeWatermark !== null) {
    return {
      kind: "item",
      itemId: lastAtOrBeforeWatermark.itemId,
      ...(lastAtOrBeforeWatermark.rowId !== undefined
        ? { rowId: lastAtOrBeforeWatermark.rowId }
        : {}),
      from: 0,
    };
  }

  if (hasMoreHistory) {
    return {
      kind: "before-loaded-history",
      watermarkMs,
    };
  }

  const earliest = traversableItems[0];
  return earliest
    ? {
        kind: "item",
        itemId: earliest.itemId,
        ...(earliest.rowId !== undefined ? { rowId: earliest.rowId } : {}),
        from: 0,
      }
    : null;
}

export interface DeriveThreadTraversalControlsInput {
  readonly state: ThreadTraversalState;
  readonly traversableItems: ReadonlyArray<ThreadTraversalItemSummary>;
  readonly visibleItemIds: ReadonlySet<string>;
  readonly isAtStart: boolean;
  readonly isAtEnd: boolean;
  readonly contentOverflowsViewport: boolean;
  readonly hasMoreHistory: boolean;
}

export type ThreadTrailingEndAction = "scroll-to-end" | "return-to-origin" | null;

export interface ThreadTraversalControls {
  readonly isScrollable: boolean;
  readonly showStepButtons: boolean;
  readonly canStepPrevious: boolean;
  readonly canStepNext: boolean;
  /** Visible `Last read` button target (null when already on screen, deduplicated, or 1-screen). */
  readonly lastReadTarget: ThreadLastReadTarget | null;
  /** Underlying `Last read` target regardless of current viewport visibility (for pagination/shortcuts). */
  readonly rawLastReadTarget: ThreadLastReadTarget | null;
  /** Item origin target shown when `[ ↓̲ ]` morphs into `[ ↩ ]` at the bottom of the thread. */
  readonly returnToOriginTarget: (ThreadTraversalItemAnchor & { readonly kind: "item" }) | null;
  /** Full origin anchor (`"item"` or `"end"`) available to `chat.returnToOrigin` (`cd -`). */
  readonly originAnchor: ThreadTraversalOriginAnchor | null;
  /** Trailing circular/pill slot mode: `"scroll-to-end"` (`[ ↓̲ ]`), `"return-to-origin"` (`[ ↩ ]`), or `null`. */
  readonly trailingAction: ThreadTrailingEndAction;
}

export function deriveThreadTraversalControls(
  input: DeriveThreadTraversalControlsInput,
): ThreadTraversalControls {
  const isScrollable = input.contentOverflowsViewport || input.hasMoreHistory || !input.isAtEnd;
  const showStepButtons = input.traversableItems.length >= 2 && isScrollable;
  const canStepPrevious = showStepButtons && (!input.isAtStart || input.hasMoreHistory);
  const canStepNext = showStepButtons && !input.isAtEnd;

  const returnToOriginTarget =
    isScrollable && input.isAtEnd && input.state.originAnchor?.kind === "item"
      ? input.state.originAnchor
      : null;

  const trailingAction: ThreadTrailingEndAction = !input.isAtEnd
    ? "scroll-to-end"
    : returnToOriginTarget !== null
      ? "return-to-origin"
      : null;

  const rawLastReadTarget = isScrollable
    ? resolveRawThreadLastReadTarget({
        state: input.state,
        traversableItems: input.traversableItems,
        hasMoreHistory: input.hasMoreHistory,
      })
    : null;

  const lastReadTarget: ThreadLastReadTarget | null = (() => {
    if (rawLastReadTarget === null) return null;
    if (rawLastReadTarget.kind === "before-loaded-history") {
      return rawLastReadTarget;
    }
    if (isAnchorVisible(rawLastReadTarget, input.visibleItemIds)) {
      return null;
    }
    if (
      returnToOriginTarget !== null &&
      (rawLastReadTarget.itemId === returnToOriginTarget.itemId ||
        (rawLastReadTarget.rowId !== undefined &&
          rawLastReadTarget.rowId === returnToOriginTarget.rowId))
    ) {
      return null;
    }
    return rawLastReadTarget;
  })();

  const originAnchor = isScrollable ? input.state.originAnchor : null;

  return {
    isScrollable,
    showStepButtons,
    canStepPrevious,
    canStepNext,
    lastReadTarget,
    rawLastReadTarget,
    returnToOriginTarget,
    originAnchor,
    trailingAction,
  };
}

export const EMPTY_THREAD_TRAVERSAL_CONTROLS: ThreadTraversalControls = Object.freeze({
  isScrollable: false,
  showStepButtons: false,
  canStepPrevious: false,
  canStepNext: false,
  lastReadTarget: null,
  rawLastReadTarget: null,
  returnToOriginTarget: null,
  originAnchor: null,
  trailingAction: null,
});

function sameItemAnchor(
  left: ThreadTraversalItemAnchor | null,
  right: ThreadTraversalItemAnchor | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return left.itemId === right.itemId && left.rowId === right.rowId && left.from === right.from;
}

function sameLastReadTarget(
  left: ThreadLastReadTarget | null,
  right: ThreadLastReadTarget | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null || left.kind !== right.kind) return false;
  if (left.kind === "before-loaded-history" && right.kind === "before-loaded-history") {
    return left.watermarkMs === right.watermarkMs;
  }
  if (left.kind === "item" && right.kind === "item") {
    return sameItemAnchor(left, right);
  }
  return false;
}

function sameOriginAnchor(
  left: ThreadTraversalOriginAnchor | null,
  right: ThreadTraversalOriginAnchor | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null || left.kind !== right.kind) return false;
  if (left.kind === "end" && right.kind === "end") return true;
  if (left.kind === "item" && right.kind === "item") {
    return sameItemAnchor(left, right);
  }
  return false;
}

export function areThreadTraversalControlsEqual(
  left: ThreadTraversalControls,
  right: ThreadTraversalControls,
): boolean {
  if (left === right) return true;
  return (
    left.isScrollable === right.isScrollable &&
    left.showStepButtons === right.showStepButtons &&
    left.canStepPrevious === right.canStepPrevious &&
    left.canStepNext === right.canStepNext &&
    left.trailingAction === right.trailingAction &&
    sameLastReadTarget(left.lastReadTarget, right.lastReadTarget) &&
    sameLastReadTarget(left.rawLastReadTarget, right.rawLastReadTarget) &&
    sameItemAnchor(left.returnToOriginTarget, right.returnToOriginTarget) &&
    sameOriginAnchor(left.originAnchor, right.originAnchor)
  );
}
