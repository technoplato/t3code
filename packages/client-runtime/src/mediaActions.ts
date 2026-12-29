import type { AssetResource } from "@t3tools/contracts/assets";
import { type ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { splitFilePathPosition } from "@t3tools/shared/fileLinks";
import { mediaMimeType, mediaMimeTypeFromExtension } from "@t3tools/shared/mediaPreview";
import { isAbsolutePath, isWindowsAbsolutePath } from "@t3tools/shared/path";

// The file host can use a different path style from the client.
export function formatFilePathForClipboard(path: string, hostPath = path): string {
  return isWindowsAbsolutePath(hostPath) ? path.replaceAll("/", "\\") : path;
}

export type MediaActionId =
  | "copy-full-path"
  | "copy-relative-path"
  | "copy-url"
  | "open-file"
  | "save"
  | "save-to-library"
  | "copy-image"
  | "copy-file";

const HAS_EXTENSION = /\.[a-z0-9]{1,12}$/i;
const HOME_PREFIX = /^~[\\/]/;

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".c": "text/plain",
  ".cc": "text/plain",
  ".cpp": "text/plain",
  ".css": "text/css",
  ".csv": "text/csv",
  ".go": "text/plain",
  ".gz": "application/gzip",
  ".h": "text/plain",
  ".hpp": "text/plain",
  ".htm": "text/html",
  ".html": "text/html",
  ".java": "text/plain",
  ".js": "text/javascript",
  ".json": "application/json",
  ".jsx": "text/javascript",
  ".kt": "text/plain",
  ".kts": "text/plain",
  ".m": "text/plain",
  ".m4a": "audio/mp4",
  ".markdown": "text/markdown",
  ".md": "text/markdown",
  ".mdx": "text/markdown",
  ".mjs": "text/javascript",
  ".mm": "text/plain",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".pdf": "application/pdf",
  ".py": "text/x-python",
  ".rb": "text/x-ruby",
  ".rs": "text/plain",
  ".sh": "text/x-shellscript",
  ".sql": "text/plain",
  ".swift": "text/plain",
  ".tar": "application/x-tar",
  ".toml": "text/plain",
  ".ts": "text/plain",
  ".tsx": "text/plain",
  ".txt": "text/plain",
  ".wav": "audio/wav",
  ".xml": "application/xml",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
  ".zip": "application/zip",
};

const EXTENSION_BY_MIME: Readonly<Record<string, string>> = {
  "application/gzip": ".gz",
  "application/json": ".json",
  "application/pdf": ".pdf",
  "application/x-tar": ".tar",
  "application/xml": ".xml",
  "application/zip": ".zip",
  "audio/aac": ".aac",
  "audio/mp4": ".m4a",
  "audio/mpeg": ".mp3",
  "audio/ogg": ".ogg",
  "audio/wav": ".wav",
  "image/avif": ".avif",
  "image/bmp": ".bmp",
  "image/gif": ".gif",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/svg+xml": ".svg",
  "image/tiff": ".tiff",
  "image/webp": ".webp",
  "text/css": ".css",
  "text/csv": ".csv",
  "text/html": ".html",
  "text/javascript": ".js",
  "text/markdown": ".md",
  "text/plain": ".txt",
  "text/x-markdown": ".md",
  "text/x-python": ".py",
  "text/x-ruby": ".rb",
  "text/x-shellscript": ".sh",
  "text/xml": ".xml",
  "text/yaml": ".yaml",
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
};

export function stripDragUrlFragment(url: string): string {
  const hashIndex = url.indexOf("#");
  return hashIndex >= 0 ? url.slice(0, hashIndex) : url;
}

function guessMimeFromCandidate(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.toLowerCase().startsWith("data:")) {
    const match = /^data:([^;,]+)/i.exec(trimmed);
    return match?.[1]?.trim().toLowerCase() || undefined;
  }
  const withoutHash = stripDragUrlFragment(trimmed);
  const withoutQuery = withoutHash.split("?")[0] ?? withoutHash;
  const clean = splitFilePathPosition(withoutQuery).path;
  const basename = clean.split(/[\\/]/).pop() ?? clean;
  const dot = basename.lastIndexOf(".");
  if (dot >= 0) {
    const ext = basename.slice(dot).toLowerCase();
    const known = mediaMimeTypeFromExtension(ext) ?? MIME_BY_EXTENSION[ext];
    if (known) return known;
  }
  return mediaMimeType(clean) ?? undefined;
}

export function inferFileDragMimeType(options: {
  readonly mimeType?: string | null | undefined;
  readonly fileName?: string | null | undefined;
  readonly path?: string | null | undefined;
  readonly url?: string | null | undefined;
}): string | undefined {
  const explicit = options.mimeType?.split(";")[0]?.trim().toLowerCase();
  if (explicit) return explicit;
  return (
    guessMimeFromCandidate(options.path) ??
    guessMimeFromCandidate(options.fileName) ??
    guessMimeFromCandidate(options.url)
  );
}

/**
 * Sanitizes a filename for OS drag sessions and Chromium `DownloadURL` (`<mime>:<name>:<url>`),
 * replacing path separators, control characters, and `:` delimiters while preserving extensions.
 */
export function sanitizeFileDragName(options: {
  readonly fileName?: string | null | undefined;
  readonly path?: string | null | undefined;
  readonly url?: string | null | undefined;
  readonly mimeType?: string | null | undefined;
  readonly fallbackStem?: string | undefined;
}): string {
  const fallback = options.fallbackStem ?? "file";
  const explicit = options.fileName
    ? splitFilePathPosition(options.fileName.trim()).path
    : undefined;
  const cleanPath = options.path ? splitFilePathPosition(options.path).path : undefined;
  const pathBase = cleanPath ? cleanPath.split(/[\\/]/).pop()?.trim() : undefined;
  let urlBase: string | undefined;
  if (options.url && /^https?:\/\//i.test(options.url)) {
    try {
      const pathname = new URL(options.url).pathname;
      const decoded = decodeURIComponent(pathname.split("/").pop() ?? "").trim();
      if (decoded) urlBase = decoded;
    } catch {
      // Ignore malformed URLs.
    }
  }

  const raw =
    (explicit && HAS_EXTENSION.test(explicit) ? explicit : undefined) ??
    (pathBase && HAS_EXTENSION.test(pathBase) ? pathBase : undefined) ??
    (urlBase && HAS_EXTENSION.test(urlBase) ? urlBase : undefined) ??
    explicit ??
    pathBase ??
    urlBase ??
    fallback;

  let cleaned = "";
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    cleaned += code < 0x20 || code === 0x7f || '/\\:*?"<>|'.includes(ch) ? "_" : ch;
  }
  cleaned = cleaned.replace(/^\.+/, "").trim() || fallback;
  if (HAS_EXTENSION.test(cleaned)) return cleaned;
  const normalizedMime = options.mimeType?.split(";")[0]?.trim().toLowerCase();
  const ext = normalizedMime ? EXTENSION_BY_MIME[normalizedMime] : undefined;
  return ext ? `${cleaned}${ext}` : cleaned;
}

/**
 * Formats a Chromium/HTML5 `DownloadURL` payload (`<mime>:<sanitizedFileName>:<absoluteUrl>`)
 * for dragging remote/browser file chips and file tree rows out to Finder, Explorer, or apps.
 */
export function formatBrowserDownloadUrl(options: {
  readonly url: string;
  readonly fileName?: string | null | undefined;
  readonly path?: string | null | undefined;
  readonly mimeType?: string | null | undefined;
}): {
  readonly url: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly downloadUrl: string;
} | null {
  const cleanUrl = stripDragUrlFragment(options.url.trim());
  if (!/^(?:https?|blob):/i.test(cleanUrl)) return null;
  const mimeType =
    inferFileDragMimeType({
      mimeType: options.mimeType,
      fileName: options.fileName,
      path: options.path,
      url: cleanUrl,
    }) ?? "application/octet-stream";
  const fileName = sanitizeFileDragName({
    fileName: options.fileName,
    path: options.path,
    url: cleanUrl,
    mimeType,
  });
  return {
    url: cleanUrl,
    fileName,
    mimeType,
    downloadUrl: `${mimeType}:${fileName}:${cleanUrl}`,
  };
}

/**
 * Builds an attachment-disposition `AssetResource` that authorizes downloading any host or
 * workspace file (PDFs, Markdown, source files, images, videos, archives) for drag staging.
 */
export function buildFileDragAssetResource(options: {
  readonly path: string;
  readonly threadId?: ThreadId | null | undefined;
  readonly cwd?: string | null | undefined;
}): AssetResource | null {
  const cleanPath = splitFilePathPosition(options.path.trim()).path.trim();
  if (!cleanPath || cleanPath.endsWith("/") || cleanPath.endsWith("\\")) return null;
  const path = TrimmedNonEmptyString.make(cleanPath);
  if (options.threadId != null) {
    return {
      _tag: "media-file",
      threadId: options.threadId,
      path,
      disposition: "attachment",
    };
  }
  const cwd = options.cwd?.trim();
  if (cwd) {
    return {
      _tag: "draft-workspace-file",
      cwd: TrimmedNonEmptyString.make(cwd),
      path,
      disposition: "attachment",
    };
  }
  if (isAbsolutePath(cleanPath) || HOME_PREFIX.test(cleanPath)) {
    return {
      _tag: "draft-workspace-file",
      cwd: TrimmedNonEmptyString.make("/"),
      path,
      disposition: "attachment",
    };
  }
  return null;
}
