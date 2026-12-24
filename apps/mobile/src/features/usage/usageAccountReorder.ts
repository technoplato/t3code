import * as Haptics from "expo-haptics";
import { createContext, use } from "react";
import { Platform, type ScrollView } from "react-native";
import { usePanGesture } from "react-native-gesture-handler";
import {
  type AnimatedRef,
  measure,
  ReduceMotion,
  runOnJS,
  scrollTo,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useFrameCallback,
  useScrollOffset,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ScreenScrollViewBottomInset } from "../../components/ui/ScreenScrollView";

const TIMING = { duration: 160, reduceMotion: ReduceMotion.System } as const;

/**
 * One drag across a row or column of equal slots. It lives on the UI thread, so a drag renders
 * nothing in React until the drop. Remount the slots on a drop (a new `key`) so the new order
 * and the cleared offsets land in one frame.
 */
export interface SlotDrag {
  /** Index of the lifted slot, or -1 at rest. */
  readonly active: SharedValue<number>;
  readonly translation: SharedValue<number>;
}

export interface Slot {
  readonly index: number;
  readonly count: number;
  /** Distance between two neighbouring slots, gap included. Zero until measured. */
  readonly pitch: number;
  readonly axis: "x" | "y";
}

export function useSlotDrag(): SlotDrag {
  const active = useSharedValue(-1);
  const translation = useSharedValue(0);
  return { active, translation };
}

function clamp(value: number, low: number, high: number) {
  "worklet";
  return Math.min(high, Math.max(low, value));
}

function dropIndex(from: number, translation: number, slot: Pick<Slot, "count" | "pitch">) {
  "worklet";
  return clamp(from + Math.round(translation / slot.pitch), 0, slot.count - 1);
}

const liftHaptic = () => void Haptics.selectionAsync();
const SIDEWAYS_ACTIVE_OFFSET_X: [number, number] = [-10, 10];
const SIDEWAYS_FAIL_OFFSET_Y: [number, number] = [-12, 12];

/**
 * The pan that lifts a slot. A horizontal slot waits for sideways travel so taps and vertical
 * scrolling pass through; a vertical one belongs on a drag handle and lifts on touch.
 */
export function useSlotGesture(
  drag: SlotDrag,
  slot: Slot,
  onDrop: (from: number, to: number) => void,
) {
  const { index, count, pitch, axis } = slot;
  const { active, translation } = drag;
  const engaged = useSharedValue(false);
  return usePanGesture({
    enabled: count > 1 && pitch > 0,
    // Named one by one: the worklets Babel plugin rejects a spread in a gesture's options.
    activeOffsetX: axis === "x" ? SIDEWAYS_ACTIVE_OFFSET_X : undefined,
    failOffsetY: axis === "x" ? SIDEWAYS_FAIL_OFFSET_Y : undefined,
    minDistance: axis === "x" ? undefined : 0,
    onActivate: () => {
      // Another slot is still lifted or settling.
      if (active.value !== -1) return;
      engaged.set(true);
      translation.set(0);
      active.set(index);
      runOnJS(liftHaptic)();
    },
    onUpdate: (event) => {
      if (!engaged.value) return;
      translation.set(
        clamp(
          axis === "x" ? event.translationX : event.translationY,
          -index * pitch,
          (count - 1 - index) * pitch,
        ),
      );
    },
    onDeactivate: (event) => {
      if (!engaged.value) return;
      engaged.set(false);
      const to = event.canceled ? index : dropIndex(index, translation.value, { count, pitch });
      // Settle into the slot first: the drop then swaps offsets for layout with nothing moving.
      translation.set(
        withTiming((to - index) * pitch, TIMING, (finished) => {
          if (!finished) return;
          if (to === index) active.set(-1);
          else runOnJS(onDrop)(index, to);
        }),
      );
    },
  });
}

/** Follows the finger while lifted; otherwise slides one slot aside to open the drop gap. */
export function useSlotStyle(drag: SlotDrag, slot: Slot) {
  const { index, count, pitch, axis } = slot;
  const { active, translation } = drag;
  const shift = useSharedValue(0);
  useAnimatedReaction(
    () => {
      const from = active.value;
      if (from === -1 || from === index || pitch <= 0) return 0;
      const to = dropIndex(from, translation.value, { count, pitch });
      if (from < to && index > from && index <= to) return -pitch;
      if (from > to && index < from && index >= to) return pitch;
      return 0;
    },
    (next, previous) => {
      if (next !== previous) shift.set(withTiming(next, TIMING));
    },
  );
  return useAnimatedStyle(() => {
    const lifted = active.value === index;
    const offset = lifted ? translation.value : shift.value;
    return {
      transform: [axis === "x" ? { translateX: offset } : { translateY: offset }],
      zIndex: lifted ? 1 : 0,
      opacity: lifted ? 0.85 : 1,
    };
  });
}

/** The screen's scroll view, so a drag held near its top or bottom edge scrolls it. */
export interface DragScroll {
  readonly view: AnimatedRef<ScrollView>;
  readonly offset: SharedValue<number>;
  readonly contentHeight: SharedValue<number>;
}

export const DragScrollContext = createContext<DragScroll | null>(null);

/** The scroll view takes `view` as its ref, reports its content height, and sets `scrollToOverflowEnabled`. */
export function useDragScroll(view: AnimatedRef<ScrollView>): DragScroll {
  const offset = useScrollOffset(view);
  const contentHeight = useSharedValue(0);
  return { view, offset, contentHeight };
}

/** The edge zone is a share of the viewport, so it clears a bar floating over the list's end. */
const SCROLL_EDGE_SHARE = 0.14;
const SCROLL_EDGE_MIN = 72;
const SCROLL_EDGE_MAX = 132;
const SCROLL_MAX_SPEED = 900;
/** A resting offset further above the content than this is a pull to refresh, not the header. */
const MAX_HEADER_BELOW_INSET = 120;

/**
 * Vertical drag across variable-height slots (provider cards and provider sections).
 * Cumulative capped step thresholds keep tall sections responsive without flicker,
 * while settle/shift offsets use exact measured heights so drops land with zero jump.
 */
export interface VariableSlotDrag {
  readonly active: SharedValue<number>;
  readonly translation: SharedValue<number>;
  readonly heights: SharedValue<number[]>;
  readonly gap: number;
  readonly maxStep: number;
  /** The finger's travel since the lift, and where it is on screen. */
  readonly finger: SharedValue<number>;
  readonly pointerY: SharedValue<number>;
  readonly held: SharedValue<boolean>;
  readonly target: SharedValue<number>;
  /** The scroll offset at the lift: scrolling since then moves the lifted slot with the finger. */
  readonly startOffset: SharedValue<number>;
  /** The header's cover over the scroll view, learned from a list resting at its top. */
  readonly headerInset: SharedValue<number>;
  /** Points a header covers at the top of the scroll view, at least. */
  readonly insetTop: number;
  /** The scroll view's bottom content inset, which a floating bar covers. */
  readonly insetBottom: number;
  readonly scroll: DragScroll | null;
  readonly setScrolling: (active: boolean) => void;
}

function stepThreshold(height: number, maxStep: number) {
  "worklet";
  return Math.min(Math.max(height * 0.5, 24), maxStep);
}

function variableDropIndex(
  from: number,
  translation: number,
  heights: readonly number[],
  count: number,
  maxStep: number,
): number {
  "worklet";
  if (from < 0 || from >= count) return from;
  if (translation > 0) {
    let accumulated = 0;
    let target = from;
    for (let i = from + 1; i < count; i += 1) {
      const h = heights[i] ?? 0;
      if (h <= 0) break;
      accumulated += stepThreshold(h, maxStep);
      if (translation >= accumulated) target = i;
      else break;
    }
    return target;
  }
  if (translation < 0) {
    let accumulated = 0;
    let target = from;
    for (let i = from - 1; i >= 0; i -= 1) {
      const h = heights[i] ?? 0;
      if (h <= 0) break;
      accumulated += stepThreshold(h, maxStep);
      if (-translation >= accumulated) target = i;
      else break;
    }
    return target;
  }
  return from;
}

function variableSettleOffset(
  from: number,
  to: number,
  heights: readonly number[],
  gap: number,
): number {
  "worklet";
  if (to > from) {
    let total = 0;
    for (let i = from + 1; i <= to; i += 1) {
      total += (heights[i] ?? 0) + gap;
    }
    return total;
  }
  if (to < from) {
    let total = 0;
    for (let i = to; i < from; i += 1) {
      total += (heights[i] ?? 0) + gap;
    }
    return -total;
  }
  return 0;
}

/** Places the lifted slot under the finger, counting what the list scrolled since the lift. */
function followFinger(drag: Omit<VariableSlotDrag, "setScrolling">, count: number) {
  "worklet";
  const from = drag.active.value;
  if (from === -1) return;
  const list = drag.heights.value;
  const scrolled = drag.scroll ? drag.scroll.offset.value - drag.startOffset.value : 0;
  const next = clamp(
    drag.finger.value + scrolled,
    variableSettleOffset(from, 0, list, drag.gap),
    variableSettleOffset(from, count - 1, list, drag.gap),
  );
  drag.translation.set(next);
  const target = variableDropIndex(from, next, list, count, drag.maxStep);
  if (target !== drag.target.value) {
    drag.target.set(target);
    runOnJS(liftHaptic)();
  }
}

export function useVariableSlotDrag(count: number, gap: number, maxStep: number): VariableSlotDrag {
  const scroll = use(DragScrollContext);
  const insetTop = useSafeAreaInsets().top;
  const screenInsetBottom = use(ScreenScrollViewBottomInset);
  const insetBottom = Platform.OS === "ios" ? screenInsetBottom : 0;
  const active = useSharedValue(-1);
  const translation = useSharedValue(0);
  const heights = useSharedValue<number[]>(Array.from({ length: count }, () => 0));
  const finger = useSharedValue(0);
  const pointerY = useSharedValue(0);
  const held = useSharedValue(false);
  const target = useSharedValue(-1);
  const startOffset = useSharedValue(0);
  const headerInset = useSharedValue(0);
  const drag = {
    active,
    translation,
    heights,
    gap,
    maxStep,
    finger,
    pointerY,
    held,
    target,
    startOffset,
    headerInset,
    insetTop,
    insetBottom,
    scroll,
  };
  // Runs only while a slot is held, so an idle screen draws no frames for it.
  const frame = useFrameCallback((info) => {
    if (!scroll || !held.value) return;
    const view = measure(scroll.view);
    if (view === null) return;
    const top = view.pageY + Math.max(insetTop, headerInset.value);
    const bottom = view.pageY + view.height - insetBottom;
    const y = pointerY.value;
    const edge = clamp(view.height * SCROLL_EDGE_SHARE, SCROLL_EDGE_MIN, SCROLL_EDGE_MAX);
    // Full speed from halfway into the zone.
    const speed =
      y < top + edge
        ? -Math.min(1, ((top + edge - y) * 2) / edge)
        : y > bottom - edge
          ? Math.min(1, ((y - bottom + edge) * 2) / edge)
          : 0;
    if (speed !== 0) {
      const current = scroll.offset.value;
      // The same limits the scroll view keeps, with the header's inset it does not report.
      const lowest = Math.min(current, -headerInset.value);
      const highest = Math.max(current, scroll.contentHeight.value - view.height + insetBottom);
      const elapsed = Math.min(info.timeSincePreviousFrame ?? 16, 32);
      const next = clamp(current + (speed * SCROLL_MAX_SPEED * elapsed) / 1000, lowest, highest);
      if (next !== current) scrollTo(scroll.view, 0, next, false);
    }
    followFinger(drag, count);
  }, false);
  return { ...drag, setScrolling: frame.setActive };
}

export function useVariableSlotGesture(
  drag: VariableSlotDrag,
  index: number,
  count: number,
  onDrop: (from: number, to: number) => void,
) {
  const { active, translation, heights, gap, maxStep, scroll, setScrolling } = drag;
  const engaged = useSharedValue(false);
  return usePanGesture({
    enabled: count > 1,
    minDistance: 0,
    onActivate: (event) => {
      if (active.value !== -1) return;
      engaged.set(true);
      drag.target.set(index);
      drag.finger.set(0);
      drag.pointerY.set(event.absoluteY);
      translation.set(0);
      active.set(index);
      if (scroll) {
        const offset = scroll.offset.value;
        drag.startOffset.set(offset);
        if (-offset > drag.headerInset.value && -offset <= drag.insetTop + MAX_HEADER_BELOW_INSET)
          drag.headerInset.set(-offset);
        drag.held.set(true);
        runOnJS(setScrolling)(true);
      }
      runOnJS(liftHaptic)();
    },
    onUpdate: (event) => {
      if (!engaged.value) return;
      drag.finger.set(event.translationY);
      drag.pointerY.set(event.absoluteY);
      followFinger(drag, count);
    },
    onDeactivate: (event) => {
      if (!engaged.value) return;
      engaged.set(false);
      if (scroll) {
        drag.held.set(false);
        runOnJS(setScrolling)(false);
      }
      const list = heights.value;
      const to = event.canceled
        ? index
        : variableDropIndex(index, translation.value, list, count, maxStep);
      const targetOffset = variableSettleOffset(index, to, list, gap);
      translation.set(
        withTiming(targetOffset, TIMING, (finished) => {
          if (!finished) return;
          if (to === index) active.set(-1);
          else runOnJS(onDrop)(index, to);
        }),
      );
    },
  });
}

export function useVariableSlotStyle(drag: VariableSlotDrag, index: number, count: number) {
  const { active, translation, heights, gap, maxStep } = drag;
  const shift = useSharedValue(0);
  useAnimatedReaction(
    () => {
      const from = active.value;
      if (from === -1 || from === index) return 0;
      const list = heights.value;
      const draggedHeight = list[from] ?? 0;
      if (draggedHeight <= 0) return 0;
      const to = variableDropIndex(from, translation.value, list, count, maxStep);
      const stride = draggedHeight + gap;
      if (from < to && index > from && index <= to) return -stride;
      if (from > to && index < from && index >= to) return stride;
      return 0;
    },
    (next, previous) => {
      if (next !== previous) shift.set(withTiming(next, TIMING));
    },
  );
  return useAnimatedStyle(() => {
    const lifted = active.value === index;
    const offset = lifted ? translation.value : shift.value;
    return {
      transform: [{ translateY: offset }],
      zIndex: lifted ? 2 : 0,
      opacity: lifted ? 0.92 : 1,
    };
  });
}

export function reportVariableSlotHeight(
  drag: VariableSlotDrag,
  index: number,
  height: number,
): void {
  // Sibling layouts arrive together: a read then a write from here would each overwrite the last.
  drag.heights.modify((list) => {
    "worklet";
    if (Math.abs((list[index] ?? 0) - height) <= 0.5) return list;
    const next = [...list];
    next[index] = height;
    return next;
  });
}
