import {
  Note,
  NoteJson,
  PROVENANCE_GIT_NOTES_REF,
  PROVENANCE_SCHEMA_VERSION,
  ProvenanceError,
  type Provenance,
  type Span,
} from "@t3tools/contracts/provenance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as VcsProcess from "../vcs/VcsProcess.ts";
import { normalizeRepoRelativePath, parseUnifiedZeroDiffSpans } from "./diffSpans.ts";

export type NotesPrivacyMode = "local" | "scrub" | "off";

export const POST_COMMIT_HOOK_START_MARKER = "# >>> t3-provenance-hook >>>";
export const POST_COMMIT_HOOK_END_MARKER = "# <<< t3-provenance-hook <<<";

const POST_COMMIT_HOOK_BLOCK = [
  POST_COMMIT_HOOK_START_MARKER,
  "if command -v t3 >/dev/null 2>&1; then",
  '  t3 provenance bind-commit HEAD --cwd "$(git rev-parse --show-toplevel 2>/dev/null || pwd)" --quiet >/dev/null 2>&1 || true',
  "fi",
  POST_COMMIT_HOOK_END_MARKER,
].join("\n");

const decodeNote = Schema.decodeUnknownOption(NoteJson);
const encodeNote = Schema.encodeSync(NoteJson);

const runGit = Effect.fn("Provenance.git")(function* (input: {
  readonly operation: string;
  readonly cwd: string;
  readonly args: ReadonlyArray<string>;
  readonly stdin?: string | undefined;
  readonly allowNonZeroExit?: boolean | undefined;
  readonly maxOutputBytes?: number | undefined;
}) {
  const vcsProcess = yield* VcsProcess.VcsProcess;
  return yield* vcsProcess
    .run({
      operation: input.operation,
      command: "git",
      args: [...VcsProcess.WORKSPACE_GIT_HARDENED_CONFIG_ARGS, ...input.args],
      cwd: input.cwd,
      ...(input.stdin === undefined ? {} : { stdin: input.stdin }),
      allowNonZeroExit: input.allowNonZeroExit ?? true,
      timeoutMs: 15_000,
      maxOutputBytes: input.maxOutputBytes ?? 2_000_000,
    })
    .pipe(
      Effect.mapError(
        (cause) =>
          new ProvenanceError({
            operation: input.operation,
            detail: "Git command execution failed.",
            cause,
          }),
      ),
    );
});

export interface RepoContext {
  readonly repoDir: string;
  readonly topLevel: string;
  readonly branch: string | null;
}

export const resolveRepoContext = Effect.fn("Provenance.resolveRepoContext")(function* (
  cwd: string,
): Effect.fn.Return<RepoContext | null, ProvenanceError, VcsProcess.VcsProcess | FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const result = yield* runGit({
    operation: "Provenance.resolveRepoContext",
    cwd,
    args: ["rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel"],
  });
  if (result.exitCode !== 0) return null;
  const lines = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const rawCommonDir = lines[0];
  const rawTopLevel = lines[1];
  if (!rawCommonDir || !rawTopLevel) return null;

  const repoDir = yield* fileSystem
    .realPath(rawCommonDir)
    .pipe(Effect.orElseSucceed(() => path.resolve(cwd, rawCommonDir)));
  const topLevel = yield* fileSystem
    .realPath(rawTopLevel)
    .pipe(Effect.orElseSucceed(() => path.resolve(cwd, rawTopLevel)));

  const branchResult = yield* runGit({
    operation: "Provenance.resolveBranch",
    cwd,
    args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
  });
  const branch =
    branchResult.exitCode === 0 && branchResult.stdout.trim().length > 0
      ? branchResult.stdout.trim()
      : null;

  return { repoDir, topLevel, branch };
});

export const toRepoRelativePath = Effect.fn("Provenance.toRepoRelativePath")(function* (
  cwd: string,
  topLevel: string,
  inputPath: string,
): Effect.fn.Return<string, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const trimmed = inputPath.trim();
  if (trimmed.length === 0) return "";
  const resolvedTop = yield* fileSystem
    .realPath(topLevel)
    .pipe(Effect.orElseSucceed(() => path.resolve(topLevel)));
  const candidate = path.isAbsolute(trimmed) ? trimmed : path.resolve(cwd, trimmed);
  const resolvedCandidate = yield* fileSystem
    .realPath(candidate)
    .pipe(Effect.orElseSucceed(() => candidate));
  const rel = path.relative(resolvedTop, resolvedCandidate);
  if (rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)) {
    return normalizeRepoRelativePath(rel);
  }
  return normalizeRepoRelativePath(trimmed);
});

/**
 * Reads per-repository privacy policy for Git Notes (`t3.provenance.notes`).
 * Defaults to `"local"`: notes stay strictly in the local repository and are NEVER pushed to remotes.
 * Set `git config --local t3.provenance.notes scrub` or `off` for strict client/public repos.
 */
export const readNotesPrivacyMode = Effect.fn("Provenance.readNotesPrivacyMode")(function* (
  cwd: string,
): Effect.fn.Return<NotesPrivacyMode, never, VcsProcess.VcsProcess> {
  const result = yield* runGit({
    operation: "Provenance.readNotesPrivacyMode",
    cwd,
    args: ["config", "--get", "t3.provenance.notes"],
  }).pipe(Effect.orElseSucceed(() => null));
  const raw = result && result.exitCode === 0 ? result.stdout.trim().toLowerCase() : "";
  if (raw === "off" || raw === "false" || raw === "disabled") return "off";
  if (raw === "scrub" || raw === "redacted" || raw === "client") return "scrub";
  return "local";
});

/** Scrubs private prompts, Tandem recording links, and thread titles for scrubbed notes. */
export function scrubProvenanceForNote(entry: Provenance): Provenance {
  const base = {
    ...entry,
    threadLink: "t3-thread://redacted",
    rootThreadLink: "t3-thread://redacted",
    ancestorChain: entry.ancestorChain.map((ancestor) => ({
      ...ancestor,
      title: "[redacted]",
      link: "t3-thread://redacted",
    })),
    promptText: null,
    prompts: [],
    tandemMoments: [],
  };
  if (entry.kind === "commit") {
    return {
      ...base,
      kind: "commit",
      commitSha: entry.commitSha,
      ...(entry.commitSubject === undefined ? {} : { commitSubject: entry.commitSubject }),
      sourceTurnIds: entry.sourceTurnIds,
    };
  }
  return {
    ...base,
    kind: "turn",
    commitSha: entry.commitSha,
  };
}

/**
 * Ensures local Git preserves `refs/notes/t3-provenance` across rebases and amends.
 * Strictly configures ONLY local `notes.rewriteRef` — NEVER adds any remote push refspec.
 */
export const ensureLocalNotesRewriteConfig = Effect.fn("Provenance.ensureLocalNotesRewriteConfig")(
  function* (cwd: string): Effect.fn.Return<void, never, VcsProcess.VcsProcess> {
    const existing = yield* runGit({
      operation: "Provenance.readNotesRewriteRef",
      cwd,
      args: ["config", "--local", "--get-all", "notes.rewriteRef"],
    }).pipe(Effect.orElseSucceed(() => null));
    const refs =
      existing && existing.exitCode === 0
        ? existing.stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line.length > 0)
        : [];
    if (!refs.includes(PROVENANCE_GIT_NOTES_REF)) {
      yield* runGit({
        operation: "Provenance.addNotesRewriteRef",
        cwd,
        args: ["config", "--local", "--add", "notes.rewriteRef", PROVENANCE_GIT_NOTES_REF],
      }).pipe(Effect.ignore);
    }

    const mode = yield* runGit({
      operation: "Provenance.readNotesRewriteMode",
      cwd,
      args: ["config", "--local", "--get", "notes.rewriteMode"],
    }).pipe(Effect.orElseSucceed(() => null));
    if (!mode || mode.exitCode !== 0 || mode.stdout.trim().length === 0) {
      yield* runGit({
        operation: "Provenance.setNotesRewriteMode",
        cwd,
        args: ["config", "--local", "notes.rewriteMode", "concatenate"],
      }).pipe(Effect.ignore);
    }
  },
);

/**
 * Parses one or more concatenated versioned `Note` JSON documents from `git notes show`.
 * `notes.rewriteMode=concatenate` separates squashed notes by blank lines, so each block is decoded safely.
 */
export function parseNotePayload(raw: string): ReadonlyArray<Provenance> {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return [];
  const single = decodeNote(trimmed);
  if (single._tag === "Some") {
    return single.value.entries;
  }
  const byId = new Map<string, Provenance>();
  const blocks = trimmed.split(/\n{2,}/);
  for (const block of blocks) {
    const decoded = decodeNote(block.trim());
    if (decoded._tag === "Some") {
      for (const entry of decoded.value.entries) {
        byId.set(entry.id, entry);
      }
    }
  }
  return Array.from(byId.values());
}

export const readCommitNote = Effect.fn("Provenance.readCommitNote")(function* (input: {
  readonly cwd: string;
  readonly commitSha: string;
}): Effect.fn.Return<ReadonlyArray<Provenance>, never, VcsProcess.VcsProcess> {
  const result = yield* runGit({
    operation: "Provenance.readCommitNote",
    cwd: input.cwd,
    args: ["notes", `--ref=${PROVENANCE_GIT_NOTES_REF}`, "show", input.commitSha],
  }).pipe(Effect.orElseSucceed(() => null));
  if (!result || result.exitCode !== 0) return [];
  return parseNotePayload(result.stdout);
});

export const writeCommitNote = Effect.fn("Provenance.writeCommitNote")(function* (input: {
  readonly cwd: string;
  readonly commitSha: string;
  readonly entries: ReadonlyArray<Provenance>;
}): Effect.fn.Return<{ readonly written: boolean; readonly mode: NotesPrivacyMode }, ProvenanceError, VcsProcess.VcsProcess> {
  const mode = yield* readNotesPrivacyMode(input.cwd);
  if (mode === "off") {
    return { written: false, mode };
  }
  yield* ensureLocalNotesRewriteConfig(input.cwd);

  const existing = yield* readCommitNote({ cwd: input.cwd, commitSha: input.commitSha });
  const mergedById = new Map<string, Provenance>();
  for (const entry of existing) {
    mergedById.set(entry.id, entry);
  }
  for (const entry of input.entries) {
    mergedById.set(entry.id, mode === "scrub" ? scrubProvenanceForNote(entry) : entry);
  }
  const now = yield* DateTime.now;
  const note: Note = {
    schemaVersion: PROVENANCE_SCHEMA_VERSION,
    kind: "commit",
    commitSha: input.commitSha,
    recordedAt: DateTime.formatIso(now),
    entries: Array.from(mergedById.values()),
  };
  const payload = `${encodeNote(note)}\n`;
  const result = yield* runGit({
    operation: "Provenance.writeCommitNote",
    cwd: input.cwd,
    args: ["notes", `--ref=${PROVENANCE_GIT_NOTES_REF}`, "add", "-f", "-F", "-", input.commitSha],
    stdin: payload,
  });
  if (result.exitCode !== 0) {
    return yield* new ProvenanceError({
      operation: "writeCommitNote",
      detail: "Failed to attach provenance git note to commit.",
    });
  }
  return { written: true, mode };
});

export interface ResolvedCommitInfo {
  readonly commitSha: string;
  readonly subject: string;
  readonly fileRanges: ReadonlyArray<Span>;
}

export const resolveCommitInfo = Effect.fn("Provenance.resolveCommitInfo")(function* (input: {
  readonly cwd: string;
  readonly ref: string;
}): Effect.fn.Return<ResolvedCommitInfo | null, ProvenanceError, VcsProcess.VcsProcess> {
  const shaResult = yield* runGit({
    operation: "Provenance.resolveCommitSha",
    cwd: input.cwd,
    args: ["rev-parse", "--verify", "--quiet", `${input.ref}^{commit}`],
  });
  if (shaResult.exitCode !== 0) return null;
  const commitSha = shaResult.stdout.trim();
  if (commitSha.length === 0) return null;

  const subjectResult = yield* runGit({
    operation: "Provenance.resolveCommitSubject",
    cwd: input.cwd,
    args: ["show", "-s", "--format=%s", commitSha],
  });
  const subject = subjectResult.exitCode === 0 ? subjectResult.stdout.trim() : "";

  const diffResult = yield* runGit({
    operation: "Provenance.resolveCommitDiffSpans",
    cwd: input.cwd,
    args: [
      "-c",
      "diff.relative=false",
      "diff-tree",
      "--no-commit-id",
      "-r",
      "--root",
      "-p",
      "--unified=0",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      commitSha,
    ],
  });
  const fileRanges =
    diffResult.exitCode === 0 ? parseUnifiedZeroDiffSpans(diffResult.stdout) : [];

  return { commitSha, subject, fileRanges };
});

export const diffRefsUnifiedZero = Effect.fn("Provenance.diffRefsUnifiedZero")(function* (input: {
  readonly cwd: string;
  readonly fromRef: string;
  readonly toRef: string;
}): Effect.fn.Return<ReadonlyArray<Span>, never, VcsProcess.VcsProcess> {
  const result = yield* runGit({
    operation: "Provenance.diffRefsUnifiedZero",
    cwd: input.cwd,
    args: [
      "-c",
      "diff.relative=false",
      "diff",
      "--unified=0",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      `${input.fromRef}^{commit}`,
      `${input.toRef}^{commit}`,
    ],
  }).pipe(Effect.orElseSucceed(() => null));
  if (!result || result.exitCode !== 0) return [];
  return parseUnifiedZeroDiffSpans(result.stdout);
});

export interface BlameLineResult {
  readonly commitSha: string;
  readonly originalLine: number;
  readonly finalLine: number;
}

export const blameFileLine = Effect.fn("Provenance.blameFileLine")(function* (input: {
  readonly cwd: string;
  readonly relativePath: string;
  readonly line: number;
}): Effect.fn.Return<BlameLineResult | null, never, VcsProcess.VcsProcess> {
  const result = yield* runGit({
    operation: "Provenance.blameFileLine",
    cwd: input.cwd,
    args: ["blame", "--porcelain", "-L", `${input.line},${input.line}`, "--", input.relativePath],
  }).pipe(Effect.orElseSucceed(() => null));
  if (!result || result.exitCode !== 0) return null;
  const firstLine = result.stdout.split(/\r?\n/, 1)[0]?.trim() ?? "";
  const match = /^([0-9a-f]{40})\s+(\d+)\s+(\d+)/.exec(firstLine);
  if (!match) return null;
  const commitSha = match[1]!;
  // All-zero SHA means uncommitted local edits.
  if (/^0+$/.test(commitSha)) return null;
  return {
    commitSha,
    originalLine: Number.parseInt(match[2]!, 10),
    finalLine: Number.parseInt(match[3]!, 10),
  };
});

export const recentCommitsForFile = Effect.fn("Provenance.recentCommitsForFile")(function* (input: {
  readonly cwd: string;
  readonly relativePath: string;
  readonly limit: number;
}): Effect.fn.Return<ReadonlyArray<string>, never, VcsProcess.VcsProcess> {
  const result = yield* runGit({
    operation: "Provenance.recentCommitsForFile",
    cwd: input.cwd,
    args: ["log", "-n", String(Math.max(1, input.limit)), "--format=%H", "--", input.relativePath],
  }).pipe(Effect.orElseSucceed(() => null));
  if (!result || result.exitCode !== 0) return [];
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[0-9a-f]{40}$/i.test(line));
});

export interface PostCommitHookResult {
  readonly hookPath: string;
  readonly installed: boolean;
  readonly action: "installed" | "already_installed" | "uninstalled" | "not_installed" | "status";
}

const resolvePostCommitHookPath = Effect.fn("Provenance.resolvePostCommitHookPath")(function* (
  cwd: string,
): Effect.fn.Return<string, ProvenanceError, VcsProcess.VcsProcess | FileSystem.FileSystem | Path.Path> {
  const path = yield* Path.Path;
  const hooksPathResult = yield* runGit({
    operation: "Provenance.resolveHooksPath",
    cwd,
    args: ["rev-parse", "--path-format=absolute", "--git-path", "hooks"],
  });
  if (hooksPathResult.exitCode !== 0 || hooksPathResult.stdout.trim().length === 0) {
    return yield* new ProvenanceError({
      operation: "resolveHooksPath",
      detail: "Directory is not a Git repository.",
    });
  }
  const hooksDir = hooksPathResult.stdout.trim();
  return path.join(path.isAbsolute(hooksDir) ? hooksDir : path.resolve(cwd, hooksDir), "post-commit");
});

function stripHookBlock(contents: string): string {
  const start = contents.indexOf(POST_COMMIT_HOOK_START_MARKER);
  const end = contents.indexOf(POST_COMMIT_HOOK_END_MARKER);
  if (start === -1 || end === -1 || end < start) return contents;
  const before = contents.slice(0, start).trimEnd();
  const after = contents.slice(end + POST_COMMIT_HOOK_END_MARKER.length).trimStart();
  if (before.length === 0 && after.length === 0) return "";
  if (before.length === 0) return `${after}\n`;
  if (after.length === 0) return `${before}\n`;
  return `${before}\n\n${after}\n`;
}

export const postCommitHookStatus = Effect.fn("Provenance.postCommitHookStatus")(function* (
  cwd: string,
): Effect.fn.Return<
  PostCommitHookResult,
  ProvenanceError,
  VcsProcess.VcsProcess | FileSystem.FileSystem | Path.Path
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const hookPath = yield* resolvePostCommitHookPath(cwd);
  const existing = yield* fileSystem
    .readFileString(hookPath)
    .pipe(Effect.orElseSucceed(() => null));
  const installed = existing !== null && existing.includes(POST_COMMIT_HOOK_START_MARKER);
  return { hookPath, installed, action: "status" };
});

export const installPostCommitHook = Effect.fn("Provenance.installPostCommitHook")(function* (
  cwd: string,
): Effect.fn.Return<
  PostCommitHookResult,
  ProvenanceError,
  VcsProcess.VcsProcess | FileSystem.FileSystem | Path.Path
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hookPath = yield* resolvePostCommitHookPath(cwd);
  yield* fileSystem
    .makeDirectory(path.dirname(hookPath), { recursive: true })
    .pipe(
      Effect.mapError(
        (cause) =>
          new ProvenanceError({
            operation: "installPostCommitHook",
            detail: "Failed to create hooks directory.",
            cause,
          }),
      ),
    );
  const existing = yield* fileSystem
    .readFileString(hookPath)
    .pipe(Effect.orElseSucceed(() => null));
  if (existing !== null && existing.includes(POST_COMMIT_HOOK_START_MARKER)) {
    return { hookPath, installed: true, action: "already_installed" };
  }
  const nextContent =
    existing === null || existing.trim().length === 0
      ? `#!/bin/sh\n${POST_COMMIT_HOOK_BLOCK}\n`
      : `${existing.trimEnd()}\n\n${POST_COMMIT_HOOK_BLOCK}\n`;
  yield* fileSystem
    .writeFileString(hookPath, nextContent)
    .pipe(
      Effect.andThen(fileSystem.chmod(hookPath, 0o755)),
      Effect.mapError(
        (cause) =>
          new ProvenanceError({
            operation: "installPostCommitHook",
            detail: "Failed to write post-commit hook.",
            cause,
          }),
      ),
    );
  return { hookPath, installed: true, action: "installed" };
});

export const uninstallPostCommitHook = Effect.fn("Provenance.uninstallPostCommitHook")(function* (
  cwd: string,
): Effect.fn.Return<
  PostCommitHookResult,
  ProvenanceError,
  VcsProcess.VcsProcess | FileSystem.FileSystem | Path.Path
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const hookPath = yield* resolvePostCommitHookPath(cwd);
  const existing = yield* fileSystem
    .readFileString(hookPath)
    .pipe(Effect.orElseSucceed(() => null));
  if (existing === null || !existing.includes(POST_COMMIT_HOOK_START_MARKER)) {
    return { hookPath, installed: false, action: "not_installed" };
  }
  const cleaned = stripHookBlock(existing).trim();
  if (cleaned.length === 0 || cleaned === "#!/bin/sh") {
    yield* fileSystem
      .remove(hookPath)
      .pipe(
        Effect.mapError(
          (cause) =>
            new ProvenanceError({
              operation: "uninstallPostCommitHook",
              detail: "Failed to remove post-commit hook.",
              cause,
            }),
        ),
      );
  } else {
    yield* fileSystem
      .writeFileString(hookPath, `${cleaned}\n`)
      .pipe(
        Effect.mapError(
          (cause) =>
            new ProvenanceError({
              operation: "uninstallPostCommitHook",
              detail: "Failed to update post-commit hook.",
              cause,
            }),
        ),
      );
  }
  return { hookPath, installed: false, action: "uninstalled" };
});
