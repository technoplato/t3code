import * as NodeOS from "node:os";

import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@t3tools/contracts/chatAttachment";
import {
  DesktopRecentMediaFileSchema,
  DesktopRecentMediaItemSchema,
  DesktopRecentMediaListInputSchema,
  type DesktopRecentMediaFile,
  type DesktopRecentMediaItem,
  type DesktopRecentMediaSource,
} from "@t3tools/contracts/ipc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Electron from "electron";

import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const DEFAULT_LIMIT = 18;
const MAX_LIMIT = 36;
const MAX_SOURCE_FILE_BYTES = 25 * 1024 * 1024;
const MAX_TRACKED_TOKENS = 72;
const THUMBNAIL_SIZE = 240;

const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".heif": "image/heif",
};

type TrackedRecentMedia =
  | { readonly kind: "clipboard"; readonly name: string; readonly bytes: Uint8Array }
  | {
      readonly kind: "file";
      readonly path: string;
      readonly name: string;
      readonly mimeType: string;
    };

const trackedByToken = new Map<string, TrackedRecentMedia>();

function registerTrackedMedia(token: string, entry: TrackedRecentMedia): string {
  trackedByToken.set(token, entry);
  while (trackedByToken.size > MAX_TRACKED_TOKENS) {
    const oldest = trackedByToken.keys().next().value;
    if (oldest === undefined) break;
    trackedByToken.delete(oldest);
  }
  return token;
}

export function classifyRecentMediaImage(
  fileName: string,
  directorySource: Exclude<DesktopRecentMediaSource, "clipboard">,
): {
  readonly mimeType: string;
  readonly source: Exclude<DesktopRecentMediaSource, "clipboard">;
} | null {
  const dotIndex = fileName.lastIndexOf(".");
  if (dotIndex <= 0) return null;
  const ext = fileName.slice(dotIndex).toLowerCase();
  const mimeType = IMAGE_MIME_BY_EXT[ext];
  if (mimeType === undefined) return null;
  const isScreenshot =
    directorySource === "screenshot" ||
    /^screen\s*shot|^screenshot|^cleanshot|^capture/i.test(fileName);
  return {
    mimeType,
    source: isScreenshot ? "screenshot" : directorySource,
  };
}

let cachedMacScreenshotDir: { readonly path: string | null; readonly readAt: number } | null = null;

const readMacScreenshotDirectory = Effect.fn("desktop.ipc.recentMedia.readMacScreenshotDirectory")(
  function* (platform: NodeJS.Platform) {
    if (platform !== "darwin") return null;
    const now = yield* Clock.currentTimeMillis;
    if (cachedMacScreenshotDir !== null && now - cachedMacScreenshotDir.readAt < 60_000) {
      return cachedMacScreenshotDir.path;
    }
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const raw = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make("/usr/bin/defaults", ["read", "com.apple.screencapture", "location"], {
            stdin: "ignore",
            stderr: "ignore",
          }),
        );
        const [stdout, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode],
          { concurrency: 2 },
        );
        return exitCode === 0 ? stdout.trim() : "";
      }),
    ).pipe(
      Effect.timeoutOption("500 millis"),
      Effect.map(Option.getOrElse(() => "")),
      Effect.orElseSucceed(() => ""),
    );
    const resolved = raw.startsWith("~/") ? path.join(NodeOS.homedir(), raw.slice(2)) : raw;
    const nextPath = resolved.length > 0 ? path.resolve(resolved) : null;
    cachedMacScreenshotDir = { path: nextPath, readAt: now };
    return nextPath;
  },
);

export interface CandidateDirectory {
  readonly path: string;
  readonly source: Exclude<DesktopRecentMediaSource, "clipboard">;
}

const candidateDirectories = Effect.fn("desktop.ipc.recentMedia.candidateDirectories")(function* (
  platform: NodeJS.Platform,
) {
  const path = yield* Path.Path;
  const home = NodeOS.homedir();
  const seen = new Set<string>();
  const dirs: CandidateDirectory[] = [];
  const push = (dirPath: string | null, source: Exclude<DesktopRecentMediaSource, "clipboard">) => {
    if (!dirPath) return;
    const normalized = path.resolve(dirPath);
    if (seen.has(normalized)) return;
    seen.add(normalized);
    dirs.push({ path: normalized, source });
  };
  if (platform === "darwin") {
    push(yield* readMacScreenshotDirectory(platform), "screenshot");
  }
  push(path.join(home, "Desktop"), "desktop");
  push(path.join(home, "Downloads"), "downloads");
  push(path.join(home, "Pictures", "Screenshots"), "screenshot");
  push(path.join(home, "Pictures"), "pictures");
  return dirs;
});

export interface DiscoveredImageFile {
  readonly path: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly modifiedAt: number;
  readonly source: Exclude<DesktopRecentMediaSource, "clipboard">;
}

export const scanRecentMediaDirectories = Effect.fn("desktop.ipc.recentMedia.scanDirectories")(
  function* (dirs: readonly CandidateDirectory[], limit: number) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const discovered: DiscoveredImageFile[] = [];

    yield* Effect.forEach(
      dirs,
      ({ path: dirPath, source }) =>
        Effect.gen(function* () {
          const entries = yield* fs
            .readDirectory(dirPath)
            .pipe(Effect.orElseSucceed(() => [] as string[]));
          const imageEntries = entries.filter(
            (name) => !name.startsWith(".") && classifyRecentMediaImage(name, source) !== null,
          );
          yield* Effect.forEach(
            imageEntries,
            (name) =>
              Effect.gen(function* () {
                const classified = classifyRecentMediaImage(name, source);
                if (!classified) return;
                const fullPath = path.join(dirPath, name);
                const info = yield* fs.stat(fullPath).pipe(Effect.option);
                if (Option.isNone(info) || info.value.type !== "File") return;
                const sizeBytes = Number(info.value.size);
                if (sizeBytes <= 0 || sizeBytes > MAX_SOURCE_FILE_BYTES) return;
                const modifiedAt = Option.match(info.value.mtime, {
                  onNone: () => 0,
                  onSome: (date) => date.getTime(),
                });
                discovered.push({
                  path: fullPath,
                  name,
                  mimeType: classified.mimeType,
                  sizeBytes,
                  modifiedAt,
                  source: classified.source,
                });
              }),
            { concurrency: 8 },
          );
        }),
      { concurrency: 4 },
    );

    discovered.sort((left, right) => right.modifiedAt - left.modifiedAt);
    return discovered.slice(0, limit);
  },
);

async function createThumbnailDataUrl(
  filePath: string,
  platform: NodeJS.Platform,
): Promise<string | null> {
  try {
    if (platform === "darwin" || platform === "win32") {
      const thumb = await Electron.nativeImage.createThumbnailFromPath(filePath, {
        width: THUMBNAIL_SIZE,
        height: THUMBNAIL_SIZE,
      });
      if (!thumb.isEmpty()) {
        return `data:image/jpeg;base64,${thumb.toJPEG(75).toString("base64")}`;
      }
    }
  } catch {
    // Fall back to direct image load below.
  }
  try {
    const img = Electron.nativeImage.createFromPath(filePath);
    if (img.isEmpty()) return null;
    const size = img.getSize();
    const resized =
      size.width > THUMBNAIL_SIZE || size.height > THUMBNAIL_SIZE
        ? img.resize(
            size.width >= size.height ? { width: THUMBNAIL_SIZE } : { height: THUMBNAIL_SIZE },
          )
        : img;
    return `data:image/jpeg;base64,${resized.toJPEG(75).toString("base64")}`;
  } catch {
    return null;
  }
}

async function readClipboardMediaItem(
  token: string,
  now: number,
): Promise<DesktopRecentMediaItem | null> {
  try {
    if (!(await Electron.clipboard.has("image/png"))) return null;
    const clipboardItems = await Electron.clipboard.read();
    for (const item of clipboardItems) {
      if (!item.types.includes("image/png")) continue;
      const blob = await item.getType("image/png");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (bytes.length === 0 || bytes.length > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) return null;
      const image = Electron.nativeImage.createFromBuffer(Buffer.from(bytes));
      if (image.isEmpty()) return null;
      const size = image.getSize();
      const resized =
        size.width > THUMBNAIL_SIZE || size.height > THUMBNAIL_SIZE
          ? image.resize(
              size.width >= size.height ? { width: THUMBNAIL_SIZE } : { height: THUMBNAIL_SIZE },
            )
          : image;
      const thumbnailDataUrl = `data:image/jpeg;base64,${resized.toJPEG(75).toString("base64")}`;
      const name = "clipboard-image.png";
      const id = registerTrackedMedia(token, {
        kind: "clipboard",
        name,
        bytes,
      });
      return {
        id,
        name,
        mimeType: "image/png",
        sizeBytes: bytes.length,
        modifiedAt: now,
        source: "clipboard",
        thumbnailDataUrl,
      };
    }
    return null;
  } catch {
    return null;
  }
}

const listRecentMediaItems = Effect.fn("desktop.ipc.recentMedia.listItems")(function* (
  limit: number,
) {
  const platform = yield* HostProcess.Platform;
  const now = yield* Clock.currentTimeMillis;
  const random = yield* SecureRandom.SecureRandom;
  const capped = Math.max(1, Math.min(MAX_LIMIT, limit));
  const items: DesktopRecentMediaItem[] = [];

  const clipboardToken = yield* random.uuidV4();
  const clipboardItem = yield* Effect.promise(() => readClipboardMediaItem(clipboardToken, now));
  if (clipboardItem !== null) {
    items.push(clipboardItem);
  }
  const remaining = Math.max(0, capped - items.length);
  if (remaining === 0) return items;

  const dirs = yield* candidateDirectories(platform);
  const files = yield* scanRecentMediaDirectories(dirs, remaining + 6);
  const thumbnails = yield* Effect.forEach(
    files,
    (file) =>
      Effect.promise(() => createThumbnailDataUrl(file.path, platform)).pipe(
        Effect.map((thumbnailDataUrl) => ({ file, thumbnailDataUrl })),
      ),
    { concurrency: 6 },
  );
  for (const { file, thumbnailDataUrl } of thumbnails) {
    if (items.length >= capped) break;
    if (thumbnailDataUrl === null) continue;
    const token = yield* random.uuidV4();
    const id = registerTrackedMedia(token, {
      kind: "file",
      path: file.path,
      name: file.name,
      mimeType: file.mimeType,
    });
    items.push({
      id,
      name: file.name,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      modifiedAt: file.modifiedAt,
      source: file.source,
      thumbnailDataUrl,
    });
  }
  return items;
});

const readTrackedRecentMediaFile = Effect.fn("desktop.ipc.recentMedia.readTrackedFile")(function* (
  id: string,
): Effect.fn.Return<DesktopRecentMediaFile | null, never, FileSystem.FileSystem> {
  const entry = trackedByToken.get(id);
  if (entry === undefined) return null;
  if (entry.kind === "clipboard") {
    return { name: entry.name, mimeType: "image/png", bytes: entry.bytes };
  }
  const fs = yield* FileSystem.FileSystem;
  // Convert HEIC/HEIF on macOS to JPEG so web/renderer preview and providers accept it seamlessly.
  if (entry.mimeType === "image/heic" || entry.mimeType === "image/heif") {
    const converted = yield* Effect.promise(() =>
      Electron.nativeImage
        .createThumbnailFromPath(entry.path, { width: 2048, height: 2048 })
        .catch(() => Electron.nativeImage.createFromPath(entry.path)),
    ).pipe(Effect.orElseSucceed(() => null));
    if (converted && !converted.isEmpty()) {
      const jpeg = converted.toJPEG(85);
      const baseName = entry.name.replace(/\.[^.]+$/, "") || "photo";
      return {
        name: `${baseName}.jpg`,
        mimeType: "image/jpeg",
        bytes: new Uint8Array(jpeg),
      };
    }
  }
  const info = yield* fs.stat(entry.path).pipe(Effect.option);
  if (Option.isNone(info) || info.value.type !== "File") return null;
  const sizeBytes = Number(info.value.size);
  if (sizeBytes <= 0 || sizeBytes > MAX_SOURCE_FILE_BYTES) return null;
  const raw = yield* fs.readFile(entry.path).pipe(Effect.option);
  if (Option.isNone(raw)) return null;
  return {
    name: entry.name,
    mimeType: entry.mimeType,
    bytes: new Uint8Array(raw.value),
  };
});

const ensureTrustedMediaSender = Effect.fn("desktop.ipc.recentMedia.ensureTrustedSender")(
  function* (event: DesktopIpc.DesktopIpcInvokeEvent | undefined) {
    if (event === undefined) return false;
    const window = yield* (yield* ElectronWindow.ElectronWindow).appWindowByWebContentsId(
      event.sender.id,
    );
    return Option.isSome(window);
  },
);

export const listRecentMedia = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LIST_RECENT_MEDIA_CHANNEL,
  payload: Schema.optional(DesktopRecentMediaListInputSchema),
  result: Schema.Array(DesktopRecentMediaItemSchema),
  handler: Effect.fn("desktop.ipc.recentMedia.list")(function* (options, event) {
    if (!(yield* ensureTrustedMediaSender(event))) return [];
    const limit = options?.limit ?? DEFAULT_LIMIT;
    return yield* listRecentMediaItems(limit);
  }),
});

export const readRecentMediaFile = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.READ_RECENT_MEDIA_FILE_CHANNEL,
  payload: Schema.String,
  result: Schema.NullOr(DesktopRecentMediaFileSchema),
  handler: Effect.fn("desktop.ipc.recentMedia.readFile")(function* (id, event) {
    if (!(yield* ensureTrustedMediaSender(event))) return null;
    return yield* readTrackedRecentMediaFile(id);
  }),
});
