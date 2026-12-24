import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { vi } from "vite-plus/test";

const { startDrag, getFileIcon, createThumbnailFromPath } = vi.hoisted(() => ({
  startDrag: vi.fn(),
  getFileIcon: vi.fn(async () => "file-icon"),
  createThumbnailFromPath: vi.fn(async () => "thumb-icon"),
}));
vi.mock("electron", () => ({
  app: { getFileIcon },
  nativeImage: { createThumbnailFromPath },
}));

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { prepareMediaDrag, startFileDrag, startMediaDrag } from "./fileDrag.ts";

it.effect("only drags existing absolute paths from the host environment and app window", () =>
  Effect.gen(function* () {
    startDrag.mockClear();
    getFileIcon.mockClear();
    createThumbnailFromPath.mockClear();
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const filePath = path.join(stateDir, "file with spaces.txt");
    yield* fs.writeFileString(filePath, "file");
    yield* fs.writeFileString(path.join(stateDir, "environment-id"), "host\n");
    const run = (environmentId: string, target: string, platform = "darwin", sender = 1) =>
      startFileDrag.handler({ environmentId, path: target }, { sender: { id: sender } }).pipe(
        Effect.provideService(DesktopEnvironment.DesktopEnvironment, {
          path,
          stateDir,
          platform,
        } as DesktopEnvironment.DesktopEnvironment["Service"]),
        Effect.provideService(ElectronWindow.ElectronWindow, {
          main: Effect.succeedSome({ webContents: { id: 1, startDrag } }),
          appWindowByWebContentsId: (id: number) =>
            id === 1
              ? Effect.succeedSome({ webContents: { id: 1, startDrag } })
              : Effect.succeedNone,
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
      );
    assert.isFalse(yield* run("remote", filePath));
    assert.isFalse(yield* run("host", "relative.txt"));
    assert.isFalse(yield* run("host", `${filePath}:12`));
    assert.isFalse(yield* run("host", filePath, "linux"));
    assert.isFalse(yield* run("host", filePath, "darwin", 2));
    assert.strictEqual(startDrag.mock.calls.length, 0);
    assert.isTrue(yield* run("host", filePath));
    assert.isTrue(yield* run("host", filePath, "win32"));
    assert.deepEqual(startDrag.mock.calls, [
      [{ file: filePath, icon: "file-icon" }],
      [{ file: filePath, icon: "file-icon" }],
    ]);
    yield* fs.remove(path.join(stateDir, "environment-id"));
    assert.isFalse(yield* run("host", filePath));
    assert.strictEqual(startDrag.mock.calls.length, 2);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "drags local media directly with a thumbnail icon and stages remote GIF URLs + raw bytes",
  () =>
    Effect.gen(function* () {
      startDrag.mockClear();
      getFileIcon.mockClear();
      createThumbnailFromPath.mockClear();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* fs.makeTempDirectoryScoped();
      const localGif = path.join(stateDir, "barbie.gif");
      const gifHeader = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "binary");
      yield* fs.writeFile(localGif, gifHeader);
      yield* fs.writeFileString(path.join(stateDir, "environment-id"), "host\n");

      const sessionFetch = vi.fn(async (url: string) => {
        if (url === "https://remote.example/api/assets/tok-gif") {
          return new Response(gifHeader, {
            status: 200,
            headers: { "content-type": "image/gif" },
          });
        }
        return new Response(null, { status: 404 });
      });

      const provide = <A, E, R>(
        effect: Effect.Effect<
          A,
          E,
          R | DesktopEnvironment.DesktopEnvironment | ElectronWindow.ElectronWindow
        >,
        platform = "darwin",
      ) =>
        effect.pipe(
          Effect.provideService(DesktopEnvironment.DesktopEnvironment, {
            path,
            stateDir,
            platform,
          } as DesktopEnvironment.DesktopEnvironment["Service"]),
          Effect.provideService(ElectronWindow.ElectronWindow, {
            main: Effect.succeedSome({
              webContents: { id: 1, startDrag, session: { fetch: sessionFetch } },
            }),
            appWindowByWebContentsId: (id: number) =>
              id === 1
                ? Effect.succeedSome({
                    webContents: { id: 1, startDrag, session: { fetch: sessionFetch } },
                  })
                : Effect.succeedNone,
          } as unknown as ElectronWindow.ElectronWindow["Service"]),
        );

      // 1. Local host media fast-path: drags original path directly with thumbnail icon.
      assert.isTrue(
        yield* provide(
          startMediaDrag.handler(
            { environmentId: "host", path: localGif, filename: "barbie.gif" },
            { sender: { id: 1 } },
          ),
        ),
      );
      assert.deepEqual(startDrag.mock.calls[0], [{ file: localGif, icon: "thumb-icon" }]);
      assert.strictEqual(sessionFetch.mock.calls.length, 0);

      // 2. Remote environment (e.g. Mac laptop viewing M5): pre-stages URL and reuses cached file on drag.
      assert.isTrue(
        yield* provide(
          prepareMediaDrag.handler(
            {
              url: "https://remote.example/api/assets/tok-gif",
              filename: "Toy Story 3 — Barbie",
              mimeType: "image/gif",
            },
            { sender: { id: 1 } },
          ),
        ),
      );
      assert.strictEqual(sessionFetch.mock.calls.length, 1);

      assert.isTrue(
        yield* provide(
          startMediaDrag.handler(
            {
              environmentId: "remote-env",
              path: localGif, // ignored because environmentId !== host
              url: "https://remote.example/api/assets/tok-gif",
              filename: "Toy Story 3 — Barbie",
              mimeType: "image/gif",
            },
            { sender: { id: 1 } },
          ),
        ),
      );
      // Reused the pre-staged temp file without fetching again!
      assert.strictEqual(sessionFetch.mock.calls.length, 1);
      const stagedDragCall = startDrag.mock.calls[1]?.[0] as { file: string; icon: unknown };
      assert.strictEqual(path.basename(stagedDragCall.file), "Toy Story 3 — Barbie.gif");
      assert.isTrue(yield* fs.exists(stagedDragCall.file));
      assert.deepEqual(Buffer.from(yield* fs.readFile(stagedDragCall.file)), gifHeader);
      assert.strictEqual(stagedDragCall.icon, "thumb-icon");

      // 3. Raw bytes staging (data: / blob: fallback) sniffs PNG header when extension omitted.
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
      assert.isTrue(
        yield* provide(
          startMediaDrag.handler(
            {
              bytes: pngBytes,
              filename: "snapshot",
            },
            { sender: { id: 1 } },
          ),
        ),
      );
      const bytesDragCall = startDrag.mock.calls[2]?.[0] as { file: string; icon: unknown };
      assert.strictEqual(path.basename(bytesDragCall.file), "snapshot.png");
      assert.deepEqual(new Uint8Array(yield* fs.readFile(bytesDragCall.file)), pngBytes);

      // 4. Rejects non-http(s) URLs and unsupported platforms.
      assert.isFalse(
        yield* provide(
          prepareMediaDrag.handler({ url: "file:///etc/passwd" }, { sender: { id: 1 } }),
        ),
      );
      assert.isFalse(
        yield* provide(
          startMediaDrag.handler(
            { url: "https://remote.example/api/assets/tok-gif" },
            { sender: { id: 1 } },
          ),
          "linux",
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
