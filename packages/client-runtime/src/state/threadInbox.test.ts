import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createInboxReturnTracker,
  isThreadWorking,
  sortInboxThreadsByReturn,
} from "./threadInbox.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { presentThreadShell } from "./models.ts";
import { hasUnseenCompletion, isThreadUnread, resolveThreadListStatus } from "./threadStatus.ts";

const environmentId = EnvironmentId.make("environment-1");

function thread(id: string, working: boolean) {
  return {
    id: ThreadId.make(id),
    environmentId,
    createdAt: "2026-06-01T00:00:00.000Z",
    unsettledAt: null,
    latestRun: null,
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    runtime: working
      ? {
          status: "running" as const,
          activeRunId: null,
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerName: "Codex",
          lastError: null,
          updatedAt: "2026-06-01T00:00:00.000Z",
        }
      : null,
  };
}

describe("createInboxReturnTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });
  it("stamps a thread when it stops working, but never on the first observation", () => {
    const tracker = createInboxReturnTracker();
    const first = tracker.observe([thread("a", true), thread("b", false)]);
    expect(first.returnedAt(thread("a", true))).toBeUndefined();
    expect(first.returnedAt(thread("b", false))).toBeUndefined();

    const held = tracker.observe([thread("a", false), thread("b", false)]);
    vi.advanceTimersByTime(2_000);
    const second = tracker.observe([thread("a", false), thread("b", false)]);
    expect(second.returnedAt(thread("a", false))).toBeDefined();
    expect(second.returnedAt(thread("b", false))).toBeUndefined();
    expect(tracker.returnedAt(thread("a", false))).toBe(second.returnedAt(thread("a", false)));
    // An earlier observation keeps its answer, so lists built from it stay valid.
    expect(held.isWorking(thread("a", false))).toBe(true);
    expect(held.returnedAt(thread("a", false))).toBeUndefined();
  });

  it("holds only placement, then expires and notifies without another shell event", () => {
    const tracker = createInboxReturnTracker();
    const notify = vi.fn();
    const unsubscribe = tracker.subscribe(notify);
    tracker.observe([thread("a", true)]);
    tracker.observe([thread("a", false)]);
    expect(isThreadWorking(thread("a", false))).toBe(false);
    expect(tracker.isWorking(thread("a", false))).toBe(true);
    vi.advanceTimersByTime(1_999);
    tracker.observe([thread("a", false)]);
    expect(tracker.isWorking(thread("a", false))).toBe(true);
    expect(tracker.returnedAt(thread("a", false))).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(tracker.isWorking(thread("a", false))).toBe(false);
    expect(tracker.returnedAt(thread("a", false))).toBe(12_000);
    expect(notify).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("cancels a transient return on resume and grants a fresh grace after the next finish", () => {
    const tracker = createInboxReturnTracker();
    tracker.observe([thread("a", false)]);
    expect(tracker.isWorking(thread("a", false))).toBe(false);
    tracker.observe([thread("a", true)]);
    expect(tracker.isWorking(thread("a", true))).toBe(true);
    tracker.observe([thread("a", false)]);
    vi.advanceTimersByTime(1_500);
    tracker.observe([thread("a", true)]);
    vi.advanceTimersByTime(1_000);
    expect(tracker.returnedAt(thread("a", true))).toBeUndefined();
    tracker.observe([thread("a", false)]);
    vi.advanceTimersByTime(1_999);
    expect(tracker.isWorking(thread("a", false))).toBe(true);
    vi.advanceTimersByTime(1);
    expect(tracker.returnedAt(thread("a", false))).toBe(14_500);
  });

  it.each([
    { hasPendingApprovals: true },
    { runtime: thread("a", true).runtime, pendingGuestMessageCount: 1 },
    { pinnedAt: "2026-06-01T00:00:01Z" },
  ])("ends a grace immediately for attention or manual placement: %j", (change) => {
    const tracker = createInboxReturnTracker();
    tracker.observe([thread("a", true)]);
    tracker.observe([thread("a", false)]);
    tracker.observe([{ ...thread("a", false), ...change }]);
    expect(tracker.isWorking(thread("a", false))).toBe(false);
    expect(tracker.returnedAt(thread("a", false))).toBe(10_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps manual placement until the next return, even above a thread moved to the top", () => {
    const moved = {
      ...thread("moved", false),
      activeOrderKey: "t",
      activeOrderAt: "2026-06-02T00:00:00Z",
    };
    const top = { ...moved, id: ThreadId.make("top"), activeOrderKey: "0n" };
    const middle = thread("middle", false);
    expect(sortInboxThreadsByReturn([moved, middle, top])).toEqual([top, middle, moved]);

    const returned = {
      ...moved,
      latestRun: {
        runId: RunId.make("next"),
        status: "completed" as const,
        assistantMessageId: null,
        requestedAt: "2026-06-02T01:00:00Z",
        startedAt: "2026-06-02T01:00:00Z",
        completedAt: "2026-06-02T01:00:01Z",
      },
    };
    expect(sortInboxThreadsByReturn([middle, top, returned])).toEqual([returned, top, middle]);

    const tracker = createInboxReturnTracker();
    vi.setSystemTime(Date.parse(returned.latestRun.completedAt) + 100);
    tracker.observe([{ ...moved, ...thread("moved", true) }]);
    tracker.observe([returned]);
    vi.advanceTimersByTime(2_000);
    expect(tracker.returnedAt(returned)).toBe(Date.parse(returned.latestRun.completedAt));

    // A move after the return wins, even when its server stamp reads older than the return.
    tracker.observe([{ ...returned, activeOrderAt: "2026-06-02T01:00:00Z" }]);
    expect(tracker.returnedAt(returned)).toBeUndefined();
  });

  it("stamps only stable returns and sorts them in their actual return order", () => {
    const tracker = createInboxReturnTracker();
    const a = { ...thread("a", false), createdAt: "1970-01-01T00:00:00Z" };
    const b = { ...thread("b", false), createdAt: "1970-01-01T00:00:00Z" };
    tracker.observe([thread("a", true), thread("b", true)]);
    tracker.observe([a, thread("b", true)]);
    vi.advanceTimersByTime(500);
    tracker.observe([a, b]);
    vi.advanceTimersByTime(1_500);
    expect(tracker.returnedAt(a)).toBe(12_000);
    expect(tracker.returnedAt(b)).toBeUndefined();
    vi.advanceTimersByTime(500);
    expect(sortInboxThreadsByReturn([a, b], tracker.returnedAt).map((entry) => entry.id)).toEqual([
      "b",
      "a",
    ]);
  });
});

describe("sortInboxThreadsByReturn", () => {
  const at = (hour: number) => `2026-06-01T${String(hour).padStart(2, "0")}:00:00.000Z`;
  const ran = (hour: number) => ({
    runId: RunId.make(`run-${hour}`),
    status: "completed" as const,
    assistantMessageId: null,
    requestedAt: at(hour),
    startedAt: at(hour),
    completedAt: at(hour),
  });
  const group = { id: "group", name: "Group" };

  it("holds a group at the place its origin had when the group formed", () => {
    // A move saved before the origin's last return no longer holds.
    const origin = {
      ...thread("origin", false),
      createdAt: at(9),
      latestRun: ran(11),
      activeOrderKey: "m",
      activeOrderAt: at(10),
      group,
    };
    const other = { ...thread("other", false), createdAt: at(10) };
    const child = { ...thread("child", false), createdAt: at(12), group };
    const order = (threads: (typeof origin | typeof other)[]) =>
      sortInboxThreadsByReturn(threads).map((entry) => entry.id);
    expect(order([origin, other, child])).toEqual(["origin", "child", "other"]);
    // The origin's next run neither lifts it above a newer row nor drops it to its creation.
    const newer = { ...thread("newer", false), createdAt: at(13) };
    expect(order([{ ...origin, latestRun: ran(14) }, other, child, newer])).toEqual([
      "newer",
      "origin",
      "child",
      "other",
    ]);
    const idle = { ...origin, id: ThreadId.make("idle"), latestRun: null, activeOrderKey: null };
    expect(order([idle, other, child])).toEqual(["other", "idle", "child"]);
  });
});

describe("isThreadUnread", () => {
  it.each([
    { captain: "done", tasks: [], status: "ready" },
    {
      captain: "waiting",
      tasks: [{ taskId: "worker", kind: "subagent" as const }],
      status: "waiting",
    },
  ] as const)(
    "follows the last visible message of a $captain captain, not its quiet runs",
    ({ tasks, status }) => {
      const at = (minute: string) => DateTime.makeUnsafe(`2026-12-02T13:${minute}:00.000Z`);
      const unread = (latestRunQuiet: boolean, lastResultAt: DateTime.Utc | null) => {
        const shell = presentThreadShell(environmentId, {
          ...v2ThreadShell,
          captain: { promotedAt: "2026-12-02T12:00:00.000Z" },
          status: "completed",
          latestRunId: RunId.make("run"),
          latestRunCompletedAt: at("55"),
          lastVisitedAt: at("52"),
          pendingBackgroundTasks: [...tasks],
          latestRunQuiet,
          lastResultAt,
        });
        expect(resolveThreadListStatus(shell)).toBe(status);
        expect(isThreadUnread(shell)).toBe(hasUnseenCompletion(shell));
        return isThreadUnread(shell);
      };
      expect(unread(true, at("50"))).toBe(false);
      expect(unread(true, null)).toBe(false);
      expect(unread(true, at("54"))).toBe(true);
      expect(unread(false, at("50"))).toBe(true);
    },
  );
});

describe("resolveThreadListStatus", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };
  const idle = { hasPendingApprovals: false, hasPendingUserInput: false, runtime: null };

  it("prioritizes awaiting input over a running runtime, below approval", () => {
    expect(
      resolveThreadListStatus({
        ...idle,
        hasPendingUserInput: true,
        runtime,
        blockedOnThreadWait: true,
      }),
    ).toBe("input");
    expect(
      resolveThreadListStatus({
        ...idle,
        hasPendingApprovals: true,
        hasPendingUserInput: true,
        blockedOnThreadWait: true,
        runtime,
      }),
    ).toBe("approval");
  });

  it("reports worktree setup as preparing, and failed only while the latest run failed", () => {
    expect(
      resolveThreadListStatus({
        ...idle,
        runtime: { ...runtime, status: "preparing" as const },
      }),
    ).toBe("preparing");
    expect(
      resolveThreadListStatus({
        ...idle,
        runtime: { ...runtime, status: "failed" as const, lastError: "boom" },
      }),
    ).toBe("failed");
    expect(
      resolveThreadListStatus({
        ...idle,
        runtime: { ...runtime, status: "completed" as const, lastError: "persisted" },
      }),
    ).toBe("ready");
    expect(
      resolveThreadListStatus({
        ...idle,
        runtime: { ...runtime, status: "idle" as const, lastError: "persisted" },
      }),
    ).toBe("waiting");
  });
});

describe("sortInboxThreadsByReturn", () => {
  const finishedThread = (
    id: string,
    options: {
      createdAt: string;
      completedAt?: string | null;
      pendingUserInputAt?: string | null;
    },
  ) => ({
    ...thread(id, false),
    createdAt: options.createdAt,
    pendingUserInputAt: options.pendingUserInputAt ?? null,
    latestRun:
      options.completedAt === undefined
        ? null
        : {
            runId: RunId.make(`run:${id}`),
            status: "completed" as const,
            requestedAt: options.createdAt,
            startedAt: options.createdAt,
            completedAt: options.completedAt,
            assistantMessageId: null,
          },
  });

  it("supports ordering from longest waiting to shortest waiting as well as most recently done", () => {
    const oldest = finishedThread("oldest", {
      createdAt: "2026-06-01T08:00:00.000Z",
      completedAt: "2026-06-01T09:00:00.000Z",
    });
    const middle = finishedThread("middle", {
      createdAt: "2026-06-01T08:30:00.000Z",
      completedAt: null,
      pendingUserInputAt: "2026-06-01T10:30:00.000Z",
    });
    const newest = finishedThread("newest", {
      createdAt: "2026-06-01T07:00:00.000Z",
      completedAt: "2026-06-01T11:45:00.000Z",
    });

    expect(
      sortInboxThreadsByReturn([middle, oldest, newest], undefined, "recent").map((t) => t.id),
    ).toEqual(["newest", "middle", "oldest"]);

    expect(
      sortInboxThreadsByReturn([middle, oldest, newest], undefined, "longest_waiting").map(
        (t) => t.id,
      ),
    ).toEqual(["oldest", "middle", "newest"]);
  });

  it("supports ordering by user's last authored message and by thread creation time", () => {
    const olderCreatedRecentMsg = {
      ...finishedThread("older-created-recent-msg", {
        createdAt: "2026-06-01T07:00:00.000Z",
        completedAt: "2026-06-01T09:00:00.000Z",
      }),
      latestUserAuthoredMessageAt: "2026-06-01T12:00:00.000Z",
      latestUserMessageAt: "2026-06-01T12:00:00.000Z",
    };
    const newerCreatedOlderMsg = {
      ...finishedThread("newer-created-older-msg", {
        createdAt: "2026-06-01T10:00:00.000Z",
        completedAt: "2026-06-01T12:30:00.000Z",
      }),
      latestUserAuthoredMessageAt: "2026-06-01T10:30:00.000Z",
      // An agent steer advanced latestUserMessageAt, which must NOT override user-authored time.
      latestUserMessageAt: "2026-06-01T12:45:00.000Z",
    };
    const scheduledNoHumanMsg = {
      ...finishedThread("scheduled-no-human-msg", {
        createdAt: "2026-06-01T11:30:00.000Z",
        completedAt: "2026-06-01T11:35:00.000Z",
      }),
      latestUserAuthoredMessageAt: null,
      latestUserMessageAt: "2026-06-01T11:30:00.000Z",
    };

    expect(
      sortInboxThreadsByReturn(
        [scheduledNoHumanMsg, newerCreatedOlderMsg, olderCreatedRecentMsg],
        undefined,
        "last_user_message",
      ).map((t) => t.id),
    ).toEqual(["older-created-recent-msg", "newer-created-older-msg", "scheduled-no-human-msg"]);

    expect(
      sortInboxThreadsByReturn(
        [olderCreatedRecentMsg, newerCreatedOlderMsg, scheduledNoHumanMsg],
        undefined,
        "created_at",
      ).map((t) => t.id),
    ).toEqual(["scheduled-no-human-msg", "newer-created-older-msg", "older-created-recent-msg"]);
  });
});
