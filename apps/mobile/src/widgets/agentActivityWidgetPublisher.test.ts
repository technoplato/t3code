import { describe, expect, it, vi } from "vite-plus/test";

import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { buildDirectLiveActivityAggregate } from "@t3tools/shared/agentAwareness";
import * as DateTime from "effect/DateTime";
import { mSource } from "gt-react-native";

import { makeRawThreadShell } from "../test-fixtures";
import { createAgentActivityWidgetPublisher } from "./agentActivityWidgetPublisher";
import type { agentActivityWidgetTimeline } from "./agentActivityWidgetTimeline";

const START = Date.parse("2026-01-01T10:00:00.000Z");
const SECOND = 1_000;
const MINUTE = 60_000;

/** An app with `count` threads at work, whose widget has been written once. */
async function setup(count: number) {
  vi.useFakeTimers({ now: START });
  let now = START;
  let active = true;
  const listeners = new Set<() => void>();
  const written: Array<ReturnType<typeof agentActivityWidgetTimeline>> = [];
  let refusal: Error | null = null;
  const publisher = createAgentActivityWidgetPublisher({
    write: async (timeline) => {
      if (refusal !== null) throw refusal;
      written.push(timeline);
    },
    messages: async () => mSource,
    isAppActive: () => active,
    subscribeAppState: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  let threads = Array.from({ length: count }, (_, index) =>
    makeRawThreadShell({
      id: ThreadId.make(`thread-${index}`),
      title: `Example ${index}`,
      status: "running",
      activityRunStatus: "running",
      latestRunStartedAt: DateTime.makeUnsafe(START - index * SECOND),
    }),
  );
  const app = {
    written,
    pass: async (ms: number) => {
      now += ms;
      await vi.advanceTimersByTimeAsync(ms);
    },
    /** One server message: `over` is what it changes on one thread. */
    message: async (index = 0, over: Partial<OrchestrationV2ThreadShell> = {}) => {
      const updatedAt = DateTime.makeUnsafe(now);
      threads = threads.map((thread, at) =>
        at === index ? { ...thread, updatedAt, itemCount: thread.itemCount + 1, ...over } : thread,
      );
      const aggregate = buildDirectLiveActivityAggregate({
        items: threads.map((thread) => ({
          environmentId: EnvironmentId.make("environment-test"),
          projectTitle: "Example",
          thread,
        })),
        nowMs: now,
      });
      await publisher.publish({ kind: "snapshot", aggregate });
    },
    setActive: async (next: boolean) => {
      active = next;
      for (const listener of listeners) listener();
      await app.pass(0);
    },
    refuse: (error: Error | null) => {
      refusal = error;
    },
    rows: () => written.at(-1)?.[0]?.props.activities ?? [],
    /** How long after the start the written rows go out of date. */
    outOfDateAfter: () => (written.at(-1)?.[1]?.date.getTime() ?? Number.NaN) - START,
    [Symbol.dispose]: () => {
      vi.useRealTimers();
    },
  };
  await app.message();
  return app;
}

describe("createAgentActivityWidgetPublisher", () => {
  it("writes what the widget draws at once, and nothing for a message that changes none of it", async () => {
    using app = await setup(28);
    for (let count = 0; count < 280; count += 1) {
      await app.pass(200);
      await app.message(count % 28);
    }
    expect(app.written).toHaveLength(1);

    await app.message(0, { title: "Renamed example" });
    expect(app.written).toHaveLength(2);
    expect(app.rows()[0]?.threadTitle).toBe("Renamed example");
    await app.message(1, { archivedAt: DateTime.makeUnsafe(START) });
    expect(app.written).toHaveLength(3);
    expect(app.written.at(-1)?.[0]?.props.activeCount).toBe(27);
  });

  it("lets the rows go out of date ten minutes after the last message, not after the last write", async () => {
    using app = await setup(3);
    for (let count = 0; count < 180; count += 1) {
      await app.pass(5 * SECOND);
      await app.message();
      expect(app.outOfDateAfter()).toBeGreaterThan(count * 5 * SECOND);
    }
    expect(app.written).toHaveLength(2);

    // The app stays open and hears nothing more.
    await app.pass(9 * MINUTE);
    expect(app.outOfDateAfter()).toBe(25 * MINUTE);
    await app.pass(20 * MINUTE);
    expect(app.written).toHaveLength(3);
  });

  it("writes the last message's moment when the app leaves the screen, then once a minute", async () => {
    using app = await setup(3);
    await app.pass(3 * MINUTE);
    await app.message();
    await app.setActive(false);
    expect(app.outOfDateAfter()).toBe(13 * MINUTE);

    for (let count = 0; count < 60; count += 1) {
      await app.pass(5 * SECOND);
      await app.message();
    }
    expect(app.written).toHaveLength(2 + 5);
    expect(app.outOfDateAfter()).toBeGreaterThanOrEqual(17 * MINUTE);
  });

  it("writes a refused state again with the next message", async () => {
    using app = await setup(1);
    app.refuse(new Error("no shared storage yet"));
    await expect(app.message(0, { title: "Renamed example" })).rejects.toThrow();
    app.refuse(null);
    await app.message();
    expect(app.rows()[0]?.threadTitle).toBe("Renamed example");
  });
});
