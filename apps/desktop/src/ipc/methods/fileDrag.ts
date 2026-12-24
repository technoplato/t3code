import * as NodeOS from "node:os";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";
import { getHostEnvironmentId } from "./localEnvironment.ts";

const MAX_DRAG_MEDIA_BYTES = 150 * 1024 * 1024;
const MAX_STAGED_DRAG_ENTRIES = 32;
const DRAG_THUMBNAIL_SIZE = 128;

const VISUAL_THUMBNAIL_EXTENSIONS = new Set([
  ".avif",
  ".bmp",
  ".gif",
  ".heic",
  ".heif",
  ".jpeg",
  ".jpg",
  ".m4v",
  ".mov",
  ".mp4",
  ".pdf",
  ".png",
  ".tif",
  ".tiff",
  ".webm",
  ".webp",
]);

const RASTER_NATIVE_IMAGE_EXTENSIONS = new Set([".bmp", ".gif", ".jpeg", ".jpg", ".png"]);

const MIME_TO_EXTENSION: Record<string, string> = {
  "application/json": ".json",
  "application/pdf": ".pdf",
  "application/xml": ".xml",
  "application/zip": ".zip",
  "audio/aac": ".aac",
  "audio/mp4": ".m4a",
  "audio/mpeg": ".mp3",
  "audio/ogg": ".ogg",
  "audio/wav": ".wav",
  "audio/x-m4a": ".m4a",
  "image/avif": ".avif",
  "image/bmp": ".bmp",
  "image/gif": ".gif",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/svg+xml": ".svg",
  "image/tiff": ".tiff",
  "image/webp": ".webp",
  "text/csv": ".csv",
  "text/html": ".html",
  "text/markdown": ".md",
  "text/plain": ".txt",
  "text/x-markdown": ".md",
  "text/xml": ".xml",
  "text/yaml": ".yaml",
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
  "video/x-m4v": ".m4v",
};

interface StagedMediaEntry {
  readonly key: string;
  readonly dir: string;
  readonly promise: Promise<string | null>;
  lastUsedSeq: number;
}

const stagedMediaCache = new Map<string, StagedMediaEntry>();
let stagedUseSequence = 0;

function nextUseSequence(): number {
  stagedUseSequence += 1;
  return stagedUseSequence;
}

async function sha256HexPrefix(input: Uint8Array | string, hexLength = 24): Promise<string> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
  const view = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < view.length && hex.length < hexLength; i += 1) {
    hex += view[i]!.toString(16).padStart(2, "0");
  }
  return hex.slice(0, hexLength);
}

function normalizeMimeType(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const base = value.split(";")[0]?.trim().toLowerCase();
  return base || undefined;
}

function extensionForMimeType(value: string | undefined): string | undefined {
  const mime = normalizeMimeType(value);
  return mime ? MIME_TO_EXTENSION[mime] : undefined;
}

function sniffExtensionFromHeader(header: Uint8Array): string | undefined {
  if (header.byteLength >= 6) {
    const ascii6 = Buffer.from(header.subarray(0, 6)).toString("ascii");
    if (ascii6 === "GIF87a" || ascii6 === "GIF89a") return ".gif";
  }
  if (
    header.byteLength >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  ) {
    return ".png";
  }
  if (header.byteLength >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return ".jpg";
  }
  if (header.byteLength >= 12) {
    const riff = Buffer.from(header.subarray(0, 4)).toString("ascii");
    const webp = Buffer.from(header.subarray(8, 12)).toString("ascii");
    if (riff === "RIFF" && webp === "WEBP") return ".webp";
    const box = Buffer.from(header.subarray(4, 8)).toString("ascii");
    if (box === "ftyp") {
      const brand = Buffer.from(header.subarray(8, 12)).toString("ascii");
      if (brand === "qt  ") return ".mov";
      if (brand === "heic" || brand === "heix" || brand === "mif1") return ".heic";
      if (brand === "avif" || brand === "avis") return ".avif";
      return ".mp4";
    }
  }
  if (
    header.byteLength >= 4 &&
    header[0] === 0x1a &&
    header[1] === 0x45 &&
    header[2] === 0xdf &&
    header[3] === 0xa3
  ) {
    return ".webm";
  }
  if (header.byteLength >= 5 && Buffer.from(header.subarray(0, 5)).toString("ascii") === "%PDF-") {
    return ".pdf";
  }
  const textPrefix = Buffer.from(header.subarray(0, Math.min(header.byteLength, 512)))
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .trimStart()
    .toLowerCase();
  if (
    textPrefix.startsWith("<svg") ||
    (textPrefix.startsWith("<?xml") && textPrefix.includes("<svg"))
  ) {
    return ".svg";
  }
  if (textPrefix.startsWith("<!doctype html") || textPrefix.startsWith("<html")) {
    return ".html";
  }
  return undefined;
}

function basenamePosix(value: string): string {
  const normalized = value.replaceAll("\\", "/");
  const lastSlash = normalized.lastIndexOf("/");
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
}

function sanitizeMediaFilename(options: {
  readonly filename?: string | undefined;
  readonly url?: string | undefined;
  readonly contentType?: string | undefined;
  readonly mimeType?: string | undefined;
  readonly sniffedExt?: string | undefined;
}): string {
  let candidate = options.filename?.trim() ?? "";
  if (!candidate && options.url) {
    const parsed = URL.parse(options.url);
    if (parsed) {
      try {
        candidate = decodeURIComponent(basenamePosix(parsed.pathname));
      } catch {
        candidate = basenamePosix(parsed.pathname);
      }
    }
  }
  candidate = candidate.split(/[?#]/)[0] ?? "";
  candidate = basenamePosix(candidate);
  // Replace control characters and filename-unsafe separators without breaking spaces or hyphens.
  const cleaned = [...candidate]
    .map((char) => {
      const code = char.charCodeAt(0);
      if (code < 0x20 || code === 0x7f || '/\\:*?"<>|'.includes(char)) return "_";
      return char;
    })
    .join("")
    .replace(/^\.+/, "")
    .trim();

  const existingExtMatch = cleaned.match(/(\.[a-z0-9]{2,5})$/i);
  const existingExt = existingExtMatch?.[1] ?? "";
  const rawStem = existingExt ? cleaned.slice(0, -existingExt.length) : cleaned;
  const stem = (rawStem.trim().slice(0, 80) || "media").replace(/\.+$/, "") || "media";

  const inferredExt =
    options.sniffedExt ??
    extensionForMimeType(options.contentType) ??
    extensionForMimeType(options.mimeType) ??
    "";
  const finalExt = existingExt || inferredExt;

  return `${stem}${finalExt}`;
}

function isHttpUrl(url: string | undefined): url is string {
  if (!url) return false;
  return /^https?:$/.test(URL.parse(url)?.protocol ?? "");
}

function pruneStagedMediaCache(fs: FileSystem.FileSystem): void {
  if (stagedMediaCache.size <= MAX_STAGED_DRAG_ENTRIES) return;
  const ordered = [...stagedMediaCache.values()].toSorted((a, b) => a.lastUsedSeq - b.lastUsedSeq);
  const excess = ordered.length - MAX_STAGED_DRAG_ENTRIES;
  for (let index = 0; index < excess; index += 1) {
    const entry = ordered[index];
    if (!entry) continue;
    stagedMediaCache.delete(entry.key);
    void Effect.runPromise(
      fs.remove(entry.dir, { recursive: true, force: true }).pipe(Effect.ignore),
    );
  }
}

async function stageRemoteMedia(options: {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly senderId: number;
  readonly session: Electron.Session;
  readonly url: string;
  readonly filename?: string | undefined;
  readonly mimeType?: string | undefined;
}): Promise<string | null> {
  if (!isHttpUrl(options.url)) return null;
  const key = await sha256HexPrefix(
    `${options.senderId}\0${options.url}\0${options.filename ?? ""}\0${options.mimeType ?? ""}`,
  );

  const existing = stagedMediaCache.get(key);
  if (existing) {
    existing.lastUsedSeq = nextUseSequence();
    const resolved = await existing.promise;
    if (
      resolved &&
      (await Effect.runPromise(options.fs.exists(resolved).pipe(Effect.orElseSucceed(() => false))))
    ) {
      return resolved;
    }
    if (stagedMediaCache.get(key) === existing) {
      stagedMediaCache.delete(key);
    }
  }

  const dir = options.path.join(NodeOS.tmpdir(), "t3code-drag-media", key);
  const promise = (async (): Promise<string | null> => {
    try {
      const response = await options.session.fetch(options.url, { credentials: "include" });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return null;
      }

      await Effect.runPromise(options.fs.makeDirectory(dir, { recursive: true }));
      const partPath = options.path.join(dir, `download-${nextUseSequence()}.part`);
      const headerBytes: number[] = [];
      let totalBytes = 0;

      try {
        let firstChunk = true;
        for await (const chunk of response.body) {
          const buffer = chunk instanceof Uint8Array ? chunk : Buffer.from(chunk);
          if (buffer.byteLength === 0) continue;
          totalBytes += buffer.byteLength;
          if (totalBytes > MAX_DRAG_MEDIA_BYTES) {
            await response.body.cancel().catch(() => undefined);
            throw new Error("Media file exceeds drag size limit.");
          }
          if (headerBytes.length < 512) {
            const needed = Math.min(512 - headerBytes.length, buffer.byteLength);
            for (let i = 0; i < needed; i += 1) {
              headerBytes.push(buffer[i]!);
            }
          }
          await Effect.runPromise(
            options.fs.writeFile(partPath, buffer, firstChunk ? undefined : { flag: "a" }),
          );
          firstChunk = false;
        }
      } catch (error) {
        await Effect.runPromise(options.fs.remove(partPath, { force: true }).pipe(Effect.ignore));
        throw error;
      }

      if (totalBytes === 0) {
        await Effect.runPromise(options.fs.remove(partPath, { force: true }).pipe(Effect.ignore));
        return null;
      }

      const sniffedExt = sniffExtensionFromHeader(Uint8Array.from(headerBytes));
      const finalName = sanitizeMediaFilename({
        filename: options.filename,
        url: options.url,
        contentType: response.headers.get("content-type") ?? undefined,
        mimeType: options.mimeType,
        sniffedExt,
      });
      const finalPath = options.path.join(dir, finalName);
      await Effect.runPromise(options.fs.rename(partPath, finalPath));
      return finalPath;
    } catch {
      await Effect.runPromise(
        options.fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore),
      );
      return null;
    }
  })();

  const entry: StagedMediaEntry = {
    key,
    dir,
    promise,
    lastUsedSeq: nextUseSequence(),
  };
  stagedMediaCache.set(key, entry);
  pruneStagedMediaCache(options.fs);

  const resolved = await promise;
  if (resolved === null && stagedMediaCache.get(key) === entry) {
    stagedMediaCache.delete(key);
  }
  return resolved;
}

async function stageBytesMedia(options: {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly bytes: Uint8Array;
  readonly filename?: string | undefined;
  readonly mimeType?: string | undefined;
}): Promise<string | null> {
  if (options.bytes.byteLength === 0 || options.bytes.byteLength > MAX_DRAG_MEDIA_BYTES) {
    return null;
  }
  const metaBytes = new TextEncoder().encode(
    `\0${options.filename ?? ""}\0${options.mimeType ?? ""}`,
  );
  const hashInput = new Uint8Array(options.bytes.byteLength + metaBytes.byteLength);
  hashInput.set(options.bytes, 0);
  hashInput.set(metaBytes, options.bytes.byteLength);
  const key = await sha256HexPrefix(hashInput);

  const existing = stagedMediaCache.get(key);
  if (existing) {
    existing.lastUsedSeq = nextUseSequence();
    const resolved = await existing.promise;
    if (
      resolved &&
      (await Effect.runPromise(options.fs.exists(resolved).pipe(Effect.orElseSucceed(() => false))))
    ) {
      return resolved;
    }
    if (stagedMediaCache.get(key) === existing) {
      stagedMediaCache.delete(key);
    }
  }

  const dir = options.path.join(NodeOS.tmpdir(), "t3code-drag-media", key);
  const promise = (async (): Promise<string | null> => {
    try {
      await Effect.runPromise(options.fs.makeDirectory(dir, { recursive: true }));
      const sniffedExt = sniffExtensionFromHeader(options.bytes.subarray(0, 512));
      const finalName = sanitizeMediaFilename({
        filename: options.filename,
        mimeType: options.mimeType,
        sniffedExt,
      });
      const finalPath = options.path.join(dir, finalName);
      const partPath = options.path.join(dir, `bytes-${nextUseSequence()}.part`);
      await Effect.runPromise(options.fs.writeFile(partPath, options.bytes));
      await Effect.runPromise(options.fs.rename(partPath, finalPath));
      return finalPath;
    } catch {
      await Effect.runPromise(
        options.fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore),
      );
      return null;
    }
  })();

  const entry: StagedMediaEntry = {
    key,
    dir,
    promise,
    lastUsedSeq: nextUseSequence(),
  };
  stagedMediaCache.set(key, entry);
  pruneStagedMediaCache(options.fs);

  const resolved = await promise;
  if (resolved === null && stagedMediaCache.get(key) === entry) {
    stagedMediaCache.delete(key);
  }
  return resolved;
}

function isUsableIcon(icon: Electron.NativeImage | null | undefined): icon is Electron.NativeImage {
  if (!icon) return false;
  return typeof icon.isEmpty === "function" ? !icon.isEmpty() : true;
}

async function buildDragIcon(
  pathService: Path.Path,
  filePath: string,
): Promise<Electron.NativeImage> {
  const ext = pathService.extname(filePath).toLowerCase();
  if (
    VISUAL_THUMBNAIL_EXTENSIONS.has(ext) &&
    typeof Electron.nativeImage?.createThumbnailFromPath === "function"
  ) {
    try {
      const thumbnail = await Electron.nativeImage.createThumbnailFromPath(filePath, {
        width: DRAG_THUMBNAIL_SIZE,
        height: DRAG_THUMBNAIL_SIZE,
      });
      if (isUsableIcon(thumbnail)) return thumbnail;
    } catch {
      // Fall through to raster / file-icon fallbacks.
    }
  }

  if (
    RASTER_NATIVE_IMAGE_EXTENSIONS.has(ext) &&
    typeof Electron.nativeImage?.createFromPath === "function"
  ) {
    try {
      const image = Electron.nativeImage.createFromPath(filePath);
      if (isUsableIcon(image)) {
        const size = typeof image.getSize === "function" ? image.getSize() : null;
        if (
          size &&
          (size.width > DRAG_THUMBNAIL_SIZE || size.height > DRAG_THUMBNAIL_SIZE) &&
          typeof image.resize === "function"
        ) {
          const resized = image.resize(
            size.width >= size.height
              ? { width: DRAG_THUMBNAIL_SIZE }
              : { height: DRAG_THUMBNAIL_SIZE },
          );
          if (isUsableIcon(resized)) return resized;
        }
        return image;
      }
    } catch {
      // Fall through to file icon.
    }
  }

  return await Electron.app.getFileIcon(filePath, { size: "normal" });
}

export const startFileDrag = makeIpcMethod({
  channel: IpcChannels.START_FILE_DRAG_CHANNEL,
  payload: Schema.Struct({ environmentId: Schema.String, path: Schema.String }),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.fileDrag.start")(function* (input, event) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    if (environment.platform !== "darwin" && environment.platform !== "win32") return false;
    if (!environment.path.isAbsolute(input.path)) return false;
    const hostEnvironmentId = yield* getHostEnvironmentId.handler(undefined);
    if (hostEnvironmentId === null || input.environmentId !== hostEnvironmentId) return false;
    const electronWindow = yield* ElectronWindow.ElectronWindow;
    const window =
      event === undefined
        ? Option.none()
        : yield* electronWindow.appWindowByWebContentsId(event.sender.id);
    if (Option.isNone(window)) return false;
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(input.path))) return false;
    return yield* Effect.promise(async () => {
      try {
        const icon = await buildDragIcon(environment.path, input.path);
        window.value.webContents.startDrag({ file: input.path, icon });
        return true;
      } catch {
        return false;
      }
    });
  }),
});

export const prepareMediaDrag = makeIpcMethod({
  channel: IpcChannels.PREPARE_MEDIA_DRAG_CHANNEL,
  payload: Schema.Struct({
    url: Schema.String,
    filename: Schema.optional(Schema.String),
    mimeType: Schema.optional(Schema.String),
  }),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.fileDrag.prepareMedia")(function* (input, event) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    if (environment.platform !== "darwin" && environment.platform !== "win32") return false;
    if (!isHttpUrl(input.url)) return false;
    const electronWindow = yield* ElectronWindow.ElectronWindow;
    const window =
      event === undefined
        ? Option.none()
        : yield* electronWindow.appWindowByWebContentsId(event.sender.id);
    if (Option.isNone(window)) return false;
    const fs = yield* FileSystem.FileSystem;
    const senderId = event!.sender.id;
    return yield* Effect.promise(async () => {
      const staged = await stageRemoteMedia({
        fs,
        path: environment.path,
        senderId,
        session: window.value.webContents.session,
        url: input.url,
        filename: input.filename,
        mimeType: input.mimeType,
      });
      return staged !== null;
    });
  }),
});

export const startMediaDrag = makeIpcMethod({
  channel: IpcChannels.START_MEDIA_DRAG_CHANNEL,
  payload: Schema.Struct({
    environmentId: Schema.optional(Schema.NullOr(Schema.String)),
    path: Schema.optional(Schema.String),
    url: Schema.optional(Schema.String),
    filename: Schema.optional(Schema.String),
    mimeType: Schema.optional(Schema.String),
    bytes: Schema.optional(Schema.Uint8Array),
  }),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.fileDrag.startMedia")(function* (input, event) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    if (environment.platform !== "darwin" && environment.platform !== "win32") return false;
    const electronWindow = yield* ElectronWindow.ElectronWindow;
    const window =
      event === undefined
        ? Option.none()
        : yield* electronWindow.appWindowByWebContentsId(event.sender.id);
    if (Option.isNone(window)) return false;

    const fs = yield* FileSystem.FileSystem;
    let filePath: string | null = null;

    if (input.path && environment.path.isAbsolute(input.path) && input.environmentId) {
      const hostEnvironmentId = yield* getHostEnvironmentId.handler(undefined);
      if (hostEnvironmentId !== null && input.environmentId === hostEnvironmentId) {
        if (yield* fs.exists(input.path)) {
          filePath = input.path;
        }
      }
    }

    const senderId = event!.sender.id;
    const targetPath = yield* Effect.promise(async () => {
      try {
        if (filePath !== null) return filePath;
        if (isHttpUrl(input.url)) {
          return await stageRemoteMedia({
            fs,
            path: environment.path,
            senderId,
            session: window.value.webContents.session,
            url: input.url,
            filename: input.filename,
            mimeType: input.mimeType,
          });
        }
        if (input.bytes && input.bytes.byteLength > 0) {
          return await stageBytesMedia({
            fs,
            path: environment.path,
            bytes: input.bytes,
            filename: input.filename,
            mimeType: input.mimeType,
          });
        }
        return null;
      } catch {
        return null;
      }
    });
    if (targetPath === null || !(yield* fs.exists(targetPath))) {
      return false;
    }
    return yield* Effect.promise(async () => {
      try {
        const icon = await buildDragIcon(environment.path, targetPath);
        window.value.webContents.startDrag({ file: targetPath, icon });
        return true;
      } catch {
        return false;
      }
    });
  }),
});
