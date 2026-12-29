import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  buildFileDragAssetResource,
  formatBrowserDownloadUrl,
  formatFilePathForClipboard,
  inferFileDragMimeType,
  sanitizeFileDragName,
  stripDragUrlFragment,
} from "./mediaActions.ts";

describe("mediaActions and file-drag runtime helpers", () => {
  it("formats clipboard paths for host platform", () => {
    expect(formatFilePathForClipboard("src/app.ts", "C:\\repo\\src\\app.ts")).toBe("src\\app.ts");
    expect(formatFilePathForClipboard("src/app.ts", "/repo/src/app.ts")).toBe("src/app.ts");
  });

  it("infers MIME types for PDFs, Markdown, source files, media, and data URLs", () => {
    expect(
      inferFileDragMimeType({
        path: "/Users/blackflag/Records/silvia-b14-update-summary.pdf",
      }),
    ).toBe("application/pdf");
    expect(
      inferFileDragMimeType({
        path: "apps/mobile/src/features/threads/ThreadFeed.tsx:120:4",
      }),
    ).toBe("text/plain");
    expect(
      inferFileDragMimeType({
        fileName: "AGENTS.md",
      }),
    ).toBe("text/markdown");
    expect(
      inferFileDragMimeType({
        url: "data:image/svg+xml;utf8,%3Csvg/%3E",
      }),
    ).toBe("image/svg+xml");
    expect(stripDragUrlFragment("https://host/_t3_assets/token#page=2")).toBe(
      "https://host/_t3_assets/token",
    );
  });

  it("sanitizes filenames and strips line:column suffixes without losing extensions", () => {
    expect(
      sanitizeFileDragName({
        fileName: "ThreadFeed.tsx:120:4",
        path: "apps/mobile/src/features/threads/ThreadFeed.tsx:120:4",
      }),
    ).toBe("ThreadFeed.tsx");
    expect(
      sanitizeFileDragName({
        fileName: "Silvia: Build 14 / Summary",
        mimeType: "application/pdf",
      }),
    ).toBe("Silvia_ Build 14 _ Summary.pdf");
  });

  it("formats Chromium DownloadURL payloads and rejects non-HTTP(S)/blob URLs", () => {
    expect(
      formatBrowserDownloadUrl({
        url: "https://remote.example/_t3_assets/signed-token#page=1",
        fileName: "silvia-b14-update-summary.pdf",
        path: "/Users/blackflag/Records/silvia-b14-update-summary.pdf",
      }),
    ).toEqual({
      url: "https://remote.example/_t3_assets/signed-token",
      fileName: "silvia-b14-update-summary.pdf",
      mimeType: "application/pdf",
      downloadUrl:
        "application/pdf:silvia-b14-update-summary.pdf:https://remote.example/_t3_assets/signed-token",
    });
    expect(
      formatBrowserDownloadUrl({
        url: "/api/assets/relative-only",
        fileName: "notes.md",
      }),
    ).toBeNull();
  });

  it("builds attachment-disposition AssetResource values for thread, workspace, and external files", () => {
    const threadId = ThreadId.make("thread-r639");
    expect(
      buildFileDragAssetResource({
        path: "/Users/blackflag/Library/Mobile Documents/com~apple~CloudDocs/Records/silvia-b14-update-summary.pdf:12",
        threadId,
        cwd: "/Users/blackflag/Development/silvia",
      }),
    ).toEqual({
      _tag: "media-file",
      threadId,
      path: "/Users/blackflag/Library/Mobile Documents/com~apple~CloudDocs/Records/silvia-b14-update-summary.pdf",
      disposition: "attachment",
    });

    expect(
      buildFileDragAssetResource({
        path: "src/index.ts:10:2",
        cwd: "/repo",
      }),
    ).toEqual({
      _tag: "draft-workspace-file",
      cwd: "/repo",
      path: "src/index.ts",
      disposition: "attachment",
    });

    expect(
      buildFileDragAssetResource({
        path: "src/components/",
        threadId,
      }),
    ).toBeNull();
  });
});
