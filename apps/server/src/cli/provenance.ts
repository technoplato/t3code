import { PositiveInt, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  COMMIT_SHA_PATTERN,
  type MessageMoment,
  type Provenance,
  type ProvenanceLookupResult,
  type Span,
} from "@t3tools/contracts/provenance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import * as ServerConfig from "../config.ts";
import { resolveBaseDir } from "../os-jank.ts";
import Migration194Provenance from "../persistence/Migrations/194_Provenance.ts";
import Migration195Moment from "../persistence/Migrations/195_Moment.ts";
import { resolveCommitShaRef } from "../provenance/gitNotes.ts";
import * as ProvenanceService from "../provenance/ProvenanceService.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { baseDirFlag } from "./serverFlags.ts";

const NARROW_WIDTH = 80;
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const COMMIT_REF_PATTERN = /^(?:HEAD(?:[~^]\d*)*|[0-9a-f]{7,40})$/i;

export interface ParsedTarget {
  readonly kind: "commit" | "file";
  readonly value: string;
  readonly line?: number | undefined;
}

/**
 * Splits a CLI target such as `src/app.ts:42`, `HEAD`, or `abc1234` into a file+line or commit ref.
 * Note: Windows drive paths (`C:\foo.ts:12`) keep the drive colon intact.
 */
export function parseTargetSpec(
  raw: string,
  options?: { readonly forceFile?: boolean | undefined; readonly fileExists?: boolean | undefined },
): ParsedTarget {
  const trimmed = raw.trim();
  const colonMatch = /^(.+):(\d+)$/.exec(trimmed);
  if (colonMatch) {
    const filePart = colonMatch[1]!;
    const parsedLine = Number.parseInt(colonMatch[2]!, 10);
    if (filePart.length > 0 && Number.isInteger(parsedLine) && parsedLine >= 1) {
      return { kind: "file", value: filePart, line: parsedLine };
    }
  }
  if (!options?.forceFile && !options?.fileExists && COMMIT_REF_PATTERN.test(trimmed)) {
    return { kind: "commit", value: trimmed };
  }
  return { kind: "file", value: trimmed };
}

function wrapNarrow(text: string, width: number, indent: string): ReadonlyArray<string> {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length === 0) return [];
  const maxBody = Math.max(16, width - indent.length);
  const words = compact.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (current.length === 0) {
      current = word;
    } else if (current.length + 1 + word.length <= maxBody) {
      current = `${current} ${word}`;
    } else {
      lines.push(`${indent}${current}`);
      current = word;
    }
  }
  if (current.length > 0) {
    lines.push(`${indent}${current}`);
  }
  return lines;
}

function formatSpan(span: Span): string {
  if (span.startLine === 0) return `${span.path} (file)`;
  if (span.startLine === span.endLine) return `${span.path}:L${span.startLine}`;
  return `${span.path}:L${span.startLine}-L${span.endLine}`;
}

function formatMomentTime(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(whole / 3600);
  const mins = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

/**
 * Formats provenance results for narrow terminals (`<= 80` cols) while keeping URLs unbroken
 * on their own lines so terminals keep them 1-click clickable.
 */
export function formatProvenanceNarrow(result: ProvenanceLookupResult, header: string): string {
  const lines: string[] = [];
  const heading = header.length <= NARROW_WIDTH ? header : `${header.slice(0, NARROW_WIDTH - 1)}…`;
  lines.push(heading);
  lines.push("-".repeat(Math.min(NARROW_WIDTH, Math.max(24, heading.length))));

  if (result.entries.length === 0) {
    lines.push("No provenance records found.");
    return lines.join("\n");
  }

  for (const [index, entry] of result.entries.entries()) {
    if (index > 0) lines.push("");
    lines.push(...formatEntryLines(entry));
  }
  return lines.join("\n");
}

function formatEntryLines(entry: Provenance): ReadonlyArray<string> {
  const lines: string[] = [];
  const tag =
    entry.kind === "commit"
      ? `commit ${entry.commitSha.slice(0, 7)}`
      : entry.commitSha
        ? `turn -> ${entry.commitSha.slice(0, 7)}`
        : "uncommitted turn";
  const modelPart = entry.model ? ` · ${entry.model}` : "";
  const timePart = entry.recordedAt.slice(0, 19).replace("T", " ");
  const headerLine = `[${tag}] ${timePart}${modelPart}`;
  lines.push(
    headerLine.length <= NARROW_WIDTH ? headerLine : `${headerLine.slice(0, NARROW_WIDTH - 1)}…`,
  );

  if (entry.kind === "commit" && entry.commitSubject && entry.commitSubject.trim().length > 0) {
    lines.push(...wrapNarrow(entry.commitSubject, NARROW_WIDTH, "  "));
  }

  if (entry.fileRanges.length > 0) {
    const shown = entry.fileRanges.slice(0, 5).map(formatSpan);
    const extra = entry.fileRanges.length > 5 ? ` (+${entry.fileRanges.length - 5} more)` : "";
    lines.push(...wrapNarrow(`Files: ${shown.join(", ")}${extra}`, NARROW_WIDTH, "  "));
  }

  if (entry.ancestorChain.length > 0) {
    const chain = entry.ancestorChain.map((node) => `${node.role}:${node.title}`).join(" -> ");
    lines.push(...wrapNarrow(`Lineage: ${chain}`, NARROW_WIDTH, "  "));
  }

  lines.push("  Thread:");
  lines.push(`    ${entry.rootThreadLink}`);
  if (entry.threadId !== entry.rootThreadId) {
    lines.push(`    ${entry.threadLink}`);
  }

  const promptText = entry.prompts[0]?.text ?? entry.promptText;
  if (promptText && promptText.trim().length > 0) {
    lines.push("  Prompt:");
    lines.push(...wrapNarrow(`"${promptText}"`, NARROW_WIDTH, "    "));
  }

  if (entry.tandemMoments.length > 0) {
    lines.push("  Tandem:");
    for (const moment of entry.tandemMoments.slice(0, 3)) {
      const label = moment.title
        ? `${moment.title} @ ${formatMomentTime(moment.timestampSec)}`
        : `@ ${formatMomentTime(moment.timestampSec)}`;
      lines.push(...wrapNarrow(label, NARROW_WIDTH, "    "));
      if (moment.excerpt.trim().length > 0) {
        lines.push(...wrapNarrow(`"${moment.excerpt}"`, NARROW_WIDTH, "      "));
      }
      lines.push(`      ${moment.url}`);
    }
  }

  return lines;
}

const resolveNearestExistingDir = Effect.fnUntraced(function* (candidatePath: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let current = path.resolve(candidatePath);
  for (let step = 0; step < 32; step += 1) {
    const stat = yield* fileSystem.stat(current).pipe(Effect.orElseSucceed(() => null));
    if (stat !== null) {
      return stat.type === "Directory" ? current : path.dirname(current);
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
});

const resolveHookCliPath = Effect.fnUntraced(function* () {
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const explicit = env.T3CODE_CLI_PATH?.trim();
  if (explicit && explicit.length > 0) return explicit;
  const execPath = process.execPath;
  const execName = path.basename(execPath).toLowerCase();
  // When running as a standalone compiled `t3` binary, use its exact path instead of bare `t3`.
  if (
    execPath.length > 0 &&
    !execName.startsWith("node") &&
    !execName.startsWith("bun") &&
    !execName.startsWith("deno") &&
    !execName.startsWith("electron")
  ) {
    return execPath;
  }
  return "t3";
});

const makeProvenanceCliLayer = Effect.fn("cli.provenance.layer")(function* (options: {
  readonly baseDir: Option.Option<string>;
  readonly readonly: boolean;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const envHome = yield* Config.String("T3CODE_HOME").pipe(Config.option);
  const resolvedBaseDir = yield* resolveBaseDir(
    Option.getOrUndefined(Option.orElse(options.baseDir, () => envHome)),
  );
  const derivedPaths = yield* ServerConfig.deriveServerPaths(resolvedBaseDir, undefined);
  const dbExists = yield* fileSystem
    .exists(derivedPaths.dbPath)
    .pipe(Effect.orElseSucceed(() => false));

  if (!options.readonly && !dbExists) {
    yield* fileSystem.makeDirectory(derivedPaths.stateDir, { recursive: true }).pipe(Effect.ignore);
  }

  const sqliteLayer =
    dbExists || !options.readonly
      ? NodeSqliteClient.layer({
          filename: derivedPaths.dbPath,
          ...(options.readonly ? { readonly: true } : {}),
        })
      : NodeSqliteClient.layer({ filename: ":memory:" });

  const preparedSqliteLayer =
    !options.readonly || !dbExists
      ? Layer.effectDiscard(
          Migration194Provenance.pipe(Effect.andThen(Migration195Moment), Effect.ignore),
        ).pipe(Layer.provideMerge(sqliteLayer))
      : sqliteLayer;

  return {
    resolvedBaseDir,
    layer: ProvenanceService.layer.pipe(
      Layer.provide(preparedSqliteLayer),
      Layer.provide(VcsProcess.layer),
    ),
  };
});

const cwdFlag = Flag.String("cwd").pipe(
  Flag.withDescription("Working directory of the Git repository (defaults to current directory)."),
  Flag.optional,
);
const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Print structured JSON output."),
  Flag.withDefault(false),
);
const limitFlag = Flag.Int("limit").pipe(
  Flag.withSchema(PositiveInt),
  Flag.withDescription("Maximum number of provenance entries to return."),
  Flag.withDefault(10),
);
const lineFlag = Flag.Int("line").pipe(
  Flag.withSchema(PositiveInt),
  Flag.withDescription("1-based line number inside the target file."),
  Flag.optional,
);

const runLookup = Effect.fn("cli.provenance.lookup")(function* (input: {
  readonly target: Option.Option<string>;
  readonly cwd: Option.Option<string>;
  readonly baseDir: Option.Option<string>;
  readonly line: Option.Option<number>;
  readonly limit: number;
  readonly json: boolean;
  readonly forceFile?: boolean | undefined;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processCwd = yield* HostProcess.WorkingDirectory;
  const explicitCwd = Option.getOrUndefined(input.cwd);
  let cwd = explicitCwd ?? processCwd;

  const rawTarget = Option.getOrUndefined(input.target);
  let relativePath: string | undefined;
  let commitSha: string | undefined;
  let line = Option.getOrUndefined(input.line);
  let header = `Provenance (${cwd})`;

  if (rawTarget !== undefined && rawTarget.trim().length > 0) {
    const preParsed = parseTargetSpec(rawTarget, { forceFile: input.forceFile });
    const probePath =
      preParsed.kind === "file"
        ? path.isAbsolute(preParsed.value)
          ? preParsed.value
          : path.resolve(cwd, preParsed.value)
        : path.isAbsolute(rawTarget)
          ? rawTarget
          : path.resolve(cwd, rawTarget);
    const fileExists = yield* fileSystem.exists(probePath).pipe(Effect.orElseSucceed(() => false));
    const parsed = parseTargetSpec(rawTarget, {
      forceFile: input.forceFile,
      fileExists,
    });
    if (parsed.kind === "commit") {
      commitSha = parsed.value;
      header = `Provenance for commit ${parsed.value}`;
    } else {
      const targetAbsolute = path.isAbsolute(parsed.value)
        ? parsed.value
        : path.resolve(cwd, parsed.value);
      // When `--cwd` was omitted, resolve the target repository from the passed file path itself
      // so `t3 blame /other/repo/file.ts:10` works cleanly from any shell directory.
      if (explicitCwd === undefined) {
        const targetDir = yield* resolveNearestExistingDir(targetAbsolute);
        if (targetDir !== null) {
          cwd = targetDir;
        }
      }
      relativePath = targetAbsolute;
      line = line ?? parsed.line;
      header =
        line !== undefined
          ? `Provenance for ${parsed.value}:${line}`
          : `Provenance for ${parsed.value}`;
    }
  }

  // Resolve symbolic Git refs (such as `HEAD` or `HEAD~1`) to their 40-char SHA before calling
  // the strictly hex-validated `ProvenanceService.lookup` boundary.
  if (commitSha !== undefined && !COMMIT_SHA_PATTERN.test(commitSha)) {
    const resolvedSha = yield* resolveCommitShaRef({ cwd, ref: commitSha }).pipe(
      Effect.provide(VcsProcess.layer),
      Effect.orElseSucceed(() => null),
    );
    if (resolvedSha === null) {
      const empty: ProvenanceLookupResult = {
        schemaVersion: 1,
        entries: [],
        source: "empty",
      };
      if (input.json) {
        yield* Console.log(encodeJson(empty));
      } else {
        yield* Console.log(formatProvenanceNarrow(empty, header));
      }
      return;
    }
    commitSha = resolvedSha;
  }

  const { layer: serviceLayer } = yield* makeProvenanceCliLayer({
    baseDir: input.baseDir,
    readonly: true,
  });

  const result = yield* ProvenanceService.ProvenanceService.pipe(
    Effect.flatMap((service) =>
      service.lookup({
        cwd,
        ...(relativePath === undefined ? {} : { relativePath }),
        ...(commitSha === undefined ? {} : { commitSha }),
        ...(line === undefined ? {} : { line }),
        limit: Math.min(100, input.limit),
      }),
    ),
    Effect.provide(serviceLayer),
  );

  if (input.json) {
    yield* Console.log(encodeJson(result));
  } else {
    yield* Console.log(formatProvenanceNarrow(result, header));
  }
});

const bindCommitCommand = Command.make("bind-commit", {
  commit: Argument.String("commit").pipe(
    Argument.withDescription("Commit SHA or Git ref (such as HEAD) to bind."),
    Argument.withDefault("HEAD"),
  ),
  cwd: cwdFlag,
  baseDir: baseDirFlag,
  threadId: Flag.String("thread-id").pipe(
    Flag.withSchema(ThreadId),
    Flag.withDescription("Optional T3 thread id to attribute if no uncommitted turn matched."),
    Flag.optional,
  ),
  quiet: Flag.Boolean("quiet").pipe(
    Flag.withDescription("Suppress non-error output (used by git hooks)."),
    Flag.withDefault(false),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Bind uncommitted T3 turn provenance to a commit and attach a local Git Note.",
  ),
  Command.withHandler(
    Effect.fn("cli.provenance.bindCommit")(function* (flags) {
      const processCwd = yield* HostProcess.WorkingDirectory;
      const cwd = Option.getOrElse(flags.cwd, () => processCwd);
      const { layer: serviceLayer } = yield* makeProvenanceCliLayer({
        baseDir: flags.baseDir,
        readonly: false,
      });
      const result = yield* ProvenanceService.ProvenanceService.pipe(
        Effect.flatMap((service) =>
          service.bindCommit({
            cwd,
            commitSha: flags.commit,
            ...(Option.isSome(flags.threadId) ? { threadId: flags.threadId.value } : {}),
          }),
        ),
        Effect.provide(serviceLayer),
      );
      if (flags.quiet) return;
      if (flags.json) {
        yield* Console.log(encodeJson(result));
        return;
      }
      if (!result.bound || !result.commitSha) {
        yield* Console.log("No matching T3 provenance found to bind.");
        return;
      }
      const shortSha = result.commitSha.slice(0, 7);
      const notePart = result.noteWritten
        ? `git note attached (${result.notesPrivacyMode ?? "local"})`
        : "git note skipped";
      yield* Console.log(
        `Bound commit ${shortSha} (${result.boundTurnCount} turn(s), ${notePart}).`,
      );
    }),
  ),
);

const installHookCommand = Command.make("install-hook", {
  cwd: cwdFlag,
  baseDir: baseDirFlag,
  status: Flag.Boolean("status").pipe(
    Flag.withDescription("Check whether the post-commit hook is installed."),
    Flag.withDefault(false),
  ),
  uninstall: Flag.Boolean("uninstall").pipe(
    Flag.withDescription("Remove the T3 provenance block from the post-commit hook."),
    Flag.withDefault(false),
  ),
  forceTrackedHooks: Flag.Boolean("force-tracked-hooks").pipe(
    Flag.withDescription("Allow installing into a repository-tracked core.hooksPath directory."),
    Flag.withDefault(false),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Install, inspect, or remove the lightweight post-commit provenance hook.",
  ),
  Command.withHandler(
    Effect.fn("cli.provenance.installHook")(function* (flags) {
      const processCwd = yield* HostProcess.WorkingDirectory;
      const cwd = Option.getOrElse(flags.cwd, () => processCwd);
      const cliPath = yield* resolveHookCliPath();
      const envHome = yield* Config.String("T3CODE_HOME").pipe(Config.option);
      const explicitBaseDir = Option.getOrUndefined(Option.orElse(flags.baseDir, () => envHome));
      const { layer: serviceLayer } = yield* makeProvenanceCliLayer({
        baseDir: flags.baseDir,
        readonly: true,
      });
      const result = yield* ProvenanceService.ProvenanceService.pipe(
        Effect.flatMap((service) =>
          flags.status
            ? service.hookStatus(cwd)
            : flags.uninstall
              ? service.uninstallHook(cwd)
              : service.installHook(cwd, {
                  cliPath,
                  baseDir: explicitBaseDir,
                  forceTrackedHooksPath: flags.forceTrackedHooks,
                }),
        ),
        Effect.provide(serviceLayer),
      );
      if (flags.json) {
        yield* Console.log(encodeJson(result));
        return;
      }
      yield* Console.log(
        `${result.action}: ${result.hookPath} (installed=${String(result.installed)})`,
      );
    }),
  ),
);

function formatMessageMomentsNarrow(moments: ReadonlyArray<MessageMoment>, header: string): string {
  const lines: string[] = [];
  const heading = header.length <= NARROW_WIDTH ? header : `${header.slice(0, NARROW_WIDTH - 1)}…`;
  lines.push(heading);
  lines.push("-".repeat(Math.min(NARROW_WIDTH, Math.max(24, heading.length))));

  if (moments.length === 0) {
    lines.push("No Tandem moments recorded.");
    return lines.join("\n");
  }

  for (const moment of moments) {
    const recPart = moment.recordingNumber !== null ? `R${moment.recordingNumber}` : null;
    const segPart = moment.segmentNumber !== null ? `#${moment.segmentNumber}` : null;
    const primary = [recPart, segPart].filter(Boolean).join(" ");
    const devicePart = moment.device?.trim() || null;
    const label = [primary || null, devicePart].filter(Boolean).join(" · ") || moment.recordingId;
    const timePart =
      moment.offsetSeconds !== null ? ` @ ${formatMomentTime(moment.offsetSeconds)}` : "";
    lines.push(
      ...wrapNarrow(`[${moment.kind}] ${label}${timePart} (${moment.status})`, NARROW_WIDTH, ""),
    );
    lines.push(`  ${moment.url}`);
  }
  return lines.join("\n");
}

const messageMomentsCommand = Command.make("message", {
  messageId: Argument.String("message-id").pipe(
    Argument.withDescription("Message or turn-item ID to inspect captured Tandem moments for."),
  ),
  threadId: Flag.String("thread-id").pipe(
    Flag.withSchema(ThreadId),
    Flag.withDescription("Optional thread ID to narrow the lookup."),
    Flag.optional,
  ),
  baseDir: baseDirFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Show ongoing Tandem recording deep links recorded for a message."),
  Command.withHandler(
    Effect.fn("cli.provenance.message")(function* (flags) {
      const { layer: serviceLayer } = yield* makeProvenanceCliLayer({
        baseDir: flags.baseDir,
        readonly: true,
      });
      const moments = yield* ProvenanceService.ProvenanceService.pipe(
        Effect.flatMap((service) =>
          Option.isSome(flags.threadId)
            ? service
                .messageMoments({
                  threadId: flags.threadId.value,
                  messageIds: [flags.messageId],
                })
                .pipe(Effect.map((result) => result.moments))
            : service.momentsForMessage(flags.messageId),
        ),
        Effect.provide(serviceLayer),
      );
      if (flags.json) {
        yield* Console.log(encodeJson({ schemaVersion: 1, moments }));
        return;
      }
      const formatted = formatMessageMomentsNarrow(
        moments,
        `Tandem moments for ${flags.messageId}`,
      );
      yield* Console.log(formatted);
    }),
  ),
);

export const provenanceCommand = Command.make("provenance", {
  target: Argument.String("target").pipe(
    Argument.withDescription("File path (optional :line) or commit SHA/ref to inspect."),
    Argument.optional,
  ),
  cwd: cwdFlag,
  baseDir: baseDirFlag,
  line: lineFlag,
  limit: limitFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Inspect code-to-T3-to-Tandem provenance for a file, line, or commit."),
  Command.withHandler((flags) => runLookup(flags)),
  Command.withSubcommands([bindCommitCommand, installHookCommand, messageMomentsCommand]),
);

export const blameCommand = Command.make("blame", {
  target: Argument.String("file").pipe(
    Argument.withDescription("File path or file:line to inspect provenance for."),
  ),
  cwd: cwdFlag,
  baseDir: baseDirFlag,
  line: lineFlag,
  limit: limitFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Show T3 thread and Tandem recording provenance for a file or line."),
  Command.withHandler((flags) =>
    runLookup({
      ...flags,
      target: Option.some(flags.target),
      forceFile: true,
    }),
  ),
);
