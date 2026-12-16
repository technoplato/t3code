import type { ChatListStepOutcome } from "@t3tools/shared/chatList";

import type {
  ThreadMessageStepDirection,
  ThreadMessageStepFilter,
  ThreadMessageStepRequest,
} from "./thread-message-step";

// A finger within this vertical distance of where it pressed holds the calm 2-second base pace.
const VERTICAL_DEADZONE_PT = 16;
// Horizontal drag past enter switches role filter; hysteresis prevents chatter near the boundary.
const HORIZONTAL_FILTER_ENTER_PT = 36;
const HORIZONTAL_FILTER_EXIT_PT = 22;
// A second press on the same arrow this soon after the first is a double tap.
const DOUBLE_TAP_WINDOW_MS = 300;
// How long a press rests before it officially engages as a hold.
const HOLD_DELAY_MS = 450;
const DOUBLE_TAP_HOLD_DELAY_MS = 220;
// Row ticks closer together than this blur into one buzz.
const SELECTION_MIN_GAP_MS = 55;

// Calm human-detectable periodicity: 2.0s at the base, scaling smoothly down to 350ms on full vertical drag.
const HOLD_PACE = { base: 2000, min: 350, range: 260 } as const;
// A double tap and hold starts brisker while staying readable at every vertical offset.
const DOUBLE_TAP_PACE = { base: 1000, min: 280, range: 200 } as const;

export interface MessageStepScrubHudState {
  readonly direction: ThreadMessageStepDirection;
  readonly filter: ThreadMessageStepFilter;
  readonly intervalMs: number;
}

/**
 * Milliseconds between steps of a held arrow, from vertical distance away from where the finger
 * pressed. Faster the farther it drags vertically along an exponential curve, while always staying
 * human-detectable.
 */
export function intervalFor(verticalDistancePt: number, doubleTap: boolean): number {
  const { base, min, range } = doubleTap ? DOUBLE_TAP_PACE : HOLD_PACE;
  const distance = Math.abs(verticalDistancePt);
  const t = Math.min(Math.max((distance - VERTICAL_DEADZONE_PT) / range, 0), 1);
  return Math.round(base * (min / base) ** t);
}

/**
 * Horizontal offset selects which messages a held step lands on:
 * center = all messages, drag left = agent replies, drag right = human user messages.
 */
export function filterForHorizontalOffset(
  deltaXPt: number,
  current: ThreadMessageStepFilter = "all",
): ThreadMessageStepFilter {
  if (deltaXPt <= -HORIZONTAL_FILTER_ENTER_PT) return "assistant";
  if (deltaXPt >= HORIZONTAL_FILTER_ENTER_PT) return "user";
  if (current === "assistant" && deltaXPt <= -HORIZONTAL_FILTER_EXIT_PT) return "assistant";
  if (current === "user" && deltaXPt >= HORIZONTAL_FILTER_EXIT_PT) return "user";
  return "all";
}

export interface MessageStepScrubHandlers {
  readonly step: (
    direction: ThreadMessageStepDirection,
    request: ThreadMessageStepRequest,
  ) => ChatListStepOutcome;
  /** Puts the row a held arrow left off its line onto it. */
  readonly settle: () => void;
  readonly haptics: {
    readonly selection: () => void;
    /** The press turned into a hold; a double tap's hold feels firmer. */
    readonly engage: (doubleTap: boolean) => void;
    /** A held arrow ran out of messages. */
    readonly boundary: () => void;
  };
  /** Reports active hold filter & periodicity so the UI can show a compact HUD pill while holding. */
  readonly onHudChange?: (state: MessageStepScrubHudState | null) => void;
  readonly now?: () => number;
}

export interface MessageStepScrub {
  /** What the next press steps with; the screen's handlers change as it renders. */
  readonly setHandlers: (handlers: MessageStepScrubHandlers) => void;
  /** A finger pressed an arrow: one step now, and repeating steps if it stays. */
  readonly begin: (direction: ThreadMessageStepDirection) => void;
  /** 2D drag offset from where the finger pressed: X sets role filter, Y sets repeat pace. */
  readonly setOffset: (deltaXPt: number, deltaYPt: number) => void;
  /** The finger let go, or the arrow went away. Safe to call more than once. */
  readonly end: () => void;
  /** One step with no hold, as an accessibility activation makes. */
  readonly press: (direction: ThreadMessageStepDirection) => void;
  /** Stops without settling, so nothing it scheduled runs after the arrows unmount. */
  readonly dispose: () => void;
}

/**
 * Turns presses on the step arrows into steps: a press steps once, and a hold repeats at a calm
 * human-readable pace scaled by vertical drag while horizontal drag filters to agent (left) or
 * human user (right) messages.
 */
export function createMessageStepScrub(): MessageStepScrub {
  let handlers: MessageStepScrubHandlers | null = null;
  let active: {
    readonly direction: ThreadMessageStepDirection;
    readonly doubleTap: boolean;
    engaged: boolean;
    verticalDistance: number;
    filter: ThreadMessageStepFilter;
    lastStepAt: number;
    exhausted: boolean;
    // A held step left a row off its line, for the release to put on it.
    settleOwed: boolean;
    timer: ReturnType<typeof setTimeout> | null;
  } | null = null;
  let lastPress: { readonly direction: ThreadMessageStepDirection; readonly at: number } | null =
    null;
  let lastSelectionAt = Number.NEGATIVE_INFINITY;
  let publishedHud: MessageStepScrubHudState | null = null;

  const now = () => handlers?.now?.() ?? Date.now();
  const emitHud = (next: MessageStepScrubHudState | null) => {
    if (
      publishedHud?.direction === next?.direction &&
      publishedHud?.filter === next?.filter &&
      publishedHud?.intervalMs === next?.intervalMs
    ) {
      return;
    }
    publishedHud = next;
    handlers?.onHudChange?.(next);
  };
  // One source of step feedback; the screen fires none of its own for the arrows.
  const feedback = (outcome: ChatListStepOutcome, held: boolean) => {
    if (!handlers) return;
    if (outcome === "row" || (outcome === "end" && !held)) {
      const at = now();
      if (at - lastSelectionAt < SELECTION_MIN_GAP_MS) return;
      lastSelectionAt = at;
      handlers.haptics.selection();
    } else if (outcome !== "loading" && held) {
      handlers.haptics.boundary();
    }
  };
  const stop = () => {
    if (active?.timer != null) clearTimeout(active.timer);
    active = null;
    emitHud(null);
  };

  const scheduleNextTick = (hold: NonNullable<typeof active>) => {
    if (hold.timer != null) {
      clearTimeout(hold.timer);
      hold.timer = null;
    }
    if (!hold.engaged || hold.exhausted) return;
    const intervalMs = intervalFor(hold.verticalDistance, hold.doubleTap);
    const elapsed = Math.max(0, now() - hold.lastStepAt);
    const remaining = Math.max(0, intervalMs - elapsed);
    hold.timer = setTimeout(tick, remaining);
  };

  const tick = () => {
    const hold = active;
    if (!hold || !handlers) return;
    hold.timer = null;
    hold.lastStepAt = now();
    // Unanimated, so a quick pace never waits on a scroll; the release settles the last row.
    const outcome = handlers.step(hold.direction, {
      repeat: true,
      animated: false,
      snap: false,
      filter: hold.filter,
    });
    if (active !== hold) return;
    feedback(outcome, true);
    if (outcome === "row") hold.settleOwed = true;
    if (outcome === "end" || outcome === "none") {
      hold.settleOwed = false;
      hold.exhausted = true;
      return;
    }
    // Still "loading" keeps ticking quietly, so the hold steps on as soon as history lands.
    scheduleNextTick(hold);
  };

  const end = () => {
    const hold = active;
    if (!hold) return;
    stop();
    if (hold.engaged && hold.settleOwed) handlers?.settle();
  };

  return {
    setHandlers(next) {
      handlers = next;
    },
    begin(direction) {
      end();
      if (!handlers) return;
      const at = now();
      const doubleTap =
        lastPress?.direction === direction && at - lastPress.at <= DOUBLE_TAP_WINDOW_MS;
      lastPress = { direction, at };
      const hold: NonNullable<typeof active> = {
        direction,
        doubleTap,
        engaged: false,
        verticalDistance: 0,
        filter: "all",
        lastStepAt: at,
        exhausted: false,
        settleOwed: false,
        timer: null,
      };
      active = hold;
      const outcome = handlers.step(direction, { repeat: false, snap: true, filter: "all" });
      if (active !== hold) return;
      feedback(outcome, false);
      // Nothing to repeat into: the end of the list, or nothing to step at all.
      if (outcome === "end" || outcome === "none") return;
      hold.timer = setTimeout(
        () => {
          if (active !== hold || !handlers) return;
          hold.timer = null;
          hold.engaged = true;
          handlers.haptics.engage(hold.doubleTap);
          const intervalMs = intervalFor(hold.verticalDistance, hold.doubleTap);
          emitHud({ direction: hold.direction, filter: hold.filter, intervalMs });
          const elapsed = Math.max(0, now() - hold.lastStepAt);
          if (elapsed >= intervalMs) {
            tick();
          } else {
            scheduleNextTick(hold);
          }
        },
        doubleTap ? DOUBLE_TAP_HOLD_DELAY_MS : HOLD_DELAY_MS,
      );
    },
    setOffset(deltaXPt, deltaYPt) {
      const hold = active;
      if (!hold) return;
      const nextVertical = Math.abs(deltaYPt);
      const nextFilter = filterForHorizontalOffset(deltaXPt, hold.filter);
      const filterChanged = nextFilter !== hold.filter;
      const verticalChanged = nextVertical !== hold.verticalDistance;
      if (!filterChanged && !verticalChanged) return;
      hold.verticalDistance = nextVertical;
      hold.filter = nextFilter;
      if (filterChanged) {
        // Switching filter can uncover matching messages even if the previous lane hit a boundary.
        hold.exhausted = false;
        if (hold.engaged) {
          handlers?.haptics.selection();
        }
      }
      if (hold.engaged) {
        const intervalMs = intervalFor(hold.verticalDistance, hold.doubleTap);
        emitHud({ direction: hold.direction, filter: hold.filter, intervalMs });
        if (!hold.exhausted) {
          const elapsed = Math.max(0, now() - hold.lastStepAt);
          if (elapsed >= intervalMs) {
            if (hold.timer != null) {
              clearTimeout(hold.timer);
              hold.timer = null;
            }
            tick();
          } else {
            scheduleNextTick(hold);
          }
        }
      }
    },
    end,
    press(direction) {
      end();
      if (!handlers) return;
      feedback(handlers.step(direction, { repeat: false, snap: true, filter: "all" }), false);
    },
    dispose: stop,
  };
}
