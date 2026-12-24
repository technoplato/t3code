import { describe, expect, it } from "vite-plus/test";

import {
  __resetPerfTelemetryForTests,
  beginThreadTransition,
  getPerfTelemetryEvents,
  markAppBootMilestone,
  markThreadSwitchIntent,
  markThreadTransitionPositioned,
  percentile,
  summarizePerfRecords,
  type PerfTelemetryRecord,
} from "./perfTelemetry";

describe("perfTelemetry", () => {
  it("computes p50/p95/max summaries overall and per switch trigger", () => {
    const records: PerfTelemetryRecord[] = [
      {
        timestamp: "2026-12-15T00:00:00.000Z",
        name: "perf.thread.switch",
        durationMs: 20,
        attributes: { "t3.perf.trigger": "history-menu" },
      },
      {
        timestamp: "2026-12-15T00:00:01.000Z",
        name: "perf.thread.switch",
        durationMs: 40,
        attributes: { "t3.perf.trigger": "history-menu" },
      },
      {
        timestamp: "2026-12-15T00:00:02.000Z",
        name: "perf.thread.switch",
        durationMs: 120,
        attributes: { "t3.perf.trigger": "sidebar" },
      },
    ];

    expect(percentile([10, 20, 30, 40, 100], 50)).toBe(30);
    expect(percentile([10, 20, 30, 40, 100], 95)).toBe(100);

    const summary = summarizePerfRecords(records);
    expect(summary["perf.thread.switch"]).toEqual({
      count: 3,
      p50Ms: 40,
      p95Ms: 120,
      maxMs: 120,
    });
    expect(summary["perf.thread.switch:history-menu"]).toEqual({
      count: 2,
      p50Ms: 20,
      p95Ms: 40,
      maxMs: 40,
    });
    expect(summary["perf.thread.switch:sidebar"]).toEqual({
      count: 1,
      p50Ms: 120,
      p95Ms: 120,
      maxMs: 120,
    });
  });

  it("records initial app-open and subsequent trigger-attributed thread switches", () => {
    __resetPerfTelemetryForTests();
    markAppBootMilestone("bootstrap", { surface: "desktop", initialRoute: "/env/t1" });
    markAppBootMilestone("main");
    markAppBootMilestone("shell-live", { shellThreadCount: 340, coldCache: false });

    beginThreadTransition({
      threadKey: "env:t1",
      cacheState: "idb-cached",
      openingMode: "saved-mid-thread",
      rowCount: 45,
      visibleItemCount: 220,
      workLogScrollHeight: "full",
      toolCallVisibility: "showAll",
      thinkingVisibility: "collapsed",
    });
    markThreadTransitionPositioned({
      threadKey: "env:t1",
      rowCount: 45,
      visibleItemCount: 220,
    });

    markThreadSwitchIntent("history-menu", "env:t2");
    beginThreadTransition({
      threadKey: "env:t2",
      cacheState: "memory-warm",
      openingMode: "end",
      rowCount: 120,
      visibleItemCount: 800,
      workLogScrollHeight: "full",
      toolCallVisibility: "showAll",
      thinkingVisibility: "collapsed",
    });
    markThreadTransitionPositioned({
      threadKey: "env:t2",
      rowCount: 120,
      visibleItemCount: 800,
    });

    const summary = summarizePerfRecords(getPerfTelemetryEvents());
    expect(summary["perf.thread.open"]?.count).toBe(1);
    expect(summary["perf.app.open"]?.count).toBe(1);
    expect(summary["perf.thread.switch:history-menu"]?.count).toBe(1);
    __resetPerfTelemetryForTests();
  });
});
