import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";

import {
  ANTIGRAVITY_BRAIN_EPHEMERAL_MAX_AGE_MS,
  ANTIGRAVITY_DELETED_SESSION_GRACE_MS,
  ANTIGRAVITY_LOG_ACTIVE_GRACE_MS,
  ANTIGRAVITY_LOG_MAX_AGE_MS,
  ANTIGRAVITY_ORPHAN_SESSION_MAX_AGE_MS,
  ANTIGRAVITY_SETTLED_CHILD_EPHEMERAL_MAX_AGE_MS,
  antigravitySessionBelongsToOtherWorkspace,
  pruneAntigravityAcpLogs,
  registerActiveAntigravityLogFile,
  removeAntigravityOwnedSessionFiles,
  removeAntigravitySessionFiles,
  retireAntigravityRuntimeTempDirs,
  sweepAntigravityProfileState,
} from "./AntigravitySessionFiles.ts";

const SESSION_ID = "047c62f6-607b-44db-bfbe-f83b67e9e8b1";

const varint = (value: number): number[] => {
  const bytes: number[] = [];
  while (value >= 0x80) {
    bytes.push((value & 0x7f) | 0x80);
    value = Math.floor(value / 0x80);
  }
  return [...bytes, value];
};
const protoField = (number: number, value: string | Uint8Array) => {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return [...varint(number * 8 + 2), ...varint(bytes.length), ...bytes];
};
const proto = (...parts: number[][]) => Uint8Array.from(parts.flat());

function encodeTrajectoryMetadata(input: {
  readonly sessionId?: string;
  readonly workspaceUris: ReadonlyArray<string>;
}) {
  return proto(
    ...input.workspaceUris.map((uri) => protoField(1, proto(protoField(1, uri)))),
    ...(input.sessionId === undefined ? [] : [protoField(6, input.sessionId)]),
    ...input.workspaceUris.map((uri) => protoField(7, uri)),
  );
}

function writeNativeSessionDb(dbPath: string, blob?: Uint8Array) {
  const database = new NodeSqlite.DatabaseSync(dbPath);
  try {
    database.exec("CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB)");
    if (blob !== undefined) {
      database
        .prepare("INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)")
        .run("main", blob);
    }
  } finally {
    database.close();
  }
}

const makeNativeSessionFixture = Effect.fn("makeNativeSessionFixture")(function* (input: {
  readonly sessionId?: string;
  readonly workspacePaths: ReadonlyArray<string>;
  readonly metadataSessionId?: string;
  readonly corruptBlob?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-session-files-" });
  const profileDirectory = path.join(root, "profile");
  const acpDirectory = path.join(profileDirectory, "antigravity-acp");
  const conversations = path.join(acpDirectory, "conversations");
  const annotations = path.join(acpDirectory, "annotations");
  const sessionId = input.sessionId ?? SESSION_ID;
  const brain = path.join(acpDirectory, "brain", sessionId);
  const base = path.join(conversations, sessionId);
  const annotationFile = path.join(annotations, `${sessionId}.pbtxt`);

  yield* fs.makeDirectory(conversations, { recursive: true });
  yield* fs.makeDirectory(annotations, { recursive: true });
  yield* fs.makeDirectory(brain, { recursive: true });

  const blob = input.corruptBlob
    ? Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
    : encodeTrajectoryMetadata({
        sessionId: input.metadataSessionId ?? sessionId,
        workspaceUris: input.workspacePaths.map((entry) => NodeURL.pathToFileURL(entry).href),
      });
  writeNativeSessionDb(`${base}.db`, blob);
  yield* fs.writeFileString(`${base}.db-wal`, "wal");
  yield* fs.writeFileString(`${base}.db-shm`, "shm");
  yield* fs.writeFileString(path.join(brain, "output.txt"), "artifact");
  yield* fs.writeFileString(annotationFile, "annotation");

  return { root, profileDirectory, base, brain, annotationFile, sessionId };
});

it.layer(NodeServices.layer)("removeAntigravitySessionFiles", (it) => {
  it.effect(
    "removes Antigravity 1.5+ session files without a .meta sidecar when the DB matches cwd",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-antigravity-setup-" });
        const realCwd = yield* fs.realPath(cwd);
        const fixture = yield* makeNativeSessionFixture({
          workspacePaths: [realCwd, cwd],
        });

        yield* removeAntigravitySessionFiles({
          profileDirectory: fixture.profileDirectory,
          sessionId: fixture.sessionId,
          cwd,
        });

        expect(yield* fs.exists(`${fixture.base}.db`)).toBe(false);
        expect(yield* fs.exists(`${fixture.base}.db-wal`)).toBe(false);
        expect(yield* fs.exists(`${fixture.base}.db-shm`)).toBe(false);
        expect(yield* fs.exists(fixture.brain)).toBe(false);
        expect(yield* fs.exists(fixture.annotationFile)).toBe(false);
        expect(yield* fs.exists(path.dirname(fixture.base))).toBe(true);
      }),
  );

  it.effect("keeps a 1.5+ session DB whose metadata belongs to a different workspace", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const projectCwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-project-" });
      const helperCwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-helper-" });
      const fixture = yield* makeNativeSessionFixture({
        workspacePaths: [projectCwd],
      });

      yield* removeAntigravitySessionFiles({
        profileDirectory: fixture.profileDirectory,
        sessionId: fixture.sessionId,
        cwd: helperCwd,
      });

      expect(yield* fs.exists(`${fixture.base}.db`)).toBe(true);
      expect(yield* fs.exists(fixture.brain)).toBe(true);
      expect(yield* fs.exists(fixture.annotationFile)).toBe(true);
    }),
  );

  it.effect("keeps a 1.5+ session DB that also includes an additional workspace", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const helperCwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-helper-" });
      const attachmentsDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-attachments-" });
      const fixture = yield* makeNativeSessionFixture({
        workspacePaths: [helperCwd, attachmentsDir],
      });

      yield* removeAntigravitySessionFiles({
        profileDirectory: fixture.profileDirectory,
        sessionId: fixture.sessionId,
        cwd: helperCwd,
      });

      expect(yield* fs.exists(`${fixture.base}.db`)).toBe(true);
      expect(yield* fs.exists(fixture.brain)).toBe(true);
      expect(yield* fs.exists(fixture.annotationFile)).toBe(true);
    }),
  );
});

it.layer(NodeServices.layer)("antigravitySessionBelongsToOtherWorkspace", (it) => {
  it.effect("is true only when cwd is none of the session's recorded workspaces", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const checkout = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-checkout-" });
      const worktree = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-worktree-" });
      const attachmentsDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-attachments-" });
      const fixture = yield* makeNativeSessionFixture({
        workspacePaths: [checkout, attachmentsDir],
      });
      const belongsElsewhere = (cwd: string) =>
        antigravitySessionBelongsToOtherWorkspace({
          profileDirectory: fixture.profileDirectory,
          sessionId: fixture.sessionId,
          cwd,
        });

      expect(yield* belongsElsewhere(checkout)).toBe(false);
      expect(yield* belongsElsewhere(worktree)).toBe(true);
    }),
  );
});

it.layer(NodeServices.layer)("retireAntigravityRuntimeTempDirs", (it) => {
  it.effect("moves leftovers aside at once and deletes them, plus older retirees, later", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const parent = yield* fs.makeTempDirectoryScoped();
      const runtimeTemp = path.join(parent, "abc123");
      const orphan = path.join(runtimeTemp, "run-orphan", "_MEI123");
      yield* fs.makeDirectory(orphan, { recursive: true });
      yield* fs.writeFileString(path.join(orphan, "payload.bin"), "stale");
      yield* fs.makeDirectory(path.join(parent, "abc123.old-unfinished", "runtime"), {
        recursive: true,
      });
      yield* fs.makeDirectory(path.join(parent, "other-instance"));

      const removeRetired = yield* retireAntigravityRuntimeTempDirs(runtimeTemp);
      expect(yield* fs.exists(runtimeTemp)).toBe(false);
      const retired = (yield* fs.readDirectory(parent)).filter((entry) =>
        entry.startsWith("abc123.old-"),
      );
      expect(retired).toHaveLength(2);

      yield* removeRetired;
      expect((yield* fs.readDirectory(parent)).toSorted()).toEqual(["other-instance"]);
    }),
  );
});

const HOUR_MS = 60 * 60 * 1_000;
const DAY_MS = 24 * HOUR_MS;
const NOW_MS = Date.parse("2026-12-31T12:00:00.000Z");

const createSessionTree = Effect.fn("createSessionTree")(function* (input: {
  readonly profileDirectory: string;
  readonly sessionId: string;
  readonly ageMs: number;
  readonly childSessionId?: string;
  readonly swarmMemberSessionId?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const acp = path.join(input.profileDirectory, "antigravity-acp");
  const conversations = path.join(acp, "conversations");
  const annotations = path.join(acp, "annotations");
  const brain = path.join(acp, "brain", input.sessionId);
  const scratch = path.join(brain, "scratch");
  const sysGen = path.join(brain, ".system_generated");
  const steps = path.join(sysGen, "steps");
  const logs = path.join(sysGen, "logs");

  yield* fs.makeDirectory(conversations, { recursive: true });
  yield* fs.makeDirectory(annotations, { recursive: true });
  yield* fs.makeDirectory(scratch, { recursive: true });
  yield* fs.makeDirectory(steps, { recursive: true });
  yield* fs.makeDirectory(logs, { recursive: true });

  const dbPath = path.join(conversations, `${input.sessionId}.db`);
  const walPath = path.join(conversations, `${input.sessionId}.db-wal`);
  const annotationPath = path.join(annotations, `${input.sessionId}.pbtxt`);
  const artifactPath = path.join(brain, "plan.md");
  const scratchFile = path.join(scratch, "build.bin");
  const stepFile = path.join(steps, "step-1.txt");
  const transcriptFile = path.join(logs, "transcript.jsonl");

  yield* fs.writeFileString(dbPath, "sqlite-db");
  yield* fs.writeFileString(walPath, "sqlite-wal");
  yield* fs.writeFileString(annotationPath, "annotation");
  yield* fs.writeFileString(artifactPath, "# Top-level artifact\n");
  yield* fs.writeFileString(scratchFile, "ephemeral scratch");
  yield* fs.writeFileString(stepFile, "ephemeral step output");
  yield* fs.writeFileString(transcriptFile, "{}\n");

  const extraToAge: Array<string> = [];
  if (input.childSessionId !== undefined) {
    const subagentsDir = path.join(sysGen, "subagents");
    yield* fs.makeDirectory(subagentsDir, { recursive: true });
    const subagentFile = path.join(subagentsDir, `${input.childSessionId}.json`);
    yield* fs.writeFileString(
      subagentFile,
      JSON.stringify({ conversationId: input.childSessionId }),
    );
    extraToAge.push(subagentFile, subagentsDir);
  }
  if (input.swarmMemberSessionId !== undefined) {
    const swarmDir = path.join(sysGen, "swarm");
    yield* fs.makeDirectory(swarmDir, { recursive: true });
    const membersFile = path.join(swarmDir, "members.json");
    yield* fs.writeFileString(
      membersFile,
      JSON.stringify({
        members: {
          worker: { conversation_id: input.swarmMemberSessionId },
        },
      }),
    );
    extraToAge.push(membersFile, swarmDir);
  }

  const mtime = DateTime.toDateUtc(DateTime.makeUnsafe(NOW_MS - input.ageMs));
  // Set files first, then directories bottom-up so parent dir mtimes are not bumped back to now.
  for (const target of [
    dbPath,
    walPath,
    annotationPath,
    artifactPath,
    scratchFile,
    stepFile,
    transcriptFile,
    ...extraToAge,
    scratch,
    steps,
    logs,
    sysGen,
    brain,
  ]) {
    yield* fs.utimes(target, mtime, mtime);
  }

  return { dbPath, walPath, annotationPath, artifactPath, scratch, sysGen, brain };
});

it.layer(NodeServices.layer)("sweepAntigravityProfileState and log retention", (it) => {
  it.effect(
    "prunes inactive >24h scratch/.system_generated while preserving live sessions, recent sessions, referenced DBs, top-level artifacts, and native children",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-sweep-" }),
        );
        const profileDirectory = path.join(root, "profile");

        const liveId = "11111111-1111-4111-8111-111111111111";
        const liveChildId = "11111111-1111-4111-8111-222222222222";
        const recentId = "22222222-2222-4222-8222-222222222222";
        const referencedOldId = "33333333-3333-4333-8333-333333333333";
        const referencedSwarmChildId = "33333333-3333-4333-8333-444444444444";
        const settledChildId = "44444444-4444-4444-8444-444444444444";
        const deletedOldId = "55555555-5555-4555-8555-555555555555";
        const deletedRecentId = "55555555-5555-4555-8555-666666666666";
        const orphanOldId = "66666666-6666-4666-8666-666666666666";
        const orphanMidId = "66666666-6666-4666-8666-777777777777";

        const live = yield* createSessionTree({
          profileDirectory,
          sessionId: liveId,
          ageMs: 10 * DAY_MS,
          childSessionId: liveChildId,
        });
        const liveChild = yield* createSessionTree({
          profileDirectory,
          sessionId: liveChildId,
          ageMs: 10 * DAY_MS,
        });
        const recent = yield* createSessionTree({
          profileDirectory,
          sessionId: recentId,
          ageMs: 6 * HOUR_MS,
        });
        const referencedOld = yield* createSessionTree({
          profileDirectory,
          sessionId: referencedOldId,
          ageMs: ANTIGRAVITY_BRAIN_EPHEMERAL_MAX_AGE_MS + HOUR_MS,
          swarmMemberSessionId: referencedSwarmChildId,
        });
        const referencedSwarmChild = yield* createSessionTree({
          profileDirectory,
          sessionId: referencedSwarmChildId,
          ageMs: ANTIGRAVITY_ORPHAN_SESSION_MAX_AGE_MS + DAY_MS,
        });
        const settledChild = yield* createSessionTree({
          profileDirectory,
          sessionId: settledChildId,
          ageMs: ANTIGRAVITY_SETTLED_CHILD_EPHEMERAL_MAX_AGE_MS + HOUR_MS,
        });
        const deletedOld = yield* createSessionTree({
          profileDirectory,
          sessionId: deletedOldId,
          ageMs: ANTIGRAVITY_DELETED_SESSION_GRACE_MS + HOUR_MS,
        });
        const deletedRecent = yield* createSessionTree({
          profileDirectory,
          sessionId: deletedRecentId,
          ageMs: 2 * HOUR_MS,
        });
        const orphanOld = yield* createSessionTree({
          profileDirectory,
          sessionId: orphanOldId,
          ageMs: ANTIGRAVITY_ORPHAN_SESSION_MAX_AGE_MS + DAY_MS,
        });
        const orphanMid = yield* createSessionTree({
          profileDirectory,
          sessionId: orphanMidId,
          ageMs: 3 * DAY_MS,
        });

        const summary = yield* sweepAntigravityProfileState({
          profileDirectory,
          nowMs: NOW_MS,
          liveSessionIds: new Set([liveId]),
          referencedSessionIds: new Set([recentId, referencedOldId, settledChildId]),
          deletedSessionIds: new Set([deletedOldId, deletedRecentId]),
          settledDelegatedChildSessionIds: new Set([settledChildId]),
          canPruneOrphanedConversations: true,
        });

        expect(summary.sessionsRemoved).toBe(2);
        // Live session and its native child stay completely untouched.
        expect(yield* fs.exists(live.scratch)).toBe(true);
        expect(yield* fs.exists(live.sysGen)).toBe(true);
        expect(yield* fs.exists(liveChild.scratch)).toBe(true);
        expect(yield* fs.exists(liveChild.dbPath)).toBe(true);
        // Recent (<24h) session stays untouched.
        expect(yield* fs.exists(recent.scratch)).toBe(true);
        expect(yield* fs.exists(recent.sysGen)).toBe(true);
        // Inactive >24h referenced session loses scratch/.system_generated, keeps DB/annotation/artifact.
        expect(yield* fs.exists(referencedOld.scratch)).toBe(false);
        expect(yield* fs.exists(referencedOld.sysGen)).toBe(false);
        expect(yield* fs.exists(referencedOld.dbPath)).toBe(true);
        expect(yield* fs.exists(referencedOld.annotationPath)).toBe(true);
        expect(yield* fs.exists(referencedOld.artifactPath)).toBe(true);
        // Native swarm child of referenced root keeps its DB even if >7d old, loses ephemeral dirs.
        expect(yield* fs.exists(referencedSwarmChild.dbPath)).toBe(true);
        expect(yield* fs.exists(referencedSwarmChild.scratch)).toBe(false);
        expect(yield* fs.exists(referencedSwarmChild.sysGen)).toBe(false);
        // Settled delegated child (>4h, <24h) loses scratch/.system_generated, keeps DB for t3_thread_send resume.
        expect(yield* fs.exists(settledChild.scratch)).toBe(false);
        expect(yield* fs.exists(settledChild.sysGen)).toBe(false);
        expect(yield* fs.exists(settledChild.dbPath)).toBe(true);
        expect(yield* fs.exists(settledChild.artifactPath)).toBe(true);
        // Deleted thread >24h is removed completely; deleted thread <24h waits for grace window.
        expect(yield* fs.exists(deletedOld.dbPath)).toBe(false);
        expect(yield* fs.exists(deletedOld.walPath)).toBe(false);
        expect(yield* fs.exists(deletedOld.annotationPath)).toBe(false);
        expect(yield* fs.exists(deletedOld.brain)).toBe(false);
        expect(yield* fs.exists(deletedRecent.dbPath)).toBe(true);
        expect(yield* fs.exists(deletedRecent.brain)).toBe(true);
        // Unreferenced orphan >7d is removed completely; 3d-old unreferenced keeps DB while pruning scratch/.system_generated.
        expect(yield* fs.exists(orphanOld.dbPath)).toBe(false);
        expect(yield* fs.exists(orphanOld.brain)).toBe(false);
        expect(yield* fs.exists(orphanMid.dbPath)).toBe(true);
        expect(yield* fs.exists(orphanMid.artifactPath)).toBe(true);
        expect(yield* fs.exists(orphanMid.scratch)).toBe(false);
        expect(yield* fs.exists(orphanMid.sysGen)).toBe(false);
      }),
  );

  it.effect(
    "keeps conversation DBs when orphan pruning is disabled (unproven references) while still pruning ephemeral brain dirs",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-unproven-" }),
        );
        const profileDirectory = path.join(root, "profile");
        const sessionId = "77777777-7777-4777-8777-777777777777";
        const tree = yield* createSessionTree({
          profileDirectory,
          sessionId,
          ageMs: 30 * DAY_MS,
        });

        const summary = yield* sweepAntigravityProfileState({
          profileDirectory,
          nowMs: NOW_MS,
          liveSessionIds: new Set(),
          referencedSessionIds: new Set(),
          deletedSessionIds: new Set(),
          settledDelegatedChildSessionIds: new Set(),
          canPruneOrphanedConversations: false,
        });

        expect(summary.sessionsRemoved).toBe(0);
        expect(summary.ephemeralDirsRemoved).toBe(2);
        expect(yield* fs.exists(tree.scratch)).toBe(false);
        expect(yield* fs.exists(tree.sysGen)).toBe(false);
        expect(yield* fs.exists(tree.dbPath)).toBe(true);
        expect(yield* fs.exists(tree.annotationPath)).toBe(true);
        expect(yield* fs.exists(tree.artifactPath)).toBe(true);
      }),
  );

  it.effect(
    "enforces age, file-count, and size bounds on antigravity-acp/log without touching active or freshly written logs (#4787)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-logs-" }),
        );
        const profileDirectory = path.join(root, "profile");
        const logDir = path.join(profileDirectory, "antigravity-acp", "log");
        yield* fs.makeDirectory(logDir, { recursive: true });

        const writeLog = (name: string, ageMs: number, bytes = 64) =>
          Effect.gen(function* () {
            const target = path.join(logDir, name);
            yield* fs.writeFileString(target, "x".repeat(bytes));
            const mtime = DateTime.toDateUtc(DateTime.makeUnsafe(NOW_MS - ageMs));
            yield* fs.utimes(target, mtime, mtime);
            return target;
          });

        const activeOldLog = yield* writeLog(
          "acp-server-t3-active.log",
          ANTIGRAVITY_LOG_MAX_AGE_MS + 10 * HOUR_MS,
          256,
        );
        const expiredLog = yield* writeLog(
          "acp-server-t3-expired.log",
          ANTIGRAVITY_LOG_MAX_AGE_MS + HOUR_MS,
          128,
        );
        const freshLog = yield* writeLog(
          "acp-server-t3-fresh.log",
          ANTIGRAVITY_LOG_ACTIVE_GRACE_MS - 60_000,
          128,
        );
        const newestClosed = yield* writeLog("acp-server-t3-closed-1.log", 2 * HOUR_MS, 100);
        const secondClosed = yield* writeLog("acp-server-t3-closed-2.log", 3 * HOUR_MS, 100);
        const overCountClosed = yield* writeLog("acp-server-t3-closed-3.log", 4 * HOUR_MS, 100);
        const overBytesClosed = yield* writeLog("acp-server-t3-closed-4.log", 5 * HOUR_MS, 100);
        const nonLogFile = yield* writeLog("notes.txt", 10 * DAY_MS, 32);

        const activeScope = yield* Scope.make();
        yield* registerActiveAntigravityLogFile(activeOldLog).pipe(
          Effect.provideService(Scope.Scope, activeScope),
        );

        const firstPass = yield* pruneAntigravityAcpLogs({
          profileDirectory,
          nowMs: NOW_MS,
          maxFiles: 2,
          maxBytes: 250,
        });

        expect(firstPass.logsRemoved).toBe(3);
        expect(yield* fs.exists(activeOldLog)).toBe(true);
        expect(yield* fs.exists(freshLog)).toBe(true);
        expect(yield* fs.exists(newestClosed)).toBe(true);
        expect(yield* fs.exists(secondClosed)).toBe(true);
        expect(yield* fs.exists(expiredLog)).toBe(false);
        expect(yield* fs.exists(overCountClosed)).toBe(false);
        expect(yield* fs.exists(overBytesClosed)).toBe(false);
        expect(yield* fs.exists(nonLogFile)).toBe(true);

        // Once the live runtime's scope closes, its old log is eligible on the next sweep.
        yield* Scope.close(activeScope, Exit.void);
        const secondPass = yield* pruneAntigravityAcpLogs({
          profileDirectory,
          nowMs: NOW_MS,
          maxFiles: 2,
          maxBytes: 250,
        });
        expect(secondPass.logsRemoved).toBe(1);
        expect(yield* fs.exists(activeOldLog)).toBe(false);
      }),
  );

  it.effect(
    "removeAntigravityOwnedSessionFiles ignores symlinks and removes real session files",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-owned-" }),
        );
        const profileDirectory = path.join(root, "profile");
        const sessionId = "88888888-8888-4888-8888-888888888888";
        const tree = yield* createSessionTree({
          profileDirectory,
          sessionId,
          ageMs: HOUR_MS,
        });

        const result = yield* removeAntigravityOwnedSessionFiles({
          profileDirectory,
          sessionId,
        });
        expect(result.removedAny).toBe(true);
        expect(yield* fs.exists(tree.dbPath)).toBe(false);
        expect(yield* fs.exists(tree.walPath)).toBe(false);
        expect(yield* fs.exists(tree.annotationPath)).toBe(false);
        expect(yield* fs.exists(tree.brain)).toBe(false);
      }),
  );
});
