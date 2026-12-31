import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import {
  parseAttachmentFileExtension,
  removeAttachmentFiles,
  resolveAttachmentPathById,
} from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as PreviewManager from "../preview/Manager.ts";
import {
  isAntigravityNativeSessionId,
  listAntigravityNativeChildSessionIds,
  removeAntigravityOwnedSessionFiles,
} from "../provider/acp/AntigravitySessionFiles.ts";
import { resolveAntigravityInstanceDirectories } from "../provider/antigravityAuthSupport.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as TerminalManager from "../terminal/Manager.ts";

interface CleanupProviderSessionFilesInput {
  readonly threadId: ThreadId;
  readonly liveNativeSessionIds: ReadonlySet<string>;
  readonly liveProviderSessionIds: ReadonlySet<ProviderSessionId>;
}

export class ResourceCleanupError extends Schema.TaggedError<ResourceCleanupError>()(
  "ResourceCleanupError",
  {
    operation: Schema.Literals([
      "terminal",
      "preview",
      "device",
      "attachment",
      "scheduled-tasks",
      "provider-session-files",
    ]),
    threadId: Schema.optional(Schema.String),
    attachmentId: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {}

export class ResourceCleanupService extends Context.Reference<{
  readonly cleanupScheduledTasks: (threadId: ThreadId) => Effect.Effect<void, ResourceCleanupError>;
  readonly cleanupTerminals: (threadId: string) => Effect.Effect<void, ResourceCleanupError>;
  readonly cleanupPreviews: (threadId: string) => Effect.Effect<void, ResourceCleanupError>;
  /** Releases the thread's device claims, as `device_close` does; the devices stay booted. */
  readonly cleanupDevices: (threadId: ThreadId) => Effect.Effect<void, ResourceCleanupError>;
  readonly cleanupAttachments: (
    attachmentIds: ReadonlyArray<string>,
  ) => Effect.Effect<void, ResourceCleanupError>;
  /** Removes native provider session files owned solely by a deleted thread when no live runtime holds them. */
  readonly cleanupProviderSessionFiles: (
    input: CleanupProviderSessionFilesInput,
  ) => Effect.Effect<void, ResourceCleanupError>;
}>("t3/orchestration-v2/ResourceCleanupService", {
  defaultValue: () => ({
    cleanupScheduledTasks: () => Effect.void,
    cleanupTerminals: () => Effect.void,
    cleanupPreviews: () => Effect.void,
    cleanupDevices: () => Effect.void,
    cleanupAttachments: () => Effect.void,
    cleanupProviderSessionFiles: () => Effect.void,
  }),
}) {}

export const layer = Layer.effect(
  ResourceCleanupService,
  Effect.gen(function* () {
    const terminals = yield* TerminalManager.TerminalManager;
    const previews = yield* PreviewManager.PreviewManager;
    const devices = yield* DeviceService.DeviceService;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const digest = yield* Digest.Digest;
    const sql = yield* SqlClient.SqlClient;
    const config = yield* ServerConfig.ServerConfig;
    const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
    return {
      cleanupScheduledTasks: Effect.fn("ResourceCleanupService.cleanupScheduledTasks")(function (
        threadId: ThreadId,
      ) {
        return scheduledTasks
          .deleteForThread(threadId)
          .pipe(
            Effect.mapError(
              (cause) =>
                new ResourceCleanupError({ operation: "scheduled-tasks", threadId, cause }),
            ),
          );
      }),
      cleanupTerminals: Effect.fn("ResourceCleanupService.cleanupTerminals")(function (
        threadId: string,
      ) {
        return terminals
          .close({ threadId, deleteHistory: true })
          .pipe(
            Effect.mapError(
              (cause) => new ResourceCleanupError({ operation: "terminal", threadId, cause }),
            ),
          );
      }),
      cleanupPreviews: Effect.fn("ResourceCleanupService.cleanupPreviews")(function (
        threadId: string,
      ) {
        return previews
          .close({ threadId: ThreadId.make(threadId) })
          .pipe(
            Effect.mapError(
              (cause) => new ResourceCleanupError({ operation: "preview", threadId, cause }),
            ),
          );
      }),
      cleanupDevices: Effect.fn("ResourceCleanupService.cleanupDevices")(function* (
        threadId: ThreadId,
      ) {
        // One close per session, so a reconnecting host does not keep the other hosts' claims.
        const sessions = yield* devices.sessionsForThread(threadId);
        const [, failures] = yield* Effect.partition(
          sessions,
          (session) =>
            devices.close({ threadId, hostId: session.hostId, deviceId: session.deviceId }),
          { concurrency: 1 },
        );
        const [failure] = failures;
        if (failure !== undefined)
          return yield* new ResourceCleanupError({ operation: "device", threadId, cause: failure });
      }),
      cleanupAttachments: Effect.fn("ResourceCleanupService.cleanupAttachments")(function (
        attachmentIds: ReadonlyArray<string>,
      ) {
        return Effect.forEach(
          attachmentIds,
          (attachmentId) => {
            const extension = parseAttachmentFileExtension(attachmentId);
            const attachmentPath =
              resolveAttachmentPathById({
                attachmentsDir: config.attachmentsDir,
                attachmentId,
              }) ??
              (extension
                ? resolveAttachmentRelativePath({
                    attachmentsDir: config.attachmentsDir,
                    relativePath: `${attachmentId}.${extension}`,
                  })
                : null);
            return attachmentPath === null
              ? Effect.void
              : removeAttachmentFiles(fileSystem, attachmentPath).pipe(
                  Effect.mapError(
                    (cause) =>
                      new ResourceCleanupError({ operation: "attachment", attachmentId, cause }),
                  ),
                );
          },
          { discard: true, concurrency: 4 },
        );
      }),
      cleanupProviderSessionFiles: Effect.fn("ResourceCleanupService.cleanupProviderSessionFiles")(
        function* (input: CleanupProviderSessionFilesInput) {
          // A re-import can restore a deleted thread before this housekeeping effect runs.
          const [threadRow] = yield* sql<{ readonly deleted_at: string | null }>`
            SELECT deleted_at FROM orchestration_v2_projection_threads
            WHERE thread_id = ${input.threadId}
            LIMIT 1
          `.pipe(NodeSqliteClient.readOnly);
          if (threadRow?.deleted_at == null) return;

          const ownedRows = yield* sql<{
            readonly providerInstanceId: string;
            readonly nativeSessionId: string;
            readonly providerSessionId: string | null;
          }>`
            SELECT DISTINCT
              pt.provider_instance_id AS "providerInstanceId",
              json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') AS "nativeSessionId",
              pt.provider_session_id AS "providerSessionId"
            FROM orchestration_v2_projection_provider_threads pt
            WHERE pt.thread_id = ${input.threadId}
              AND pt.driver = 'antigravity'
              AND json_valid(pt.payload_json)
              AND json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') IS NOT NULL
            UNION
            SELECT DISTINCT
              pt.provider_instance_id AS "providerInstanceId",
              json_extract(a.payload_json, '$.nativeThreadId') AS "nativeSessionId",
              pt.provider_session_id AS "providerSessionId"
            FROM orchestration_v2_projection_provider_threads pt
            JOIN orchestration_v2_projection_run_attempts a
              ON a.thread_id = pt.thread_id AND a.provider_thread_id = pt.provider_thread_id
            WHERE pt.thread_id = ${input.threadId}
              AND pt.driver = 'antigravity'
              AND json_valid(a.payload_json)
              AND json_extract(a.payload_json, '$.nativeThreadId') IS NOT NULL
          `.pipe(NodeSqliteClient.readOnly);

          type Candidate = {
            readonly profileDirectory: string;
            readonly sessionId: string;
            readonly providerSessionIds: Set<ProviderSessionId>;
          };
          const profileCache = new Map<string, string>();
          const resolveProfile = Effect.fnUntraced(function* (instanceId: string) {
            const cached = profileCache.get(instanceId);
            if (cached !== undefined) return cached;
            const dirs = yield* resolveAntigravityInstanceDirectories(
              config.stateDir,
              ProviderInstanceId.make(instanceId),
            ).pipe(
              Effect.provideService(Digest.Digest, digest),
              Effect.provideService(Path.Path, path),
            );
            profileCache.set(instanceId, dirs.profile);
            return dirs.profile;
          });

          const candidates = new Map<string, Candidate>();
          for (const row of ownedRows) {
            if (!isAntigravityNativeSessionId(row.nativeSessionId)) continue;
            const profileDirectory = yield* resolveProfile(row.providerInstanceId);
            const key = `${profileDirectory}\0${row.nativeSessionId}`;
            const existing = candidates.get(key) ?? {
              profileDirectory,
              sessionId: row.nativeSessionId,
              providerSessionIds: new Set<ProviderSessionId>(),
            };
            if (row.providerSessionId !== null) {
              existing.providerSessionIds.add(ProviderSessionId.make(row.providerSessionId));
            }
            candidates.set(key, existing);
          }
          if (candidates.size === 0) return;

          // Expand native subagent/swarm child session UUIDs before deleting the root brain dir.
          const rootCandidates = [...candidates.values()];
          for (const root of rootCandidates) {
            const childIds = yield* listAntigravityNativeChildSessionIds({
              profileDirectory: root.profileDirectory,
              rootSessionId: root.sessionId,
            }).pipe(Effect.provideService(FileSystem.FileSystem, fileSystem));
            for (const childId of childIds) {
              const key = `${root.profileDirectory}\0${childId}`;
              if (!candidates.has(key)) {
                candidates.set(key, {
                  profileDirectory: root.profileDirectory,
                  sessionId: childId,
                  providerSessionIds: new Set(root.providerSessionIds),
                });
              }
            }
          }

          const nonLiveCandidates = [...candidates.values()].filter(
            (candidate) =>
              !input.liveNativeSessionIds.has(candidate.sessionId) &&
              ![...candidate.providerSessionIds].some((id) => input.liveProviderSessionIds.has(id)),
          );
          if (nonLiveCandidates.length === 0) return;

          const candidateSessionIds = Array.from(
            new Set(nonLiveCandidates.map((candidate) => candidate.sessionId)),
          );
          // Guard against any non-deleted thread or live runtime session referencing the same native ID.
          const activeReferenceRows = yield* sql<{
            readonly nativeSessionId: string;
            readonly isLiveThread: number;
            readonly providerSessionId: string | null;
          }>`
            SELECT DISTINCT
              CASE
                WHEN json_valid(pt.payload_json)
                THEN json_extract(pt.payload_json, '$.nativeThreadRef.nativeId')
              END AS "nativeSessionId",
              CASE WHEN t.thread_id IS NULL OR t.deleted_at IS NULL THEN 1 ELSE 0 END AS "isLiveThread",
              pt.provider_session_id AS "providerSessionId"
            FROM orchestration_v2_projection_provider_threads pt
              INDEXED BY orchestration_v2_projection_provider_threads_native_id_idx
            LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
            WHERE pt.driver = 'antigravity'
              AND (
                CASE
                  WHEN json_valid(pt.payload_json)
                  THEN json_extract(pt.payload_json, '$.nativeThreadRef.nativeId')
                END
              ) IN ${sql.in(candidateSessionIds)}
          `.pipe(NodeSqliteClient.readOnly);

          const protectedIds = new Set<string>();
          for (const row of activeReferenceRows) {
            if (
              row.isLiveThread === 1 ||
              (row.providerSessionId !== null &&
                input.liveProviderSessionIds.has(ProviderSessionId.make(row.providerSessionId)))
            ) {
              protectedIds.add(row.nativeSessionId);
            }
          }

          const removable = nonLiveCandidates.filter(
            (candidate) => !protectedIds.has(candidate.sessionId),
          );
          if (removable.length === 0) return;

          yield* Effect.forEach(
            removable,
            (candidate) =>
              removeAntigravityOwnedSessionFiles({
                profileDirectory: candidate.profileDirectory,
                sessionId: candidate.sessionId,
              }).pipe(Effect.provideService(FileSystem.FileSystem, fileSystem)),
            { concurrency: 4, discard: true },
          );
        },
        (effect, input) =>
          effect.pipe(
            Effect.mapError(
              (cause) =>
                new ResourceCleanupError({
                  operation: "provider-session-files",
                  threadId: input.threadId,
                  cause,
                }),
            ),
          ),
      ),
    };
  }),
);
