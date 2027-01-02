import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CheckpointRef,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { PROVENANCE_GIT_NOTES_REF, PROVENANCE_SCHEMA_VERSION } from "@t3tools/contracts/provenance";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { readCommitNote } from "./gitNotes.ts";
import * as ProvenanceService from "./ProvenanceService.ts";

const TEST_ENV_ID = EnvironmentId.make("env-test-5090");

const makeTestLayer = () => {
  const dbLayer = SqlitePersistence.layerMemory;
  const vcsLayer = VcsProcess.layer;
  const envLayer = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
    getEnvironmentId: Effect.succeed(TEST_ENV_ID),
  });
  return ProvenanceService.layer.pipe(
    Layer.provideMerge(dbLayer),
    Layer.provideMerge(vcsLayer),
    Layer.provideMerge(envLayer),
    Layer.provideMerge(NodeServices.layer),
  );
};

const git = (cwd: string, args: ReadonlyArray<string>) =>
  VcsProcess.VcsProcess.pipe(
    Effect.flatMap((vcs) =>
      vcs.run({
        operation: "ProvenanceService.test.git",
        command: "git",
        args,
        cwd,
      }),
    ),
  );

const initTempRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-prov-repo-" });
  const repoDir = yield* fs.realPath(dir);
  yield* git(repoDir, ["init", "-b", "main"]);
  yield* git(repoDir, ["config", "user.email", "test@example.com"]);
  yield* git(repoDir, ["config", "user.name", "Test User"]);
  yield* fs.writeFileString(
    path.join(repoDir, "app.ts"),
    ["export function greet() {", '  return "hello";', "}", ""].join("\n"),
  );
  yield* git(repoDir, ["add", "app.ts"]);
  yield* git(repoDir, ["commit", "-m", "chore: initial commit"]);
  return repoDir;
});

describe("ProvenanceService", () => {
  it.live(
    "records grandchild->captain->root lineage, diff line spans, Tandem moments, binds commits to local Git Notes, and serves blame/file/commit lookups",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sql = yield* SqlClient.SqlClient;
        const service = yield* ProvenanceService.ProvenanceService;

        const repoDir = yield* initTempRepo;
        const recordingsDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-prov-tandem-" });

        const turnRequestedIso = "2027-01-02T01:16:00.000Z";
        const turnCompletedIso = "2027-01-02T01:17:00.000Z";
        const recStartMs = Date.parse("2027-01-02T01:10:00.000Z");
        const recFolder = path.join(recordingsDir, "655 — 2027-01-02 — d92e9aac");
        yield* fs.makeDirectory(recFolder, { recursive: true });
        yield* fs.writeFileString(
          path.join(recFolder, "meta.json"),
          JSON.stringify({
            id: "d92e9aac-701b-430f-9545-051d0a7d10aa",
            title: "Recording 655",
            startedAtMs: recStartMs,
            updatedAtMs: recStartMs + 900_000,
            durationSeconds: 900,
          }),
        );
        yield* fs.writeFileString(
          path.join(recFolder, "transcript.jsonl"),
          JSON.stringify({
            id: "sec-1059",
            start: 330,
            atMs: recStartMs + 330_000,
            isFinal: true,
            speakerLabel: "🎩",
            text: "Make every code change trace back to the recording.",
          }),
        );

        // Seed 3-level hierarchy: root (Chief) -> captain -> grandchild worker.
        const rootId = ThreadId.make("thread-chief");
        const captainId = ThreadId.make("thread-captain");
        const workerId = ThreadId.make("thread-worker");
        const seedThread = (
          id: ThreadId,
          title: string,
          createdBy: "user" | "agent",
          parentThreadId: ThreadId | null,
          captain: boolean,
        ) =>
          sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              created_at, updated_at, payload_json
            ) VALUES (
              ${id}, 'proj-1', ${title}, 'antigravity', 'full-access', 'default',
              '2027-01-02T01:00:00.000Z', '2027-01-02T01:15:00.000Z',
              ${JSON.stringify({
                id,
                title,
                createdBy,
                captain,
                lineage: {
                  parentThreadId,
                  rootThreadId: rootId,
                  relationshipToParent: parentThreadId === null ? null : "subagent",
                },
              })}
            )
          `;
        yield* seedThread(rootId, "chief", "user", null, true);
        yield* seedThread(captainId, "captain t3", "user", rootId, true);
        yield* seedThread(workerId, "Implement #5090", "agent", captainId, false);

        const captainHumanMsgId = MessageId.make("msg-human-captain");
        yield* sql`
          INSERT INTO orchestration_v2_projection_messages (
            message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
          ) VALUES (
            ${captainHumanMsgId}, ${captainId}, NULL, NULL, 'user', 0,
            '2027-01-02T01:15:05.000Z', '2027-01-02T01:15:05.000Z',
            ${JSON.stringify({
              id: captainHumanMsgId,
              role: "user",
              createdBy: "user",
              text: "Track end-to-end provenance across all providers.",
              createdAt: "2027-01-02T01:15:05.000Z",
            })}
          )
        `;
        const workerDelegationMsgId = MessageId.make("msg-agent-worker");
        yield* sql`
          INSERT INTO orchestration_v2_projection_messages (
            message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
          ) VALUES (
            ${workerDelegationMsgId}, ${workerId}, NULL, NULL, 'user', 0,
            '2027-01-02T01:15:50.000Z', '2027-01-02T01:15:50.000Z',
            ${JSON.stringify({
              id: workerDelegationMsgId,
              role: "user",
              createdBy: "agent",
              text: "Act as implementation sub-agent for #5090.",
              createdAt: "2027-01-02T01:15:50.000Z",
            })}
          )
        `;

        // Simulate baseline ref at initial commit and a turn checkpoint ref after editing app.ts lines 2..4.
        const headSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const baselineRef = CheckpointRef.make("refs/t3/test/baseline");
        const turnRef = CheckpointRef.make("refs/t3/test/turn-1");
        yield* git(repoDir, ["update-ref", baselineRef, headSha]);

        yield* fs.writeFileString(
          path.join(repoDir, "app.ts"),
          [
            "export function greet() {",
            '  const greeting = "hello tandem";',
            "  return greeting;",
            "}",
            "",
          ].join("\n"),
        );
        yield* git(repoDir, ["add", "app.ts"]);
        const treeSha = (yield* git(repoDir, ["write-tree"])).stdout.trim();
        const snapshotSha = (yield* git(repoDir, [
          "commit-tree",
          treeSha,
          "-p",
          headSha,
          "-m",
          "checkpoint",
        ])).stdout.trim();
        yield* git(repoDir, ["update-ref", turnRef, snapshotSha]);

        const recorded = yield* service.recordTurn({
          threadId: workerId,
          runId: RunId.make("run-5090-1"),
          scopeId: "scope-root",
          cwd: repoDir,
          checkpointRef: turnRef,
          baselineRef,
          userMessageId: workerDelegationMsgId,
          providerInstanceId: ProviderInstanceId.make("antigravity_sl"),
          model: "gemini-4-neon",
          requestedAt: DateTime.makeUnsafe(turnRequestedIso),
          completedAt: DateTime.makeUnsafe(turnCompletedIso),
          recordingsDir,
        });

        assert.isNotNull(recorded);
        assert.strictEqual(recorded!.schemaVersion, PROVENANCE_SCHEMA_VERSION);
        assert.strictEqual(recorded!.kind, "turn");
        assert.isNull(recorded!.commitSha);
        assert.strictEqual(recorded!.rootThreadId, rootId);
        assert.strictEqual(recorded!.rootThreadLink, `t3-thread://v2/${TEST_ENV_ID}/${rootId}`);
        assert.deepStrictEqual(
          recorded!.ancestorChain.map((node) => `${node.role}:${node.title}`),
          ["captain:chief", "captain:captain t3", "worker:Implement #5090"],
        );
        assert.strictEqual(
          recorded!.promptText,
          "Track end-to-end provenance across all providers.",
        );
        assert.deepStrictEqual(recorded!.fileRanges, [
          { path: "app.ts", startLine: 2, endLine: 3 },
        ]);
        assert.strictEqual(recorded!.tandemMoments.length, 1);
        assert.include(recorded!.tandemMoments[0]!.url, "d92e9aac-701b-430f-9545-051d0a7d10aa");

        // Uncommitted lookup immediately finds the turn on line 2!
        const beforeCommitLookup = yield* service.lookup({
          cwd: repoDir,
          relativePath: "app.ts",
          line: 2,
        });
        assert.strictEqual(beforeCommitLookup.entries.length, 1);
        assert.strictEqual(beforeCommitLookup.entries[0]!.kind, "turn");

        // Commit the staged edit and bind commit provenance automatically.
        yield* git(repoDir, ["commit", "-m", "feat: greet tandem"]);
        const commitSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const bound = yield* service.bindCommit({ cwd: repoDir, commitSha });

        assert.isTrue(bound.bound);
        assert.strictEqual(bound.boundTurnCount, 1);
        assert.isTrue(bound.noteWritten);
        assert.strictEqual(bound.notesPrivacyMode, "local");
        assert.strictEqual(bound.entry?.kind, "commit");
        assert.strictEqual(bound.entry?.commitSha, commitSha);

        // Verify Git Note exists locally, rewriteRef is local-only, and ZERO remote push refspecs exist.
        const noteEntries = yield* readCommitNote({ cwd: repoDir, commitSha });
        assert.strictEqual(noteEntries.length, 1);
        assert.strictEqual(
          noteEntries[0]!.promptText,
          "Track end-to-end provenance across all providers.",
        );
        const rewriteRefs = (yield* git(repoDir, [
          "config",
          "--local",
          "--get-all",
          "notes.rewriteRef",
        ])).stdout;
        assert.include(rewriteRefs, PROVENANCE_GIT_NOTES_REF);
        const localConfig = (yield* git(repoDir, ["config", "--local", "--list"])).stdout;
        assert.notInclude(localConfig, "remote.");

        // Blame lookup on line 2 returns the bound commit with merged SQLite + Git Notes!
        const blameLookup = yield* service.lookup({
          cwd: repoDir,
          relativePath: "app.ts",
          line: 2,
        });
        assert.strictEqual(blameLookup.source, "merged");
        assert.strictEqual(blameLookup.entries.length, 1);
        assert.strictEqual(blameLookup.entries[0]!.kind, "commit");
        assert.strictEqual(blameLookup.entries[0]!.commitSha, commitSha);

        // Hook install -> status -> uninstall preserves existing hook lines.
        const hookPath = path.join(repoDir, ".git", "hooks", "post-commit");
        yield* fs.writeFileString(hookPath, "#!/bin/sh\necho custom-hook\n");
        const installed = yield* service.installHook(repoDir);
        assert.strictEqual(installed.action, "installed");
        assert.isTrue((yield* service.hookStatus(repoDir)).installed);
        const hookContents = yield* fs.readFileString(hookPath);
        assert.include(hookContents, "echo custom-hook");
        assert.include(hookContents, "t3 provenance bind-commit HEAD");

        const uninstalled = yield* service.uninstallHook(repoDir);
        assert.strictEqual(uninstalled.action, "uninstalled");
        assert.isFalse((yield* service.hookStatus(repoDir)).installed);
        assert.include(yield* fs.readFileString(hookPath), "echo custom-hook");
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );

  it.live("honors strict client/public repo scrub and off privacy policies for Git Notes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const service = yield* ProvenanceService.ProvenanceService;
      const repoDir = yield* initTempRepo;

      // Scrub mode: strips private prompts, thread links, and Tandem moments from Git Notes.
      yield* git(repoDir, ["config", "--local", "t3.provenance.notes", "scrub"]);
      yield* fs.writeFileString(path.join(repoDir, "app.ts"), 'export const x = "scrubbed";\n');
      yield* git(repoDir, ["add", "app.ts"]);
      yield* git(repoDir, ["commit", "-m", "feat: client change"]);
      const commitSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();

      const bound = yield* service.bindCommit({
        cwd: repoDir,
        commitSha,
        threadId: ThreadId.make("client-thread"),
      });
      assert.isTrue(bound.bound);
      assert.isTrue(bound.noteWritten);
      assert.strictEqual(bound.notesPrivacyMode, "scrub");

      const noteEntries = yield* readCommitNote({ cwd: repoDir, commitSha });
      assert.strictEqual(noteEntries.length, 1);
      assert.strictEqual(noteEntries[0]!.threadLink, "t3-thread://redacted");
      assert.isNull(noteEntries[0]!.promptText);
      assert.deepStrictEqual(noteEntries[0]!.tandemMoments, []);
      assert.deepStrictEqual(noteEntries[0]!.fileRanges, [
        { path: "app.ts", startLine: 1, endLine: 1 },
      ]);

      // Off mode: writes zero Git Notes while keeping SQLite record locally.
      yield* git(repoDir, ["config", "--local", "t3.provenance.notes", "off"]);
      yield* fs.writeFileString(path.join(repoDir, "app.ts"), 'export const x = "off";\n');
      yield* git(repoDir, ["add", "app.ts"]);
      yield* git(repoDir, ["commit", "-m", "feat: no notes"]);
      const commitSha2 = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
      const boundOff = yield* service.bindCommit({
        cwd: repoDir,
        commitSha: commitSha2,
        threadId: ThreadId.make("client-thread"),
      });
      assert.isTrue(boundOff.bound);
      assert.isFalse(boundOff.noteWritten);
      assert.strictEqual(boundOff.notesPrivacyMode, "off");
      assert.deepStrictEqual(yield* readCommitNote({ cwd: repoDir, commitSha: commitSha2 }), []);
    }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );
});
