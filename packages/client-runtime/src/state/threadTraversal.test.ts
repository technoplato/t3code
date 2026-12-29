import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { IDLE_COMPACTION_TEXT } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import {
  collectTraversableThreadItems,
  createInitialThreadTraversalState,
  deriveThreadTraversalControls,
  isTraversableThreadItem,
  resolveRawThreadLastReadTarget,
  transitionThreadTraversalState,
  type ThreadTraversalItemSummary,
  type TraversableRowInput,
} from "./threadTraversal.ts";

const ENV_ID = EnvironmentId.make("env-1");
const THREAD_ID = ThreadId.make("thread-1");

function item(id: string, createdAtMs: number, rowId?: string): ThreadTraversalItemSummary {
  return {
    itemId: id,
    ...(rowId ? { rowId } : {}),
    createdAtMs,
  };
}

describe("isTraversableThreadItem", () => {
  it("matches visible user, non-empty/attachment/streaming assistant, and sent-message rows while skipping 40+ tool/work/fold/compaction rows", () => {
    const toolAndChromeRows: TraversableRowInput[] = [
      ...Array.from({ length: 20 }, (_, i) => ({
        type: "activity-group",
        id: `act-${i}`,
      })),
      ...Array.from({ length: 12 }, (_, i) => ({
        kind: "work",
        id: `work-${i}`,
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        type: "work-toggle",
        id: `toggle-${i}`,
      })),
      { type: "run-fold", id: "fold-1" },
      { kind: "turn-fold", id: "turn-fold-1" },
      { kind: "attempt-fold", id: "attempt-fold-1" },
      { type: "thinking", id: "thinking-1" },
      { kind: "working", id: "working-1" },
      { type: "viewed-images", id: "images-1" },
      { type: "html-render", id: "html-1" },
      { type: "mcp-app", id: "mcp-1" },
      { type: "pending-fold", id: "pfold-1" },
      { kind: "context-compaction", id: "compact-divider-1" },
      {
        type: "message",
        id: "compaction-cmd",
        message: {
          id: "compaction-cmd",
          role: "user",
          text: IDLE_COMPACTION_TEXT,
          attachments: [],
        },
      },
      {
        kind: "message",
        id: "system-msg",
        message: {
          id: "system-msg",
          role: "system",
          text: "System notice",
        },
      },
      {
        type: "message",
        id: "empty-assistant",
        message: {
          id: "empty-assistant",
          role: "assistant",
          text: "   ",
          streaming: false,
          attachments: [],
        },
      },
    ];

    expect(toolAndChromeRows.length).toBeGreaterThanOrEqual(45);
    for (const row of toolAndChromeRows) {
      expect(isTraversableThreadItem(row)).toBe(false);
    }

    const validRows: TraversableRowInput[] = [
      {
        type: "message",
        id: "u-1",
        createdAt: "2026-12-29T10:00:00.000Z",
        message: { id: "u-1", role: "user", text: "Hello", createdAt: "2026-12-29T10:00:00.000Z" },
      },
      {
        type: "message",
        id: "a-stream",
        message: { id: "a-stream", role: "assistant", text: "", streaming: true },
      },
      {
        kind: "message",
        id: "entry-a-attach",
        message: {
          id: "a-attach",
          role: "assistant",
          text: "",
          streaming: false,
          attachments: [{ id: "att-1" }],
          createdAt: "2026-12-29T10:01:00.000Z",
        },
      },
      {
        type: "sent-message",
        id: "sent-row-1",
        itemId: "tool-sent-1",
        createdAt: "2026-12-29T10:02:00.000Z",
      },
      {
        type: "user-message",
        id: "nitro-cell-1",
        data: {
          entry: {
            type: "message",
            id: "u-nitro",
            message: { id: "u-nitro", role: "user", text: "From Nitro cell" },
          },
        },
      },
    ];

    const collected = collectTraversableThreadItems([...toolAndChromeRows, ...validRows]);
    expect(collected.map((entry) => entry.itemId)).toEqual([
      "u-1",
      "a-stream",
      "a-attach",
      "tool-sent-1",
      "u-nitro",
    ]);
    expect(collected[2]?.rowId).toBe("entry-a-attach");
    expect(collected[3]?.rowId).toBe("sent-row-1");

    // Role filters:
    const agentPrompt: TraversableRowInput = {
      type: "message",
      id: "u-agent",
      message: { id: "u-agent", role: "user", text: "Subagent message", createdBy: "agent" },
    };
    expect(isTraversableThreadItem(agentPrompt, "all")).toBe(true);
    expect(isTraversableThreadItem(agentPrompt, "user")).toBe(false);
    expect(isTraversableThreadItem(validRows[3], "assistant")).toBe(true);
    expect(isTraversableThreadItem(validRows[3], "user")).toBe(false);
  });
});

describe("ThreadTraversalState & deriveThreadTraversalControls", () => {
  it("preserves pre-visit lastReadTarget even when a working thread auto-opens at end", () => {
    const t1 = Date.parse("2026-12-29T15:00:00.000Z");
    const t2 = Date.parse("2026-12-29T15:05:00.000Z");
    const t3 = Date.parse("2026-12-29T15:10:00.000Z");
    const t4 = Date.parse("2026-12-29T15:15:00.000Z");

    const items = [item("m1", t1), item("m2", t2), item("m3", t3), item("m4", t4)];

    let state = createInitialThreadTraversalState({
      preVisitLastVisitedAt: "2026-12-29T15:06:00.000Z",
      savedScrollPosition: null,
      initialLatestActivityMs: t4,
    });
    // ThreadVisitTracker immediately advances shell.lastVisitedAt and thread opens at end:
    state = transitionThreadTraversalState(state, {
      type: "syncViewport",
      isAtEnd: true,
      latestActivityMs: t4,
      visibleItemIds: new Set(["m4"]),
    });

    const controls = deriveThreadTraversalControls({
      state,
      traversableItems: items,
      visibleItemIds: new Set(["m4"]),
      isAtStart: false,
      isAtEnd: true,
      contentOverflowsViewport: true,
      hasMoreHistory: false,
    });

    expect(controls.lastReadTarget).toEqual({
      kind: "item",
      itemId: "m2",
      from: 0,
    });
    expect(controls.showStepButtons).toBe(true);
    expect(controls.canStepPrevious).toBe(true);
    expect(controls.canStepNext).toBe(false);
    expect(controls.trailingAction).toBeNull();
  });

  it("preserves pre-visit non-end savedScrollPosition anchor when working/needs-action auto-opens at end", () => {
    const t1 = 1_000;
    const t2 = 2_000;
    const items = [item("m1", t1), item("m2", t2)];
    const state = createInitialThreadTraversalState({
      preVisitLastVisitedAt: "1970-01-01T00:00:03.000Z",
      savedScrollPosition: {
        environmentId: ENV_ID,
        threadId: THREAD_ID,
        atEnd: false,
        itemId: "m1",
        from: 0.42,
        updatedAt: 1_500,
      },
    });

    const controls = deriveThreadTraversalControls({
      state,
      traversableItems: items,
      visibleItemIds: new Set(["m2"]),
      isAtStart: false,
      isAtEnd: true,
      contentOverflowsViewport: true,
      hasMoreHistory: false,
    });

    expect(controls.lastReadTarget).toEqual({
      kind: "item",
      itemId: "m1",
      from: 0.42,
    });
  });

  it("emits before-loaded-history when all loaded messages are newer than unreadWatermarkMs and hasMoreHistory is true", () => {
    const watermarkIso = "2026-12-29T12:00:00.000Z";
    const watermarkMs = Date.parse(watermarkIso);
    let state = createInitialThreadTraversalState({
      preVisitLastVisitedAt: watermarkIso,
    });

    const recentPage = [item("m10", watermarkMs + 60_000), item("m11", watermarkMs + 120_000)];

    const beforePaging = deriveThreadTraversalControls({
      state,
      traversableItems: recentPage,
      visibleItemIds: new Set(["m11"]),
      isAtStart: false,
      isAtEnd: true,
      contentOverflowsViewport: true,
      hasMoreHistory: true,
    });

    expect(beforePaging.lastReadTarget).toEqual({
      kind: "before-loaded-history",
      watermarkMs,
    });

    // Tapping Last read records origin ("end") and marks pagination pending:
    state = transitionThreadTraversalState(state, {
      type: "willJumpToLastRead",
      currentAnchor: null,
      isAtEnd: true,
      requiresPagination: true,
    });
    expect(state.pendingLastReadPagination).toBe(true);
    expect(state.originAnchor).toEqual({ kind: "end" });

    // Earlier history page loads boundary message m9 <= watermarkMs:
    const withEarlierPage = [
      item("m8", watermarkMs - 30_000),
      item("m9", watermarkMs - 1_000),
      ...recentPage,
    ];
    expect(
      resolveRawThreadLastReadTarget({
        state,
        traversableItems: withEarlierPage,
        hasMoreHistory: true,
      }),
    ).toEqual({
      kind: "item",
      itemId: "m9",
      from: 0,
    });
  });

  it("refreshes unreadWatermarkMs on window refocus and on new messages arriving while detached", () => {
    const items = [item("m1", 1_000), item("m2", 2_000)];
    let state = createInitialThreadTraversalState({
      preVisitLastVisitedAt: "1970-01-01T00:00:02.000Z",
      initialLatestActivityMs: 2_000,
    });

    // Caught up at end: no unread gap initially
    expect(
      deriveThreadTraversalControls({
        state,
        traversableItems: items,
        visibleItemIds: new Set(["m2"]),
        isAtStart: false,
        isAtEnd: true,
        contentOverflowsViewport: true,
        hasMoreHistory: false,
      }).lastReadTarget,
    ).toBeNull();

    // Window blurs -> background arrival m3 (3_000) & m4 (4_000) -> window refocuses:
    state = transitionThreadTraversalState(state, {
      type: "syncViewport",
      isAtEnd: true,
      latestActivityMs: 2_000,
      viewing: false,
    });
    state = transitionThreadTraversalState(state, {
      type: "syncViewport",
      isAtEnd: true,
      latestActivityMs: 4_000,
      viewing: true,
    });

    const afterRefocusItems = [...items, item("m3", 3_000), item("m4", 4_000)];
    expect(
      deriveThreadTraversalControls({
        state,
        traversableItems: afterRefocusItems,
        visibleItemIds: new Set(["m4"]),
        isAtStart: false,
        isAtEnd: true,
        contentOverflowsViewport: true,
        hasMoreHistory: false,
      }).lastReadTarget,
    ).toEqual({ kind: "item", itemId: "m2", from: 0 });

    // User sends message -> clears watermark, then views end at m5 (5_000), scrolls up to m1, and m6/m7 arrive:
    state = transitionThreadTraversalState(state, { type: "userSentMessage" });
    state = transitionThreadTraversalState(state, {
      type: "syncViewport",
      isAtEnd: true,
      latestActivityMs: 5_000,
    });
    // Detached at m1 when m6 (6_000) and m7 (7_000) arrive:
    state = transitionThreadTraversalState(state, {
      type: "syncViewport",
      isAtEnd: false,
      latestActivityMs: 6_000,
    });
    state = transitionThreadTraversalState(state, {
      type: "syncViewport",
      isAtEnd: false,
      latestActivityMs: 7_000,
    });

    const detachedItems = [
      ...afterRefocusItems,
      item("m5", 5_000),
      item("m6", 6_000),
      item("m7", 7_000),
    ];
    expect(
      deriveThreadTraversalControls({
        state,
        traversableItems: detachedItems,
        visibleItemIds: new Set(["m1"]),
        isAtStart: true,
        isAtEnd: false,
        contentOverflowsViewport: true,
        hasMoreHistory: false,
      }).lastReadTarget,
    ).toEqual({ kind: "item", itemId: "m5", from: 0 });
  });

  it("captures originAnchor before jump-to-end, morphs trailing slot at bottom, supports cd - swap, and clears on manual scroll back or user send", () => {
    const items = [item("m1", 1_000), item("m2", 2_000), item("m3", 3_000), item("m4", 4_000)];
    let state = createInitialThreadTraversalState({
      preVisitLastVisitedAt: "1970-01-01T00:00:02.000Z", // m2 is lastRead
    });

    // Reading mid-thread at m2 (from: 0.35), user taps Scroll to end:
    state = transitionThreadTraversalState(state, {
      type: "willJumpToEnd",
      currentAnchor: { itemId: "m2", from: 0.35 },
      isAtEnd: false,
    });

    // Landed at bottom (m4 visible): trailing slot morphs to return-to-origin (m2, from: 0.35),
    // AND lastReadTarget (also m2) deduplicates to null so two buttons never point to m2!
    const atBottom = deriveThreadTraversalControls({
      state,
      traversableItems: items,
      visibleItemIds: new Set(["m4"]),
      isAtStart: false,
      isAtEnd: true,
      contentOverflowsViewport: true,
      hasMoreHistory: false,
    });
    expect(atBottom.trailingAction).toBe("return-to-origin");
    expect(atBottom.returnToOriginTarget).toEqual({
      kind: "item",
      itemId: "m2",
      from: 0.35,
    });
    expect(atBottom.lastReadTarget).toBeNull();

    // Small nudge near the bottom (m3/m4 visible, m2 still offscreen) preserves originAnchor:
    state = transitionThreadTraversalState(state, {
      type: "userScrolled",
      visibleItemIds: new Set(["m3", "m4"]),
      isAtEnd: false,
    });
    expect(state.originAnchor).toEqual({ kind: "item", itemId: "m2", from: 0.35 });

    // Bouncing mid-thread <-> mid-thread (cd - swap): currently at m3 (from: 0.1), return to m2:
    state = transitionThreadTraversalState(state, {
      type: "willReturnToOrigin",
      currentAnchor: { itemId: "m3", from: 0.1 },
      isAtEnd: false,
    });
    expect(state.originAnchor).toEqual({ kind: "item", itemId: "m3", from: 0.1 });

    // Manual scroll back onto originAnchor (m3) clears originAnchor:
    state = transitionThreadTraversalState(state, {
      type: "userScrolled",
      visibleItemIds: new Set(["m3"]),
      isAtEnd: false,
    });
    expect(state.originAnchor).toBeNull();

    // Jump to end from m1, then send a message -> clears originAnchor:
    state = transitionThreadTraversalState(state, {
      type: "willJumpToEnd",
      currentAnchor: { itemId: "m1", from: 0.2 },
      isAtEnd: false,
    });
    expect(state.originAnchor).toEqual({ kind: "item", itemId: "m1", from: 0.2 });
    state = transitionThreadTraversalState(state, { type: "userSentMessage" });
    expect(state.originAnchor).toBeNull();
  });

  it("enforces zero-clutter 0 buttons on short 1-screen chats and hides lastReadTarget when visible", () => {
    const items = [item("m1", 1_000), item("m2", 2_000)];
    const state = createInitialThreadTraversalState({
      preVisitLastVisitedAt: "1970-01-01T00:00:01.000Z",
    });

    const singleScreen = deriveThreadTraversalControls({
      state,
      traversableItems: items,
      visibleItemIds: new Set(["m1", "m2"]),
      isAtStart: true,
      isAtEnd: true,
      contentOverflowsViewport: false,
      hasMoreHistory: false,
    });
    expect(singleScreen.showStepButtons).toBe(false);
    expect(singleScreen.lastReadTarget).toBeNull();
    expect(singleScreen.trailingAction).toBeNull();

    // Scrollable chat where m1 (lastRead) is currently visible on screen -> hides lastReadTarget:
    const visibleOnScrollable = deriveThreadTraversalControls({
      state,
      traversableItems: [...items, item("m3", 3_000)],
      visibleItemIds: new Set(["m1", "m2"]),
      isAtStart: true,
      isAtEnd: false,
      contentOverflowsViewport: true,
      hasMoreHistory: false,
    });
    expect(visibleOnScrollable.showStepButtons).toBe(true);
    expect(visibleOnScrollable.lastReadTarget).toBeNull();
    expect(visibleOnScrollable.trailingAction).toBe("scroll-to-end");
  });
});
