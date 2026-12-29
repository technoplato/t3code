import { describe, expect, it, vi } from "@effect/vitest";

import {
  COMPOSER_MENTION_DRAG_TYPE,
  makeComposerMentionDragHandlers,
} from "~/components/chat/composerMentionDrag";
import {
  createFileTreeDragMentionController,
  createFileTreeWarmDownloadCache,
} from "./fileTreeDragMention.ts";

const makeTransfer = (plainText = "") => {
  const data = new Map<string, string>([["text/plain", plainText]]);
  return {
    effectAllowed: "move",
    dropEffect: "none",
    get types(): ReadonlyArray<string> {
      return [...data.keys()];
    },
    setData: (format: string, value: string) => void data.set(format, value),
    getData: (format: string) => data.get(format) ?? "",
    data,
  };
};

const rowNode = (path: string) => ({
  getAttribute: (name: string) => (name === "data-item-path" ? path : null),
});

describe("createFileTreeDragMentionController", () => {
  it("tags a row drag with the mention payload and flags the drag", () => {
    const controller = createFileTreeDragMentionController({});
    const transfer = makeTransfer();
    controller.handleDragStart({
      dataTransfer: transfer,
      composedPath: () => [{}, rowNode("docs/index.md"), {}],
    });
    expect(transfer.getData(COMPOSER_MENTION_DRAG_TYPE)).toBe("[index.md](docs/index.md)");
    expect(controller.isDragInProgress()).toBe(true);
  });

  it("populates DownloadURL for warmed single-file drags while preserving composer mention drops", async () => {
    const downloadCache = createFileTreeWarmDownloadCache();
    const resolveDownloadUrl = vi.fn(
      async (filePath: string) =>
        `https://remote.example/_t3_assets/${encodeURIComponent(filePath)}`,
    );
    const controller = createFileTreeDragMentionController({
      cacheScope: "env-remote\u0000/repo",
      downloadCache,
      resolveDownloadUrl,
    });

    controller.handlePointerDown({
      button: 0,
      composedPath: () => [rowNode("docs/silvia-b14-update-summary.pdf")],
    });
    await vi.waitFor(() => {
      expect(
        downloadCache.read("env-remote\u0000/repo\u0000docs/silvia-b14-update-summary.pdf"),
      ).toBe("https://remote.example/_t3_assets/docs%2Fsilvia-b14-update-summary.pdf");
    });

    const transfer = makeTransfer();
    const dragEvent = {
      dataTransfer: transfer,
      composedPath: () => [rowNode("docs/silvia-b14-update-summary.pdf")],
    };
    controller.handleDragStart(dragEvent);
    // Simulate @pierre/trees setting effectAllowed = "move" before bubble dragstart.
    transfer.effectAllowed = "move";
    controller.handleDragStartBubble(dragEvent);

    expect(transfer.getData(COMPOSER_MENTION_DRAG_TYPE)).toBe(
      "[silvia-b14-update-summary.pdf](docs/silvia-b14-update-summary.pdf)",
    );
    expect(transfer.getData("DownloadURL")).toBe(
      "application/pdf:silvia-b14-update-summary.pdf:https://remote.example/_t3_assets/docs%2Fsilvia-b14-update-summary.pdf",
    );
    expect(transfer.getData("text/uri-list")).toBe(
      "https://remote.example/_t3_assets/docs%2Fsilvia-b14-update-summary.pdf",
    );
    expect(transfer.effectAllowed).toBe("copyMove");

    // Verify ChatComposer mention drop handlers still claim the drag as an @file mention.
    const inserted: string[] = [];
    const composerHandlers = makeComposerMentionDragHandlers({
      insertMentionAtEnd: (text) => {
        inserted.push(text);
        return true;
      },
      insertPullRequestAtEnd: () => false,
      setDragActive: () => undefined,
      onInsertRejected: () => undefined,
    });
    const dropEvent = {
      dataTransfer: transfer,
      nativeEvent: { stopPropagation: vi.fn() },
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    composerHandlers.onDragOver(dropEvent);
    expect(transfer.dropEffect).toBe("move");
    composerHandlers.onDrop(dropEvent);
    expect(inserted).toEqual([
      "[silvia-b14-update-summary.pdf](docs/silvia-b14-update-summary.pdf) ",
    ]);
  });

  it("skips DownloadURL for directories and multi-file selections without affecting mentions", async () => {
    const downloadCache = createFileTreeWarmDownloadCache();
    const resolveDownloadUrl = vi.fn(async () => "https://remote.example/_t3_assets/tok");
    const controller = createFileTreeDragMentionController({
      cacheScope: "env-remote\u0000/repo",
      downloadCache,
      resolveDownloadUrl,
    });

    controller.handlePointerDown({
      button: 0,
      composedPath: () => [rowNode("docs/")],
    });
    expect(resolveDownloadUrl).not.toHaveBeenCalled();

    controller.handleSelectionChange(["a.ts", "b.ts"]);
    controller.handlePointerDown({
      button: 0,
      composedPath: () => [rowNode("a.ts")],
    });
    expect(resolveDownloadUrl).not.toHaveBeenCalled();

    const transfer = makeTransfer();
    controller.handleDragStart({
      dataTransfer: transfer,
      composedPath: () => [rowNode("a.ts")],
    });
    expect(transfer.getData(COMPOSER_MENTION_DRAG_TYPE)).toBe("[a.ts](a.ts) [b.ts](b.ts)");
    expect(transfer.getData("DownloadURL")).toBe("");
  });
});
