import type { ProjectIconOverride } from "@t3tools/contracts/project";
import { describe, expect, it } from "vite-plus/test";

import {
  firstProjectEmoji,
  isValidMobileProjectMonogram,
  resolveProjectChipIcon,
  resolveProjectIconSymbol,
} from "./projectIcon";

const project = (title: string, projectIcon?: ProjectIconOverride) => ({
  title,
  workspaceRoot: `/work/${title}`,
  projectIcon,
});

describe("resolveProjectChipIcon", () => {
  const favicon = () => "https://env.example/favicon.png";

  it("prefers a custom icon over the favicon", () => {
    expect(
      resolveProjectChipIcon(
        project("t3code", { kind: "monogram", text: "Q7", color: "violet" }),
        null,
        favicon,
      ),
    ).toEqual({ kind: "monogram", text: "Q7", color: "violet" });
    expect(
      resolveProjectChipIcon(project("t3code", { kind: "emoji", emoji: "🚀" }), null, favicon),
    ).toEqual({ kind: "emoji", emoji: "🚀" });
    expect(
      resolveProjectChipIcon(
        project("lucide proj", { kind: "lucide", name: "rocket", color: "emerald" }),
        null,
        favicon,
      ),
    ).toEqual({ kind: "monogram", text: "LP", color: "emerald" });
  });

  it("maps curated Lucide icons to native symbols and validates emoji/monogram inputs", () => {
    expect(resolveProjectIconSymbol({ kind: "lucide", name: "archive", color: "blue" })).toEqual({
      name: "archivebox",
      color: "blue",
    });
    expect(firstProjectEmoji("  🗄️ records ")).toBe("🗄️");
    expect(firstProjectEmoji("plain text")).toBeNull();
    expect(isValidMobileProjectMonogram("ab")).toBe(true);
    expect(isValidMobileProjectMonogram("ABC")).toBe(false);
  });
});
