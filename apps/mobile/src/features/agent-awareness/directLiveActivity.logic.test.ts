import { describe, expect, it } from "vite-plus/test";

import { createLiveActivityPassGate } from "./directLiveActivity.logic";

describe("createLiveActivityPassGate", () => {
  it("passes over messages that change nothing the card shows, and nothing else", () => {
    const gate = createLiveActivityPassGate();
    const message = (shown: string, nowMs: number) =>
      gate.begin({ cause: "server-message", shown, nowMs });
    expect(message("3 at work", 0)).toBe(true);

    const passes = Array.from({ length: 1_000 }, (_, index) =>
      message("3 at work", index * 60),
    ).filter(Boolean);
    expect(passes).toHaveLength(11);

    expect(message("2 at work", 60_001)).toBe(true);
    expect(message("2 at work", 60_002)).toBe(false);
    expect(gate.begin({ cause: "local-change", shown: "2 at work", nowMs: 60_003 })).toBe(true);

    gate.dueBy(61_003);
    expect(message("2 at work", 61_002)).toBe(false);
    expect(message("2 at work", 61_003)).toBe(true);
  });
});
