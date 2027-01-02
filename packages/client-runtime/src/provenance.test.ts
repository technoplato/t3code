import { describe, expect, it } from "vite-plus/test";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROVENANCE_SCHEMA_VERSION, type Provenance } from "@t3tools/contracts/provenance";

import {
  collectProvenanceFileSpans,
  formatProvenanceSpanRange,
  formatProvenanceSummarySpans,
  formatProvenanceTimestamp,
  parseProvenanceThreadTarget,
  provenanceLineageLabel,
  provenancePrimaryPrompt,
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

  it("parses t3-thread://v2 deep links and falls back safely when redacted", () => {
    expect(
      parseProvenanceThreadTarget("t3-thread://v2/env-9/thread-42", "env-1", "fallback"),
    ).toEqual({
      environmentId: "env-9",
      threadId: "thread-42",
    });
    expect(parseProvenanceThreadTarget("t3-thread://redacted", "env-1", "fallback")).toEqual({
      environmentId: "env-1",
      threadId: "fallback",
    });
  });
});
