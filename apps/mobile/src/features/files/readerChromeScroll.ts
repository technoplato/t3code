import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

export interface ReaderScrollSample {
  readonly y: number;
  readonly topInset?: number;
  readonly bottomInset?: number;
  readonly contentHeight?: number;
  readonly viewportHeight?: number;
}

export interface ReaderScrollChromeState {
  readonly initialized: boolean;
  readonly hidden: boolean;
  readonly lastY: number;
  readonly accumulatedDown: number;
  readonly accumulatedUp: number;
  readonly ignoreUntilMs: number;
}

export interface ReaderScrollChromeThresholds {
  /** Reveal automatically when scrolled back within this distance of the top edge. */
  readonly topRevealY: number;
  /** Keep the bar visible until scrolled past this distance from the top. */
  readonly hideAfterY: number;
  /** Sustained downward distance required to hide the bar. */
  readonly hideDownThreshold: number;
  /** Deliberate upward distance required to reveal the bar (small nudges stay hidden). */
  readonly revealUpThreshold: number;
  /** Ignore synthetic inset-adjustment scroll events right after toggling visibility. */
  readonly transitionCooldownMs: number;
  /** Margin near the bottom where rubber-band rebound must not reveal the bar. */
  readonly bottomBounceMargin: number;
}

export const DEFAULT_READER_SCROLL_CHROME_THRESHOLDS: ReaderScrollChromeThresholds = {
  topRevealY: 24,
  hideAfterY: 48,
  hideDownThreshold: 28,
  revealUpThreshold: 140,
  transitionCooldownMs: 380,
  bottomBounceMargin: 24,
};

export function createReaderScrollChromeState(hidden = false): ReaderScrollChromeState {
  return {
    initialized: false,
    hidden,
    lastY: 0,
    accumulatedDown: 0,
    accumulatedUp: 0,
    ignoreUntilMs: 0,
  };
}

export function setReaderScrollChromeHidden(
  state: ReaderScrollChromeState,
  hidden: boolean,
  nowMs: number,
  thresholds: ReaderScrollChromeThresholds = DEFAULT_READER_SCROLL_CHROME_THRESHOLDS,
): ReaderScrollChromeState {
  return {
    ...state,
    hidden,
    accumulatedDown: 0,
    accumulatedUp: 0,
    ignoreUntilMs:
      state.hidden === hidden ? state.ignoreUntilMs : nowMs + thresholds.transitionCooldownMs,
  };
}

export function reduceReaderScrollChrome(
  state: ReaderScrollChromeState,
  sample: ReaderScrollSample,
  input: {
    readonly nowMs: number;
    readonly locked?: boolean;
    readonly thresholds?: ReaderScrollChromeThresholds;
  },
): ReaderScrollChromeState {
  const thresholds = input.thresholds ?? DEFAULT_READER_SCROLL_CHROME_THRESHOLDS;
  const y = Number.isFinite(sample.y) ? sample.y : state.lastY;

  if (input.locked) {
    return {
      initialized: true,
      hidden: true,
      lastY: y,
      accumulatedDown: 0,
      accumulatedUp: 0,
      ignoreUntilMs: state.ignoreUntilMs,
    };
  }

  if (!state.initialized) {
    return {
      ...state,
      initialized: true,
      lastY: y,
      accumulatedDown: 0,
      accumulatedUp: 0,
    };
  }

  if (input.nowMs < state.ignoreUntilMs) {
    return {
      ...state,
      lastY: y,
      accumulatedDown: 0,
      accumulatedUp: 0,
    };
  }

  const topInset = Math.max(0, sample.topInset ?? 0);
  const bottomInset = Math.max(0, sample.bottomInset ?? 0);
  const distanceFromTop = y + topInset;
  const dy = y - state.lastY;

  if (distanceFromTop <= thresholds.topRevealY) {
    if (state.hidden) {
      return {
        initialized: true,
        hidden: false,
        lastY: y,
        accumulatedDown: 0,
        accumulatedUp: 0,
        ignoreUntilMs: input.nowMs + thresholds.transitionCooldownMs,
      };
    }
    return {
      ...state,
      lastY: y,
      accumulatedDown: 0,
      accumulatedUp: 0,
    };
  }

  // Ignore tiny sub-pixel noise.
  if (Math.abs(dy) < 0.5) {
    return {
      ...state,
      lastY: y,
    };
  }

  if (dy > 0) {
    const accumulatedDown = state.accumulatedDown + dy;
    if (
      !state.hidden &&
      distanceFromTop >= thresholds.hideAfterY &&
      accumulatedDown >= thresholds.hideDownThreshold
    ) {
      return {
        initialized: true,
        hidden: true,
        lastY: y,
        accumulatedDown: 0,
        accumulatedUp: 0,
        ignoreUntilMs: input.nowMs + thresholds.transitionCooldownMs,
      };
    }
    return {
      ...state,
      lastY: y,
      accumulatedDown,
      accumulatedUp: 0,
    };
  }

  // Scrolling upward (dy < 0). Ignore rubber-band rebound at the bottom of the document.
  const contentHeight = sample.contentHeight ?? 0;
  const viewportHeight = sample.viewportHeight ?? 0;
  const maxY =
    contentHeight > 0 && viewportHeight > 0
      ? Math.max(0, contentHeight - viewportHeight + bottomInset)
      : null;
  if (maxY !== null && y >= maxY - thresholds.bottomBounceMargin) {
    return {
      ...state,
      lastY: y,
      accumulatedDown: 0,
      accumulatedUp: 0,
    };
  }

  const accumulatedUp = state.accumulatedUp + Math.abs(dy);
  if (state.hidden && accumulatedUp >= thresholds.revealUpThreshold) {
    return {
      initialized: true,
      hidden: false,
      lastY: y,
      accumulatedDown: 0,
      accumulatedUp: 0,
      ignoreUntilMs: input.nowMs + thresholds.transitionCooldownMs,
    };
  }

  return {
    ...state,
    lastY: y,
    accumulatedDown: 0,
    accumulatedUp,
  };
}

export function extractScrollChromeSample(
  event: NativeSyntheticEvent<NativeScrollEvent>,
): ReaderScrollSample {
  const { contentOffset, contentInset, contentSize, layoutMeasurement } = event.nativeEvent;
  return {
    y: contentOffset.y,
    topInset: contentInset?.top ?? 0,
    bottomInset: contentInset?.bottom ?? 0,
    contentHeight: contentSize?.height ?? 0,
    viewportHeight: layoutMeasurement?.height ?? 0,
  };
}
