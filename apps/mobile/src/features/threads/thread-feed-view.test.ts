import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";

import { describe, expect, it } from "vite-plus/test";

import {
  readThreadFeedView,
  runGuardedMetricsPass,
  runGuardedReadyPass,
  threadFeedEntryMatchesJumpId,
  threadFeedViewItem,
} from "./thread-feed-view";

const require = NodeModule.createRequire(import.meta.url);

interface PatchedLegendListHandle {
  readonly anchorVisibleContent: (options?: {
    readonly key?: string;
    readonly hold?: boolean;
  }) => { readonly key: string; readonly offset: number } | undefined;
  readonly clearCaches: (options?: { readonly mode?: "sizes" | "full" }) => void;
  readonly getState: () => {
    readonly contentLength: number;
    readonly data: ReadonlyArray<unknown>;
    readonly end: number;
    readonly indexByKey: (key: string) => number | undefined;
    readonly listen: (signal: string, cb: (value: unknown) => void) => () => void;
    readonly peekSizeAtIndex: (index: number) => number | undefined;
    readonly positionAtIndex: (index: number) => number | undefined;
    readonly scrollLength: number;
    readonly sizeAtIndex: (index: number) => number | undefined;
    readonly sizes: Map<string, number>;
    readonly start: number;
  };
}

interface PatchedLegendListInternals {
  readonly createImperativeHandle: (ctx: PatchedListContext) => PatchedLegendListHandle;
  readonly setSize: (
    ctx: PatchedListContext,
    itemKey: string,
    size: number,
    notifyTotalSize?: boolean,
  ) => void;
  readonly updateItemPositions: (ctx: PatchedListContext, dataChanged: boolean) => void;
  readonly updateOneItemSize: (
    ctx: PatchedListContext,
    itemKey: string,
    sizeObj: { readonly width: number; readonly height: number },
  ) => number;
}

interface PatchedListContext {
  readonly containerLayoutTriggers: Map<number, () => void>;
  readonly listeners: Map<string, Set<(value: unknown) => void>>;
  readonly positionListeners: Map<string, Set<(value: number) => void>>;
  scrollAxisGap: number;
  readonly state: {
    averageSizes: Record<string, { avg: number; num: number }>;
    columns: number[];
    columnSpans: number[];
    containerItemGenerations: Record<number, number>;
    containerItemMetadata: Map<number, Record<string, unknown>>;
    didContainersLayout: boolean;
    didFinishInitialScroll: boolean;
    endBuffered: number;
    endNoBuffer: number;
    fixedItemSizeKeys?: Set<string>;
    freshDataTransitionEpoch: number;
    handledFreshDataTransitionEpoch: number;
    idCache: string[];
    indexByKey: Map<string, number>;
    lastScrollDelta: number;
    positions: number[];
    positionRecalculationStartIndex?: number;
    positionsAreCurrent: boolean;
    pendingTotalSize?: number;
    props: {
      alignItemsAtEndPaddingEnabled?: boolean;
      alwaysRenderIndicesArr: number[];
      data: ReadonlyArray<unknown>;
      dataKey: string;
      estimatedItemSize: number;
      getFixedItemSize?: (item: unknown, index: number, itemType: string) => number | undefined;
      getItemType?: (item: unknown, index: number) => string;
      horizontal?: boolean;
      keyExtractor: (item: { readonly id: string }) => string;
    };
    queuedInitialLayout: boolean;
    refScroller: { readonly current: Record<string, never> };
    scheduledWork: {
      readonly cancel: () => void;
      readonly frame: () => void;
      readonly has: () => boolean;
      readonly microtask: (fn: () => void) => void;
      readonly timeout: () => void;
    };
    scroll: number;
    scrollAdjustHandler: { readonly getAdjust: () => number };
    scrollForNextCalculateItemsInView?: number;
    scrollHistory: Array<{ readonly scroll: number; readonly time: number }>;
    scrollingTo?: undefined;
    scrollLength: number;
    sizes: Map<string, number>;
    sizesKnown: Map<string, number>;
    startBuffered: number;
    startNoBuffer: number;
    totalSize: number;
    triggerCalculateItemsInView?: () => void;
    visibleContentAnchor?: {
      readonly key: string;
      readonly offset: number;
      readonly sizeOnly?: boolean;
    };
  };
  readonly values: Map<string, unknown>;
  readonly viewRefs: Map<number, { readonly current: null }>;
}

function loadPatchedLegendList(): PatchedLegendListInternals {
  const entryPath = require.resolve("@legendapp/list/react-native");
  const bundlePath = NodePath.join(NodePath.dirname(entryPath), "react-native.js");
  const source = `${NodeFS.readFileSync(bundlePath, "utf8")}\nmodule.exports.internals = { createImperativeHandle, setSize, updateItemPositions, updateOneItemSize };`;
  const inert: object = new Proxy(function () {}, {
    get: (_target, key) => (key === Symbol.toPrimitive ? () => "" : inert),
    apply: () => inert,
    construct: () => inert,
  });
  const withInertFallback = (target: object) =>
    new Proxy(target, {
      get: (object, key) => (key in object ? Reflect.get(object, key) : inert),
    });
  const reactNative = withInertFallback({ Platform: withInertFallback({ OS: "ios" }) });
  const mod = { exports: {} as { internals?: PatchedLegendListInternals } };
  NodeVM.compileFunction(source, ["exports", "require", "module"], { filename: bundlePath })(
    mod.exports,
    (id: string) => (id === "react-native" ? reactNative : inert),
    mod,
  );
  if (!mod.exports.internals) {
    throw new Error(`patched LegendList internals missing in ${bundlePath}`);
  }
  return mod.exports.internals;
}

const patchedLegendList = loadPatchedLegendList();

function createPatchedListHarness<T extends { readonly id: string }>(input: {
  readonly rows: ReadonlyArray<T>;
  readonly estimatedItemSize: number;
  readonly scrollLength: number;
  readonly scrollAxisGap?: number;
  readonly getFixedItemSize?: (item: T, index: number, itemType: string) => number | undefined;
  readonly getItemType?: (item: T, index: number) => string;
}) {
  const ctx: PatchedListContext = {
    containerLayoutTriggers: new Map(),
    listeners: new Map(),
    positionListeners: new Map(),
    scrollAxisGap: input.scrollAxisGap ?? 0,
    values: new Map<string, unknown>([
      ["alignItemsAtEndPadding", 0],
      ["footerSize", 0],
      ["headerSize", 0],
      ["isAtEnd", true],
      ["isAtStart", false],
      ["isFollowingEnd", true],
      ["numColumns", 1],
      ["numContainers", 0],
      ["scrollAdjustPending", 0],
      ["stylePaddingTop", 0],
      ["totalSize", 0],
    ]),
    viewRefs: new Map(),
    state: {
      averageSizes: {},
      columns: [],
      columnSpans: [],
      containerItemGenerations: {},
      containerItemMetadata: new Map(),
      didContainersLayout: true,
      didFinishInitialScroll: true,
      endBuffered: -1,
      endNoBuffer: -1,
      freshDataTransitionEpoch: 0,
      handledFreshDataTransitionEpoch: 0,
      idCache: [],
      indexByKey: new Map(),
      lastScrollDelta: 0,
      positions: [],
      positionsAreCurrent: false,
      props: {
        alwaysRenderIndicesArr: [],
        data: input.rows,
        dataKey: "test-thread",
        estimatedItemSize: input.estimatedItemSize,
        ...(input.getFixedItemSize
          ? {
              getFixedItemSize: (item, index, itemType) =>
                input.getFixedItemSize!(item as T, index, itemType),
            }
          : {}),
        ...(input.getItemType
          ? { getItemType: (item, index) => input.getItemType!(item as T, index) }
          : {}),
        keyExtractor: (item) => item.id,
      },
      queuedInitialLayout: true,
      refScroller: { current: {} },
      scheduledWork: {
        cancel: () => {},
        frame: () => {},
        has: () => false,
        microtask: (fn) => fn(),
        timeout: () => {},
      },
      scroll: 0,
      scrollAdjustHandler: { getAdjust: () => 0 },
      scrollHistory: [],
      scrollLength: input.scrollLength,
      sizes: new Map(),
      sizesKnown: new Map(),
      startBuffered: -1,
      startNoBuffer: -1,
      totalSize: 0,
    },
  };
  patchedLegendList.updateItemPositions(ctx, true);
  const list = patchedLegendList.createImperativeHandle(ctx);
  const syncVisibleWindow = (scroll: number) => {
    ctx.state.scroll = scroll;
    let first = -1;
    let last = -1;
    for (let index = 0; index < input.rows.length; index += 1) {
      const top = ctx.state.positions[index];
      const size = list.getState().peekSizeAtIndex(index);
      if (top === undefined || size === undefined) continue;
      const bottom = top + size - ctx.scrollAxisGap;
      if (bottom > scroll && top < scroll + input.scrollLength) {
        if (first < 0) first = index;
        last = index;
      }
    }
    ctx.state.startNoBuffer = first;
    ctx.state.endNoBuffer = last;
    ctx.state.startBuffered = first;
    ctx.state.endBuffered = last;
  };
  return { ctx, list, syncVisibleWindow };
}

type Row = Parameters<typeof threadFeedViewItem>[0];

const message = (id: string, role: "user" | "assistant") =>
  ({ type: "message", id, message: { id, role } }) as unknown as Row;
const tools = (id: string, ...activityIds: string[]) =>
  ({ type: "activity-group", id, activities: activityIds.map((id) => ({ id })) }) as unknown as Row;
const fold = (id: string) => ({ type: "run-fold", id }) as unknown as Row;

const NO_INSETS = { anchorTopInset: 0, bottomContentInset: 0 };

/**
 * A list laid out top to bottom from row heights, whose top edge is at row position
 * `viewportStart`. The list's raw scroll offset is left out: it counts a header and padding the
 * row positions do not.
 */
function feedList(input: {
  readonly rows: ReadonlyArray<readonly [Row, number]>;
  readonly viewportStart: number;
  readonly scrollLength: number;
  readonly placed?: boolean;
}) {
  const positions: number[] = [];
  let offset = 0;
  for (const [, height] of input.rows) {
    positions.push(offset);
    offset += height;
  }
  const top = input.viewportStart;
  const visible = input.rows.flatMap(([, height], index) =>
    positions[index]! + height > top && positions[index]! < top + input.scrollLength ? [index] : [],
  );
  const first = visible[0];
  const state = {
    data: input.rows.map(([row]) => row),
    start: first ?? -1,
    end: visible.at(-1) ?? -1,
    scrollLength: input.scrollLength,
    indexByKey: (key: string) => {
      const index = input.rows.findIndex(([row]) => row.id === key);
      return index < 0 ? undefined : index;
    },
    positionAtIndex: (index: number): number | undefined => positions[index],
    sizeAtIndex: (index: number) => input.rows[index]?.[1],
  };
  return {
    state,
    getState: () => state,
    anchorVisibleContent: () =>
      input.placed === false || first === undefined
        ? undefined
        : { key: input.rows[first]![0].id, offset: top - positions[first]! },
  };
}

describe("threadFeedViewItem", () => {
  it("names messages and tool groups, and skips chrome rows", () => {
    expect(threadFeedViewItem(message("message-1", "assistant"))).toEqual({
      id: "message-1",
      kind: "assistant",
    });
    expect(threadFeedViewItem(tools("group-1", "item-1", "item-2"))).toEqual({
      id: "item-1",
      kind: "tool",
    });
    expect(threadFeedViewItem(tools("group-empty"))).toBeNull();
    expect(threadFeedViewItem(fold("fold-1"))).toBeNull();
  });

  it("finds the row a link names by the same id it reports", () => {
    expect(threadFeedEntryMatchesJumpId(message("message-1", "assistant"), "message-1")).toBe(true);
    expect(threadFeedEntryMatchesJumpId(tools("group-1", "item-1", "item-2"), "item-1")).toBe(true);
    expect(threadFeedEntryMatchesJumpId(tools("group-1", "item-1", "item-2"), "group-1")).toBe(
      false,
    );
    expect(threadFeedEntryMatchesJumpId(fold("fold-1"), "fold-1")).toBe(false);
  });
});

describe("readThreadFeedView", () => {
  const rows = [
    [message("message-1", "user"), 200],
    [tools("group-1", "item-1"), 100],
    [fold("fold-1"), 50],
    [message("message-2", "assistant"), 2_000],
    [message("message-3", "user"), 150],
  ] as const;

  it("reports the rows in the viewport with the part of each that shows", () => {
    expect(
      readThreadFeedView(feedList({ rows, viewportStart: 100, scrollLength: 600 }), NO_INSETS)
        .items,
    ).toEqual([
      { id: "message-1", kind: "user", from: 0.5, to: 1 },
      { id: "item-1", kind: "tool", from: 0, to: 1 },
      { id: "message-2", kind: "assistant", from: 0, to: 0.18 },
    ]);
  });

  it("finds the middle of a reply longer than the screen", () => {
    expect(
      readThreadFeedView(feedList({ rows, viewportStart: 1_150, scrollLength: 600 }), NO_INSETS)
        .items,
    ).toEqual([{ id: "message-2", kind: "assistant", from: 0.4, to: 0.7 }]);
  });

  it("measures from under the bar to above the composer", () => {
    // The bar covers the list's top 100pt and the composer its bottom 190pt, so the person sees
    // row positions 200 to 510: none of message-1, and message-2 from its start.
    const list = feedList({ rows, viewportStart: 100, scrollLength: 600 });
    expect(
      readThreadFeedView(list, { anchorTopInset: 100, bottomContentInset: 190 }).items,
    ).toEqual([
      { id: "item-1", kind: "tool", from: 0, to: 1 },
      { id: "message-2", kind: "assistant", from: 0, to: 0.08 },
    ]);
    // A composer taller than the list leaves nothing in view, not a viewport turned inside out.
    expect(
      readThreadFeedView(list, { anchorTopInset: 100, bottomContentInset: 900 }).items,
    ).toEqual([]);
  });

  it("reports nothing before the list has placed its rows", () => {
    expect(readThreadFeedView(undefined, NO_INSETS).items).toEqual([]);
    expect(
      readThreadFeedView(feedList({ rows: [], viewportStart: 0, scrollLength: 600 }), NO_INSETS)
        .items,
    ).toEqual([]);
    expect(
      readThreadFeedView(
        feedList({ rows, viewportStart: 0, scrollLength: 600, placed: false }),
        NO_INSETS,
      ).items,
    ).toEqual([]);
    const unpositioned = feedList({ rows, viewportStart: 0, scrollLength: 600 });
    expect(
      readThreadFeedView(
        {
          ...unpositioned,
          getState: () => ({ ...unpositioned.state, positionAtIndex: () => undefined }),
        },
        NO_INSETS,
      ).items,
    ).toEqual([]);
  });

  it("handles 368 unmeasured variable-height Captain rows inside a totalSize listener with zero recursion or totalSize inflation", () => {
    const captainRows = Array.from({ length: 368 }, (_, index) =>
      message(`captain-msg-${index}`, index % 2 === 0 ? "user" : "assistant"),
    );
    const { ctx, list, syncVisibleWindow } = createPatchedListHarness({
      rows: captainRows,
      estimatedItemSize: 240,
      scrollLength: 874,
      getFixedItemSize: () => undefined,
      getItemType: (row) =>
        `message:${(row as { readonly message: { readonly role: string } }).message.role}`,
    });
    const insets = { anchorTopInset: 116, bottomContentInset: 142 };
    const initialTotalSize = 368 * 240;
    expect(ctx.state.totalSize).toBe(initialTotalSize);

    // Position the viewport at the end of the 368-row Captain conversation before any row has laid out.
    syncVisibleWindow(initialTotalSize - 874);
    expect(list.getState().sizeAtIndex(367)).toBeUndefined();

    // Pure read before sizesKnown is populated returns the visible tail rows (including index 367)
    // without mutating sizesKnown, sizes, or totalSize.
    ctx.state.sizes.clear();
    const initialView = readThreadFeedView(list, insets);
    expect(ctx.state.sizes.size).toBe(0);
    expect(ctx.state.sizesKnown.size).toBe(0);
    expect(ctx.state.totalSize).toBe(initialTotalSize);
    expect(initialView.items.map((item) => item.id)).toEqual([
      "captain-msg-364",
      "captain-msg-365",
      "captain-msg-366",
      "captain-msg-367",
    ]);

    // Restore initial placement estimates and subscribe a synchronous totalSize listener that calls
    // readThreadFeedView -> anchorVisibleContent({ hold: false }), reproducing the exact crash path.
    patchedLegendList.updateItemPositions(ctx, true);
    let activeDepth = 0;
    let maxDepth = 0;
    let listenerRuns = 0;
    let latestVisibleIds: string[] = [];
    const stop = list.getState().listen("totalSize", () => {
      activeDepth += 1;
      maxDepth = Math.max(maxDepth, activeDepth);
      listenerRuns += 1;
      try {
        latestVisibleIds = readThreadFeedView(list, insets).items.map((item) => item.id);
      } finally {
        activeDepth -= 1;
      }
    });

    // Simulate unmeasured cache miss during setSize (the exact condition where setSize previously
    // emitted totalSize before sizes.set and anchorVisibleContent re-entered setSize 4,957+ times).
    ctx.state.sizes.delete("captain-msg-364");
    ctx.state.sizes.delete("captain-msg-365");
    ctx.state.sizes.delete("captain-msg-366");
    ctx.state.sizes.delete("captain-msg-367");
    ctx.state.totalSize -= 4 * 240;
    ctx.values.set("totalSize", ctx.state.totalSize);
    patchedLegendList.setSize(ctx, "captain-msg-365", 240, true);
    expect(listenerRuns).toBe(1);
    expect(maxDepth).toBe(1);
    expect(ctx.state.sizes.has("captain-msg-364")).toBe(false);
    expect(ctx.state.totalSize).toBe(initialTotalSize - 3 * 240);

    // Restore remaining placement estimates, measure row 366 via updateOneItemSize (240 -> 184),
    // and verify exact totalSize with zero phantom +240px inflation.
    patchedLegendList.updateItemPositions(ctx, false);
    patchedLegendList.updateOneItemSize(ctx, "captain-msg-366", { width: 390, height: 184 });
    patchedLegendList.updateItemPositions(ctx, false);
    stop();

    expect(maxDepth).toBe(1);
    expect(listenerRuns).toBeGreaterThanOrEqual(2);
    expect(ctx.state.totalSize).toBe(367 * 240 + 184);
    expect(latestVisibleIds).toContain("captain-msg-367");
  });

  it("handles ThreadWorkGroupList totalSize -> anchorVisibleContent on expanded variable-height work-log rows with zero recursion", () => {
    const workRows = Array.from({ length: 24 }, (_, index) => ({
      id: `work-row-${index}`,
      expanded: index >= 18,
    }));
    const { ctx, list, syncVisibleWindow } = createPatchedListHarness({
      rows: workRows,
      estimatedItemSize: 36,
      scrollLength: 220,
      scrollAxisGap: 1,
      getFixedItemSize: (row) => (row.expanded ? undefined : 28),
    });
    syncVisibleWindow(ctx.state.positions[18]!);

    let activeDepth = 0;
    let maxDepth = 0;
    let listenerRuns = 0;
    let rememberedAnchor: { readonly key: string; readonly offset: number } | undefined;
    const stop = list.getState().listen("totalSize", () => {
      activeDepth += 1;
      maxDepth = Math.max(maxDepth, activeDepth);
      listenerRuns += 1;
      rememberedAnchor = list.anchorVisibleContent({ hold: false });
      activeDepth -= 1;
    });

    // Clear caches on geometry change and grow an expanded tool row while unmeasured siblings sit in view.
    list.clearCaches({ mode: "sizes" });
    ctx.state.sizes.delete("work-row-18");
    ctx.state.sizes.delete("work-row-19");
    ctx.state.totalSize -= 2 * 37;
    ctx.values.set("totalSize", ctx.state.totalSize);
    patchedLegendList.setSize(ctx, "work-row-19", 164, true);
    expect(listenerRuns).toBe(1);
    expect(maxDepth).toBe(1);
    expect(ctx.state.sizes.has("work-row-18")).toBe(false);
    patchedLegendList.updateItemPositions(ctx, false);
    stop();

    expect(maxDepth).toBe(1);
    expect(rememberedAnchor).toEqual({ key: "work-row-18", offset: 0 });
    expect(ctx.state.sizesKnown.has("work-row-19")).toBe(false);
    // 18 fixed rows * (28 + 1 gap) + 5 unmeasured expanded rows * (36 + 1 gap) + 1 grown row (164)
    expect(ctx.state.totalSize).toBe(18 * 29 + 5 * 37 + 164);
  });

  it("ignores non-finite row heights in readThreadFeedView", () => {
    const base = feedList({ rows, viewportStart: 100, scrollLength: 600 });
    expect(
      readThreadFeedView(
        {
          ...base,
          getState: () => ({
            ...base.state,
            sizeAtIndex: (index) =>
              index === 1 ? Number.POSITIVE_INFINITY : base.state.sizeAtIndex(index),
          }),
        },
        NO_INSETS,
      ).items.map((item) => item.id),
    ).toEqual(["message-1", "message-2"]);
  });
});

describe("re-entrancy guards", () => {
  it("runGuardedReadyPass releases the lock on throw and bounds synchronous re-entry to one coalesced trailing pass at depth 1", () => {
    const guard: { active: boolean; pendingReady: boolean | null } = {
      active: false,
      pendingReady: null,
    };
    expect(() =>
      runGuardedReadyPass(guard, false, () => {
        runGuardedReadyPass(guard, true, () => {});
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(guard).toEqual({ active: false, pendingReady: null });

    const seenReady: boolean[] = [];
    let activeDepth = 0;
    let maxDepth = 0;
    const trigger = (ready: boolean) =>
      runGuardedReadyPass(guard, ready, (effectiveReady) => {
        activeDepth += 1;
        maxDepth = Math.max(maxDepth, activeDepth);
        seenReady.push(effectiveReady);
        if (seenReady.length === 1) {
          // Two nested synchronous signals: false then true coalesce to true.
          trigger(false);
          trigger(true);
        } else {
          // A nested signal inside the trailing pass itself must NOT cause a 3rd unbounded pass.
          trigger(false);
        }
        activeDepth -= 1;
      });

    trigger(false);
    expect(seenReady).toEqual([false, true]);
    expect(maxDepth).toBe(1);
    expect(guard).toEqual({ active: false, pendingReady: null });
  });

  it("runGuardedMetricsPass releases the lock on throw and bounds synchronous re-entry to one trailing pass at depth 1", () => {
    const guard = { active: false, dirty: false };
    expect(() =>
      runGuardedMetricsPass(guard, () => {
        runGuardedMetricsPass(guard, () => {});
        throw new Error("metrics failure");
      }),
    ).toThrow("metrics failure");
    expect(guard).toEqual({ active: false, dirty: false });

    let runs = 0;
    let activeDepth = 0;
    let maxDepth = 0;
    const trigger = () =>
      runGuardedMetricsPass(guard, () => {
        activeDepth += 1;
        maxDepth = Math.max(maxDepth, activeDepth);
        runs += 1;
        // Re-trigger synchronously on every pass (including the trailing pass) to verify the 1-pass bound.
        trigger();
        trigger();
        activeDepth -= 1;
      });

    trigger();
    expect(runs).toBe(2);
    expect(maxDepth).toBe(1);
    expect(guard).toEqual({ active: false, dirty: false });
  });
});
