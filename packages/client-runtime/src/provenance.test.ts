import { describe, expect, it } from "vite-plus/test";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HttpsUrl,
  PROVENANCE_SCHEMA_VERSION,
  type MessageMoment,
  type Provenance,
} from "@t3tools/contracts/provenance";

import {
  applyMessageMomentsStreamEvent,
  collectProvenanceFileSpans,
  collectSettledMomentMessageIds,
  EMPTY_MESSAGE_MOMENTS_MAP,
  formatMessageMomentChipLabel,
  formatProvenanceDisplayText,
  formatProvenanceSpanRange,
  formatProvenanceSummarySpans,
  formatProvenanceTimestamp,
  groupMessageMomentsByMessageId,
  isRedactedProvenanceValue,
  mergeMessageMomentsMap,
  parseProvenanceThreadTarget,
  provenanceLineageLabel,
  provenanceMaskSeed,
  provenancePrimaryPrompt,
  safeProvenanceExternalUrl,
  safeProvenanceMoments,
  shortProvenanceSha,
} from "./provenance.ts";

const sampleEntry: Provenance = {
  id: "commit:abcdef1234567890",
  schemaVersion: PROVENANCE_SCHEMA_VERSION,
  kind: "commit",
  repoDir: "/repo/.git",
  cwd: "/repo",
  branch: "main",
  commitSha: "abcdef1234567890abcdef1234567890abcdef12",
  commitSubject: "feat: add provenance",
  sourceTurnIds: ["turn:1"],
  threadId: ThreadId.make("worker-1"),
  threadLink: "t3-thread://v2/env-1/worker-1",
  rootThreadId: ThreadId.make("captain-1"),
  rootThreadLink: "t3-thread://v2/env-1/captain-1",
  ancestorChain: [
    {
      threadId: ThreadId.make("captain-1"),
      title: "captain t3",
      link: "t3-thread://v2/env-1/captain-1",
      role: "captain",
      createdBy: "user",
    },
    {
      threadId: ThreadId.make("worker-1"),
      title: "Implement #5090",
      link: "t3-thread://v2/env-1/worker-1",
      role: "worker",
      createdBy: "agent",
    },
  ],
  runId: null,
  checkpointRef: null,
  providerInstanceId: null,
  model: "gemini-4-neon",
  promptText: "Track code provenance automatically.",
  prompts: [
    {
      threadId: ThreadId.make("captain-1"),
      threadLink: "t3-thread://v2/env-1/captain-1",
      text: "Track code provenance automatically.",
      createdAt: "2027-01-02T01:15:05.000Z",
    },
  ],
  fileRanges: [
    { path: "src/a.ts", startLine: 10, endLine: 25 },
    { path: "src/a.ts", startLine: 40, endLine: 40 },
    { path: "src/b.ts", startLine: 0, endLine: 0 },
  ],
  tandemMoments: [],
  recordedAt: "2027-01-02T01:20:00.000Z",
};

describe("client-runtime provenance helpers", () => {
  it("formats line spans, timestamps, SHAs, and lineage labels", () => {
    expect(shortProvenanceSha(sampleEntry.commitSha)).toBe("abcdef1");
    expect(shortProvenanceSha(null)).toBeNull();
    expect(formatProvenanceSpanRange({ path: "src/a.ts", startLine: 10, endLine: 25 })).toBe(
      "L10–25",
    );
    expect(formatProvenanceSpanRange({ path: "src/a.ts", startLine: 40, endLine: 40 })).toBe("L40");
    expect(formatProvenanceSpanRange({ path: "src/b.ts", startLine: 0, endLine: 0 })).toBeNull();
    expect(
      formatProvenanceSummarySpans(collectProvenanceFileSpans(sampleEntry, "./src/a.ts")),
    ).toBe("L10–25, L40");
    expect(formatProvenanceTimestamp(10948.51)).toBe("3:02:28");
    expect(formatProvenanceTimestamp(65)).toBe("1:05");
    expect(provenancePrimaryPrompt(sampleEntry)).toBe("Track code provenance automatically.");
    expect(provenanceLineageLabel(sampleEntry)).toBe("captain t3 → Implement #5090");
  });

  it("parses t3-thread://v2 deep links and returns null for redacted links", () => {
    expect(
      parseProvenanceThreadTarget("t3-thread://v2/env-9/thread-42", "env-1", "fallback"),
    ).toEqual({
      environmentId: "env-9",
      threadId: "thread-42",
    });
    expect(parseProvenanceThreadTarget("t3-thread://redacted", "env-1", "fallback")).toBeNull();
    expect(
      parseProvenanceThreadTarget("t3-thread://v2/env-1/redacted", "env-1", "redacted"),
    ).toBeNull();

    const scrubbedEntry: Provenance = {
      ...sampleEntry,
      repoDir: "<redacted>",
      cwd: "<redacted>",
      threadId: ThreadId.make("redacted"),
      threadLink: "t3-thread://redacted",
      rootThreadId: ThreadId.make("redacted"),
      rootThreadLink: "t3-thread://redacted",
      commitSubject: "Scrubbed commit <redacted>",
      promptText: "Prompt from <redacted> with [REDACTED]",
      prompts: [],
      ancestorChain: [],
    };
    expect(isRedactedProvenanceValue("<redacted>")).toBe(true);
    expect(isRedactedProvenanceValue("t3-thread://redacted")).toBe(true);
    expect(isRedactedProvenanceValue("redacted")).toBe(true);
    expect(provenanceMaskSeed(scrubbedEntry)).toBe(sampleEntry.commitSha);

    const maskedPrompt = provenancePrimaryPrompt(scrubbedEntry);
    expect(maskedPrompt).not.toBeNull();
    expect(maskedPrompt).not.toMatch(/<redacted>|\[REDACTED\]/iu);

    const maskedSubject = formatProvenanceDisplayText(
      scrubbedEntry.commitSubject,
      provenanceMaskSeed(scrubbedEntry),
    );
    expect(maskedSubject).not.toBeNull();
    expect(maskedSubject).not.toMatch(/<redacted>/iu);
  });

  it("strictly validates https:// external URLs and produces unique moment keys", () => {
    expect(safeProvenanceExternalUrl("https://og.pisspoursoftware.xyz/recording/1?t=42")).toBe(
      "https://og.pisspoursoftware.xyz/recording/1?t=42",
    );
    expect(safeProvenanceExternalUrl("javascript:alert(1)")).toBeNull();
    expect(safeProvenanceExternalUrl("http://og.pisspoursoftware.xyz/recording/1")).toBeNull();
    expect(safeProvenanceExternalUrl("file:///etc/passwd")).toBeNull();
    expect(safeProvenanceExternalUrl("not a url")).toBeNull();

    const momentsEntry: Provenance = {
      ...sampleEntry,
      tandemMoments: [
        {
          recordingId: "r1",
          timestampSec: 10,
          url: "javascript:alert(1)",
          excerpt: "unsafe",
        },
        {
          recordingId: "r2",
          timestampSec: 20,
          url: "https://og.pisspoursoftware.xyz/recording/r2?t=20",
          excerpt: "safe 1",
        },
        {
          recordingId: "r2",
          timestampSec: 20,
          url: "https://og.pisspoursoftware.xyz/recording/r2?t=20",
          excerpt: "safe dup",
        },
      ],
    };
    const safe = safeProvenanceMoments(momentsEntry, 5);
    expect(safe).toHaveLength(2);
    expect(safe[0]!.key).toBe("https://og.pisspoursoftware.xyz/recording/r2?t=20:1");
    expect(safe[1]!.key).toBe("https://og.pisspoursoftware.xyz/recording/r2?t=20:2");
  });

  it("formats, filters, sorts, and groups MessageMoment chips and collects settled message IDs (#5205)", () => {
    const baseMoment: MessageMoment = {
      id: "moment:sent:m1:rec-657",
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      kind: "sent",
      threadId: ThreadId.make("thread-1"),
      messageId: "m1",
      recordingId: "rec-657",
      recordingNumber: 657,
      segmentId: "seg-187",
      segmentNumber: 187,
      offsetSeconds: 45868.41,
      device: "desktop",
      status: "recording",
      url: HttpsUrl.make(
        "https://og.pisspoursoftware.xyz/recording/rec-657/section/seg-187?t=45868.41",
      ),
      capturedAt: "2027-01-02T02:16:00.000Z",
    };

    expect(formatMessageMomentChipLabel(baseMoment)).toBe("R657 #187 · desktop");
    expect(
      formatMessageMomentChipLabel({
        ...baseMoment,
        recordingNumber: 655,
        segmentId: null,
        segmentNumber: null,
        offsetSeconds: null,
        device: "phone",
      }),
    ).toBe("R655 · phone");
    expect(
      formatMessageMomentChipLabel({
        ...baseMoment,
        recordingNumber: null,
        segmentNumber: null,
        device: null,
        offsetSeconds: 125,
      }),
    ).toBe("2:05");

    const grouped = groupMessageMomentsByMessageId([
      baseMoment,
      {
        ...baseMoment,
        id: "moment:sent:m1:rec-655",
        recordingId: "rec-655",
        recordingNumber: 655,
        segmentId: null,
        segmentNumber: null,
        offsetSeconds: null,
        device: "phone",
        url: HttpsUrl.make("https://og.pisspoursoftware.xyz/recording/rec-655"),
      },
      {
        ...baseMoment,
        id: "moment:sent:m1:unsafe",
        recordingId: "rec-unsafe",
        url: "javascript:alert(1)" as HttpsUrl,
      },
    ]);

    const m1Chips = grouped.get("m1");
    expect(m1Chips).toHaveLength(2);
    expect(m1Chips?.map((c) => c.label)).toEqual(["R655 · phone", "R657 #187 · desktop"]);

    const ids = collectSettledMomentMessageIds([
      { id: "m1" },
      { id: "m2", streaming: true },
      { id: "m3", pending: true },
      { id: "m1" },
      { id: "item-captain-1" },
    ]);
    expect(ids).toEqual(["m1", "item-captain-1"]);
  });

  it("folds snapshot and delta stream events while preserving existing chips and map identity on no-ops", () => {
    const makeMoment = (
      messageId: string,
      recordingNumber: number,
      device: string,
    ): MessageMoment => ({
      id: `moment:sent:${messageId}:rec-${recordingNumber}`,
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      kind: "sent",
      threadId: ThreadId.make("thread-1"),
      messageId,
      recordingId: `rec-${recordingNumber}`,
      recordingNumber,
      segmentId: `seg-${recordingNumber}`,
      segmentNumber: recordingNumber,
      offsetSeconds: 42,
      device,
      status: "recording",
      url: HttpsUrl.make(
        `https://og.pisspoursoftware.xyz/recording/rec-${recordingNumber}/section/seg-${recordingNumber}?t=42`,
      ),
      capturedAt: "2027-01-02T02:16:00.000Z",
    });

    const m1Rec657 = makeMoment("m1", 657, "desktop");
    const m2Rec655 = makeMoment("m2", 655, "phone");
    const m1Rec655 = makeMoment("m1", 655, "phone");

    const afterSnapshot = applyMessageMomentsStreamEvent(EMPTY_MESSAGE_MOMENTS_MAP, {
      kind: "snapshot",
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      moments: [m1Rec657],
    });
    expect(afterSnapshot.get("m1")?.map((c) => c.label)).toEqual(["R657 #657 · desktop"]);

    // Identical reconnect snapshot preserves exact Map reference (zero re-renders / zero flicker).
    const afterReconnect = applyMessageMomentsStreamEvent(afterSnapshot, {
      kind: "snapshot",
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      moments: [m1Rec657],
    });
    expect(afterReconnect).toBe(afterSnapshot);

    // Delta adds m2 and a second recording on m1 without dropping existing m1 chips.
    const afterDelta = applyMessageMomentsStreamEvent(afterSnapshot, {
      kind: "delta",
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      moments: [m2Rec655, m1Rec655],
    });
    expect(afterDelta.get("m1")?.map((c) => c.label)).toEqual([
      "R655 #655 · phone",
      "R657 #657 · desktop",
    ]);
    expect(afterDelta.get("m2")?.map((c) => c.label)).toEqual(["R655 #655 · phone"]);

    // Duplicate or invalid-URL delta keeps exact previous Map reference.
    const afterDupDelta = mergeMessageMomentsMap(afterDelta, [
      m2Rec655,
      {
        ...m2Rec655,
        id: "moment:unsafe",
        recordingId: "rec-bad",
        url: "javascript:alert(1)" as HttpsUrl,
      },
    ]);
    expect(afterDupDelta).toBe(afterDelta);

    // Handles >500 distinct messages cleanly without truncating older history.
    const bulk: MessageMoment[] = [];
    for (let i = 0; i < 650; i += 1) {
      bulk.push(makeMoment(`msg-${i}`, 600 + (i % 10), "desktop"));
    }
    const bulkMap = applyMessageMomentsStreamEvent(EMPTY_MESSAGE_MOMENTS_MAP, {
      kind: "snapshot",
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      moments: bulk,
    });
    expect(bulkMap.size).toBe(650);
    expect(bulkMap.get("msg-0")).toHaveLength(1);
    expect(bulkMap.get("msg-649")).toHaveLength(1);
  });
});
