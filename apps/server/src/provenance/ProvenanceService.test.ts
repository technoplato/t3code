import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CheckpointRef,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  HttpsUrl,
  PROVENANCE_GIT_NOTES_REF,
  PROVENANCE_SCHEMA_VERSION,
} from "@t3tools/contracts/provenance";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import { readCommitNote } from "./gitNotes.ts";
import * as ProvenanceService from "./ProvenanceService.ts";
import * as ProvenanceStore from "./ProvenanceStore.ts";

const TEST_ENV_ID = EnvironmentId.make("env-test-5090");

const makeTestLayer = (options?: { readonly allowedRoots?: ReadonlyArray<string> | undefined }) => {
  const dbLayer = SqlitePersistence.layerMemory;
  const vcsLayer = VcsProcess.layer;
  const envLayer = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
    getEnvironmentId: Effect.succeed(TEST_ENV_ID),
  });
  const baseService =
    options?.allowedRoots === undefined
      ? ProvenanceService.layer
      : ProvenanceService.layer.pipe(
          Layer.provide(
            Layer.succeed(KnownWorkspaces.KnownWorkspaces, {
              contains: (candidate) =>
                Effect.succeed(options.allowedRoots!.some((root) => candidate.startsWith(root))),
              assertContains: (cwd) =>
                options.allowedRoots!.some((root) => cwd.startsWith(root))
                  ? Effect.void
                  : Effect.fail(new KnownWorkspaces.UnknownWorkspaceError({ cwd })),
            }),
          ),
        );
  return baseService.pipe(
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

const createCheckpointRef = (repoDir: string, ref: CheckpointRef, parentSha: string) =>
  Effect.gen(function* () {
    const treeSha = (yield* git(repoDir, ["write-tree"])).stdout.trim();
    const snapshotSha = (yield* git(repoDir, [
      "commit-tree",
      treeSha,
      "-p",
      parentSha,
      "-m",
      "checkpoint",
    ])).stdout.trim();
    yield* git(repoDir, ["update-ref", ref, snapshotSha]);
    return snapshotSha;
  });

describe("ProvenanceService", () => {
  it.live(
    "decodes real ThreadCaptain objects, finds human prompts past >30 agent messages under strict delegation cutoffs, anchors Tandem to the human prompt, fails closed on notes by default, and supports local notes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sql = yield* SqlClient.SqlClient;
        const service = yield* ProvenanceService.ProvenanceService;

        const repoDir = yield* initTempRepo;
        const recordingsDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-prov-tandem-" });

        // Human spoke at 01:15:00Z, typed prompt at 01:15:05Z; delegated child runs 25 min later (01:40Z).
        // Tandem segment at 01:40Z is unrelated chatter and MUST NOT be attached!
        const recStartMs = Date.parse("2027-01-02T01:10:00.000Z");
        const recFolder = path.join(recordingsDir, "655 — 2027-01-02 — d92e9aac");
        yield* fs.makeDirectory(recFolder, { recursive: true });
        yield* fs.writeFileString(
          path.join(recFolder, "meta.json"),
          JSON.stringify({
            id: "d92e9aac-701b-430f-9545-051d0a7d10aa",
            title: "Recording 655",
            startedAtMs: recStartMs,
            updatedAtMs: recStartMs + 3_600_000,
            durationSeconds: 3600,
          }),
        );
        yield* fs.writeFileString(
          path.join(recFolder, "transcript.jsonl"),
          [
            JSON.stringify({
              id: "sec-prompt",
              start: 300,
              atMs: recStartMs + 300_000, // 01:15:00Z (right before 01:15:05Z human prompt!)
              isFinal: true,
              speaker: 18,
              speakerLabel: "🎩",
              text: "Make every code change trace back to the recording.",
            }),
            JSON.stringify({
              id: "sec-late-unrelated",
              start: 1800,
              atMs: recStartMs + 1_800_000, // 01:40:00Z (unrelated chatter during worker finish)
              isFinal: true,
              speaker: 18,
              speakerLabel: "🎩",
              text: "Completely unrelated dinner conversation.",
            }),
          ].join("\n"),
        );

        // Seed 3-level hierarchy using REAL production ThreadCaptain objects.
        const rootId = ThreadId.make("thread-chief");
        const captainId = ThreadId.make("thread-captain");
        const workerId = ThreadId.make("thread-worker");
        const seedThread = (
          id: ThreadId,
          title: string,
          createdBy: "user" | "agent",
          createdAt: string,
          parentThreadId: ThreadId | null,
          captain: { readonly promotedAt: string; readonly kind?: "chief" | "project" } | null,
        ) =>
          sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              created_at, updated_at, payload_json
            ) VALUES (
              ${id}, 'proj-1', ${title}, 'antigravity', 'full-access', 'default',
              ${createdAt}, ${createdAt},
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
        yield* seedThread(rootId, "chief", "user", "2027-01-02T01:00:00.000Z", null, {
          promotedAt: "2027-01-02T01:00:00.000Z",
          kind: "chief",
        });
        yield* seedThread(captainId, "captain t3", "user", "2027-01-02T01:05:00.000Z", rootId, {
          promotedAt: "2027-01-02T01:05:00.000Z",
          kind: "project",
        });
        yield* seedThread(
          workerId,
          "Implement #5090",
          "agent",
          "2027-01-02T01:15:50.000Z",
          captainId,
          null,
        );
        yield* sql`
          INSERT INTO orchestration_v2_projection_subagents (
            subagent_id, thread_id, parent_node_id, provider, child_thread_id,
            origin, status, started_at, updated_at, payload_json
          ) VALUES (
            'sub-1', ${captainId}, 'node-1', 'antigravity', ${workerId},
            'delegated', 'running', '2027-01-02T01:15:50.000Z', '2027-01-02T01:15:50.000Z', '{}'
          )
        `;

        // Older chief chatter + Michael's real prompt on captain + 35 busy agent messages + future prompt!
        const insertMsg = (
          id: string,
          threadId: ThreadId,
          createdBy: "user" | "agent",
          createdAt: string,
          text: string,
        ) =>
          sql`
            INSERT INTO orchestration_v2_projection_messages (
              message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
            ) VALUES (
              ${id}, ${threadId}, NULL, NULL, 'user', 0, ${createdAt}, ${createdAt},
              ${JSON.stringify({ id, role: "user", createdBy, text, createdAt })}
            )
          `;
        yield* insertMsg(
          "msg-chief-old",
          rootId,
          "user",
          "2027-01-02T01:01:00.000Z",
          "Old chief kickoff chatter.",
        );
        yield* insertMsg(
          "msg-human-captain",
          captainId,
          "user",
          "2027-01-02T01:15:05.000Z",
          "Track end-to-end provenance across all providers.",
        );
        // 35 agent/cloudbuild messages between 01:15:10 and 01:15:45 (would overflow a naive LIMIT 25!)
        for (let i = 0; i < 35; i += 1) {
          const sec = String(10 + i).padStart(2, "0");
          yield* insertMsg(
            `msg-agent-noise-${i}`,
            captainId,
            "agent",
            `2027-01-02T01:15:${sec}.000Z`,
            `[cloudbuild] status update ${i}`,
          );
        }
        // Future human prompt sent to captain AFTER worker was delegated (01:20:00Z) — MUST NOT leak!
        yield* insertMsg(
          "msg-future-captain",
          captainId,
          "user",
          "2027-01-02T01:20:00.000Z",
          "Future unrelated request sent after delegation.",
        );
        const workerDelegationMsgId = MessageId.make("msg-agent-worker");
        yield* insertMsg(
          workerDelegationMsgId,
          workerId,
          "agent",
          "2027-01-02T01:15:50.000Z",
          "Act as implementation sub-agent for #5090.",
        );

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
        yield* createCheckpointRef(repoDir, turnRef, headSha);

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
          requestedAt: DateTime.makeUnsafe("2027-01-02T01:16:00.000Z"),
          completedAt: DateTime.makeUnsafe("2027-01-02T01:40:30.000Z"),
          recordingsDir,
        });

        assert.isNotNull(recorded);
        assert.strictEqual(recorded!.schemaVersion, PROVENANCE_SCHEMA_VERSION);
        assert.strictEqual(recorded!.rootThreadId, rootId);
        assert.deepStrictEqual(
          recorded!.ancestorChain.map((node) => `${node.role}:${node.title}`),
          ["captain:chief", "captain:captain t3", "worker:Implement #5090"],
        );
        // Closest human prompt (captain) ranks FIRST, past 35 agent messages, ignoring future prompt!
        assert.strictEqual(
          recorded!.promptText,
          "Track end-to-end provenance across all providers.",
        );
        assert.isFalse(recorded!.prompts.some((p) => p.text.includes("Future unrelated request")));
        // Tandem matched the 01:15:00Z prompt moment, NOT the 01:40:00Z worker completion chatter!
        assert.strictEqual(recorded!.tandemMoments.length, 1);
        assert.include(recorded!.tandemMoments[0]!.excerpt, "trace back to the recording");
        assert.notInclude(recorded!.tandemMoments[0]!.excerpt, "dinner conversation");

        // Commit WITHOUT configuring `t3.provenance.notes` -> FAILS CLOSED (off, zero Git Notes)!
        yield* git(repoDir, ["commit", "-m", "feat: greet tandem"]);
        const commitSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const boundDefault = yield* service.bindCommit({ cwd: repoDir, commitSha });
        assert.isTrue(boundDefault.bound);
        assert.isFalse(boundDefault.noteWritten);
        assert.strictEqual(boundDefault.notesPrivacyMode, "off");
        assert.deepStrictEqual(yield* readCommitNote({ cwd: repoDir, commitSha }), []);

        // Now explicitly opt into `t3.provenance.notes = local` and verify local-only Git Notes.
        yield* git(repoDir, ["config", "--local", "t3.provenance.notes", "local"]);
        yield* fs.writeFileString(path.join(repoDir, "app.ts"), "export const v = 2;\n");
        yield* git(repoDir, ["add", "app.ts"]);
        yield* git(repoDir, ["commit", "-m", "feat: local note"]);
        const localSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const boundLocal = yield* service.bindCommit({
          cwd: repoDir,
          commitSha: localSha,
          threadId: workerId,
          recordingsDir,
        });
        assert.isTrue(boundLocal.bound);
        assert.isTrue(boundLocal.noteWritten);
        assert.strictEqual(boundLocal.notesPrivacyMode, "local");
        const noteEntries = yield* readCommitNote({ cwd: repoDir, commitSha: localSha });
        assert.strictEqual(noteEntries.length, 1);
        const rewriteRefs = (yield* git(repoDir, [
          "config",
          "--local",
          "--get-all",
          "notes.rewriteRef",
        ])).stdout;
        assert.include(rewriteRefs, PROVENANCE_GIT_NOTES_REF);
        const localConfig = (yield* git(repoDir, ["config", "--local", "--list"])).stdout;
        assert.notInclude(localConfig, "remote.");
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );

  it.live(
    "serializes scrubbed notes strictly by allow-list with zero tandem/scribe/local-path leaks",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const service = yield* ProvenanceService.ProvenanceService;
        const repoDir = yield* initTempRepo;

        yield* git(repoDir, ["config", "--local", "t3.provenance.notes", "scrub"]);
        yield* fs.writeFileString(path.join(repoDir, "app.ts"), 'export const x = "scrubbed";\n');
        yield* git(repoDir, ["add", "app.ts"]);
        yield* git(repoDir, ["commit", "-m", "feat: client change"]);
        const commitSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();

        const bound = yield* service.bindCommit({
          cwd: repoDir,
          commitSha,
          threadId: ThreadId.make("client-thread-secret"),
        });
        assert.isTrue(bound.bound);
        assert.isTrue(bound.noteWritten);
        assert.strictEqual(bound.notesPrivacyMode, "scrub");

        // Inspect RAW git notes JSON string directly!
        const rawNote = (yield* git(repoDir, [
          "notes",
          `--ref=${PROVENANCE_GIT_NOTES_REF}`,
          "show",
          commitSha,
        ])).stdout;
        assert.notMatch(rawNote, /tandem|scribe|\/Users\/|\/var\/|\/tmp\/|client-thread-secret/i);
        assert.notInclude(rawNote, "repoDir");
        assert.notInclude(rawNote, "checkpointRef");
        assert.notInclude(rawNote, "providerInstanceId");
        assert.notInclude(rawNote, "tandemMoments");

        // Decoded entry materializes safely with redacted thread links.
        const decoded = yield* readCommitNote({ cwd: repoDir, commitSha });
        assert.strictEqual(decoded.length, 1);
        assert.strictEqual(decoded[0]!.threadLink, "t3-thread://redacted");
        assert.deepStrictEqual(decoded[0]!.fileRanges, [
          { path: "app.ts", startLine: 1, endLine: 1 },
        ]);
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );

  it.live(
    "isolates sibling worktrees, ignores empty merge commits, binds split commits per-file, binds mid-turn commits, supports cherry-pick/patch-id fallback, and ranks git blame FIRST",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const service = yield* ProvenanceService.ProvenanceService;

        const repoA = yield* initTempRepo;
        const worktreeParent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-prov-wt-" });
        const repoB = path.join(worktreeParent, "wt-b");
        yield* git(repoA, ["worktree", "add", "-b", "branch-b", repoB]);
        const realRepoB = yield* fs.realPath(repoB);

        // 1) Multi-file turn in repoA editing a.ts and b.ts
        const baseA = (yield* git(repoA, ["rev-parse", "HEAD"])).stdout.trim();
        const baseRefA = CheckpointRef.make("refs/t3/test/wt-base-a");
        const turnRefA = CheckpointRef.make("refs/t3/test/wt-turn-a");
        yield* git(repoA, ["update-ref", baseRefA, baseA]);
        yield* fs.writeFileString(path.join(repoA, "a.ts"), "export const a = 1;\n");
        yield* fs.writeFileString(path.join(repoA, "b.ts"), "export const b = 2;\n");
        yield* git(repoA, ["add", "a.ts", "b.ts"]);
        yield* createCheckpointRef(repoA, turnRefA, baseA);
        yield* git(repoA, ["reset"]);

        const turnA = yield* service.recordTurn({
          threadId: ThreadId.make("thread-a"),
          runId: RunId.make("run-a"),
          scopeId: "scope-a",
          cwd: repoA,
          checkpointRef: turnRefA,
          baselineRef: baseRefA,
          providerInstanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5",
          requestedAt: DateTime.makeUnsafe("2027-01-02T02:00:00.000Z"),
          completedAt: DateTime.makeUnsafe("2027-01-02T02:00:30.000Z"),
        });
        assert.isNotNull(turnA);

        // Worktree isolation: committing a.ts in sibling worktree repoB MUST NOT steal repoA's turn!
        yield* fs.writeFileString(path.join(realRepoB, "a.ts"), "export const fromB = true;\n");
        yield* git(realRepoB, ["add", "a.ts"]);
        yield* git(realRepoB, ["commit", "-m", "feat: commit from worktree B"]);
        const shaB = (yield* git(realRepoB, ["rev-parse", "HEAD"])).stdout.trim();
        const boundB = yield* service.bindCommit({ cwd: realRepoB, commitSha: shaB });
        assert.isFalse(boundB.bound);

        // Empty merge commit in repoA MUST NOT swallow uncommitted turnA!
        yield* git(repoA, ["commit", "--allow-empty", "-m", "chore: empty merge simulation"]);
        const emptySha = (yield* git(repoA, ["rev-parse", "HEAD"])).stdout.trim();
        const boundEmpty = yield* service.bindCommit({ cwd: repoA, commitSha: emptySha });
        assert.isFalse(boundEmpty.bound);

        // Split commits in repoA: Commit 1 commits ONLY a.ts; Commit 2 later commits b.ts!
        yield* git(repoA, ["add", "a.ts"]);
        yield* git(repoA, ["commit", "-m", "feat: commit a only"]);
        const shaA1 = (yield* git(repoA, ["rev-parse", "HEAD"])).stdout.trim();
        const boundA1 = yield* service.bindCommit({ cwd: repoA, commitSha: shaA1 });
        assert.isTrue(boundA1.bound);
        assert.strictEqual(boundA1.boundTurnCount, 1);

        yield* git(repoA, ["add", "b.ts"]);
        yield* git(repoA, ["commit", "-m", "feat: commit b next"]);
        const shaA2 = (yield* git(repoA, ["rev-parse", "HEAD"])).stdout.trim();
        const boundA2 = yield* service.bindCommit({ cwd: repoA, commitSha: shaA2 });
        assert.isTrue(boundA2.bound);
        assert.strictEqual(boundA2.boundTurnCount, 1);

        // Batch file presence lookup + single-file span filtering!
        const fileSet = yield* service.filesWithProvenance({
          cwd: repoA,
          relativePaths: ["a.ts", "b.ts", "nonexistent.ts"],
        });
        assert.sameMembers([...fileSet.paths], ["a.ts", "b.ts"]);

        // 2) Mid-turn commit binding: agent edits mid.ts AND commits DURING the turn before recordTurn!
        const baseMid = (yield* git(repoA, ["rev-parse", "HEAD"])).stdout.trim();
        const baseMidRef = CheckpointRef.make("refs/t3/test/mid-base");
        const turnMidRef = CheckpointRef.make("refs/t3/test/mid-turn");
        yield* git(repoA, ["update-ref", baseMidRef, baseMid]);

        yield* fs.writeFileString(path.join(repoA, "mid.ts"), "export const mid = 1;\n");
        yield* git(repoA, ["add", "mid.ts"]);
        yield* git(repoA, ["commit", "-m", "feat: mid-turn agent commit"]);
        const midCommitSha = (yield* git(repoA, ["rev-parse", "HEAD"])).stdout.trim();
        yield* git(repoA, ["update-ref", turnMidRef, midCommitSha]);

        const recordedMid = yield* service.recordTurn({
          threadId: ThreadId.make("thread-mid"),
          runId: RunId.make("run-mid"),
          scopeId: "scope-mid",
          cwd: repoA,
          checkpointRef: turnMidRef,
          baselineRef: baseMidRef,
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus",
          requestedAt: DateTime.makeUnsafe("2027-01-02T02:05:00.000Z"),
          completedAt: DateTime.makeUnsafe("2027-01-02T02:05:20.000Z"),
        });
        assert.isNotNull(recordedMid);
        assert.strictEqual(recordedMid!.commitSha, midCommitSha);

        // Later human edit to mid.ts MUST NOT steal thread-mid's already-bound turn!
        yield* fs.writeFileString(path.join(repoA, "mid.ts"), "export const mid = 2;\n");
        yield* git(repoA, ["add", "mid.ts"]);
        yield* git(repoA, ["commit", "-m", "chore: later human tweak"]);
        const humanLaterSha = (yield* git(repoA, ["rev-parse", "HEAD"])).stdout.trim();
        const boundHumanLater = yield* service.bindCommit({ cwd: repoA, commitSha: humanLaterSha });
        assert.isFalse(boundHumanLater.bound);

        // 3) Cherry-pick fallback (plain cherry-pick without -x via patch-id + with -x trailer)!
        yield* git(realRepoB, ["checkout", "-b", "cherry-branch", baseA]);
        yield* git(realRepoB, ["cherry-pick", shaA2]);
        const cpPlainSha = (yield* git(realRepoB, ["rev-parse", "HEAD"])).stdout.trim();
        const cpPlainLookup = yield* service.lookup({ cwd: realRepoB, commitSha: cpPlainSha });
        assert.strictEqual(cpPlainLookup.entries.length, 1);
        assert.strictEqual(cpPlainLookup.entries[0]!.commitSha, shaA2);

        yield* git(realRepoB, ["cherry-pick", "-x", shaA1]);
        const cpTrailerSha = (yield* git(realRepoB, ["rev-parse", "HEAD"])).stdout.trim();
        const cpTrailerLookup = yield* service.lookup({ cwd: realRepoB, commitSha: cpTrailerSha });
        assert.strictEqual(cpTrailerLookup.entries.length, 1);
        assert.strictEqual(cpTrailerLookup.entries[0]!.commitSha, shaA1);

        // 4) Authoritative git blame ranking: Commit 1 adds lines 1..3; later Commit 2 shifts lines
        // and Commit 3 touches the file with a newer timestamp / wider span — blaming line 3
        // (`const l2 = 2;`) MUST still rank Commit 1 FIRST!
        yield* fs.writeFileString(
          path.join(repoA, "blame.ts"),
          ["const l1 = 1;", "const l2 = 2;", "const l3 = 3;", ""].join("\n"),
        );
        yield* git(repoA, ["add", "blame.ts"]);
        yield* git(repoA, ["commit", "-m", "feat: add lines 1..3"]);
        const blameSha1 = (yield* git(repoA, ["rev-parse", "HEAD"])).stdout.trim();
        yield* service.bindCommit({
          cwd: repoA,
          commitSha: blameSha1,
          threadId: ThreadId.make("thread-blame-1"),
        });

        yield* fs.writeFileString(
          path.join(repoA, "blame.ts"),
          ["// shift top", "const l1 = 1;", "const l2 = 2;", "const l3 = 3;", ""].join("\n"),
        );
        yield* git(repoA, ["add", "blame.ts"]);
        yield* git(repoA, ["commit", "-m", "feat: shift lines down"]);
        const blameSha2 = (yield* git(repoA, ["rev-parse", "HEAD"])).stdout.trim();
        yield* service.bindCommit({
          cwd: repoA,
          commitSha: blameSha2,
          threadId: ThreadId.make("thread-blame-2"),
        });

        // Mode-only change creates a newer 0-0 file-level commit on blame.ts; blame on line 3 MUST
        // still rank blameSha1 FIRST ahead of the newer file-level commit!
        yield* git(repoA, ["update-index", "--chmod=+x", "blame.ts"]);
        yield* git(repoA, ["commit", "-m", "chore: chmod blame.ts"]);
        const blameSha3 = (yield* git(repoA, ["rev-parse", "HEAD"])).stdout.trim();
        yield* service.bindCommit({
          cwd: repoA,
          commitSha: blameSha3,
          threadId: ThreadId.make("thread-blame-3"),
        });

        // Line 3 is `const l2 = 2;` authored by blameSha1!
        const blameResult = yield* service.lookup({
          cwd: repoA,
          relativePath: "blame.ts",
          line: 3,
        });
        assert.isAtLeast(blameResult.entries.length, 1);
        assert.strictEqual(blameResult.entries[0]!.commitSha, blameSha1);
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );

  it.live(
    "enforces workspace containment, hex commit validation, and post-commit hook safety guards",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoDir = yield* initTempRepo;

        // Hook guards: non-shell hook refused; tracked core.hooksPath refused without force flag;
        // valid shell hook embeds T3CODE_CLI_PATH + --base-dir cleanly.
        const service = yield* ProvenanceService.ProvenanceService;
        const hookPath = path.join(repoDir, ".git", "hooks", "post-commit");
        yield* fs.writeFileString(hookPath, "#!/usr/bin/env python3\nprint('py')\n");
        const nonShellExit = yield* Effect.exit(service.installHook(repoDir));
        assert.isTrue(Exit.isFailure(nonShellExit));

        yield* fs.writeFileString(hookPath, "#!/bin/sh\necho ok\n");
        const installed = yield* service.installHook(repoDir, {
          cliPath: "/opt/t3-custom/bin/t3",
          baseDir: "/Users/test/.t3-custom",
        });
        assert.strictEqual(installed.action, "installed");
        const hookBody = yield* fs.readFileString(hookPath);
        assert.include(hookBody, 'T3_BIN="${T3CODE_CLI_PATH:-');
        assert.include(hookBody, "/opt/t3-custom/bin/t3");
        assert.include(hookBody, "/Users/test/.t3-custom");
        assert.include(hookBody, "--base-dir");
        yield* service.uninstallHook(repoDir);

        // Tracked core.hooksPath (.husky) is refused without forceTrackedHooksPath.
        const huskyDir = path.join(repoDir, ".husky");
        yield* fs.makeDirectory(huskyDir, { recursive: true });
        yield* git(repoDir, ["config", "--local", "core.hooksPath", ".husky"]);
        const trackedExit = yield* Effect.exit(service.installHook(repoDir));
        assert.isTrue(Exit.isFailure(trackedExit));

        // Reject invalid commitSha input at service boundary too.
        const badShaExit = yield* Effect.exit(
          service.lookup({ cwd: repoDir, commitSha: "--exec=bad" }),
        );
        assert.isTrue(Exit.isFailure(badShaExit));
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );

  it.live("rejects lookup and filesWithProvenance outside KnownWorkspaces", () =>
    Effect.gen(function* () {
      const repoDir = yield* initTempRepo;
      const service = yield* ProvenanceService.ProvenanceService;
      const lookupExit = yield* Effect.exit(service.lookup({ cwd: repoDir }));
      assert.isTrue(Exit.isFailure(lookupExit));
      const filesExit = yield* Effect.exit(
        service.filesWithProvenance({ cwd: repoDir, relativePaths: ["app.ts"] }),
      );
      assert.isTrue(Exit.isFailure(filesExit));
    }).pipe(Effect.scoped, Effect.provide(makeTestLayer({ allowedRoots: ["/allowed/only"] }))),
  );

  it.live(
    "R2-1: does not claim worker commits on fast-forward merge, external commits on git pull, or clean non-ff merges",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const service = yield* ProvenanceService.ProvenanceService;

        // (a) Worker commits worker.ts in worktree -> Captain fast-forwards main -> belongs to WORKER!
        const mainRepo = yield* initTempRepo;
        const wtRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-prov-r2-wt-" });
        const workerDir = path.join(wtRoot, "worker");
        yield* git(mainRepo, ["worktree", "add", "-b", "worker-branch", workerDir]);
        const realWorkerDir = yield* fs.realPath(workerDir);

        const workerBaseSha = (yield* git(realWorkerDir, ["rev-parse", "HEAD"])).stdout.trim();
        const workerBaseRef = CheckpointRef.make("refs/t3/test/r2-worker-base");
        const workerTurnRef = CheckpointRef.make("refs/t3/test/r2-worker-turn");
        yield* git(realWorkerDir, ["update-ref", workerBaseRef, workerBaseSha]);
        yield* fs.writeFileString(path.join(realWorkerDir, "worker.ts"), "export const w = 1;\n");
        yield* git(realWorkerDir, ["add", "worker.ts"]);
        yield* git(realWorkerDir, ["commit", "-m", "feat: worker commit"]);
        const workerCommitSha = (yield* git(realWorkerDir, ["rev-parse", "HEAD"])).stdout.trim();
        yield* git(realWorkerDir, ["update-ref", workerTurnRef, workerCommitSha]);

        const workerThreadId = ThreadId.make("thread-worker-owner");
        const captainThreadId = ThreadId.make("thread-captain-ff");
        const workerRecorded = yield* service.recordTurn({
          threadId: workerThreadId,
          runId: RunId.make("run-r2-worker"),
          scopeId: "scope-worker",
          cwd: realWorkerDir,
          checkpointRef: workerTurnRef,
          baselineRef: workerBaseRef,
          providerInstanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5",
          requestedAt: DateTime.makeUnsafe("2027-01-02T03:00:00.000Z"),
          completedAt: DateTime.makeUnsafe("2027-01-02T03:00:10.000Z"),
        });
        assert.isNotNull(workerRecorded);
        assert.strictEqual(workerRecorded!.commitSha, workerCommitSha);

        // Captain fast-forwards main onto worker-branch during Captain's turn.
        const capBaseSha = (yield* git(mainRepo, ["rev-parse", "HEAD"])).stdout.trim();
        const capBaseRef = CheckpointRef.make("refs/t3/test/r2-cap-ff-base");
        const capTurnRef = CheckpointRef.make("refs/t3/test/r2-cap-ff-turn");
        yield* git(mainRepo, ["update-ref", capBaseRef, capBaseSha]);
        yield* git(mainRepo, ["merge", "--ff-only", "worker-branch"]);
        const capHeadSha = (yield* git(mainRepo, ["rev-parse", "HEAD"])).stdout.trim();
        assert.strictEqual(capHeadSha, workerCommitSha);
        yield* git(mainRepo, ["update-ref", capTurnRef, capHeadSha]);

        const capFfTurn = yield* service.recordTurn({
          threadId: captainThreadId,
          runId: RunId.make("run-r2-cap-ff"),
          scopeId: "scope-cap-ff",
          cwd: mainRepo,
          checkpointRef: capTurnRef,
          baselineRef: capBaseRef,
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus",
          requestedAt: DateTime.makeUnsafe("2027-01-02T03:01:00.000Z"),
          completedAt: DateTime.makeUnsafe("2027-01-02T03:01:10.000Z"),
        });
        assert.isNull(capFfTurn);

        const blameWorker = yield* service.lookup({
          cwd: mainRepo,
          relativePath: "worker.ts",
          line: 1,
        });
        assert.strictEqual(blameWorker.entries.length, 1);
        assert.strictEqual(blameWorker.entries[0]!.threadId, workerThreadId);

        // (b) `git pull` bringing in external teammate commit does NOT claim it!
        const remoteRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-prov-r2-remote-" });
        const bareRemote = path.join(remoteRoot, "origin.git");
        const teammateClone = path.join(remoteRoot, "teammate");
        yield* git(mainRepo, ["clone", "--bare", mainRepo, bareRemote]);
        yield* git(mainRepo, ["remote", "add", "origin", bareRemote]);
        yield* git(remoteRoot, ["clone", bareRemote, teammateClone]);
        yield* git(teammateClone, ["config", "user.email", "teammate@example.com"]);
        yield* git(teammateClone, ["config", "user.name", "Teammate"]);
        yield* fs.writeFileString(path.join(teammateClone, "teammate.ts"), "export const t = 1;\n");
        yield* git(teammateClone, ["add", "teammate.ts"]);
        yield* git(teammateClone, ["commit", "-m", "feat: external teammate commit"]);
        yield* git(teammateClone, ["push", "origin", "main"]);

        const pullBaseSha = (yield* git(mainRepo, ["rev-parse", "HEAD"])).stdout.trim();
        const pullBaseRef = CheckpointRef.make("refs/t3/test/r2-pull-base");
        const pullTurnRef = CheckpointRef.make("refs/t3/test/r2-pull-turn");
        yield* git(mainRepo, ["update-ref", pullBaseRef, pullBaseSha]);
        yield* git(mainRepo, ["pull", "--ff-only", "origin", "main"]);
        const pulledSha = (yield* git(mainRepo, ["rev-parse", "HEAD"])).stdout.trim();
        yield* git(mainRepo, ["update-ref", pullTurnRef, pulledSha]);

        const pullTurn = yield* service.recordTurn({
          threadId: captainThreadId,
          runId: RunId.make("run-r2-pull"),
          scopeId: "scope-pull",
          cwd: mainRepo,
          checkpointRef: pullTurnRef,
          baselineRef: pullBaseRef,
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus",
          requestedAt: DateTime.makeUnsafe("2027-01-02T03:02:00.000Z"),
          completedAt: DateTime.makeUnsafe("2027-01-02T03:02:10.000Z"),
        });
        assert.isNull(pullTurn);
        const teammateLookup = yield* service.lookup({
          cwd: mainRepo,
          relativePath: "teammate.ts",
          line: 1,
        });
        assert.deepStrictEqual(teammateLookup.entries, []);

        // (c) Clean non-ff merge does NOT leave merged file pending for a later human commit!
        yield* git(realWorkerDir, ["checkout", "-b", "noff-branch", pullBaseSha]);
        yield* fs.writeFileString(path.join(realWorkerDir, "merged.ts"), "export const m = 1;\n");
        yield* git(realWorkerDir, ["add", "merged.ts"]);
        yield* git(realWorkerDir, ["commit", "-m", "feat: side branch file"]);

        const noffBaseSha = (yield* git(mainRepo, ["rev-parse", "HEAD"])).stdout.trim();
        const noffBaseRef = CheckpointRef.make("refs/t3/test/r2-noff-base");
        const noffTurnRef = CheckpointRef.make("refs/t3/test/r2-noff-turn");
        yield* git(mainRepo, ["update-ref", noffBaseRef, noffBaseSha]);
        yield* git(mainRepo, ["merge", "--no-ff", "-m", "Merge noff-branch", "noff-branch"]);
        const noffHeadSha = (yield* git(mainRepo, ["rev-parse", "HEAD"])).stdout.trim();
        yield* git(mainRepo, ["update-ref", noffTurnRef, noffHeadSha]);

        const noffTurn = yield* service.recordTurn({
          threadId: captainThreadId,
          runId: RunId.make("run-r2-noff"),
          scopeId: "scope-noff",
          cwd: mainRepo,
          checkpointRef: noffTurnRef,
          baselineRef: noffBaseRef,
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus",
          requestedAt: DateTime.makeUnsafe("2027-01-02T03:03:00.000Z"),
          completedAt: DateTime.makeUnsafe("2027-01-02T03:03:10.000Z"),
        });
        assert.isNull(noffTurn);

        yield* fs.writeFileString(path.join(mainRepo, "merged.ts"), "export const m = 2;\n");
        yield* git(mainRepo, ["add", "merged.ts"]);
        yield* git(mainRepo, ["commit", "-m", "chore: human edit after merge"]);
        const laterHumanSha = (yield* git(mainRepo, ["rev-parse", "HEAD"])).stdout.trim();
        const laterBind = yield* service.bindCommit({ cwd: mainRepo, commitSha: laterHumanSha });
        assert.isFalse(laterBind.bound);
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );

  it.live(
    "R2-2: re-binding an already bound commit preserves the richer AUTHOR record, source turns, and model",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const service = yield* ProvenanceService.ProvenanceService;
        const repoDir = yield* initTempRepo;

        const baseSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const baseRef = CheckpointRef.make("refs/t3/test/r2-rebind-base");
        const turnRef = CheckpointRef.make("refs/t3/test/r2-rebind-turn");
        yield* git(repoDir, ["update-ref", baseRef, baseSha]);
        yield* fs.writeFileString(path.join(repoDir, "rich.ts"), "export const rich = true;\n");
        yield* git(repoDir, ["add", "rich.ts"]);
        yield* createCheckpointRef(repoDir, turnRef, baseSha);

        const authorThreadId = ThreadId.make("thread-author");
        const clickerThreadId = ThreadId.make("thread-clicker");
        const recorded = yield* service.recordTurn({
          threadId: authorThreadId,
          runId: RunId.make("run-r2-author"),
          scopeId: "scope-author",
          cwd: repoDir,
          checkpointRef: turnRef,
          baselineRef: baseRef,
          providerInstanceId: ProviderInstanceId.make("antigravity_sl"),
          model: "gemini-4-neon",
          requestedAt: DateTime.makeUnsafe("2027-01-02T03:05:00.000Z"),
          completedAt: DateTime.makeUnsafe("2027-01-02T03:05:10.000Z"),
        });
        assert.isNotNull(recorded);

        yield* git(repoDir, ["commit", "-m", "feat: authored by AI"]);
        const commitSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();

        const firstBind = yield* service.bindCommit({ cwd: repoDir, commitSha });
        assert.isTrue(firstBind.bound);
        assert.strictEqual(firstBind.entry?.threadId, authorThreadId);
        assert.strictEqual(firstBind.entry?.model, "gemini-4-neon");
        assert.deepStrictEqual(firstBind.entry?.sourceTurnIds, [recorded!.id]);

        // Second bind (e.g., UI reactor firing after post-commit hook) MUST NOT downgrade!
        const secondBind = yield* service.bindCommit({
          cwd: repoDir,
          commitSha,
          threadId: clickerThreadId,
        });
        assert.isTrue(secondBind.bound);
        assert.strictEqual(secondBind.entry?.threadId, authorThreadId);
        assert.strictEqual(secondBind.entry?.model, "gemini-4-neon");
        assert.deepStrictEqual(secondBind.entry?.sourceTurnIds, [recorded!.id]);

        const lookup = yield* service.lookup({ cwd: repoDir, commitSha });
        assert.strictEqual(lookup.entries.length, 1);
        assert.strictEqual(lookup.entries[0]!.threadId, authorThreadId);
        assert.strictEqual(lookup.entries[0]!.model, "gemini-4-neon");
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );

  it.live(
    "R2-3: executing generated post-commit hook under /bin/sh invokes real CLI and state dir with zero junk dirs",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const vcs = yield* VcsProcess.VcsProcess;
        const service = yield* ProvenanceService.ProvenanceService;
        const repoDir = yield* initTempRepo;

        const sandbox = yield* fs.makeTempDirectoryScoped({ prefix: "t3-prov-hook-exec-" });
        const spacedDir = path.join(sandbox, "t3 custom dir");
        const stateDir = path.join(sandbox, "state dir");
        yield* fs.makeDirectory(spacedDir, { recursive: true });
        yield* fs.makeDirectory(stateDir, { recursive: true });

        const defaultCli = path.join(spacedDir, "t3-default");
        const overrideCli = path.join(spacedDir, "t3-override");
        const argsLog = path.join(sandbox, "invocations.log");
        const makeStub = (tag: string) =>
          `#!/bin/sh\nprintf '%s|%s\\n' '${tag}' "$*" >> '${argsLog}'\n`;
        yield* fs.writeFileString(defaultCli, makeStub("default"));
        yield* fs.chmod(defaultCli, 0o755);
        yield* fs.writeFileString(overrideCli, makeStub("override"));
        yield* fs.chmod(overrideCli, 0o755);

        const installed = yield* service.installHook(repoDir, {
          cliPath: defaultCli,
          baseDir: stateDir,
        });
        assert.strictEqual(installed.action, "installed");

        const baseEnv: NodeJS.ProcessEnv = { ...process.env };
        delete baseEnv.T3CODE_CLI_PATH;
        delete baseEnv.T3CODE_HOME;

        // (a) Both T3CODE_CLI_PATH and T3CODE_HOME unset -> uses DEFAULT_T3_BIN & DEFAULT_T3_STATE_DIR.
        const runA = yield* vcs.run({
          operation: "ProvenanceService.test.hookRunA",
          command: "/bin/sh",
          args: [installed.hookPath],
          cwd: repoDir,
          env: baseEnv,
        });
        assert.strictEqual(runA.exitCode, 0);

        // (b) T3CODE_CLI_PATH set, T3CODE_HOME unset -> uses override CLI & DEFAULT_T3_STATE_DIR.
        const runB = yield* vcs.run({
          operation: "ProvenanceService.test.hookRunB",
          command: "/bin/sh",
          args: [installed.hookPath],
          cwd: repoDir,
          env: { ...baseEnv, T3CODE_CLI_PATH: overrideCli },
        });
        assert.strictEqual(runB.exitCode, 0);

        const loggedLines = (yield* fs.readFileString(argsLog))
          .trim()
          .split(/\r?\n/)
          .filter((l) => l.length > 0);
        assert.strictEqual(loggedLines.length, 2);
        assert.strictEqual(
          loggedLines[0],
          `default|provenance bind-commit HEAD --cwd ${repoDir} --base-dir ${stateDir} --quiet`,
        );
        assert.strictEqual(
          loggedLines[1],
          `override|provenance bind-commit HEAD --cwd ${repoDir} --base-dir ${stateDir} --quiet`,
        );

        // Zero junk folders (such as `'/Users/...'`) created inside the repository!
        const repoEntries = (yield* fs.readDirectory(repoDir)).toSorted();
        assert.deepStrictEqual(repoEntries, [".git", "app.ts"]);
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );

  it.live(
    "R2-4: committed file:line lookup returns empty for a human line adjacent to an agent-edited line",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const service = yield* ProvenanceService.ProvenanceService;
        const repoDir = yield* initTempRepo;

        // Human commits mixed.ts (no provenance record).
        yield* fs.writeFileString(
          path.join(repoDir, "mixed.ts"),
          ["export const humanLine = 1;", "export const targetLine = 2;", ""].join("\n"),
        );
        yield* git(repoDir, ["add", "mixed.ts"]);
        yield* git(repoDir, ["commit", "-m", "chore: human base file"]);

        // Agent edits ONLY line 2, plus a mode-only commit creating a 0-0 span on mixed.ts.
        const agentThreadId = ThreadId.make("thread-agent-line2");
        yield* fs.writeFileString(
          path.join(repoDir, "mixed.ts"),
          ["export const humanLine = 1;", "export const targetLine = 200;", ""].join("\n"),
        );
        yield* git(repoDir, ["add", "mixed.ts"]);
        yield* git(repoDir, ["commit", "-m", "feat: agent updates line 2"]);
        const agentSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        yield* service.bindCommit({
          cwd: repoDir,
          commitSha: agentSha,
          threadId: agentThreadId,
        });

        // Also add a mode-only agent commit on mixed.ts (0-0 span) to prove blame does NOT fall back.
        yield* git(repoDir, ["update-index", "--chmod=+x", "mixed.ts"]);
        yield* git(repoDir, ["commit", "-m", "chore: chmod mixed"]);
        const chmodSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        yield* service.bindCommit({
          cwd: repoDir,
          commitSha: chmodSha,
          threadId: ThreadId.make("thread-agent-chmod"),
        });

        // Line 1 was authored by the human commit -> MUST return empty, NEVER agent!
        const humanLineLookup = yield* service.lookup({
          cwd: repoDir,
          relativePath: "mixed.ts",
          line: 1,
        });
        assert.deepStrictEqual(humanLineLookup.entries, []);
        assert.strictEqual(humanLineLookup.source, "empty");

        // Line 2 was authored by agentSha -> returns agentThreadId!
        const agentLineLookup = yield* service.lookup({
          cwd: repoDir,
          relativePath: "mixed.ts",
          line: 2,
        });
        assert.strictEqual(agentLineLookup.entries.length, 1);
        assert.strictEqual(agentLineLookup.entries[0]!.threadId, agentThreadId);
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );

  it.live(
    "R2-5: follow-up work on a reused child thread credits ASK 2 and anchors Tandem moments to ASK 2",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sql = yield* SqlClient.SqlClient;
        const service = yield* ProvenanceService.ProvenanceService;
        const repoDir = yield* initTempRepo;
        const recordingsDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-prov-r2-tandem-" });

        const recStartMs = Date.parse("2027-01-02T04:00:00.000Z");
        const recFolder = path.join(recordingsDir, "658 — 2027-01-02 — 5090aaaa");
        yield* fs.makeDirectory(recFolder, { recursive: true });
        yield* fs.writeFileString(
          path.join(recFolder, "meta.json"),
          JSON.stringify({
            id: "5090aaaa-0000-4000-8000-000000000000",
            title: "Recording 658",
            startedAtMs: recStartMs,
            updatedAtMs: recStartMs + 1_800_000,
            durationSeconds: 1800,
          }),
        );
        yield* fs.writeFileString(
          path.join(recFolder, "transcript.jsonl"),
          [
            JSON.stringify({
              id: "sec-ask1",
              start: 295,
              atMs: recStartMs + 295_000, // 04:04:55Z (around ASK 1 at 04:05:00Z)
              isFinal: true,
              speaker: 18,
              speakerLabel: "🎩",
              text: "Voice context for ASK 1.",
            }),
            JSON.stringify({
              id: "sec-ask2",
              start: 595,
              atMs: recStartMs + 595_000, // 04:09:55Z (around ASK 2 at 04:10:00Z)
              isFinal: true,
              speaker: 18,
              speakerLabel: "🎩",
              text: "Voice context for ASK 2.",
            }),
          ].join("\n"),
        );

        const parentId = ThreadId.make("thread-parent-reused");
        const childId = ThreadId.make("thread-child-reused");
        const insertThread = (
          id: ThreadId,
          title: string,
          createdBy: "user" | "agent",
          createdAt: string,
          parentThreadId: ThreadId | null,
        ) =>
          sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              created_at, updated_at, payload_json
            ) VALUES (
              ${id}, 'proj-1', ${title}, 'antigravity', 'full-access', 'default',
              ${createdAt}, ${createdAt},
              ${JSON.stringify({
                id,
                title,
                createdBy,
                captain:
                  parentThreadId === null ? { promotedAt: createdAt, kind: "project" } : null,
                lineage: { parentThreadId, rootThreadId: parentId },
              })}
            )
          `;
        yield* insertThread(parentId, "captain", "user", "2027-01-02T04:00:00.000Z", null);
        yield* insertThread(childId, "worker", "agent", "2027-01-02T04:06:00.000Z", parentId);

        const insertMsg = (
          id: string,
          threadId: ThreadId,
          createdBy: "user" | "agent",
          createdAt: string,
          text: string,
        ) =>
          sql`
            INSERT INTO orchestration_v2_projection_messages (
              message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
            ) VALUES (
              ${id}, ${threadId}, NULL, NULL, 'user', 0, ${createdAt}, ${createdAt},
              ${JSON.stringify({ id, role: "user", createdBy, text, createdAt })}
            )
          `;
        // ASK 1 -> initial delegation at 04:06 -> ASK 2 at 04:10 -> follow-up to SAME child at 04:11!
        yield* insertMsg("m-ask-1", parentId, "user", "2027-01-02T04:05:00.000Z", "ASK 1: initial");
        yield* insertMsg("m-child-1", childId, "agent", "2027-01-02T04:06:00.000Z", "Do ASK 1");
        yield* insertMsg(
          "m-ask-2",
          parentId,
          "user",
          "2027-01-02T04:10:00.000Z",
          "ASK 2: follow-up",
        );
        const followUpMsgId = MessageId.make("m-child-2");
        yield* insertMsg(followUpMsgId, childId, "agent", "2027-01-02T04:11:00.000Z", "Do ASK 2");
        // Future ASK 3 sent AFTER follow-up at 04:15 MUST NOT leak into Turn 2!
        yield* insertMsg("m-ask-3", parentId, "user", "2027-01-02T04:15:00.000Z", "ASK 3: future");

        const baseSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const baseRef = CheckpointRef.make("refs/t3/test/r2-reuse-base");
        const turn2Ref = CheckpointRef.make("refs/t3/test/r2-reuse-turn2");
        yield* git(repoDir, ["update-ref", baseRef, baseSha]);
        yield* fs.writeFileString(path.join(repoDir, "followup.ts"), "export const f = 2;\n");
        yield* git(repoDir, ["add", "followup.ts"]);
        yield* createCheckpointRef(repoDir, turn2Ref, baseSha);

        const turn2 = yield* service.recordTurn({
          threadId: childId,
          runId: RunId.make("run-r2-reuse-2"),
          scopeId: "scope-reuse",
          cwd: repoDir,
          checkpointRef: turn2Ref,
          baselineRef: baseRef,
          userMessageId: followUpMsgId,
          providerInstanceId: ProviderInstanceId.make("antigravity_sl"),
          model: "gemini-4-neon",
          requestedAt: DateTime.makeUnsafe("2027-01-02T04:11:05.000Z"),
          completedAt: DateTime.makeUnsafe("2027-01-02T04:16:00.000Z"),
          recordingsDir,
        });

        assert.isNotNull(turn2);
        assert.strictEqual(turn2!.promptText, "ASK 2: follow-up");
        assert.strictEqual(turn2!.tandemMoments.length, 1);
        assert.include(turn2!.tandemMoments[0]!.excerpt, "Voice context for ASK 2.");
        assert.notInclude(turn2!.tandemMoments[0]!.excerpt, "Voice context for ASK 1.");
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );

  it.live(
    "clean cherry-picks (with or without -x) preserve worker provenance and never credit the cherry-picking agent",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const service = yield* ProvenanceService.ProvenanceService;

        const repoDir = yield* initTempRepo;
        const worktreeParent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-prov-cp-wt-" });
        const workerDirRaw = path.join(worktreeParent, "worker");
        yield* git(repoDir, ["worktree", "add", "-b", "worker-cp", workerDirRaw]);
        const workerDir = yield* fs.realPath(workerDirRaw);

        const workerThreadId = ThreadId.make("thread-r3-cp-worker");
        const captainThreadId = ThreadId.make("thread-r3-cp-captain");

        // Worker authors two commits: w1 (to be cherry-picked without -x) and w2 (with -x).
        const workerBaseSha = (yield* git(workerDir, ["rev-parse", "HEAD"])).stdout.trim();
        const workerBaseRef = CheckpointRef.make("refs/t3/test/r3-cp-w-base");
        yield* git(workerDir, ["update-ref", workerBaseRef, workerBaseSha]);

        yield* fs.writeFileString(path.join(workerDir, "w1.ts"), "export const w1 = 1;\n");
        yield* git(workerDir, ["add", "w1.ts"]);
        yield* git(workerDir, ["commit", "-m", "feat: worker w1"]);
        const w1Sha = (yield* git(workerDir, ["rev-parse", "HEAD"])).stdout.trim();

        yield* fs.writeFileString(path.join(workerDir, "w2.ts"), "export const w2 = 2;\n");
        yield* git(workerDir, ["add", "w2.ts"]);
        yield* git(workerDir, ["commit", "-m", "feat: worker w2"]);
        const w2Sha = (yield* git(workerDir, ["rev-parse", "HEAD"])).stdout.trim();

        const workerEndRef = CheckpointRef.make("refs/t3/test/r3-cp-w-end");
        yield* createCheckpointRef(workerDir, workerEndRef, w2Sha);
        const now = yield* DateTime.now;
        const workerTurn = yield* service.recordTurn({
          threadId: workerThreadId,
          runId: RunId.make("run-r3-cp-worker"),
          scopeId: "scope-worker",
          cwd: workerDir,
          checkpointRef: workerEndRef,
          baselineRef: workerBaseRef,
          providerInstanceId: ProviderInstanceId.make("antigravity_sl"),
          model: "gemini-4-neon",
          requestedAt: DateTime.subtract(now, { seconds: 5 }),
          completedAt: now,
        });
        assert.isNotNull(workerTurn);

        // Separate human branch with a human-authored commit (zero T3 provenance).
        const humanDirRaw = path.join(worktreeParent, "human");
        yield* git(repoDir, ["worktree", "add", "-b", "human-cp", humanDirRaw]);
        const humanDir = yield* fs.realPath(humanDirRaw);
        yield* fs.writeFileString(path.join(humanDir, "human.ts"), "export const h = 1;\n");
        yield* git(humanDir, ["add", "human.ts"]);
        yield* git(humanDir, ["commit", "-m", "feat: human commit"]);
        const humanSha = (yield* git(humanDir, ["rev-parse", "HEAD"])).stdout.trim();

        // Captain cleanly cherry-picks w1 (no -x), w2 (-x), and humanSha onto main.
        const mainBaseSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const mainBaseRef = CheckpointRef.make("refs/t3/test/r3-cp-main-base");
        yield* git(repoDir, ["update-ref", mainBaseRef, mainBaseSha]);

        yield* git(repoDir, ["cherry-pick", w1Sha]);
        yield* git(repoDir, ["cherry-pick", "-x", w2Sha]);
        yield* git(repoDir, ["cherry-pick", humanSha]);

        const mainHead = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const mainEndRef = CheckpointRef.make("refs/t3/test/r3-cp-main-end");
        yield* createCheckpointRef(repoDir, mainEndRef, mainHead);

        const captainTurn = yield* service.recordTurn({
          threadId: captainThreadId,
          runId: RunId.make("run-r3-cp-captain"),
          scopeId: "scope-captain",
          cwd: repoDir,
          checkpointRef: mainEndRef,
          baselineRef: mainBaseRef,
          providerInstanceId: ProviderInstanceId.make("antigravity_sl"),
          model: "gemini-4-neon",
          requestedAt: DateTime.subtract(now, { seconds: 2 }),
          completedAt: DateTime.add(now, { seconds: 1 }),
        });
        assert.isNull(captainTurn);

        const blameW1 = yield* service.lookup({ cwd: repoDir, relativePath: "w1.ts", line: 1 });
        assert.strictEqual(blameW1.entries.length, 1);
        assert.strictEqual(blameW1.entries[0]!.threadId, workerThreadId);

        const blameW2 = yield* service.lookup({ cwd: repoDir, relativePath: "w2.ts", line: 1 });
        assert.strictEqual(blameW2.entries.length, 1);
        assert.strictEqual(blameW2.entries[0]!.threadId, workerThreadId);

        const blameHuman = yield* service.lookup({
          cwd: repoDir,
          relativePath: "human.ts",
          line: 1,
        });
        assert.deepStrictEqual(blameHuman.entries, []);
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );

  it.live(
    "branch switch and hard reset never claim differing files from another branch or poison later human commits",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const vcs = yield* VcsProcess.VcsProcess;
        const service = yield* ProvenanceService.ProvenanceService;

        const repoDir = yield* initTempRepo;
        const agentThreadId = ThreadId.make("thread-r3-switch-agent");

        // Create an older diverged branch (`other-old`) whose commit is well outside turn window.
        yield* git(repoDir, ["checkout", "-b", "other-old"]);
        yield* fs.writeFileString(path.join(repoDir, "other-old.ts"), "export const old = 1;\n");
        yield* git(repoDir, ["add", "other-old.ts"]);
        yield* vcs.run({
          operation: "ProvenanceService.test.oldCommit",
          command: "git",
          args: ["commit", "-m", "feat: older branch commit"],
          cwd: repoDir,
          env: {
            GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
            GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
          },
        });

        // Create a recent diverged branch (`other-recent`) committed in the same second.
        yield* git(repoDir, ["checkout", "main"]);
        yield* git(repoDir, ["checkout", "-b", "other-recent"]);
        yield* fs.writeFileString(path.join(repoDir, "other-recent.ts"), "export const r = 1;\n");
        yield* git(repoDir, ["add", "other-recent.ts"]);
        yield* git(repoDir, ["commit", "-m", "feat: recent branch commit"]);

        // Back on main: add a main-only commit so main is not an ancestor of either other branch.
        yield* git(repoDir, ["checkout", "main"]);
        yield* fs.writeFileString(path.join(repoDir, "main-only.ts"), "export const m = 1;\n");
        yield* git(repoDir, ["add", "main-only.ts"]);
        yield* git(repoDir, ["commit", "-m", "feat: main commit"]);

        const now = yield* DateTime.now;

        // Case A: Agent runs ONLY `git checkout other-old` (old commit outside time window).
        const baseA = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const baseRefA = CheckpointRef.make("refs/t3/test/r3-switch-base-a");
        yield* git(repoDir, ["update-ref", baseRefA, baseA]);
        yield* git(repoDir, ["checkout", "other-old"]);
        const headA = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const endRefA = CheckpointRef.make("refs/t3/test/r3-switch-end-a");
        yield* createCheckpointRef(repoDir, endRefA, headA);

        const turnA = yield* service.recordTurn({
          threadId: agentThreadId,
          runId: RunId.make("run-r3-switch-a"),
          scopeId: "scope-switch",
          cwd: repoDir,
          checkpointRef: endRefA,
          baselineRef: baseRefA,
          providerInstanceId: ProviderInstanceId.make("antigravity_sl"),
          model: "gemini-4-neon",
          requestedAt: DateTime.subtract(now, { seconds: 2 }),
          completedAt: now,
        });
        assert.isNull(turnA);

        // Later human commits an edit to `other-old.ts`: MUST NOT be credited to the agent.
        yield* fs.writeFileString(path.join(repoDir, "other-old.ts"), "export const old = 2;\n");
        yield* git(repoDir, ["add", "other-old.ts"]);
        yield* git(repoDir, ["commit", "-m", "fix: human edit on other-old"]);
        const humanShaA = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const bindA = yield* service.bindCommit({ cwd: repoDir, commitSha: humanShaA });
        assert.isFalse(bindA.bound);
        const blameA = yield* service.lookup({
          cwd: repoDir,
          relativePath: "other-old.ts",
          line: 1,
        });
        assert.deepStrictEqual(blameA.entries, []);

        // Case B: Agent runs ONLY `git reset --hard other-recent` (same-second branch commit).
        yield* git(repoDir, ["checkout", "main"]);
        const baseB = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const baseRefB = CheckpointRef.make("refs/t3/test/r3-switch-base-b");
        yield* git(repoDir, ["update-ref", baseRefB, baseB]);
        yield* git(repoDir, ["reset", "--hard", "other-recent"]);
        const headB = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const endRefB = CheckpointRef.make("refs/t3/test/r3-switch-end-b");
        yield* createCheckpointRef(repoDir, endRefB, headB);

        const turnB = yield* service.recordTurn({
          threadId: agentThreadId,
          runId: RunId.make("run-r3-switch-b"),
          scopeId: "scope-switch",
          cwd: repoDir,
          checkpointRef: endRefB,
          baselineRef: baseRefB,
          providerInstanceId: ProviderInstanceId.make("antigravity_sl"),
          model: "gemini-4-neon",
          requestedAt: DateTime.subtract(now, { seconds: 2 }),
          completedAt: DateTime.add(now, { seconds: 1 }),
        });
        assert.isNull(turnB);

        yield* fs.writeFileString(path.join(repoDir, "other-recent.ts"), "export const r = 2;\n");
        yield* git(repoDir, ["add", "other-recent.ts"]);
        yield* git(repoDir, ["commit", "-m", "fix: human edit on other-recent"]);
        const humanShaB = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const bindB = yield* service.bindCommit({ cwd: repoDir, commitSha: humanShaB });
        assert.isFalse(bindB.bound);
        const blameB = yield* service.lookup({
          cwd: repoDir,
          relativePath: "other-recent.ts",
          line: 1,
        });
        assert.deepStrictEqual(blameB.entries, []);
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );

  it.live(
    "conflict-resolved merge binds to the merge commit via remerge diff without poisoning later human edits",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const vcs = yield* VcsProcess.VcsProcess;
        const service = yield* ProvenanceService.ProvenanceService;

        const repoDir = yield* initTempRepo;
        const mergerThreadId = ThreadId.make("thread-r3-conflict-merger");

        yield* fs.writeFileString(
          path.join(repoDir, "conflict.ts"),
          "export const a = 1;\nexport const b = 'base';\nexport const c = 3;\n",
        );
        yield* git(repoDir, ["add", "conflict.ts"]);
        yield* git(repoDir, ["commit", "-m", "feat: seed conflict file"]);

        yield* git(repoDir, ["checkout", "-b", "feat-conflict"]);
        yield* fs.writeFileString(
          path.join(repoDir, "conflict.ts"),
          "export const a = 1;\nexport const b = 'feat';\nexport const c = 3;\n",
        );
        yield* fs.writeFileString(
          path.join(repoDir, "clean-from-feat.ts"),
          "export const clean = true;\n",
        );
        yield* git(repoDir, ["add", "conflict.ts", "clean-from-feat.ts"]);
        yield* git(repoDir, ["commit", "-m", "feat: feature side"]);

        yield* git(repoDir, ["checkout", "main"]);
        yield* fs.writeFileString(
          path.join(repoDir, "conflict.ts"),
          "export const a = 1;\nexport const b = 'main';\nexport const c = 3;\n",
        );
        yield* git(repoDir, ["add", "conflict.ts"]);
        yield* git(repoDir, ["commit", "-m", "feat: main side"]);

        const baseSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const baseRef = CheckpointRef.make("refs/t3/test/r3-merge-base");
        yield* git(repoDir, ["update-ref", baseRef, baseSha]);

        // Merge conflicts on conflict.ts; agent resolves conflict and commits the merge.
        const mergeAttempt = yield* vcs.run({
          operation: "ProvenanceService.test.mergeConflict",
          command: "git",
          args: ["merge", "feat-conflict"],
          cwd: repoDir,
          allowNonZeroExit: true,
        });
        assert.notStrictEqual(mergeAttempt.exitCode, 0);

        yield* fs.writeFileString(
          path.join(repoDir, "conflict.ts"),
          "export const a = 1;\nexport const b = 'main+feat';\nexport const c = 3;\n",
        );
        yield* git(repoDir, ["add", "conflict.ts"]);
        yield* git(repoDir, ["commit", "-m", "merge: resolve conflict.ts"]);
        const mergeSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const endRef = CheckpointRef.make("refs/t3/test/r3-merge-end");
        yield* createCheckpointRef(repoDir, endRef, mergeSha);

        const now = yield* DateTime.now;
        const mergeTurn = yield* service.recordTurn({
          threadId: mergerThreadId,
          runId: RunId.make("run-r3-merge"),
          scopeId: "scope-merge",
          cwd: repoDir,
          checkpointRef: endRef,
          baselineRef: baseRef,
          providerInstanceId: ProviderInstanceId.make("antigravity_sl"),
          model: "gemini-4-neon",
          requestedAt: DateTime.subtract(now, { seconds: 3 }),
          completedAt: now,
        });
        assert.isNotNull(mergeTurn);
        assert.strictEqual(mergeTurn!.commitSha, mergeSha);

        // Re-binding the merge commit directly also reports bound=true and keeps MERGER.
        const rebind = yield* service.bindCommit({ cwd: repoDir, commitSha: mergeSha });
        assert.isTrue(rebind.bound);
        assert.strictEqual(rebind.entry?.threadId, mergerThreadId);

        // Resolved conflict line blames to MERGER; cleanly merged file is NOT credited to MERGER.
        const blameResolved = yield* service.lookup({
          cwd: repoDir,
          relativePath: "conflict.ts",
          line: 2,
        });
        assert.strictEqual(blameResolved.entries.length, 1);
        assert.strictEqual(blameResolved.entries[0]!.threadId, mergerThreadId);

        const blameClean = yield* service.lookup({
          cwd: repoDir,
          relativePath: "clean-from-feat.ts",
          line: 1,
        });
        assert.deepStrictEqual(blameClean.entries, []);

        // Later human edit to another line of conflict.ts MUST NOT inherit MERGER's turn.
        yield* fs.writeFileString(
          path.join(repoDir, "conflict.ts"),
          "export const a = 1;\nexport const b = 'main+feat';\nexport const c = 99;\n",
        );
        yield* git(repoDir, ["add", "conflict.ts"]);
        yield* git(repoDir, ["commit", "-m", "fix: human updates c"]);
        const humanSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const humanBind = yield* service.bindCommit({ cwd: repoDir, commitSha: humanSha });
        assert.isFalse(humanBind.bound);

        const blameHumanLine = yield* service.lookup({
          cwd: repoDir,
          relativePath: "conflict.ts",
          line: 3,
        });
        assert.deepStrictEqual(blameHumanLine.entries, []);

        const blameResolvedAfter = yield* service.lookup({
          cwd: repoDir,
          relativePath: "conflict.ts",
          line: 2,
        });
        assert.strictEqual(blameResolvedAfter.entries.length, 1);
        assert.strictEqual(blameResolvedAfter.entries[0]!.threadId, mergerThreadId);
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );

  it.live(
    "delegatedCompletion and notification wakes do not shift a child's parent prompt cutoff to unrelated newer asks",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sql = yield* SqlClient.SqlClient;
        const service = yield* ProvenanceService.ProvenanceService;

        const repoDir = yield* initTempRepo;
        const recordingsDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-prov-wake-" });
        const recStartMs = Date.parse("2027-01-02T05:00:00.000Z");
        const recFolder = path.join(recordingsDir, "657 — 2027-01-02 — wake");
        yield* fs.makeDirectory(recFolder, { recursive: true });
        yield* fs.writeFileString(
          path.join(recFolder, "meta.json"),
          JSON.stringify({
            id: "657-0000-0000-0000-000000000001",
            title: "Recording 657",
            startedAtMs: recStartMs,
            updatedAtMs: recStartMs + 3_600_000,
            durationSeconds: 3600,
          }),
        );
        yield* fs.writeFileString(
          path.join(recFolder, "transcript.jsonl"),
          [
            JSON.stringify({
              id: "sec-wake-ask1",
              start: 295,
              atMs: recStartMs + 295_000, // 05:04:55Z (ASK 1)
              isFinal: true,
              speaker: 18,
              speakerLabel: "🎩",
              text: "Voice context for original ASK 1.",
            }),
            JSON.stringify({
              id: "sec-wake-ask2",
              start: 595,
              atMs: recStartMs + 595_000, // 05:09:55Z (unrelated ASK 2)
              isFinal: true,
              speaker: 18,
              speakerLabel: "🎩",
              text: "Voice context for unrelated ASK 2.",
            }),
          ].join("\n"),
        );

        const parentId = ThreadId.make("thread-r3-wake-parent");
        const childId = ThreadId.make("thread-r3-wake-child");

        const insertThread = (
          id: ThreadId,
          title: string,
          createdBy: "user" | "agent",
          createdAt: string,
          parentThreadId: ThreadId | null,
        ) =>
          sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              created_at, updated_at, payload_json
            ) VALUES (
              ${id}, 'proj-1', ${title}, 'antigravity', 'full-access', 'default',
              ${createdAt}, ${createdAt},
              ${JSON.stringify({
                id,
                title,
                createdBy,
                captain:
                  parentThreadId === null ? { promotedAt: createdAt, kind: "project" } : null,
                lineage: { parentThreadId, rootThreadId: parentId },
              })}
            )
          `;
        yield* insertThread(parentId, "captain", "user", "2027-01-02T05:00:00.000Z", null);
        yield* insertThread(childId, "worker", "agent", "2027-01-02T05:06:00.000Z", parentId);

        const insertMsg = (
          id: string,
          threadId: ThreadId,
          createdAt: string,
          payload: Record<string, unknown>,
        ) =>
          sql`
            INSERT INTO orchestration_v2_projection_messages (
              message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
            ) VALUES (
              ${id}, ${threadId}, NULL, NULL, 'user', 0, ${createdAt}, ${createdAt},
              ${JSON.stringify({ id, role: "user", createdAt, ...payload })}
            )
          `;

        // Parent receives ASK 1 -> delegates to child -> later receives unrelated ASK 2.
        yield* insertMsg("m-w-ask1", parentId, "2027-01-02T05:05:00.000Z", {
          createdBy: "user",
          text: "ASK 1: original work",
        });
        yield* insertMsg("m-w-child1", childId, "2027-01-02T05:06:00.000Z", {
          createdBy: "agent",
          text: "Implement ASK 1",
        });
        yield* insertMsg("m-w-ask2", parentId, "2027-01-02T05:10:00.000Z", {
          createdBy: "user",
          text: "ASK 2: unrelated question",
        });

        // Child is woken after ASK 2 by a helper's delegatedCompletion and a PR notification.
        const delegatedWakeId = MessageId.make("m-w-delegated-wake");
        yield* insertMsg(delegatedWakeId, childId, "2027-01-02T05:11:00.000Z", {
          createdBy: "system",
          text: "Delegated task finished",
          delegatedCompletion: {
            parentRunId: "run-child-1",
            generation: 1,
            taskIds: ["task-helper-1"],
          },
        });
        const notifWakeId = MessageId.make("m-w-notif-wake");
        yield* insertMsg(notifWakeId, childId, "2027-01-02T05:12:00.000Z", {
          createdBy: "system",
          text: "Pull request checks passed",
          notification: { kind: "pull_request", pullRequestNumber: 42 },
        });

        const baseSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const baseRef = CheckpointRef.make("refs/t3/test/r3-wake-base");
        yield* git(repoDir, ["update-ref", baseRef, baseSha]);
        yield* fs.writeFileString(path.join(repoDir, "wake.ts"), "export const w = 1;\n");
        yield* git(repoDir, ["add", "wake.ts"]);
        const turnRef = CheckpointRef.make("refs/t3/test/r3-wake-turn");
        yield* createCheckpointRef(repoDir, turnRef, baseSha);

        // 1. Triggered by delegatedCompletion message ID.
        const turnDelegated = yield* service.recordTurn({
          threadId: childId,
          runId: RunId.make("run-r3-wake-delegated"),
          scopeId: "scope-wake",
          cwd: repoDir,
          checkpointRef: turnRef,
          baselineRef: baseRef,
          userMessageId: delegatedWakeId,
          providerInstanceId: ProviderInstanceId.make("antigravity_sl"),
          model: "gemini-4-neon",
          requestedAt: DateTime.makeUnsafe("2027-01-02T05:11:05.000Z"),
          completedAt: DateTime.makeUnsafe("2027-01-02T05:11:30.000Z"),
          recordingsDir,
        });
        assert.isNotNull(turnDelegated);
        assert.strictEqual(turnDelegated!.promptText, "ASK 1: original work");
        assert.strictEqual(turnDelegated!.tandemMoments.length, 1);
        assert.include(
          turnDelegated!.tandemMoments[0]!.excerpt,
          "Voice context for original ASK 1.",
        );

        // 2. Triggered by notification message ID.
        const turnNotif = yield* service.recordTurn({
          threadId: childId,
          runId: RunId.make("run-r3-wake-notif"),
          scopeId: "scope-wake",
          cwd: repoDir,
          checkpointRef: turnRef,
          baselineRef: baseRef,
          userMessageId: notifWakeId,
          providerInstanceId: ProviderInstanceId.make("antigravity_sl"),
          model: "gemini-4-neon",
          requestedAt: DateTime.makeUnsafe("2027-01-02T05:12:05.000Z"),
          completedAt: DateTime.makeUnsafe("2027-01-02T05:12:30.000Z"),
          recordingsDir,
        });
        assert.isNotNull(turnNotif);
        assert.strictEqual(turnNotif!.promptText, "ASK 1: original work");

        // 3. Fallback SQL trigger lookup when userMessageId is omitted.
        const turnFallback = yield* service.recordTurn({
          threadId: childId,
          runId: RunId.make("run-r3-wake-fallback"),
          scopeId: "scope-wake",
          cwd: repoDir,
          checkpointRef: turnRef,
          baselineRef: baseRef,
          providerInstanceId: ProviderInstanceId.make("antigravity_sl"),
          model: "gemini-4-neon",
          requestedAt: DateTime.makeUnsafe("2027-01-02T05:12:40.000Z"),
          completedAt: DateTime.makeUnsafe("2027-01-02T05:12:55.000Z"),
          recordingsDir,
        });
        assert.isNotNull(turnFallback);
        assert.strictEqual(turnFallback!.promptText, "ASK 1: original work");
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );

  it.effect(
    "reads O(1) stored message moments first in recordTurn before falling back to transcript scan (#5205)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sql = yield* SqlClient.SqlClient;
        const service = yield* ProvenanceService.ProvenanceService;
        const store = yield* ProvenanceStore.ProvenanceStore;
        const repoDir = yield* initTempRepo;

        const threadId = ThreadId.make("thread-5205-moment-first");
        const promptMsgId = MessageId.make("msg-5205-prompt-1");
        yield* sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, payload_json
          ) VALUES (
            ${threadId}, 'proj-5205', 'O(1) Moment Lookup', 'antigravity', 'full-access', 'default',
            '2027-01-02T05:00:00.000Z', '2027-01-02T05:00:00.000Z',
            ${JSON.stringify({ id: threadId, title: "O(1) Moment Lookup", createdBy: "user" })}
          )
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_messages (
            message_id, thread_id, role, streaming, created_at, updated_at, payload_json
          ) VALUES (
            ${promptMsgId}, ${threadId}, 'user', 0, '2027-01-02T05:01:00.000Z',
            '2027-01-02T05:01:00.000Z',
            ${JSON.stringify({
              id: promptMsgId,
              role: "user",
              createdBy: "user",
              text: "Wire O(1) Tandem moments",
              createdAt: "2027-01-02T05:01:00.000Z",
            })}
          )
        `;

        yield* store.insertMessageMoments([
          {
            id: `moment:sent:${promptMsgId}:rec-657`,
            schemaVersion: PROVENANCE_SCHEMA_VERSION,
            kind: "sent",
            threadId,
            messageId: promptMsgId,
            recordingId: "3a8fd8c7-c685-40eb-9916-0eeeaf57305f",
            recordingNumber: 657,
            segmentId: "01a2d492-431c-78c9-81dc-65d9bb2bfa10",
            segmentNumber: 187,
            offsetSeconds: 45868.41,
            device: "desktop",
            status: "recording",
            url: HttpsUrl.make(
              "https://og.pisspoursoftware.xyz/recording/3a8fd8c7-c685-40eb-9916-0eeeaf57305f/section/01a2d492-431c-78c9-81dc-65d9bb2bfa10?t=45868.41",
            ),
            capturedAt: "2027-01-02T05:01:00.100Z",
          },
        ]);

        const baseSha = (yield* git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const baseRef = CheckpointRef.make("refs/t3/test/5205-base");
        yield* git(repoDir, ["update-ref", baseRef, baseSha]);
        yield* fs.writeFileString(path.join(repoDir, "moment.ts"), "export const m = 5205;\n");
        yield* git(repoDir, ["add", "moment.ts"]);
        const turnRef = CheckpointRef.make("refs/t3/test/5205-turn");
        yield* createCheckpointRef(repoDir, turnRef, baseSha);

        // Pass a nonexistent recordingsDir to prove recordTurn uses the stored `moment` row without scanning disk.
        const turn = yield* service.recordTurn({
          threadId,
          runId: RunId.make("run-5205-moment-first"),
          scopeId: "scope-5205",
          cwd: repoDir,
          checkpointRef: turnRef,
          baselineRef: baseRef,
          userMessageId: promptMsgId,
          providerInstanceId: ProviderInstanceId.make("antigravity_sl"),
          model: "gemini-4-neon",
          requestedAt: DateTime.makeUnsafe("2027-01-02T05:01:05.000Z"),
          completedAt: DateTime.makeUnsafe("2027-01-02T05:01:20.000Z"),
          recordingsDir: path.join(repoDir, "nonexistent-recordings-dir"),
        });

        assert.isNotNull(turn);
        assert.strictEqual(turn!.tandemMoments.length, 1);
        assert.strictEqual(
          turn!.tandemMoments[0]?.url,
          "https://og.pisspoursoftware.xyz/recording/3a8fd8c7-c685-40eb-9916-0eeeaf57305f/section/01a2d492-431c-78c9-81dc-65d9bb2bfa10?t=45868.41",
        );
        assert.strictEqual(turn!.tandemMoments[0]?.title, "R657 #187 · desktop");

        // RPC service queries return the exact stored moments.
        const queried = yield* service.messageMoments({
          threadId,
          messageIds: [promptMsgId],
        });
        assert.strictEqual(queried.schemaVersion, PROVENANCE_SCHEMA_VERSION);
        assert.strictEqual(queried.moments.length, 1);
        assert.strictEqual(queried.moments[0]?.recordingNumber, 657);

        const byMessage = yield* service.momentsForMessage(promptMsgId);
        assert.strictEqual(byMessage.length, 1);
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );

  it.effect(
    "subscribeMessageMoments emits initial snapshot then live delta after insertMessageMoments commits",
    () =>
      Effect.gen(function* () {
        const service = yield* ProvenanceService.ProvenanceService;
        const store = yield* ProvenanceStore.ProvenanceStore;
        const threadId = ThreadId.make("thread-live-moments-stream");
        const otherThreadId = ThreadId.make("thread-live-moments-other");

        const initialMoment = {
          id: "moment:sent:m-init:rec-657",
          schemaVersion: PROVENANCE_SCHEMA_VERSION,
          kind: "sent" as const,
          threadId,
          messageId: "m-init",
          recordingId: "rec-657",
          recordingNumber: 657,
          segmentId: "seg-1",
          segmentNumber: 1,
          offsetSeconds: 10,
          device: "desktop",
          status: "recording" as const,
          url: HttpsUrl.make(
            "https://og.pisspoursoftware.xyz/recording/rec-657/section/seg-1?t=10",
          ),
          capturedAt: "2027-01-02T05:00:00.000Z",
        };
        yield* store.insertMessageMoments([initialMoment]);

        // Start collecting 2 stream events (snapshot + next delta) before inserting the live moment.
        const snapshotSeen = yield* Deferred.make<void>();
        const fiber = yield* Effect.forkScoped(
          service.subscribeMessageMoments({ threadId }).pipe(
            Stream.tap((event) =>
              event.kind === "snapshot" ? Deferred.succeed(snapshotSeen, undefined) : Effect.void,
            ),
            Stream.take(2),
            Stream.runCollect,
          ),
        );
        yield* Deferred.await(snapshotSeen);

        // Unrelated thread write must not leak into this thread's stream.
        yield* store.insertMessageMoments([
          {
            ...initialMoment,
            id: "moment:sent:m-other:rec-657",
            threadId: otherThreadId,
            messageId: "m-other",
          },
        ]);

        // Live write for our thread arrives as a `delta` event.
        const liveMoment = {
          ...initialMoment,
          id: "moment:received:m-live:rec-655",
          kind: "received" as const,
          messageId: "m-live",
          recordingId: "rec-655",
          recordingNumber: 655,
          device: "phone",
          url: HttpsUrl.make(
            "https://og.pisspoursoftware.xyz/recording/rec-655/section/seg-1?t=10",
          ),
          capturedAt: "2027-01-02T05:01:00.000Z",
        };
        yield* store.insertMessageMoments([liveMoment]);

        const events = Array.from(yield* Fiber.join(fiber));
        assert.strictEqual(events.length, 2);
        assert.strictEqual(events[0]?.kind, "snapshot");
        assert.deepStrictEqual(
          events[0]?.moments.map((m) => m.messageId),
          ["m-init"],
        );
        assert.strictEqual(events[1]?.kind, "delta");
        assert.deepStrictEqual(
          events[1]?.moments.map((m) => m.messageId),
          ["m-live"],
        );
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );

  it.effect(
    "findMomentsByThread orders newest-first and returns [] cleanly when moment table is absent",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* ProvenanceStore.ProvenanceStore;
        const threadId = ThreadId.make("thread-ordering-and-missing");

        yield* store.insertMessageMoments([
          {
            id: "moment:sent:m-older:rec-1",
            schemaVersion: PROVENANCE_SCHEMA_VERSION,
            kind: "sent",
            threadId,
            messageId: "m-older",
            recordingId: "rec-1",
            recordingNumber: 650,
            segmentId: null,
            segmentNumber: null,
            offsetSeconds: null,
            device: "desktop",
            status: "recording",
            url: HttpsUrl.make("https://og.pisspoursoftware.xyz/recording/rec-1"),
            capturedAt: "2027-01-02T04:00:00.000Z",
          },
          {
            id: "moment:sent:m-newer:rec-2",
            schemaVersion: PROVENANCE_SCHEMA_VERSION,
            kind: "sent",
            threadId,
            messageId: "m-newer",
            recordingId: "rec-2",
            recordingNumber: 657,
            segmentId: null,
            segmentNumber: null,
            offsetSeconds: null,
            device: "phone",
            status: "recording",
            url: HttpsUrl.make("https://og.pisspoursoftware.xyz/recording/rec-2"),
            capturedAt: "2027-01-02T05:00:00.000Z",
          },
        ]);

        const ordered = yield* store.findMomentsByThread({ threadId });
        assert.deepStrictEqual(
          ordered.map((m) => m.messageId),
          ["m-newer", "m-older"],
        );

        // Simulate a pre-195 database where the `moment` table does not exist yet.
        yield* sql`DROP TABLE moment`;
        assert.deepStrictEqual(yield* store.findMomentsByThread({ threadId }), []);
        assert.deepStrictEqual(yield* store.findMomentsByMessageIds(["m-newer"]), []);
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer())),
  );
});
