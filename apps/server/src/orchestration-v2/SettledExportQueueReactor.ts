import { ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  isDelegatedAppThread,
  isListedThreadLineage,
  isMovedThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ByteSize from "effect/ByteSize";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

export const SETTLED_EXPORT_QUEUE_FILE_NAME = "settled-export-queue.jsonl";

const EXPORT_EXCLUDE_CONFIG_RELATIVE_SEGMENTS = [
  ".config",
  "tandem-code",
  "export-exclude.json",
] as const;

const QUEUE_FILE_MODE = 0o600;
const QUEUE_DIR_MODE = 0o700;
const DEFAULT_MAX_QUEUE_BYTES = 16 * 1024 * 1024;
const MAX_EXCLUDE_CONFIG_BYTES = 512 * 1024;
const MAX_SEEN_KEYS = 4_096;
const DEV_REPLAY_INSTANCE_ID = "devReplay";
const NEWLINE_BYTE = 0x0a;
const UNEXPANDED_ENV_VAR_PATTERN = /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/u;
const SUSPECT_COMMA_SEPARATED_WORKSPACE_PATTERN = /,\s*(?:\/|~)/u;

const IMPORTED_EVENT_ID_PREFIXES = [
  "migration:v1:",
  "thread-import:v1:",
  "agent-session-import:v2:",
] as const;

const SettledExportQueueEventName = Schema.Literals(["run.completed", "thread.settled"]);
export type SettledExportQueueEventName = typeof SettledExportQueueEventName.Type;

export const SettledExportQueueEntry = Schema.Struct({
  threadId: ThreadId,
  updatedAtMs: Schema.Number,
  event: SettledExportQueueEventName,
});
export type SettledExportQueueEntry = typeof SettledExportQueueEntry.Type;

const encodeQueueEntry = Schema.encodeEffect(Schema.fromJsonString(SettledExportQueueEntry));

const SettledExportExcludeConfigFile = Schema.Struct({
  schemaVersion: Schema.optional(Schema.Literal(1)),
  enabled: Schema.optional(Schema.Boolean),
  allowUnfilteredExport: Schema.optional(Schema.Boolean),
  excludedProjectIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  excludedWorkspacePaths: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  excludedPatterns: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type SettledExportExcludeConfigFile = typeof SettledExportExcludeConfigFile.Type;

const decodeExcludeConfigFile = Schema.decodeUnknownEffect(
  Schema.fromJsonString(SettledExportExcludeConfigFile),
  { onExcessProperty: "error" },
);

const decodeWorkspacePathJsonArray = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(TrimmedNonEmptyString)),
);

export interface SettledExportQueueOptions {
  readonly enabled?: boolean | undefined;
  readonly allowUnfilteredExport?: boolean | undefined;
  readonly queueFilePath?: string | undefined;
  readonly excludeConfigPath?: string | undefined;
  readonly excludedProjectIds?: ReadonlyArray<string> | undefined;
  readonly excludedWorkspacePaths?: ReadonlyArray<string> | undefined;
  readonly excludedPatterns?: ReadonlyArray<string> | undefined;
  readonly maxQueueBytes?: number | undefined;
}

interface ExportTrigger {
  readonly eventName: SettledExportQueueEventName;
  readonly threadId: ThreadId;
  readonly updatedAtMs: number;
  readonly dedupeKey: string;
}

interface ParsedExcludeRules {
  readonly enabled: boolean;
  readonly allowUnfilteredExport: boolean;
  readonly excludedProjectIds: ReadonlyArray<string>;
  readonly excludedWorkspacePaths: ReadonlyArray<string>;
  readonly excludedPatterns: ReadonlyArray<string>;
}

interface CompiledExclusionPolicy {
  readonly excludedProjectIds: ReadonlySet<string>;
  readonly excludedWorkspacePaths: ReadonlyArray<string>;
  readonly excludedPatterns: ReadonlyArray<string>;
}

type ExclusionPolicyResolution =
  | { readonly _tag: "disabled" }
  | { readonly _tag: "fail_closed"; readonly reason: string }
  | { readonly _tag: "ready"; readonly policy: CompiledExclusionPolicy };

function normalizeUnicode(value: string): string {
  return value.normalize("NFC");
}

function normalizeCaseFolded(value: string): string {
  return normalizeUnicode(value).trim().toLowerCase();
}

function isImportedEventId(eventId: string): boolean {
  return IMPORTED_EVENT_ID_PREFIXES.some((prefix) => eventId.startsWith(prefix));
}

function extractExportTrigger(event: OrchestrationV2DomainEvent): ExportTrigger | null {
  if (event.cleanup === true || isImportedEventId(event.id)) {
    return null;
  }

  if (event.type === "run.updated") {
    if (event.payload.status !== "completed") return null;
    if (event.payload.providerInstanceId === DEV_REPLAY_INSTANCE_ID) return null;
    const updatedAtMs = DateTime.toEpochMillis(event.payload.completedAt ?? event.occurredAt);
    return {
      eventName: "run.completed",
      threadId: event.threadId,
      updatedAtMs,
      dedupeKey: `run.completed:${event.payload.id}`,
    };
  }

  if (event.type === "thread.settled") {
    const updatedAtMs = DateTime.toEpochMillis(event.payload.updatedAt);
    return {
      eventName: "thread.settled",
      threadId: event.threadId,
      updatedAtMs,
      dedupeKey: `thread.settled:${event.threadId}:${String(updatedAtMs)}`,
    };
  }

  return null;
}

function parseEnvList(raw: string | undefined): ReadonlyArray<string> {
  if (raw === undefined) return [];
  return raw
    .split(/[,\r\n]+/u)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function parseOptionalEnvBoolean(
  raw: string | undefined,
): "unset" | "enabled" | "disabled" | "invalid" {
  if (raw === undefined) return "unset";
  const normalized = raw.trim().toLowerCase();
  if (normalized.length === 0) return "unset";
  if (normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on") {
    return "enabled";
  }
  if (normalized === "false" || normalized === "0" || normalized === "no" || normalized === "off") {
    return "disabled";
  }
  return "invalid";
}

function expandHomeAndValidateAbsolutePath(
  rawPath: string,
  homeDirectory: string,
  path: Path.Path,
): string | null {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) return null;
  if (UNEXPANDED_ENV_VAR_PATTERN.test(trimmed) || trimmed.includes("*")) return null;

  let expanded = trimmed;
  if (trimmed === "~" || trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    const trimmedHome = homeDirectory.trim();
    if (trimmedHome.length === 0 || !path.isAbsolute(trimmedHome)) return null;
    expanded = trimmed === "~" ? trimmedHome : path.join(trimmedHome, trimmed.slice(2));
  }

  if (!path.isAbsolute(expanded)) return null;
  return path.resolve(expanded);
}

function normalizeResolvedPathForPrefixMatch(
  resolvedPath: string,
  caseInsensitive: boolean,
): string {
  const normalized = normalizeUnicode(resolvedPath).replaceAll("\\", "/");
  const stripped = normalized.length > 1 ? normalized.replace(/\/+$/u, "") : normalized;
  return caseInsensitive ? stripped.toLowerCase() : stripped;
}

function isSameOrChildPath(candidate: string, excludedPrefix: string): boolean {
  if (excludedPrefix === "/") return candidate.startsWith("/");
  return candidate === excludedPrefix || candidate.startsWith(`${excludedPrefix}/`);
}

function isEligibleThread(thread: OrchestrationV2AppThread): boolean {
  if (thread.deletedAt !== null) return false;
  if (thread.historyOrigin === "v1_import" || isMovedThreadId(thread.id)) return false;
  if (thread.providerInstanceId === DEV_REPLAY_INSTANCE_ID) return false;
  if (!isListedThreadLineage(thread.lineage) || isDelegatedAppThread(thread)) return false;
  return true;
}

function collectPatternCandidateStrings(
  thread: OrchestrationV2AppThread,
  project: ProjectStore.ProjectRow,
  resolvedWorkspacePaths: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const values: Array<string> = [
    thread.projectId,
    project.projectId,
    project.title,
    project.workspaceRoot,
    thread.title,
    ...resolvedWorkspacePaths,
  ];
  if (thread.worktreePath !== null) values.push(thread.worktreePath);
  if (thread.branch !== null) values.push(thread.branch);
  if (thread.linkedPullRequest != null) {
    values.push(thread.linkedPullRequest.url, thread.linkedPullRequest.repository);
  }
  if (thread.branchPullRequest != null) {
    values.push(thread.branchPullRequest.url, thread.branchPullRequest.repository);
  }
  if (thread.pullRequests !== undefined) {
    for (const pr of thread.pullRequests) {
      values.push(pr.url, pr.repository, pr.host);
      if (pr.repositoryWebUrl !== undefined) values.push(pr.repositoryWebUrl);
    }
  }
  if (thread.issues !== undefined) {
    for (const issue of thread.issues) {
      values.push(issue.url, issue.title, issue.displayKey, issue.host);
    }
  }
  if (thread.group != null) values.push(thread.group.name);
  if (thread.tags !== undefined) {
    for (const tag of thread.tags) values.push(tag);
  }
  if (thread.launchedFrom?.title !== undefined) values.push(thread.launchedFrom.title);
  for (const folder of project.trackedFolders) {
    values.push(folder.path, folder.name);
  }
  return values;
}

/**
 * Post-commit reactor subscribing to `OrchestratorV2.streamReactorEvents("lifecycle")` that
 * appends non-client `run.completed` and `thread.settled` notifications to
 * `<stateDir>/settled-export-queue.jsonl` (`0600`) with fail-closed runtime client-workspace
 * exclusion and zero added latency on orchestration delivery.
 */
export class SettledExportQueueReactor extends Context.Service<
  SettledExportQueueReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handleEvent: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/SettledExportQueueReactor") {}

const make = Effect.fn("SettledExportQueueReactor.make")(function* (
  options: SettledExportQueueOptions = {},
) {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const env = yield* HostProcess.Environment;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;

  const isWindowsPlatform = platform === "win32";
  const caseInsensitivePaths = platform === "darwin" || isWindowsPlatform;
  const trimmedHome = homeDirectory.trim();
  const hasValidHome = trimmedHome.length > 0 && path.isAbsolute(trimmedHome);

  const queueFilePath =
    options.queueFilePath !== undefined
      ? (expandHomeAndValidateAbsolutePath(options.queueFilePath, trimmedHome, path) ??
        path.resolve(options.queueFilePath))
      : path.join(serverConfig.stateDir, SETTLED_EXPORT_QUEUE_FILE_NAME);
  const queueDir = path.dirname(queueFilePath);
  const maxQueueBytes = options.maxQueueBytes ?? DEFAULT_MAX_QUEUE_BYTES;

  const explicitConfigPathRaw =
    options.excludeConfigPath?.trim() || env.T3CODE_EXPORT_EXCLUDE_PATH?.trim() || undefined;
  const excludeConfigIsExplicit = explicitConfigPathRaw !== undefined;
  const excludeConfigPath =
    explicitConfigPathRaw !== undefined
      ? expandHomeAndValidateAbsolutePath(explicitConfigPathRaw, trimmedHome, path)
      : hasValidHome
        ? path.join(trimmedHome, ...EXPORT_EXCLUDE_CONFIG_RELATIVE_SEGMENTS)
        : null;

  const writeSemaphore = yield* Semaphore.make(1);
  const seenKeys = new Set<string>();
  let dirEnsured = false;
  let lastFailClosedReason: string | null = null;

  const rememberSeen = (key: string): void => {
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    if (seenKeys.size > MAX_SEEN_KEYS) {
      const oldest = seenKeys.values().next().value;
      if (oldest !== undefined) {
        seenKeys.delete(oldest);
      }
    }
  };

  // Deduplicates repeated warnings for the same persistent fail-closed reason.
  const failClosed = Effect.fnUntraced(function* (
    reason: string,
    message: string,
    annotations?: Readonly<Record<string, unknown>>,
  ): Effect.fn.Return<{ readonly _tag: "fail_closed"; readonly reason: string }> {
    if (lastFailClosedReason !== reason) {
      lastFailClosedReason = reason;
      yield* annotations === undefined
        ? Effect.logWarning(message, { reason })
        : Effect.logWarning(message, { reason, ...annotations });
    }
    return { _tag: "fail_closed", reason };
  });

  // Per-event helper; parses T3CODE_EXPORT_EXCLUDE_WORKSPACES as JSON string[] or newline-delimited paths (never comma-split).
  const parseWorkspacePathsEnv = Effect.fnUntraced(function* (
    raw: string | undefined,
  ): Effect.fn.Return<
    | { readonly _tag: "ok"; readonly paths: ReadonlyArray<string> }
    | { readonly _tag: "fail_closed"; readonly reason: string }
  > {
    if (raw === undefined) return { _tag: "ok", paths: [] };
    const trimmed = raw.trim();
    if (trimmed.length === 0) return { _tag: "ok", paths: [] };
    if (trimmed.startsWith("[")) {
      const decoded = yield* decodeWorkspacePathJsonArray(trimmed).pipe(Effect.result);
      if (Result.isFailure(decoded)) {
        return yield* failClosed(
          "invalid_env_workspaces_json",
          "SettledExportQueueReactor failing closed: invalid JSON array in T3CODE_EXPORT_EXCLUDE_WORKSPACES",
        );
      }
      return { _tag: "ok", paths: decoded.success };
    }
    const lines = raw
      .split(/[\r\n]+/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.some((line) => SUSPECT_COMMA_SEPARATED_WORKSPACE_PATTERN.test(line))) {
      return yield* failClosed(
        "comma_separated_env_workspaces",
        "SettledExportQueueReactor failing closed: T3CODE_EXPORT_EXCLUDE_WORKSPACES appears comma-separated (use JSON array or newlines)",
      );
    }
    return { _tag: "ok", paths: lines };
  });

  // Per-event helper; validates every exclusion workspace rule is absolute (after ~/ expansion) and resolves lexical + realPath variants.
  const compileExcludedWorkspacePaths = Effect.fnUntraced(function* (
    rawPaths: ReadonlyArray<string>,
  ): Effect.fn.Return<
    | { readonly _tag: "ok"; readonly paths: ReadonlyArray<string> }
    | { readonly _tag: "fail_closed"; readonly reason: string }
  > {
    const variants = new Set<string>();
    for (const raw of rawPaths) {
      const expanded = expandHomeAndValidateAbsolutePath(raw, trimmedHome, path);
      if (expanded === null) {
        return yield* failClosed(
          "non_absolute_workspace_path",
          "SettledExportQueueReactor failing closed: excluded workspace path must be absolute",
        );
      }
      variants.add(normalizeResolvedPathForPrefixMatch(expanded, caseInsensitivePaths));
      const real = yield* fileSystem.realPath(expanded).pipe(Effect.orElseSucceed(() => null));
      if (real !== null) {
        variants.add(normalizeResolvedPathForPrefixMatch(real, caseInsensitivePaths));
      }
    }
    return { _tag: "ok", paths: Array.from(variants) };
  });

  // Per-event helper; resolves lexical and canonical real paths for candidate project/thread paths.
  const expandCandidatePathVariants = Effect.fnUntraced(function* (
    rawPaths: ReadonlyArray<string>,
  ) {
    const variants = new Set<string>();
    for (const raw of rawPaths) {
      const trimmed = raw.trim();
      if (trimmed.length === 0) continue;
      const expanded =
        expandHomeAndValidateAbsolutePath(trimmed, trimmedHome, path) ?? path.resolve(trimmed);
      variants.add(normalizeResolvedPathForPrefixMatch(expanded, caseInsensitivePaths));
      const real = yield* fileSystem.realPath(expanded).pipe(Effect.orElseSucceed(() => null));
      if (real !== null) {
        variants.add(normalizeResolvedPathForPrefixMatch(real, caseInsensitivePaths));
      }
    }
    return Array.from(variants);
  });

  // Per-event helper; inspects the optional JSON exclude file via lstat first so dangling symlinks fail closed immediately.
  const loadExcludeConfigFile = Effect.fnUntraced(function* (): Effect.fn.Return<
    | { readonly _tag: "absent" }
    | { readonly _tag: "ok"; readonly rules: ParsedExcludeRules }
    | { readonly _tag: "fail_closed"; readonly reason: string }
  > {
    if (excludeConfigPath === null) {
      return yield* failClosed(
        excludeConfigIsExplicit ? "invalid_explicit_config_path" : "invalid_home_directory",
        "SettledExportQueueReactor failing closed: exclude config path could not be resolved to an absolute path",
      );
    }

    const lstatResult = yield* fileSystem.lstat(excludeConfigPath).pipe(Effect.result);
    if (Result.isFailure(lstatResult)) {
      if (lstatResult.failure.reason._tag === "NotFound") {
        if (excludeConfigIsExplicit) {
          return yield* failClosed(
            "explicit_config_missing",
            "SettledExportQueueReactor failing closed: explicit exclude config path not found",
            { excludeConfigPath },
          );
        }
        return { _tag: "absent" };
      }
      return yield* failClosed(
        "config_lstat_failed",
        "SettledExportQueueReactor failing closed: could not lstat exclude config file",
        { excludeConfigPath, errorTag: lstatResult.failure.reason._tag },
      );
    }

    const lstatInfo = lstatResult.success;
    let fileInfo = lstatInfo;
    if (lstatInfo.type === "SymbolicLink") {
      // Follow symlink explicitly so a dangling symlink (stat NotFound) fails closed instead of looking absent.
      const statResult = yield* fileSystem.stat(excludeConfigPath).pipe(Effect.result);
      if (Result.isFailure(statResult)) {
        return yield* failClosed(
          statResult.failure.reason._tag === "NotFound"
            ? "config_dangling_symlink"
            : "config_stat_failed",
          "SettledExportQueueReactor failing closed: exclude config symlink could not be resolved",
          { excludeConfigPath, errorTag: statResult.failure.reason._tag },
        );
      }
      fileInfo = statResult.success;
    }

    if (fileInfo.type !== "File" || fileInfo.size > ByteSize.bytes(MAX_EXCLUDE_CONFIG_BYTES)) {
      return yield* failClosed(
        "config_invalid_file",
        "SettledExportQueueReactor failing closed: exclude config is not a bounded regular file",
        { excludeConfigPath, entryType: fileInfo.type },
      );
    }

    const rawResult = yield* fileSystem.readFileString(excludeConfigPath).pipe(Effect.result);
    if (Result.isFailure(rawResult)) {
      return yield* failClosed(
        "config_read_failed",
        "SettledExportQueueReactor failing closed: could not read exclude config file",
        { excludeConfigPath, errorTag: rawResult.failure.reason._tag },
      );
    }

    const decodedResult = yield* decodeExcludeConfigFile(rawResult.success).pipe(Effect.result);
    if (Result.isFailure(decodedResult)) {
      return yield* failClosed(
        "config_parse_failed",
        "SettledExportQueueReactor failing closed: invalid exclude config schema",
        { excludeConfigPath },
      );
    }

    const parsed = decodedResult.success;
    return {
      _tag: "ok",
      rules: {
        enabled: parsed.enabled !== false,
        allowUnfilteredExport: parsed.allowUnfilteredExport === true,
        excludedProjectIds: parsed.excludedProjectIds ?? [],
        excludedWorkspacePaths: parsed.excludedWorkspacePaths ?? [],
        excludedPatterns: parsed.excludedPatterns ?? [],
      },
    };
  });

  // Per-event helper; merges env, options, and config file into one fail-closed exclusion policy.
  const resolveExclusionPolicy = Effect.fnUntraced(
    function* (): Effect.fn.Return<ExclusionPolicyResolution> {
      if (options.enabled === false) {
        lastFailClosedReason = null;
        return { _tag: "disabled" };
      }
      const envEnabled = parseOptionalEnvBoolean(env.T3CODE_SETTLED_EXPORT_QUEUE_ENABLED);
      if (envEnabled === "disabled") {
        lastFailClosedReason = null;
        return { _tag: "disabled" };
      }
      if (envEnabled === "invalid") {
        return yield* failClosed(
          "invalid_enabled_env",
          "SettledExportQueueReactor failing closed: invalid T3CODE_SETTLED_EXPORT_QUEUE_ENABLED value",
        );
      }

      if (!hasValidHome) {
        return yield* failClosed(
          "invalid_home_directory",
          "SettledExportQueueReactor failing closed: HOME directory is empty or non-absolute",
        );
      }

      const envAllowUnfiltered = parseOptionalEnvBoolean(
        env.T3CODE_SETTLED_EXPORT_ALLOW_UNFILTERED,
      );
      if (envAllowUnfiltered === "invalid") {
        return yield* failClosed(
          "invalid_allow_unfiltered_env",
          "SettledExportQueueReactor failing closed: invalid T3CODE_SETTLED_EXPORT_ALLOW_UNFILTERED value",
        );
      }

      const fileState = yield* loadExcludeConfigFile();
      if (fileState._tag === "fail_closed") {
        return fileState;
      }
      if (fileState._tag === "ok" && !fileState.rules.enabled) {
        lastFailClosedReason = null;
        return { _tag: "disabled" };
      }

      const envWorkspaces = yield* parseWorkspacePathsEnv(env.T3CODE_EXPORT_EXCLUDE_WORKSPACES);
      if (envWorkspaces._tag === "fail_closed") {
        return envWorkspaces;
      }

      const fileRules = fileState._tag === "ok" ? fileState.rules : null;
      const excludedProjectIds = new Set(
        [
          ...(options.excludedProjectIds ?? []),
          ...parseEnvList(env.T3CODE_EXPORT_EXCLUDE_PROJECT_IDS),
          ...(fileRules?.excludedProjectIds ?? []),
        ]
          .map(normalizeCaseFolded)
          .filter((id) => id.length > 0),
      );

      const compiledWorkspaces = yield* compileExcludedWorkspacePaths([
        ...(options.excludedWorkspacePaths ?? []),
        ...envWorkspaces.paths,
        ...(fileRules?.excludedWorkspacePaths ?? []),
      ]);
      if (compiledWorkspaces._tag === "fail_closed") {
        return compiledWorkspaces;
      }

      const excludedPatterns = [
        ...(options.excludedPatterns ?? []),
        ...parseEnvList(env.T3CODE_EXPORT_EXCLUDE_PATTERNS),
        ...(fileRules?.excludedPatterns ?? []),
      ]
        .map(normalizeCaseFolded)
        .filter((pattern) => pattern.length > 0);

      const hasAnyExclusionRule =
        excludedProjectIds.size > 0 ||
        compiledWorkspaces.paths.length > 0 ||
        excludedPatterns.length > 0;
      const allowUnfiltered =
        options.allowUnfilteredExport === false || envAllowUnfiltered === "disabled"
          ? false
          : options.allowUnfilteredExport === true ||
            envAllowUnfiltered === "enabled" ||
            fileRules?.allowUnfilteredExport === true;

      if (!hasAnyExclusionRule && !allowUnfiltered) {
        return yield* failClosed(
          "no_exclusion_rules_configured",
          "SettledExportQueueReactor failing closed: no exclusion rules configured and allowUnfilteredExport is not enabled",
        );
      }

      lastFailClosedReason = null;
      return {
        _tag: "ready",
        policy: {
          excludedProjectIds,
          excludedWorkspacePaths: compiledWorkspaces.paths,
          excludedPatterns,
        },
      };
    },
  );

  // Per-event helper; evaluates all project, workspace, and Unicode-NFC metadata exclusion gates.
  const isExcluded = Effect.fnUntraced(function* (
    thread: OrchestrationV2AppThread,
    project: ProjectStore.ProjectRow,
    policy: CompiledExclusionPolicy,
  ): Effect.fn.Return<boolean> {
    if (
      policy.excludedProjectIds.has(normalizeCaseFolded(thread.projectId)) ||
      policy.excludedProjectIds.has(normalizeCaseFolded(project.projectId))
    ) {
      return true;
    }

    const candidateRawPaths: Array<string> = [
      project.workspaceRoot,
      ...project.trackedFolders.map((folder) => folder.path),
    ];
    if (thread.worktreePath !== null) {
      candidateRawPaths.push(thread.worktreePath);
    }
    const candidatePaths = yield* expandCandidatePathVariants(candidateRawPaths);

    if (policy.excludedWorkspacePaths.length > 0) {
      for (const candidate of candidatePaths) {
        if (policy.excludedWorkspacePaths.some((prefix) => isSameOrChildPath(candidate, prefix))) {
          return true;
        }
      }
    }

    if (policy.excludedPatterns.length > 0) {
      const haystacks = collectPatternCandidateStrings(thread, project, candidatePaths).map(
        (value) => normalizeUnicode(value).toLowerCase(),
      );
      for (const pattern of policy.excludedPatterns) {
        if (haystacks.some((haystack) => haystack.includes(pattern))) {
          return true;
        }
      }
    }

    return false;
  });

  const appendLine = Effect.fn("SettledExportQueueReactor.appendLine")(
    function* (entry: SettledExportQueueEntry) {
      const baseLine = `${yield* encodeQueueEntry(entry)}\n`;
      const baseLineBytes = new TextEncoder().encode(baseLine).byteLength;

      return yield* writeSemaphore.withPermits(1)(
        Effect.uninterruptible(
          Effect.scoped(
            Effect.gen(function* () {
              if (!dirEnsured) {
                yield* fileSystem.makeDirectory(queueDir, {
                  recursive: true,
                  mode: QUEUE_DIR_MODE,
                });
                dirEnsured = true;
              }

              // Pre-check with lstat to reject non-regular files and trigger rotation before opening.
              const existing = yield* fileSystem.lstat(queueFilePath).pipe(
                Effect.catchIf(
                  (error) => error.reason._tag === "NotFound",
                  () => Effect.succeed(null),
                ),
              );

              if (existing !== null) {
                if (existing.type !== "File") {
                  yield* Effect.logWarning(
                    "SettledExportQueueReactor refused to write to non-regular queue path",
                    { queueFilePath, entryType: existing.type },
                  );
                  return false;
                }
                const currentBytes = Number(ByteSize.toBigInt(existing.size));
                if (
                  maxQueueBytes > 0 &&
                  currentBytes > 0 &&
                  currentBytes + baseLineBytes > maxQueueBytes
                ) {
                  const rotatedPath = `${queueFilePath}.1`;
                  yield* fileSystem.rename(queueFilePath, rotatedPath);
                  if (!isWindowsPlatform) {
                    yield* fileSystem.chmod(rotatedPath, QUEUE_FILE_MODE).pipe(Effect.ignore);
                  }
                }
              }

              // Open with O_NOFOLLOW on POSIX so a check-to-open symlink swap fails atomically with ELOOP.
              const file = yield* fileSystem.open(queueFilePath, {
                flag: "a+",
                mode: QUEUE_FILE_MODE,
                ...(isWindowsPlatform ? {} : { noFollow: true }),
              });
              const fdInfo = yield* file.stat;
              if (fdInfo.type !== "File") {
                yield* Effect.logWarning(
                  "SettledExportQueueReactor refused to write to non-regular open handle",
                  { queueFilePath, entryType: fdInfo.type },
                );
                return false;
              }

              if (!isWindowsPlatform && (fdInfo.mode & 0o777) !== QUEUE_FILE_MODE) {
                const currentLstat = yield* fileSystem.lstat(queueFilePath);
                const sameInode =
                  currentLstat.type === "File" &&
                  currentLstat.dev === fdInfo.dev &&
                  Option.isSome(currentLstat.ino) &&
                  Option.isSome(fdInfo.ino) &&
                  currentLstat.ino.value === fdInfo.ino.value;
                if (!sameInode) {
                  yield* Effect.logWarning(
                    "SettledExportQueueReactor refused to chmod queue path after inode changed",
                    { queueFilePath },
                  );
                  return false;
                }
                yield* fileSystem.chmod(queueFilePath, QUEUE_FILE_MODE);
              }

              // Torn-line guard: if an existing non-empty file does not end with '\n', prepend one so
              // a prior partial write never corrupts the next valid NDJSON entry.
              let payloadText = baseLine;
              const fdSize = ByteSize.toBigInt(fdInfo.size);
              if (fdSize > 0n) {
                const tail = new Uint8Array(1);
                const bytesRead = yield* file.read(tail, { position: fdSize - 1n });
                if (bytesRead === 1 && tail[0] !== NEWLINE_BYTE) {
                  payloadText = `\n${baseLine}`;
                }
              }

              yield* file.writeAll(new TextEncoder().encode(payloadText));
              return true;
            }),
          ),
        ),
      );
    },
    (effect, entry) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            dirEnsured = false;
          }).pipe(
            Effect.andThen(
              Effect.logWarning("SettledExportQueueReactor failed to append queue entry", {
                threadId: entry.threadId,
                event: entry.event,
                cause,
              }),
            ),
            Effect.as(false),
          ),
        ),
      ),
  );

  // Runs on every lifecycle event; non-qualifying events return in O(1) before any I/O.
  const handleEvent: SettledExportQueueReactor["Service"]["handleEvent"] = Effect.fnUntraced(
    function* (event) {
      const trigger = extractExportTrigger(event);
      if (trigger === null) return;
      if (seenKeys.has(trigger.dedupeKey)) return;

      // Always re-read live projected thread state so post-settle deletes or renames take effect.
      const thread = yield* projections.findThread(trigger.threadId);
      if (thread === null || !isEligibleThread(thread)) {
        return;
      }

      const policyResolution = yield* resolveExclusionPolicy();
      if (policyResolution._tag !== "ready") {
        return;
      }

      // Fail closed when the owning project cannot be resolved so workspace exclusions hold.
      const projectOption = yield* projects.get(thread.projectId, { includeDeleted: true });
      if (Option.isNone(projectOption)) {
        return;
      }

      if (yield* isExcluded(thread, projectOption.value, policyResolution.policy)) {
        return;
      }

      const written = yield* appendLine({
        threadId: trigger.threadId,
        updatedAtMs: trigger.updatedAtMs,
        event: trigger.eventName,
      });
      if (written) {
        rememberSeen(trigger.dedupeKey);
      }
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("SettledExportQueueReactor failed to process lifecycle event", {
            threadId: event.threadId,
            eventType: event.type,
            cause,
          }),
        ),
      ),
  );

  const start: SettledExportQueueReactor["Service"]["start"] = Effect.fn(
    "SettledExportQueueReactor.start",
  )(function* () {
    yield* forkParked(
      Stream.runForEach(orchestrator.streamReactorEvents("lifecycle"), handleEvent).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("SettledExportQueueReactor domain event stream failed", { cause }),
        ),
      ),
    );
  });

  return SettledExportQueueReactor.of({
    start,
    handleEvent,
  });
});

export const layer = Layer.effect(SettledExportQueueReactor, make());

export const layerWithOptions = (options: SettledExportQueueOptions) =>
  Layer.effect(SettledExportQueueReactor, make(options));
