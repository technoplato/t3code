import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  classifyThreadOpeningLifecycle,
  findThreadScrollPosition,
  hasNewAnswerSinceLastVisit,
  mergeThreadScrollPositions,
  resolveThreadOpeningTarget,
  THREAD_SCROLL_POSITIONS_LIMIT,
  threadScrollAnchorFromViewItems,
  withoutThreadScrollPosition,
  withThreadScrollPosition,
  type ThreadScrollPositionEntry,
} from "./threadScrollPosition.ts";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const thread1 = ThreadId.make("thread-1");
const thread2 = ThreadId.make("thread-2");

function saved(
  overrides: Partial<ThreadScrollPositionEntry> & { updatedAt: number },
): ThreadScrollPositionEntry {
  return {
    environmentId: envA,
    threadId: thread1,
    atEnd: false,
    itemId: "msg-10",
    from: 0.35,
    ...overrides,
  };
}

describe("threadScrollPosition", () => {
  it("merges scroll positions by newest updatedAt across devices and respects explicit atEnd tombstones", () => {
    const macScrolled = saved({ itemId: "msg-12", from: 0.42, updatedAt: 1_000 });
    const iphoneReturnedToEnd = saved({ atEnd: true, updatedAt: 2_000 });
    const staleIpad = saved({ itemId: "msg-3", from: 0.1, updatedAt: 500 });

    const merged = mergeThreadScrollPositions([
      [macScrolled],
      [iphoneReturnedToEnd],
      [
        staleIpad,
        saved({ environmentId: envB, threadId: thread2, itemId: "msg-9", updatedAt: 1_500 }),
      ],
    ]);

    expect(findThreadScrollPosition(merged, { environmentId: envA, threadId: thread1 })).toEqual({
      environmentId: envA,
      threadId: thread1,
      atEnd: true,
      updatedAt: 2_000,
    });
    expect(findThreadScrollPosition(merged, { environmentId: envB, threadId: thread2 })).toEqual({
      environmentId: envB,
      threadId: thread2,
      atEnd: false,
      itemId: "msg-9",
      from: 0.35,
      updatedAt: 1_500,
    });
  });

  it("caps stored positions and removes deleted threads", () => {
    let list: ReadonlyArray<ThreadScrollPositionEntry> = [];
    for (let i = 0; i < THREAD_SCROLL_POSITIONS_LIMIT + 5; i += 1) {
      list = withThreadScrollPosition(
        list,
        saved({ threadId: ThreadId.make(`t-${i}`), updatedAt: i + 1 }),
      );
    }
    expect(list).toHaveLength(THREAD_SCROLL_POSITIONS_LIMIT);
    expect(list[0]?.threadId).toBe(`t-${THREAD_SCROLL_POSITIONS_LIMIT + 4}`);

    const afterRemove = withoutThreadScrollPosition(list, {
      environmentId: envA,
      threadId: ThreadId.make(`t-${THREAD_SCROLL_POSITIONS_LIMIT + 4}`),
    });
    expect(afterRemove).toHaveLength(THREAD_SCROLL_POSITIONS_LIMIT - 1);
  });

  it("extracts a clamped hundredths anchor from visible viewport items", () => {
    expect(threadScrollAnchorFromViewItems([])).toBeNull();
    expect(
      threadScrollAnchorFromViewItems([
        { id: "msg-7", from: 0.346 },
        { id: "msg-8", from: 0 },
      ]),
    ).toEqual({ itemId: "msg-7", from: 0.35 });
  });

  it("opens to the beginning of the latest assistant message when a new unseen answer arrived", () => {
    const target = resolveThreadOpeningTarget({
      hasExplicitJump: false,
      latestRun: { completedAt: "2026-12-10T10:05:00.000Z", status: "completed" },
      lastVisitedAt: "2026-12-10T10:00:00.000Z",
      latestAssistantMessage: { id: "msg-new-answer", createdAt: "2026-12-10T10:04:50.000Z" },
      savedScrollPosition: saved({
        itemId: "msg-older",
        from: 0.5,
        updatedAt: Date.parse("2026-12-10T09:59:00.000Z"),
      }),
    });

    expect(target).toEqual({
      kind: "new-answer",
      itemId: "msg-new-answer",
      from: null,
    });
  });

  it("restores the remembered scroll position when there is no newer unseen answer", () => {
    const target = resolveThreadOpeningTarget({
      hasExplicitJump: false,
      latestRun: { completedAt: "2026-12-10T10:00:00.000Z", status: "completed" },
      lastVisitedAt: "2026-12-10T10:05:00.000Z",
      latestAssistantMessage: { id: "msg-latest", createdAt: "2026-12-10T09:59:00.000Z" },
      savedScrollPosition: saved({
        itemId: "msg-middle",
        from: 0.42,
        updatedAt: Date.parse("2026-12-10T10:04:00.000Z"),
      }),
    });

    expect(target).toEqual({
      kind: "remembered",
      itemId: "msg-middle",
      from: 0.42,
      updatedAt: Date.parse("2026-12-10T10:04:00.000Z"),
    });
  });

  it("honors a cross-device scroll recorded after the new answer even if lastVisitedAt lagged", () => {
    const answerAt = "2026-12-10T10:05:00.000Z";
    const target = resolveThreadOpeningTarget({
      hasExplicitJump: false,
      latestRun: { completedAt: answerAt, status: "completed" },
      lastVisitedAt: "2026-12-10T10:00:00.000Z",
      latestAssistantMessage: { id: "msg-new", createdAt: answerAt },
      savedScrollPosition: saved({
        itemId: "msg-new",
        from: 0.65,
        updatedAt: Date.parse("2026-12-10T10:06:00.000Z"),
      }),
    });

    expect(target).toEqual({
      kind: "remembered",
      itemId: "msg-new",
      from: 0.65,
      updatedAt: Date.parse("2026-12-10T10:06:00.000Z"),
    });
  });

  it("prioritizes explicit message jumps and falls back to end when saved atEnd is true", () => {
    expect(
      resolveThreadOpeningTarget({
        hasExplicitJump: true,
        latestRun: { completedAt: "2026-12-10T10:05:00.000Z", status: "completed" },
        lastVisitedAt: "2026-12-10T10:00:00.000Z",
        latestAssistantMessage: { id: "msg-new", createdAt: "2026-12-10T10:05:00.000Z" },
        savedScrollPosition: saved({ updatedAt: 100 }),
      }),
    ).toEqual({ kind: "explicit" });

    expect(
      resolveThreadOpeningTarget({
        hasExplicitJump: false,
        latestRun: { completedAt: "2026-12-10T10:00:00.000Z", status: "completed" },
        lastVisitedAt: "2026-12-10T10:05:00.000Z",
        latestAssistantMessage: { id: "msg-latest", createdAt: "2026-12-10T09:59:00.000Z" },
        savedScrollPosition: saved({
          atEnd: true,
          updatedAt: Date.parse("2026-12-10T10:05:00.000Z"),
        }),
      }),
    ).toEqual({ kind: "end" });

    expect(
      hasNewAnswerSinceLastVisit({
        latestRun: { completedAt: "2026-12-10T10:05:00.000Z", status: "interrupted" },
        lastVisitedAt: "2026-12-10T10:00:00.000Z",
        latestAssistantMessage: { id: "msg-1", createdAt: "2026-12-10T09:50:00.000Z" },
        savedScrollPosition: null,
      }),
    ).toBe(false);
  });

  it("never jumps to an older already-read message when the feed is behind a newer completed run", () => {
    // Reproduces imessage app S: shell has Run 11 completed at 16:51:56, cached feed still ends at Run 10 (16:08:50).
    const staleTarget = resolveThreadOpeningTarget({
      hasExplicitJump: false,
      latestRun: {
        runId: "run:11",
        completedAt: "2026-12-11T16:51:56.714Z",
        status: "completed",
      },
      lastVisitedAt: "2026-12-11T16:49:10.765Z",
      assistantMessages: [
        { id: "msg-turn-10", runId: "run:10", createdAt: "2026-12-11T16:08:50.269Z" },
      ],
      savedScrollPosition: saved({
        atEnd: true,
        updatedAt: Date.parse("2026-12-11T16:49:10.000Z"),
      }),
    });
    expect(staleTarget).toEqual({ kind: "end" });

    // Once Run 11 arrives in the feed, it lands at the top of Run 11's answer.
    const syncedTarget = resolveThreadOpeningTarget({
      hasExplicitJump: false,
      latestRun: {
        runId: "run:11",
        completedAt: "2026-12-11T16:51:56.714Z",
        status: "completed",
      },
      lastVisitedAt: "2026-12-11T16:49:10.765Z",
      assistantMessages: [
        { id: "msg-turn-10", runId: "run:10", createdAt: "2026-12-11T16:08:50.269Z" },
        { id: "msg-turn-11", runId: "run:11", createdAt: "2026-12-11T16:51:49.147Z" },
      ],
      savedScrollPosition: saved({
        atEnd: true,
        updatedAt: Date.parse("2026-12-11T16:49:10.000Z"),
      }),
    });
    expect(syncedTarget).toEqual({
      kind: "new-answer",
      itemId: "msg-turn-11",
      from: null,
    });
  });

  it("lands on the first unread turn's terminal answer chronologically when 2+ turns finished while away", () => {
    const target = resolveThreadOpeningTarget({
      hasExplicitJump: false,
      latestRun: {
        runId: "run:12",
        completedAt: "2026-12-11T17:10:00.000Z",
        status: "completed",
      },
      lastVisitedAt: "2026-12-11T16:49:00.000Z",
      assistantMessages: [
        { id: "msg-turn-10", runId: "run:10", createdAt: "2026-12-11T16:08:50.000Z" },
        // Progress update + final answer inside the first unread turn (run:11):
        { id: "msg-turn-11-progress", runId: "run:11", createdAt: "2026-12-11T16:50:10.000Z" },
        { id: "msg-turn-11-final", runId: "run:11", createdAt: "2026-12-11T16:51:49.000Z" },
        // Second unread turn (run:12):
        { id: "msg-turn-12-final", runId: "run:12", createdAt: "2026-12-11T17:09:50.000Z" },
      ],
      savedScrollPosition: null,
    });
    expect(target).toEqual({
      kind: "new-answer",
      itemId: "msg-turn-11-final",
      from: null,
    });
  });

  it("matches an unread completed run's answer even if it began streaming just before lastVisitedAt", () => {
    const target = resolveThreadOpeningTarget({
      hasExplicitJump: false,
      latestRun: {
        runId: "run:11",
        completedAt: "2026-12-11T16:51:56.000Z",
        status: "completed",
      },
      lastVisitedAt: "2026-12-11T16:51:05.000Z",
      assistantMessages: [
        { id: "msg-turn-10", runId: "run:10", createdAt: "2026-12-11T16:08:50.000Z" },
        { id: "msg-turn-11", runId: "run:11", createdAt: "2026-12-11T16:51:00.000Z" },
      ],
      savedScrollPosition: null,
    });
    expect(target).toEqual({
      kind: "new-answer",
      itemId: "msg-turn-11",
      from: null,
    });
  });

  it("routes needs-action, failed-unread, working, woke, and stopped lifecycle states per ADT", () => {
    const messages = [
      { id: "msg-1", runId: "run:1", createdAt: "2026-12-11T10:00:00.000Z" },
      { id: "msg-2", runId: "run:2", createdAt: "2026-12-11T10:05:00.000Z" },
    ];
    const midScroll = saved({
      itemId: "msg-1",
      from: 0.4,
      updatedAt: Date.parse("2026-12-11T10:02:00.000Z"),
    });

    // Approval / Input / Request -> always end
    expect(
      resolveThreadOpeningTarget({
        hasExplicitJump: false,
        lifecycle: "needs-action",
        latestRun: { runId: "run:2", completedAt: "2026-12-11T10:05:00.000Z", status: "completed" },
        lastVisitedAt: "2026-12-11T10:01:00.000Z",
        assistantMessages: messages,
        savedScrollPosition: midScroll,
      }),
    ).toEqual({ kind: "end" });

    // Unseen failure / usage limit -> always end
    expect(
      resolveThreadOpeningTarget({
        hasExplicitJump: false,
        lifecycle: "failed-unread",
        latestRun: { runId: "run:2", completedAt: "2026-12-11T10:05:00.000Z", status: "failed" },
        lastVisitedAt: "2026-12-11T10:01:00.000Z",
        assistantMessages: messages,
        savedScrollPosition: midScroll,
      }),
    ).toEqual({ kind: "end" });

    // Working -> end unless the user scrolled up during this same active run
    expect(
      resolveThreadOpeningTarget({
        hasExplicitJump: false,
        lifecycle: "working",
        latestRun: {
          runId: "run:3",
          startedAt: "2026-12-11T10:10:00.000Z",
          completedAt: null,
          status: "running",
        },
        lastVisitedAt: "2026-12-11T10:06:00.000Z",
        assistantMessages: messages,
        savedScrollPosition: midScroll, // 10:02 < 10:10 run start -> follow live end
      }),
    ).toEqual({ kind: "end" });

    const scrolledDuringActiveRun = saved({
      itemId: "msg-1",
      from: 0.25,
      updatedAt: Date.parse("2026-12-11T10:11:00.000Z"),
    });
    expect(
      resolveThreadOpeningTarget({
        hasExplicitJump: false,
        lifecycle: "working",
        latestRun: {
          runId: "run:3",
          startedAt: "2026-12-11T10:10:00.000Z",
          completedAt: null,
          status: "running",
        },
        lastVisitedAt: "2026-12-11T10:11:00.000Z",
        assistantMessages: messages,
        savedScrollPosition: scrolledDuringActiveRun,
      }),
    ).toEqual({
      kind: "remembered",
      itemId: "msg-1",
      from: 0.25,
      updatedAt: Date.parse("2026-12-11T10:11:00.000Z"),
    });

    // Woke from snooze: remembered if snoozed mid-scroll, else top of latest assistant message
    expect(
      resolveThreadOpeningTarget({
        hasExplicitJump: false,
        lifecycle: "woke",
        latestRun: { runId: "run:2", completedAt: "2026-12-11T10:05:00.000Z", status: "completed" },
        lastVisitedAt: "2026-12-11T10:06:00.000Z",
        assistantMessages: messages,
        savedScrollPosition: midScroll,
      }),
    ).toEqual({
      kind: "remembered",
      itemId: "msg-1",
      from: 0.4,
      updatedAt: Date.parse("2026-12-11T10:02:00.000Z"),
    });

    expect(
      resolveThreadOpeningTarget({
        hasExplicitJump: false,
        lifecycle: "woke",
        latestRun: { runId: "run:2", completedAt: "2026-12-11T10:05:00.000Z", status: "completed" },
        lastVisitedAt: "2026-12-11T10:06:00.000Z",
        assistantMessages: messages,
        savedScrollPosition: saved({
          atEnd: true,
          updatedAt: Date.parse("2026-12-11T10:06:00.000Z"),
        }),
      }),
    ).toEqual({
      kind: "woke-answer",
      itemId: "msg-2",
      from: null,
    });

    // Stopped (interrupted/cancelled) -> remembered or end, never new-answer even with partial assistant text
    expect(
      resolveThreadOpeningTarget({
        hasExplicitJump: false,
        lifecycle: "stopped",
        latestRun: {
          runId: "run:2",
          completedAt: "2026-12-11T10:05:00.000Z",
          status: "interrupted",
        },
        lastVisitedAt: "2026-12-11T10:01:00.000Z",
        assistantMessages: messages,
        savedScrollPosition: null,
      }),
    ).toEqual({ kind: "end" });
  });

  it("classifies thread opening lifecycle consistently across shell states", () => {
    expect(
      classifyThreadOpeningLifecycle({
        hasPendingApprovals: true,
        latestRun: { status: "running", completedAt: null },
        lastVisitedAt: null,
      }),
    ).toBe("needs-action");
    expect(
      classifyThreadOpeningLifecycle({
        runtimeStatus: "running",
        latestRun: { status: "running", completedAt: null },
        lastVisitedAt: null,
      }),
    ).toBe("working");
    expect(
      classifyThreadOpeningLifecycle({
        runtimeStatus: "failed",
        latestRun: { status: "failed", completedAt: "2026-12-11T10:05:00.000Z" },
        lastVisitedAt: "2026-12-11T10:00:00.000Z",
      }),
    ).toBe("failed-unread");
    expect(
      classifyThreadOpeningLifecycle({
        runtimeStatus: "failed",
        latestRun: { status: "failed", completedAt: "2026-12-11T10:05:00.000Z" },
        lastVisitedAt: "2026-12-11T10:06:00.000Z",
      }),
    ).toBe("done");
    expect(
      classifyThreadOpeningLifecycle({
        runtimeStatus: "failed",
        runtimeLastErrorClass: "usage_limit",
        latestRun: { status: "failed", completedAt: "2026-12-11T10:05:00.000Z" },
        lastVisitedAt: "2026-12-11T10:06:00.000Z",
      }),
    ).toBe("failed-unread");
    expect(
      classifyThreadOpeningLifecycle({
        latestRun: { status: "interrupted", completedAt: "2026-12-11T10:05:00.000Z" },
        lastVisitedAt: "2026-12-11T10:00:00.000Z",
      }),
    ).toBe("stopped");
    expect(
      classifyThreadOpeningLifecycle({
        latestRun: { status: "completed", completedAt: "2026-12-11T10:05:00.000Z" },
        lastVisitedAt: "2026-12-11T10:06:00.000Z",
        wokeUnseen: true,
      }),
    ).toBe("woke");
    expect(
      classifyThreadOpeningLifecycle({
        runtimeStatus: "completed",
        latestRun: { status: "completed", completedAt: "2026-12-11T10:05:00.000Z" },
        lastVisitedAt: "2026-12-11T10:00:00.000Z",
      }),
    ).toBe("done");
  });
});
