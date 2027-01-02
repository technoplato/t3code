import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { buildTandemRecordingUrl, findTandemMoments } from "./tandemMoments.ts";

describe("tandemMoments", () => {
  it.effect(
    "matches active Tandem recordings within the lookback window using read-only fixtures",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const recordingsRoot = yield* fs.makeTempDirectoryScoped({ prefix: "tandem-rec-" });

        const recStartMs = Date.parse("2027-01-02T01:00:00.000Z");
        const recDir = path.join(recordingsRoot, "655 — 2027-01-02 — d92e9aac");
        yield* fs.makeDirectory(recDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(recDir, "meta.json"),
          JSON.stringify({
            v: 1,
            id: "d92e9aac-701b-430f-9545-051d0a7d10aa",
            title: "Recording 655 — Jan 2, 2027",
            startedAt: "2027-01-02T01:00:00.000Z",
            startedAtMs: recStartMs,
            updatedAtMs: recStartMs + 1_200_000,
            durationSeconds: 1200,
          }),
        );
        yield* fs.writeFileString(
          path.join(recDir, "transcript.jsonl"),
          [
            JSON.stringify({
              id: "seg-early",
              start: 10,
              atMs: recStartMs + 10_000,
              isFinal: true,
              speakerLabel: "🎩",
              text: "Way too early before the turn window.",
            }),
            JSON.stringify({
              id: "01a2d3f4-f5fc-74c8-8c74-1552a9189d81",
              start: 850.5,
              atMs: recStartMs + 850_500,
              isFinal: true,
              speakerLabel: "🎩",
              text: "Co-locate every code change with the Tandem recording and T3 thread.",
            }),
            JSON.stringify({
              id: "seg-followup",
              start: 858.2,
              atMs: recStartMs + 858_200,
              isFinal: true,
              speakerLabel: "🎩",
              text: "Zero manual thinking required.",
            }),
          ].join("\n"),
        );

        // Turn started at +900s (so 120s lookback reaches +780s..+960s and captures seg at +850.5s).
        const moments = yield* findTandemMoments({
          windowStartMs: recStartMs + 900_000,
          windowEndMs: recStartMs + 945_000,
          recordingsDir: recordingsRoot,
        });

        assert.strictEqual(moments.length, 1);
        const first = moments[0]!;
        assert.strictEqual(first.recordingId, "d92e9aac-701b-430f-9545-051d0a7d10aa");
        assert.strictEqual(first.sectionId, "01a2d3f4-f5fc-74c8-8c74-1552a9189d81");
        assert.strictEqual(first.timestampSec, 850.5);
        assert.strictEqual(
          first.url,
          buildTandemRecordingUrl(
            "d92e9aac-701b-430f-9545-051d0a7d10aa",
            850.5,
            "01a2d3f4-f5fc-74c8-8c74-1552a9189d81",
          ),
        );
        assert.include(first.excerpt, "Co-locate every code change");
        assert.include(first.excerpt, "Zero manual thinking required.");
        assert.strictEqual(first.speaker, "🎩");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("returns empty cleanly when Tandem recordings directory does not exist", () =>
    Effect.gen(function* () {
      const moments = yield* findTandemMoments({
        windowStartMs: Date.parse("2027-01-02T01:15:00.000Z"),
        windowEndMs: Date.parse("2027-01-02T01:16:00.000Z"),
        recordingsDir: "/nonexistent/tandem/recordings/dir-5090",
      });
      assert.deepStrictEqual(moments, []);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
