import * as NodeServices from "@effect/platform-node/NodeServices";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  classifyRecentMediaFile,
  classifyRecentMediaImage,
  scanRecentMediaDirectories,
} from "./recentMedia.ts";

const OLDER_TIME = DateTime.toDate(DateTime.makeUnsafe(1_700_000_000_000));
const NEWER_TIME = DateTime.toDate(DateTime.makeUnsafe(1_700_000_010_000));
const NEWEST_TIME = DateTime.toDate(DateTime.makeUnsafe(1_700_000_020_000));

describe("recentMedia", () => {
  it("classifies screenshots, screen recordings, images, and videos cleanly", () => {
    expect(classifyRecentMediaImage("Screenshot 2026-12-26 at 4.04.35 PM.png", "desktop")).toEqual({
      mimeType: "image/png",
      source: "screenshot",
    });
    expect(classifyRecentMediaImage("photo.HEIC", "downloads")).toEqual({
      mimeType: "image/heic",
      source: "downloads",
    });
    expect(classifyRecentMediaImage("notes.pdf", "desktop")).toBeNull();
    expect(
      classifyRecentMediaFile("Screen Recording 2026-12-29 at 9.45.00 AM.mov", "desktop", {
        includeVideos: true,
      }),
    ).toEqual({
      mimeType: "video/quicktime",
      mediaKind: "video",
      source: "screenshot",
    });
    expect(
      classifyRecentMediaFile("ScreenRecording_12-29-2026 09-41-10_1.mp4", "downloads", {
        includeVideos: true,
      }),
    ).toEqual({
      mimeType: "video/mp4",
      mediaKind: "video",
      source: "screenshot",
    });
    expect(classifyRecentMediaFile("demo.mp4", "movies", { includeVideos: true })).toEqual({
      mimeType: "video/mp4",
      mediaKind: "video",
      source: "movies",
    });
    expect(classifyRecentMediaFile("demo.mp4", "movies", { includeVideos: false })).toBeNull();
    expect(
      classifyRecentMediaFile("vitest.config.mts", "desktop", { includeVideos: true }),
    ).toBeNull();
  });

  it.effect(
    "scans directories shallowly, enforces video opt-in and size caps, and orders newest first",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-recent-media-" });
        const moviesDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-recent-movies-" });

        const older = path.join(dir, "older.jpg");
        const newer = path.join(dir, "Screenshot 2026-12-26.png");
        const recording = path.join(moviesDir, "ScreenRecording_12-29-2026_1.mp4");
        const oversizedVideo = path.join(moviesDir, "huge.mp4");
        const ignoredDoc = path.join(dir, "report.pdf");
        const hidden = path.join(dir, ".hidden.png");

        yield* fs.writeFile(older, new Uint8Array([1, 2, 3]));
        yield* fs.writeFile(newer, new Uint8Array([4, 5, 6]));
        yield* fs.writeFile(recording, new Uint8Array([9, 8, 7]));
        yield* fs.writeFile(oversizedVideo, new Uint8Array([1]));
        yield* fs.truncate(oversizedVideo, PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1);
        yield* fs.writeFile(ignoredDoc, new TextEncoder().encode("pdf"));
        yield* fs.writeFile(hidden, new Uint8Array([7, 8]));

        yield* fs.utimes(older, OLDER_TIME, OLDER_TIME);
        yield* fs.utimes(newer, NEWER_TIME, NEWER_TIME);
        yield* fs.utimes(recording, NEWEST_TIME, NEWEST_TIME);
        yield* fs.utimes(oversizedVideo, NEWEST_TIME, NEWEST_TIME);

        const imageOnly = yield* scanRecentMediaDirectories(
          [
            { path: dir, source: "desktop" },
            { path: moviesDir, source: "movies" },
            { path: path.join(dir, "does-not-exist"), source: "downloads" },
          ],
          10,
          { includeVideos: false },
        );

        expect(imageOnly.map((item) => item.name)).toEqual([
          "Screenshot 2026-12-26.png",
          "older.jpg",
        ]);
        expect(imageOnly[0]?.source).toBe("screenshot");
        expect(imageOnly[0]?.mediaKind).toBe("image");
        expect(imageOnly[1]?.source).toBe("desktop");

        const withVideos = yield* scanRecentMediaDirectories(
          [
            { path: dir, source: "desktop" },
            { path: moviesDir, source: "movies" },
          ],
          10,
          { includeVideos: true },
        );
        expect(withVideos.map((item) => item.name)).toEqual([
          "ScreenRecording_12-29-2026_1.mp4",
          "Screenshot 2026-12-26.png",
          "older.jpg",
        ]);
        expect(withVideos[0]?.mediaKind).toBe("video");
        expect(withVideos[0]?.source).toBe("screenshot");
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
