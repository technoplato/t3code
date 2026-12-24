import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadArtifactsAndGallery,
  widenExpandedImagePreviewToThread,
} from "./threadImageGallery";

const envId = EnvironmentId.make("env-1");
const threadId = ThreadId.make("thread-1");

describe("threadImageGallery", () => {
  it("widens a single-message preview to swipe across every image in the entire thread", () => {
    const { expandedImages } = buildThreadArtifactsAndGallery({
      environmentId: envId,
      threadId,
      workspaceRoot: "/repo",
      messages: [
        {
          id: MessageId.make("m1"),
          role: "user",
          createdAt: "2026-12-11T10:00:00.000Z",
          text: "",
          attachments: [
            {
              type: "image",
              id: "att-1",
              name: "first.png",
              mimeType: "image/png",
              sizeBytes: 100,
            },
          ],
        },
        {
          id: MessageId.make("m2"),
          role: "assistant",
          createdAt: "2026-12-11T10:01:00.000Z",
          text: "Look at ![Second](/repo/shots/second.png) and ![Third](https://example.com/third.gif)",
        },
      ],
      attachmentUrlById: new Map([["att-1", "blob:first"]]),
    });

    expect(expandedImages.map((image) => image.name)).toEqual(["first.png", "Second", "Third"]);

    const clickedPreview = {
      images: [
        {
          src: "http://localhost/assets/second.png",
          name: "Second",
          actionsSource: {
            kind: "image" as const,
            name: "Second",
            src: "http://localhost/assets/second.png",
            asset: {
              environmentId: envId,
              resource: {
                _tag: "media-file" as const,
                threadId,
                path: "/repo/shots/second.png",
              },
            },
          },
        },
      ],
      index: 0,
    };

    const widened = widenExpandedImagePreviewToThread(clickedPreview, expandedImages);
    expect(widened.index).toBe(1);
    expect(widened.images.map((image) => image.name)).toEqual(["first.png", "Second", "Third"]);
    // Keeps the clicked image's already-resolved src at index 1.
    expect(widened.images[1]?.src).toBe("http://localhost/assets/second.png");
  });
});
