import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  COMMIT_SHA_PATTERN,
  isProvenanceError,
  MessageMoment,
  PROVENANCE_SCHEMA_VERSION,
  ProvenanceError,
  ProvenanceJson,
  type Provenance,
  type Span,
  type TurnProvenance,
} from "@t3tools/contracts/provenance";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { normalizeRepoRelativePath } from "./diffSpans.ts";

export const MAX_ATTRIBUTION_SPANS_PER_ENTRY = 500;
const MOMENT_IN_CHUNK_SIZE = 500;

function isMissingMomentTableError(cause: unknown): boolean {
  let cursor: unknown = cause;
  for (let depth = 0; depth < 6 && cursor !== null && cursor !== undefined; depth += 1) {
    if (typeof cursor === "object") {
      if ("message" in cursor && typeof cursor.message === "string") {
        if (cursor.message.toLowerCase().includes("no such table")) {
          return true;
        }
      }
      if ("cause" in cursor) {
        cursor = cursor.cause;
        continue;
      }
    }
    break;
  }
  return false;
}

const decodeProvenanceJson = Schema.decodeUnknownOption(ProvenanceJson);
const encodeProvenanceJson = Schema.encodeEffect(ProvenanceJson);
const decodeMessageMoment = Schema.decodeUnknownOption(MessageMoment);
const decodeMessageMomentEffect = Schema.decodeUnknownEffect(MessageMoment);

interface MomentRow {
  readonly id: string;
  readonly schema_version: number;
  readonly kind: string;
  readonly thread_id: string;
  readonly message_id: string;
  readonly recording_id: string;
  readonly recording_number: number | null;
  readonly segment_id: string | null;
  readonly segment_number: number | null;
  readonly offset_seconds: number | null;
  readonly device: string | null;
  readonly status: string;
  readonly url: string;
  readonly captured_at: string;
}

function decodeMomentRows(rows: ReadonlyArray<MomentRow>): ReadonlyArray<MessageMoment> {
  const results: MessageMoment[] = [];
  for (const row of rows) {
    const decoded = decodeMessageMoment({
      id: row.id,
      schemaVersion: row.schema_version,
      kind: row.kind,
      threadId: row.thread_id,
      messageId: row.message_id,
      recordingId: row.recording_id,
      recordingNumber: row.recording_number,
      segmentId: row.segment_id,
      segmentNumber: row.segment_number,
      offsetSeconds: row.offset_seconds,
      device: row.device,
      status: row.status,
      url: row.url,
      capturedAt: row.captured_at,
    });
    if (decoded._tag === "Some" && decoded.value.schemaVersion === PROVENANCE_SCHEMA_VERSION) {
      results.push(decoded.value);
    }
  }
  return results;
}

interface PayloadRow {
  readonly payload_json: string;
}

function decodeRows(rows: ReadonlyArray<PayloadRow>): ReadonlyArray<Provenance> {
  const results: Provenance[] = [];
  for (const row of rows) {
    const decoded = decodeProvenanceJson(row.payload_json);
    if (decoded._tag === "Some" && decoded.value.schemaVersion === PROVENANCE_SCHEMA_VERSION) {
      results.push(decoded.value);
    }
  }
  return results;
}

/**
 * Caps persisted spans to `MAX_ATTRIBUTION_SPANS_PER_ENTRY` while preserving coverage across
 * as many distinct files as possible (at least one span per file before adding extra hunks).
 */
export function capSpansForPersistence(spans: ReadonlyArray<Span>): ReadonlyArray<Span> {
  if (spans.length <= MAX_ATTRIBUTION_SPANS_PER_ENTRY) return spans;
  const firstPerFile: Span[] = [];
  const extras: Span[] = [];
  const seenPaths = new Set<string>();
  for (const span of spans) {
    const normalized = normalizeRepoRelativePath(span.path);
    if (normalized.length === 0) continue;
    if (!seenPaths.has(normalized)) {
      seenPaths.add(normalized);
      firstPerFile.push(span);
    } else {
      extras.push(span);
    }
  }
  if (firstPerFile.length >= MAX_ATTRIBUTION_SPANS_PER_ENTRY) {
    return firstPerFile.slice(0, MAX_ATTRIBUTION_SPANS_PER_ENTRY);
  }
  const remaining = MAX_ATTRIBUTION_SPANS_PER_ENTRY - firstPerFile.length;
  return [...firstPerFile, ...extras.slice(0, remaining)];
}

export class ProvenanceStore extends Context.Service<
  ProvenanceStore,
  {
    readonly upsert: (entry: Provenance) => Effect.Effect<void, ProvenanceError>;
    readonly findUncommittedTurns: (input: {
      readonly repoDir: string;
      readonly cwd: string;
      readonly paths: ReadonlyArray<string>;
      readonly limit?: number | undefined;
    }) => Effect.Effect<ReadonlyArray<TurnProvenance>, ProvenanceError>;
    readonly markAttributionsBound: (input: {
      readonly turnIds: ReadonlyArray<string>;
      readonly paths: ReadonlyArray<string>;
      readonly commitSha: string;
    }) => Effect.Effect<void, ProvenanceError>;
    readonly findByFile: (input: {
      readonly repoDir: string;
      readonly path: string;
      readonly line?: number | undefined;
      readonly limit?: number | undefined;
    }) => Effect.Effect<ReadonlyArray<Provenance>, ProvenanceError>;
    readonly findFilesWithProvenance: (input: {
      readonly repoDir: string;
      readonly paths: ReadonlyArray<string>;
    }) => Effect.Effect<ReadonlyArray<string>, ProvenanceError>;
    readonly findByCommit: (input: {
      readonly repoDir: string;
      readonly commitSha: string;
    }) => Effect.Effect<ReadonlyArray<Provenance>, ProvenanceError>;
    readonly findByPatchId: (input: {
      readonly repoDir: string;
      readonly patchId: string;
    }) => Effect.Effect<ReadonlyArray<Provenance>, ProvenanceError>;
    readonly findRecentByRepo: (input: {
      readonly repoDir: string;
      readonly limit?: number | undefined;
    }) => Effect.Effect<ReadonlyArray<Provenance>, ProvenanceError>;
    readonly insertMessageMoments: (
      moments: ReadonlyArray<MessageMoment>,
      options?: { readonly onlyIfUnrecorded?: boolean | undefined },
    ) => Effect.Effect<ReadonlyArray<MessageMoment>, ProvenanceError>;
    readonly findMomentsByThread: (input: {
      readonly threadId: ThreadId;
      readonly messageIds?: ReadonlyArray<string> | undefined;
    }) => Effect.Effect<ReadonlyArray<MessageMoment>, ProvenanceError>;
    readonly findMomentsByMessageIds: (
      messageIds: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<MessageMoment>, ProvenanceError>;
    readonly openThreadMomentsSubscription: (
      threadId: ThreadId,
    ) => Effect.Effect<Stream.Stream<ReadonlyArray<MessageMoment>>, never, Scope.Scope>;
  }
>()("t3/provenance/ProvenanceStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const momentUpdates = yield* PubSub.unbounded<{
    readonly threadId: ThreadId;
    readonly moments: ReadonlyArray<MessageMoment>;
  }>();

  const mapStoreError =
    (operation: string) =>
    (cause: unknown): ProvenanceError =>
      isProvenanceError(cause)
        ? cause
        : new ProvenanceError({
            operation,
            detail: "SQLite provenance persistence error.",
            cause,
          });

  const upsert: ProvenanceStore["Service"]["upsert"] = Effect.fn("ProvenanceStore.upsert")(
    function* (rawEntry) {
      const cappedSpans = capSpansForPersistence(rawEntry.fileRanges);
      const entry: Provenance =
        cappedSpans === rawEntry.fileRanges ? rawEntry : { ...rawEntry, fileRanges: cappedSpans };
      const patchId = entry.kind === "commit" ? (entry.patchId ?? null) : null;
      const payloadJson = yield* encodeProvenanceJson(entry).pipe(
        Effect.mapError(
          (cause) =>
            new ProvenanceError({
              operation: "upsert",
              detail: "Provenance record failed schema encoding.",
              cause,
            }),
        ),
      );
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`
              INSERT INTO provenance (
                id,
                schema_version,
                kind,
                repo_dir,
                cwd,
                branch,
                commit_sha,
                patch_id,
                thread_id,
                root_thread_id,
                run_id,
                checkpoint_ref,
                provider_instance_id,
                model,
                recorded_at,
                payload_json
              ) VALUES (
                ${entry.id},
                ${entry.schemaVersion},
                ${entry.kind},
                ${entry.repoDir},
                ${entry.cwd},
                ${entry.branch},
                ${entry.commitSha},
                ${patchId},
                ${entry.threadId},
                ${entry.rootThreadId},
                ${entry.runId},
                ${entry.checkpointRef},
                ${entry.providerInstanceId},
                ${entry.model},
                ${entry.recordedAt},
                ${payloadJson}
              )
              ON CONFLICT(id) DO UPDATE SET
                schema_version = excluded.schema_version,
                kind = excluded.kind,
                repo_dir = excluded.repo_dir,
                cwd = excluded.cwd,
                branch = excluded.branch,
                commit_sha = excluded.commit_sha,
                patch_id = excluded.patch_id,
                thread_id = excluded.thread_id,
                root_thread_id = excluded.root_thread_id,
                run_id = excluded.run_id,
                checkpoint_ref = excluded.checkpoint_ref,
                provider_instance_id = excluded.provider_instance_id,
                model = excluded.model,
                recorded_at = excluded.recorded_at,
                payload_json = excluded.payload_json
            `;
            yield* sql`DELETE FROM attribution WHERE provenance_id = ${entry.id}`;
            for (const [index, span] of entry.fileRanges.entries()) {
              const normalizedPath = normalizeRepoRelativePath(span.path);
              if (normalizedPath.length === 0) continue;
              const attributionId = `${entry.id}:${index}`;
              yield* sql`
                INSERT INTO attribution (
                  id,
                  provenance_id,
                  repo_dir,
                  path,
                  start_line,
                  end_line,
                  commit_sha,
                  recorded_at
                ) VALUES (
                  ${attributionId},
                  ${entry.id},
                  ${entry.repoDir},
                  ${normalizedPath},
                  ${span.startLine},
                  ${span.endLine},
                  ${entry.commitSha},
                  ${entry.recordedAt}
                )
              `;
            }
          }),
        )
        .pipe(Effect.mapError(mapStoreError("upsert")));
    },
  );

  const findUncommittedTurns: ProvenanceStore["Service"]["findUncommittedTurns"] = Effect.fn(
    "ProvenanceStore.findUncommittedTurns",
  )(function* (input) {
    const normalizedPaths = Array.from(
      new Set(input.paths.map(normalizeRepoRelativePath).filter((value) => value.length > 0)),
    );
    // Never bind turns when a commit touches zero paths (for example, an empty merge commit).
    if (normalizedPaths.length === 0) return [];
    const limit = input.limit ?? 50;
    const rows = yield* sql<PayloadRow>`
      SELECT DISTINCT p.payload_json, p.recorded_at
      FROM provenance p
      INNER JOIN attribution a ON a.provenance_id = p.id
      WHERE p.repo_dir = ${input.repoDir}
        AND p.cwd = ${input.cwd}
        AND p.kind = 'turn'
        AND a.commit_sha IS NULL
        AND ${sql.in("a.path", normalizedPaths)}
      ORDER BY p.recorded_at DESC
      LIMIT ${limit}
    `.pipe(Effect.mapError(mapStoreError("findUncommittedTurns")));

    return decodeRows(rows).filter((entry): entry is TurnProvenance => entry.kind === "turn");
  });

  const markAttributionsBound: ProvenanceStore["Service"]["markAttributionsBound"] = Effect.fn(
    "ProvenanceStore.markAttributionsBound",
  )(function* (input) {
    const normalizedPaths = Array.from(
      new Set(input.paths.map(normalizeRepoRelativePath).filter((value) => value.length > 0)),
    );
    if (input.turnIds.length === 0 || normalizedPaths.length === 0) return;

    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            UPDATE attribution
            SET commit_sha = ${input.commitSha}
            WHERE ${sql.in("provenance_id", input.turnIds)}
              AND ${sql.in("path", normalizedPaths)}
              AND commit_sha IS NULL
          `;

          const rows = yield* sql<{ readonly id: string; readonly payload_json: string }>`
            SELECT id, payload_json
            FROM provenance
            WHERE ${sql.in("id", input.turnIds)} AND kind = 'turn'
          `;
          for (const row of rows) {
            const remainingRows = yield* sql<{ readonly remaining: number }>`
              SELECT COUNT(*) AS remaining
              FROM attribution
              WHERE provenance_id = ${row.id}
                AND commit_sha IS NULL
            `;
            const remaining = remainingRows[0]?.remaining ?? 0;
            if (remaining > 0) continue;

            const decoded = decodeProvenanceJson(row.payload_json);
            if (decoded._tag === "None" || decoded.value.kind !== "turn") continue;
            const updated: TurnProvenance = {
              ...decoded.value,
              commitSha: input.commitSha,
            };
            const payloadJson = yield* encodeProvenanceJson(updated);
            yield* sql`
              UPDATE provenance
              SET commit_sha = ${input.commitSha}, payload_json = ${payloadJson}
              WHERE id = ${row.id}
            `;
          }
        }),
      )
      .pipe(Effect.mapError(mapStoreError("markAttributionsBound")));
  });

  const findByFile: ProvenanceStore["Service"]["findByFile"] = Effect.fn(
    "ProvenanceStore.findByFile",
  )(function* (input) {
    const normalizedPath = normalizeRepoRelativePath(input.path);
    if (normalizedPath.length === 0) return [];
    const limit = input.limit ?? 20;
    const rows = yield* (
      input.line !== undefined
        ? sql<{ readonly payload_json: string; readonly attr_commit_sha: string | null }>`
          SELECT p.payload_json, MAX(a.commit_sha) AS attr_commit_sha, p.recorded_at
          FROM attribution a
          INNER JOIN provenance p ON p.id = a.provenance_id
          WHERE a.repo_dir = ${input.repoDir}
            AND a.path = ${normalizedPath}
            AND (a.start_line = 0 OR (a.start_line <= ${input.line} AND a.end_line >= ${input.line}))
          GROUP BY p.id
          ORDER BY p.recorded_at DESC
          LIMIT ${limit}
        `
        : sql<{ readonly payload_json: string; readonly attr_commit_sha: string | null }>`
          SELECT p.payload_json, MAX(a.commit_sha) AS attr_commit_sha, p.recorded_at
          FROM attribution a
          INNER JOIN provenance p ON p.id = a.provenance_id
          WHERE a.repo_dir = ${input.repoDir}
            AND a.path = ${normalizedPath}
          GROUP BY p.id
          ORDER BY p.recorded_at DESC
          LIMIT ${limit}
        `
    ).pipe(Effect.mapError(mapStoreError("findByFile")));

    const results: Provenance[] = [];
    for (const row of rows) {
      const decoded = decodeProvenanceJson(row.payload_json);
      if (decoded._tag !== "Some" || decoded.value.schemaVersion !== PROVENANCE_SCHEMA_VERSION) {
        continue;
      }
      // If a multi-file turn has already committed THIS file to a commit SHA, reflect that commitSha
      // on the returned view so commit dedup hides the superseded turn for this file while leaving
      // other uncommitted files of the same turn visible as uncommitted.
      if (
        decoded.value.kind === "turn" &&
        decoded.value.commitSha === null &&
        row.attr_commit_sha !== null
      ) {
        results.push({ ...decoded.value, commitSha: row.attr_commit_sha });
      } else {
        results.push(decoded.value);
      }
    }
    return results;
  });

  const findFilesWithProvenance: ProvenanceStore["Service"]["findFilesWithProvenance"] = Effect.fn(
    "ProvenanceStore.findFilesWithProvenance",
  )(function* (input) {
    const normalizedPaths = Array.from(
      new Set(input.paths.map(normalizeRepoRelativePath).filter((value) => value.length > 0)),
    );
    if (normalizedPaths.length === 0) return [];
    const rows = yield* sql<{ readonly path: string }>`
      SELECT DISTINCT path
      FROM attribution
      WHERE repo_dir = ${input.repoDir}
        AND ${sql.in("path", normalizedPaths)}
    `.pipe(Effect.mapError(mapStoreError("findFilesWithProvenance")));
    return rows.map((row) => row.path);
  });

  const findByCommit: ProvenanceStore["Service"]["findByCommit"] = Effect.fn(
    "ProvenanceStore.findByCommit",
  )(function* (input) {
    const sha = input.commitSha.trim();
    if (!COMMIT_SHA_PATTERN.test(sha)) return [];
    const prefix = `${sha}%`;
    const rows = yield* sql<PayloadRow>`
      SELECT payload_json
      FROM provenance
      WHERE repo_dir = ${input.repoDir}
        AND (commit_sha = ${sha} OR commit_sha LIKE ${prefix})
      ORDER BY CASE WHEN kind = 'commit' THEN 0 ELSE 1 END, recorded_at DESC
      LIMIT 50
    `.pipe(Effect.mapError(mapStoreError("findByCommit")));
    return decodeRows(rows);
  });

  const findByPatchId: ProvenanceStore["Service"]["findByPatchId"] = Effect.fn(
    "ProvenanceStore.findByPatchId",
  )(function* (input) {
    const patchId = input.patchId.trim().toLowerCase();
    if (!COMMIT_SHA_PATTERN.test(patchId)) return [];
    const rows = yield* sql<PayloadRow>`
      SELECT payload_json
      FROM provenance
      WHERE repo_dir = ${input.repoDir}
        AND kind = 'commit'
        AND patch_id = ${patchId}
      ORDER BY recorded_at DESC
      LIMIT 10
    `.pipe(Effect.mapError(mapStoreError("findByPatchId")));
    return decodeRows(rows);
  });

  const findRecentByRepo: ProvenanceStore["Service"]["findRecentByRepo"] = Effect.fn(
    "ProvenanceStore.findRecentByRepo",
  )(function* (input) {
    const limit = input.limit ?? 20;
    const rows = yield* sql<PayloadRow>`
      SELECT payload_json
      FROM provenance
      WHERE repo_dir = ${input.repoDir}
      ORDER BY recorded_at DESC
      LIMIT ${limit}
    `.pipe(Effect.mapError(mapStoreError("findRecentByRepo")));
    return decodeRows(rows);
  });

  const insertMessageMoments: ProvenanceStore["Service"]["insertMessageMoments"] = Effect.fn(
    "ProvenanceStore.insertMessageMoments",
  )(function* (moments, options) {
    if (moments.length === 0) return [];
    const validated: MessageMoment[] = [];
    for (const candidate of moments) {
      const parsed = yield* decodeMessageMomentEffect(candidate).pipe(
        Effect.mapError(
          (cause) =>
            new ProvenanceError({
              operation: "insertMessageMoments",
              detail: "Message moment failed schema validation.",
              cause,
            }),
        ),
      );
      validated.push(parsed);
    }

    const groupedByMessageKind = new Map<string, MessageMoment[]>();
    for (const moment of validated) {
      const key = `${moment.messageId}\0${moment.kind}`;
      const existing = groupedByMessageKind.get(key);
      if (existing) {
        existing.push(moment);
      } else {
        groupedByMessageKind.set(key, [moment]);
      }
    }

    const insertedMoments = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const inserted: MessageMoment[] = [];
          for (const group of groupedByMessageKind.values()) {
            const first = group[0]!;
            if (options?.onlyIfUnrecorded) {
              const existing = yield* sql<{ readonly present: number }>`
                SELECT 1 AS present
                FROM moment
                WHERE message_id = ${first.messageId}
                  AND kind = ${first.kind}
                LIMIT 1
              `;
              if (existing.length > 0) continue;
            }
            for (const moment of group) {
              const rows = yield* sql<{ readonly id: string }>`
                INSERT OR IGNORE INTO moment (
                  id,
                  schema_version,
                  kind,
                  thread_id,
                  message_id,
                  recording_id,
                  recording_number,
                  segment_id,
                  segment_number,
                  offset_seconds,
                  device,
                  status,
                  url,
                  captured_at
                ) VALUES (
                  ${moment.id},
                  ${moment.schemaVersion},
                  ${moment.kind},
                  ${moment.threadId},
                  ${moment.messageId},
                  ${moment.recordingId},
                  ${moment.recordingNumber},
                  ${moment.segmentId},
                  ${moment.segmentNumber},
                  ${moment.offsetSeconds},
                  ${moment.device},
                  ${moment.status},
                  ${moment.url},
                  ${moment.capturedAt}
                )
                RETURNING id
              `;
              if (rows.length > 0) {
                inserted.push(moment);
              }
            }
          }
          return inserted;
        }),
      )
      .pipe(Effect.mapError(mapStoreError("insertMessageMoments")));

    if (insertedMoments.length > 0) {
      const byThread = new Map<ThreadId, MessageMoment[]>();
      for (const moment of insertedMoments) {
        const list = byThread.get(moment.threadId);
        if (list) {
          list.push(moment);
        } else {
          byThread.set(moment.threadId, [moment]);
        }
      }
      for (const [threadId, threadMoments] of byThread.entries()) {
        yield* PubSub.publish(momentUpdates, { threadId, moments: threadMoments });
      }
    }

    return insertedMoments;
  });

  const findMomentsByThread: ProvenanceStore["Service"]["findMomentsByThread"] = Effect.fn(
    "ProvenanceStore.findMomentsByThread",
  )(function* (input) {
    if (input.messageIds !== undefined) {
      const uniqueIds = Array.from(
        new Set(input.messageIds.map((id) => id.trim()).filter((id) => id.length > 0)),
      );
      if (uniqueIds.length === 0) return [];
      const collected: MomentRow[] = [];
      for (let offset = 0; offset < uniqueIds.length; offset += MOMENT_IN_CHUNK_SIZE) {
        const chunk = uniqueIds.slice(offset, offset + MOMENT_IN_CHUNK_SIZE);
        const rows = yield* sql<MomentRow>`
          SELECT
            id,
            schema_version,
            kind,
            thread_id,
            message_id,
            recording_id,
            recording_number,
            segment_id,
            segment_number,
            offset_seconds,
            device,
            status,
            url,
            captured_at
          FROM moment
          WHERE thread_id = ${input.threadId}
            AND ${sql.in("message_id", chunk)}
          ORDER BY captured_at DESC, recording_number ASC, recording_id ASC
          LIMIT 2000
        `.pipe(
          Effect.catch((error) =>
            isMissingMomentTableError(error)
              ? Effect.succeed([] as ReadonlyArray<MomentRow>)
              : Effect.fail(mapStoreError("findMomentsByThread")(error)),
          ),
        );
        collected.push(...rows);
      }
      return decodeMomentRows(collected.slice(0, 2000));
    }

    const rows = yield* sql<MomentRow>`
      SELECT
        id,
        schema_version,
        kind,
        thread_id,
        message_id,
        recording_id,
        recording_number,
        segment_id,
        segment_number,
        offset_seconds,
        device,
        status,
        url,
        captured_at
      FROM moment
      WHERE thread_id = ${input.threadId}
      ORDER BY captured_at DESC, recording_number ASC, recording_id ASC
      LIMIT 2000
    `.pipe(
      Effect.catch((error) =>
        isMissingMomentTableError(error)
          ? Effect.succeed([] as ReadonlyArray<MomentRow>)
          : Effect.fail(mapStoreError("findMomentsByThread")(error)),
      ),
    );
    return decodeMomentRows(rows);
  });

  const findMomentsByMessageIds: ProvenanceStore["Service"]["findMomentsByMessageIds"] = Effect.fn(
    "ProvenanceStore.findMomentsByMessageIds",
  )(function* (messageIds) {
    const uniqueIds = Array.from(
      new Set(messageIds.map((id) => id.trim()).filter((id) => id.length > 0)),
    );
    if (uniqueIds.length === 0) return [];
    const collected: MomentRow[] = [];
    for (let offset = 0; offset < uniqueIds.length; offset += MOMENT_IN_CHUNK_SIZE) {
      const chunk = uniqueIds.slice(offset, offset + MOMENT_IN_CHUNK_SIZE);
      const rows = yield* sql<MomentRow>`
        SELECT
          id,
          schema_version,
          kind,
          thread_id,
          message_id,
          recording_id,
          recording_number,
          segment_id,
          segment_number,
          offset_seconds,
          device,
          status,
          url,
          captured_at
        FROM moment
        WHERE ${sql.in("message_id", chunk)}
        ORDER BY captured_at DESC, recording_number ASC, recording_id ASC
        LIMIT 500
      `.pipe(
        Effect.catch((error) =>
          isMissingMomentTableError(error)
            ? Effect.succeed([] as ReadonlyArray<MomentRow>)
            : Effect.fail(mapStoreError("findMomentsByMessageIds")(error)),
        ),
      );
      collected.push(...rows);
    }
    return decodeMomentRows(collected.slice(0, 500));
  });

  const openThreadMomentsSubscription: ProvenanceStore["Service"]["openThreadMomentsSubscription"] =
    Effect.fn("ProvenanceStore.openThreadMomentsSubscription")(function* (threadId) {
      const subscription = yield* PubSub.subscribe(momentUpdates);
      return Stream.fromSubscription(subscription).pipe(
        Stream.filter((update) => update.threadId === threadId && update.moments.length > 0),
        Stream.map((update) => update.moments),
      );
    });

  return ProvenanceStore.of({
    upsert,
    findUncommittedTurns,
    markAttributionsBound,
    findByFile,
    findFilesWithProvenance,
    findByCommit,
    findByPatchId,
    findRecentByRepo,
    insertMessageMoments,
    findMomentsByThread,
    findMomentsByMessageIds,
    openThreadMomentsSubscription,
  });
});

export const layer = Layer.effect(ProvenanceStore, make);
