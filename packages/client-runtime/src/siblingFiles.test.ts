import { describe, expect, it } from "vite-plus/test";
import type { ProjectEntry } from "@t3tools/contracts/project";

import {
  compareFileTreeNames,
  deriveSiblingImages,
  isIndexWithinWindow,
  siblingDirectoryQuery,
  stepSiblingIndex,
  windowedIndices,
} from "./siblingFiles.ts";

describe("compareFileTreeNames", () => {
  it("orders numeric suffixes naturally and case-insensitively", () => {
    const names = ["shot-10.png", "shot-2.png", "Shot-1.png", "shot-11.png", "shot-3.png"];
    expect(names.toSorted(compareFileTreeNames)).toEqual([
      "Shot-1.png",
      "shot-2.png",
      "shot-3.png",
      "shot-10.png",
      "shot-11.png",
    ]);
  });
});

describe("siblingDirectoryQuery", () => {
  it("resolves workspace root and nested relative paths", () => {
    expect(siblingDirectoryQuery("/repo", "screenshot.png")).toEqual({
      cwd: "/repo",
      directoryPath: "",
      isHostPath: false,
      parentDir: "",
    });
    expect(siblingDirectoryQuery("/repo", "docs/shots/img-2.png")).toEqual({
      cwd: "/repo",
      directoryPath: "docs/shots",
      isHostPath: false,
      parentDir: "docs/shots",
    });
    expect(siblingDirectoryQuery("/repo", "./~/img-1.png")).toEqual({
      cwd: "/repo",
      directoryPath: "~",
      isHostPath: false,
      parentDir: "~",
    });
  });

  it("resolves POSIX, home, Windows drive, and UNC host paths", () => {
    expect(siblingDirectoryQuery("/repo", "/tmp/shots/01.png")).toEqual({
      cwd: "/tmp/shots",
      directoryPath: "",
      isHostPath: true,
      parentDir: "/tmp/shots",
    });
    expect(siblingDirectoryQuery("/repo", "/01.png")).toEqual({
      cwd: "/",
      directoryPath: "",
      isHostPath: true,
      parentDir: "/",
    });
    expect(siblingDirectoryQuery("/repo", "~/Desktop/01.png")).toEqual({
      cwd: "~/Desktop",
      directoryPath: "",
      isHostPath: true,
      parentDir: "~/Desktop",
    });
    expect(siblingDirectoryQuery("/repo", "~/01.png")).toEqual({
      cwd: "~/",
      directoryPath: "",
      isHostPath: true,
      parentDir: "~/",
    });
    expect(siblingDirectoryQuery("C:\\repo", "C:\\Users\\demo\\01.png")).toEqual({
      cwd: "C:\\Users\\demo",
      directoryPath: "",
      isHostPath: true,
      parentDir: "C:\\Users\\demo",
    });
    expect(siblingDirectoryQuery("C:\\repo", "C:\\01.png")).toEqual({
      cwd: "C:\\",
      directoryPath: "",
      isHostPath: true,
      parentDir: "C:\\",
    });
    expect(siblingDirectoryQuery("C:\\repo", "\\\\server\\share\\01.png")).toEqual({
      cwd: "\\\\server\\share",
      directoryPath: "",
      isHostPath: true,
      parentDir: "\\\\server\\share",
    });
    expect(siblingDirectoryQuery("C:\\repo", "\\\\server\\01.png")).toBeNull();
  });

  it("returns null for empty paths or missing workspace cwd", () => {
    expect(siblingDirectoryQuery("/repo", "")).toBeNull();
    expect(siblingDirectoryQuery("", "shots/01.png")).toBeNull();
    expect(siblingDirectoryQuery(null, "shots/01.png")).toBeNull();
  });
});

describe("deriveSiblingImages", () => {
  const folderEntries: readonly ProjectEntry[] = [
    { path: "shots/10.png", kind: "file" },
    { path: "shots/2.jpg", kind: "file" },
    { path: "shots/1.PNG", kind: "file" },
    { path: "shots/diagram.svg", kind: "file" },
    { path: "shots/demo.mp4", kind: "file" },
    { path: "shots/clip.mov", kind: "file" },
    { path: "shots/notes.md", kind: "file" },
    { path: "shots/audio.wav", kind: "file" },
    { path: "shots/nested", kind: "directory" },
    { path: "shots/nested/deep.png", kind: "file" },
    { path: "other/stray.png", kind: "file" },
  ];

  it("filters direct sibling raster images, excludes videos/svg/directories/nested files, and sorts naturally", () => {
    const result = deriveSiblingImages(folderEntries, "shots/2.jpg");
    expect(result).toEqual({
      items: [
        { path: "shots/1.PNG", name: "1.PNG" },
        { path: "shots/2.jpg", name: "2.jpg" },
        { path: "shots/10.png", name: "10.png" },
      ],
      index: 1,
      matchedInEntries: true,
    });
  });

  it("includes .svg consistently when includeSvg is enabled", () => {
    const result = deriveSiblingImages(folderEntries, "shots/diagram.svg", { includeSvg: true });
    expect(result).toEqual({
      items: [
        { path: "shots/1.PNG", name: "1.PNG" },
        { path: "shots/2.jpg", name: "2.jpg" },
        { path: "shots/10.png", name: "10.png" },
        { path: "shots/diagram.svg", name: "diagram.svg" },
      ],
      index: 3,
      matchedInEntries: true,
    });
  });

  it("preserves currentPath while directory listing is empty, truncated, or matches a directory", () => {
    expect(deriveSiblingImages([], "shots/5.png")).toEqual({
      items: [{ path: "shots/5.png", name: "5.png" }],
      index: 0,
      matchedInEntries: false,
    });
    expect(deriveSiblingImages(folderEntries, "shots/5.png")).toEqual({
      items: [
        { path: "shots/1.PNG", name: "1.PNG" },
        { path: "shots/2.jpg", name: "2.jpg" },
        { path: "shots/5.png", name: "5.png" },
        { path: "shots/10.png", name: "10.png" },
      ],
      index: 2,
      matchedInEntries: false,
    });
    const dirNamedPng: readonly ProjectEntry[] = [{ path: "shots/folder.png", kind: "directory" }];
    expect(deriveSiblingImages(dirNamedPng, "shots/folder.png")).toEqual({
      items: [{ path: "shots/folder.png", name: "folder.png" }],
      index: 0,
      matchedInEntries: false,
    });
  });

  it("preserves ./~/ workspace folder paths via projectPanelPath", () => {
    const entries: readonly ProjectEntry[] = [
      { path: "~/b.png", kind: "file" },
      { path: "~/a.png", kind: "file" },
    ];
    expect(deriveSiblingImages(entries, "./~/b.png")).toEqual({
      items: [
        { path: "./~/a.png", name: "a.png" },
        { path: "./~/b.png", name: "b.png" },
      ],
      index: 1,
      matchedInEntries: true,
    });
  });

  it("reconstructs host-absolute sibling paths cleanly", () => {
    const entries: readonly ProjectEntry[] = [
      { path: "frame-10.png", kind: "file" },
      { path: "frame-2.png", kind: "file" },
      { path: "frame-1.png", kind: "file" },
      { path: "recording.mp4", kind: "file" },
    ];
    expect(
      deriveSiblingImages(entries, "/tmp/shots/frame-2.png", { hostDirectory: "/tmp/shots" }),
    ).toEqual({
      items: [
        { path: "/tmp/shots/frame-1.png", name: "frame-1.png" },
        { path: "/tmp/shots/frame-2.png", name: "frame-2.png" },
        { path: "/tmp/shots/frame-10.png", name: "frame-10.png" },
      ],
      index: 1,
      matchedInEntries: true,
    });
  });
});

describe("windowedIndices and helpers", () => {
  it("computes bounded sliding windows at start, middle, end, and empty bounds", () => {
    expect(windowedIndices(0, 100, 2)).toEqual([0, 1, 2]);
    expect(windowedIndices(5, 100, 2)).toEqual([3, 4, 5, 6, 7]);
    expect(windowedIndices(99, 100, 2)).toEqual([97, 98, 99]);
    expect(windowedIndices(0, 1, 2)).toEqual([0]);
    expect(windowedIndices(0, 0, 2)).toEqual([]);
    expect(windowedIndices(5, 10, 1)).toEqual([4, 5, 6]);
    expect(isIndexWithinWindow(7, 5, 2)).toBe(true);
    expect(isIndexWithinWindow(8, 5, 2)).toBe(false);
  });

  it("clamps stepSiblingIndex within valid bounds", () => {
    expect(stepSiblingIndex(0, 5, -1)).toBe(0);
    expect(stepSiblingIndex(0, 5, 1)).toBe(1);
    expect(stepSiblingIndex(4, 5, 1)).toBe(4);
    expect(stepSiblingIndex(4, 5, -1)).toBe(3);
    expect(stepSiblingIndex(0, 0, 1)).toBe(0);
  });
});
