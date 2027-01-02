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
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import { readCommitNote } from "./gitNotes.ts";
import * as ProvenanceService from "./ProvenanceService.ts";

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
        yield* seedThread(
          rootId,
          "chief",
          "user",
          "2027-01-02T01:00:00.000Z",
          null,
          { promotedAt: "2027-01-02T01:00:00.000Z", kind: "chief" },
        );
        yield* seedThread(
          captainId,
          "captain t3",
          "user",
          "2027-01-02T01:05:00.000Z",
          rootId,
          { promotedAt: "2027-01-02T01:05:00.000Z", kind: "project" },
        );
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
        assert.isFalse(
          recorded!.prompts.some((p) => p.text.includes("Future unrelated request")),
        );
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
        yield* fs.writeFileString(path.join(repoDir, "app.ts"), 'export const v = 2;\n');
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
});
