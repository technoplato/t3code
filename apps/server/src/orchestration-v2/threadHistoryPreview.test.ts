import { describe, expect, it } from "@effect/vitest";

import {
  formatThreadHistoryPreviewText,
  summarizeThreadHistoryTurnItem,
} from "./threadHistoryPreview.ts";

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

describe("summarizeThreadHistoryTurnItem", () => {
  it("summarizes active command, file change, dynamic tool, web search, and reasoning items", () => {
    expect(
      summarizeThreadHistoryTurnItem(
        "command_execution",
        JSON.stringify({ input: "vp run install:fleet -- --no-m5-restart\necho done" }),
      ),
    ).toBe("Running: vp run install:fleet -- --no-m5-restart");

    expect(
      summarizeThreadHistoryTurnItem(
        "file_change",
        JSON.stringify({ fileName: "apps/web/src/components/CommandPalette.tsx" }),
      ),
    ).toBe("Editing apps/web/src/components/CommandPalette.tsx");

    expect(
      summarizeThreadHistoryTurnItem(
        "dynamic_tool",
        JSON.stringify({ toolName: "run_command", input: { toolSummary: "Run Chromium tests" } }),
      ),
    ).toBe("run_command: Run Chromium tests");

    expect(
      summarizeThreadHistoryTurnItem(
        "web_search",
        JSON.stringify({ patterns: ["iPad UIKeyCommand"] }),
      ),
    ).toBe("Web search: iPad UIKeyCommand");

    expect(
      summarizeThreadHistoryTurnItem(
        "reasoning",
        JSON.stringify({ text: "**Auditing keyboard flow.** Checking focus order." }),
      ),
    ).toBe("Thinking: Auditing keyboard flow. Checking focus order.");

    expect(summarizeThreadHistoryTurnItem("command_execution", "not json")).toBeNull();
  });
});
