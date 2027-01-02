import { describe, expect, it } from "vite-plus/test";

import {
  mergeAndSortSpans,
  parseUnifiedZeroDiffSpans,
  spansMatchFileLine,
} from "./diffSpans.ts";

describe("diffSpans", () => {
  it("extracts exact line spans from git diff --unified=0 including multi-hunk, single-line, deletion, and binary", () => {
    const diff = [
      "diff --git a/src/alpha.ts b/src/alpha.ts",
      "index 1111111..2222222 100644",
      "--- a/src/alpha.ts",
      "+++ b/src/alpha.ts",
      "@@ -10,0 +11,4 @@",
      "+const a = 1;",
      "+const b = 2;",
      "+const c = 3;",
      "+const d = 4;",
      "@@ -30 +34 @@",
      "-old()",
      "+new()",
      "@@ -50,2 +54,0 @@",
      "-removed1()",
      "-removed2()",
      'diff --git "a/docs/my notes.md" "b/docs/my notes.md"',
      "new file mode 100644",
      "--- /dev/null",
      '+++ "b/docs/my notes.md"',
      "@@ -0,0 +1,2 @@",
      "+# Notes",
      "+Body",
      "diff --git a/assets/icon.png b/assets/icon.png",
      "Binary files a/assets/icon.png and b/assets/icon.png differ",
      "diff --git a/src/deleted.ts b/src/deleted.ts",
      "deleted file mode 100644",
      "--- a/src/deleted.ts",
      "+++ /dev/null",
      "@@ -1,3 +0,0 @@",
      "-gone",
    ].join("\n");

    const spans = parseUnifiedZeroDiffSpans(diff);
    expect(spans).toEqual([
      { path: "assets/icon.png", startLine: 0, endLine: 0 },
      { path: "docs/my notes.md", startLine: 1, endLine: 2 },
      { path: "src/alpha.ts", startLine: 11, endLine: 14 },
      { path: "src/alpha.ts", startLine: 34, endLine: 34 },
      { path: "src/alpha.ts", startLine: 54, endLine: 54 },
      { path: "src/deleted.ts", startLine: 0, endLine: 0 },
    ]);
  });

  it("merges adjacent/overlapping spans and matches exact file and line queries", () => {
    const merged = mergeAndSortSpans([
      { path: "./src/app.ts", startLine: 20, endLine: 25 },
      { path: "src/app.ts", startLine: 26, endLine: 30 },
      { path: "src/app.ts", startLine: 5, endLine: 10 },
    ]);
    expect(merged).toEqual([
      { path: "src/app.ts", startLine: 5, endLine: 10 },
      { path: "src/app.ts", startLine: 20, endLine: 30 },
    ]);

    expect(spansMatchFileLine(merged, "src/app.ts", 7)).toBe(true);
    expect(spansMatchFileLine(merged, "src/app.ts", 26)).toBe(true);
    expect(spansMatchFileLine(merged, "src/app.ts", 15)).toBe(false);
    expect(spansMatchFileLine([{ path: "src/bin.dat", startLine: 0, endLine: 0 }], "src/bin.dat", 99)).toBe(
      true,
    );
  });
});
