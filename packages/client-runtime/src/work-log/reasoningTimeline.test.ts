import { describe, expect, it } from "vite-plus/test";

import {
  deriveReasoningThoughtMeta,
  parseReasoningTimestampMs,
  REASONING_GAP_THRESHOLD_MS,
  REASONING_MIN_DURATION_MS,
  type ReasoningTimelineInput,
} from "./reasoningTimeline.ts";

const ts = (iso: string) => Date.parse(iso);

describe("deriveReasoningThoughtMeta", () => {
  it("computes durations and surfaces only >= 30s pacing gaps across a real multi-thought stream", () => {
    // Grounded in real reasoning sequence from thread 7f4bd9b6 (1000009..1000032)
    // plus a 53.4s pause before the final thought.
    const sequence: ReadonlyArray<ReasoningTimelineInput> = [
      {
        startedAtMs: ts("2026-12-13T14:26:59.685Z"),
        completedAtMs: ts("2026-12-13T14:27:04.439Z"),
        live: false,
      },
      {
        startedAtMs: ts("2026-12-13T14:27:10.369Z"),
        completedAtMs: ts("2026-12-13T14:27:15.209Z"),
        live: false,
      },
      {
        startedAtMs: ts("2026-12-13T14:27:20.146Z"),
        completedAtMs: ts("2026-12-13T14:27:24.827Z"),
        live: false,
      },
      {
        startedAtMs: ts("2026-12-13T14:27:33.486Z"),
        completedAtMs: ts("2026-12-13T14:27:37.133Z"),
        live: false,
      },
      {
        startedAtMs: ts("2026-12-13T14:28:30.533Z"),
        completedAtMs: ts("2026-12-13T14:29:04.258Z"),
        live: false,
      },
    ];

    const result = deriveReasoningThoughtMeta(sequence);
    expect(result).toEqual([
      {
        clockAtMs: ts("2026-12-13T14:26:59.685Z"),
        durationMs: 4_754,
        gapBeforeMs: null,
        live: false,
      },
      {
        clockAtMs: ts("2026-12-13T14:27:10.369Z"),
        durationMs: 4_840,
        gapBeforeMs: null,
        live: false,
      },
      {
        clockAtMs: ts("2026-12-13T14:27:20.146Z"),
        durationMs: 4_681,
        gapBeforeMs: null,
        live: false,
      },
      {
        clockAtMs: ts("2026-12-13T14:27:33.486Z"),
        durationMs: 3_647,
        gapBeforeMs: null,
        live: false,
      },
      {
        clockAtMs: ts("2026-12-13T14:28:30.533Z"),
        durationMs: 33_725,
        gapBeforeMs: 53_400,
        live: false,
      },
    ]);
  });

  it("handles duration boundaries, gap boundaries, live rows, clock skew, missing timestamps, and single thoughts", () => {
    const base = 1_700_000_000_000;
    const cases: ReadonlyArray<{
      readonly name: string;
      readonly input: ReadonlyArray<ReasoningTimelineInput>;
      readonly expected: ReturnType<typeof deriveReasoningThoughtMeta>;
    }> = [
      {
        name: "duration boundary (999ms hidden, 1000ms shown)",
        input: [
          { startedAtMs: base, completedAtMs: base + REASONING_MIN_DURATION_MS - 1, live: false },
          {
            startedAtMs: base + 5_000,
            completedAtMs: base + 5_000 + REASONING_MIN_DURATION_MS,
            live: false,
          },
        ],
        expected: [
          { clockAtMs: base, durationMs: null, gapBeforeMs: null, live: false },
          { clockAtMs: base + 5_000, durationMs: 1_000, gapBeforeMs: null, live: false },
        ],
      },
      {
        name: "gap boundary (29,999ms hidden, 30,000ms shown)",
        input: [
          { startedAtMs: base, completedAtMs: base + 2_000, live: false },
          {
            startedAtMs: base + 2_000 + REASONING_GAP_THRESHOLD_MS - 1,
            completedAtMs: base + 2_000 + REASONING_GAP_THRESHOLD_MS + 1_999,
            live: false,
          },
          {
            startedAtMs: base + 2_000 + 2 * REASONING_GAP_THRESHOLD_MS + 1_999,
            completedAtMs: base + 2_000 + 2 * REASONING_GAP_THRESHOLD_MS + 3_999,
            live: false,
          },
        ],
        expected: [
          { clockAtMs: base, durationMs: 2_000, gapBeforeMs: null, live: false },
          {
            clockAtMs: base + 31_999,
            durationMs: 2_000,
            gapBeforeMs: null,
            live: false,
          },
          {
            clockAtMs: base + 63_999,
            durationMs: 2_000,
            gapBeforeMs: 30_000,
            live: false,
          },
        ],
      },
      {
        name: "live thought hides duration and suppresses gap on the following thought",
        input: [
          { startedAtMs: base, completedAtMs: base + 2_000, live: true },
          { startedAtMs: base + 60_000, completedAtMs: base + 64_000, live: false },
        ],
        expected: [
          { clockAtMs: base, durationMs: null, gapBeforeMs: null, live: true },
          { clockAtMs: base + 60_000, durationMs: 4_000, gapBeforeMs: null, live: false },
        ],
      },
      {
        name: "clock skew suppresses negative duration and negative gap",
        input: [
          { startedAtMs: base + 10_000, completedAtMs: base + 5_000, live: false },
          { startedAtMs: base + 1_000, completedAtMs: base + 4_000, live: false },
        ],
        expected: [
          { clockAtMs: base + 10_000, durationMs: null, gapBeforeMs: null, live: false },
          { clockAtMs: base + 1_000, durationMs: 3_000, gapBeforeMs: null, live: false },
        ],
      },
      {
        name: "missing startedAt produces null clock and no gap on either side",
        input: [
          { startedAtMs: base, completedAtMs: base + 2_000, live: false },
          { startedAtMs: null, completedAtMs: null, live: false },
          { startedAtMs: base + 90_000, completedAtMs: base + 95_000, live: false },
        ],
        expected: [
          { clockAtMs: base, durationMs: 2_000, gapBeforeMs: null, live: false },
          { clockAtMs: null, durationMs: null, gapBeforeMs: null, live: false },
          { clockAtMs: base + 90_000, durationMs: 5_000, gapBeforeMs: null, live: false },
        ],
      },
      {
        name: "fallbackAtMs supplies clock when startedAtMs is missing without fabricating duration or gap",
        input: [
          { startedAtMs: base, completedAtMs: base + 2_000, live: false },
          { startedAtMs: null, completedAtMs: null, fallbackAtMs: base + 60_000, live: false },
        ],
        expected: [
          { clockAtMs: base, durationMs: 2_000, gapBeforeMs: null, live: false },
          { clockAtMs: base + 60_000, durationMs: null, gapBeforeMs: null, live: false },
        ],
      },
      {
        name: "single thought has no gap",
        input: [{ startedAtMs: base, completedAtMs: base + 2_500, live: false }],
        expected: [{ clockAtMs: base, durationMs: 2_500, gapBeforeMs: null, live: false }],
      },
    ];

    for (const testCase of cases) {
      expect(deriveReasoningThoughtMeta(testCase.input), testCase.name).toEqual(testCase.expected);
    }
  });

  it("parses valid ISO timestamps and returns null for invalid or empty inputs", () => {
    expect(parseReasoningTimestampMs("2026-12-13T14:27:04.439Z")).toBe(
      Date.parse("2026-12-13T14:27:04.439Z"),
    );
    expect(parseReasoningTimestampMs(null)).toBeNull();
    expect(parseReasoningTimestampMs(undefined)).toBeNull();
    expect(parseReasoningTimestampMs("")).toBeNull();
    expect(parseReasoningTimestampMs("not-a-date")).toBeNull();
  });
});
