import { describe, expect, it } from "vite-plus/test";

import { resolveMobileMediaDragMeta } from "./mediaDragMeta";

describe("resolveMobileMediaDragMeta", () => {
  it("prefers extension-bearing reference filenames and preserves GIF/MP4 mime types", () => {
    expect(
      resolveMobileMediaDragMeta({
        fileName: "Toy Story 3 — Barbie",
        actionsSource: {
          name: "Toy Story 3 — Barbie",
          mimeType: "image/gif",
          uri: "https://host/api/assets/tok",
          reference: {
            kind: "file",
            path: "/Users/blackflag/Scribe/media/clips/toy-story-3-barbie.gif",
          },
        },
        uri: "https://host/api/assets/tok",
      }),
    ).toEqual({
      fileName: "toy-story-3-barbie.gif",
      mimeType: "image/gif",
    });

    expect(
      resolveMobileMediaDragMeta({
        path: "/Users/blackflag/Scribe/media/clips/barbie-120fps.mp4",
        fileName: "Barbie 120fps",
        uri: "https://host/api/assets/video-tok",
      }),
    ).toEqual({
      fileName: "barbie-120fps.mp4",
      mimeType: "video/mp4",
    });
  });

  it("handles PDF, SVG, HTML, Markdown, and direct URL fallbacks cleanly", () => {
    expect(
      resolveMobileMediaDragMeta({
        fileName: "spec.pdf",
        uri: "https://host/api/assets/pdf-tok",
      }),
    ).toEqual({
      fileName: "spec.pdf",
      mimeType: "application/pdf",
    });
    expect(
      resolveMobileMediaDragMeta({
        fileName: "diagram.svg",
        uri: "file:///cache/diagram.svg",
      }),
    ).toEqual({
      fileName: "diagram.svg",
      mimeType: "image/svg+xml",
    });
    expect(
      resolveMobileMediaDragMeta({
        path: "/repo/docs/notes.md",
        uri: "https://host/api/assets/md-tok",
      }),
    ).toEqual({
      fileName: "notes.md",
      mimeType: "text/markdown",
    });
    expect(
      resolveMobileMediaDragMeta({
        path: "apps/mobile/src/features/threads/ThreadFeed.tsx:120:4",
      }),
    ).toEqual({
      fileName: "ThreadFeed.tsx",
      mimeType: "text/plain",
    });
    expect(
      resolveMobileMediaDragMeta({
        fileName: "bundle.zip",
        path: "/Users/blackflag/Records/bundle.zip",
      }),
    ).toEqual({
      fileName: "bundle.zip",
      mimeType: "application/zip",
    });
  });
});
