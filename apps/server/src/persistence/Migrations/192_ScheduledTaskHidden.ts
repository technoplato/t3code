import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Marks scheduled tasks that run in hidden background threads. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(scheduled_tasks)
  `;

  if (!columns.some((column) => column.name === "hidden")) {
    yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0`;
  }
});
