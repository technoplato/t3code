import { describe, expect, it } from "vite-plus/test";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { CheckpointRef, MessageId, RunId, ThreadId } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import {
  Note,
  NoteJson,
  PROVENANCE_SCHEMA_VERSION,
  Provenance,
  ProvenanceJson,
  ProvenanceLookupInput,
  ProvenanceLookupResult,
} from "./provenance.ts";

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
  fileRanges: [{ path: "apps/server/src/provenance/ProvenanceService.ts", startLine: 1, endLine: 42 }],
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
    const encodedTurn = Schema.encodeSync(ProvenanceJson)(sampleTurn);
    const decodedTurn = Schema.decodeUnknownSync(ProvenanceJson)(encodedTurn);
    expect(decodedTurn).toEqual(sampleTurn);

    const encodedCommit = Schema.encodeSync(ProvenanceJson)(sampleCommit);
    const decodedCommit = Schema.decodeUnknownSync(ProvenanceJson)(encodedCommit);
    expect(decodedCommit).toEqual(sampleCommit);
  });

  it("rejects mismatched schemaVersion and invalid commit variant without commitSha", () => {
    const decode = Schema.decodeUnknownExit(Provenance);
    expect(Exit.isFailure(decode({ ...sampleTurn, schemaVersion: 2 }))).toBe(true);
    expect(Exit.isFailure(decode({ ...sampleCommit, commitSha: null }))).toBe(true);
    expect(Exit.isFailure(decode({ ...sampleTurn, kind: "unknown" }))).toBe(true);
  });

  it("round-trips Git Notes payload and lookup RPC payloads", () => {
    const note: Note = {
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      kind: "commit",
      commitSha: sampleCommit.commitSha,
      recordedAt: sampleCommit.recordedAt,
      entries: [sampleCommit],
    };
    const encoded = Schema.encodeSync(NoteJson)(note);
    expect(Schema.decodeUnknownSync(NoteJson)(encoded)).toEqual(note);

    const lookupInput = Schema.decodeUnknownSync(ProvenanceLookupInput)({
      cwd: "/repo",
      relativePath: "src/index.ts",
      line: 12,
      limit: 10,
    });
    expect(lookupInput.line).toBe(12);

    const lookupResult = Schema.decodeUnknownSync(ProvenanceLookupResult)({
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      entries: [sampleCommit, sampleTurn],
      source: "merged",
    });
    expect(lookupResult.entries).toHaveLength(2);
  });
});
