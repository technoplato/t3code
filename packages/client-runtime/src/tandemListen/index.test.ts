import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  TandemListenLine,
  TandemListenStatus,
  TandemListenStreamEvent,
} from "@t3tools/contracts/tandemListen";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import {
  EMPTY_TANDEM_LISTEN_STATUS,
  deriveTandemListenThreadState,
  extractStoppedTandemDraftForThread,
  formatTandemListenTranscript,
  mergeTandemTranscriptIntoDraft,
  resolveTandemListenStatus,
} from "./index.ts";

const threadA = ThreadId.make("thread-a");
const threadB = ThreadId.make("thread-b");

const sampleLine = (id: string, text: string): TandemListenLine => ({
  id,
  text,
  speaker: "🎩",
  recordingId: "rec-655",
  folder: "655",
  device: "phone",
  segmentId: id,
  index: 100,
  startSeconds: 12.5,
  at: "2027-01-02T05:43:30.000Z",
  link: "https://og.pisspoursoftware.xyz/recording/rec-655/section/seg-1?t=12.50",
});

describe("client-runtime tandemListen", () => {
  it("resolves freshest status from stream events with query fallback", () => {
    const queryStatus: TandemListenStatus = {
      ...EMPTY_TANDEM_LISTEN_STATUS,
      available: true,
    };
    const streamStatus: TandemListenStatus = {
      ...queryStatus,
      active: true,
      threadId: threadA,
      lines: [sampleLine("seg-1", "Ship this")],
    };
    const streamEvent: TandemListenStreamEvent = {
      type: "line.appended",
      threadId: threadA,
      line: sampleLine("seg-1", "Ship this"),
      status: streamStatus,
    };

    expect(resolveTandemListenStatus(null, AsyncResult.success(queryStatus))).toEqual(queryStatus);
    expect(
      resolveTandemListenStatus(AsyncResult.success(streamEvent), AsyncResult.success(queryStatus)),
    ).toEqual(streamStatus);
    expect(resolveTandemListenStatus(null, null)).toEqual(EMPTY_TANDEM_LISTEN_STATUS);
  });

  it("derives visibility, active-thread ownership, and preview text cleanly", () => {
    const activeStatus: TandemListenStatus = {
      ...EMPTY_TANDEM_LISTEN_STATUS,
      available: true,
      active: true,
      threadId: threadA,
      lines: [sampleLine("seg-1", "First line."), sampleLine("seg-2", "Second line.")],
    };

    const onA = deriveTandemListenThreadState({
      status: activeStatus,
      threadId: threadA,
      enabled: true,
    });
    expect(onA.visible).toBe(true);
    expect(onA.listeningHere).toBe(true);
    expect(onA.listeningElsewhere).toBe(false);
    expect(onA.lineCount).toBe(2);
    expect(onA.previewText).toBe("First line. Second line.");

    const onB = deriveTandemListenThreadState({
      status: activeStatus,
      threadId: threadB,
      enabled: true,
    });
    expect(onB.visible).toBe(true);
    expect(onB.listeningHere).toBe(false);
    expect(onB.listeningElsewhere).toBe(true);
    expect(onB.lines).toEqual([]);

    const disabled = deriveTandemListenThreadState({
      status: activeStatus,
      threadId: threadA,
      enabled: false,
    });
    expect(disabled.visible).toBe(false);

    const unavailable = deriveTandemListenThreadState({
      status: EMPTY_TANDEM_LISTEN_STATUS,
      threadId: threadA,
      enabled: true,
    });
    expect(unavailable.visible).toBe(false);
  });

  it("formats and merges captured transcript text into composer drafts cleanly", () => {
    expect(
      formatTandemListenTranscript([
        sampleLine("1", "  Hello world. "),
        sampleLine("2", "How are you?"),
      ]),
    ).toBe("Hello world. How are you?");

    expect(mergeTandemTranscriptIntoDraft("", "Hello world.")).toBe("Hello world.");
    expect(mergeTandemTranscriptIntoDraft("Prefix", "Hello world.")).toBe("Prefix Hello world.");
    expect(mergeTandemTranscriptIntoDraft("Prefix ", "Hello world.")).toBe("Prefix Hello world.");
  });

  it("extracts stopped unsent transcript drafts only for the matching thread", () => {
    const unsentEvent: TandemListenStreamEvent = {
      type: "session.stopped",
      status: { ...EMPTY_TANDEM_LISTEN_STATUS, available: true },
      result: {
        stopped: true,
        sent: false,
        threadId: threadA,
        text: "Leave this in draft",
        lineCount: 1,
        messageId: null,
        runId: null,
        firstSegment: null,
        lastSegment: null,
      },
    };
    const sentEvent: TandemListenStreamEvent = {
      ...unsentEvent,
      result: { ...unsentEvent.result, sent: true },
    };

    expect(extractStoppedTandemDraftForThread(unsentEvent, threadA)?.text).toBe(
      "Leave this in draft",
    );
    expect(extractStoppedTandemDraftForThread(unsentEvent, threadB)).toBeNull();
    expect(extractStoppedTandemDraftForThread(sentEvent, threadA)).toBeNull();
  });
});
