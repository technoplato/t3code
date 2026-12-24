import { threadKey } from "@t3tools/client-runtime/state/entities";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  mergeThreadNavigationHistories,
  resolveThreadHistoryRows,
  shellOpensToThreadVisits,
  THREAD_NAVIGATION_HISTORY_LIMIT,
  withoutThreadVisit,
  withThreadVisit,
  type ThreadVisit,
  type ThreadVisitDetails,
} from "./threadNavigationHistory";

const LOCAL = EnvironmentId.make("local");
const REMOTE = EnvironmentId.make("remote");

function details(
  threadId: string,
  overrides: Partial<ThreadVisitDetails> = {},
): ThreadVisitDetails {
  return {
    environmentId: LOCAL,
    threadId: ThreadId.make(threadId),
    projectId: ProjectId.make("project"),
    title: threadId,
    ...overrides,
  };
}

function visits(...threadIds: ReadonlyArray<string>): ReadonlyArray<ThreadVisit> {
  return threadIds.map((threadId, index) => ({
    ...details(threadId),
    visitedAt: 100 - index,
  }));
}

const ids = (history: ReadonlyArray<ThreadVisitDetails>) =>
  history.map((entry) => `${entry.environmentId}:${entry.threadId}`);

describe("thread navigation history", () => {
  it("moves a revisited thread to the top and keeps one entry per environment and thread", () => {
    const revisited = withThreadVisit(visits("a", "b", "c"), details("c"), 200);
    expect(ids(revisited)).toEqual(["local:c", "local:a", "local:b"]);
    expect(revisited[0]?.visitedAt).toBe(200);

    // The same thread id on another environment is another thread.
    const elsewhere = withThreadVisit(revisited, details("c", { environmentId: REMOTE }), 300);
    expect(ids(elsewhere)).toEqual(["remote:c", "local:c", "local:a", "local:b"]);
  });

  it("drops the oldest visit past the limit", () => {
    const full = visits(
      ...Array.from({ length: THREAD_NAVIGATION_HISTORY_LIMIT }, (_, index) => `t${index}`),
    );
    const next = withThreadVisit(full, details("new"), 200);
    expect(next).toHaveLength(THREAD_NAVIGATION_HISTORY_LIMIT);
    expect(next[0]?.threadId).toBe("new");
    expect(ids(next)).not.toContain(`local:t${THREAD_NAVIGATION_HISTORY_LIMIT - 1}`);
  });

  it("refreshes the title and project of the thread on top without counting a new visit, unless refreshTimestamp is set", () => {
    const history = withThreadVisit(visits("a"), details("b", { title: "New thread" }), 200);
    const titled = withThreadVisit(
      history,
      details("b", { title: "Fix the login bug", projectId: ProjectId.make("moved") }),
      999,
    );
    expect(titled).toEqual([
      { ...details("b"), title: "Fix the login bug", projectId: "moved", visitedAt: 200 },
      history[1],
    ]);

    const revisited = withThreadVisit(
      titled,
      details("b", { title: "Fix the login bug", projectId: ProjectId.make("moved") }),
      1_500,
      { refreshTimestamp: true },
    );
    expect(revisited[0]?.visitedAt).toBe(1_500);
  });

  it("removes only the named thread", () => {
    const history = [
      ...visits("a", "b"),
      { ...details("a", { environmentId: REMOTE }), visitedAt: 1 },
    ];
    expect(ids(withoutThreadVisit(history, details("a")))).toEqual(["local:b", "remote:a"]);
  });
});

describe("thread history rows", () => {
  const at = "2026-01-01T00:00:00.000Z";
  const shell = (
    threadId: string,
    overrides: { title?: string; archivedAt?: string; deletedAt?: string } = {},
  ) => ({
    environmentId: LOCAL,
    id: ThreadId.make(threadId),
    projectId: ProjectId.make("live-project"),
    title: overrides.title ?? threadId,
    archivedAt: overrides.archivedAt ?? null,
    deletedAt: overrides.deletedAt ?? null,
  });
  const history = visits("open", "live", "settled", "archived", "deleted", "tagged");
  const base = {
    history,
    shells: [
      shell("open"),
      shell("live", { title: "Live title" }),
      shell("archived", { archivedAt: at }),
      shell("deleted", { deletedAt: at }),
      shell("tagged"),
    ],
    hiddenThreadKeys: new Set([threadKey(details("tagged"))]),
    hidingAnywhere: false,
    currentThread: { environmentId: LOCAL, threadId: ThreadId.make("open") },
  };

  it("features the current thread first, shows live titles, keeps threads the shell leaves out, and drops the rest", () => {
    expect(
      resolveThreadHistoryRows(base).map((row) => [
        row.threadId,
        row.title,
        row.projectId,
        row.isCurrent,
      ]),
    ).toEqual([
      ["open", "open", "live-project", true],
      ["live", "Live title", "live-project", false],
      // Never pruned for being unlisted: it shows what was stored at the visit.
      ["settled", "settled", "project", false],
    ]);
  });

  it("leaves unlisted threads out while an environment hides tagged threads", () => {
    expect(
      resolveThreadHistoryRows({ ...base, hidingAnywhere: true }).map((row) => row.threadId),
    ).toEqual(["open", "live"]);
  });

  it("merges local, server, and shell open histories by recency and excludes deleted or archived opens", () => {
    const localHistory: ReadonlyArray<ThreadVisit> = [
      { ...details("shared", { title: "Local title" }), visitedAt: 300 },
      { ...details("local-only"), visitedAt: 100 },
    ];
    const serverHistory: ReadonlyArray<ThreadVisit> = [
      { ...details("shared", { title: "Server title" }), visitedAt: 300 },
      { ...details("remote-recent", { environmentId: REMOTE }), visitedAt: 500 },
    ];
    const shellVisits = shellOpensToThreadVisits([
      {
        ...shell("opened-live", { title: "Opened on desktop" }),
        opens: { openedAt: 400, score: 1, picks: [] },
      },
      {
        ...shell("archived-open", { archivedAt: at }),
        opens: { openedAt: 900, score: 1, picks: [] },
      },
      {
        ...shell("deleted-open", { deletedAt: at }),
        opens: { openedAt: 950, score: 1, picks: [] },
      },
      {
        ...shell("never-opened"),
        opens: null,
      },
    ]);

    const merged = mergeThreadNavigationHistories([localHistory, serverHistory, shellVisits]);
    expect(merged.map((entry) => [entry.environmentId, entry.threadId, entry.title])).toEqual([
      [REMOTE, "remote-recent", "remote-recent"],
      [LOCAL, "opened-live", "Opened on desktop"],
      // First source (local) wins ties.
      [LOCAL, "shared", "Local title"],
      [LOCAL, "local-only", "local-only"],
    ]);
  });

  it("excludes subagent threads from resolved history rows and shell open conversions", () => {
    const subagentShell = {
      ...shell("custom-subagent", { title: "Subagent worker" }),
      lineage: { relationshipToParent: "subagent" as const },
      opens: { openedAt: 999, score: 5, picks: [] },
    };
    const subagentVisits = visits(
      "live",
      "custom-subagent",
      "thread:subagent:abc123",
      "thread:delegated-task:xyz789",
    );

    expect(
      resolveThreadHistoryRows({
        history: subagentVisits,
        shells: [shell("live", { title: "Live title" }), subagentShell],
        hiddenThreadKeys: new Set(),
        hidingAnywhere: false,
        currentThread: null,
      }).map((row) => row.threadId),
    ).toEqual(["live"]);

    expect(
      shellOpensToThreadVisits([
        {
          ...shell("opened-live", { title: "Opened" }),
          lineage: { relationshipToParent: null },
          opens: { openedAt: 400, score: 1, picks: [] },
        },
        subagentShell,
      ]).map((entry) => entry.threadId),
    ).toEqual(["opened-live"]);
  });

  it("orders history strictly by deduplicated temporal visit order and ignores background activity or unvisited shells", () => {
    const now = Date.parse("2026-12-16T15:55:00.000Z");
    const min = 60 * 1000;
    const hr = 60 * min;
    const rows = resolveThreadHistoryRows({
      history: [
        { ...details("visited-recently"), visitedAt: now - 10 * min },
        { ...details("finished-after-old-visit"), visitedAt: now - 19 * hr },
        { ...details("finished-after-old-visit"), visitedAt: now - 20 * hr },
        { ...details("quiet-old"), visitedAt: now - 21 * hr },
      ],
      shells: [
        {
          ...shell("visited-recently", { title: "Visited 10m ago" }),
          latestRun: {
            runId: "run-1" as never,
            status: "completed",
            requestedAt: new Date(now - 12 * min).toISOString(),
            startedAt: new Date(now - 12 * min).toISOString(),
            completedAt: new Date(now - 6 * min).toISOString(),
            assistantMessageId: null,
          },
        },
        {
          ...shell("finished-after-old-visit", { title: "Insurance fix" }),
          latestRun: {
            runId: "run-2" as never,
            status: "completed",
            requestedAt: new Date(now - 4 * min).toISOString(),
            startedAt: new Date(now - 4 * min).toISOString(),
            completedAt: new Date(now - 2 * min).toISOString(),
            assistantMessageId: null,
          },
        },
        {
          ...shell("quiet-old", { title: "Old thread" }),
          opens: { openedAt: now - 1 * min, score: 2, picks: [] },
          latestRun: {
            runId: "run-3" as never,
            status: "completed",
            requestedAt: new Date(now - 21 * hr).toISOString(),
            startedAt: new Date(now - 21 * hr).toISOString(),
            completedAt: new Date(now - 21 * hr).toISOString(),
            assistantMessageId: null,
          },
        },
        {
          ...shell("unvisited-just-finished", { title: "Notified just now" }),
          latestRun: {
            runId: "run-4" as never,
            status: "completed",
            requestedAt: new Date(now - 3 * min).toISOString(),
            startedAt: new Date(now - 3 * min).toISOString(),
            completedAt: new Date(now - 1 * min).toISOString(),
            assistantMessageId: null,
          },
        },
      ],
      hiddenThreadKeys: new Set(),
      hidingAnywhere: false,
      currentThread: null,
    });

    // Server-tracked `opens.openedAt` (1m ago on `quiet-old`) promotes it to #1; background
    // run completions never reorder history and unvisited threads stay out of history.
    expect(rows.map((row) => row.threadId)).toEqual([
      "quiet-old",
      "visited-recently",
      "finished-after-old-visit",
    ]);
    expect(rows[0]?.visitedAt).toBe(now - 1 * min);
  });

  it("supports sorting history by last user message and by thread creation time while keeping current first", () => {
    const t = (iso: string) => Date.parse(iso);
    const history: ReadonlyArray<ThreadVisit> = [
      { ...details("current-thread"), visitedAt: t("2026-12-23T14:00:00.000Z") },
      { ...details("visited-first-old-msg"), visitedAt: t("2026-12-23T13:55:00.000Z") },
      { ...details("older-visit-newest-msg"), visitedAt: t("2026-12-23T13:10:00.000Z") },
      { ...details("newest-created-no-msg"), visitedAt: t("2026-12-23T13:20:00.000Z") },
    ];
    const shells = [
      {
        ...shell("current-thread"),
        createdAt: "2026-12-20T10:00:00.000Z",
        latestUserAuthoredMessageAt: "2026-12-20T10:05:00.000Z",
      },
      {
        ...shell("visited-first-old-msg"),
        createdAt: "2026-12-21T10:00:00.000Z",
        latestUserAuthoredMessageAt: "2026-12-22T09:00:00.000Z",
      },
      {
        ...shell("older-visit-newest-msg"),
        createdAt: "2026-12-22T08:00:00.000Z",
        latestUserAuthoredMessageAt: "2026-12-23T13:00:00.000Z",
      },
      {
        ...shell("newest-created-no-msg"),
        createdAt: "2026-12-23T12:00:00.000Z",
        latestUserAuthoredMessageAt: null,
      },
    ];
    const currentThread = { environmentId: LOCAL, threadId: ThreadId.make("current-thread") };

    expect(
      resolveThreadHistoryRows({
        history,
        shells,
        hiddenThreadKeys: new Set(),
        hidingAnywhere: false,
        currentThread,
        sortOrder: "last_user_message",
      }).map((row) => row.threadId),
    ).toEqual([
      "current-thread",
      "older-visit-newest-msg",
      "visited-first-old-msg",
      "newest-created-no-msg",
    ]);

    expect(
      resolveThreadHistoryRows({
        history,
        shells,
        hiddenThreadKeys: new Set(),
        hidingAnywhere: false,
        currentThread,
        sortOrder: "created_at",
      }).map((row) => row.threadId),
    ).toEqual([
      "current-thread",
      "newest-created-no-msg",
      "older-visit-newest-msg",
      "visited-first-old-msg",
    ]);
  });
});
