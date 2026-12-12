import { describe, expect, it } from "vite-plus/test";

import {
  createReaderScrollChromeState,
  reduceReaderScrollChrome,
  setReaderScrollChromeHidden,
  type ReaderScrollChromeState,
} from "./readerChromeScroll";

function feed(
  initial: ReaderScrollChromeState,
  steps: ReadonlyArray<{
    readonly y: number;
    readonly nowMs: number;
    readonly topInset?: number;
    readonly contentHeight?: number;
    readonly viewportHeight?: number;
    readonly locked?: boolean;
  }>,
): ReaderScrollChromeState {
  return steps.reduce(
    (state, step) =>
      reduceReaderScrollChrome(
        state,
        {
          y: step.y,
          topInset: step.topInset,
          contentHeight: step.contentHeight,
          viewportHeight: step.viewportHeight,
        },
        { nowMs: step.nowMs, locked: step.locked },
      ),
    initial,
  );
}

describe("reduceReaderScrollChrome", () => {
  it("initializes without hiding on first mount scroll event even far down the file", () => {
    const state = reduceReaderScrollChrome(
      createReaderScrollChromeState(),
      { y: 600, topInset: 0, contentHeight: 3000, viewportHeight: 800 },
      { nowMs: 100 },
    );
    expect(state.initialized).toBe(true);
    expect(state.hidden).toBe(false);
    expect(state.lastY).toBe(600);
  });

  it("hides after scrolling down past the top threshold (including negative iOS top inset)", () => {
    const state = feed(createReaderScrollChromeState(), [
      { y: -54, topInset: 54, nowMs: 0 },
      { y: -24, topInset: 54, nowMs: 16 },
      { y: 6, topInset: 54, nowMs: 32 },
    ]);
    expect(state.hidden).toBe(true);
  });

  it("stays hidden on small upward nudges and alternating reading micro-scrolls", () => {
    const hidden = feed(createReaderScrollChromeState(), [
      { y: 0, nowMs: 0 },
      { y: 100, nowMs: 16 },
    ]);
    expect(hidden.hidden).toBe(true);

    // Wait past transition cooldown, then do small upward nudges and small downward scrolls.
    const afterNudges = feed(hidden, [
      { y: 300, nowMs: 500, contentHeight: 2400, viewportHeight: 400 },
      { y: 260, nowMs: 540, contentHeight: 2400, viewportHeight: 400 }, // -40pt nudge up
      { y: 220, nowMs: 580, contentHeight: 2400, viewportHeight: 400 }, // -80pt total up
      { y: 235, nowMs: 620, contentHeight: 2400, viewportHeight: 400 }, // +15pt down resets up accumulator
      { y: 170, nowMs: 660, contentHeight: 2400, viewportHeight: 400 }, // -65pt up
    ]);
    expect(afterNudges.hidden).toBe(true);
  });

  it("reveals only after a deliberate sustained upward scroll", () => {
    const hidden = feed(createReaderScrollChromeState(), [
      { y: 0, nowMs: 0 },
      { y: 400, nowMs: 16 },
    ]);
    expect(hidden.hidden).toBe(true);

    const stillHidden = feed(hidden, [
      { y: 400, nowMs: 500, contentHeight: 2400, viewportHeight: 400 },
      { y: 280, nowMs: 550, contentHeight: 2400, viewportHeight: 400 }, // -120pt (< 140)
    ]);
    expect(stillHidden.hidden).toBe(true);

    const revealed = feed(stillHidden, [
      { y: 240, nowMs: 600, contentHeight: 2400, viewportHeight: 400 }, // -160pt (>= 140)
    ]);
    expect(revealed.hidden).toBe(false);
  });

  it("ignores bottom overscroll rubber-band rebound so the bar stays hidden at the end", () => {
    const hidden = feed(createReaderScrollChromeState(), [
      { y: 0, nowMs: 0 },
      { y: 2000, nowMs: 16 },
    ]);
    const rebounded = feed(hidden, [
      { y: 2180, nowMs: 500, contentHeight: 2400, viewportHeight: 400 }, // overscrolled past maxY=2000
      { y: 2000, nowMs: 560, contentHeight: 2400, viewportHeight: 400 }, // -180pt rebound back to maxY
    ]);
    expect(rebounded.hidden).toBe(true);
  });

  it("ignores synthetic inset-change scroll events during the post-toggle cooldown", () => {
    const hidden = feed(createReaderScrollChromeState(), [
      { y: 0, nowMs: 0 },
      { y: 120, nowMs: 50 },
    ]);
    expect(hidden.hidden).toBe(true);

    // Immediately after hiding (within 380ms cooldown), UIKit shifts offset upward by 160pt.
    const duringCooldown = feed(hidden, [{ y: 60, nowMs: 120 }]);
    expect(duringCooldown.hidden).toBe(true);
    expect(duringCooldown.lastY).toBe(60);
  });

  it("reveals when scrolled all the way back to the top unless locked in full screen", () => {
    const hidden = setReaderScrollChromeHidden(
      { ...createReaderScrollChromeState(), initialized: true, lastY: 300 },
      true,
      0,
    );

    const unlockedAtTop = reduceReaderScrollChrome(hidden, { y: 10 }, { nowMs: 500 });
    expect(unlockedAtTop.hidden).toBe(false);

    const lockedAtTop = reduceReaderScrollChrome(hidden, { y: 0 }, { nowMs: 500, locked: true });
    expect(lockedAtTop.hidden).toBe(true);
  });
});
