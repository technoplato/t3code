import { describe, expect, it } from "@effect/vitest";

import { formatThreadHistoryPreviewText } from "./threadHistoryPreview.ts";

describe("formatThreadHistoryPreviewText", () => {
  it("strips markdown syntax, headings, lists, links, and code fences into clean summary text", () => {
    const input = [
      "## Summary",
      "- Fixed **Antigravity** session open in [antigravityAuthSupport.ts](file:///repo/antigravityAuthSupport.ts).",
      "> Keeps `SecCodeCheckValidity` noise from breaking preflight.",
      "```ts",
      "const ok = true;",
      "```",
    ].join("\n");

    expect(formatThreadHistoryPreviewText(input)).toBe(
      "Summary Fixed Antigravity session open in antigravityAuthSupport.ts. Keeps SecCodeCheckValidity noise from breaking preflight. const ok = true;",
    );
  });

  it("preserves snake_case identifiers while stripping italic underscores and truncates cleanly", () => {
    expect(formatThreadHistoryPreviewText("Updated _italic_ and thread_history_previews_v2.")).toBe(
      "Updated italic and thread_history_previews_v2.",
    );

    const longText = "word ".repeat(80).trim();
    const truncated = formatThreadHistoryPreviewText(longText, 40);
    expect(truncated.endsWith("…")).toBe(true);
    expect(truncated.length).toBeLessThanOrEqual(41);
  });
});
