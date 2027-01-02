import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Normalized single-word tables for Code-to-T3-to-Tandem provenance (`#5090`).
 * Every row stores an explicit `schema_version` and ADT `kind` ('turn' | 'commit')
 * verified through Effect Schema on both server and client boundaries.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS provenance (
      id TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('turn', 'commit')),
      repo_dir TEXT NOT NULL,
      cwd TEXT NOT NULL,
      branch TEXT,
      commit_sha TEXT,
      patch_id TEXT,
      thread_id TEXT NOT NULL,
      root_thread_id TEXT NOT NULL,
      run_id TEXT,
      checkpoint_ref TEXT,
      provider_instance_id TEXT,
      model TEXT,
      recorded_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS provenance_repo_commit_idx
    ON provenance(repo_dir, commit_sha)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS provenance_repo_patch_idx
    ON provenance(repo_dir, patch_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS provenance_repo_cwd_kind_commit_idx
    ON provenance(repo_dir, cwd, kind, commit_sha, recorded_at DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS provenance_thread_idx
    ON provenance(thread_id, recorded_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS attribution (
      id TEXT PRIMARY KEY,
      provenance_id TEXT NOT NULL REFERENCES provenance(id) ON DELETE CASCADE,
      repo_dir TEXT NOT NULL,
      path TEXT NOT NULL,
      start_line INTEGER NOT NULL,
      end_line INTEGER NOT NULL,
      commit_sha TEXT,
      recorded_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS attribution_repo_path_idx
    ON attribution(repo_dir, path, recorded_at DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS attribution_repo_path_commit_idx
    ON attribution(repo_dir, path, commit_sha, recorded_at DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS attribution_provenance_idx
    ON attribution(provenance_id)
  `;
});
