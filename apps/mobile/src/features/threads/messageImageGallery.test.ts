import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../../lib/composerImageGallery", () => ({
  composerImageGallery: () => [],
}));

import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { threadFeedImageGallery } from "./messageImageGallery";

const envId = EnvironmentId.make("env-1");
const threadId = ThreadId.make("thread-1");

describe("threadFeedImageGallery", () => {
  it("collects and deduplicates images across multiple messages in chronological order", () => {
    const feed = [
      {
        type: "message",
        id: "row-1",
        createdAt: "2026-12-11T10:00:00.000Z",
        runId: null,
        message: {
          id: MessageId.make("m1"),
          role: "user",
          text: "Before ![First](/repo/one.png)",
          createdAt: "2026-12-11T10:00:00.000Z",
          streaming: false,
          attachments: [
            {
              type: "image",
              id: "att-1",
              name: "upload.png",
              mimeType: "image/png",
              sizeBytes: 200,
            },
          ],
        },
      },
      {
        type: "message",
        id: "row-2",
        createdAt: "2026-12-11T10:01:00.000Z",
        runId: null,
        message: {
          id: MessageId.make("m2"),
          role: "assistant",
          text: "Repeat ![First](/repo/one.png) and ![Second](https://example.com/two.gif)",
          createdAt: "2026-12-11T10:01:00.000Z",
          streaming: false,
        },
      },
    ] as unknown as ReadonlyArray<ThreadFeedEntry>;

    const gallery = threadFeedImageGallery(feed, {
      environmentId: envId,
      threadId,
      workspaceRoot: "/repo",
    });

    expect(gallery.map((item) => item.name)).toEqual(["upload.png", "one.png", "two.gif"]);
  });
});
