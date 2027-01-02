import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Normalized single-word `moment` table recording ongoing Tandem segment deep links
 * per sent/received message, with unique `(message_id, kind, recording_id)` idempotency.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS moment (
      id TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('sent', 'received')),
      thread_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      recording_id TEXT NOT NULL,
      recording_number INTEGER,
      segment_id TEXT,
      segment_number INTEGER,
      offset_seconds REAL,
      device TEXT,
      status TEXT NOT NULL CHECK (status IN ('recording', 'paused', 'live')),
      url TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      UNIQUE(message_id, kind, recording_id)
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS moment_thread_message_idx
    ON moment(thread_id, message_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS moment_message_idx
    ON moment(message_id)
  `;
});
