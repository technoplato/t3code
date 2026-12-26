import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { classifyRecentMediaImage, scanRecentMediaDirectories } from "./recentMedia.ts";

const OLDER_TIME = DateTime.toDate(DateTime.makeUnsafe(1_700_000_000_000));
const NEWER_TIME = DateTime.toDate(DateTime.makeUnsafe(1_700_000_010_000));

describe("recentMedia", () => {
  it("classifies screenshots and supported image extensions", () => {
    expect(classifyRecentMediaImage("Screenshot 2026-12-26 at 4.04.35 PM.png", "desktop")).toEqual({
      mimeType: "image/png",
      source: "screenshot",
    });
    expect(classifyRecentMediaImage("photo.HEIC", "downloads")).toEqual({
      mimeType: "image/heic",
      source: "downloads",
    });
    expect(classifyRecentMediaImage("notes.pdf", "desktop")).toBeNull();
  });

  it.effect(
    "scans directories shallowly, ignores dotfiles/non-images, and orders newest first",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-recent-media-" });

        const older = path.join(dir, "older.jpg");
        const newer = path.join(dir, "Screenshot 2026-12-26.png");
        const ignoredDoc = path.join(dir, "report.pdf");
        const hidden = path.join(dir, ".hidden.png");

        yield* fs.writeFile(older, new Uint8Array([1, 2, 3]));
        yield* fs.writeFile(newer, new Uint8Array([4, 5, 6]));
        yield* fs.writeFile(ignoredDoc, new TextEncoder().encode("pdf"));
        yield* fs.writeFile(hidden, new Uint8Array([7, 8]));

        yield* fs.utimes(older, OLDER_TIME, OLDER_TIME);
        yield* fs.utimes(newer, NEWER_TIME, NEWER_TIME);

        const results = yield* scanRecentMediaDirectories(
          [
            { path: dir, source: "desktop" },
            { path: path.join(dir, "does-not-exist"), source: "downloads" },
          ],
          10,
        );

        expect(results.map((item) => item.name)).toEqual([
          "Screenshot 2026-12-26.png",
          "older.jpg",
        ]);
        expect(results[0]?.source).toBe("screenshot");
        expect(results[1]?.source).toBe("desktop");
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
