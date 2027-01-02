import { describe, expect, it } from "vite-plus/test";

import {
  countThreadHistoryFilterMatches,
  EMPTY_THREAD_HISTORY_FILTERS,
  filterThreadHistoryItems,
  isExcludedFromThreadHistoryShell,
  matchesThreadHistoryFilter,
  mergeThreadNavigationHistories,
  resolveThreadHistoryRows,
  shellOpensToThreadVisits,
  THREAD_NAVIGATION_HISTORY_LIMIT,
  toggleThreadHistoryFilter,
  type ThreadHistoryFilterSubject,
} from "./threadNavigationHistory.ts";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";

interface SampleRow extends ThreadHistoryFilterSubject {
  readonly id: string;
}

const SAMPLE_ROWS: ReadonlyArray<SampleRow> = [
  { id: "done-unread", statusKind: "done", readState: "unread", isSnoozed: false },
  { id: "done-read", statusKind: "done", readState: "read", isSnoozed: false },
  { id: "done-snoozed-unread", statusKind: "done", readState: "unread", isSnoozed: true },
  { id: "done-snoozed-read", statusKind: "done", readState: "read", isSnoozed: true },
  { id: "working-active", statusKind: "working", readState: null, isSnoozed: false },
  { id: "waiting-snoozed", statusKind: "waiting", readState: null, isSnoozed: true },
  { id: "failed-unread", statusKind: "failed", readState: "unread", isSnoozed: false },
  { id: "stopped-read", statusKind: "stopped", readState: "read", isSnoozed: false },
];

const ids = (rows: ReadonlyArray<SampleRow>) => rows.map((row) => row.id);

describe("thread history multi-filter", () => {
  it("toggles filters independently in canonical order", () => {
    const withUnread = toggleThreadHistoryFilter(EMPTY_THREAD_HISTORY_FILTERS, "unread");
    expect(withUnread).toEqual(["unread"]);

    const withDoneAndUnread = toggleThreadHistoryFilter(withUnread, "done");
    expect(withDoneAndUnread).toEqual(["done", "unread"]);

    const withDoneOnly = toggleThreadHistoryFilter(withDoneAndUnread, "unread");
    expect(withDoneOnly).toEqual(["done"]);

    const cleared = toggleThreadHistoryFilter(withDoneOnly, "done");
    expect(cleared).toEqual([]);
  });

  it("supports Done, Unread, Done+Unread, Working, Snoozed, and multi-axis combinations", () => {
    expect(
      ids(filterThreadHistoryItems(SAMPLE_ROWS, EMPTY_THREAD_HISTORY_FILTERS, (r) => r)),
    ).toEqual(ids(SAMPLE_ROWS));

    // Just Done (includes both read & unread, snoozed & unsnoozed)
    expect(ids(filterThreadHistoryItems(SAMPLE_ROWS, ["done"], (r) => r))).toEqual([
      "done-unread",
      "done-read",
      "done-snoozed-unread",
      "done-snoozed-read",
    ]);

    // Just Unread (includes Done+Unread and Failed+Unread)
    expect(ids(filterThreadHistoryItems(SAMPLE_ROWS, ["unread"], (r) => r))).toEqual([
      "done-unread",
      "done-snoozed-unread",
      "failed-unread",
    ]);

    // Done + Unread (AND across independent axes)
    expect(ids(filterThreadHistoryItems(SAMPLE_ROWS, ["done", "unread"], (r) => r))).toEqual([
      "done-unread",
      "done-snoozed-unread",
    ]);

    // Done + Unread + Snoozed (3-way AND)
    expect(
      ids(filterThreadHistoryItems(SAMPLE_ROWS, ["done", "unread", "snoozed"], (r) => r)),
    ).toEqual(["done-snoozed-unread"]);

    // Working (includes working, preparing, waiting)
    expect(ids(filterThreadHistoryItems(SAMPLE_ROWS, ["working"], (r) => r))).toEqual([
      "working-active",
      "waiting-snoozed",
    ]);
    expect(
      matchesThreadHistoryFilter({ statusKind: "preparing", readState: null, isSnoozed: false }, [
        "working",
      ]),
    ).toBe(true);

    // Snoozed alone
    expect(ids(filterThreadHistoryItems(SAMPLE_ROWS, ["snoozed"], (r) => r))).toEqual([
      "done-snoozed-unread",
      "done-snoozed-read",
      "waiting-snoozed",
    ]);

    // Done + Working (OR within status axis, never collapses to 0)
    expect(ids(filterThreadHistoryItems(SAMPLE_ROWS, ["done", "working"], (r) => r))).toEqual([
      "done-unread",
      "done-read",
      "done-snoozed-unread",
      "done-snoozed-read",
      "working-active",
      "waiting-snoozed",
    ]);
  });

  it("computes faceted counts across active orthogonal axes", () => {
    expect(
      countThreadHistoryFilterMatches(SAMPLE_ROWS, EMPTY_THREAD_HISTORY_FILTERS, (r) => r),
    ).toEqual({
      total: 8,
      done: 4,
      unread: 3,
      working: 2,
      snoozed: 3,
    });

    // When Done is selected, Unread shows 2 (Done+Unread), Snoozed shows 2 (Done+Snoozed),
    // while Working still shows 2 (same status axis, unions if also toggled).
    expect(countThreadHistoryFilterMatches(SAMPLE_ROWS, ["done"], (r) => r)).toEqual({
      total: 8,
      done: 4,
      unread: 2,
      working: 2,
      snoozed: 2,
    });

    // When Done + Unread are both selected, Snoozed previews 1 (Done+Unread+Snoozed).
    expect(countThreadHistoryFilterMatches(SAMPLE_ROWS, ["done", "unread"], (r) => r)).toEqual({
      total: 8,
      done: 2,
      unread: 2,
      working: 0,
      snoozed: 1,
    });
  });
});

describe("thread history shell exclusion", () => {
  const env = EnvironmentId.make("env-1");
  const proj = ProjectId.make("proj-1");
  const makeShell = (
    id: string,
    lineage?: {
      readonly relationshipToParent: "fork" | "subagent" | null;
      readonly sideChat?: boolean;
      readonly workflowStep?: boolean;
      readonly hidden?: boolean;
    },
  ) => ({
    environmentId: env,
    id: ThreadId.make(id),
    projectId: proj,
    title: id,
    archivedAt: null,
    deletedAt: null,
    lineage,
    opens: { openedAt: 1_000, score: 1, picks: [] },
  });

  it("excludes subagents, side chats, workflow steps, hidden, and unvisited threads", () => {
    const listed = makeShell("thread-listed", { relationshipToParent: null });
    const fork = makeShell("thread-fork", { relationshipToParent: "fork" });
    const subagent = makeShell("thread-sub", { relationshipToParent: "subagent" });
    const sideChat = makeShell("thread-side", { relationshipToParent: null, sideChat: true });
    const workflow = makeShell("thread-wf", { relationshipToParent: null, workflowStep: true });
    const hidden = makeShell("thread-hidden", { relationshipToParent: null, hidden: true });
    const delegatedById = makeShell("thread:delegated-task:123", { relationshipToParent: null });
    const unvisited = {
      ...makeShell("thread-unvisited", { relationshipToParent: null }),
      opens: null,
    };

    expect(isExcludedFromThreadHistoryShell(listed)).toBe(false);
    expect(isExcludedFromThreadHistoryShell(fork)).toBe(false);
    expect(isExcludedFromThreadHistoryShell(subagent)).toBe(true);
    expect(isExcludedFromThreadHistoryShell(sideChat)).toBe(true);
    expect(isExcludedFromThreadHistoryShell(workflow)).toBe(true);
    expect(isExcludedFromThreadHistoryShell(hidden)).toBe(true);
    expect(isExcludedFromThreadHistoryShell(delegatedById)).toBe(true);

    const allShells = [
      listed,
      fork,
      subagent,
      sideChat,
      workflow,
      hidden,
      delegatedById,
      unvisited,
    ];
    expect(shellOpensToThreadVisits(allShells).map((entry) => entry.threadId)).toEqual([
      "thread-listed",
      "thread-fork",
    ]);

    const rows = resolveThreadHistoryRows({
      history: [listed, fork, subagent, sideChat, workflow, hidden, delegatedById].map(
        (shell, idx) => ({
          environmentId: env,
          threadId: shell.id,
          projectId: proj,
          title: shell.title,
          visitedAt: 500 - idx,
        }),
      ),
      shells: allShells,
      hiddenThreadKeys: new Set(),
      hidingAnywhere: false,
      currentThread: null,
    });
    expect(rows.map((row) => row.threadId)).toEqual(["thread-listed", "thread-fork"]);
  });

  it("filters archived and excluded entries before truncating to the 30-item history limit", () => {
    const validShells = Array.from({ length: THREAD_NAVIGATION_HISTORY_LIMIT }, (_, idx) =>
      makeShell(`thread-valid-${idx}`, { relationshipToParent: null }),
    );
    const archivedShells = Array.from({ length: 10 }, (_, idx) => ({
      ...makeShell(`thread-archived-${idx}`, { relationshipToParent: null }),
      archivedAt: "2026-12-01T00:00:00.000Z",
    }));
    const merged = mergeThreadNavigationHistories(
      [
        archivedShells.map((shell, idx) => ({
          environmentId: env,
          threadId: shell.id,
          projectId: proj,
          title: shell.title,
          visitedAt: 2_000 + idx,
        })),
        validShells.map((shell, idx) => ({
          environmentId: env,
          threadId: shell.id,
          projectId: proj,
          title: shell.title,
          visitedAt: 1_000 + idx,
        })),
      ],
      { limit: null },
    );
    const rows = resolveThreadHistoryRows({
      history: merged,
      shells: [...archivedShells, ...validShells],
      hiddenThreadKeys: new Set(),
      hidingAnywhere: false,
      currentThread: null,
    });
    expect(rows).toHaveLength(THREAD_NAVIGATION_HISTORY_LIMIT);
    expect(rows.at(-1)?.threadId).toBe("thread-valid-0");
  });
});
