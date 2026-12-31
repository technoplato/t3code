import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { protoFields } from "./AntigravityConfig.ts";
import { antigravityManagedPath, antigravityProfileRoot } from "./AntigravityProfilePaths.ts";

const isNativeSessionId = Schema.is(Schema.String.check(Schema.isUUID(4)));
export const isAntigravityNativeSessionId = isNativeSessionId;

const ANTIGRAVITY_CONVERSATION_SUFFIXES = [
  ".db",
  ".db-wal",
  ".db-shm",
  ".db-journal",
  ".meta",
] as const;

export const ANTIGRAVITY_BRAIN_EPHEMERAL_MAX_AGE_MS = 24 * 60 * 60 * 1_000;
export const ANTIGRAVITY_SETTLED_CHILD_EPHEMERAL_MAX_AGE_MS = 4 * 60 * 60 * 1_000;
export const ANTIGRAVITY_DELETED_SESSION_GRACE_MS = 24 * 60 * 60 * 1_000;
export const ANTIGRAVITY_ORPHAN_SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1_000;
export const ANTIGRAVITY_LOG_MAX_AGE_MS = 24 * 60 * 60 * 1_000;
export const ANTIGRAVITY_LOG_ACTIVE_GRACE_MS = 15 * 60 * 1_000;
const ANTIGRAVITY_LOG_MAX_FILES = 50;
const ANTIGRAVITY_LOG_MAX_BYTES = 100 * 1024 * 1024;

const MAX_NATIVE_CHILD_DEPTH = 4;
const MAX_NATIVE_CHILDREN = 128;
const SWEEP_CONCURRENCY = 8;
const SWEEP_YIELD_EVERY = 32;

const decodeSessionMetadata = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ cwd: Schema.String })),
);
const decodeSwarmMembers = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      members: Schema.optional(
        Schema.Record(
          Schema.String,
          Schema.Struct({
            conversation_id: Schema.optional(Schema.String),
          }),
        ),
      ),
    }),
  ),
);

const activeAntigravityLogFiles = new Set<string>();

function normalizeLogPathKey(path: Path.Path, filePath: string): string {
  const resolved = path.resolve(filePath);
  return path.sep === "\\" ? resolved.toLowerCase() : resolved;
}

/**
 * Tracks a live Antigravity runtime's `--log-file` path for the duration of its scope so
 * storage cleanup never deletes a log file still held open by an active `agy acp` process.
 */
export const registerActiveAntigravityLogFile = Effect.fn("registerActiveAntigravityLogFile")(
  function* (logFile: string) {
    const path = yield* Path.Path;
    const key = normalizeLogPathKey(path, logFile);
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        activeAntigravityLogFiles.add(key);
      }),
      () =>
        Effect.sync(() => {
          activeAntigravityLogFiles.delete(key);
        }),
    );
  },
);

function managedFileBytes(info: {
  readonly nlink: number;
  readonly blocks: number;
  readonly size: number;
}): number {
  if (info.nlink !== 1) return 0;
  return info.blocks > 0 ? info.blocks * 512 : info.size;
}

function effectFileBytes(stat: FileSystem.File.Info): number {
  if (Option.getOrElse(stat.nlink, () => 1n) !== 1n) return 0;
  return Option.match(stat.blocks, {
    onNone: () => Number(stat.size),
    onSome: (blocks) => Number(blocks * 512n),
  });
}

// Field numbers from the runtime's TrajectoryMetadata proto in trajectory_metadata_blob.
const TRAJECTORY_WORKSPACES = 1;
const WORKSPACE_URI = 1;
const TRAJECTORY_SESSION_ID = 6;
const TRAJECTORY_WORKSPACE_URIS = 7;
const MAX_METADATA_BLOB_BYTES = 1024 * 1024;

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function decodeTrajectoryOwnership(blob: Uint8Array):
  | {
      readonly sessionId: string | undefined;
      readonly workspaceUris: ReadonlyArray<string>;
    }
  | undefined {
  try {
    let sessionId: string | undefined;
    const workspaceUris: Array<string> = [];
    for (const [field, value] of protoFields(blob)) {
      if (field === TRAJECTORY_SESSION_ID && sessionId === undefined) {
        const decoded = utf8Decoder.decode(value).trim();
        if (decoded.length > 0) sessionId = decoded;
      } else if (field === TRAJECTORY_WORKSPACES) {
        for (const [nestedField, nestedValue] of protoFields(value)) {
          if (nestedField !== WORKSPACE_URI) continue;
          const uri = utf8Decoder.decode(nestedValue).trim();
          if (uri.length > 0) workspaceUris.push(uri);
        }
      } else if (field === TRAJECTORY_WORKSPACE_URIS) {
        const uri = utf8Decoder.decode(value).trim();
        if (uri.length > 0) workspaceUris.push(uri);
      }
    }
    return { sessionId, workspaceUris };
  } catch {
    return undefined;
  }
}

async function readDatabaseWorkspacePaths(
  profileDirectory: string,
  sessionId: string,
): Promise<ReadonlyArray<string> | undefined> {
  const profileRoot = await antigravityProfileRoot(profileDirectory);
  if (profileRoot === undefined) return undefined;
  const databasePath = (
    await antigravityManagedPath(
      profileRoot,
      ["antigravity-acp", "conversations", `${sessionId}.db`],
      "file",
    )
  )?.path;
  if (databasePath === undefined) return undefined;

  let database: NodeSqlite.DatabaseSync | undefined;
  try {
    database = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
    database.exec("PRAGMA busy_timeout = 100");
    const rows = database
      .prepare("SELECT data FROM trajectory_metadata_blob WHERE length(data) <= ? LIMIT 2")
      .all(MAX_METADATA_BLOB_BYTES);
    if (rows.length !== 1) return undefined;
    const row = rows[0];
    if (
      row === null ||
      typeof row !== "object" ||
      !("data" in row) ||
      !(row.data instanceof Uint8Array)
    ) {
      return undefined;
    }
    const metadata = decodeTrajectoryOwnership(row.data);
    if (
      metadata === undefined ||
      metadata.workspaceUris.length === 0 ||
      (metadata.sessionId !== undefined && metadata.sessionId !== sessionId)
    ) {
      return undefined;
    }
    return metadata.workspaceUris.map((uri) => NodeURL.fileURLToPath(uri));
  } catch {
    return undefined;
  } finally {
    database?.close();
  }
}

// The runtime may store the resolved path (macOS `/var` -> `/private/var`) or another drive-letter case.
const pathKey = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  target: string,
) {
  const resolved = yield* fs
    .realPath(target)
    .pipe(Effect.orElseSucceed(() => path.resolve(target)));
  return path.sep === "\\" ? resolved.toLowerCase() : resolved;
});

/**
 * Whether `cwd` is every (or, with `some`, one) workspace the runtime recorded for the native
 * session; `undefined` when it recorded none we can read.
 */
const sessionWorkspaceMatches = Effect.fnUntraced(function* (input: {
  readonly profileDirectory: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly some?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = path.join(
    input.profileDirectory,
    "antigravity-acp",
    "conversations",
    input.sessionId,
  );
  if (yield* fs.exists(`${base}.meta`)) {
    const metadata = yield* fs
      .readFileString(`${base}.meta`)
      .pipe(Effect.flatMap(decodeSessionMetadata));
    return metadata.cwd === input.cwd;
  }
  // Antigravity CLI 1.5+ writes no `.meta` sidecar; workspace URIs live in the session DB.
  const workspacePaths = yield* Effect.promise(() =>
    readDatabaseWorkspacePaths(input.profileDirectory, input.sessionId),
  );
  if (workspacePaths === undefined || workspacePaths.length === 0) return undefined;
  const cwdKey = yield* pathKey(fs, path, input.cwd);
  for (const workspacePath of workspacePaths) {
    const matches = (yield* pathKey(fs, path, workspacePath)) === cwdKey;
    if (matches === (input.some === true)) return matches;
  }
  return input.some !== true;
});

/**
 * The runtime binds a session's workspace at session/new and ignores the cwd sent with
 * session/resume, so a session recorded for another workspace cannot be resumed in `cwd`.
 */
export const antigravitySessionBelongsToOtherWorkspace = (input: {
  readonly profileDirectory: string;
  readonly sessionId: string;
  readonly cwd: string;
}) =>
  isNativeSessionId(input.sessionId)
    ? sessionWorkspaceMatches({ ...input, some: true }).pipe(
        Effect.map((matches) => matches === false),
        Effect.orElseSucceed(() => false),
      )
    : Effect.succeed(false);

/** Call after the process closes. The unique temporary cwd proves which session we own. */
export const removeAntigravitySessionFiles = Effect.fn("removeAntigravitySessionFiles")(
  function* (input: {
    readonly profileDirectory: string;
    readonly sessionId: string | undefined;
    readonly cwd: string;
  }) {
    const { sessionId } = input;
    if (sessionId === undefined || !isNativeSessionId(sessionId)) {
      return;
    }
    if ((yield* sessionWorkspaceMatches({ ...input, sessionId })) !== true) {
      return;
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const acpDirectory = path.join(input.profileDirectory, "antigravity-acp");
    const base = path.join(acpDirectory, "conversations", sessionId);

    for (const suffix of ANTIGRAVITY_CONVERSATION_SUFFIXES) {
      yield* fs.remove(`${base}${suffix}`, { force: true });
    }
    yield* fs.remove(path.join(acpDirectory, "brain", sessionId), {
      recursive: true,
      force: true,
    });
    yield* fs.remove(path.join(acpDirectory, "annotations", `${sessionId}.pbtxt`), {
      force: true,
    });
  },
  Effect.catch(() => Effect.logWarning("Could not remove temporary Antigravity session files.")),
);

/**
 * Discovers native subagent and swarm worker conversation UUIDs referenced under
 * `brain/<rootSessionId>/.system_generated/{subagents,swarm/members.json}` without following symlinks.
 */
export const listAntigravityNativeChildSessionIds = Effect.fn(
  "listAntigravityNativeChildSessionIds",
)(
  function* (input: { readonly profileDirectory: string; readonly rootSessionId: string }) {
    if (!isNativeSessionId(input.rootSessionId)) return [] as ReadonlyArray<string>;
    const fs = yield* FileSystem.FileSystem;
    const profileRoot = yield* Effect.promise(() => antigravityProfileRoot(input.profileDirectory));
    if (profileRoot === undefined) return [] as ReadonlyArray<string>;

    const visited = new Set<string>([input.rootSessionId]);
    const children: Array<string> = [];
    const queue: Array<{ readonly sessionId: string; readonly depth: number }> = [
      { sessionId: input.rootSessionId, depth: 0 },
    ];
    const enqueueChild = (candidate: string, depth: number) => {
      if (
        children.length >= MAX_NATIVE_CHILDREN ||
        !isNativeSessionId(candidate) ||
        visited.has(candidate)
      ) {
        return;
      }
      visited.add(candidate);
      children.push(candidate);
      if (depth + 1 < MAX_NATIVE_CHILD_DEPTH) {
        queue.push({ sessionId: candidate, depth: depth + 1 });
      }
    };

    while (queue.length > 0 && children.length < MAX_NATIVE_CHILDREN) {
      const current = queue.shift()!;
      const subagentsDir = yield* Effect.promise(() =>
        antigravityManagedPath(
          profileRoot,
          ["antigravity-acp", "brain", current.sessionId, ".system_generated", "subagents"],
          "directory",
        ),
      );
      if (subagentsDir !== undefined) {
        const entries = yield* fs
          .readDirectory(subagentsDir.path)
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
        for (const entry of entries) {
          if (!entry.endsWith(".json")) continue;
          enqueueChild(entry.slice(0, -".json".length), current.depth);
        }
      }
      const membersFile = yield* Effect.promise(() =>
        antigravityManagedPath(
          profileRoot,
          [
            "antigravity-acp",
            "brain",
            current.sessionId,
            ".system_generated",
            "swarm",
            "members.json",
          ],
          "file",
        ),
      );
      if (membersFile !== undefined && membersFile.info.size <= MAX_METADATA_BLOB_BYTES) {
        const raw = yield* fs
          .readFileString(membersFile.path)
          .pipe(Effect.orElseSucceed(() => undefined));
        const decoded = raw === undefined ? Option.none() : decodeSwarmMembers(raw);
        if (Option.isSome(decoded) && decoded.value.members !== undefined) {
          for (const member of Object.values(decoded.value.members)) {
            if (member.conversation_id !== undefined) {
              enqueueChild(member.conversation_id, current.depth);
            }
          }
        }
      }
    }
    return children as ReadonlyArray<string>;
  },
  Effect.orElseSucceed(() => [] as ReadonlyArray<string>),
);

/**
 * Removes all native Antigravity session files (`conversations/<id>.*`, `brain/<id>`,
 * `annotations/<id>.pbtxt`) for a session the caller has already proven is unreferenced and not live.
 * Verifies every path segment is a real managed entry beneath the profile root (never following symlinks).
 */
export const removeAntigravityOwnedSessionFiles = Effect.fn("removeAntigravityOwnedSessionFiles")(
  function* (input: { readonly profileDirectory: string; readonly sessionId: string }) {
    const { sessionId } = input;
    if (!isNativeSessionId(sessionId)) {
      return { removedAny: false, removedFiles: 0, removedBytes: 0 };
    }
    const fs = yield* FileSystem.FileSystem;
    const profileRoot = yield* Effect.promise(() => antigravityProfileRoot(input.profileDirectory));
    if (profileRoot === undefined) {
      return { removedAny: false, removedFiles: 0, removedBytes: 0 };
    }
    let removedAny = false;
    let removedFiles = 0;
    let removedBytes = 0;

    for (const suffix of ANTIGRAVITY_CONVERSATION_SUFFIXES) {
      const managed = yield* Effect.promise(() =>
        antigravityManagedPath(
          profileRoot,
          ["antigravity-acp", "conversations", `${sessionId}${suffix}`],
          "file",
        ),
      );
      if (managed === undefined) continue;
      yield* fs.remove(managed.path, { force: true });
      removedAny = true;
      removedFiles += 1;
      removedBytes += managedFileBytes(managed.info);
    }

    const annotation = yield* Effect.promise(() =>
      antigravityManagedPath(
        profileRoot,
        ["antigravity-acp", "annotations", `${sessionId}.pbtxt`],
        "file",
      ),
    );
    if (annotation !== undefined) {
      yield* fs.remove(annotation.path, { force: true });
      removedAny = true;
      removedFiles += 1;
      removedBytes += managedFileBytes(annotation.info);
    }

    const brain = yield* Effect.promise(() =>
      antigravityManagedPath(profileRoot, ["antigravity-acp", "brain", sessionId], "directory"),
    );
    if (brain !== undefined) {
      yield* fs.remove(brain.path, { recursive: true, force: true });
      removedAny = true;
    }

    return { removedAny, removedFiles, removedBytes };
  },
  Effect.catch(() =>
    Effect.logWarning("Could not remove owned Antigravity session files.").pipe(
      Effect.as({ removedAny: false, removedFiles: 0, removedBytes: 0 }),
    ),
  ),
);

/**
 * Prunes only the ephemeral `brain/<sessionId>/scratch` and `brain/<sessionId>/.system_generated`
 * subtrees while preserving `conversations/<sessionId>.db*`, `annotations/<sessionId>.pbtxt`,
 * and any top-level user artifacts directly inside `brain/<sessionId>/`.
 */
const pruneAntigravityBrainEphemeralDirs = Effect.fn("pruneAntigravityBrainEphemeralDirs")(
  function* (input: { readonly profileDirectory: string; readonly sessionId: string }) {
    const { sessionId } = input;
    if (!isNativeSessionId(sessionId)) return { removedDirs: 0 };
    const fs = yield* FileSystem.FileSystem;
    const profileRoot = yield* Effect.promise(() => antigravityProfileRoot(input.profileDirectory));
    if (profileRoot === undefined) return { removedDirs: 0 };
    let removedDirs = 0;
    for (const subdir of ["scratch", ".system_generated"] as const) {
      const managed = yield* Effect.promise(() =>
        antigravityManagedPath(
          profileRoot,
          ["antigravity-acp", "brain", sessionId, subdir],
          "directory",
        ),
      );
      if (managed === undefined) continue;
      yield* fs.remove(managed.path, { recursive: true, force: true });
      removedDirs += 1;
    }
    return { removedDirs };
  },
  Effect.catch(() =>
    Effect.logWarning("Could not prune ephemeral Antigravity brain directories.").pipe(
      Effect.as({ removedDirs: 0 }),
    ),
  ),
);

async function antigravitySessionLastModifiedMs(
  profileRoot: string,
  sessionId: string,
): Promise<number | undefined> {
  const candidates: ReadonlyArray<readonly [ReadonlyArray<string>, "file" | "directory"]> = [
    ...ANTIGRAVITY_CONVERSATION_SUFFIXES.map(
      (suffix) => [["antigravity-acp", "conversations", `${sessionId}${suffix}`], "file"] as const,
    ),
    [["antigravity-acp", "annotations", `${sessionId}.pbtxt`], "file"],
    [["antigravity-acp", "brain", sessionId], "directory"],
    [["antigravity-acp", "brain", sessionId, "scratch"], "directory"],
    [["antigravity-acp", "brain", sessionId, ".system_generated"], "directory"],
    [["antigravity-acp", "brain", sessionId, ".system_generated", "steps"], "directory"],
    [["antigravity-acp", "brain", sessionId, ".system_generated", "logs"], "directory"],
    [
      ["antigravity-acp", "brain", sessionId, ".system_generated", "logs", "transcript.jsonl"],
      "file",
    ],
    [
      ["antigravity-acp", "brain", sessionId, ".system_generated", "logs", "transcript_full.jsonl"],
      "file",
    ],
    [["antigravity-acp", "brain", sessionId, ".system_generated", "messages"], "directory"],
    [["antigravity-acp", "brain", sessionId, ".system_generated", "swarm", "members.json"], "file"],
  ];
  let latest: number | undefined;
  for (const [segments, kind] of candidates) {
    const managed = await antigravityManagedPath(profileRoot, segments, kind);
    if (managed === undefined) continue;
    const mtimeMs = managed.info.mtimeMs;
    if (latest === undefined || mtimeMs > latest) latest = mtimeMs;
  }
  return latest;
}

interface AntigravityLogRetentionOptions {
  readonly profileDirectory: string;
  readonly nowMs: number;
  readonly maxAgeMs?: number;
  readonly activeGraceMs?: number;
  readonly maxFiles?: number;
  readonly maxBytes?: number;
  readonly activeLogFiles?: ReadonlySet<string>;
}

/**
 * Enforces bounded age, file-count, and total-byte retention on closed log files inside
 * `<profile>/antigravity-acp/log/` while never touching active runtime logs or recently written logs.
 */
export const pruneAntigravityAcpLogs = Effect.fn("pruneAntigravityAcpLogs")(function* (
  input: AntigravityLogRetentionOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const profileRoot = yield* Effect.promise(() => antigravityProfileRoot(input.profileDirectory));
  if (profileRoot === undefined) return { logsRemoved: 0, bytesFreed: 0 };
  const logDir = yield* Effect.promise(() =>
    antigravityManagedPath(profileRoot, ["antigravity-acp", "log"], "directory"),
  );
  if (logDir === undefined) return { logsRemoved: 0, bytesFreed: 0 };

  const maxAgeMs = input.maxAgeMs ?? ANTIGRAVITY_LOG_MAX_AGE_MS;
  const activeGraceMs = input.activeGraceMs ?? ANTIGRAVITY_LOG_ACTIVE_GRACE_MS;
  const maxFiles = input.maxFiles ?? ANTIGRAVITY_LOG_MAX_FILES;
  const maxBytes = input.maxBytes ?? ANTIGRAVITY_LOG_MAX_BYTES;
  const extraActiveKeys = new Set<string>();
  if (input.activeLogFiles !== undefined) {
    for (const filePath of input.activeLogFiles) {
      extraActiveKeys.add(normalizeLogPathKey(path, filePath));
      const realParent = yield* fs
        .realPath(path.dirname(filePath))
        .pipe(Effect.orElseSucceed(() => undefined));
      if (realParent !== undefined) {
        extraActiveKeys.add(
          normalizeLogPathKey(path, path.join(realParent, path.basename(filePath))),
        );
      }
    }
  }
  const rawLogDir = path.join(input.profileDirectory, "antigravity-acp", "log");
  const isLogActive = (entryName: string, targetPath: string) => {
    const realKey = normalizeLogPathKey(path, targetPath);
    const rawKey = normalizeLogPathKey(path, path.join(rawLogDir, entryName));
    return (
      activeAntigravityLogFiles.has(realKey) ||
      activeAntigravityLogFiles.has(rawKey) ||
      extraActiveKeys.has(realKey) ||
      extraActiveKeys.has(rawKey)
    );
  };

  const entries = yield* fs
    .readDirectoryEntries(logDir.path)
    .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<FileSystem.DirectoryEntry>));
  const candidates = entries.filter(
    (entry) =>
      (entry.type === "File" || entry.type === "Unknown") && /\.log(?:\.\d+)?$/.test(entry.name),
  );

  type ClosedLog = {
    readonly path: string;
    readonly mtimeMs: number;
    readonly size: number;
    readonly reclaimableBytes: number;
  };
  const expired: Array<ClosedLog> = [];
  const recentClosed: Array<ClosedLog> = [];
  const ageCutoff = input.nowMs - maxAgeMs;
  const activeCutoff = input.nowMs - activeGraceMs;

  // Bounded batches keep the event loop responsive even when thousands of legacy logs accumulate.
  for (let start = 0; start < candidates.length; start += SWEEP_YIELD_EVERY) {
    const slice = candidates.slice(start, start + SWEEP_YIELD_EVERY);
    const inspected = yield* Effect.forEach(
      slice,
      // Untraced: per-file stat inside the enclosing pruneAntigravityAcpLogs span.
      Effect.fnUntraced(function* (entry: FileSystem.DirectoryEntry) {
        const targetPath = path.join(logDir.path, entry.name);
        if (isLogActive(entry.name, targetPath)) return null;
        const stat = yield* fs.lstat(targetPath).pipe(Effect.orElseSucceed(() => undefined));
        if (stat === undefined || stat.type !== "File") return null;
        const mtime = Option.getOrUndefined(stat.mtime);
        if (mtime === undefined) return null;
        return {
          path: targetPath,
          mtimeMs: mtime.getTime(),
          size: Number(stat.size),
          reclaimableBytes: effectFileBytes(stat),
        } satisfies ClosedLog;
      }),
      { concurrency: SWEEP_CONCURRENCY },
    );
    for (const item of inspected) {
      if (item === null) continue;
      if (item.mtimeMs >= activeCutoff) continue;
      if (item.mtimeMs < ageCutoff) {
        expired.push(item);
      } else {
        recentClosed.push(item);
      }
    }
    if (start + SWEEP_YIELD_EVERY < candidates.length) yield* Effect.yieldNow;
  }

  recentClosed.sort((left, right) =>
    right.mtimeMs !== left.mtimeMs
      ? right.mtimeMs - left.mtimeMs
      : left.path.localeCompare(right.path),
  );
  const toRemove: Array<ClosedLog> = [...expired];
  let keptFiles = 0;
  let keptBytes = 0;
  for (const item of recentClosed) {
    if (keptFiles < maxFiles && keptBytes + item.size <= maxBytes) {
      keptFiles += 1;
      keptBytes += item.size;
    } else {
      toRemove.push(item);
    }
  }

  let logsRemoved = 0;
  let bytesFreed = 0;
  for (let start = 0; start < toRemove.length; start += SWEEP_YIELD_EVERY) {
    const slice = toRemove.slice(start, start + SWEEP_YIELD_EVERY);
    const results = yield* Effect.forEach(
      slice,
      // Untraced: per-file unlink inside the enclosing pruneAntigravityAcpLogs span.
      Effect.fnUntraced(function* (item: ClosedLog) {
        if (isLogActive(path.basename(item.path), item.path)) return null;
        const stat = yield* fs.lstat(item.path).pipe(Effect.orElseSucceed(() => undefined));
        if (stat === undefined || stat.type !== "File") return null;
        const mtime = Option.getOrUndefined(stat.mtime);
        if (mtime !== undefined && mtime.getTime() >= activeCutoff) return null;
        const removed = yield* fs.remove(item.path, { force: true }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        return removed ? item.reclaimableBytes : null;
      }),
      { concurrency: SWEEP_CONCURRENCY },
    );
    for (const freed of results) {
      if (freed !== null) {
        logsRemoved += 1;
        bytesFreed += freed;
      }
    }
    if (start + SWEEP_YIELD_EVERY < toRemove.length) yield* Effect.yieldNow;
  }

  return { logsRemoved, bytesFreed };
});

interface AntigravityProfileSweepInput {
  readonly profileDirectory: string;
  readonly nowMs: number;
  readonly liveSessionIds: ReadonlySet<string>;
  readonly referencedSessionIds: ReadonlySet<string>;
  readonly deletedSessionIds: ReadonlySet<string>;
  readonly settledDelegatedChildSessionIds: ReadonlySet<string>;
  /**
   * Must be `true` only when SQLite session references were read completely. When `false`,
   * full conversation/annotation/top-level brain deletion is skipped and only inactive ephemeral
   * `brain/<id>/{scratch,.system_generated}` directories and closed logs are pruned.
   */
  readonly canPruneOrphanedConversations: boolean;
  readonly activeLogFiles?: ReadonlySet<string>;
  readonly brainEphemeralMaxAgeMs?: number;
  readonly settledChildEphemeralMaxAgeMs?: number;
  readonly deletedSessionGraceMs?: number;
  readonly orphanSessionMaxAgeMs?: number;
  readonly logMaxAgeMs?: number;
  readonly logActiveGraceMs?: number;
  readonly logMaxFiles?: number;
  readonly logMaxBytes?: number;
}

interface AntigravityProfileSweepSummary {
  readonly ephemeralDirsRemoved: number;
  readonly sessionsRemoved: number;
  readonly logsRemoved: number;
  readonly bytesFreed: number;
}

/**
 * Enforces bounded session and log retention for one Antigravity profile directory, skipping
 * active runtimes and preserving conversation DBs whenever references cannot be proven.
 */
export const sweepAntigravityProfileState = Effect.fn("sweepAntigravityProfileState")(function* (
  input: AntigravityProfileSweepInput,
): Effect.fn.Return<AntigravityProfileSweepSummary, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const profileRoot = yield* Effect.promise(() => antigravityProfileRoot(input.profileDirectory));
  if (profileRoot === undefined) {
    return { ephemeralDirsRemoved: 0, sessionsRemoved: 0, logsRemoved: 0, bytesFreed: 0 };
  }

  const brainEphemeralMaxAgeMs =
    input.brainEphemeralMaxAgeMs ?? ANTIGRAVITY_BRAIN_EPHEMERAL_MAX_AGE_MS;
  const settledChildEphemeralMaxAgeMs =
    input.settledChildEphemeralMaxAgeMs ?? ANTIGRAVITY_SETTLED_CHILD_EPHEMERAL_MAX_AGE_MS;
  const deletedSessionGraceMs = input.deletedSessionGraceMs ?? ANTIGRAVITY_DELETED_SESSION_GRACE_MS;
  const orphanSessionMaxAgeMs =
    input.orphanSessionMaxAgeMs ?? ANTIGRAVITY_ORPHAN_SESSION_MAX_AGE_MS;

  const discoveredSessionIds = new Set<string>();
  const brainDir = yield* Effect.promise(() =>
    antigravityManagedPath(profileRoot, ["antigravity-acp", "brain"], "directory"),
  );
  if (brainDir !== undefined) {
    const entries = yield* fs
      .readDirectoryEntries(brainDir.path)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<FileSystem.DirectoryEntry>));
    for (const entry of entries) {
      if (
        (entry.type === "Directory" || entry.type === "Unknown") &&
        isNativeSessionId(entry.name)
      ) {
        discoveredSessionIds.add(entry.name);
      }
    }
  }
  const conversationsDir = yield* Effect.promise(() =>
    antigravityManagedPath(profileRoot, ["antigravity-acp", "conversations"], "directory"),
  );
  if (conversationsDir !== undefined) {
    const entries = yield* fs
      .readDirectoryEntries(conversationsDir.path)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<FileSystem.DirectoryEntry>));
    for (const entry of entries) {
      for (const suffix of ANTIGRAVITY_CONVERSATION_SUFFIXES) {
        if (!entry.name.endsWith(suffix)) continue;
        const candidate = entry.name.slice(0, -suffix.length);
        if (isNativeSessionId(candidate)) discoveredSessionIds.add(candidate);
        break;
      }
    }
  }
  const annotationsDir = yield* Effect.promise(() =>
    antigravityManagedPath(profileRoot, ["antigravity-acp", "annotations"], "directory"),
  );
  if (annotationsDir !== undefined) {
    const entries = yield* fs
      .readDirectoryEntries(annotationsDir.path)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<FileSystem.DirectoryEntry>));
    for (const entry of entries) {
      if (!entry.name.endsWith(".pbtxt")) continue;
      const candidate = entry.name.slice(0, -".pbtxt".length);
      if (isNativeSessionId(candidate)) discoveredSessionIds.add(candidate);
    }
  }

  // Expand live and referenced root sessions to include their native subagent/swarm children
  // BEFORE pruning any `.system_generated` directory in this profile.
  const effectiveLiveIds = new Set<string>(input.liveSessionIds);
  const effectiveReferencedIds = new Set<string>(input.referencedSessionIds);
  if (brainDir !== undefined) {
    const rootsToExpand = [...discoveredSessionIds].filter(
      (id) => effectiveLiveIds.has(id) || effectiveReferencedIds.has(id),
    );
    for (let start = 0; start < rootsToExpand.length; start += SWEEP_YIELD_EVERY) {
      const slice = rootsToExpand.slice(start, start + SWEEP_YIELD_EVERY);
      const childLists = yield* Effect.forEach(
        slice,
        // Untraced: per-session child discovery inside sweepAntigravityProfileState span.
        Effect.fnUntraced(function* (rootSessionId: string) {
          const children = yield* listAntigravityNativeChildSessionIds({
            profileDirectory: profileRoot,
            rootSessionId,
          });
          return { rootSessionId, children };
        }),
        { concurrency: SWEEP_CONCURRENCY },
      );
      for (const { rootSessionId, children } of childLists) {
        for (const childId of children) {
          if (effectiveLiveIds.has(rootSessionId)) effectiveLiveIds.add(childId);
          if (effectiveReferencedIds.has(rootSessionId)) effectiveReferencedIds.add(childId);
        }
      }
      if (start + SWEEP_YIELD_EVERY < rootsToExpand.length) yield* Effect.yieldNow;
    }
  }

  let ephemeralDirsRemoved = 0;
  let sessionsRemoved = 0;
  let bytesFreed = 0;
  const sessionList = [...discoveredSessionIds];

  for (let start = 0; start < sessionList.length; start += SWEEP_YIELD_EVERY) {
    const slice = sessionList.slice(start, start + SWEEP_YIELD_EVERY);
    const outcomes = yield* Effect.forEach(
      slice,
      // Untraced: per-session retention evaluation inside sweepAntigravityProfileState span.
      Effect.fnUntraced(function* (sessionId: string) {
        if (effectiveLiveIds.has(sessionId)) {
          return { ephemeralDirsRemoved: 0, sessionsRemoved: 0, bytesFreed: 0 };
        }
        const lastModifiedMs = yield* Effect.promise(() =>
          antigravitySessionLastModifiedMs(profileRoot, sessionId),
        );
        if (lastModifiedMs === undefined) {
          return { ephemeralDirsRemoved: 0, sessionsRemoved: 0, bytesFreed: 0 };
        }
        const isReferenced = effectiveReferencedIds.has(sessionId);
        const isDeleted = !isReferenced && input.deletedSessionIds.has(sessionId);
        const canRemoveFull =
          input.canPruneOrphanedConversations &&
          !isReferenced &&
          ((isDeleted && lastModifiedMs < input.nowMs - deletedSessionGraceMs) ||
            (!isDeleted && lastModifiedMs < input.nowMs - orphanSessionMaxAgeMs));
        if (canRemoveFull) {
          const removed = yield* removeAntigravityOwnedSessionFiles({
            profileDirectory: profileRoot,
            sessionId,
          });
          return {
            ephemeralDirsRemoved: 0,
            sessionsRemoved: removed.removedAny ? 1 : 0,
            bytesFreed: removed.removedBytes,
          };
        }
        const ephemeralAgeMs = input.settledDelegatedChildSessionIds.has(sessionId)
          ? settledChildEphemeralMaxAgeMs
          : brainEphemeralMaxAgeMs;
        if (lastModifiedMs < input.nowMs - ephemeralAgeMs) {
          const pruned = yield* pruneAntigravityBrainEphemeralDirs({
            profileDirectory: profileRoot,
            sessionId,
          });
          return {
            ephemeralDirsRemoved: pruned.removedDirs,
            sessionsRemoved: 0,
            bytesFreed: 0,
          };
        }
        return { ephemeralDirsRemoved: 0, sessionsRemoved: 0, bytesFreed: 0 };
      }),
      { concurrency: SWEEP_CONCURRENCY },
    );
    for (const outcome of outcomes) {
      ephemeralDirsRemoved += outcome.ephemeralDirsRemoved;
      sessionsRemoved += outcome.sessionsRemoved;
      bytesFreed += outcome.bytesFreed;
    }
    if (start + SWEEP_YIELD_EVERY < sessionList.length) yield* Effect.yieldNow;
  }

  const logResult = yield* pruneAntigravityAcpLogs({
    profileDirectory: profileRoot,
    nowMs: input.nowMs,
    ...(input.activeLogFiles === undefined ? {} : { activeLogFiles: input.activeLogFiles }),
    ...(input.logMaxAgeMs === undefined ? {} : { maxAgeMs: input.logMaxAgeMs }),
    ...(input.logActiveGraceMs === undefined ? {} : { activeGraceMs: input.logActiveGraceMs }),
    ...(input.logMaxFiles === undefined ? {} : { maxFiles: input.logMaxFiles }),
    ...(input.logMaxBytes === undefined ? {} : { maxBytes: input.logMaxBytes }),
  }).pipe(Effect.orElseSucceed(() => ({ logsRemoved: 0, bytesFreed: 0 })));

  return {
    ephemeralDirsRemoved,
    sessionsRemoved,
    logsRemoved: logResult.logsRemoved,
    bytesFreed: bytesFreed + logResult.bytesFreed,
  };
});

const warnRuntimeTempLeftovers = Effect.logWarning(
  "Could not remove leftover Antigravity runtime temp files.",
);

/**
 * Sweep only private runtimes before launch; Windows does not protect live extracted data files from deletion.
 * Moves leftovers aside and returns their slow deletion (seconds on Windows) to run off the startup path.
 * A run directory `inUse` reports stays where it is: a process an earlier run started still uses it.
 */
export const retireAntigravityRuntimeTempDirs = Effect.fn("retireAntigravityRuntimeTempDirs")(
  function* (
    tempDirectory: string,
    inUse?: (directories: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<string>>,
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = path.dirname(tempDirectory);
    const prefix = `${path.basename(tempDirectory)}.old-`;
    if (yield* fs.exists(tempDirectory)) {
      const runs = (yield* fs.readDirectory(tempDirectory)).map((entry) =>
        path.join(tempDirectory, entry),
      );
      const used = inUse === undefined ? [] : yield* inUse(runs);
      if (used.length === 0) {
        yield* fs.makeTempDirectory({ directory: parent, prefix }).pipe(
          Effect.flatMap((retired) => fs.rename(tempDirectory, path.join(retired, "runtime"))),
          Effect.catch(() => fs.remove(tempDirectory, { recursive: true, force: true })),
        );
      } else {
        yield* Effect.logWarning(
          "Kept Antigravity runtime temp directories that live processes still use.",
          { count: used.length },
        );
        const retired = yield* fs.makeTempDirectory({ directory: parent, prefix });
        yield* Effect.forEach(
          runs.filter((run) => !used.includes(run)),
          (run) =>
            fs
              .rename(run, path.join(retired, path.basename(run)))
              .pipe(Effect.catch(() => fs.remove(run, { recursive: true, force: true }))),
          { discard: true },
        );
      }
    }
    const entries = yield* fs.readDirectory(parent).pipe(Effect.orElseSucceed(() => []));
    return Effect.forEach(
      entries.filter((entry) => entry.startsWith(prefix)),
      (entry) =>
        fs
          .remove(path.join(parent, entry), { recursive: true, force: true })
          .pipe(Effect.catch(() => warnRuntimeTempLeftovers)),
      { discard: true },
    );
  },
  Effect.catch(() => warnRuntimeTempLeftovers.pipe(Effect.as(Effect.void))),
);
