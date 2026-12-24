import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  decodeDataUrlBytes,
  inferMediaDragFilename,
  inferMediaDragMimeType,
  mediaDragInputFromActionSource,
  stripUrlFragment,
} from "./useNativeMediaDrag";

describe("useNativeMediaDrag helpers", () => {
  it("strips URL fragments and infers GIF/MP4 filenames and MIME types", () => {
    expect(stripUrlFragment("https://host/api/assets/abc#t=0.5")).toBe(
      "https://host/api/assets/abc",
    );
    expect(
      inferMediaDragFilename({
        filename: "Toy Story 3 — Barbie",
        path: "/Users/blackflag/Scribe/media/clips/toy-story-3-barbie.gif",
        mimeType: "image/gif",
      }),
    ).toBe("toy-story-3-barbie.gif");
    expect(
      inferMediaDragFilename({
        filename: "Toy Story 3 — Barbie",
        url: "https://host/api/assets/tok",
        mimeType: "image/gif",
      }),
    ).toBe("Toy Story 3 — Barbie.gif");
    expect(
      inferMediaDragMimeType({
        path: "/Users/blackflag/Scribe/media/clips/barbie-120fps.mp4",
      }),
    ).toBe("video/mp4");
    expect(
      inferMediaDragMimeType({
        filename: "report.pdf",
      }),
    ).toBe("application/pdf");
    expect(
      inferMediaDragMimeType({
        filename: "cutout.svg",
      }),
    ).toBe("image/svg+xml");
    expect(
      inferMediaDragMimeType({
        path: "/repo/README.md",
      }),
    ).toBe("text/markdown");
    expect(
      inferMediaDragFilename({
        filename: "Santa Cutouts",
        mimeType: "image/svg+xml",
      }),
    ).toBe("Santa Cutouts.svg");
  });

  it("decodes base64 and utf-8 data URLs cleanly", () => {
    const gif = decodeDataUrlBytes("data:image/gif;base64,R0lGODlhAQABAAAAACw=");
    expect(gif?.mimeType).toBe("image/gif");
    expect(Array.from(gif?.bytes.subarray(0, 6) ?? [])).toEqual([71, 73, 70, 56, 57, 97]);

    const svg = decodeDataUrlBytes("data:image/svg+xml,%3Csvg%3E%3C/svg%3E");
    expect(svg?.mimeType).toBe("image/svg+xml");
    expect(new TextDecoder().decode(svg?.bytes)).toBe("<svg></svg>");
  });

  it("extracts local path, environmentId, filename, and mimeType from MediaActionSource", () => {
    const environmentId = EnvironmentId.make("env-m5");
    const drag = mediaDragInputFromActionSource({
      kind: "image",
      name: "Barbie clip",
      src: "https://host/api/assets/tok#v=1",
      reference: {
        kind: "file",
        path: "/Users/blackflag/Scribe/media/clips/barbie.gif",
      },
      asset: {
        environmentId,
        resource: {
          _tag: "media-file",
          threadId: "thread-1" as never,
          path: "/Users/blackflag/Scribe/media/clips/barbie.gif",
        },
      },
    });
    expect(drag.environmentId).toBe(environmentId);
    expect(drag.path).toBe("/Users/blackflag/Scribe/media/clips/barbie.gif");
    expect(drag.filename).toBe("barbie.gif");
    expect(drag.mimeType).toBe("image/gif");
    expect(drag.enabled).toBe(true);
  });
});
