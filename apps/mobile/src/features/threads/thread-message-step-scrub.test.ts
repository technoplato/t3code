import type { ChatListStepOutcome } from "@t3tools/shared/chatList";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createMessageStepScrub,
  filterForHorizontalOffset,
  intervalFor,
  type MessageStepScrubHudState,
} from "./thread-message-step-scrub";
import type { ThreadMessageStepDirection, ThreadMessageStepRequest } from "./thread-message-step";

describe("intervalFor", () => {
  it("scales periodicity calmly from 2s at base to 350ms on full vertical drag", () => {
    expect(intervalFor(0, false)).toBe(2000);
    expect(intervalFor(16, false)).toBe(2000);
    expect(intervalFor(-16, false)).toBe(2000);
    expect(intervalFor(-146, false)).toBe(837);
    expect(intervalFor(-276, false)).toBe(350);
    expect(intervalFor(-500, false)).toBe(350);
  });

  it("starts brisker after a double tap while staying human-detectable", () => {
    expect(intervalFor(0, true)).toBe(1000);
    expect(intervalFor(-116, true)).toBe(529);
    expect(intervalFor(-216, true)).toBe(280);
    expect(intervalFor(-116, true)).toBeLessThan(intervalFor(-116, false));
  });
});

describe("filterForHorizontalOffset", () => {
  it("maps left drag to assistant, right drag to user, and center to all with hysteresis", () => {
    expect(filterForHorizontalOffset(0, "all")).toBe("all");
    expect(filterForHorizontalOffset(-35, "all")).toBe("all");
    expect(filterForHorizontalOffset(-36, "all")).toBe("assistant");
    expect(filterForHorizontalOffset(-24, "assistant")).toBe("assistant");
    expect(filterForHorizontalOffset(-20, "assistant")).toBe("all");
    expect(filterForHorizontalOffset(36, "all")).toBe("user");
    expect(filterForHorizontalOffset(24, "user")).toBe("user");
    expect(filterForHorizontalOffset(20, "user")).toBe("all");
  });
});

function setup(outcomes: (step: number) => ChatListStepOutcome = () => "row") {
  vi.useFakeTimers();
  let nowMs = 10_000;
  const steps: Array<{ direction: ThreadMessageStepDirection } & ThreadMessageStepRequest> = [];
  const events: string[] = [];
  const huds: Array<MessageStepScrubHudState | null> = [];
  const scrub = createMessageStepScrub();
  scrub.setHandlers({
    step: (direction, request) => {
      steps.push({ direction, ...request });
      return outcomes(steps.length);
    },
    settle: () => events.push("settle"),
    haptics: {
      selection: () => events.push("selection"),
      engage: (doubleTap) => events.push(doubleTap ? "engage double" : "engage"),
      boundary: () => events.push("boundary"),
    },
    onHudChange: (state) => huds.push(state),
    now: () => nowMs,
  });
  return {
    scrub,
    steps,
    events,
    huds,
    /** Moves the clock and its timers together, a millisecond at a time. */
    advance: (ms: number) => {
      for (let elapsed = 0; elapsed < ms; elapsed += 1) {
        nowMs += 1;
        vi.advanceTimersByTime(1);
      }
    },
    [Symbol.dispose]: () => {
      scrub.dispose();
      vi.useRealTimers();
    },
  };
}

describe("createMessageStepScrub", () => {
  it("steps once on a tap, like a key, with no hold and nothing to settle", () => {
    using arrows = setup();
    arrows.scrub.begin("previous");
    expect(arrows.steps).toEqual([
      { direction: "previous", repeat: false, snap: true, filter: "all" },
    ]);
    arrows.advance(100);
    arrows.scrub.end();
    arrows.advance(2500);
    expect(arrows.steps).toHaveLength(1);
    expect(arrows.events).toEqual(["selection"]);
  });

  it("holds at 2s periodicity at base, speeds up immediately on vertical drag, and filters horizontally", () => {
    using arrows = setup();
    arrows.scrub.begin("previous");
    arrows.advance(449);
    expect(arrows.steps).toHaveLength(1);
    arrows.advance(1);
    // Engaged at 450ms; HUD shows base 2.0s pace, next step waits until 2000ms after first step.
    expect(arrows.events).toEqual(["selection", "engage"]);
    expect(arrows.huds.at(-1)).toEqual({ direction: "previous", filter: "all", intervalMs: 2000 });
    expect(arrows.steps).toHaveLength(1);

    arrows.advance(1549);
    expect(arrows.steps).toHaveLength(1);
    arrows.advance(1);
    expect(arrows.steps).toHaveLength(2);
    expect(arrows.steps.at(-1)).toEqual({
      direction: "previous",
      repeat: true,
      animated: false,
      snap: false,
      filter: "all",
    });

    // Drag left into agent-only lane and far up to fastest 350ms pace: responds right away once elapsed >= 350ms.
    arrows.advance(350);
    arrows.scrub.setOffset(-48, -320);
    expect(arrows.steps).toHaveLength(3);
    expect(arrows.steps.at(-1)?.filter).toBe("assistant");
    expect(arrows.huds.at(-1)).toEqual({
      direction: "previous",
      filter: "assistant",
      intervalMs: 350,
    });

    // Drag right into human-user-only lane while keeping vertical speed.
    arrows.scrub.setOffset(48, -320);
    arrows.advance(350);
    expect(arrows.steps).toHaveLength(4);
    expect(arrows.steps.at(-1)?.filter).toBe("user");

    arrows.scrub.end();
    arrows.scrub.end();
    arrows.advance(2500);
    expect(arrows.steps).toHaveLength(4);
    expect(arrows.huds.at(-1)).toBeNull();
    expect(arrows.events.filter((event) => event === "settle")).toHaveLength(1);
  });

  it("holds sooner and firmer on a double tap of the same arrow", () => {
    using arrows = setup();
    arrows.scrub.begin("next");
    arrows.advance(50);
    arrows.scrub.end();
    arrows.advance(200);
    arrows.scrub.begin("next");
    expect(arrows.steps).toHaveLength(2);
    arrows.advance(220);
    expect(arrows.events).toContain("engage double");
    arrows.advance(780);
    expect(arrows.steps).toHaveLength(3);
    arrows.scrub.end();

    // Too slow, or the other arrow: not a double tap.
    arrows.advance(400);
    arrows.scrub.begin("next");
    arrows.scrub.end();
    arrows.advance(100);
    arrows.scrub.begin("previous");
    arrows.advance(220);
    expect(arrows.steps).toHaveLength(5);
    arrows.scrub.end();
  });

  it("keeps a row haptic from blurring into the last one", () => {
    using arrows = setup();
    arrows.scrub.begin("previous");
    arrows.scrub.setOffset(0, -400);
    arrows.advance(450);
    arrows.advance(350);
    arrows.scrub.end();
    expect(arrows.events.filter((event) => event === "selection")).toHaveLength(3);
    // A tap 10ms after the last tick does not buzz again.
    arrows.advance(10);
    arrows.scrub.press("previous");
    expect(arrows.events.filter((event) => event === "selection")).toHaveLength(3);
  });

  it("waits quietly through loading history and steps on once it lands", () => {
    using arrows = setup((step) => (step >= 2 && step <= 4 ? "loading" : "row"));
    arrows.scrub.begin("previous");
    arrows.advance(2000 * 4);
    expect(arrows.steps).toHaveLength(5);
    expect(arrows.events).toEqual(["selection", "engage", "selection"]);
  });

  it("stops a held arrow with one thud at the end of what there is", () => {
    using arrows = setup((step) => (step >= 3 ? "none" : "row"));
    arrows.scrub.begin("previous");
    arrows.advance(2000 * 2 + 1000);
    expect(arrows.steps).toHaveLength(3);
    expect(arrows.events).toEqual(["selection", "engage", "selection", "boundary"]);
    // The last held step did not leave a row to settle.
    arrows.scrub.end();
    expect(arrows.events).not.toContain("settle");
  });

  it("does not hold a press that reached the end, nor a lone tap at it", () => {
    using arrows = setup(() => "end");
    arrows.scrub.begin("next");
    arrows.advance(2500);
    expect(arrows.steps).toHaveLength(1);
    // Scrolling to the end is the step: it buzzes like one, with no thud.
    expect(arrows.events).toEqual(["selection"]);
    arrows.scrub.end();
  });

  it("lets a press on the other arrow take over the hold", () => {
    using arrows = setup();
    arrows.scrub.begin("previous");
    arrows.advance(2000);
    arrows.scrub.begin("next");
    arrows.advance(2000);
    expect(arrows.steps.map((step) => step.direction)).toEqual([
      "previous",
      "previous",
      "next",
      "next",
    ]);
    expect(arrows.events.filter((event) => event === "settle")).toHaveLength(1);
    arrows.scrub.end();
  });

  it("runs nothing after it is disposed", () => {
    using arrows = setup();
    arrows.scrub.begin("previous");
    arrows.scrub.dispose();
    arrows.advance(3000);
    expect(arrows.steps).toHaveLength(1);
    expect(arrows.events).toEqual(["selection"]);
  });
});
