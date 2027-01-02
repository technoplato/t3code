import { describe, expect, it } from "vite-plus/test";

import { mergeAndSortSpans, parseUnifiedZeroDiffSpans, spansMatchFileLine } from "./diffSpans.ts";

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

  it("anchors deleting line 1 of an existing file to line 1 (never 0-0 wildcard)", () => {
    const diff = [
      "diff --git a/src/keep.ts b/src/keep.ts",
      "index 1111111..2222222 100644",
      "--- a/src/keep.ts",
      "+++ b/src/keep.ts",
      "@@ -1,2 +0,0 @@",
      "-// removed header",
      "-// removed subtitle",
    ].join("\n");

    const spans = parseUnifiedZeroDiffSpans(diff);
    expect(spans).toEqual([{ path: "src/keep.ts", startLine: 1, endLine: 1 }]);
    expect(spansMatchFileLine(spans, "src/keep.ts", 1)).toBe(true);
    expect(spansMatchFileLine(spans, "src/keep.ts", 50)).toBe(false);
  });

  it("does not misparse added `++ ` or removed `-- ` lines inside hunks as file headers", () => {
    const diff = [
      "diff --git a/src/counter.ts b/src/counter.ts",
      "index 1111111..2222222 100644",
      "--- a/src/counter.ts",
      "+++ b/src/counter.ts",
      "@@ -1,2 +1,3 @@",
      "--- a/spoofed-old.ts",
      "+++ b/spoofed-new.ts",
      "+const ok = true;",
      "@@ -10,0 +12,2 @@",
      "+const tail1 = 1;",
      "+const tail2 = 2;",
    ].join("\n");

    const spans = parseUnifiedZeroDiffSpans(diff);
    expect(spans).toEqual([
      { path: "src/counter.ts", startLine: 1, endLine: 3 },
      { path: "src/counter.ts", startLine: 12, endLine: 13 },
    ]);
  });

  it("handles unquoted filenames containing spaces for binary, empty, and mode-only files", () => {
    const diff = [
      "diff --git a/my assets/logo dark.png b/my assets/logo dark.png",
      "new file mode 100644",
      "index 0000000..1234567",
      "Binary files /dev/null and b/my assets/logo dark.png differ",
      "diff --git a/empty folder/new file.txt b/empty folder/new file.txt",
      "new file mode 100644",
      "index 0000000..e69de29",
      "diff --git a/scripts/run build.sh b/scripts/run build.sh",
      "old mode 100644",
      "new mode 100755",
    ].join("\n");

    const spans = parseUnifiedZeroDiffSpans(diff);
    expect(spans).toEqual([
      { path: "empty folder/new file.txt", startLine: 0, endLine: 0 },
      { path: "my assets/logo dark.png", startLine: 0, endLine: 0 },
      { path: "scripts/run build.sh", startLine: 0, endLine: 0 },
    ]);
  });

  it("parses remerge and combined (--cc) merge conflict diffs", () => {
    const remergeDiff = [
      "diff --git a/src/conflict.ts b/src/conflict.ts",
      "remerge CONFLICT (content): Merge conflict in src/conflict.ts",
      "index 1111111..2222222 100644",
      "--- a/src/conflict.ts",
      "+++ b/src/conflict.ts",
      "@@ -2,5 +2 @@ line1",
      "-<<<<<<< HEAD",
      "-ours",
      "-=======",
      "-theirs",
      "->>>>>>> feat",
      "+resolved",
    ].join("\n");
    expect(parseUnifiedZeroDiffSpans(remergeDiff)).toEqual([
      { path: "src/conflict.ts", startLine: 2, endLine: 2 },
    ]);

    const combinedDiff = [
      "diff --cc src/fallback.ts",
      "index 1111111,2222222..3333333",
      "--- a/src/fallback.ts",
      "+++ b/src/fallback.ts",
      "@@@ -4,1 -4,1 +4,2 @@@",
      "- ours",
      " -theirs",
      "++resolved1",
      "++resolved2",
    ].join("\n");
    expect(parseUnifiedZeroDiffSpans(combinedDiff)).toEqual([
      { path: "src/fallback.ts", startLine: 4, endLine: 5 },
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
    expect(
      spansMatchFileLine([{ path: "src/bin.dat", startLine: 0, endLine: 0 }], "src/bin.dat", 99),
    ).toBe(true);
  });
});
