import {
  createPdfProgressThrottle,
  normalizePdfDownloadProgress,
  PDF_DISK_CACHE_MAX_BYTES,
  PDF_DISK_CACHE_MAX_ENTRIES,
  pdfCacheKeyDigest,
  pdfExternalUrlCacheKey,
  planPdfCacheEviction,
  type PdfCacheManifestEntry,
  type PdfDownloadProgress,
} from "@t3tools/client-runtime/pdf-download";
import { getMessages, msg } from "gt-react-native";

import { downloadAttachmentForPreview, FileResponseMismatchError } from "./attachmentDownload";

let partSequence = 0;
function nextPartToken(): string {
  partSequence += 1;
  return `${Date.now().toString(36)}-${partSequence.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const PDF_CACHE_DIRECTORY = "t3-pdf-cache";
const PDF_CACHE_MANIFEST = "manifest.json";

interface StoredPdfCacheEntry extends PdfCacheManifestEntry {
  readonly fileName: string;
}

const pinnedCacheKeyCounts = new Map<string, number>();

function pinCacheKey(key: string): void {
  pinnedCacheKeyCounts.set(key, (pinnedCacheKeyCounts.get(key) ?? 0) + 1);
}

function unpinCacheKey(key: string): void {
  const count = pinnedCacheKeyCounts.get(key) ?? 0;
  if (count <= 1) pinnedCacheKeyCounts.delete(key);
  else pinnedCacheKeyCounts.set(key, count - 1);
}

function pinnedKeySet(): Set<string> {
  return new Set(pinnedCacheKeyCounts.keys());
}

export function isPdfPreviewUri(uri: string): boolean {
  try {
    return /\.pdf$/i.test(new URL(uri).pathname);
  } catch {
    return false;
  }
}

export function pdfInitialPage(uri: string): number {
  const page = Number(new URLSearchParams(uri.split("#", 2)[1]).get("page"));
  return Number.isSafeInteger(page) && page > 0 ? page : 1;
}

export function pdfLinkUrl(href: string, sourceUri: string): string | null {
  if (href.trim().length === 0) return null;
  try {
    const url = new URL(href, sourceUri);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

async function verifyPdfHeader(fileUri: string): Promise<void> {
  const { File, FileMode } = await import("expo-file-system");
  const handle = new File(fileUri).open(FileMode.ReadOnly);
  try {
    const header = await handle.readBytes(5);
    if (String.fromCharCode(...header) !== "%PDF-") {
      throw new FileResponseMismatchError({
        message: (await getMessages())(
          msg("The server did not return a PDF. Check the connection and try again."),
        ),
      });
    }
  } finally {
    handle.close();
  }
}

async function openPdfCacheDirectory() {
  const fs = await import("expo-file-system");
  if (!fs.Directory || !fs.Paths?.cache || !fs.File) return null;
  const dir = new fs.Directory(fs.Paths.cache, PDF_CACHE_DIRECTORY);
  dir.create({ idempotent: true, intermediates: true });
  return { dir, File: fs.File };
}

function readManifest(
  dir: InstanceType<typeof import("expo-file-system").Directory>,
  FileCtor: typeof import("expo-file-system").File,
): Map<string, StoredPdfCacheEntry> {
  const manifestFile = new FileCtor(dir, PDF_CACHE_MANIFEST);
  const entries = new Map<string, StoredPdfCacheEntry>();
  if (!manifestFile.exists) return entries;
  try {
    const raw = manifestFile.textSync();
    const parsed = JSON.parse(raw) as StoredPdfCacheEntry[];
    if (!Array.isArray(parsed)) return entries;
    for (const entry of parsed) {
      if (
        entry &&
        typeof entry.key === "string" &&
        typeof entry.fileName === "string" &&
        typeof entry.sizeBytes === "number" &&
        typeof entry.lastAccessedAtMs === "number"
      ) {
        const target = new FileCtor(dir, entry.fileName);
        if (target.exists) entries.set(entry.key, entry);
      }
    }
  } catch {
    // Corrupted manifest rebuilds cleanly from subsequent writes.
  }
  return entries;
}

function writeManifest(
  dir: InstanceType<typeof import("expo-file-system").Directory>,
  FileCtor: typeof import("expo-file-system").File,
  entries: Map<string, StoredPdfCacheEntry>,
): void {
  try {
    const manifestFile = new FileCtor(dir, PDF_CACHE_MANIFEST);
    manifestFile.create({ overwrite: true });
    manifestFile.write(JSON.stringify([...entries.values()]));
  } catch {
    // Non-fatal; files remain bounded on next write.
  }
}

function evictManifestEntries(
  dir: InstanceType<typeof import("expo-file-system").Directory>,
  FileCtor: typeof import("expo-file-system").File,
  entries: Map<string, StoredPdfCacheEntry>,
  protectKey?: string,
): void {
  const pinned = pinnedKeySet();
  if (protectKey) pinned.add(protectKey);
  const evicted = planPdfCacheEviction([...entries.values()], pinned, {
    maxBytes: PDF_DISK_CACHE_MAX_BYTES,
    maxEntries: PDF_DISK_CACHE_MAX_ENTRIES,
  });
  for (const key of evicted) {
    const entry = entries.get(key);
    entries.delete(key);
    if (!entry) continue;
    try {
      const target = new FileCtor(dir, entry.fileName);
      if (target.exists) target.delete();
    } catch {
      // Ignore concurrent delete errors.
    }
  }
}

export interface PreparePdfPreviewOptions {
  readonly cacheKey?: string | undefined;
  readonly onProgress?: ((progress: PdfDownloadProgress) => void) | undefined;
}

export interface PreparedPdfPreview {
  readonly uri: string;
  readonly cached?: boolean;
  readonly dispose: () => void;
}

export async function preparePdfPreview(
  uri: string,
  signal: AbortSignal,
  options?: PreparePdfPreviewOptions,
): Promise<PreparedPdfPreview | null> {
  if (signal.aborted) return null;
  const source = uri.split("#", 1)[0]!;

  // Local file:// or content:// URIs open directly without copying or deleting the caller's file.
  if (/^(file|content):/.test(source)) {
    await verifyPdfHeader(source);
    if (signal.aborted) return null;
    return { uri: source, cached: true, dispose: () => {} };
  }

  const effectiveCacheKey = options?.cacheKey ?? pdfExternalUrlCacheKey(source);
  const throttle = options?.onProgress ? createPdfProgressThrottle() : null;
  const emitProgress = (bytesWritten: number, totalBytes: number, force = false) => {
    if (!options?.onProgress || !throttle) return;
    const normalized = normalizePdfDownloadProgress(bytesWritten, totalBytes);
    if (throttle.shouldEmit(normalized, force)) {
      options.onProgress(normalized);
    }
  };

  // Bounded LRU disk cache path (Android & any expo-file-system runtime with Paths.cache).
  if (effectiveCacheKey) {
    const cacheEnv = await openPdfCacheDirectory().catch(() => null);
    if (cacheEnv) {
      const { dir, File: FileCtor } = cacheEnv;
      const manifest = readManifest(dir, FileCtor);
      const existing = manifest.get(effectiveCacheKey);
      if (existing) {
        const cachedFile = new FileCtor(dir, existing.fileName);
        if (cachedFile.exists) {
          pinCacheKey(effectiveCacheKey);
          try {
            await verifyPdfHeader(cachedFile.uri);
          } catch {
            unpinCacheKey(effectiveCacheKey);
            manifest.delete(effectiveCacheKey);
            try {
              cachedFile.delete();
            } catch {
              // ignore
            }
            writeManifest(dir, FileCtor, manifest);
          }
          if (manifest.has(effectiveCacheKey)) {
            manifest.set(effectiveCacheKey, { ...existing, lastAccessedAtMs: Date.now() });
            writeManifest(dir, FileCtor, manifest);
            if (signal.aborted) {
              unpinCacheKey(effectiveCacheKey);
              return null;
            }
            let disposed = false;
            return {
              uri: cachedFile.uri,
              cached: true,
              dispose: () => {
                if (disposed) return;
                disposed = true;
                unpinCacheKey(effectiveCacheKey);
                const latest = readManifest(dir, FileCtor);
                evictManifestEntries(dir, FileCtor, latest);
                writeManifest(dir, FileCtor, latest);
              },
            };
          }
        }
      }

      // Cache miss: download to a temp `.part` file, verify `%PDF-`, and promote atomically.
      const digest = pdfCacheKeyDigest(effectiveCacheKey);
      const partFile = new FileCtor(dir, `${digest}-${nextPartToken()}.part`);
      const finalName = `${digest}.pdf`;
      const finalFile = new FileCtor(dir, finalName);
      try {
        emitProgress(0, -1, true);
        await FileCtor.downloadFileAsync(source, partFile, {
          signal,
          ...(options?.onProgress
            ? {
                onProgress: ({ bytesWritten, totalBytes }) =>
                  emitProgress(bytesWritten, totalBytes),
              }
            : {}),
        });
        if (signal.aborted) {
          if (partFile.exists) partFile.delete();
          return null;
        }
        await verifyPdfHeader(partFile.uri);
        if (signal.aborted) {
          if (partFile.exists) partFile.delete();
          return null;
        }
        if (finalFile.exists && (pinnedCacheKeyCounts.get(effectiveCacheKey) ?? 0) === 0) {
          try {
            finalFile.delete();
          } catch {
            // ignore
          }
        }
        if (!finalFile.exists) {
          partFile.move(finalFile);
        } else {
          // Another viewer already pinned this exact key while we downloaded.
          if (partFile.exists) partFile.delete();
        }
        const sizeBytes = finalFile.size ?? 0;
        const latest = readManifest(dir, FileCtor);
        latest.set(effectiveCacheKey, {
          key: effectiveCacheKey,
          fileName: finalName,
          sizeBytes,
          lastAccessedAtMs: Date.now(),
        });
        pinCacheKey(effectiveCacheKey);
        evictManifestEntries(dir, FileCtor, latest, effectiveCacheKey);
        writeManifest(dir, FileCtor, latest);
        let disposed = false;
        return {
          uri: finalFile.uri,
          cached: false,
          dispose: () => {
            if (disposed) return;
            disposed = true;
            unpinCacheKey(effectiveCacheKey);
            const current = readManifest(dir, FileCtor);
            evictManifestEntries(dir, FileCtor, current);
            writeManifest(dir, FileCtor, current);
          },
        };
      } catch (error) {
        try {
          if (partFile.exists) partFile.delete();
        } catch {
          // ignore cleanup failure
        }
        if (signal.aborted) return null;
        throw error;
      }
    }
  }

  // Fallback path (no cacheKey or test environment without Paths.cache): stream via attachmentDownload.
  const cached = await downloadAttachmentForPreview({
    url: source,
    attachment: { name: "preview.pdf", mimeType: "application/pdf" },
    signal,
    ...(options?.onProgress
      ? {
          onProgress: ({ bytesWritten, totalBytes }) => emitProgress(bytesWritten, totalBytes),
        }
      : {}),
  });
  if (cached === null) return null;
  try {
    await verifyPdfHeader(cached.uri);
    if (signal.aborted) {
      cached.dispose();
      return null;
    }
    return cached;
  } catch (error) {
    cached.dispose();
    if (signal.aborted) return null;
    throw error;
  }
}
