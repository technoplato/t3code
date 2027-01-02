import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import { describe, expect, it } from "vite-plus/test";

import {
  createAutoReadRepliesTracker,
  selectSpeakableReplies,
  type AutoReadReplyInput,
} from "./readAloudReplies.ts";

type Structure = NonNullable<Parameters<typeof selectSpeakableReplies>[0]>;
type Entry = {
  readonly run: string;
  readonly says?: string;
  /** Sent to the user with `message_user`. */
  readonly sends?: string;
  readonly id: string;
  readonly streaming?: boolean;
};

function thread(
  runs: Record<string, string>,
  entries: ReadonlyArray<Entry>,
  captain: { readonly promotedAt: string } | null = null,
): Structure {
  return {
    thread: { captain },
    runs: Object.entries(runs).map(([id, status]) => ({ id, status })),
    messages: entries.flatMap(({ id, says, streaming = false }) =>
      says === undefined ? [] : [{ id, role: "assistant", text: says, streaming }],
    ),
    visibleTurnItems: entries.map(({ id, run, sends, streaming = false }) => ({
      item:
        sends === undefined
          ? {
              id: `item-${id}`,
              type: "assistant_message",
              messageId: id,
              runId: run,
              streaming,
              updatedAt: "2026-12-31T12:00:00.000Z",
            }
          : {
              id,
              type: "dynamic_tool",
              status: "completed",
              runId: run,
              toolName: "mcp__t3-code__message_user",
              output: { sentMessage: sends },
              updatedAt: "2026-12-31T12:00:00.000Z",
            },
    })),
  } as unknown as Structure;
}

describe("selectSpeakableReplies", () => {
  it("offers auto-read only the last reply of a finished run", () => {
    const midTurn = [
      { run: "r1", id: "m1", says: "First answer" },
      { run: "r2", id: "m2", says: "Let me look." },
    ];
    const running = selectSpeakableReplies(thread({ r1: "completed", r2: "running" }, midTurn));
    expect(running.latest).toEqual({ id: "m1", text: "First answer" });
    expect(running.latestFinished).toMatchObject({ id: "m1", runId: "r1" });
    expect(running.finishedRunIds).toEqual(["r1"]);

    const answered = [...midTurn, { run: "r2", id: "m3", says: "All done." }];
    const finished = selectSpeakableReplies(thread({ r1: "completed", r2: "completed" }, answered));
    expect(finished.latest).toEqual({ id: "m3", text: "All done." });
    expect(finished.latestFinished).toMatchObject({ id: "m3", runId: "r2" });

    // The run can finish just before the last of its text arrives.
    const arriving = selectSpeakableReplies(
      thread({ r1: "completed", r2: "completed" }, [
        ...midTurn,
        { run: "r2", id: "m3", says: "All", streaming: true },
      ]),
    );
    expect(arriving.latestFinished).toMatchObject({ runId: "r1" });
    expect(arriving.finishedRunIds).toEqual(["r1"]);
  });

  it("speaks of a captain only what it sent the user", () => {
    const captain = { promotedAt: "2026-12-31T00:00:00.000Z" };
    const hidden = [
      { run: "r1", id: "sent-1", sends: "Both fixes are in." },
      { run: "r1", id: "m1", says: "Now I wait for the worker." },
      { run: "r2", id: "m2", says: "The worker reported. Nothing to tell." },
    ];
    const replies = selectSpeakableReplies(
      thread({ r1: "completed", r2: "completed" }, hidden, captain),
    );
    expect(replies.latest).toEqual({ id: "sent-1", text: "Both fixes are in." });
    expect(replies.latestFinished).toMatchObject({ id: "sent-1", runId: "r1" });
    // Its silent run still counts as heard, for when the thread stops being a captain.
    expect(replies.finishedRunIds).toEqual(["r1", "r2"]);
  });

  it("has nothing before the thread loads, and never brings back a rolled-back run", () => {
    expect(selectSpeakableReplies(null).latest).toBeNull();
    const replies = selectSpeakableReplies(
      thread({ r1: "completed", r2: "rolled_back" }, [
        { run: "r1", id: "m1", says: "Kept" },
        { run: "r2", id: "m2", says: "Undone" },
      ]),
    );
    expect(replies.latest).toEqual({ id: "m1", text: "Kept" });
    expect(replies.latestFinished).toMatchObject({ runId: "r1" });
  });
});

describe("createAutoReadRepliesTracker", () => {
  const settings = { ...DEFAULT_READ_ALOUD_SETTINGS, autoReadReplies: true };
  const upTo = (count: number) =>
    selectSpeakableReplies(
      thread(
        Object.fromEntries(
          Array.from({ length: count }, (_, index) => [`r${index + 1}`, "completed"]),
        ),
        Array.from({ length: count }, (_, index) => ({
          run: `r${index + 1}`,
          id: `m${index + 1}`,
          says: `Reply ${index + 1}`,
        })),
      ),
    );
  function listen() {
    const decide = createAutoReadRepliesTracker();
    let input: AutoReadReplyInput = {
      threadKey: "env:t1",
      hydrated: true,
      active: true,
      settings,
      isDictating: false,
      replies: upTo(1),
    };
    return (change: Partial<AutoReadReplyInput> = {}) => {
      input = { ...input, ...change };
      const decision = decide(input);
      return decision.action === "speak" ? decision.id : decision.action;
    };
  }

  it("speaks each reply that finishes in view once, and none of the history", () => {
    const next = listen();
    expect(next()).toBe("none");
    expect(next({ replies: upTo(2) })).toBe("env:t1:m2");
    expect(next({ replies: upTo(2) })).toBe("none");
  });

  it("stays quiet about what arrived while the thread was cached or catching up", () => {
    const next = listen();
    expect(next({ hydrated: false })).toBe("none");
    expect(next({ hydrated: true, replies: upTo(3) })).toBe("none");
    expect(next({ replies: upTo(4) })).toBe("env:t1:m4");
    // The device slept: the catch-up arrives before, or together with, the live status.
    expect(next({ hydrated: false })).toBe("none");
    expect(next({ replies: upTo(5) })).toBe("none");
    expect(next({ hydrated: true, replies: upTo(6) })).toBe("none");
    expect(next({ replies: upTo(7) })).toBe("env:t1:m7");
  });

  it("counts a reply that finished in a hidden tab as heard", () => {
    const next = listen();
    next();
    expect(next({ active: false })).toBe("none");
    expect(next({ replies: upTo(2) })).toBe("none");
    expect(next({ active: true })).toBe("none");
    expect(next({ replies: upTo(3) })).toBe("env:t1:m3");
  });

  it("does not repeat an older reply after a rollback", () => {
    const next = listen();
    next({ replies: upTo(3) });
    expect(next({ replies: upTo(2) })).toBe("none");
  });

  it("says nothing new when a captain's hidden turns are shown or the role ends", () => {
    const entries = [
      { run: "r1", id: "sent-1", sends: "Done." },
      { run: "r2", id: "m2", says: "Waiting." },
    ];
    const runs = { r1: "completed", r2: "completed" };
    const captain = { promotedAt: "2026-12-31T00:00:00.000Z" };
    const next = listen();
    next({ replies: selectSpeakableReplies(thread(runs, entries, captain)) });
    expect(next({ replies: selectSpeakableReplies(thread(runs, entries)) })).toBe("none");
  });

  it("stops for another thread, dictation, and turning read aloud off, and skips those replies", () => {
    const next = listen();
    next();
    expect(next({ isDictating: true, replies: upTo(2) })).toBe("stop");
    expect(next({ isDictating: false })).toBe("none");
    expect(next({ settings: { ...settings, provider: "off" }, replies: upTo(3) })).toBe("stop");
    expect(next({ settings })).toBe("none");
    expect(next({ threadKey: "env:t2", replies: upTo(4) })).toBe("stop");
    expect(next()).toBe("none");
  });
});
