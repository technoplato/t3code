import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { decodeJsonResult } from "@t3tools/shared/schemaJson";
import { IssueTrackerError } from "@t3tools/source-control-core/server/IssueTracker";
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";

import { PISSPOUR_KIND } from "../shared/issueUrl.ts";

const DEFAULT_TIMEOUT_MS = 15_000;
const VERSION_TIMEOUT_MS = 5_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const CLI_CONCURRENCY = { key: "pisspour-issues-cli", limit: 4 } as const;

export const PisspourProductSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
});

export const PisspourWorkLogEntrySchema = Schema.Struct({
  id: Schema.String,
  agentId: Schema.optional(Schema.NullOr(Schema.String)),
  commitSha: Schema.optional(Schema.NullOr(Schema.String)),
  occurredAtMs: Schema.Number,
  state: Schema.optional(Schema.NullOr(Schema.String)),
  summary: Schema.optional(Schema.NullOr(Schema.String)),
});
export type PisspourWorkLogEntry = typeof PisspourWorkLogEntrySchema.Type;

export const PisspourIssueSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  priority: Schema.optional(Schema.NullOr(Schema.String)),
  issueType: Schema.optional(Schema.NullOr(Schema.String)),
  area: Schema.optional(Schema.NullOr(Schema.String)),
  claimantId: Schema.optional(Schema.NullOr(Schema.String)),
  product: Schema.optional(Schema.NullOr(PisspourProductSchema)),
  details: Schema.optional(Schema.NullOr(Schema.String)),
  viewerURL: Schema.optional(Schema.NullOr(Schema.String)),
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number,
  workLog: Schema.optional(Schema.Array(PisspourWorkLogEntrySchema)),
});
export type PisspourIssue = typeof PisspourIssueSchema.Type;

const PisspourIssueListSchema = Schema.Array(PisspourIssueSchema);

const decodeIssue = decodeJsonResult(PisspourIssueSchema);
const decodeIssueList = decodeJsonResult(PisspourIssueListSchema);

/**
 * Resolves the local `issues` CLI binary: checks `PATH` first, then falls back to
 * `~/.local/bin/issues` because macOS GUI/Electron/launchd environments frequently omit
 * `~/.local/bin` from `PATH`. Returns `"issues"` if neither exists so spawning surfaces a typed
 * `missing-tool` error.
 */
export const resolveIssuesBinary = Effect.fn("PisspourCli.resolveIssuesBinary")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const homeDir = yield* HostProcess.HomeDirectory;

  const isFile = (candidate: string) =>
    fileSystem.stat(candidate).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );

  const binaryNames = platform === "win32" ? ["issues.exe", "issues.cmd", "issues"] : ["issues"];
  const delimiter = platform === "win32" ? ";" : ":";
  const pathValue = env.PATH ?? env.Path ?? "";
  const pathDirs = pathValue
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  for (const dir of pathDirs) {
    for (const name of binaryNames) {
      const candidate = path.join(dir, name);
      if (yield* isFile(candidate)) return candidate;
    }
  }

  for (const name of binaryNames) {
    const fallback = path.join(homeDir, ".local", "bin", name);
    if (yield* isFile(fallback)) return fallback;
  }

  return "issues";
});

export class PisspourCli extends Context.Service<
  PisspourCli,
  {
    readonly version: () => Effect.Effect<string, IssueTrackerError>;
    readonly showIssue: (
      id: string,
      cwd: string,
    ) => Effect.Effect<PisspourIssue, IssueTrackerError>;
    readonly listIssues: (input: {
      readonly cwd: string;
      readonly product?: string | undefined;
      readonly query?: string | undefined;
      readonly limit?: number | undefined;
    }) => Effect.Effect<ReadonlyArray<PisspourIssue>, IssueTrackerError>;
  }
>()("@t3tools/issue-tracker-pisspour/server/PisspourCli") {}

export const make: Effect.Effect<
  PisspourCli["Service"],
  never,
  SourceControlHost.SourceControlHost | FileSystem.FileSystem | Path.Path
> = Effect.gen(function* () {
  const { process } = yield* SourceControlHost.SourceControlHost;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;

  const runCli = Effect.fn("PisspourCli.runCli")(function* (input: {
    readonly operation: string;
    readonly args: ReadonlyArray<string>;
    readonly cwd: string;
    readonly timeoutMs?: number;
  }) {
    const command = yield* resolveIssuesBinary().pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    const result = yield* process
      .run({
        operation: `PisspourCli.${input.operation}`,
        command,
        args: input.args,
        cwd: input.cwd,
        allowNonZeroExit: true,
        timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxOutputBytes: MAX_OUTPUT_BYTES,
        outputMode: "error",
        concurrency: CLI_CONCURRENCY,
      })
      .pipe(
        Effect.mapError((cause) => {
          if (cause._tag === "VcsProcessSpawnError") {
            return new IssueTrackerError({
              tracker: PISSPOUR_KIND,
              operation: input.operation,
              reason: "missing-tool",
              detail: "The `issues` CLI is not installed on this machine.",
              cause,
            });
          }
          if (cause._tag === "VcsProcessTimeoutError") {
            return new IssueTrackerError({
              tracker: PISSPOUR_KIND,
              operation: input.operation,
              reason: "failed",
              detail: "The `issues` CLI timed out.",
              cause,
            });
          }
          if (cause._tag === "VcsProcessOutputLimitError") {
            return new IssueTrackerError({
              tracker: PISSPOUR_KIND,
              operation: input.operation,
              reason: "failed",
              detail: "The `issues` CLI output exceeded the size limit.",
              cause,
            });
          }
          return new IssueTrackerError({
            tracker: PISSPOUR_KIND,
            operation: input.operation,
            reason: "failed",
            detail: "The `issues` CLI command failed.",
            cause,
          });
        }),
      );

    const exitCode = Number(result.exitCode);
    if (exitCode !== 0) {
      if (exitCode === 3 || /does not exist/i.test(result.stderr)) {
        return yield* new IssueTrackerError({
          tracker: PISSPOUR_KIND,
          operation: input.operation,
          reason: "not-found",
          detail: "Pisspour has no issue by that number.",
        });
      }
      return yield* new IssueTrackerError({
        tracker: PISSPOUR_KIND,
        operation: input.operation,
        reason: "failed",
        detail: `The \`issues\` CLI exited with code ${exitCode}.`,
      });
    }
    return result.stdout;
  });

  const version: PisspourCli["Service"]["version"] = Effect.fn("PisspourCli.version")(function* () {
    const stdout = yield* runCli({
      operation: "version",
      args: ["version"],
      cwd: homeDir,
      timeoutMs: VERSION_TIMEOUT_MS,
    });
    return stdout.trim();
  });

  const showIssue: PisspourCli["Service"]["showIssue"] = Effect.fn("PisspourCli.showIssue")(
    function* (id, cwd) {
      const stdout = yield* runCli({
        operation: "getIssue",
        args: ["show", id, "--json", "--stored"],
        cwd,
      });
      const decoded = decodeIssue(stdout);
      if (Result.isFailure(decoded)) {
        return yield* new IssueTrackerError({
          tracker: PISSPOUR_KIND,
          operation: "getIssue",
          reason: "failed",
          detail: "The `issues` CLI returned invalid issue JSON.",
          cause: decoded.failure,
        });
      }
      return decoded.success;
    },
  );

  const listIssues: PisspourCli["Service"]["listIssues"] = Effect.fn("PisspourCli.listIssues")(
    function* (input) {
      const args = ["list", "--json", "--brief"];
      if (input.product !== undefined && input.product !== "issues") {
        args.push(`--product=${input.product}`);
      }
      if (input.query !== undefined && input.query.trim().length > 0) {
        args.push(`--search=${input.query.trim()}`);
      }
      if (input.limit !== undefined) {
        args.push(`--limit=${input.limit}`);
      }
      const stdout = yield* runCli({
        operation: "listIssues",
        args,
        cwd: input.cwd,
      });
      const decoded = decodeIssueList(stdout);
      if (Result.isFailure(decoded)) {
        return yield* new IssueTrackerError({
          tracker: PISSPOUR_KIND,
          operation: "listIssues",
          reason: "failed",
          detail: "The `issues` CLI returned invalid issue list JSON.",
          cause: decoded.failure,
        });
      }
      return decoded.success;
    },
  );

  return PisspourCli.of({ version, showIssue, listIssues });
});
