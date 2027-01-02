import type { Span } from "@t3tools/contracts/provenance";

const HUNK_HEADER_REGEX = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const COMBINED_HUNK_HEADER_REGEX = /^@{3,}(?: -\d+(?:,\d+)?)+ \+(\d+)(?:,(\d+))? @{3,}/;

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('"') || !trimmed.endsWith('"')) {
    return trimmed;
  }
  const inner = trimmed.slice(1, -1);
  const bytes: number[] = [];
  for (let index = 0; index < inner.length; index += 1) {
    const ch = inner[index]!;
    if (ch === "\\" && index + 1 < inner.length) {
      const next = inner[index + 1]!;
      if (next >= "0" && next <= "7" && index + 3 < inner.length) {
        const octal = inner.slice(index + 1, index + 4);
        if (/^[0-7]{3}$/.test(octal)) {
          bytes.push(Number.parseInt(octal, 8));
          index += 3;
          continue;
        }
      }
      const escaped =
        next === "n"
          ? 0x0a
          : next === "r"
            ? 0x0d
            : next === "t"
              ? 0x09
              : next === "b"
                ? 0x08
                : next === "f"
                  ? 0x0c
                  : next.charCodeAt(0);
      bytes.push(escaped);
      index += 1;
      continue;
    }
    const encoded = new TextEncoder().encode(ch);
    for (const byte of encoded) bytes.push(byte);
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function stripDiffPrefix(raw: string, prefix: "a/" | "b/"): string | null {
  const unquoted = unquoteGitPath(raw);
  if (unquoted === "/dev/null") return null;
  if (unquoted.startsWith(prefix)) {
    return unquoted.slice(prefix.length);
  }
  return unquoted;
}

export function normalizeRepoRelativePath(value: string): string {
  let normalized = value.trim().replaceAll("\\", "/");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  while (normalized.startsWith("/")) {
    normalized = normalized.slice(1);
  }
  return normalized;
}

function readQuotedToken(
  text: string,
  start: number,
): { readonly token: string; readonly end: number } {
  let end = start + 1;
  while (end < text.length) {
    if (text[end] === "\\" && end + 1 < text.length) {
      end += 2;
      continue;
    }
    if (text[end] === '"') {
      end += 1;
      break;
    }
    end += 1;
  }
  return { token: text.slice(start, end), end };
}

function parseDiffGitHeaderPaths(headerLine: string): {
  readonly oldPath: string | null;
  readonly newPath: string | null;
} {
  const rest = headerLine.slice("diff --git ".length).trim();
  if (rest.length === 0) return { oldPath: null, newPath: null };

  // Case 1: First path is C-quoted (`diff --git "a/..." ...`).
  if (rest.startsWith('"')) {
    const first = readQuotedToken(rest, 0);
    const tail = rest.slice(first.end).trimStart();
    if (tail.startsWith('"')) {
      const second = readQuotedToken(tail, 0);
      return {
        oldPath: stripDiffPrefix(first.token, "a/"),
        newPath: stripDiffPrefix(second.token, "b/"),
      };
    }
    return {
      oldPath: stripDiffPrefix(first.token, "a/"),
      newPath: tail.length > 0 ? stripDiffPrefix(tail, "b/") : null,
    };
  }

  // Case 2: Second path is C-quoted (`diff --git a/... "b/..."`).
  const quotedSecondIndex = rest.indexOf(' "b/');
  if (quotedSecondIndex !== -1) {
    const firstToken = rest.slice(0, quotedSecondIndex);
    const second = readQuotedToken(rest, quotedSecondIndex + 1);
    return {
      oldPath: stripDiffPrefix(firstToken, "a/"),
      newPath: stripDiffPrefix(second.token, "b/"),
    };
  }

  // Case 3: Both paths are unquoted and identical (handles spaces in filenames cleanly).
  if (rest.startsWith("a/") && rest.length % 2 === 1) {
    const mid = (rest.length - 1) / 2;
    if (rest[mid] === " ") {
      const left = rest.slice(0, mid);
      const right = rest.slice(mid + 1);
      if (right.startsWith("b/") && left.slice(2) === right.slice(2)) {
        const same = left.slice(2);
        return { oldPath: same, newPath: same };
      }
    }
  }

  // Case 4: Unquoted rename or differing paths (`diff --git a/old name b/new name`).
  const splitIndex = rest.indexOf(" b/");
  if (splitIndex !== -1) {
    return {
      oldPath: stripDiffPrefix(rest.slice(0, splitIndex), "a/"),
      newPath: stripDiffPrefix(rest.slice(splitIndex + 1), "b/"),
    };
  }

  const firstSpace = rest.indexOf(" ");
  if (firstSpace === -1) {
    return { oldPath: stripDiffPrefix(rest, "a/"), newPath: null };
  }
  return {
    oldPath: stripDiffPrefix(rest.slice(0, firstSpace), "a/"),
    newPath: stripDiffPrefix(rest.slice(firstSpace + 1).trimStart(), "b/"),
  };
}

function parseBinaryFilesLine(line: string): string | null {
  const match = /^Binary files (.+) and (.+) differ$/.exec(line);
  if (!match) return null;
  const oldTarget = stripDiffPrefix(match[1]!, "a/");
  const newTarget = stripDiffPrefix(match[2]!, "b/");
  return newTarget ?? oldTarget;
}

/**
 * Parses `git diff --unified=0` into merged, sorted `{ path, startLine, endLine }` spans.
 * Deleted/binary/mode-only files emit `0-0`; in-file deletions anchor at `Math.max(1, newStart)`.
 */
export function parseUnifiedZeroDiffSpans(diffOutput: string): ReadonlyArray<Span> {
  if (diffOutput.trim().length === 0) return [];

  const spansByPath = new Map<string, Array<{ startLine: number; endLine: number }>>();
  let currentOldPath: string | null = null;
  let currentNewPath: string | null = null;
  let currentSectionSawSpan = false;
  let currentSectionHasHeader = false;
  let inFileHeader = true;

  const pushSpan = (rawPath: string, startLine: number, endLine: number) => {
    const path = normalizeRepoRelativePath(rawPath);
    if (path.length === 0) return;
    const list = spansByPath.get(path) ?? [];
    list.push({
      startLine: Math.max(0, startLine),
      endLine: Math.max(Math.max(0, startLine), endLine),
    });
    spansByPath.set(path, list);
    currentSectionSawSpan = true;
  };

  const finalizeCurrentFile = () => {
    if (!currentSectionHasHeader || currentSectionSawSpan) return;
    const fallbackPath = currentNewPath ?? currentOldPath;
    if (fallbackPath !== null) {
      pushSpan(fallbackPath, 0, 0);
    }
  };

  const lines = diffOutput.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      finalizeCurrentFile();
      const parsedHeader = parseDiffGitHeaderPaths(line);
      currentOldPath = parsedHeader.oldPath;
      currentNewPath = parsedHeader.newPath;
      currentSectionSawSpan = false;
      currentSectionHasHeader = true;
      inFileHeader = true;
      continue;
    }

    if (line.startsWith("diff --cc ") || line.startsWith("diff --combined ")) {
      finalizeCurrentFile();
      const rawPath = line.startsWith("diff --cc ")
        ? line.slice("diff --cc ".length)
        : line.slice("diff --combined ".length);
      const parsedPath = unquoteGitPath(rawPath);
      currentOldPath = parsedPath;
      currentNewPath = parsedPath;
      currentSectionSawSpan = false;
      currentSectionHasHeader = true;
      inFileHeader = true;
      continue;
    }

    // Only parse file headers before the first hunk of each file so added lines starting with
    // `++ ` (rendered as `+++ `) or removed lines starting with `-- ` (`--- `) inside hunk bodies
    // can never hijack the current file path.
    if (inFileHeader) {
      if (line.startsWith("--- ")) {
        currentOldPath = stripDiffPrefix(line.slice(4), "a/");
        currentSectionHasHeader = true;
        continue;
      }

      if (line.startsWith("+++ ")) {
        currentNewPath = stripDiffPrefix(line.slice(4), "b/");
        currentSectionHasHeader = true;
        continue;
      }

      if (line.startsWith("rename from ")) {
        currentOldPath = unquoteGitPath(line.slice("rename from ".length));
        currentSectionHasHeader = true;
        continue;
      }

      if (line.startsWith("rename to ")) {
        currentNewPath = unquoteGitPath(line.slice("rename to ".length));
        currentSectionHasHeader = true;
        continue;
      }

      if (line.startsWith("copy to ")) {
        currentNewPath = unquoteGitPath(line.slice("copy to ".length));
        currentSectionHasHeader = true;
        continue;
      }

      if (line.startsWith("Binary files ")) {
        const target = parseBinaryFilesLine(line) ?? currentNewPath ?? currentOldPath;
        if (target !== null) {
          pushSpan(target, 0, 0);
        }
        continue;
      }
    }

    const match = HUNK_HEADER_REGEX.exec(line);
    const combinedMatch = match ? null : COMBINED_HUNK_HEADER_REGEX.exec(line);
    if (!match && !combinedMatch) continue;
    inFileHeader = false;
    const target = currentNewPath ?? currentOldPath;
    if (target === null) continue;

    const rawStart = match ? match[3]! : combinedMatch![1]!;
    const rawCount = match ? match[4] : combinedMatch![2];
    const newStart = Number.parseInt(rawStart, 10);
    const newCount = rawCount === undefined ? 1 : Number.parseInt(rawCount, 10);
    if (!Number.isFinite(newStart) || !Number.isFinite(newCount)) continue;

    if (newCount === 0) {
      if (currentNewPath === null) {
        // Whole-file deletion (`+++ /dev/null`) has no surviving lines.
        pushSpan(target, 0, 0);
      } else {
        // Deletion inside an existing file: anchor at line >= 1 so deleting line 1 never becomes
        // a file-wide `0-0` wildcard span.
        const anchor = Math.max(1, newStart);
        pushSpan(target, anchor, anchor);
      }
    } else {
      const startLine = Math.max(1, newStart);
      const endLine = Math.max(startLine, startLine + newCount - 1);
      pushSpan(target, startLine, endLine);
    }
  }

  finalizeCurrentFile();

  return mergeAndSortSpans(
    Array.from(spansByPath.entries()).flatMap(([path, ranges]) =>
      ranges.map((range) => ({ path, startLine: range.startLine, endLine: range.endLine })),
    ),
  );
}

export function mergeAndSortSpans(spans: ReadonlyArray<Span>): ReadonlyArray<Span> {
  if (spans.length === 0) return [];
  const grouped = new Map<string, Array<{ startLine: number; endLine: number }>>();
  for (const span of spans) {
    const path = normalizeRepoRelativePath(span.path);
    if (path.length === 0) continue;
    const list = grouped.get(path) ?? [];
    list.push({
      startLine: Math.max(0, span.startLine),
      endLine: Math.max(Math.max(0, span.startLine), span.endLine),
    });
    grouped.set(path, list);
  }

  const result: Span[] = [];
  const sortedPaths = Array.from(grouped.keys()).toSorted((left, right) =>
    left.localeCompare(right),
  );
  for (const path of sortedPaths) {
    const ranges = grouped
      .get(path)!
      .toSorted((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
    const merged: Array<{ startLine: number; endLine: number }> = [];
    for (const range of ranges) {
      const prev = merged.at(-1);
      if (prev === undefined) {
        merged.push({ ...range });
        continue;
      }
      if (prev.startLine === 0 && range.startLine === 0) {
        continue;
      }
      if (prev.startLine > 0 && range.startLine <= prev.endLine + 1) {
        prev.endLine = Math.max(prev.endLine, range.endLine);
      } else {
        merged.push({ ...range });
      }
    }
    for (const range of merged) {
      result.push({ path, startLine: range.startLine, endLine: range.endLine });
    }
  }
  return result;
}

export function spansMatchFileLine(
  spans: ReadonlyArray<Span>,
  relativePath: string,
  line?: number,
): boolean {
  const target = normalizeRepoRelativePath(relativePath);
  for (const span of spans) {
    if (normalizeRepoRelativePath(span.path) !== target) continue;
    if (line === undefined) return true;
    if (span.startLine === 0) return true;
    if (span.startLine <= line && line <= span.endLine) return true;
  }
  return false;
}
