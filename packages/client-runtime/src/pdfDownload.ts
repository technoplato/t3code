import { SOURCE_CONTROL_MEDIA_ASSET, type AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { isWindowsAbsolutePath } from "@t3tools/shared/path";

import { sourceControlClients } from "./sourceControlClients.ts";

/** Bounded local disk cache defaults shared by mobile iOS, Android, and Nitro hosts. */
export const PDF_DISK_CACHE_MAX_BYTES = 150 * 1024 * 1024;
export const PDF_DISK_CACHE_MAX_ENTRIES = 40;

/** Bounded in-memory PDF byte cache defaults for web and desktop (fits multi-PDF decks up to 64 MB). */
const PDF_MEMORY_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const PDF_MEMORY_CACHE_MAX_ENTRIES = 8;

/** Default UI progress emission throttle (~80 ms or >= 1% progress step). */
const PDF_PROGRESS_THROTTLE_MS = 80;
const PDF_PROGRESS_MIN_STEP = 0.01;

/** Inactivity/stall timeout reset whenever download bytes arrive. */
export const PDF_STALL_TIMEOUT_MS = 30_000;

export interface PdfDownloadProgress {
  readonly bytesWritten: number;
  readonly totalBytes: number | null;
  readonly fraction: number | null;
}

export type PdfDownloadState =
  | { readonly phase: "idle" }
  | { readonly phase: "resolving"; readonly fileName: string }
  | {
      readonly phase: "downloading";
      readonly fileName: string;
      readonly bytesWritten: number;
      readonly totalBytes: number | null;
      readonly fraction: number | null;
    }
  | { readonly phase: "ready"; readonly fileName: string }
  | {
      readonly phase: "error";
      readonly fileName: string;
      readonly message: string;
      readonly retryable: boolean;
    }
  | { readonly phase: "cancelled"; readonly fileName: string };

export function pdfDownloadIdle(): PdfDownloadState {
  return { phase: "idle" };
}

export function pdfDownloadResolving(fileName: string): PdfDownloadState {
  return { phase: "resolving", fileName };
}

export function pdfDownloadDownloading(
  fileName: string,
  bytesWritten: number,
  totalBytes?: number | null,
): PdfDownloadState {
  const normalized = normalizePdfDownloadProgress(bytesWritten, totalBytes);
  return {
    phase: "downloading",
    fileName,
    bytesWritten: normalized.bytesWritten,
    totalBytes: normalized.totalBytes,
    fraction: normalized.fraction,
  };
}

export function pdfDownloadReady(fileName: string): PdfDownloadState {
  return { phase: "ready", fileName };
}

export function pdfDownloadError(
  fileName: string,
  message: string,
  retryable = true,
): PdfDownloadState {
  return { phase: "error", fileName, message, retryable };
}

export function pdfDownloadCancelled(fileName: string): PdfDownloadState {
  return { phase: "cancelled", fileName };
}

function normalizePdfResourcePath(rawPath: string): string {
  const slashes = rawPath.replace(/\\/g, "/");
  if (slashes === "/") return "/";
  const trimmed = slashes.replace(/\/+$/, "");
  return trimmed.startsWith("./") ? trimmed.slice(2) : trimmed;
}

function isAbsoluteResourcePath(normalizedPath: string): boolean {
  return normalizedPath.startsWith("/") || isWindowsAbsolutePath(normalizedPath);
}

/**
 * Deterministic PDF cache key for an environment asset (never keyed on ephemeral signed tokens).
 * Workspace/host files require `fileRevision`; attachments are immutable per ID.
 */
export function pdfAssetCacheKey(
  environmentId: EnvironmentId,
  resource: AssetResource,
  fileRevision?: string,
): string | undefined {
  switch (resource._tag) {
    case "attachment":
      return `t3-pdf:attachment:${JSON.stringify([environmentId, resource.attachmentId])}`;
    case SOURCE_CONTROL_MEDIA_ASSET: {
      const media = sourceControlClients.mediaUrl(resource.url);
      return media?.immutable
        ? `t3-pdf:media:${JSON.stringify([environmentId, media.fetchUrl])}`
        : undefined;
    }
    case "media-file":
    case "workspace-file":
    case "draft-workspace-file": {
      if (!fileRevision) return undefined;
      const normalizedPath = normalizePdfResourcePath(resource.path);
      // An absolute path + server fileRevision uniquely identifies the exact host file
      // across workspace-file / media-file / draft-workspace-file entry points.
      const scope = isAbsoluteResourcePath(normalizedPath)
        ? ""
        : resource._tag === "draft-workspace-file"
          ? `cwd:${normalizePdfResourcePath(resource.cwd)}`
          : `thread:${resource.threadId}`;
      return `t3-pdf:file:${JSON.stringify([environmentId, scope, normalizedPath, fileRevision])}`;
    }
    default:
      return undefined;
  }
}

/**
 * Builds a deterministic cache key for external `http(s)://` PDFs by normalizing
 * the URL and stripping any `#fragment` (e.g. `#page=3`).
 *
 * Never caches T3 signed `/api/assets/<token>/...` URLs by URL string because
 * every mint embeds an ephemeral 1-hour token.
 */
export function pdfExternalUrlCacheKey(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
    if (parsed.pathname.startsWith("/api/assets/")) return undefined;
    parsed.hash = "";
    return `t3-pdf:url:${parsed.href}`;
  } catch {
    return undefined;
  }
}

/** Returns true when `bytes` starts with the standard 5-byte `%PDF-` signature. */
export function hasPdfMagicHeader(bytes: ArrayBuffer | Uint8Array): boolean {
  const view =
    bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes, 0, Math.min(5, bytes.byteLength));
  return (
    view.byteLength >= 5 &&
    view[0] === 0x25 &&
    view[1] === 0x50 &&
    view[2] === 0x44 &&
    view[3] === 0x46 &&
    view[4] === 0x2d
  );
}

/**
 * Deterministic 128-bit hex digest suitable for safe cache filenames across JS runtimes
 * without relying on async WebCrypto or Node-only `crypto`.
 */
export function pdfCacheKeyDigest(cacheKey: string): string {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(cacheKey);
  // Four independent 32-bit FNV-1a lanes seeded with distinct constants for 128-bit spread.
  let h0 = 0x811c9dc5;
  let h1 = 0x9e3779b9;
  let h2 = 0x85ebca6b;
  let h3 = 0xc2b2ae35;
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i]!;
    h0 = Math.imul(h0 ^ byte, 0x01000193) >>> 0;
    h1 = Math.imul(h1 ^ ((byte + i) & 0xff), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((byte ^ 0x5a) + (i >>> 1)), 0x01000193) >>> 0;
    h3 = Math.imul(h3 ^ ((byte ^ 0xa5) + ((i * 7) & 0xff)), 0x01000193) >>> 0;
  }
  return [h0, h1, h2, h3].map((lane) => lane.toString(16).padStart(8, "0")).join("");
}

export interface PdfCacheManifestEntry {
  readonly key: string;
  readonly sizeBytes: number;
  readonly lastAccessedAtMs: number;
}

export interface PdfCacheLimits {
  readonly maxBytes?: number;
  readonly maxEntries?: number;
}

/**
 * Plans bounded LRU evictions for a PDF cache manifest.
 *
 * Returns keys to evict (oldest `lastAccessedAtMs` first) so the remaining entries
 * fit within `maxBytes` and `maxEntries`, while NEVER evicting keys present in
 * `pinnedKeys`.
 */
export function planPdfCacheEviction(
  entries: readonly PdfCacheManifestEntry[],
  pinnedKeys: ReadonlySet<string>,
  limits: PdfCacheLimits = {},
): readonly string[] {
  const maxBytes = Math.max(0, limits.maxBytes ?? PDF_DISK_CACHE_MAX_BYTES);
  const maxEntries = Math.max(0, limits.maxEntries ?? PDF_DISK_CACHE_MAX_ENTRIES);

  let totalBytes = 0;
  let totalCount = 0;
  const evictable: PdfCacheManifestEntry[] = [];

  for (const entry of entries) {
    const size = Number.isFinite(entry.sizeBytes) && entry.sizeBytes > 0 ? entry.sizeBytes : 0;
    totalBytes += size;
    totalCount += 1;
    if (!pinnedKeys.has(entry.key)) {
      evictable.push({ ...entry, sizeBytes: size });
    }
  }

  if (totalBytes <= maxBytes && totalCount <= maxEntries) {
    return [];
  }

  evictable.sort((a, b) => {
    if (a.lastAccessedAtMs !== b.lastAccessedAtMs) {
      return a.lastAccessedAtMs - b.lastAccessedAtMs;
    }
    return a.key.localeCompare(b.key);
  });

  const evicted: string[] = [];
  for (const candidate of evictable) {
    if (totalBytes <= maxBytes && totalCount <= maxEntries) break;
    evicted.push(candidate.key);
    totalBytes = Math.max(0, totalBytes - candidate.sizeBytes);
    totalCount -= 1;
  }

  return evicted;
}

/**
 * Normalizes raw download byte counters into a clamped `0..1` fraction.
 * Indeterminate (`totalBytes <= 0` or missing) reports `totalBytes: null` and `fraction: null`.
 */
export function normalizePdfDownloadProgress(
  bytesWritten: number,
  totalBytes?: number | null,
): PdfDownloadProgress {
  const safeWritten =
    typeof bytesWritten === "number" && Number.isFinite(bytesWritten) && bytesWritten > 0
      ? Math.floor(bytesWritten)
      : 0;
  const safeTotal =
    typeof totalBytes === "number" && Number.isFinite(totalBytes) && totalBytes > 0
      ? Math.floor(totalBytes)
      : null;
  if (safeTotal === null) {
    return {
      bytesWritten: safeWritten,
      totalBytes: null,
      fraction: null,
    };
  }
  const fraction = Math.max(0, Math.min(1, safeWritten / safeTotal));
  return {
    bytesWritten: safeWritten,
    totalBytes: safeTotal,
    fraction,
  };
}

/**
 * Formats byte progress for display:
 * - Determinate: `1.4 MB / 8.2 MB · 17%`
 * - Indeterminate with bytes received: `1.4 MB`
 * - Zero bytes received: `null`
 */
export function formatPdfDownloadProgress(progress: PdfDownloadProgress): string | null {
  if (progress.totalBytes !== null && progress.fraction !== null) {
    const percent = Math.round(progress.fraction * 100);
    return `${formatBytes(progress.bytesWritten)} / ${formatBytes(progress.totalBytes)} · ${percent}%`;
  }
  if (progress.bytesWritten > 0) {
    return formatBytes(progress.bytesWritten);
  }
  return null;
}

export interface PdfProgressThrottleOptions {
  readonly minIntervalMs?: number;
  readonly minFractionStep?: number;
  readonly now?: () => number;
}

export interface PdfProgressThrottle {
  readonly shouldEmit: (progress: PdfDownloadProgress, force?: boolean) => boolean;
  readonly reset: () => void;
}

/**
 * Throttles frequent byte-progress callbacks to ~80 ms intervals or >= 1% steps,
 * always emitting the first non-zero sample and 100% completion immediately.
 */
export function createPdfProgressThrottle(
  options: PdfProgressThrottleOptions = {},
): PdfProgressThrottle {
  const minIntervalMs = options.minIntervalMs ?? PDF_PROGRESS_THROTTLE_MS;
  const minFractionStep = options.minFractionStep ?? PDF_PROGRESS_MIN_STEP;
  const now = options.now ?? Date.now;

  let emittedAny = false;
  let lastEmitMs = -Infinity;
  let lastFraction: number | null = null;
  let lastBytes = -1;

  return {
    shouldEmit(progress, force = false) {
      const currentMs = now();
      const isComplete = progress.fraction !== null && progress.fraction >= 1;
      const elapsed = currentMs - lastEmitMs;
      const fractionDelta =
        progress.fraction !== null && lastFraction !== null
          ? Math.abs(progress.fraction - lastFraction)
          : null;

      const changed =
        progress.bytesWritten !== lastBytes || progress.fraction !== lastFraction || !emittedAny;

      if (!force && !changed) return false;

      const allowed =
        force ||
        !emittedAny ||
        isComplete ||
        elapsed >= minIntervalMs ||
        (fractionDelta !== null && fractionDelta >= minFractionStep);

      if (!allowed) return false;

      emittedAny = true;
      lastEmitMs = currentMs;
      lastFraction = progress.fraction;
      lastBytes = progress.bytesWritten;
      return true;
    },
    reset() {
      emittedAny = false;
      lastEmitMs = -Infinity;
      lastFraction = null;
      lastBytes = -1;
    },
  };
}

export interface PdfByteCache {
  readonly get: (key: string) => ArrayBuffer | undefined;
  readonly set: (key: string, bytes: ArrayBuffer | Uint8Array) => void;
  readonly has: (key: string) => boolean;
  readonly delete: (key: string) => void;
  readonly clear: () => void;
  readonly size: () => number;
  readonly totalBytes: () => number;
}

/**
 * Bounded in-memory LRU cache of PDF bytes shared across inline thumbnails and
 * full PDF viewers on web/desktop.
 *
 * Always stores and returns defensive copies so transferring an `ArrayBuffer`
 * to `pdf.js`'s Web Worker never detaches the cached bytes.
 */
export function createPdfByteCache(
  limits: PdfCacheLimits = {
    maxBytes: PDF_MEMORY_CACHE_MAX_BYTES,
    maxEntries: PDF_MEMORY_CACHE_MAX_ENTRIES,
  },
  now: () => number = Date.now,
): PdfByteCache {
  const maxBytes = Math.max(0, limits.maxBytes ?? PDF_MEMORY_CACHE_MAX_BYTES);
  const maxEntries = Math.max(0, limits.maxEntries ?? PDF_MEMORY_CACHE_MAX_ENTRIES);
  const entries = new Map<string, { readonly bytes: Uint8Array; lastAccessedAtMs: number }>();
  let accessSeq = 0;
  const nextAccessStamp = () => {
    const stamp = now();
    accessSeq = Math.max(accessSeq + 1, stamp);
    return accessSeq;
  };

  const toCopy = (input: ArrayBuffer | Uint8Array): Uint8Array => {
    const view = input instanceof Uint8Array ? input : new Uint8Array(input);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy;
  };

  const evict = (pinnedKey?: string) => {
    const manifest: PdfCacheManifestEntry[] = [];
    for (const [key, entry] of entries) {
      manifest.push({
        key,
        sizeBytes: entry.bytes.byteLength,
        lastAccessedAtMs: entry.lastAccessedAtMs,
      });
    }
    const pinned = pinnedKey === undefined ? new Set<string>() : new Set([pinnedKey]);
    for (const key of planPdfCacheEviction(manifest, pinned, { maxBytes, maxEntries })) {
      entries.delete(key);
    }
  };

  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      entry.lastAccessedAtMs = nextAccessStamp();
      const copy = new Uint8Array(entry.bytes.byteLength);
      copy.set(entry.bytes);
      return copy.buffer;
    },
    set(key, input) {
      const copy = toCopy(input);
      if (copy.byteLength === 0 || copy.byteLength > maxBytes || maxEntries === 0) {
        return;
      }
      entries.set(key, { bytes: copy, lastAccessedAtMs: nextAccessStamp() });
      evict(key);
    },
    has(key) {
      return entries.has(key);
    },
    delete(key) {
      entries.delete(key);
    },
    clear() {
      entries.clear();
    },
    size() {
      return entries.size;
    },
    totalBytes() {
      let sum = 0;
      for (const entry of entries.values()) sum += entry.bytes.byteLength;
      return sum;
    },
  };
}
