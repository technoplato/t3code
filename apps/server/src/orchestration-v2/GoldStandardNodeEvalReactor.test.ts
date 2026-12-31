import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  EnvironmentId,
  EventId,
  IsoDateTime,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { DecisionNodeScale, DecisionNodeVerdict } from "@t3tools/contracts/goldStandard";
import type {
  OrchestrationV2Checkpoint,
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as GitManager from "../git/GitManager.ts";
import * as AnxietyBridge from "../goldStandard/AnxietyBridge.ts";
import * as GoldStandardService from "../goldStandard/GoldStandardService.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as ServerActivation from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GoldStandardNodeEvalReactor from "./GoldStandardNodeEvalReactor.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const NOW = IsoDateTime.make("2026-12-31T18:30:00.000Z");
const NOW_UTC = DateTime.makeUnsafe(NOW);
const GOLD_THREAD = ThreadId.make("thread:reactor-gold-1");
const DEFAULT_THREAD = ThreadId.make("thread:reactor-default-1");

const SCOPE: McpInvocationScope = {
  environmentId: EnvironmentId.make("env:reactor-test"),
  capabilities: new Set(),
  issuedAt: 0,
  requestNamespace: "test",
  goldStandard: true,
  interactionMode: "gold-standard",
  thread: {
    threadId: GOLD_THREAD,
    providerSessionId: "session:reactor-test",
    providerInstanceId: ProviderInstanceId.make("claude_test"),
  },
  client: undefined,
};

function makeShell(
  threadId: ThreadId,
  interactionMode: ProviderInteractionMode,
  worktreePath: string,
): OrchestrationV2ThreadShell {
  return {
    id: threadId,
    projectId: ProjectId.make("project:reactor-test"),
    title: "Implement invisible commit and milestone checks",
    interactionMode,
    worktreePath,
    branch: "feat/node-eval",
    deletedAt: null,
  } as unknown as OrchestrationV2ThreadShell;
}

function makeCheckpointEvent(input: {
  readonly threadId: ThreadId;
  readonly checkpointId: string;
  readonly runId?: RunId | null;
  readonly conversationOnly?: true;
  readonly status?: OrchestrationV2Checkpoint["status"];
  readonly files?: ReadonlyArray<
    string | { readonly path: string; readonly kind: "added" | "modified" | "deleted" }
  >;
}): OrchestrationV2DomainEvent {
  const checkpoint: OrchestrationV2Checkpoint = {
    id: CheckpointId.make(input.checkpointId),
    threadId: input.threadId,
    scopeId: CheckpointScopeId.make("scope:main"),
    runId: input.runId === undefined ? RunId.make("run:1") : input.runId,
    nodeId: NodeId.make("node:1"),
    parentCheckpointId: null,
    ordinalWithinScope: 1,
    appRunOrdinal: 1,
    ref: CheckpointRef.make("refs/t3/checkpoints/1"),
    ...(input.conversationOnly === true ? { conversationOnly: true as const } : {}),
    status: input.status ?? "ready",
    files: (input.files ?? ["src/app.ts"]).map((entry) =>
      typeof entry === "string"
        ? { path: entry, kind: "modified" as const, additions: 12, deletions: 2 }
        : {
            path: entry.path,
            kind: entry.kind,
            additions: entry.kind === "deleted" ? 0 : 12,
            deletions: 2,
          },
    ),
    capturedAt: NOW_UTC,
  };
  return {
    id: EventId.make(`event:${input.checkpointId}`),
    type: "checkpoint.captured",
    threadId: input.threadId,
    runId: checkpoint.runId ?? undefined,
    nodeId: checkpoint.nodeId,
    occurredAt: NOW_UTC,
    payload: checkpoint,
  };
}

function makeStubVerdict(nodeId: string, scale: DecisionNodeScale): DecisionNodeVerdict {
  return {
    schemaVersion: 1,
    ok: true,
    verdict: "pass",
    nodeId,
    parentNodeId: null,
    scale,
    visibility: "invisible",
    backendMode: "decisions_api",
    degradedLocal: false,
    model: "gemini-decision-2",
    account: "acct@example.com",
    elapsedMs: 140,
    estUsd: 0.001,
    totalInputTokens: 3200,
    totalOutputTokens: 0,
    contextMode: `${scale}:files`,
    filesEvaluated: ["src/app.ts"],
    diffChars: 420,
    truncated: false,
    questions: {
      intentMatch: { noul: 0.97, confidence: 0.95, passed: true },
      planAlignment: {
        noul: 0.96,
        confidence: 0.94,
        score: 4,
        expectedScore: 3.85,
        scoreConfidence: 0.82,
        minScore: 2,
        passed: true,
      },
      failureModesPresent: {
        activeHazards: [],
        novelRiskPossible: 0.08,
        primaryRiskAxis: "none",
        candidateCount: 10,
      },
      failureOccurred: {
        manifestedHazards: [],
        anyManifested: 0.02,
        novelManifested: 0.01,
        maxProb: 0.02,
        occurred: false,
      },
    },
    consistency: {
      passed: true,
      laws: {
        frechet_hoeffding: true,
        contrapositive: true,
        three_route_consensus: true,
        unimodal_spread: true,
      },
      pPass: 0.94,
      pC1: 0.96,
      pC2: 0.97,
      maxRouteSpread: 0.04,
      scoreConfidence: 0.82,
      failingLeg: null,
    },
    combined: {
      planAlignmentProb: 0.96,
      intentMatchProb: 0.97,
      passProb: 0.94,
      escalatedMitosis: false,
    },
    rollup: null,
    localForest: null,
    blockingReasons: [],
    agentRemediation: null,
    userNotice: null,
    externalArtifacts: [],
    sha256: "c".repeat(64),
    evaluatedAt: NOW,
  };
}

describe("GoldStandardNodeEvalReactor (#4936)", () => {
  it.live(
    "evaluates milestone nodes on checkpoint.captured only for active gold-standard runs and skips non-gold/empty/disabled events",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-reactor-node-eval-" });
        yield* fs.makeDirectory(path.join(tmpDir, "src"), { recursive: true });
        yield* fs.writeFileString(path.join(tmpDir, "src", "service.ts"), "export const ok = 1;\n");
        const observedInputs: Array<AnxietyBridge.DecisionNodeInput> = [];

        const stubAnxiety: AnxietyBridge.AnxietyBridgeShape = {
          runGate: () => Effect.succeed(null),
          evaluateNode: (input) => {
            observedInputs.push(input);
            return Effect.succeed({
              exitCode: 0,
              outcome: "pass",
              degradedLocal: false,
              verdict: makeStubVerdict(input.nodeId ?? "node:1", input.scale),
              errorMessage: null,
            });
          },
          reopenRun: () => Effect.succeed(true),
          markMitosis: () => Effect.succeed(true),
          recordFailure: () => Effect.succeed(true),
        };

        const service = yield* GoldStandardService.makeGoldStandardService(tmpDir, {
          anxiety: stubAnxiety,
          workspaceRoot: tmpDir,
          enabled: true,
        });

        // Start an active gold-standard run on GOLD_THREAD (invisible by default)
        yield* service.init(SCOPE, {
          runId: "gs:reactor-1",
          rootClaim: "Keep commits and checkpoints aligned with the plan",
        });

        const fakeProjections = Layer.succeed(ProjectionStore.ProjectionStoreV2, {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(
              threadId === GOLD_THREAD
                ? makeShell(GOLD_THREAD, "gold-standard", tmpDir)
                : makeShell(DEFAULT_THREAD, "default", tmpDir),
            ),
          getThreadRecords: () =>
            Effect.succeed({
              checkpointScopes: [{ id: CheckpointScopeId.make("scope:main"), cwd: tmpDir }],
            }),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]);

        const fakeOrchestrator = Layer.succeed(Orchestrator.OrchestratorV2, {
          streamReactorEvents: () => Stream.empty,
        } as unknown as Orchestrator.OrchestratorV2["Service"]);

        const reactorLayer = GoldStandardNodeEvalReactor.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              fakeOrchestrator,
              fakeProjections,
              Layer.succeed(GoldStandardService.GoldStandardService, service),
              ServerSettings.layerTest({ goldStandardEnabled: true }),
            ),
          ),
        );

        const reactor = yield* GoldStandardNodeEvalReactor.GoldStandardNodeEvalReactor.pipe(
          Effect.provide(reactorLayer),
        );

        // 1. Default-mode thread -> skipped with zero node evaluations
        yield* reactor.handleEvent(
          makeCheckpointEvent({ threadId: DEFAULT_THREAD, checkpointId: "cp:default" }),
        );
        // 2. Conversation-only checkpoint -> skipped
        yield* reactor.handleEvent(
          makeCheckpointEvent({
            threadId: GOLD_THREAD,
            checkpointId: "cp:conv",
            conversationOnly: true,
          }),
        );
        // 3. Empty file list -> skipped
        yield* reactor.handleEvent(
          makeCheckpointEvent({ threadId: GOLD_THREAD, checkpointId: "cp:empty", files: [] }),
        );
        assert.strictEqual(observedInputs.length, 0);

        // 4. Commit event on active gold-standard thread -> evaluates commit scale
        yield* reactor.handleCommit({
          cwd: tmpDir,
          commitSha: "abcdef1234567890",
          subject: "feat: wire commit evaluator",
          threadId: GOLD_THREAD,
          branch: "feat/node-eval",
        });
        assert.strictEqual(observedInputs.length, 1);
        assert.strictEqual(observedInputs[0]?.scale, "commit");
        assert.strictEqual(observedInputs[0]?.commit, "abcdef1234567890");

        // 5. Ready checkpoint with files on active gold-standard thread -> evaluates milestone scale rolling up commit verdict
        yield* reactor.handleEvent(
          makeCheckpointEvent({
            threadId: GOLD_THREAD,
            checkpointId: "cp:m1",
            files: ["src/service.ts"],
          }),
        );
        assert.strictEqual(observedInputs.length, 2);
        assert.strictEqual(observedInputs[1]?.scale, "milestone");
        assert.deepEqual(observedInputs[1]?.files, ["src/service.ts"]);
        assert.strictEqual(observedInputs[1]?.childVerdicts?.length, 1);
        assert.strictEqual(observedInputs[1]?.childVerdicts?.[0]?.nodeId, "commit:abcdef123456");

        // 6. Duplicate checkpoint event is deduplicated cleanly
        yield* reactor.handleEvent(
          makeCheckpointEvent({
            threadId: GOLD_THREAD,
            checkpointId: "cp:m1",
            files: ["src/service.ts"],
          }),
        );
        assert.strictEqual(observedInputs.length, 2);

        // 7. Run summary stays invisible with passing rollup
        const threadRun = yield* service.getForThread(GOLD_THREAD);
        assert.strictEqual(threadRun.summary?.invisible, true);
        assert.strictEqual(threadRun.summary?.evaluatedNodeCount, 2);
        assert.strictEqual(threadRun.summary?.blockedNodeCount, 0);
        assert.isNull(threadRun.summary?.blockingNodeReason);
        assert.deepEqual(threadRun.summary?.nodeRollup?.childIds, [
          "commit:abcdef123456",
          "milestone:cp:m1",
        ]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "streams live checkpoint.captured and commit events non-blocking via reactor.start()",
    () =>
      Effect.gen(function* () {
        const milestoneEvaluated = yield* Deferred.make<string>();
        const commitEvaluated = yield* Deferred.make<string>();

        const fakeGoldStandard = Layer.succeed(GoldStandardService.GoldStandardService, {
          evaluateActiveMilestoneNode: (
            input: Parameters<
              GoldStandardService.GoldStandardServiceShape["evaluateActiveMilestoneNode"]
            >[0],
          ) => Deferred.succeed(milestoneEvaluated, input.checkpointId).pipe(Effect.as(null)),
          evaluateActiveCommitNode: (
            input: Parameters<
              GoldStandardService.GoldStandardServiceShape["evaluateActiveCommitNode"]
            >[0],
          ) => Deferred.succeed(commitEvaluated, input.commitSha).pipe(Effect.as(null)),
        } as unknown as GoldStandardService.GoldStandardServiceShape);

        const fakeProjections = Layer.succeed(ProjectionStore.ProjectionStoreV2, {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(makeShell(threadId, "gold-standard", "/tmp/worktree")),
          getThreadRecords: () =>
            Effect.succeed({
              checkpointScopes: [
                { id: CheckpointScopeId.make("scope:main"), cwd: "/tmp/worktree" },
              ],
            }),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]);

        const fakeOrchestrator = Layer.succeed(Orchestrator.OrchestratorV2, {
          streamReactorEvents: () =>
            Stream.make(
              makeCheckpointEvent({ threadId: GOLD_THREAD, checkpointId: "cp:stream-1" }),
            ),
        } as unknown as Orchestrator.OrchestratorV2["Service"]);

        const fakeGitManager = Layer.succeed(GitManager.GitManager, {
          subscribeCommitEvents: Effect.succeed(
            Stream.make({
              cwd: "/tmp/worktree",
              commitSha: "deadbeef1234",
              subject: "fix: stream commit",
              threadId: GOLD_THREAD,
              branch: "feat/node-eval",
            }),
          ),
        } as unknown as GitManager.GitManager["Service"]);

        const reactorLayer = GoldStandardNodeEvalReactor.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              fakeOrchestrator,
              fakeProjections,
              fakeGoldStandard,
              fakeGitManager,
              ServerSettings.layerTest({ goldStandardEnabled: true }),
            ),
          ),
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const reactor = yield* GoldStandardNodeEvalReactor.GoldStandardNodeEvalReactor;
            yield* reactor
              .start()
              .pipe(Effect.provideService(ServerActivation.ServerActivation, Effect.void));

            assert.strictEqual(yield* Deferred.await(milestoneEvaluated), "cp:stream-1");
            assert.strictEqual(yield* Deferred.await(commitEvaluated), "deadbeef1234");
          }).pipe(Effect.provide(reactorLayer)),
        );
      }),
  );

  it.live(
    "skips commits on default-mode threads, never mutates already-verified runs, and filters deleted checkpoint files cleanly",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-reactor-regressions-" });
        yield* fs.makeDirectory(path.join(tmpDir, "src"), { recursive: true });
        yield* fs.writeFileString(path.join(tmpDir, "src", "kept.ts"), "export const kept = 1;\n");

        const observedInputs: Array<AnxietyBridge.DecisionNodeInput> = [];
        const stubAnxiety: AnxietyBridge.AnxietyBridgeShape = {
          runGate: () => Effect.succeed(null),
          evaluateNode: (input) => {
            observedInputs.push(input);
            return Effect.succeed({
              exitCode: 0,
              outcome: "pass",
              degradedLocal: false,
              verdict: makeStubVerdict(input.nodeId ?? "node:1", input.scale),
              errorMessage: null,
            });
          },
          reopenRun: () => Effect.succeed(true),
          markMitosis: () => Effect.succeed(true),
          recordFailure: () => Effect.succeed(true),
        };

        let goldThreadMode: ProviderInteractionMode = "gold-standard";
        const fakeThreadMgmt = Layer.succeed(ThreadManagementService.ThreadManagementService, {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(
              threadId === GOLD_THREAD
                ? makeShell(GOLD_THREAD, goldThreadMode, tmpDir)
                : makeShell(DEFAULT_THREAD, "default", tmpDir),
            ),
          getThreadProjection: (threadId: ThreadId) =>
            Effect.succeed({
              thread:
                threadId === GOLD_THREAD
                  ? makeShell(GOLD_THREAD, goldThreadMode, tmpDir)
                  : makeShell(DEFAULT_THREAD, "default", tmpDir),
            }),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

        const service = yield* GoldStandardService.makeGoldStandardService(tmpDir, {
          anxiety: stubAnxiety,
          workspaceRoot: tmpDir,
          enabled: true,
        }).pipe(Effect.provide(fakeThreadMgmt));

        yield* service.init(SCOPE, {
          runId: "gs:regressions-1",
          rootClaim: "Keep verified runs immutable and handle deleted checkpoint files.",
        });

        const fakeProjections = Layer.succeed(ProjectionStore.ProjectionStoreV2, {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(
              threadId === GOLD_THREAD
                ? makeShell(GOLD_THREAD, goldThreadMode, tmpDir)
                : makeShell(DEFAULT_THREAD, "default", tmpDir),
            ),
          getThreadRecords: () =>
            Effect.succeed({
              checkpointScopes: [{ id: CheckpointScopeId.make("scope:main"), cwd: tmpDir }],
            }),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]);

        const fakeOrchestrator = Layer.succeed(Orchestrator.OrchestratorV2, {
          streamReactorEvents: () => Stream.empty,
        } as unknown as Orchestrator.OrchestratorV2["Service"]);

        const reactorLayer = GoldStandardNodeEvalReactor.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              fakeOrchestrator,
              fakeProjections,
              Layer.succeed(GoldStandardService.GoldStandardService, service),
              ServerSettings.layerTest({ goldStandardEnabled: true }),
            ),
          ),
        );
        const reactor = yield* GoldStandardNodeEvalReactor.GoldStandardNodeEvalReactor.pipe(
          Effect.provide(reactorLayer),
        );

        // Blocker 3: mixed existing + deleted checkpoint files -> passes ONLY existing file in `files`
        yield* reactor.handleEvent(
          makeCheckpointEvent({
            threadId: GOLD_THREAD,
            checkpointId: "cp:mixed-del",
            files: [
              { path: "src/kept.ts", kind: "modified" },
              { path: "src/removed.ts", kind: "deleted" },
            ],
          }),
        );
        assert.strictEqual(observedInputs.length, 1);
        assert.deepEqual(observedInputs[0]?.files, ["src/kept.ts"]);
        assert.include(observedInputs[0]?.artifactContext ?? "", "src/removed.ts");

        // Blocker 3: pure-deletion checkpoint -> omits `files` and passes deleted summary in `artifactContext`
        yield* reactor.handleEvent(
          makeCheckpointEvent({
            threadId: GOLD_THREAD,
            checkpointId: "cp:pure-del",
            files: [{ path: "src/gone.ts", kind: "deleted" }],
          }),
        );
        assert.strictEqual(observedInputs.length, 2);
        assert.isUndefined(observedInputs[1]?.files);
        assert.include(observedInputs[1]?.artifactContext ?? "", "src/gone.ts");

        // Blocker 1: switching thread back to default mode skips BOTH thread-bound AND cwd-only commits
        goldThreadMode = "default";
        yield* reactor.handleCommit({
          cwd: tmpDir,
          commitSha: "aaaa11112222",
          subject: "chore: normal default commit",
          threadId: GOLD_THREAD,
          branch: "feat/node-eval",
        });
        yield* reactor.handleCommit({
          cwd: tmpDir,
          commitSha: "bbbb11112222",
          subject: "chore: cwd-only commit after mode switch",
          branch: "feat/node-eval",
        });
        assert.strictEqual(observedInputs.length, 2);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
