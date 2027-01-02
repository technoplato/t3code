import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  COMMIT_SHA_PATTERN,
  FullNoteJson,
  NoteJson,
  PROVENANCE_GIT_NOTES_REF,
  PROVENANCE_SCHEMA_VERSION,
  ProvenanceError,
  ScrubbedNoteJson,
  type CommitProvenance,
  type FullNote,
  type Note,
  type Provenance,
  type ScrubbedNote,
  type ScrubbedNoteEntry,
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

const REDACTED_THREAD_ID = ThreadId.make("redacted");
const SHELL_SHEBANG_REGEX =
  /^#!\s*(?:\/(?:usr\/)?bin\/(?:sh|bash|dash|zsh|ksh)|\/usr\/bin\/env\s+(?:-S\s+)?(?:sh|bash|dash|zsh|ksh))(?:\s|$)/;
const CHERRY_PICK_TRAILER_REGEX = /\(cherry picked from commit ([0-9a-fA-F]{7,40})\)/gi;
// Matches ref moves and clean cherry-picks that import existing commits rather than authoring new
// edits (conflicted cherry-picks log `commit (cherry-pick):` and remain authored).
const REF_MOVE_REFLOG_SUBJECT =
  /^(?:$|(?:checkout|reset|branch|clone|fetch)\b|[^:]*\((?:start|finish|abort|reset)\): |cherry-pick:|(?:merge|pull|rebase)\b[^()]*: fast-forward$)/i;

const decodeNote = Schema.decodeUnknownOption(NoteJson);
const encodeFullNote = Schema.encodeSync(FullNoteJson);
const encodeScrubbedNote = Schema.encodeSync(ScrubbedNoteJson);

function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export interface PostCommitHookInstallOptions {
  readonly cliPath?: string | undefined;
  readonly baseDir?: string | undefined;
  readonly forceTrackedHooksPath?: boolean | undefined;
}

export function buildPostCommitHookBlock(options?: PostCommitHookInstallOptions): string {
  const defaultBin = options?.cliPath?.trim() || "t3";
  const baseDir = options?.baseDir?.trim();
  const stateDirLines =
    baseDir && baseDir.length > 0
      ? [
          `DEFAULT_T3_STATE_DIR=${shellSingleQuote(baseDir)}`,
          'T3_STATE_DIR="${T3CODE_HOME:-$DEFAULT_T3_STATE_DIR}"',
        ]
      : ['T3_STATE_DIR="${T3CODE_HOME:-}"'];
  const lines = [
    POST_COMMIT_HOOK_START_MARKER,
    `DEFAULT_T3_BIN=${shellSingleQuote(defaultBin)}`,
    'T3_BIN="${T3CODE_CLI_PATH:-$DEFAULT_T3_BIN}"',
    ...stateDirLines,
    'if [ -x "$T3_BIN" ] || command -v "$T3_BIN" >/dev/null 2>&1; then',
    '  T3_TOPLEVEL="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"',
    '  if [ -n "$T3_STATE_DIR" ]; then',
    '    "$T3_BIN" provenance bind-commit HEAD --cwd "$T3_TOPLEVEL" --base-dir "$T3_STATE_DIR" --quiet >/dev/null 2>&1 || true',
    "  else",
    '    "$T3_BIN" provenance bind-commit HEAD --cwd "$T3_TOPLEVEL" --quiet >/dev/null 2>&1 || true',
    "  fi",
    "fi",
    POST_COMMIT_HOOK_END_MARKER,
  ];
  return lines.join("\n");
}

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
  options?: { readonly includeBranch?: boolean | undefined },
): Effect.fn.Return<
  RepoContext | null,
  ProvenanceError,
  VcsProcess.VcsProcess | FileSystem.FileSystem | Path.Path
> {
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

  let branch: string | null = null;
  if (options?.includeBranch !== false) {
    const branchResult = yield* runGit({
      operation: "Provenance.resolveBranch",
      cwd,
      args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
    });
    if (branchResult.exitCode === 0 && branchResult.stdout.trim().length > 0) {
      branch = branchResult.stdout.trim();
    }
  }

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
 * Fails CLOSED to `"off"` whenever unset, unrecognized, or unreadable so client/public repos
 * never receive unexpected Git Notes without explicit opt-in (`local` or `scrub`).
 */
export const readNotesPrivacyMode = Effect.fn("Provenance.readNotesPrivacyMode")(function* (
  cwd: string,
): Effect.fn.Return<NotesPrivacyMode, never, VcsProcess.VcsProcess> {
  const result = yield* runGit({
    operation: "Provenance.readNotesPrivacyMode",
    cwd,
    args: ["config", "--get", "t3.provenance.notes"],
  }).pipe(Effect.orElseSucceed(() => null));
  if (!result || result.exitCode !== 0) return "off";
  const raw = result.stdout.trim().toLowerCase();
  if (raw === "local") return "local";
  if (raw === "scrub" || raw === "redacted" || raw === "client") return "scrub";
  return "off";
});

/**
 * Projects a provenance entry strictly by allow-list for scrubbed Git Notes.
 * Strips all local paths (`repoDir`, `cwd`), thread/run/checkpoint/provider identifiers,
 * prompts, and recording fields so zero private or product-specific strings appear in the note.
 */
export function scrubEntryForNote(entry: Provenance, commitSha: string): ScrubbedNoteEntry {
  return {
    id: entry.id,
    schemaVersion: PROVENANCE_SCHEMA_VERSION,
    kind: "commit",
    commitSha: entry.commitSha ?? commitSha,
    branch: entry.branch,
    model: entry.model,
    fileRanges: entry.fileRanges,
    recordedAt: entry.recordedAt,
  };
}

function materializeNoteEntries(note: Note): ReadonlyArray<Provenance> {
  if (note.privacy === "scrub") {
    return note.entries.map((entry): CommitProvenance => ({
      id: entry.id,
      schemaVersion: entry.schemaVersion,
      kind: "commit",
      repoDir: "<redacted>",
      cwd: "<redacted>",
      branch: entry.branch,
      commitSha: entry.commitSha,
      sourceTurnIds: [],
      threadId: REDACTED_THREAD_ID,
      threadLink: "t3-thread://redacted",
      rootThreadId: REDACTED_THREAD_ID,
      rootThreadLink: "t3-thread://redacted",
      ancestorChain: [],
      runId: null,
      checkpointRef: null,
      providerInstanceId: null,
      model: entry.model,
      promptText: null,
      prompts: [],
      fileRanges: entry.fileRanges,
      tandemMoments: [],
      recordedAt: entry.recordedAt,
    }));
  }
  return note.entries;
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
    return materializeNoteEntries(single.value);
  }
  const byId = new Map<string, Provenance>();
  const blocks = trimmed.split(/\n{2,}/);
  for (const block of blocks) {
    const decoded = decodeNote(block.trim());
    if (decoded._tag === "Some") {
      for (const entry of materializeNoteEntries(decoded.value)) {
        byId.set(entry.id, entry);
      }
    }
  }
  return Array.from(byId.values());
}

/**
 * Lists all commit SHAs that carry a note under `refs/notes/t3-provenance` in a single git call.
 * Returns an empty set immediately when `refs/notes/t3-provenance` does not exist so read-only
 * lookups avoid spawning `git notes show` per commit.
 */
export const listProvenanceNoteCommitShas = Effect.fn("Provenance.listProvenanceNoteCommitShas")(
  function* (cwd: string): Effect.fn.Return<ReadonlySet<string>, never, VcsProcess.VcsProcess> {
    const result = yield* runGit({
      operation: "Provenance.listNotes",
      cwd,
      args: ["notes", `--ref=${PROVENANCE_GIT_NOTES_REF}`, "list"],
    }).pipe(Effect.orElseSucceed(() => null));
    if (!result || result.exitCode !== 0 || result.stdout.trim().length === 0) {
      return new Set<string>();
    }
    const annotated = new Set<string>();
    for (const line of result.stdout.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      const targetSha = parts[1];
      if (targetSha && /^[0-9a-f]{40}$/i.test(targetSha)) {
        annotated.add(targetSha.toLowerCase());
      }
    }
    return annotated;
  },
);

export const readCommitNote = Effect.fn("Provenance.readCommitNote")(function* (input: {
  readonly cwd: string;
  readonly commitSha: string;
}): Effect.fn.Return<ReadonlyArray<Provenance>, never, VcsProcess.VcsProcess> {
  if (!COMMIT_SHA_PATTERN.test(input.commitSha)) return [];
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
}): Effect.fn.Return<
  { readonly written: boolean; readonly mode: NotesPrivacyMode },
  ProvenanceError,
  VcsProcess.VcsProcess
> {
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
    mergedById.set(entry.id, entry);
  }
  const now = yield* DateTime.now;
  const recordedAt = DateTime.formatIso(now);

  let payload: string;
  if (mode === "scrub") {
    const scrubbedNote: ScrubbedNote = {
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      kind: "commit",
      privacy: "scrub",
      commitSha: input.commitSha,
      recordedAt,
      entries: Array.from(mergedById.values()).map((entry) =>
        scrubEntryForNote(entry, input.commitSha),
      ),
    };
    payload = `${encodeScrubbedNote(scrubbedNote)}\n`;
  } else {
    const fullNote: FullNote = {
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      kind: "commit",
      privacy: "local",
      commitSha: input.commitSha,
      recordedAt,
      entries: Array.from(mergedById.values()),
    };
    payload = `${encodeFullNote(fullNote)}\n`;
  }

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
  readonly patchId: string | null;
}

export const resolveCommitShaRef = Effect.fn("Provenance.resolveCommitShaRef")(function* (input: {
  readonly cwd: string;
  readonly ref: string;
}): Effect.fn.Return<string | null, ProvenanceError, VcsProcess.VcsProcess> {
  const trimmed = input.ref.trim();
  if (trimmed.length === 0 || trimmed.startsWith("-")) return null;
  const shaResult = yield* runGit({
    operation: "Provenance.resolveCommitSha",
    cwd: input.cwd,
    args: ["rev-parse", "--verify", "--quiet", `${trimmed}^{commit}`],
  });
  if (shaResult.exitCode !== 0) return null;
  const commitSha = shaResult.stdout.trim();
  return /^[0-9a-f]{40}$/i.test(commitSha) ? commitSha : null;
});

export const computeCommitPatchId = Effect.fn("Provenance.computeCommitPatchId")(function* (input: {
  readonly cwd: string;
  readonly commitSha: string;
}): Effect.fn.Return<string | null, never, VcsProcess.VcsProcess> {
  if (!COMMIT_SHA_PATTERN.test(input.commitSha)) return null;
  const patchResult = yield* runGit({
    operation: "Provenance.showCommitPatch",
    cwd: input.cwd,
    args: [
      "-c",
      "diff.relative=false",
      "show",
      "--format=",
      "--patch",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      input.commitSha,
    ],
  }).pipe(Effect.orElseSucceed(() => null));
  if (!patchResult || patchResult.exitCode !== 0 || patchResult.stdout.trim().length === 0) {
    return null;
  }
  const patchIdResult = yield* runGit({
    operation: "Provenance.computePatchId",
    cwd: input.cwd,
    args: ["patch-id", "--stable"],
    stdin: patchResult.stdout,
  }).pipe(Effect.orElseSucceed(() => null));
  if (!patchIdResult || patchIdResult.exitCode !== 0) return null;
  const firstToken = patchIdResult.stdout.trim().split(/\s+/, 1)[0] ?? "";
  return /^[0-9a-f]{40}$/i.test(firstToken) ? firstToken.toLowerCase() : null;
});

export function extractCherryPickSourceShas(message: string): ReadonlyArray<string> {
  const matches: string[] = [];
  for (const match of message.matchAll(CHERRY_PICK_TRAILER_REGEX)) {
    const sha = match[1]?.trim().toLowerCase();
    if (sha && !matches.includes(sha)) {
      matches.push(sha);
    }
  }
  return matches;
}

export const readCommitMessage = Effect.fn("Provenance.readCommitMessage")(function* (input: {
  readonly cwd: string;
  readonly commitSha: string;
}): Effect.fn.Return<string, never, VcsProcess.VcsProcess> {
  if (!COMMIT_SHA_PATTERN.test(input.commitSha)) return "";
  const result = yield* runGit({
    operation: "Provenance.readCommitMessage",
    cwd: input.cwd,
    args: ["show", "-s", "--format=%B", input.commitSha],
  }).pipe(Effect.orElseSucceed(() => null));
  return result && result.exitCode === 0 ? result.stdout : "";
});

export const resolveCommitInfo = Effect.fn("Provenance.resolveCommitInfo")(function* (input: {
  readonly cwd: string;
  readonly ref: string;
  readonly includePatchId?: boolean | undefined;
}): Effect.fn.Return<ResolvedCommitInfo | null, ProvenanceError, VcsProcess.VcsProcess> {
  const commitSha = yield* resolveCommitShaRef({ cwd: input.cwd, ref: input.ref });
  if (commitSha === null) return null;

  const metaResult = yield* runGit({
    operation: "Provenance.resolveCommitMeta",
    cwd: input.cwd,
    args: ["-c", "log.showSignature=false", "show", "-s", "--format=%P%n%s", commitSha],
  });
  let subject = "";
  let isMerge = false;
  if (metaResult.exitCode === 0) {
    const newlineIdx = metaResult.stdout.indexOf("\n");
    const parentsRaw = newlineIdx === -1 ? "" : metaResult.stdout.slice(0, newlineIdx).trim();
    const rawSubject =
      newlineIdx === -1 ? metaResult.stdout : metaResult.stdout.slice(newlineIdx + 1);
    subject = rawSubject.trim();
    const parents = parentsRaw.length === 0 ? [] : parentsRaw.split(/\s+/);
    isMerge = parents.length >= 2;
  }

  let diffOutput = "";
  if (isMerge) {
    // Clean merges yield empty remerge output; conflict-resolved merges yield only resolved hunks.
    const remerge = yield* runGit({
      operation: "Provenance.resolveMergeDiffSpans",
      cwd: input.cwd,
      args: [
        "-c",
        "diff.relative=false",
        "-c",
        "log.showSignature=false",
        "show",
        "--format=",
        "--diff-merges=remerge",
        "--unified=0",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        commitSha,
      ],
    });
    if (remerge.exitCode === 0) {
      diffOutput = remerge.stdout;
    } else {
      const combined = yield* runGit({
        operation: "Provenance.resolveMergeDiffSpansCc",
        cwd: input.cwd,
        args: [
          "-c",
          "diff.relative=false",
          "-c",
          "log.showSignature=false",
          "show",
          "--format=",
          "--cc",
          "--unified=0",
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          commitSha,
        ],
      });
      if (combined.exitCode === 0) {
        diffOutput = combined.stdout;
      }
    }
  } else {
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
    if (diffResult.exitCode === 0) {
      diffOutput = diffResult.stdout;
    }
  }

  const fileRanges = parseUnifiedZeroDiffSpans(diffOutput);
  const patchId =
    input.includePatchId && fileRanges.length > 0
      ? yield* computeCommitPatchId({ cwd: input.cwd, commitSha })
      : null;

  return { commitSha, subject, fileRanges, patchId };
});

function parseNulPaths(stdout: string): ReadonlySet<string> {
  const paths = new Set<string>();
  for (const entry of stdout.split("\0")) {
    const normalized = normalizeRepoRelativePath(entry);
    if (normalized.length > 0) paths.add(normalized);
  }
  return paths;
}

export interface TurnGitAuthorship {
  /** Whether `HEAD` advanced or moved during this turn. */
  readonly headMoved: boolean;
  /** Commits authored directly in this checkout's `HEAD` reflog (excludes ff/pull/imported). */
  readonly authoredCommits: ReadonlyArray<string>;
  /** Exact authored paths when `headMoved` is true, or `null` when `HEAD` did not move. */
  readonly authoredPaths: ReadonlySet<string> | null;
}

const listCommitAuthoredPaths = Effect.fnUntraced(function* (input: {
  readonly cwd: string;
  readonly commitSha: string;
  readonly isMerge: boolean;
}): Effect.fn.Return<ReadonlySet<string>, never, VcsProcess.VcsProcess> {
  if (input.isMerge) {
    // Clean merge commits author zero files; remerge/cc retains only conflict-resolution edits.
    const remerge = yield* runGit({
      operation: "Provenance.mergeAuthoredPaths",
      cwd: input.cwd,
      args: [
        "-c",
        "diff.relative=false",
        "-c",
        "log.showSignature=false",
        "show",
        "--format=",
        "--diff-merges=remerge",
        "--name-only",
        "-z",
        "--no-renames",
        "--no-ext-diff",
        input.commitSha,
      ],
    }).pipe(Effect.orElseSucceed(() => null));
    if (remerge && remerge.exitCode === 0) {
      return parseNulPaths(remerge.stdout);
    }
    const combined = yield* runGit({
      operation: "Provenance.mergeAuthoredPathsCc",
      cwd: input.cwd,
      args: [
        "-c",
        "diff.relative=false",
        "-c",
        "log.showSignature=false",
        "show",
        "--format=",
        "--cc",
        "--name-only",
        "-z",
        "--no-renames",
        "--no-ext-diff",
        input.commitSha,
      ],
    }).pipe(Effect.orElseSucceed(() => null));
    return combined && combined.exitCode === 0 ? parseNulPaths(combined.stdout) : new Set();
  }

  const single = yield* runGit({
    operation: "Provenance.commitAuthoredPaths",
    cwd: input.cwd,
    args: [
      "-c",
      "diff.relative=false",
      "diff-tree",
      "--no-commit-id",
      "-r",
      "--root",
      "--name-only",
      "-z",
      "--no-renames",
      "--no-ext-diff",
      input.commitSha,
    ],
  }).pipe(Effect.orElseSucceed(() => null));
  return single && single.exitCode === 0 ? parseNulPaths(single.stdout) : new Set();
});

/**
 * Classifies `HEAD` movement during a turn so fast-forward merges, `git pull`, and clean merges
 * never claim teammate/worker commits or leave merged-in files pending for later human commits.
 */
export const inspectTurnGitAuthorship = Effect.fn("Provenance.inspectTurnGitAuthorship")(
  function* (input: {
    readonly cwd: string;
    readonly baselineRef: string | null;
    readonly checkpointRef: string;
    readonly requestedAtMs: number;
    readonly completedAtMs: number;
  }): Effect.fn.Return<TurnGitAuthorship, never, VcsProcess.VcsProcess> {
    const headSha = yield* resolveCommitShaRef({ cwd: input.cwd, ref: "HEAD" }).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (headSha === null) {
      return { headMoved: false, authoredCommits: [], authoredPaths: null };
    }

    let baselineHeadSha: string | null = null;
    let baselineMovedAway = false;
    const baselineStopShas = new Set<string>();
    if (input.baselineRef !== null) {
      const baseSha0 = yield* resolveCommitShaRef({ cwd: input.cwd, ref: input.baselineRef }).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (baseSha0 === headSha) {
        return { headMoved: false, authoredCommits: [], authoredPaths: null };
      }
      const baseParentRef = `${input.baselineRef}^1`;
      const baseSha1 = yield* resolveCommitShaRef({ cwd: input.cwd, ref: baseParentRef }).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (baseSha1 === headSha) {
        // Distinguish a synthetic checkpoint commit (`baseSha0` has parent `headSha`, HEAD never
        // moved) from `git reset --hard HEAD~1` where `HEAD@{1}` was literally `baseSha0`.
        const prevHeadSha = yield* resolveCommitShaRef({ cwd: input.cwd, ref: "HEAD@{1}" }).pipe(
          Effect.orElseSucceed(() => null),
        );
        if (prevHeadSha === null || baseSha0 === null || prevHeadSha !== baseSha0) {
          return { headMoved: false, authoredCommits: [], authoredPaths: null };
        }
      }

      if (baseSha0 !== null) {
        baselineMovedAway = true;
        baselineStopShas.add(baseSha0.toLowerCase());
      }
      if (baseSha1 !== null && baseSha1 !== headSha) {
        baselineMovedAway = true;
        baselineStopShas.add(baseSha1.toLowerCase());
      }

      for (const candidateSha of [baseSha0, baseSha1 === headSha ? null : baseSha1]) {
        if (candidateSha === null) continue;
        const isAncestor = yield* runGit({
          operation: "Provenance.isBaselineAncestor",
          cwd: input.cwd,
          args: ["merge-base", "--is-ancestor", candidateSha, headSha],
        }).pipe(Effect.orElseSucceed(() => null));
        if (isAncestor && isAncestor.exitCode === 0) {
          baselineHeadSha = candidateSha;
          break;
        }
      }
    }

    interface CandidateCommit {
      readonly sha: string;
      readonly parentCount: number;
    }

    const candidates: CandidateCommit[] = [];
    if (baselineHeadSha !== null) {
      const revList = yield* runGit({
        operation: "Provenance.listCommitsSinceBaseline",
        cwd: input.cwd,
        args: [
          "rev-list",
          "--first-parent",
          "--reverse",
          "--parents",
          "-n",
          "50",
          `${baselineHeadSha}..${headSha}`,
        ],
      }).pipe(Effect.orElseSucceed(() => null));
      if (revList && revList.exitCode === 0) {
        for (const line of revList.stdout.split(/\r?\n/)) {
          const parts = line.trim().split(/\s+/);
          const sha = parts[0];
          if (sha && /^[0-9a-f]{40}$/i.test(sha)) {
            candidates.push({ sha: sha.toLowerCase(), parentCount: Math.max(0, parts.length - 1) });
          }
        }
      }
    } else {
      const startSec = Math.floor(Math.min(input.requestedAtMs, input.completedAtMs) / 1000) - 1;
      const endSec = Math.ceil(Math.max(input.requestedAtMs, input.completedAtMs) / 1000) + 5;
      const logResult = yield* runGit({
        operation: "Provenance.listCommitsInWindow",
        cwd: input.cwd,
        args: [
          "-c",
          "log.showSignature=false",
          "log",
          "--first-parent",
          "-n",
          "20",
          "--format=%H %ct %P",
          headSha,
        ],
      }).pipe(Effect.orElseSucceed(() => null));
      if (logResult && logResult.exitCode === 0) {
        const matched: CandidateCommit[] = [];
        for (const line of logResult.stdout.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed.length === 0) continue;
          const parts = trimmed.split(/\s+/);
          const sha = parts[0];
          const tsRaw = parts[1];
          if (!sha || !tsRaw || !/^[0-9a-f]{40}$/i.test(sha)) continue;
          const ts = Number.parseInt(tsRaw, 10);
          if (!Number.isFinite(ts)) continue;
          if (ts >= startSec && ts <= endSec) {
            matched.push({ sha: sha.toLowerCase(), parentCount: Math.max(0, parts.length - 2) });
          } else if (ts < startSec) {
            break;
          }
        }
        candidates.push(...matched.toReversed());
      }
    }

    if (candidates.length === 0 && !baselineMovedAway) {
      return { headMoved: false, authoredCommits: [], authoredPaths: null };
    }

    const authoredCommits: string[] = [];
    const authoredPaths = new Set<string>();
    if (candidates.length > 0) {
      // Only commits explicitly created in THIS checkout's HEAD reflog (excluding ref moves and
      // clean cherry-picks) count as authored here.
      const reflogResult = yield* runGit({
        operation: "Provenance.readHeadReflog",
        cwd: input.cwd,
        args: [
          "-c",
          "log.showSignature=false",
          "log",
          "--walk-reflogs",
          "-n",
          "100",
          "--format=%H %gs",
          "HEAD",
        ],
      }).pipe(Effect.orElseSucceed(() => null));

      const createdInThisCheckout = new Set<string>();
      if (reflogResult && reflogResult.exitCode === 0) {
        for (const line of reflogResult.stdout.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed.length === 0) continue;
          const spaceIdx = trimmed.indexOf(" ");
          const sha = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
          const subject = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1).trim();
          if (!/^[0-9a-f]{40}$/.test(sha)) continue;
          if (baselineStopShas.has(sha)) break;
          if (!REF_MOVE_REFLOG_SUBJECT.test(subject)) {
            createdInThisCheckout.add(sha);
          }
        }
      }

      for (const candidate of candidates) {
        if (!createdInThisCheckout.has(candidate.sha)) continue;
        const isMerge = candidate.parentCount >= 2;
        const paths = yield* listCommitAuthoredPaths({
          cwd: input.cwd,
          commitSha: candidate.sha,
          isMerge,
        });
        if (paths.size === 0) continue;
        authoredCommits.push(candidate.sha);
        for (const filePath of paths) {
          authoredPaths.add(filePath);
        }
      }
    }

    // Also include any uncommitted working-tree edits captured in the turn checkpoint above HEAD.
    const aboveHeadDiff = yield* runGit({
      operation: "Provenance.diffHeadToCheckpoint",
      cwd: input.cwd,
      args: [
        "-c",
        "diff.relative=false",
        "diff",
        "--name-only",
        "-z",
        "--no-renames",
        "--no-ext-diff",
        `${headSha}^{commit}`,
        `${input.checkpointRef}^{commit}`,
      ],
    }).pipe(Effect.orElseSucceed(() => null));
    if (aboveHeadDiff && aboveHeadDiff.exitCode === 0) {
      for (const filePath of parseNulPaths(aboveHeadDiff.stdout)) {
        authoredPaths.add(filePath);
      }
    }

    return { headMoved: true, authoredCommits, authoredPaths };
  },
);

/** Lists paths currently dirty (staged or unstaged) relative to `HEAD` using NUL-delimited output. */
export const listDirtyPathsRelativeToHead = Effect.fn("Provenance.listDirtyPathsRelativeToHead")(
  function* (cwd: string): Effect.fn.Return<ReadonlySet<string>, never, VcsProcess.VcsProcess> {
    const result = yield* runGit({
      operation: "Provenance.listDirtyPaths",
      cwd,
      args: ["-c", "diff.relative=false", "diff", "--name-only", "-z", "HEAD"],
    }).pipe(Effect.orElseSucceed(() => null));
    if (!result || result.exitCode !== 0) return new Set();
    return parseNulPaths(result.stdout);
  },
);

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

const resolvePostCommitHookTarget = Effect.fn("Provenance.resolvePostCommitHookTarget")(function* (
  cwd: string,
): Effect.fn.Return<
  {
    readonly hookPath: string;
    readonly isCustomHooksPath: boolean;
    readonly isTrackedHooksDir: boolean;
  },
  ProvenanceError,
  VcsProcess.VcsProcess | FileSystem.FileSystem | Path.Path
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repo = yield* resolveRepoContext(cwd, { includeBranch: false });
  if (repo === null) {
    return yield* new ProvenanceError({
      operation: "resolveHooksPath",
      detail: "Directory is not a Git repository.",
    });
  }

  const hooksPathConfig = yield* runGit({
    operation: "Provenance.readCoreHooksPath",
    cwd,
    args: ["config", "--get", "core.hooksPath"],
  }).pipe(Effect.orElseSucceed(() => null));
  const customHooksPath =
    hooksPathConfig && hooksPathConfig.exitCode === 0 && hooksPathConfig.stdout.trim().length > 0
      ? hooksPathConfig.stdout.trim()
      : null;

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
  const rawHooksDir = hooksPathResult.stdout.trim();
  const resolvedHooksDir = path.isAbsolute(rawHooksDir)
    ? rawHooksDir
    : path.resolve(repo.topLevel, rawHooksDir);
  const canonicalHooksDir = yield* fileSystem
    .realPath(resolvedHooksDir)
    .pipe(Effect.orElseSucceed(() => resolvedHooksDir));

  let isTrackedHooksDir = false;
  if (customHooksPath !== null) {
    const relFromTop = path.relative(repo.topLevel, canonicalHooksDir);
    const relFromGit = path.relative(repo.repoDir, canonicalHooksDir);
    const insideWorktree =
      relFromTop.length > 0 && !relFromTop.startsWith("..") && !path.isAbsolute(relFromTop);
    const insideGitDir =
      relFromGit === "" || (!relFromGit.startsWith("..") && !path.isAbsolute(relFromGit));
    if (insideWorktree && !insideGitDir) {
      isTrackedHooksDir = true;
    } else {
      const trackedCheck = yield* runGit({
        operation: "Provenance.checkTrackedHooksPath",
        cwd: repo.topLevel,
        args: ["ls-files", "--", customHooksPath],
      }).pipe(Effect.orElseSucceed(() => null));
      if (trackedCheck && trackedCheck.exitCode === 0 && trackedCheck.stdout.trim().length > 0) {
        isTrackedHooksDir = true;
      }
    }
  }

  return {
    hookPath: path.join(resolvedHooksDir, "post-commit"),
    isCustomHooksPath: customHooksPath !== null,
    isTrackedHooksDir,
  };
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
  const { hookPath } = yield* resolvePostCommitHookTarget(cwd);
  const existing = yield* fileSystem
    .readFileString(hookPath)
    .pipe(Effect.orElseSucceed(() => null));
  const installed = existing !== null && existing.includes(POST_COMMIT_HOOK_START_MARKER);
  return { hookPath, installed, action: "status" };
});

export const installPostCommitHook = Effect.fn("Provenance.installPostCommitHook")(function* (
  cwd: string,
  options?: PostCommitHookInstallOptions,
): Effect.fn.Return<
  PostCommitHookResult,
  ProvenanceError,
  VcsProcess.VcsProcess | FileSystem.FileSystem | Path.Path
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { hookPath, isTrackedHooksDir } = yield* resolvePostCommitHookTarget(cwd);

  if (isTrackedHooksDir && !options?.forceTrackedHooksPath) {
    return yield* new ProvenanceError({
      operation: "installPostCommitHook",
      detail: `Refusing to modify tracked core.hooksPath (${hookPath}) without explicit --force-tracked-hooks flag.`,
    });
  }

  yield* fileSystem.makeDirectory(path.dirname(hookPath), { recursive: true }).pipe(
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
  if (existing !== null && existing.trim().length > 0) {
    const firstLine = existing.split(/\r?\n/, 1)[0] ?? "";
    if (!SHELL_SHEBANG_REGEX.test(firstLine)) {
      return yield* new ProvenanceError({
        operation: "installPostCommitHook",
        detail: `Refusing to append shell snippet to non-shell post-commit hook (${firstLine || "missing shell shebang"}).`,
      });
    }
  }
  const hookBlock = buildPostCommitHookBlock(options);
  const nextContent =
    existing === null || existing.trim().length === 0
      ? `#!/bin/sh\n${hookBlock}\n`
      : `${existing.trimEnd()}\n\n${hookBlock}\n`;
  yield* fileSystem.writeFileString(hookPath, nextContent).pipe(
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
  const { hookPath } = yield* resolvePostCommitHookTarget(cwd);
  const existing = yield* fileSystem
    .readFileString(hookPath)
    .pipe(Effect.orElseSucceed(() => null));
  if (existing === null || !existing.includes(POST_COMMIT_HOOK_START_MARKER)) {
    return { hookPath, installed: false, action: "not_installed" };
  }
  const cleaned = stripHookBlock(existing).trim();
  if (cleaned.length === 0 || cleaned === "#!/bin/sh") {
    yield* fileSystem.remove(hookPath).pipe(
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
    yield* fileSystem.writeFileString(hookPath, `${cleaned}\n`).pipe(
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
