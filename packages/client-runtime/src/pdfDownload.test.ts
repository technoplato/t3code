import { SOURCE_CONTROL_MEDIA_ASSET } from "@t3tools/contracts/assets";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  createPdfByteCache,
  createPdfProgressThrottle,
  formatPdfDownloadProgress,
  hasPdfMagicHeader,
  normalizePdfDownloadProgress,
  pdfAssetCacheKey,
  pdfCacheKeyDigest,
  pdfDownloadCancelled,
  pdfDownloadDownloading,
  pdfDownloadError,
  pdfDownloadIdle,
  pdfDownloadReady,
  pdfDownloadResolving,
  pdfExternalUrlCacheKey,
  planPdfCacheEviction,
} from "./pdfDownload.ts";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const thread1 = ThreadId.make("thread-1");
const thread2 = ThreadId.make("thread-2");

describe("pdfDownload state helpers", () => {
  it("constructs typed download progress states cleanly", () => {
    expect(pdfDownloadIdle()).toEqual({ phase: "idle" });
    expect(pdfDownloadResolving("report.pdf")).toEqual({
      phase: "resolving",
      fileName: "report.pdf",
    });
    expect(pdfDownloadDownloading("report.pdf", 512, 1024)).toEqual({
      phase: "downloading",
      fileName: "report.pdf",
      bytesWritten: 512,
      totalBytes: 1024,
      fraction: 0.5,
    });
    expect(pdfDownloadReady("report.pdf")).toEqual({
      phase: "ready",
      fileName: "report.pdf",
    });
    expect(pdfDownloadError("report.pdf", "Network error", true)).toEqual({
      phase: "error",
      fileName: "report.pdf",
      message: "Network error",
      retryable: true,
    });
    expect(pdfDownloadCancelled("report.pdf")).toEqual({
      phase: "cancelled",
      fileName: "report.pdf",
    });
  });
});

describe("pdfAssetCacheKey & pdfExternalUrlCacheKey", () => {
  it("keys workspace and media files by normalized path and fileRevision, ignoring resource tag differences for absolute paths", () => {
    const mediaKey = pdfAssetCacheKey(
      envA,
      { _tag: "media-file", threadId: thread1, path: "/repo/docs/spec.pdf" },
      "1:42:1000:10:10",
    );
    const workspaceKey = pdfAssetCacheKey(
      envA,
      { _tag: "workspace-file", threadId: thread2, path: "/repo/docs/spec.pdf/" },
      "1:42:1000:10:10",
    );
    const editedKey = pdfAssetCacheKey(
      envA,
      { _tag: "workspace-file", threadId: thread2, path: "/repo/docs/spec.pdf" },
      "1:42:1005:20:20",
    );

    expect(mediaKey).toBeDefined();
    expect(mediaKey).toBe(workspaceKey);
    expect(editedKey).not.toBe(mediaKey);
  });

  it("scopes relative paths by thread or draft cwd and returns undefined when fileRevision is absent", () => {
    expect(
      pdfAssetCacheKey(
        envA,
        { _tag: "workspace-file", threadId: thread1, path: "./docs/spec.pdf" },
        undefined,
      ),
    ).toBeUndefined();

    const rel1 = pdfAssetCacheKey(
      envA,
      { _tag: "workspace-file", threadId: thread1, path: "./docs/spec.pdf" },
      "rev-1",
    );
    const rel2 = pdfAssetCacheKey(
      envA,
      { _tag: "workspace-file", threadId: thread2, path: "docs/spec.pdf" },
      "rev-1",
    );
    const draft = pdfAssetCacheKey(
      envA,
      { _tag: "draft-workspace-file", cwd: "/repo-a", path: "docs/spec.pdf" },
      "rev-1",
    );

    expect(rel1).toBeDefined();
    expect(rel2).toBeDefined();
    expect(draft).toBeDefined();
    expect(rel1).not.toBe(rel2);
    expect(rel1).not.toBe(draft);
  });

  it("keys attachments stably by environment and attachmentId regardless of optional fileRevision", () => {
    const a1 = pdfAssetCacheKey(
      envA,
      { _tag: "attachment", attachmentId: "att-1", fileName: "a.pdf", mimeType: "application/pdf" },
      "rev-1",
    );
    const a2 = pdfAssetCacheKey(
      envA,
      { _tag: "attachment", attachmentId: "att-1", disposition: "inline" },
      "rev-2",
    );
    const otherEnv = pdfAssetCacheKey(envB, { _tag: "attachment", attachmentId: "att-1" }, "rev-1");
    const noRev = pdfAssetCacheKey(envA, { _tag: "attachment", attachmentId: "att-1" });

    expect(a1).toBe(a2);
    expect(a1).toBe(noRev);
    expect(a1).not.toBe(otherEnv);
  });

  it("validates %PDF- magic headers cleanly", () => {
    const enc = new TextEncoder();
    expect(hasPdfMagicHeader(enc.encode("%PDF-1.7\n"))).toBe(true);
    expect(hasPdfMagicHeader(enc.encode("%PDF-1.7").buffer)).toBe(true);
    expect(hasPdfMagicHeader(enc.encode("<html>login</html>"))).toBe(false);
    expect(hasPdfMagicHeader(enc.encode("%PDF"))).toBe(false);
    expect(hasPdfMagicHeader(new Uint8Array(0))).toBe(false);
  });

  it("strips fragments on external URLs and rejects ephemeral signed /api/assets URLs", () => {
    expect(pdfExternalUrlCacheKey("https://example.com/manual.pdf#page=7")).toBe(
      "t3-pdf:url:https://example.com/manual.pdf",
    );
    expect(pdfExternalUrlCacheKey("https://example.com/manual.pdf?v=2#zoom=100")).toBe(
      "t3-pdf:url:https://example.com/manual.pdf?v=2",
    );
    expect(
      pdfExternalUrlCacheKey("https://host.test/api/assets/ephemeral-token.sig/report.pdf#page=1"),
    ).toBeUndefined();
    expect(pdfExternalUrlCacheKey("file:///tmp/local.pdf")).toBeUndefined();
    expect(pdfExternalUrlCacheKey("not a url")).toBeUndefined();
  });

  it("produces stable 32-char hex digests for cache filenames", () => {
    const d1 = pdfCacheKeyDigest("t3-pdf:file:a");
    const d2 = pdfCacheKeyDigest("t3-pdf:file:a");
    const d3 = pdfCacheKeyDigest("t3-pdf:file:b");
    expect(d1).toMatch(/^[\da-f]{32}$/);
    expect(d1).toBe(d2);
    expect(d1).not.toBe(d3);
  });

  it("handles non-immutable source-control media safely", () => {
    expect(
      pdfAssetCacheKey(envA, {
        _tag: SOURCE_CONTROL_MEDIA_ASSET,
        cwd: "/repo",
        url: "https://example.com/private/doc.pdf",
      }),
    ).toBeUndefined();
  });
});

describe("planPdfCacheEviction", () => {
  it("evicts oldest unpinned entries until both byte and count limits are satisfied", () => {
    const entries = [
      { key: "k1", sizeBytes: 40, lastAccessedAtMs: 100 },
      { key: "k2", sizeBytes: 50, lastAccessedAtMs: 200 },
      { key: "k3", sizeBytes: 60, lastAccessedAtMs: 300 },
      { key: "k4", sizeBytes: 30, lastAccessedAtMs: 400 },
    ];
    expect(planPdfCacheEviction(entries, new Set(), { maxBytes: 100, maxEntries: 3 })).toEqual([
      "k1",
      "k2",
    ]);
    expect(planPdfCacheEviction(entries, new Set(), { maxBytes: 1000, maxEntries: 2 })).toEqual([
      "k1",
      "k2",
    ]);
  });

  it("never evicts pinned active keys even when pinned keys alone exceed limits", () => {
    const entries = [
      { key: "pinned-old", sizeBytes: 120, lastAccessedAtMs: 10 },
      { key: "unpinned-mid", sizeBytes: 30, lastAccessedAtMs: 20 },
      { key: "unpinned-new", sizeBytes: 30, lastAccessedAtMs: 30 },
    ];
    expect(
      planPdfCacheEviction(entries, new Set(["pinned-old"]), { maxBytes: 100, maxEntries: 1 }),
    ).toEqual(["unpinned-mid", "unpinned-new"]);
  });
});

describe("normalizePdfDownloadProgress, formatPdfDownloadProgress & throttle", () => {
  it("clamps fractions and handles indeterminate totals cleanly", () => {
    expect(normalizePdfDownloadProgress(1_500_000, 10_000_000)).toEqual({
      bytesWritten: 1_500_000,
      totalBytes: 10_000_000,
      fraction: 0.15,
    });
    expect(normalizePdfDownloadProgress(1200, 1000)).toEqual({
      bytesWritten: 1200,
      totalBytes: 1000,
      fraction: 1,
    });
    expect(normalizePdfDownloadProgress(-5, -1)).toEqual({
      bytesWritten: 0,
      totalBytes: null,
      fraction: null,
    });
    expect(normalizePdfDownloadProgress(524_288, 0)).toEqual({
      bytesWritten: 524_288,
      totalBytes: null,
      fraction: null,
    });
  });

  it("formats human-readable byte progress strings", () => {
    expect(formatPdfDownloadProgress(normalizePdfDownloadProgress(1_468_006, 8_598_323))).toBe(
      "1.4 MB / 8.2 MB · 17%",
    );
    expect(formatPdfDownloadProgress(normalizePdfDownloadProgress(1_468_006, -1))).toBe("1.4 MB");
    expect(formatPdfDownloadProgress(normalizePdfDownloadProgress(0, -1))).toBeNull();
  });

  it("throttles progress updates by interval or >=1% step while always emitting first and completion", () => {
    let clock = 1000;
    const throttle = createPdfProgressThrottle({
      minIntervalMs: 80,
      minFractionStep: 0.01,
      now: () => clock,
    });

    // First sample emits immediately.
    expect(throttle.shouldEmit(normalizePdfDownloadProgress(100, 10_000))).toBe(true);
    // Tiny step within 80ms is suppressed.
    clock += 20;
    expect(throttle.shouldEmit(normalizePdfDownloadProgress(150, 10_000))).toBe(false);
    // >=1% step emits even within 80ms.
    clock += 10;
    expect(throttle.shouldEmit(normalizePdfDownloadProgress(250, 10_000))).toBe(true);
    // After 80ms elapsed, even a small byte change emits.
    clock += 80;
    expect(throttle.shouldEmit(normalizePdfDownloadProgress(260, 10_000))).toBe(true);
    // Identical sample is suppressed.
    clock += 100;
    expect(throttle.shouldEmit(normalizePdfDownloadProgress(260, 10_000))).toBe(false);
    // 100% completion always emits immediately.
    expect(throttle.shouldEmit(normalizePdfDownloadProgress(10_000, 10_000))).toBe(true);
  });
});

describe("createPdfByteCache", () => {
  it("stores defensive copies, refreshes LRU on get, and enforces byte & entry bounds", () => {
    let tick = 1;
    const cache = createPdfByteCache({ maxBytes: 10, maxEntries: 2 }, () => tick++);

    const first = new Uint8Array([1, 2, 3, 4]);
    cache.set("a", first);
    first[0] = 99;
    const readA = cache.get("a");
    expect(readA).toBeDefined();
    expect(Array.from(new Uint8Array(readA!))).toEqual([1, 2, 3, 4]);
    // Mutating returned buffer does not mutate cache.
    new Uint8Array(readA!)[0] = 77;
    expect(Array.from(new Uint8Array(cache.get("a")!))).toEqual([1, 2, 3, 4]);

    cache.set("b", new Uint8Array([5, 6, 7, 8]));
    // Touch "a" so "b" is oldest.
    expect(cache.get("a")).toBeDefined();
    // Adding "c" evicts "b" (both entry limit 2 and byte limit 10).
    cache.set("c", new Uint8Array([9, 10, 11, 12]));
    expect(cache.has("a")).toBe(true);
    expect(cache.has("b")).toBe(false);
    expect(cache.has("c")).toBe(true);
    expect(cache.totalBytes()).toBe(8);

    // Oversized entry is ignored without wiping existing cache.
    cache.set("huge", new Uint8Array(20));
    expect(cache.has("huge")).toBe(false);
    expect(cache.size()).toBe(2);
  });
});
