import {
  isProvenanceError,
  PROVENANCE_SCHEMA_VERSION,
  ProvenanceError,
  ProvenanceJson,
  type Provenance,
  type TurnProvenance,
} from "@t3tools/contracts/provenance";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { normalizeRepoRelativePath } from "./diffSpans.ts";

const decodeProvenanceJson = Schema.decodeUnknownOption(ProvenanceJson);
const encodeProvenanceJson = Schema.encodeEffect(ProvenanceJson);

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

export class ProvenanceStore extends Context.Service<
  ProvenanceStore,
  {
    readonly upsert: (entry: Provenance) => Effect.Effect<void, ProvenanceError>;
    readonly findUncommittedTurns: (input: {
      readonly repoDir: string;
      readonly paths?: ReadonlyArray<string> | undefined;
      readonly threadId?: string | undefined;
      readonly limit?: number | undefined;
    }) => Effect.Effect<ReadonlyArray<TurnProvenance>, ProvenanceError>;
    readonly markTurnsBound: (input: {
      readonly turnIds: ReadonlyArray<string>;
      readonly commitSha: string;
    }) => Effect.Effect<void, ProvenanceError>;
    readonly findByFile: (input: {
      readonly repoDir: string;
      readonly path: string;
      readonly line?: number | undefined;
      readonly limit?: number | undefined;
    }) => Effect.Effect<ReadonlyArray<Provenance>, ProvenanceError>;
    readonly findByCommit: (input: {
      readonly repoDir: string;
      readonly commitSha: string;
    }) => Effect.Effect<ReadonlyArray<Provenance>, ProvenanceError>;
    readonly findRecentByRepo: (input: {
      readonly repoDir: string;
      readonly limit?: number | undefined;
    }) => Effect.Effect<ReadonlyArray<Provenance>, ProvenanceError>;
  }
>()("t3/provenance/ProvenanceStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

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
    function* (entry) {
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
    const limit = input.limit ?? 50;
    const normalizedPaths = Array.from(
      new Set(
        (input.paths ?? []).map(normalizeRepoRelativePath).filter((value) => value.length > 0),
      ),
    );
    const rows = yield* (
      normalizedPaths.length > 0
        ? input.threadId !== undefined
          ? sql<PayloadRow>`
            SELECT DISTINCT p.payload_json
            FROM provenance p
            LEFT JOIN attribution a ON a.provenance_id = p.id
            WHERE p.repo_dir = ${input.repoDir}
              AND p.kind = 'turn'
              AND p.commit_sha IS NULL
              AND (${sql.in("a.path", normalizedPaths)} OR p.thread_id = ${input.threadId})
            ORDER BY p.recorded_at DESC
            LIMIT ${limit}
          `
          : sql<PayloadRow>`
            SELECT DISTINCT p.payload_json
            FROM provenance p
            INNER JOIN attribution a ON a.provenance_id = p.id
            WHERE p.repo_dir = ${input.repoDir}
              AND p.kind = 'turn'
              AND p.commit_sha IS NULL
              AND ${sql.in("a.path", normalizedPaths)}
            ORDER BY p.recorded_at DESC
            LIMIT ${limit}
          `
        : input.threadId !== undefined
          ? sql<PayloadRow>`
            SELECT payload_json
            FROM provenance
            WHERE repo_dir = ${input.repoDir}
              AND kind = 'turn'
              AND commit_sha IS NULL
              AND thread_id = ${input.threadId}
            ORDER BY recorded_at DESC
            LIMIT ${limit}
          `
          : sql<PayloadRow>`
            SELECT payload_json
            FROM provenance
            WHERE repo_dir = ${input.repoDir}
              AND kind = 'turn'
              AND commit_sha IS NULL
            ORDER BY recorded_at DESC
            LIMIT ${limit}
          `
    ).pipe(Effect.mapError(mapStoreError("findUncommittedTurns")));

    return decodeRows(rows).filter((entry): entry is TurnProvenance => entry.kind === "turn");
  });

  const markTurnsBound: ProvenanceStore["Service"]["markTurnsBound"] = Effect.fn(
    "ProvenanceStore.markTurnsBound",
  )(function* (input) {
    if (input.turnIds.length === 0) return;
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<{ readonly id: string; readonly payload_json: string }>`
            SELECT id, payload_json
            FROM provenance
            WHERE ${sql.in("id", input.turnIds)} AND kind = 'turn'
          `;
          for (const row of rows) {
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
            yield* sql`
              UPDATE attribution
              SET commit_sha = ${input.commitSha}
              WHERE provenance_id = ${row.id}
            `;
          }
        }),
      )
      .pipe(Effect.mapError(mapStoreError("markTurnsBound")));
  });

  const findByFile: ProvenanceStore["Service"]["findByFile"] = Effect.fn(
    "ProvenanceStore.findByFile",
  )(function* (input) {
    const normalizedPath = normalizeRepoRelativePath(input.path);
    if (normalizedPath.length === 0) return [];
    const limit = input.limit ?? 20;
    const rows = yield* (
      input.line !== undefined
        ? sql<PayloadRow>`
          SELECT DISTINCT p.payload_json, p.recorded_at
          FROM attribution a
          INNER JOIN provenance p ON p.id = a.provenance_id
          WHERE a.repo_dir = ${input.repoDir}
            AND a.path = ${normalizedPath}
            AND (a.start_line = 0 OR (a.start_line <= ${input.line} AND a.end_line >= ${input.line}))
          ORDER BY p.recorded_at DESC
          LIMIT ${limit}
        `
        : sql<PayloadRow>`
          SELECT DISTINCT p.payload_json, p.recorded_at
          FROM attribution a
          INNER JOIN provenance p ON p.id = a.provenance_id
          WHERE a.repo_dir = ${input.repoDir}
            AND a.path = ${normalizedPath}
          ORDER BY p.recorded_at DESC
          LIMIT ${limit}
        `
    ).pipe(Effect.mapError(mapStoreError("findByFile")));

    return decodeRows(rows);
  });

  const findByCommit: ProvenanceStore["Service"]["findByCommit"] = Effect.fn(
    "ProvenanceStore.findByCommit",
  )(function* (input) {
    const sha = input.commitSha.trim();
    if (sha.length === 0) return [];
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

  return ProvenanceStore.of({
    upsert,
    findUncommittedTurns,
    markTurnsBound,
    findByFile,
    findByCommit,
    findRecentByRepo,
  });
});

export const layer = Layer.effect(ProvenanceStore, make);
