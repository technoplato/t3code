import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as TandemLive from "./TandemLive.ts";

let writeSeq = 0;

const writeAtomic = (livePath: string, payload: unknown) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    writeSeq += 1;
    const tmpPath = `${livePath}.tmp.${writeSeq}`;
    yield* fs.writeFileString(tmpPath, JSON.stringify(payload));
    yield* fs.rename(tmpPath, livePath);
  });

const awaitSnapshot = (predicate: (snapshot: TandemLive.TandemLiveSnapshot | null) => boolean) =>
  Effect.gen(function* () {
    const live = yield* TandemLive.TandemLive;
    yield* live.changes.pipe(Stream.filter(predicate), Stream.runHead);
    return yield* live.currentRecordings;
  });

describe("TandemLive", () => {
  it.live("reads live.json on startup and updates across atomic renames", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-tandem-live-" });
        const livePath = path.join(dir, "live.json");
        const nowMs = yield* Clock.currentTimeMillis;

        yield* writeAtomic(livePath, {
          schemaVersion: 1,
          updatedAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
          updatedAtMs: nowMs,
          staleAfterSeconds: 120,
          recordings: [
            {
              recordingId: "3a8fd8c7-c685-40eb-9916-0eeeaf57305f",
              recordingNumber: 657,
              device: "desktop",
              status: "recording",
              startedAt: "2027-01-01T10:19:12.582-05:00",
              updatedAt: "2027-01-02T02:15:59.791-05:00",
              segmentId: "01a2d492-431c-78c9-81dc-65d9bb2bfa10",
              segmentNumber: 187,
              offsetSeconds: 45868.408,
              segmentCreatedAt: "2027-01-01T23:04:43.332-05:00",
              deepLink:
                "https://og.pisspoursoftware.xyz/recording/3a8fd8c7-c685-40eb-9916-0eeeaf57305f/section/01a2d492-431c-78c9-81dc-65d9bb2bfa10?t=45868.41",
              recordingLink:
                "https://og.pisspoursoftware.xyz/recording/3a8fd8c7-c685-40eb-9916-0eeeaf57305f",
            },
          ],
        });

        yield* Effect.gen(function* () {
          const live = yield* TandemLive.TandemLive;
          const initial = yield* live.currentRecordings;
          assert.strictEqual(initial.length, 1);
          assert.strictEqual(initial[0]?.recordingNumber, 657);
          assert.strictEqual(initial[0]?.segmentNumber, 187);
          assert.strictEqual(initial[0]?.device, "desktop");

          // Subscribe to snapshot changes before triggering the atomic rename.
          const waitUpdated = yield* Effect.forkScoped(
            awaitSnapshot(
              (snap) =>
                snap !== null &&
                snap.recordings.length === 2 &&
                snap.recordings[0]?.segmentNumber === 188,
            ),
          );

          const nextNowMs = yield* Clock.currentTimeMillis;
          yield* writeAtomic(livePath, {
            schemaVersion: 1,
            updatedAt: DateTime.formatIso(DateTime.makeUnsafe(nextNowMs)),
            updatedAtMs: nextNowMs,
            staleAfterSeconds: 120,
            recordings: [
              {
                recordingId: "3a8fd8c7-c685-40eb-9916-0eeeaf57305f",
                recordingNumber: 657,
                device: "desktop",
                status: "recording",
                segmentId: "01a2d492-431c-78c9-81dc-65d9bb2bfa99",
                segmentNumber: 188,
                offsetSeconds: 45900.12,
                deepLink:
                  "https://og.pisspoursoftware.xyz/recording/3a8fd8c7-c685-40eb-9916-0eeeaf57305f/section/01a2d492-431c-78c9-81dc-65d9bb2bfa99?t=45900.12",
                recordingLink:
                  "https://og.pisspoursoftware.xyz/recording/3a8fd8c7-c685-40eb-9916-0eeeaf57305f",
              },
              {
                recordingId: "d92e9aac-701b-430f-9545-051d0a7d10aa",
                recordingNumber: 655,
                device: "phone",
                status: "live",
                segmentId: null,
                segmentNumber: null,
                offsetSeconds: null,
                segmentCreatedAt: null,
                deepLink: null,
                recordingLink:
                  "https://og.pisspoursoftware.xyz/recording/d92e9aac-701b-430f-9545-051d0a7d10aa",
              },
            ],
          });

          const updated = yield* Fiber.join(waitUpdated);
          assert.strictEqual(updated.length, 2);
          assert.strictEqual(updated[0]?.segmentNumber, 188);
          assert.isNull(updated[1]?.segmentId);
          assert.strictEqual(
            updated[1]?.deepLink,
            "https://og.pisspoursoftware.xyz/recording/d92e9aac-701b-430f-9545-051d0a7d10aa",
          );

          // Removing live.json clears cached recordings cleanly.
          const waitCleared = yield* Effect.forkScoped(awaitSnapshot((snap) => snap === null));
          yield* fs.remove(livePath);
          const cleared = yield* Fiber.join(waitCleared);
          assert.deepStrictEqual(cleared, []);
        }).pipe(Effect.provide(TandemLive.layerWithOptions({ liveJsonPath: livePath })));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("returns [] when snapshot is stale beyond staleAfterSeconds", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-tandem-stale-" });
        const livePath = path.join(dir, "live.json");
        const nowMs = yield* Clock.currentTimeMillis;

        yield* writeAtomic(livePath, {
          schemaVersion: 1,
          updatedAtMs: nowMs - 125_000,
          staleAfterSeconds: 120,
          recordings: [
            {
              recordingId: "rec-stale",
              recordingNumber: 650,
              device: "desktop",
              status: "recording",
              deepLink: "https://og.pisspoursoftware.xyz/recording/rec-stale",
              recordingLink: "https://og.pisspoursoftware.xyz/recording/rec-stale",
            },
          ],
        });

        const recordings = yield* TandemLive.TandemLive.pipe(
          Effect.flatMap((live) => live.currentRecordings),
          Effect.provide(TandemLive.layerWithOptions({ liveJsonPath: livePath })),
        );
        assert.deepStrictEqual(recordings, []);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("treats missing live.json and missing parent directory cleanly as []", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-tandem-missing-" });
        const missingFile = path.join(dir, "live.json");
        const missingDirFile = path.join(dir, "does-not-exist", "live.json");

        const fromMissingFile = yield* TandemLive.TandemLive.pipe(
          Effect.flatMap((live) => live.currentRecordings),
          Effect.provide(TandemLive.layerWithOptions({ liveJsonPath: missingFile })),
        );
        assert.deepStrictEqual(fromMissingFile, []);

        const fromMissingDir = yield* TandemLive.TandemLive.pipe(
          Effect.flatMap((live) => live.currentRecordings),
          Effect.provide(TandemLive.layerWithOptions({ liveJsonPath: missingDirFile })),
        );
        assert.deepStrictEqual(fromMissingDir, []);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it("drops invalid non-https URLs and falls back to recordingLink", () => {
    const parsed = TandemLive.decodeTandemLiveSnapshot(
      JSON.stringify({
        schemaVersion: 1,
        updatedAtMs: 1_800_000_000_000,
        staleAfterSeconds: 120,
        recordings: [
          {
            recordingId: "bad-js",
            recordingNumber: 1,
            device: "desktop",
            status: "recording",
            deepLink: "javascript:alert(1)",
            recordingLink: "javascript:alert(1)",
          },
          {
            recordingId: "bad-http",
            recordingNumber: 2,
            device: "phone",
            status: "recording",
            deepLink: "http://insecure.example/recording/2",
            recordingLink: "http://insecure.example/recording/2",
          },
          {
            recordingId: "good-fallback",
            recordingNumber: 655,
            device: "phone",
            status: "paused",
            segmentId: null,
            segmentNumber: null,
            offsetSeconds: null,
            deepLink: null,
            recordingLink: "https://og.pisspoursoftware.xyz/recording/good-fallback",
          },
        ],
      }),
    );

    assert.isNotNull(parsed);
    assert.strictEqual(parsed!.recordings.length, 1);
    assert.strictEqual(parsed!.recordings[0]?.recordingId, "good-fallback");
    assert.strictEqual(parsed!.recordings[0]?.status, "paused");
    assert.isNull(parsed!.recordings[0]?.segmentId);
    assert.strictEqual(
      parsed!.recordings[0]?.deepLink,
      "https://og.pisspoursoftware.xyz/recording/good-fallback",
    );
  });

  it("isolates unknown future recording statuses without dropping valid sibling recordings", () => {
    const parsed = TandemLive.decodeTandemLiveSnapshot(
      JSON.stringify({
        schemaVersion: 1,
        updatedAtMs: 1_800_000_000_000,
        staleAfterSeconds: 120,
        recordings: [
          {
            recordingId: "future-status-rec",
            recordingNumber: 700,
            device: "watch",
            status: "uploading",
            deepLink: "https://og.pisspoursoftware.xyz/recording/future-status-rec",
            recordingLink: "https://og.pisspoursoftware.xyz/recording/future-status-rec",
          },
          {
            recordingId: "valid-desktop-rec",
            recordingNumber: 657,
            device: "desktop",
            status: "recording",
            segmentId: "seg-1",
            segmentNumber: 1,
            offsetSeconds: 12.5,
            deepLink:
              "https://og.pisspoursoftware.xyz/recording/valid-desktop-rec/section/seg-1?t=12.5",
            recordingLink: "https://og.pisspoursoftware.xyz/recording/valid-desktop-rec",
          },
        ],
      }),
    );

    assert.isNotNull(parsed);
    assert.strictEqual(parsed!.recordings.length, 1);
    assert.strictEqual(parsed!.recordings[0]?.recordingId, "valid-desktop-rec");
  });

  it.live("clears cached recordings when live.json becomes persistently invalid JSON", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-tandem-invalid-" });
        const livePath = path.join(dir, "live.json");
        const nowMs = yield* Clock.currentTimeMillis;

        yield* writeAtomic(livePath, {
          schemaVersion: 1,
          updatedAtMs: nowMs,
          staleAfterSeconds: 120,
          recordings: [
            {
              recordingId: "rec-valid-initial",
              recordingNumber: 657,
              device: "desktop",
              status: "recording",
              deepLink: "https://og.pisspoursoftware.xyz/recording/rec-valid-initial",
              recordingLink: "https://og.pisspoursoftware.xyz/recording/rec-valid-initial",
            },
          ],
        });

        yield* Effect.gen(function* () {
          const live = yield* TandemLive.TandemLive;
          assert.strictEqual((yield* live.currentRecordings).length, 1);

          yield* fs.writeFileString(livePath, "{corrupt json");
          yield* live.refresh;

          assert.deepStrictEqual(yield* live.currentRecordings, []);
        }).pipe(Effect.provide(TandemLive.layerWithOptions({ liveJsonPath: livePath })));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});
