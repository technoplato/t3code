import { describe, expect, it } from "vite-plus/test";

import {
  countThreadHistoryFilterMatches,
  EMPTY_THREAD_HISTORY_FILTERS,
  filterThreadHistoryItems,
  matchesThreadHistoryFilter,
  toggleThreadHistoryFilter,
  type ThreadHistoryFilterSubject,
} from "./threadNavigationHistory.ts";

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
