import { ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  isDelegatedAppThread,
  isListedThreadLineage,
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
  excludedProjectIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  excludedWorkspacePaths: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  excludedPatterns: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type SettledExportExcludeConfigFile = typeof SettledExportExcludeConfigFile.Type;

const decodeExcludeConfigFile = Schema.decodeUnknownEffect(
  Schema.fromJsonString(SettledExportExcludeConfigFile),
  { onExcessProperty: "error" },
);

export interface SettledExportQueueOptions {
  readonly enabled?: boolean | undefined;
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
  readonly threadFromEvent: OrchestrationV2AppThread | null;
}

interface ParsedExcludeRules {
  readonly enabled: boolean;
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
      threadFromEvent: null,
    };
  }

  if (event.type === "thread.settled") {
    const updatedAtMs = DateTime.toEpochMillis(event.payload.updatedAt);
    return {
      eventName: "thread.settled",
      threadId: event.threadId,
      updatedAtMs,
      dedupeKey: `thread.settled:${event.threadId}:${String(updatedAtMs)}`,
      threadFromEvent: event.payload,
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

function expandHomePrefix(rawPath: string, homeDirectory: string, path: Path.Path): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") return homeDirectory;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(homeDirectory, trimmed.slice(2));
  }
  return trimmed;
}

function normalizePathForPrefixMatch(
  rawPath: string,
  homeDirectory: string,
  path: Path.Path,
  caseInsensitive: boolean,
): string {
  const expanded = expandHomePrefix(rawPath, homeDirectory, path);
  const resolved = path.resolve(expanded).replaceAll("\\", "/");
  const stripped = resolved.length > 1 ? resolved.replace(/\/+$/u, "") : resolved;
  return caseInsensitive ? stripped.toLowerCase() : stripped;
}

function isSameOrChildPath(candidate: string, excludedPrefix: string): boolean {
  if (excludedPrefix === "/") return candidate.startsWith("/");
  return candidate === excludedPrefix || candidate.startsWith(`${excludedPrefix}/`);
}

function isEligibleThread(thread: OrchestrationV2AppThread): boolean {
  if (thread.deletedAt !== null) return false;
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
  const queueFilePath =
    options.queueFilePath !== undefined
      ? path.resolve(expandHomePrefix(options.queueFilePath, homeDirectory, path))
      : path.join(serverConfig.stateDir, SETTLED_EXPORT_QUEUE_FILE_NAME);
  const queueDir = path.dirname(queueFilePath);
  const maxQueueBytes = options.maxQueueBytes ?? DEFAULT_MAX_QUEUE_BYTES;

  const explicitConfigPathRaw =
    options.excludeConfigPath?.trim() || env.T3CODE_EXPORT_EXCLUDE_PATH?.trim() || undefined;
  const excludeConfigPath =
    explicitConfigPathRaw !== undefined
      ? path.resolve(expandHomePrefix(explicitConfigPathRaw, homeDirectory, path))
      : path.join(homeDirectory, ...EXPORT_EXCLUDE_CONFIG_RELATIVE_SEGMENTS);
  const excludeConfigIsExplicit = explicitConfigPathRaw !== undefined;

  const writeSemaphore = yield* Semaphore.make(1);
  const seenKeys = new Set<string>();
  let dirEnsured = false;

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

  // Per-event helper; resolves lexical and canonical real paths when directories exist on disk.
  const expandNormalizedPathVariants = Effect.fnUntraced(function* (
    rawPaths: ReadonlyArray<string>,
  ) {
    const variants = new Set<string>();
    for (const raw of rawPaths) {
      const trimmed = raw.trim();
      if (trimmed.length === 0) continue;
      const expanded = expandHomePrefix(trimmed, homeDirectory, path);
      const lexical = normalizePathForPrefixMatch(
        expanded,
        homeDirectory,
        path,
        caseInsensitivePaths,
      );
      variants.add(lexical);
      const real = yield* fileSystem
        .realPath(path.resolve(expanded))
        .pipe(Effect.orElseSucceed(() => null));
      if (real !== null) {
        variants.add(normalizePathForPrefixMatch(real, homeDirectory, path, caseInsensitivePaths));
      }
    }
    return Array.from(variants);
  });

  // Per-event helper; reads the optional JSON exclude file freshly on each qualifying lifecycle event and fails closed on errors.
  const loadExcludeConfigFile = Effect.fnUntraced(function* (): Effect.fn.Return<
    | { readonly _tag: "absent" }
    | { readonly _tag: "ok"; readonly rules: ParsedExcludeRules }
    | { readonly _tag: "fail_closed"; readonly reason: string }
  > {
    const statResult = yield* fileSystem.stat(excludeConfigPath).pipe(Effect.result);
    if (Result.isFailure(statResult)) {
      if (statResult.failure.reason._tag === "NotFound") {
        if (excludeConfigIsExplicit) {
          yield* Effect.logWarning(
            "SettledExportQueueReactor failing closed: explicit exclude config path not found",
            { excludeConfigPath },
          );
          return { _tag: "fail_closed", reason: "explicit_config_missing" };
        }
        return { _tag: "absent" };
      }
      yield* Effect.logWarning(
        "SettledExportQueueReactor failing closed: could not stat exclude config file",
        { excludeConfigPath, errorTag: statResult.failure.reason._tag },
      );
      return { _tag: "fail_closed", reason: "config_stat_failed" };
    }

    const info = statResult.success;
    if (info.type !== "File" || info.size > ByteSize.bytes(MAX_EXCLUDE_CONFIG_BYTES)) {
      yield* Effect.logWarning(
        "SettledExportQueueReactor failing closed: exclude config is not a bounded regular file",
        { excludeConfigPath, entryType: info.type },
      );
      return { _tag: "fail_closed", reason: "config_invalid_file" };
    }

    const rawResult = yield* fileSystem.readFileString(excludeConfigPath).pipe(Effect.result);
    if (Result.isFailure(rawResult)) {
      yield* Effect.logWarning(
        "SettledExportQueueReactor failing closed: could not read exclude config file",
        { excludeConfigPath, errorTag: rawResult.failure.reason._tag },
      );
      return { _tag: "fail_closed", reason: "config_read_failed" };
    }

    const decodedResult = yield* decodeExcludeConfigFile(rawResult.success).pipe(Effect.result);
    if (Result.isFailure(decodedResult)) {
      yield* Effect.logWarning(
        "SettledExportQueueReactor failing closed: invalid exclude config schema",
        { excludeConfigPath },
      );
      return { _tag: "fail_closed", reason: "config_parse_failed" };
    }

    const parsed = decodedResult.success;
    const rules: ParsedExcludeRules = {
      enabled: parsed.enabled !== false,
      excludedProjectIds: parsed.excludedProjectIds ?? [],
      excludedWorkspacePaths: parsed.excludedWorkspacePaths ?? [],
      excludedPatterns: parsed.excludedPatterns ?? [],
    };
    return { _tag: "ok", rules };
  });

  // Per-event helper; merges env, options, and optional config file into one fail-closed policy.
  const resolveExclusionPolicy = Effect.fnUntraced(
    function* (): Effect.fn.Return<ExclusionPolicyResolution> {
      if (options.enabled === false) {
        return { _tag: "disabled" };
      }
      const envEnabled = parseOptionalEnvBoolean(env.T3CODE_SETTLED_EXPORT_QUEUE_ENABLED);
      if (envEnabled === "disabled") {
        return { _tag: "disabled" };
      }
      if (envEnabled === "invalid") {
        yield* Effect.logWarning(
          "SettledExportQueueReactor failing closed: invalid T3CODE_SETTLED_EXPORT_QUEUE_ENABLED value",
        );
        return { _tag: "fail_closed", reason: "invalid_enabled_env" };
      }

      const fileState = yield* loadExcludeConfigFile();
      if (fileState._tag === "fail_closed") {
        return { _tag: "fail_closed", reason: fileState.reason };
      }
      if (fileState._tag === "ok" && !fileState.rules.enabled) {
        return { _tag: "disabled" };
      }

      const fileRules = fileState._tag === "ok" ? fileState.rules : null;
      const excludedProjectIds = new Set(
        [
          ...(options.excludedProjectIds ?? []),
          ...parseEnvList(env.T3CODE_EXPORT_EXCLUDE_PROJECT_IDS),
          ...(fileRules?.excludedProjectIds ?? []),
        ]
          .map((id) => id.trim().toLowerCase())
          .filter((id) => id.length > 0),
      );
      const rawWorkspacePaths = [
        ...(options.excludedWorkspacePaths ?? []),
        ...parseEnvList(env.T3CODE_EXPORT_EXCLUDE_WORKSPACES),
        ...(fileRules?.excludedWorkspacePaths ?? []),
      ];
      const excludedWorkspacePaths = yield* expandNormalizedPathVariants(rawWorkspacePaths);
      const excludedPatterns = [
        ...(options.excludedPatterns ?? []),
        ...parseEnvList(env.T3CODE_EXPORT_EXCLUDE_PATTERNS),
        ...(fileRules?.excludedPatterns ?? []),
      ]
        .map((pattern) => pattern.trim().toLowerCase())
        .filter((pattern) => pattern.length > 0);

      return {
        _tag: "ready",
        policy: {
          excludedProjectIds,
          excludedWorkspacePaths,
          excludedPatterns,
        },
      };
    },
  );

  // Per-event helper; evaluates all project, workspace, and metadata exclusion gates.
  const isExcluded = Effect.fnUntraced(function* (
    thread: OrchestrationV2AppThread,
    project: ProjectStore.ProjectRow,
    policy: CompiledExclusionPolicy,
  ): Effect.fn.Return<boolean> {
    if (
      policy.excludedProjectIds.has(thread.projectId.trim().toLowerCase()) ||
      policy.excludedProjectIds.has(project.projectId.trim().toLowerCase())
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
    const candidatePaths = yield* expandNormalizedPathVariants(candidateRawPaths);

    if (policy.excludedWorkspacePaths.length > 0) {
      for (const candidate of candidatePaths) {
        if (policy.excludedWorkspacePaths.some((prefix) => isSameOrChildPath(candidate, prefix))) {
          return true;
        }
      }
    }

    if (policy.excludedPatterns.length > 0) {
      const haystacks = collectPatternCandidateStrings(thread, project, candidatePaths).map(
        (value) => value.toLowerCase(),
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
      const line = `${yield* encodeQueueEntry(entry)}\n`;
      const lineBytes = new TextEncoder().encode(line).byteLength;

      return yield* writeSemaphore.withPermits(1)(
        Effect.uninterruptible(
          Effect.gen(function* () {
            if (!dirEnsured) {
              yield* fileSystem.makeDirectory(queueDir, {
                recursive: true,
                mode: QUEUE_DIR_MODE,
              });
              dirEnsured = true;
            }

            // Inspect without following symlinks so a symlink cannot redirect 0600 queue appends.
            const existing = yield* fileSystem.lstat(queueFilePath).pipe(
              Effect.catchIf(
                (error) => error.reason._tag === "NotFound",
                () => Effect.succeed(null),
              ),
            );

            let createdNewFile = existing === null;
            if (existing !== null) {
              if (existing.type !== "File") {
                yield* Effect.logWarning(
                  "SettledExportQueueReactor refused to write to non-regular queue path",
                  { queueFilePath, entryType: existing.type },
                );
                return false;
              }
              if (!isWindowsPlatform && (existing.mode & 0o777) !== QUEUE_FILE_MODE) {
                yield* fileSystem.chmod(queueFilePath, QUEUE_FILE_MODE);
              }
              const currentBytes = Number(ByteSize.toBigInt(existing.size));
              if (
                maxQueueBytes > 0 &&
                currentBytes > 0 &&
                currentBytes + lineBytes > maxQueueBytes
              ) {
                const rotatedPath = `${queueFilePath}.1`;
                yield* fileSystem.rename(queueFilePath, rotatedPath);
                if (!isWindowsPlatform) {
                  yield* fileSystem.chmod(rotatedPath, QUEUE_FILE_MODE).pipe(Effect.ignore);
                }
                createdNewFile = true;
              }
            }

            yield* fileSystem.writeFileString(queueFilePath, line, {
              flag: "a",
              mode: QUEUE_FILE_MODE,
            });
            if (!isWindowsPlatform && createdNewFile) {
              yield* fileSystem.chmod(queueFilePath, QUEUE_FILE_MODE);
            }
            return true;
          }),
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

      const thread = trigger.threadFromEvent ?? (yield* projections.findThread(trigger.threadId));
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
