import { EnvironmentId, MessageId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  countThreadArtifactsByKind,
  disambiguateInlinePreviewLabels,
  extractInlinePreviewLinks,
  extractMarkdownThumbnailPreview,
  extractThreadArtifacts,
  filterThreadArtifacts,
} from "./threadArtifacts.ts";

const envId = EnvironmentId.make("env-1");
const threadId = ThreadId.make("thread-1");
const msg1 = MessageId.make("msg-1");
const msg2 = MessageId.make("msg-2");

describe("threadArtifacts", () => {
  it("extracts images, diagrams, code blocks/files, markdown files, and plans across a thread", () => {
    const artifacts = extractThreadArtifacts({
      environmentId: envId,
      threadId,
      workspaceRoot: "/repo",
      messages: [
        {
          id: msg1,
          role: "user",
          createdAt: "2026-12-11T10:00:00.000Z",
          text: "Check ![Screenshot](/repo/shots/before.png) and [notes.md](file:///repo/docs/notes.md)",
          attachments: [
            {
              type: "image",
              id: "att-img-1",
              name: "pasted.png",
              mimeType: "image/png",
              sizeBytes: 1200,
            },
            {
              type: "file",
              id: "att-md-1",
              name: "spec.md",
              mimeType: "text/markdown",
              sizeBytes: 400,
            },
          ],
        },
        {
          id: msg2,
          role: "assistant",
          createdAt: "2026-12-11T10:01:00.000Z",
          text: [
            "Here is the flow and code in [App.tsx](file:///repo/src/App.tsx#L10-L20):",
            "",
            "```mermaid",
            "flowchart LR",
            "  A --> B",
            "```",
            "",
            "```ts",
            "export function greet(name: string) {",
            "  return `hello ${name}`;",
            "}",
            "```",
            "",
            "And after screenshot: ![After](https://example.com/after.gif)",
          ].join("\n"),
        },
      ],
      workImages: [
        {
          id: "work-1",
          createdAt: "2026-12-11T10:02:00.000Z",
          viewedImagePath: "/repo/shots/before.png", // duplicate of msg1 image
          outputImages: [
            {
              _tag: "tool-output-image",
              threadId,
              itemId: TurnItemId.make("item-1"),
              index: 0,
            },
          ],
        },
      ],
      plans: [
        {
          id: "plan-1",
          title: "Rollout Plan",
          markdown: "# Rollout Plan\n- Step 1\n- Step 2",
          createdAt: "2026-12-11T10:03:00.000Z",
        },
      ],
    });

    const counts = countThreadArtifactsByKind(artifacts);
    // Images: pasted.png (attachment), before.png (deduped with work viewedImagePath), after.gif, turn-item-image
    expect(counts.image).toBe(4);
    expect(counts.diagram).toBe(1);
    // Code: ts block + App.tsx file link
    expect(counts.code).toBe(2);
    // Markdown: spec.md attachment, notes.md file link, Rollout Plan
    expect(counts.markdown).toBe(3);
    expect(counts.all).toBe(10);

    expect(filterThreadArtifacts(artifacts, { filter: "image" }).map((item) => item.title)).toEqual(
      ["pasted.png", "Screenshot", "After", "#1.png"],
    );

    expect(
      filterThreadArtifacts(artifacts, { filter: "code", query: "greet" }).map(
        (item) => item.title,
      ),
    ).toEqual(["export function greet(name: string) {"]);

    expect(
      filterThreadArtifacts(artifacts, { filter: "all", query: "rollout" }).map(
        (item) => item.title,
      ),
    ).toEqual(["Rollout Plan"]);
  });

  it("extracts linked images/GIFs, PDFs, and Markdown files for inline preview while skipping embeds and code fences", () => {
    const markdown = [
      "Embedded image already shown inline: ![Shot](/repo/shots/embedded.png)",
      "Duplicate link to same embedded image: [embedded.png](file:///repo/shots/embedded.png)",
      "Linked GIF: [demo.gif](https://example.com/demo.gif)",
      "Linked local screenshot: [after.png](file:///repo/shots/after.png)",
      "Linked PDF: [spec.pdf](file:///repo/docs/spec.pdf)",
      "Linked Markdown: [README.md](file:///repo/README.md#L1-L20)",
      "Code file should not inline preview: [App.tsx](file:///repo/src/App.tsx)",
      "```md",
      "[ignored.md](file:///repo/ignored.md)",
      "```",
    ].join("\n");

    const links = extractInlinePreviewLinks(markdown, {
      environmentId: envId,
      threadId,
      workspaceRoot: "/repo",
    });

    expect(links.map((item) => ({ kind: item.kind, title: item.title }))).toEqual([
      { kind: "image", title: "demo.gif" },
      { kind: "image", title: "after.png" },
      { kind: "pdf", title: "spec.pdf" },
      { kind: "markdown", title: "README.md" },
    ]);
  });

  it("extracts plain-text markdown thumbnail previews without frontmatter or syntax markers", () => {
    const preview = extractMarkdownThumbnailPreview(
      [
        "---",
        "title: Ignored",
        "---",
        "# Household Computers & **Tech** Hub",
        "",
        "Canonical hardware profiles for [Mac mini](https://apple.com) and `m5`.",
        "| Machine | Specs |",
        "| --- | --- |",
        "| Mac mini | M5 Pro |",
      ].join("\n"),
    );

    expect(preview).toEqual({
      heading: "Household Computers & Tech Hub",
      excerpt:
        "Canonical hardware profiles for Mac mini and m5.\nMachine · Specs\nMac mini · M5 Pro",
      empty: false,
    });
    expect(extractMarkdownThumbnailPreview("   \n---\n   ")).toEqual({
      heading: null,
      excerpt: "",
      empty: true,
    });
  });

  it("disambiguates duplicate filenames with parent directory context and pins extensions", () => {
    const links = extractInlinePreviewLinks(
      [
        "[README.md](file:///repo/README.md)",
        "[README.md](file:///repo/machines/m5/docs/README.md)",
        "[README.md](file:///repo/machines/laptop/docs/README.md)",
        "[spec.pdf](https://docs.example.com/v1/spec.pdf)",
      ].join("\n"),
      {
        environmentId: envId,
        threadId,
        workspaceRoot: "/repo",
      },
    );

    const labels = disambiguateInlinePreviewLabels(links, "/repo");
    expect(labels.map(({ stem, ext, context }) => ({ stem, ext, context }))).toEqual([
      { stem: "README", ext: ".md", context: "Markdown" },
      { stem: "README", ext: ".md", context: "…/m5/docs" },
      { stem: "README", ext: ".md", context: "…/laptop/docs" },
      { stem: "spec", ext: ".pdf", context: "docs.example.com" },
    ]);
  });
});
