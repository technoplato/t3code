import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const homeDir = NodeOS.homedir();
const args = process.argv.slice(2);

function flagValue(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

const verifyOnly = args.includes("--verify-only");
const backupOnly = args.includes("--backup-only");
const skipAttachments = args.includes("--skip-attachments");
const reopenApp = args.includes("--reopen");
const waitForCustom = args.includes("--wait-for-custom");
const sourceHome = NodePath.resolve(flagValue("--source") ?? NodePath.join(homeDir, ".t3"));
const destHome = NodePath.resolve(flagValue("--dest") ?? NodePath.join(homeDir, ".t3-custom"));
const realOfficialHome = NodePath.resolve(NodePath.join(homeDir, ".t3"));

if (destHome === realOfficialHome || destHome === sourceHome) {
  console.error(`[sync:beta-threads] Refusing to write into '${destHome}'.`);
  process.exit(1);
}

const sourceUserDataDir = NodePath.join(sourceHome, "userdata");
const destUserDataDir = NodePath.join(destHome, "userdata");
const sourceDb = NodePath.join(sourceUserDataDir, "statev2.sqlite");
const destDb = NodePath.join(destUserDataDir, "statev2.sqlite");

if (!NodeFS.existsSync(sourceDb)) {
  console.error(`[sync:beta-threads] Source database not found: ${sourceDb}`);
  process.exit(1);
}
if (!NodeFS.existsSync(destDb)) {
  console.error(`[sync:beta-threads] Destination database not found: ${destDb}`);
  process.exit(1);
}

function sqlEscape(value) {
  return value.replaceAll("'", "''");
}

function fileUri(filePath, query = "") {
  return `${NodeURL.pathToFileURL(filePath).href}${query}`;
}

function runSqlite(dbPathOrUri, sql, { capture = false } = {}) {
  const result = NodeChildProcess.spawnSync("sqlite3", ["-bail", dbPathOrUri], {
    input: sql,
    encoding: "utf8",
    stdio: capture ? ["pipe", "pipe", "pipe"] : ["pipe", "inherit", "inherit"],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = capture ? (result.stderr || result.stdout || "").trim() : "";
    throw new Error(
      `sqlite3 exited with status ${result.status ?? 1}${detail ? `: ${detail}` : ""}`,
    );
  }
  return capture ? result.stdout : "";
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function getRunningCustomPid() {
  const runtimePath = NodePath.join(destUserDataDir, "server-runtime.json");
  if (!NodeFS.existsSync(runtimePath)) return null;
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(runtimePath, "utf8"));
    return isProcessAlive(parsed?.pid) ? parsed.pid : null;
  } catch {
    return null;
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function parseWalCheckpointBusyFlag(output) {
  const lastLine =
    output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1) ?? "";
  return lastLine.split("|")[0]?.trim() ?? "";
}

function waitUntilDestinationStopped() {
  let announced = false;
  for (;;) {
    const pid = getRunningCustomPid();
    if (pid === null) {
      try {
        const out = runSqlite(
          destDb,
          "PRAGMA busy_timeout = 0;\nBEGIN IMMEDIATE;\nROLLBACK;\nPRAGMA wal_checkpoint(TRUNCATE);\n",
          { capture: true },
        ).trim();
        const busyFlag = parseWalCheckpointBusyFlag(out);
        if (!busyFlag || busyFlag === "0") {
          if (announced) {
            console.log("[sync:beta-threads] T3 Code (Custom) stopped. Proceeding with sync...");
          }
          return;
        }
      } catch {
        // Still shutting down; retry shortly.
      }
    }
    if (!announced) {
      console.log(
        `[sync:beta-threads] Waiting for T3 Code (Custom) to quit${pid ? ` (server pid ${pid})` : ""}...`,
      );
      announced = true;
    }
    sleepSync(1000);
  }
}

function checkDestinationNotRunning() {
  const pid = getRunningCustomPid();
  if (pid !== null) {
    console.error(`[sync:beta-threads] Destination T3 server is still running (pid ${pid}).`);
    console.error(
      "[sync:beta-threads] Quit T3 Code (Custom).app first, then re-run this script (or pass --wait-for-custom).",
    );
    process.exit(1);
  }

  let checkpointOut = "";
  try {
    checkpointOut = runSqlite(
      destDb,
      "PRAGMA busy_timeout = 0;\nBEGIN IMMEDIATE;\nROLLBACK;\nPRAGMA wal_checkpoint(TRUNCATE);\n",
      { capture: true },
    ).trim();
  } catch (error) {
    console.error(`[sync:beta-threads] Destination DB is locked/in use: ${error.message}`);
    console.error("[sync:beta-threads] Quit T3 Code (Custom).app first, then re-run this script.");
    process.exit(1);
  }
  const busyFlag = parseWalCheckpointBusyFlag(checkpointOut);
  if (busyFlag && busyFlag !== "0") {
    console.error(
      `[sync:beta-threads] Destination DB WAL is still held by another connection (${checkpointOut}). Quit T3 Code (Custom).app first.`,
    );
    process.exit(1);
  }
}

function getCommonColumns(dbPath, tableName, attachedReadOnlyUri) {
  const mainCols = runSqlite(
    fileUri(dbPath, "?mode=rw"),
    `SELECT name FROM pragma_table_info('${tableName}');\n`,
    { capture: true },
  )
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const betaCols = new Set(
    runSqlite(
      fileUri(dbPath, "?mode=rw"),
      `ATTACH '${sqlEscape(attachedReadOnlyUri)}' AS beta;\nSELECT name FROM pragma_table_info('${tableName}', 'beta');\n`,
      { capture: true },
    )
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
  );
  return mainCols.filter((col) => betaCols.has(col));
}

function copyMissingTree(srcDir, dstDir) {
  let copied = 0;
  let skipped = 0;
  if (!NodeFS.existsSync(srcDir)) return { copied, skipped };
  NodeFS.mkdirSync(dstDir, { recursive: true });
  const stack = [srcDir];
  while (stack.length > 0) {
    const current = stack.pop();
    const rel = NodePath.relative(srcDir, current);
    const targetDir = rel ? NodePath.join(dstDir, rel) : dstDir;
    NodeFS.mkdirSync(targetDir, { recursive: true });
    for (const entry of NodeFS.readdirSync(current, { withFileTypes: true })) {
      const srcPath = NodePath.join(current, entry.name);
      const dstPath = NodePath.join(targetDir, entry.name);
      if (entry.isDirectory()) {
        stack.push(srcPath);
      } else if (entry.isFile()) {
        if (NodeFS.existsSync(dstPath)) {
          skipped += 1;
        } else {
          NodeFS.copyFileSync(srcPath, dstPath);
          copied += 1;
        }
      }
    }
  }
  return { copied, skipped };
}

const THREAD_SCOPED_TABLES = [
  // Must insert threads before messages so the FTS5 subagent filter trigger sees new thread lineage.
  "orchestration_v2_projection_threads",
  "orchestration_v2_projection_runs",
  "orchestration_v2_projection_run_attempts",
  "orchestration_v2_projection_runtime_requests",
  "orchestration_v2_projection_nodes",
  "orchestration_v2_projection_messages",
  "orchestration_v2_projection_turn_items",
  "orchestration_v2_turn_item_positions",
  "orchestration_v2_projection_plans",
  "orchestration_v2_projection_checkpoints",
  "orchestration_v2_projection_checkpoint_scopes",
  "orchestration_v2_projection_context_handoffs",
  "orchestration_v2_projection_subagents",
  "orchestration_v2_projection_provider_turns",
  "orchestration_v2_projection_provider_session_bindings",
  "orchestration_v2_projection_provider_threads",
  "mcp_app_model_context",
];

const BACKUP_CONFIG_FILES = [
  "settings.json",
  "client-settings.json",
  "desktop-settings.json",
  "keybindings.json",
  "environment-id",
  "anonymous-id",
];

function createVerifiedCustomBackup(label, { liveReadOnly = false } = {}) {
  const backupStamp = new Date().toISOString().replaceAll(":", "-").replace(/\..*$/, "");
  const backupDir = NodePath.join(
    homeDir,
    ".t3-backups",
    `custom-${label}-${backupStamp}`,
    "userdata",
  );
  NodeFS.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const backupDb = NodePath.join(backupDir, "statev2.sqlite");

  console.log(`[sync:beta-threads] Creating verified backup of Custom DB -> ${backupDb}`);
  if (liveReadOnly) {
    runSqlite(fileUri(destDb, "?mode=ro"), `VACUUM INTO '${sqlEscape(backupDb)}';\n`);
  } else {
    NodeFS.copyFileSync(destDb, backupDb);
  }
  NodeFS.chmodSync(backupDb, 0o600);

  const check = runSqlite(backupDb, "PRAGMA quick_check;\n", { capture: true }).trim();
  if (check !== "ok") {
    throw new Error(`Backup verification failed (PRAGMA quick_check = ${check}) at ${backupDb}`);
  }
  const threadCount = runSqlite(
    backupDb,
    "SELECT COUNT(*) FROM orchestration_v2_projection_threads;\n",
    { capture: true },
  ).trim();

  for (const file of BACKUP_CONFIG_FILES) {
    const srcFile = NodePath.join(destUserDataDir, file);
    if (NodeFS.existsSync(srcFile)) {
      NodeFS.copyFileSync(srcFile, NodePath.join(backupDir, file));
    }
  }

  const sizeGb = (NodeFS.statSync(backupDb).size / (1024 * 1024 * 1024)).toFixed(2);
  console.log(
    `[sync:beta-threads] Backup verified (quick_check=ok, threads=${threadCount}, size=${sizeGb} GB): ${backupDb}`,
  );
  return backupDb;
}

if (backupOnly) {
  createVerifiedCustomBackup("manual", { liveReadOnly: true });
  process.exit(0);
}

if (!verifyOnly) {
  if (waitForCustom) {
    waitUntilDestinationStopped();
  } else {
    checkDestinationNotRunning();
  }
}

// Always create and verify a full pre-sync backup BEFORE staging or mutating anything.
const backupDb = verifyOnly ? null : createVerifiedCustomBackup("pre-sync");

const tempDir = NodePath.join(destUserDataDir, `.sync-beta-tmp-${process.pid}-${Date.now()}`);
NodeFS.mkdirSync(tempDir, { recursive: true, mode: 0o700 });

const tmpMergedDb = NodePath.join(tempDir, "merged.sqlite");
// Open Beta strictly read-only via SQLite URI so one WAL read snapshot serves the whole merge
// without ever writing to ~/.t3 or livelocking on active Beta writers.
const betaReadOnlyUri = fileUri(sourceDb, "?mode=ro");

try {
  console.log(`[sync:beta-threads] Creating staging copy of Custom DB: ${destDb}`);
  if (verifyOnly) {
    // VACUUM INTO takes one consistent WAL snapshot even while Custom is running.
    runSqlite(fileUri(destDb, "?mode=ro"), `VACUUM INTO '${sqlEscape(tmpMergedDb)}';\n`);
  } else {
    // Custom is stopped and WAL-checkpointed (TRUNCATE) above, so a direct file copy is exact and fast.
    NodeFS.copyFileSync(destDb, tmpMergedDb);
  }

  const projectCols = getCommonColumns(tmpMergedDb, "projection_projects", betaReadOnlyUri);
  const tableColumns = new Map();
  for (const table of [
    ...THREAD_SCOPED_TABLES,
    "orchestration_v2_projection_provider_sessions",
    "orchestration_v2_projection_context_transfers",
    "orchestration_events",
  ]) {
    const cols = getCommonColumns(tmpMergedDb, table, betaReadOnlyUri);
    if (cols.length === 0) {
      throw new Error(`No overlapping columns found for table '${table}'`);
    }
    tableColumns.set(table, cols);
  }

  const eventColsWithoutSeq = tableColumns
    .get("orchestration_events")
    .filter((col) => col !== "sequence");
  const quoteCols = (cols) => cols.map((col) => `"${col}"`).join(", ");

  const mergeSqlLines = [
    "PRAGMA foreign_keys = OFF;",
    "PRAGMA synchronous = OFF;",
    "PRAGMA journal_mode = OFF;",
    "PRAGMA temp_store = MEMORY;",
    `ATTACH '${sqlEscape(betaReadOnlyUri)}' AS beta;`,
    "BEGIN IMMEDIATE;",
    `CREATE TEMP TABLE sync_threads (
       thread_id TEXT PRIMARY KEY,
       mode TEXT NOT NULL
     );`,
    `INSERT INTO sync_threads (thread_id, mode)
     SELECT b.thread_id, 'insert'
     FROM beta.orchestration_v2_projection_threads b
     WHERE NOT EXISTS (
       SELECT 1 FROM main.orchestration_v2_projection_threads c
       WHERE c.thread_id = b.thread_id
     );`,
    `INSERT INTO sync_threads (thread_id, mode)
     SELECT b.thread_id, 'update'
     FROM beta.orchestration_v2_projection_threads b
     JOIN main.orchestration_v2_projection_threads c ON c.thread_id = b.thread_id
     WHERE b.updated_at > c.updated_at;`,
    `CREATE TEMP TABLE sync_projects (project_id TEXT PRIMARY KEY);`,
    `INSERT INTO sync_projects (project_id)
     SELECT b.project_id
     FROM beta.projection_projects b
     WHERE NOT EXISTS (
       SELECT 1 FROM main.projection_projects c
       WHERE c.project_id = b.project_id
     );`,
    `SELECT 'plan',
       (SELECT COUNT(*) FROM main.orchestration_v2_projection_threads),
       (SELECT COUNT(*) FROM sync_threads WHERE mode = 'insert'),
       (SELECT COUNT(*) FROM sync_threads WHERE mode = 'update'),
       (SELECT COUNT(*) FROM sync_projects);`,
    // Insert missing projects from Beta (preserving all existing Custom projects).
    `INSERT OR IGNORE INTO main.projection_projects (${quoteCols(projectCols)})
     SELECT ${quoteCols(projectCols)}
     FROM beta.projection_projects
     WHERE project_id IN (SELECT project_id FROM sync_projects);`,
  ];

  // Clear stale rows for shared threads where Beta is strictly newer.
  for (const table of [...THREAD_SCOPED_TABLES].reverse()) {
    mergeSqlLines.push(
      `DELETE FROM main."${table}"
       WHERE thread_id IN (SELECT thread_id FROM sync_threads WHERE mode = 'update');`,
    );
  }
  mergeSqlLines.push(
    `DELETE FROM main.orchestration_v2_projection_context_transfers
     WHERE target_thread_id IN (SELECT thread_id FROM sync_threads WHERE mode = 'update');`,
  );

  // Copy all thread-scoped projection rows for imported + refreshed Beta threads.
  for (const table of THREAD_SCOPED_TABLES) {
    const cols = quoteCols(tableColumns.get(table));
    mergeSqlLines.push(
      `INSERT OR REPLACE INTO main."${table}" (${cols})
       SELECT ${cols}
       FROM beta."${table}"
       WHERE thread_id IN (SELECT thread_id FROM sync_threads);`,
    );
  }

  // Copy referenced provider sessions without clobbering existing Custom provider sessions.
  const providerSessionCols = quoteCols(
    tableColumns.get("orchestration_v2_projection_provider_sessions"),
  );
  mergeSqlLines.push(
    `INSERT OR IGNORE INTO main.orchestration_v2_projection_provider_sessions (${providerSessionCols})
     SELECT ${providerSessionCols}
     FROM beta.orchestration_v2_projection_provider_sessions
     WHERE thread_id IN (SELECT thread_id FROM sync_threads)
        OR provider_session_id IN (
          SELECT provider_session_id
          FROM beta.orchestration_v2_projection_provider_session_bindings
          WHERE thread_id IN (SELECT thread_id FROM sync_threads)
        )
        OR provider_session_id IN (
          SELECT provider_session_id
          FROM beta.orchestration_v2_projection_provider_threads
          WHERE thread_id IN (SELECT thread_id FROM sync_threads)
            AND provider_session_id IS NOT NULL
        );`,
  );

  // Copy context transfers touching any imported/refreshed thread.
  const transferCols = quoteCols(tableColumns.get("orchestration_v2_projection_context_transfers"));
  mergeSqlLines.push(
    `INSERT OR IGNORE INTO main.orchestration_v2_projection_context_transfers (${transferCols})
     SELECT ${transferCols}
     FROM beta.orchestration_v2_projection_context_transfers
     WHERE source_thread_id IN (SELECT thread_id FROM sync_threads)
        OR target_thread_id IN (SELECT thread_id FROM sync_threads);`,
  );

  // Scrub in-flight runs/attempts/requests/streaming/PR watches ONLY on imported Beta threads
  // so Custom never tries to auto-resume live Beta turns or double-watch PRs.
  mergeSqlLines.push(
    `UPDATE main.orchestration_v2_projection_runs
     SET status = 'interrupted',
         completed_at = COALESCE(completed_at, requested_at),
         payload_json = CASE
           WHEN json_valid(payload_json) THEN json_set(
             payload_json,
             '$.status', 'interrupted',
             '$.completedAt', COALESCE(completed_at, requested_at)
           )
           ELSE payload_json
         END
     WHERE thread_id IN (SELECT thread_id FROM sync_threads)
       AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting');`,
    `UPDATE main.orchestration_v2_projection_run_attempts
     SET status = 'interrupted',
         payload_json = CASE
           WHEN json_valid(payload_json) THEN json_set(payload_json, '$.status', 'interrupted')
           ELSE payload_json
         END
     WHERE thread_id IN (SELECT thread_id FROM sync_threads)
       AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting');`,
    `UPDATE main.orchestration_v2_projection_runtime_requests
     SET status = 'cancelled',
         resolved_at = COALESCE(resolved_at, created_at),
         payload_json = CASE
           WHEN json_valid(payload_json) THEN json_set(payload_json, '$.status', 'cancelled')
           ELSE payload_json
         END
     WHERE thread_id IN (SELECT thread_id FROM sync_threads)
       AND status = 'pending';`,
    `UPDATE main.orchestration_v2_projection_messages
     SET streaming = 0,
         payload_json = CASE
           WHEN json_valid(payload_json) THEN json_set(payload_json, '$.streaming', json('false'))
           ELSE payload_json
         END
     WHERE thread_id IN (SELECT thread_id FROM sync_threads)
       AND streaming <> 0;`,
    `UPDATE main.orchestration_v2_projection_threads
     SET payload_json = json_set(payload_json, '$.pullRequests', json((
       SELECT json_group_array(json_remove(link.value, '$.watch') ORDER BY link.key)
       FROM json_each(payload_json, '$.pullRequests') AS link)))
     WHERE thread_id IN (SELECT thread_id FROM sync_threads)
       AND EXISTS (
         SELECT 1 FROM json_each(payload_json, '$.pullRequests') AS link
         WHERE json_extract(link.value, '$.watch') IS NOT NULL
       );`,
  );

  // Append Beta orchestration events for imported threads and new projects with fresh monotonic sequences.
  mergeSqlLines.push(
    `INSERT OR IGNORE INTO main.orchestration_events (${quoteCols(eventColsWithoutSeq)})
     SELECT ${quoteCols(eventColsWithoutSeq)}
     FROM beta.orchestration_events
     WHERE (aggregate_kind = 'thread' AND stream_id IN (SELECT thread_id FROM sync_threads))
        OR (aggregate_kind = 'project' AND stream_id IN (SELECT project_id FROM sync_projects))
     ORDER BY sequence ASC;`,
    `UPDATE main.orchestration_v2_projection_metadata
     SET last_sequence = (SELECT COALESCE(MAX(sequence), 0) FROM main.orchestration_events),
         updated_at = '${sqlEscape(new Date().toISOString())}'
     WHERE projection_name = 'thread-projections';`,
  );

  // Reconcile item count tables cleanly from turn items + runs so counts are exact.
  mergeSqlLines.push(
    `DELETE FROM main.orchestration_v2_projection_turn_item_counts;`,
    `INSERT INTO main.orchestration_v2_projection_turn_item_counts (thread_id, run_key, item_count)
     SELECT thread_id, COALESCE(run_id, ''), COUNT(*)
     FROM main.orchestration_v2_projection_turn_items
     GROUP BY thread_id, COALESCE(run_id, '');`,
    `DELETE FROM main.orchestration_v2_projection_thread_item_counts;`,
    `INSERT INTO main.orchestration_v2_projection_thread_item_counts (thread_id, item_count)
     SELECT item.thread_id, COUNT(*)
     FROM main.orchestration_v2_projection_turn_items AS item
     WHERE item.run_id IS NULL
        OR EXISTS (
          SELECT 1 FROM main.orchestration_v2_projection_runs AS run
          WHERE run.run_id = item.run_id
        )
     GROUP BY item.thread_id;`,
    "COMMIT;",
    "DETACH DATABASE beta;",
    `SELECT 'result',
       (SELECT COUNT(*) FROM orchestration_v2_projection_threads),
       (SELECT COUNT(*) FROM projection_projects),
       (SELECT COUNT(*) FROM orchestration_events),
       (SELECT COALESCE(MAX(sequence), 0) FROM orchestration_events),
       (SELECT last_sequence FROM orchestration_v2_projection_metadata WHERE projection_name = 'thread-projections'),
       (SELECT COUNT(*) FROM orchestration_v2_projection_runs WHERE status IN ('queued','preparing','starting','running','waiting'));`,
  );

  console.log(
    "[sync:beta-threads] Merging Beta threads into staging DB (read-only snapshot from Beta)...",
  );
  const mergeOutput = runSqlite(fileUri(tmpMergedDb, "?mode=rw"), `${mergeSqlLines.join("\n")}\n`, {
    capture: true,
  })
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);

  for (const line of mergeOutput) {
    console.log(`[sync:beta-threads] ${line}`);
  }

  console.log("[sync:beta-threads] Running PRAGMA quick_check & foreign_key_check...");
  const quickCheck = runSqlite(tmpMergedDb, "PRAGMA quick_check;\n", { capture: true }).trim();
  if (quickCheck !== "ok") {
    throw new Error(`PRAGMA quick_check failed: ${quickCheck}`);
  }
  const fkCheck = runSqlite(tmpMergedDb, "PRAGMA foreign_key_check;\n", { capture: true }).trim();
  if (fkCheck !== "") {
    throw new Error(`PRAGMA foreign_key_check failed:\n${fkCheck}`);
  }
  runSqlite(tmpMergedDb, "PRAGMA synchronous = NORMAL;\nPRAGMA journal_mode = WAL;\n");
  NodeFS.chmodSync(tmpMergedDb, 0o600);

  const mergedSizeGb = (NodeFS.statSync(tmpMergedDb).size / (1024 * 1024 * 1024)).toFixed(2);
  console.log(
    `[sync:beta-threads] Verified staging DB cleanly (quick_check=ok, foreign_key_check=0, size=${mergedSizeGb} GB).`,
  );

  if (verifyOnly) {
    console.log("[sync:beta-threads] --verify-only mode: no changes written to ~/.t3-custom.");
    process.exit(0);
  }

  // Re-verify Custom did not launch during the merge.
  checkDestinationNotRunning();

  // Checkpoint staging DB so no stray WAL/SHM files move with it.
  runSqlite(tmpMergedDb, "PRAGMA wal_checkpoint(TRUNCATE);\n");
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    NodeFS.rmSync(`${tmpMergedDb}${suffix}`, { force: true });
    NodeFS.rmSync(`${destDb}${suffix}`, { force: true });
  }
  NodeFS.renameSync(tmpMergedDb, destDb);
  NodeFS.chmodSync(destDb, 0o600);
  runSqlite(destDb, "PRAGMA journal_mode = WAL;\n");

  if (!skipAttachments) {
    const srcAttachments = NodePath.join(sourceUserDataDir, "attachments");
    const dstAttachments = NodePath.join(destUserDataDir, "attachments");
    const { copied, skipped } = copyMissingTree(srcAttachments, dstAttachments);
    console.log(
      `[sync:beta-threads] Attachments synced additively: ${copied} copied, ${skipped} already present.`,
    );
  }

  console.log(`[sync:beta-threads] Done! Backup kept at ${backupDb}`);

  if (reopenApp) {
    NodeChildProcess.spawnSync("open", ["-a", "/Applications/T3 Code (Custom).app"], {
      stdio: "inherit",
    });
  }
} finally {
  NodeFS.rmSync(tempDir, { recursive: true, force: true });
}
