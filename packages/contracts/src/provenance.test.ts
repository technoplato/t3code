import { describe, expect, it } from "vite-plus/test";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { CheckpointRef, MessageId, RunId, ThreadId } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import {
  HttpsUrl,
  MessageMoment,
  Note,
  NoteJson,
  PROVENANCE_SCHEMA_VERSION,
  Provenance,
  ProvenanceFilesInput,
  ProvenanceFilesResult,
  ProvenanceJson,
  ProvenanceLookupInput,
  ProvenanceLookupResult,
  ProvenanceMessageMomentsInput,
  ProvenanceMessageMomentsResult,
  ProvenanceMessageMomentsStreamEvent,
  ProvenanceSubscribeMessageMomentsInput,
  ScrubbedNote,
  ScrubbedNoteJson,
} from "./provenance.ts";

const encodeProvenanceJson = Schema.encodeSync(ProvenanceJson);
const decodeProvenanceJson = Schema.decodeSync(ProvenanceJson);
const decodeProvenanceExit = Schema.decodeUnknownExit(Provenance);
const encodeNoteJson = Schema.encodeSync(NoteJson);
const decodeNoteJson = Schema.decodeSync(NoteJson);
const encodeScrubbedNoteJson = Schema.encodeSync(ScrubbedNoteJson);
const decodeLookupInput = Schema.decodeSync(ProvenanceLookupInput);
const decodeLookupInputExit = Schema.decodeUnknownExit(ProvenanceLookupInput);
const decodeLookupResult = Schema.decodeSync(ProvenanceLookupResult);
const decodeFilesInput = Schema.decodeSync(ProvenanceFilesInput);
const decodeFilesResult = Schema.decodeSync(ProvenanceFilesResult);

const sampleTurn: Provenance = {
  id: "turn:run-1:repo-hash",
  schemaVersion: PROVENANCE_SCHEMA_VERSION,
  kind: "turn",
  repoDir: "/repo/.git",
  cwd: "/repo",
  branch: "main",
  commitSha: null,
  threadId: ThreadId.make("thread-worker"),
  threadLink: "t3-thread://v2/env-1/thread-worker",
  rootThreadId: ThreadId.make("thread-captain"),
  rootThreadLink: "t3-thread://v2/env-1/thread-captain",
  ancestorChain: [
    {
      threadId: ThreadId.make("thread-captain"),
      title: "captain t3",
      link: "t3-thread://v2/env-1/thread-captain",
      role: "captain",
      createdBy: "user",
    },
    {
      threadId: ThreadId.make("thread-worker"),
      title: "Implement provenance",
      link: "t3-thread://v2/env-1/thread-worker",
      role: "worker",
      createdBy: "agent",
    },
  ],
  runId: RunId.make("run-1"),
  checkpointRef: CheckpointRef.make("refs/t3/orchestration-v2/checkpoints/abc/ordinal/1"),
  providerInstanceId: ProviderInstanceId.make("antigravity_sl"),
  model: "gemini-4-neon",
  promptText: "Track end-to-end provenance across all providers.",
  prompts: [
    {
      messageId: MessageId.make("msg-1"),
      threadId: ThreadId.make("thread-captain"),
      threadLink: "t3-thread://v2/env-1/thread-captain",
      text: "Track end-to-end provenance across all providers.",
      createdAt: "2027-01-02T01:15:05.462Z",
    },
  ],
  fileRanges: [
    { path: "apps/server/src/provenance/ProvenanceService.ts", startLine: 1, endLine: 42 },
  ],
  tandemMoments: [
    {
      recordingId: "d92e9aac-701b-430f-9545-051d0a7d10aa",
      title: "Recording 655",
      sectionId: "01a2d3f4-f5fc-74c8-8c74-1552a9189d81",
      timestampSec: 10948.51,
      url: "https://og.pisspoursoftware.xyz/recording/d92e9aac-701b-430f-9545-051d0a7d10aa/section/01a2d3f4-f5fc-74c8-8c74-1552a9189d81?t=10948.51",
      excerpt: "Basically I would like any change I make to be co-located.",
      speaker: "🎩",
    },
  ],
  recordedAt: "2027-01-02T01:20:00.000Z",
};

const sampleCommit: Provenance = {
  ...sampleTurn,
  id: "commit:abc1234",
  kind: "commit",
  commitSha: "abc1234def5678901234567890abcdef12345678",
  commitSubject: "feat(provenance): record turn and commit provenance",
  sourceTurnIds: [sampleTurn.id],
};

describe("Provenance versioned ADT contracts", () => {
  it("round-trips turn and commit ADT variants through JSON schema", () => {
    const encodedTurn = encodeProvenanceJson(sampleTurn);
    const decodedTurn = decodeProvenanceJson(encodedTurn);
    expect(decodedTurn).toEqual(sampleTurn);

    const encodedCommit = encodeProvenanceJson(sampleCommit);
    const decodedCommit = decodeProvenanceJson(encodedCommit);
    expect(decodedCommit).toEqual(sampleCommit);
  });

  it("rejects mismatched schemaVersion, invalid commit variant, non-https moment URLs, and non-hex commitSha", () => {
    expect(Exit.isFailure(decodeProvenanceExit({ ...sampleTurn, schemaVersion: 2 }))).toBe(true);
    expect(Exit.isFailure(decodeProvenanceExit({ ...sampleCommit, commitSha: null }))).toBe(true);
    expect(Exit.isFailure(decodeProvenanceExit({ ...sampleTurn, kind: "unknown" }))).toBe(true);

    for (const unsafeUrl of [
      "javascript:alert(1)",
      "http://og.pisspoursoftware.xyz/recording/1",
      "file:///etc/passwd",
      "data:text/html,hi",
    ]) {
      expect(
        Exit.isFailure(
          decodeProvenanceExit({
            ...sampleTurn,
            tandemMoments: [{ ...sampleTurn.tandemMoments[0]!, url: unsafeUrl }],
          }),
        ),
      ).toBe(true);
    }

    for (const badSha of ["--option", "abc%", "a_b_c", "HEAD", "xyz1234", "123"]) {
      expect(Exit.isFailure(decodeLookupInputExit({ cwd: "/repo", commitSha: badSha }))).toBe(true);
    }
    expect(Exit.isSuccess(decodeLookupInputExit({ cwd: "/repo", commitSha: "abc1234" }))).toBe(
      true,
    );
  });

  it("round-trips full and allow-list scrubbed Git Notes plus RPC lookup/files payloads", () => {
    const fullNote: Note = {
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      kind: "commit",
      privacy: "local",
      commitSha: sampleCommit.commitSha,
      recordedAt: sampleCommit.recordedAt,
      entries: [sampleCommit],
    };
    expect(decodeNoteJson(encodeNoteJson(fullNote))).toEqual(fullNote);

    const scrubbedNote: ScrubbedNote = {
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      kind: "commit",
      privacy: "scrub",
      commitSha: sampleCommit.commitSha,
      recordedAt: sampleCommit.recordedAt,
      entries: [
        {
          id: sampleCommit.id,
          schemaVersion: PROVENANCE_SCHEMA_VERSION,
          kind: "commit",
          commitSha: sampleCommit.commitSha,
          branch: sampleCommit.branch,
          model: sampleCommit.model,
          fileRanges: sampleCommit.fileRanges,
          recordedAt: sampleCommit.recordedAt,
        },
      ],
    };
    const rawScrubbed = encodeScrubbedNoteJson(scrubbedNote);
    expect(rawScrubbed).not.toMatch(/tandem|scribe|\/Users\/|repoDir|checkpointRef|threadId/i);
    expect(decodeNoteJson(rawScrubbed)).toEqual(scrubbedNote);

    const lookupInput = decodeLookupInput({
      cwd: "/repo",
      relativePath: "src/index.ts",
      line: 12,
      limit: 10,
    });
    expect(lookupInput.line).toBe(12);

    const lookupResult = decodeLookupResult({
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      entries: [sampleCommit, sampleTurn],
      source: "merged",
    });
    expect(lookupResult.entries).toHaveLength(2);

    const filesInput = decodeFilesInput({ cwd: "/repo", relativePaths: ["src/a.ts", "src/b.ts"] });
    expect(filesInput.relativePaths).toEqual(["src/a.ts", "src/b.ts"]);
    const filesResult = decodeFilesResult({
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      paths: ["src/a.ts"],
    });
    expect(filesResult.paths).toEqual(["src/a.ts"]);

    const decodeMoment = Schema.decodeUnknownSync(MessageMoment);
    const decodeMomentsInput = Schema.decodeUnknownSync(ProvenanceMessageMomentsInput);
    const decodeMomentsResult = Schema.decodeUnknownSync(ProvenanceMessageMomentsResult);

    const moment = decodeMoment({
      id: "moment:sent:msg-1:rec-657",
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      kind: "sent",
      threadId: ThreadId.make("thread-1"),
      messageId: "msg-1",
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
    });
    expect(moment.recordingNumber).toBe(657);

    expect(() =>
      decodeMoment({
        ...moment,
        url: "javascript:alert(1)",
      }),
    ).toThrow();
    expect(() =>
      decodeMoment({
        ...moment,
        kind: "other",
      }),
    ).toThrow();

    const momentsInput = decodeMomentsInput({
      threadId: ThreadId.make("thread-1"),
      messageIds: ["msg-1"],
    });
    expect(momentsInput.messageIds).toEqual(["msg-1"]);
    const momentsResult = decodeMomentsResult({
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      moments: [moment],
    });
    expect(momentsResult.moments).toHaveLength(1);

    const decodeSubInput = Schema.decodeUnknownSync(ProvenanceSubscribeMessageMomentsInput);
    const decodeStreamEvent = Schema.decodeUnknownSync(ProvenanceMessageMomentsStreamEvent);
    expect(decodeSubInput({ threadId: ThreadId.make("thread-1") }).threadId).toBe("thread-1");
    const snapshot = decodeStreamEvent({
      kind: "snapshot",
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      moments: [moment],
    });
    expect(snapshot.kind).toBe("snapshot");
    const delta = decodeStreamEvent({
      kind: "delta",
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      moments: [moment],
    });
    expect(delta.kind).toBe("delta");
    expect(() =>
      decodeStreamEvent({
        kind: "unknown",
        schemaVersion: PROVENANCE_SCHEMA_VERSION,
        moments: [],
      }),
    ).toThrow();
  });
});
