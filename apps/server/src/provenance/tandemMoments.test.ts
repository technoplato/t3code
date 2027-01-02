import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { buildTandemRecordingUrl, findTandemMoments } from "./tandemMoments.ts";

describe("tandemMoments", () => {
  it.effect(
    "matches speaker-filtered (his:true / 🎩, numeric speaker) Tandem segments and ignores other speakers",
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
              speaker: 18,
              speakerLabel: "🎩",
              text: "Way too early before the prompt window.",
            }),
            JSON.stringify({
              id: "seg-other-speaker",
              start: 845,
              atMs: recStartMs + 845_000,
              isFinal: true,
              speaker: 59,
              speakerLabel: "🍏",
              text: "Other person talking should not match.",
            }),
            JSON.stringify({
              id: "01a2d3f4-f5fc-74c8-8c74-1552a9189d81",
              start: 850.5,
              atMs: recStartMs + 850_500,
              isFinal: true,
              speaker: 18,
              speakerLabel: "🎩",
              text: "Co-locate every code change with the Tandem recording and T3 thread.",
            }),
            JSON.stringify({
              id: "seg-followup",
              start: 858.2,
              atMs: recStartMs + 858_200,
              isFinal: true,
              his: true,
              text: "Zero manual thinking required.",
            }),
          ].join("\n"),
        );

        const moments = yield* findTandemMoments({
          windowStartMs: recStartMs + 900_000,
          windowEndMs: recStartMs + 915_000,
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
        assert.notInclude(first.excerpt, "Other person talking");
        assert.strictEqual(first.speaker, "🎩");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "never fabricates fallback moments when an overlapping recording has zero matching human speech",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const recordingsRoot = yield* fs.makeTempDirectoryScoped({ prefix: "tandem-silent-" });

        const recStartMs = Date.parse("2027-01-02T01:00:00.000Z");
        const recDir = path.join(recordingsRoot, "656 — 2027-01-02 — 2d4712d2");
        yield* fs.makeDirectory(recDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(recDir, "meta.json"),
          JSON.stringify({
            id: "2d4712d2-0000-4000-8000-000000000000",
            title: "Silent Overlapping Recording",
            startedAtMs: recStartMs,
            updatedAtMs: recStartMs + 3_600_000,
            durationSeconds: 3600,
          }),
        );
        yield* fs.writeFileString(
          path.join(recDir, "transcript.jsonl"),
          JSON.stringify({
            id: "seg-tv",
            start: 850,
            atMs: recStartMs + 850_000,
            isFinal: true,
            speaker: 99,
            speakerLabel: "📺",
            his: false,
            text: "Background TV audio only.",
          }),
        );

        const moments = yield* findTandemMoments({
          windowStartMs: recStartMs + 900_000,
          windowEndMs: recStartMs + 915_000,
          recordingsDir: recordingsRoot,
        });
        assert.deepStrictEqual(moments, []);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reads multi-megabyte live transcripts cleanly via bounded slice reads", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const recordingsRoot = yield* fs.makeTempDirectoryScoped({ prefix: "tandem-large-" });

      const recStartMs = Date.parse("2027-01-02T01:00:00.000Z");
      const recDir = path.join(recordingsRoot, "657 — 2027-01-02 — 3a8fd8c7");
      yield* fs.makeDirectory(recDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(recDir, "meta.json"),
        JSON.stringify({
          id: "3a8fd8c7-0000-4000-8000-000000000000",
          title: "Large Live Recording",
          startedAtMs: recStartMs,
          updatedAtMs: recStartMs + 10_000_000,
          durationSeconds: 10_000,
        }),
      );

      // Generate > 900 KiB transcript to exercise tail-read + historical binary-search paths.
      const lines: string[] = [];
      const pad = "x".repeat(220);
      for (let sec = 10; sec <= 3200; sec += 1) {
        const isTarget = sec === 600 || sec === 3190;
        lines.push(
          JSON.stringify({
            id: `seg-${sec}`,
            start: sec,
            atMs: recStartMs + sec * 1000,
            isFinal: true,
            speaker: isTarget ? 18 : 59,
            speakerLabel: isTarget ? "🎩" : "🍏",
            text:
              sec === 600
                ? "Historical middle prompt speech."
                : sec === 3190
                  ? "Fresh tail prompt speech."
                  : `Filler ${sec} ${pad}`,
          }),
        );
      }
      yield* fs.writeFileString(path.join(recDir, "transcript.jsonl"), `${lines.join("\n")}\n`);

      const tailMoments = yield* findTandemMoments({
        windowStartMs: recStartMs + 3_195_000,
        windowEndMs: recStartMs + 3_200_000,
        lookbackMs: 10_000,
        afterGraceMs: 5_000,
        recordingsDir: recordingsRoot,
      });
      assert.isAtLeast(tailMoments.length, 1);
      assert.include(tailMoments.map((m) => m.excerpt).join(" "), "Fresh tail prompt speech.");

      const middleMoments = yield* findTandemMoments({
        windowStartMs: recStartMs + 602_000,
        windowEndMs: recStartMs + 605_000,
        lookbackMs: 5_000,
        afterGraceMs: 5_000,
        recordingsDir: recordingsRoot,
      });
      assert.isAtLeast(middleMoments.length, 1);
      assert.include(
        middleMoments.map((m) => m.excerpt).join(" "),
        "Historical middle prompt speech.",
      );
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
