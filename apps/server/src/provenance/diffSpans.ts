import type { Span } from "@t3tools/contracts/provenance";

const HUNK_HEADER_REGEX = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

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

function parseDiffGitHeaderPaths(headerLine: string): {
  readonly oldPath: string | null;
  readonly newPath: string | null;
} {
  const rest = headerLine.slice("diff --git ".length).trim();
  const tokens: string[] = [];
  let index = 0;
  while (index < rest.length && tokens.length < 2) {
    while (index < rest.length && rest[index] === " ") index += 1;
    if (index >= rest.length) break;
    if (rest[index] === '"') {
      let end = index + 1;
      while (end < rest.length) {
        if (rest[end] === "\\" && end + 1 < rest.length) {
          end += 2;
          continue;
        }
        if (rest[end] === '"') {
          end += 1;
          break;
        }
        end += 1;
      }
      tokens.push(rest.slice(index, end));
      index = end;
    } else {
      const nextSpace = rest.indexOf(" ", index);
      const end = nextSpace === -1 ? rest.length : nextSpace;
      tokens.push(rest.slice(index, end));
      index = end;
    }
  }
  return {
    oldPath: tokens[0] === undefined ? null : stripDiffPrefix(tokens[0], "a/"),
    newPath: tokens[1] === undefined ? null : stripDiffPrefix(tokens[1], "b/"),
  };
}

/**
 * Parses `git diff --unified=0` / `git diff-tree -p --unified=0` output into
 * merged, sorted Agent-Trace-compatible `{ path, startLine, endLine }` spans.
 * Deleted or binary files without added lines emit a file-level `{ startLine: 0, endLine: 0 }` span.
 */
export function parseUnifiedZeroDiffSpans(diffOutput: string): ReadonlyArray<Span> {
  if (diffOutput.trim().length === 0) return [];

  const spansByPath = new Map<string, Array<{ startLine: number; endLine: number }>>();
  let currentOldPath: string | null = null;
  let currentNewPath: string | null = null;
  let currentSectionSawSpan = false;
  let currentSectionHasHeader = false;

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
      continue;
    }

    if (line.startsWith("--- ")) {
      currentOldPath = stripDiffPrefix(line.slice(4), "a/");
      continue;
    }

    if (line.startsWith("+++ ")) {
      currentNewPath = stripDiffPrefix(line.slice(4), "b/");
      continue;
    }

    if (line.startsWith("rename to ")) {
      currentNewPath = unquoteGitPath(line.slice("rename to ".length));
      continue;
    }

    if (line.startsWith("Binary files ")) {
      const target = currentNewPath ?? currentOldPath;
      if (target !== null) {
        pushSpan(target, 0, 0);
      }
      continue;
    }

    const match = HUNK_HEADER_REGEX.exec(line);
    if (!match) continue;
    const target = currentNewPath ?? currentOldPath;
    if (target === null) continue;

    const newStart = Number.parseInt(match[1]!, 10);
    const newCount = match[2] === undefined ? 1 : Number.parseInt(match[2], 10);
    if (!Number.isFinite(newStart) || !Number.isFinite(newCount)) continue;

    if (newCount === 0) {
      const anchor = Math.max(0, newStart);
      pushSpan(target, anchor, anchor);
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
