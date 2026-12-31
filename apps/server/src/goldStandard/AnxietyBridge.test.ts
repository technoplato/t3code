import * as NodeOS from "node:os";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, IsoDateTime, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  DecisionNodeOutcome,
  DecisionNodeScale,
  DecisionNodeVerdict,
  DecisionRouteVote,
  ScoutReport,
} from "@t3tools/contracts/goldStandard";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as GoldStandardHandlers from "../mcp/toolkits/goldStandard/handlers.ts";
import { GoldStandardToolkit } from "../mcp/toolkits/goldStandard/tools.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as AnxietyBridge from "./AnxietyBridge.ts";
import * as GoldStandardRunner from "./GoldStandardRunner.ts";
import * as GoldStandardService from "./GoldStandardService.ts";

const NOW = IsoDateTime.make("2026-12-28T23:00:00.000Z");

const SCOPE: McpInvocationScope = {
  environmentId: EnvironmentId.make("env:anxiety-test"),
  capabilities: new Set(),
  issuedAt: 0,
  requestNamespace: "test",
  goldStandard: true,
  interactionMode: "gold-standard",
  thread: {
    threadId: ThreadId.make("thread:anxiety-bridge-test"),
    providerSessionId: "session:anxiety-test",
    providerInstanceId: ProviderInstanceId.make("claude_test"),
  },
  client: undefined,
};

function makeFakeRunner(options?: {
  readonly sourceState?: { updated: boolean };
  readonly side1Path?: string;
  readonly side2Path?: string;
  readonly failRootFirst?: boolean;
}): GoldStandardRunner.GoldStandardRunnerShape {
  let evalCount = 0;
  return {
    captureSource: (threadId, _recordingRefs, existingSlices) =>
      Effect.succeed({
        threadId,
        messages: [
          {
            messageId: "msg:user:1",
            role: "user",
            text: "Wire Anxiety milestone gates cleanly into Gold Standard Mode.",
            createdAt: NOW,
          },
          ...(options?.sourceState?.updated
            ? [
                {
                  messageId: "msg:user:2",
                  role: "user" as const,
                  text: "Keep Anxiety artifacts strictly on side 1.",
                  createdAt: NOW,
                },
              ]
            : []),
        ],
        recordingSlices: [...(existingSlices ?? [])],
        sourceDigest: options?.sourceState?.updated
          ? "sha:anxiety-source-2"
          : "sha:anxiety-source-1",
        capturedAt: NOW,
      }),
    runFastScouts: (_scope, run) => {
      const idx = run.readings.length + 1;
      const reports: ReadonlyArray<ScoutReport> = [
        {
          scoutId: `scout-he-${idx}`,
          model: "gemini-helium",
          witnessThreadId: ThreadId.make(`thread:ax-scout-he-${idx}`),
          understood: "Wire Anxiety into Gold Standard.",
          questions: [],
          startedAt: NOW,
          completedAt: NOW,
          elapsedMs: 120,
        },
        {
          scoutId: `scout-h-${idx}`,
          model: "claude-haiku-5-5",
          witnessThreadId: ThreadId.make(`thread:ax-scout-h-${idx}`),
          understood: "Wire Anxiety into Gold Standard.",
          questions: [],
          startedAt: NOW,
          completedAt: NOW,
          elapsedMs: 140,
        },
      ];
      return Effect.succeed(reports);
    },
    runTriRouteJudges: (_scope, _run, cell, _summary, _evidencePaths, candidateSha256) => {
      evalCount += 1;
      const failNow = options?.failRootFirst === true && cell.id === "cell:root" && evalCount === 1;
      const votes: readonly [DecisionRouteVote, DecisionRouteVote, DecisionRouteVote] = [
        {
          routeId: "route-fable",
          model: "claude-fable-5-2",
          witnessThreadId: ThreadId.make(`thread:ax-fable-ab-${evalCount}`),
          compositeWitnessThreadId: ThreadId.make(`thread:ax-fable-p-${evalCount}`),
          responded: true,
          constituentA: true,
          constituentB: !failNow,
          composite: !failNow,
          compositeAskedBlind: true,
          calibrationPassed: true,
          calibrationTestedDefect: true,
          evidence: "Verified against pinned source.",
          candidateSha256,
          recordedAt: NOW,
        },
        {
          routeId: "route-carbon",
          model: "gemini-4-carbon",
          witnessThreadId: ThreadId.make(`thread:ax-carbon-ab-${evalCount}`),
          compositeWitnessThreadId: ThreadId.make(`thread:ax-carbon-p-${evalCount}`),
          responded: true,
          constituentA: true,
          constituentB: true,
          composite: true,
          compositeAskedBlind: true,
          calibrationPassed: true,
          calibrationTestedDefect: true,
          evidence: "Verified against pinned source.",
          candidateSha256,
          recordedAt: NOW,
        },
        {
          routeId: "route-opus",
          model: "claude-opus-5-6",
          witnessThreadId: ThreadId.make(`thread:ax-opus-ab-${evalCount}`),
          compositeWitnessThreadId: ThreadId.make(`thread:ax-opus-p-${evalCount}`),
          responded: true,
          constituentA: true,
          constituentB: !failNow,
          composite: !failNow,
          compositeAskedBlind: true,
          calibrationPassed: true,
          calibrationTestedDefect: true,
          evidence: "Verified against pinned source.",
          candidateSha256,
          recordedAt: NOW,
        },
      ];
      return Effect.succeed(votes);
    },
    auditChildThreadsAndMetaJudge: () =>
      Effect.succeed({
        childChecks: [
          {
            threadId: ThreadId.make("thread:ax-scout-he-1"),
            role: "scout",
            model: "gemini-helium",
            accessedPaths: [options?.side1Path ?? "/audit/side1/source.md"],
            forbiddenHits: [],
            isolated: true,
          },
          {
            threadId: ThreadId.make("thread:ax-fable-ab-1"),
            role: "route_constituents",
            model: "claude-fable-5-2",
            accessedPaths: [options?.side2Path ?? "/audit/side2/disk.md"],
            forbiddenHits: [],
            isolated: true,
          },
        ],
        side1Tiers: ["He", "H", "Fable"],
        side2Tiers: ["Fable", "C", "Opus", "Ne"],
        side1Models: ["gemini-helium", "claude-haiku-5-5"],
        side2Models: ["claude-fable-5-2", "gemini-4-carbon", "claude-opus-5-6", "gemini-4-neon"],
        childSide1Paths: [options?.side1Path ?? "/audit/side1/source.md"],
        childSide2Paths: [options?.side2Path ?? "/audit/side2/disk.md"],
        metaAuditor: {
          witnessThreadId: ThreadId.make("thread:ax-meta-auditor-1"),
          model: "gemini-4-neon",
          passed: true,
          findings: [],
          auditedAt: NOW,
        },
      }),
    verifyPersistedRunWitnesses: () => Effect.succeed({ valid: true, reasons: [] }),
  };
}

function makeStubVerdict(input: {
  readonly runId: string;
  readonly hook: AnxietyBridge.AnxietyGateHook;
  readonly verdict: "pass" | "block" | "mitosis";
  readonly violations?: ReadonlyArray<string>;
  readonly externalArtifacts?: ReadonlyArray<AnxietyBridge.AnxietyExternalArtifact>;
  readonly degradedLocal?: boolean;
}): AnxietyBridge.AnxietyGateVerdict {
  return {
    schemaVersion: 1,
    ok: input.verdict === "pass",
    verdict: input.verdict,
    anxietyRunId: input.runId,
    milestone: input.hook,
    hook: input.hook,
    gateToken: {
      milestone: input.hook,
      tokenSha256: "a".repeat(64),
      priorTokenSha256: null,
      backendMode: input.degradedLocal ? "degraded_local_ydf" : "decisions_and_ydf",
    },
    elapsedMs: 12,
    creditsUsd: 0,
    domains: ["infra"],
    projectSlug: "t3code",
    thermostat: {
      engine_mode: input.degradedLocal ? "local_ydf_fallback" : "dual_fused",
      p_misinterpretation: input.verdict === "pass" ? 0.1 : 0.9,
      expected_blast_radius: 1,
      actionability_kappa: 0.9,
      anxiety_signal: input.verdict === "pass" ? 0.1 : 0.9,
      joy_signal: 0.85,
      balance_score: input.verdict === "pass" ? 0.75 : -0.4,
      regime: input.verdict === "pass" ? "flow" : "block",
      recommended_action:
        input.verdict === "pass" ? "proceed" : input.verdict === "mitosis" ? "decompose" : "block",
      epistemic_alarm: false,
      joy_override_applied: false,
    },
    memoryHits: [],
    activeChecks: [
      {
        check_id: "chk_no_polling",
        title: "No polling loops",
        taxonomy_id: "F8.2",
        tier: "light",
        expected_latency_ms: 15,
        predicate: "No sleep/kqueue polling loop",
      },
    ],
    fractalDepthReached: 1,
    violations: [...(input.violations ?? [])],
    anxietySketchAscii: "+--- ANXIETY ---+",
    joySketchAscii: "+--- JOY ---+",
    mainScreenAscii77: "+--- MAIN SCREEN ---+",
    externalArtifacts: [...(input.externalArtifacts ?? [])],
  };
}

function makeStubNodeVerdict(input: {
  readonly nodeId: string;
  readonly scale: DecisionNodeScale;
  readonly verdict: DecisionNodeOutcome;
  readonly parentNodeId?: string | null;
  readonly visibility?: "invisible" | "standard";
  readonly planProb?: number;
  readonly intentProb?: number;
  readonly passProb?: number;
  readonly blockingReasons?: ReadonlyArray<string>;
  readonly agentRemediation?: string | null;
  readonly userNotice?: string | null;
  readonly externalArtifacts?: ReadonlyArray<AnxietyBridge.AnxietyExternalArtifact>;
}): DecisionNodeVerdict {
  const isOffline = input.verdict === "offline";
  const isPass = input.verdict === "pass";
  return {
    schemaVersion: 1,
    ok: isPass,
    verdict: input.verdict,
    nodeId: input.nodeId,
    parentNodeId: input.parentNodeId ?? null,
    scale: input.scale,
    visibility: input.visibility ?? "invisible",
    backendMode: isOffline ? "degraded_local_ydf" : "decisions_api",
    degradedLocal: isOffline,
    model: "gemini-decision-2",
    account: isOffline ? null : "acct@example.com",
    elapsedMs: 185,
    estUsd: isOffline ? 0 : 0.0012,
    totalInputTokens: isOffline ? 0 : 4120,
    totalOutputTokens: 0,
    contextMode: `${input.scale}:HEAD`,
    filesEvaluated: ["src/service.ts"],
    diffChars: 840,
    truncated: false,
    questions: {
      intentMatch: {
        noul: input.intentProb ?? (isPass ? 0.96 : 0.25),
        confidence: 0.95,
        passed: isPass,
      },
      planAlignment: {
        noul: input.planProb ?? (isPass ? 0.95 : 0.2),
        confidence: 0.93,
        score: isPass ? 4 : 1,
        expectedScore: isPass ? 3.8 : 1.0,
        scoreConfidence: 0.78,
        minScore: 2,
        passed: isPass,
      },
      failureModesPresent: {
        activeHazards: [],
        novelRiskPossible: 0.1,
        primaryRiskAxis: isPass ? "none" : "F3",
        candidateCount: 12,
      },
      failureOccurred: {
        manifestedHazards: [],
        anyManifested: isPass ? 0.04 : 0.85,
        novelManifested: 0.02,
        maxProb: isPass ? 0.04 : 0.85,
        occurred: input.verdict === "block",
      },
    },
    consistency: {
      passed: input.verdict !== "unproved",
      laws: {
        frechet_hoeffding: input.verdict !== "unproved",
        contrapositive: true,
        three_route_consensus: input.verdict !== "unproved",
        unimodal_spread: true,
      },
      pPass: input.passProb ?? (isPass ? 0.93 : 0.2),
      pC1: input.planProb ?? (isPass ? 0.95 : 0.2),
      pC2: input.intentProb ?? (isPass ? 0.96 : 0.25),
      maxRouteSpread: input.verdict === "unproved" ? 0.42 : 0.05,
      scoreConfidence: 0.78,
      failingLeg: input.verdict === "unproved" ? "three_route_consensus" : null,
    },
    combined: {
      planAlignmentProb: input.planProb ?? (isPass ? 0.95 : 0.2),
      intentMatchProb: input.intentProb ?? (isPass ? 0.96 : 0.25),
      passProb: input.passProb ?? (isPass ? 0.93 : 0.2),
      escalatedMitosis: input.verdict === "unproved",
    },
    rollup: null,
    localForest: {
      modelVersion: "ydf_gbdt_v1",
      pMisinterpretation: isPass ? 0.12 : 0.78,
      expectedBlastRadius: isPass ? 1.1 : 3.2,
      recommendedGateAction: isPass ? "proceed" : "block",
      inferenceMs: 0.28,
    },
    blockingReasons: [...(input.blockingReasons ?? [])],
    agentRemediation: input.agentRemediation ?? null,
    userNotice: input.userNotice ?? null,
    externalArtifacts: [...(input.externalArtifacts ?? [])],
    sha256: "b".repeat(64),
    evaluatedAt: NOW,
  };
}

const layerProcessAndNode = ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer));

describe("AnxietyBridge & GoldStandardService integration", () => {
  it.live("returns null gracefully when the anxiety binary is absent", () =>
    Effect.gen(function* () {
      const bridge = yield* AnxietyBridge.makeAnxietyBridge({
        binPath: "/nonexistent/path/to/anxiety-binary",
      });
      const gate = yield* bridge.runGate("intake", {
        runId: "gs:missing-bin",
        threadId: SCOPE.thread!.threadId,
        workspaceRoot: "/tmp",
        rootClaim: "Verify graceful fallback",
      });
      assert.isNull(gate);
      assert.isFalse(yield* bridge.reopenRun("gs:missing-bin", "test"));
      assert.isFalse(yield* bridge.markMitosis("gs:missing-bin", ["a", "b"]));
      assert.isFalse(
        yield* bridge.recordFailure({
          scope: "project",
          key: "test",
          taxonomy: "F3.1",
          title: "Missing binary",
          cause: "n/a",
          fix: "n/a",
        }),
      );
    }).pipe(Effect.provide(layerProcessAndNode)),
  );

  it.live(
    "forces MitosisRequired with anxiety:main-screen and records failure when evaluate gate blocks (exit 2) or demands mitosis (exit 3)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-anxiety-block-" });
        const evidenceFile = path.join(tmpDir, "evidence.txt");
        yield* fs.writeFileString(evidenceFile, "candidate evidence\n");

        const recordedFailures: Array<AnxietyBridge.AnxietyMemoryRecordInput> = [];
        const hooksCalled: Array<AnxietyBridge.AnxietyGateHook> = [];

        const blockingAnxiety: AnxietyBridge.AnxietyBridgeShape = {
          runGate: (hook, input) => {
            hooksCalled.push(hook);
            if (hook === "evaluate") {
              return Effect.succeed({
                exitCode: 2,
                degradedLocal: true,
                verdict: makeStubVerdict({
                  runId: input.runId,
                  hook,
                  verdict: "block",
                  violations: ["chk_no_polling: polling loop detected"],
                  degradedLocal: true,
                }),
                errorMessage: "chk_no_polling: polling loop detected",
              });
            }
            return Effect.succeed({
              exitCode: 75,
              degradedLocal: true,
              verdict: makeStubVerdict({
                runId: input.runId,
                hook,
                verdict: "pass",
                degradedLocal: true,
              }),
              errorMessage: null,
            });
          },
          reopenRun: () => Effect.succeed(true),
          evaluateNode: () => Effect.succeed(null),
          markMitosis: () => Effect.succeed(true),
          recordFailure: (entry) => {
            recordedFailures.push(entry);
            return Effect.succeed(true);
          },
        };

        const service = yield* GoldStandardService.makeGoldStandardService(tmpDir, {
          runner: makeFakeRunner(),
          anxiety: blockingAnxiety,
          workspaceRoot: tmpDir,
        });

        const runId = "gs:anxiety-block-1";
        yield* service.init(SCOPE, {
          runId,
          rootClaim: "Wire Anxiety milestone gates cleanly into Gold Standard Mode.",
        });
        yield* service.understand(SCOPE, { runId });

        const evalRes = yield* service.evaluate(SCOPE, {
          runId,
          cellId: "cell:root",
          summary: "Wired Anxiety gates cleanly.",
          evidencePaths: [evidenceFile],
          externalArtifacts: [{ label: "evidence", pathOrUri: evidenceFile }],
        });

        assert.equal(evalRes.verdict._tag, "MitosisRequired");
        if (evalRes.verdict._tag === "MitosisRequired") {
          assert.equal(evalRes.verdict.reason, "anxiety_gate_blocked");
          assert.include(evalRes.verdict.failingRoutes, "anxiety:main-screen");
          assert.include(evalRes.verdict.detail, "chk_no_polling");
        }
        assert.equal(evalRes.run.cells["cell:root"]?.status, "mitosis");
        assert.equal(evalRes.run.phase, "decomposing");
        assert.deepEqual(hooksCalled, ["intake", "understand", "evaluate"]);
        assert.equal(recordedFailures.length, 1);
        assert.equal(recordedFailures[0]?.taxonomy, "F8.2");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "enforces strict side1/side2 isolation and fails MetaAuditReport when Anxiety audit gate returns exit 2",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-anxiety-audit-" });
        const side1File = path.join(tmpDir, "side1.md");
        const side2File = path.join(tmpDir, "side2.md");
        const evidenceFile = path.join(tmpDir, "evidence.txt");
        const sketchesFile = path.join(tmpDir, "sketches.md");
        yield* fs.writeFileString(side1File, "side1 source\n");
        yield* fs.writeFileString(side2File, "side2 disk\n");
        yield* fs.writeFileString(evidenceFile, "evidence\n");
        yield* fs.writeFileString(sketchesFile, "# Anxiety & Joy sketches\n");

        const observedAuditInputs: Array<AnxietyBridge.AnxietyGateInput> = [];
        const recordedFailures: Array<AnxietyBridge.AnxietyMemoryRecordInput> = [];

        const auditBlockingAnxiety: AnxietyBridge.AnxietyBridgeShape = {
          runGate: (hook, input) => {
            if (hook === "understand") {
              return Effect.succeed({
                exitCode: 0,
                degradedLocal: false,
                verdict: makeStubVerdict({
                  runId: input.runId,
                  hook,
                  verdict: "pass",
                  externalArtifacts: [
                    { label: `anxiety:sketches:${input.runId}`, pathOrUri: sketchesFile },
                  ],
                }),
                errorMessage: null,
              });
            }
            if (hook === "audit") {
              observedAuditInputs.push(input);
              return Effect.succeed({
                exitCode: 2,
                degradedLocal: false,
                verdict: makeStubVerdict({
                  runId: input.runId,
                  hook,
                  verdict: "block",
                  violations: ["token_chain_tampered: broken prior_token_sha256"],
                }),
                errorMessage: "token_chain_tampered: broken prior_token_sha256",
              });
            }
            return Effect.succeed({
              exitCode: 0,
              degradedLocal: false,
              verdict: makeStubVerdict({ runId: input.runId, hook, verdict: "pass" }),
              errorMessage: null,
            });
          },
          reopenRun: () => Effect.succeed(true),
          evaluateNode: () => Effect.succeed(null),
          markMitosis: () => Effect.succeed(true),
          recordFailure: (entry) => {
            recordedFailures.push(entry);
            return Effect.succeed(true);
          },
        };

        const service = yield* GoldStandardService.makeGoldStandardService(tmpDir, {
          runner: makeFakeRunner({ side1Path: side1File, side2Path: side2File }),
          anxiety: auditBlockingAnxiety,
          workspaceRoot: tmpDir,
        });

        const runId = "gs:anxiety-audit-block";
        yield* service.init(SCOPE, {
          runId,
          rootClaim: "Wire Anxiety milestone gates cleanly into Gold Standard Mode.",
          ideas: [
            {
              id: "idea:1",
              quote: "Wire Anxiety milestone gates cleanly into Gold Standard Mode.",
              cellId: "cell:root",
              status: "verified",
            },
          ],
        });
        yield* service.understand(SCOPE, { runId });
        const ev = yield* service.evaluate(SCOPE, {
          runId,
          cellId: "cell:root",
          summary: "Wired Anxiety milestone gates cleanly into Gold Standard Mode.",
          evidencePaths: [evidenceFile],
          externalArtifacts: [{ label: "evidence", pathOrUri: evidenceFile }],
        });
        assert.equal(ev.verdict._tag, "Agreed");

        const audit = yield* service.audit(SCOPE, {
          runId,
          side1Inputs: [side1File],
          side2Inputs: [side2File],
        });

        const observedAuditInput = observedAuditInputs[0];
        assert.isDefined(observedAuditInput);
        // Strict side1/side2 law: Anxiety's sketches.md appears ONLY in side1Inputs, NEVER side2Inputs.
        assert.include(observedAuditInput.side1Inputs ?? [], sketchesFile);
        assert.notInclude(observedAuditInput.side2Inputs ?? [], sketchesFile);
        assert.isFalse(audit.report.passed);
        assert.equal(audit.run.phase, "meta_auditing");
        assert.isTrue(audit.report.violations.some((v) => v.includes("token_chain_tampered")));
        assert.equal(recordedFailures.length, 1);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "runs end-to-end against the real ~/.local/bin/anxiety CLI (when installed) across init -> understand -> fail -> decompose -> leaves -> recompose -> audit",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const binPath = path.join(NodeOS.homedir(), ".local", "bin", "anxiety");
        const installed = yield* fs.exists(binPath).pipe(Effect.orElseSucceed(() => false));
        if (!installed) {
          return;
        }

        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-anxiety-real-" });
        const anxietyDataDir = path.join(tmpDir, "anxiety-data");
        yield* fs.makeDirectory(anxietyDataDir, { recursive: true });
        // Copy the tiny 24 KB YDF forest model if present so isolated ANXIETY_DATA_DIR has zero side effects on ~/.local/share/anxiety.
        const liveModel = path.join(
          NodeOS.homedir(),
          ".local",
          "share",
          "anxiety",
          "models",
          "forest_active.json",
        );
        if (yield* fs.exists(liveModel).pipe(Effect.orElseSucceed(() => false))) {
          yield* fs.makeDirectory(path.join(anxietyDataDir, "models"), { recursive: true });
          yield* fs.copyFile(liveModel, path.join(anxietyDataDir, "models", "forest_active.json"));
        }

        const side1File = path.join(tmpDir, "side1.md");
        const side2File = path.join(tmpDir, "side2.md");
        const evidenceFile = path.join(tmpDir, "deliverable.txt");
        yield* fs.writeFileString(side1File, "side1 source\n");
        yield* fs.writeFileString(side2File, "side2 disk\n");
        yield* fs.writeFileString(evidenceFile, "ALPHA=1\nBETA=2\nGAMMA=3\n");

        const bridge = yield* AnxietyBridge.makeAnxietyBridge({
          binPath,
          env: { ANXIETY_DATA_DIR: anxietyDataDir },
          dryRunNode: true,
        });

        const service = yield* GoldStandardService.makeGoldStandardService(tmpDir, {
          runner: makeFakeRunner({
            side1Path: side1File,
            side2Path: side2File,
            failRootFirst: true,
          }),
          anxiety: bridge,
          workspaceRoot: tmpDir,
        });

        const runId = "gs:anxiety-real-cli-roundtrip";
        yield* service.init(SCOPE, {
          runId,
          rootClaim: "Wire Anxiety milestone gates cleanly into Gold Standard Mode.",
          ideas: [
            {
              id: "idea:1",
              quote: "Wire Anxiety milestone gates cleanly into Gold Standard Mode.",
              cellId: "cell:root",
              status: "verified",
            },
          ],
        });
        yield* service.understand(SCOPE, { runId });

        // First evaluate fails on judges -> mitosis -> decompose -> leaves -> recompose -> audit!
        const firstEval = yield* service.evaluate(SCOPE, {
          runId,
          cellId: "cell:root",
          summary: "Initial incomplete pass.",
          evidencePaths: [evidenceFile],
          externalArtifacts: [{ label: "deliverable", pathOrUri: evidenceFile }],
        });
        assert.equal(firstEval.verdict._tag, "MitosisRequired");

        const dec = yield* service.decompose(SCOPE, {
          runId,
          cellId: "cell:root",
          children: [
            { id: "cell:root.1", claim: "Wire AnxietyBridge service and CLI contract" },
            { id: "cell:root.2", claim: "Preserve strict side1/side2 isolation at audit" },
          ],
        });
        assert.equal(dec.childIds.length, 2);

        const c1 = yield* service.evaluate(SCOPE, {
          runId,
          cellId: "cell:root.1",
          summary: "Implemented AnxietyBridge service and CLI contract cleanly.",
          evidencePaths: [evidenceFile],
        });
        assert.equal(c1.verdict._tag, "Agreed");

        const c2 = yield* service.evaluate(SCOPE, {
          runId,
          cellId: "cell:root.2",
          summary: "Preserved strict side1/side2 isolation across audit.",
          evidencePaths: [evidenceFile],
        });
        assert.equal(c2.verdict._tag, "Agreed");

        const rec = yield* service.recompose(SCOPE, {
          runId,
          cellId: "cell:root",
          synthesizedSummary:
            "Wired Anxiety milestone gates cleanly with strict side1/side2 isolation.",
          evidencePaths: [evidenceFile],
        });
        assert.equal(rec.verdict._tag, "Agreed");

        const audit = yield* service.audit(SCOPE, {
          runId,
          side1Inputs: [side1File],
          side2Inputs: [side2File],
        });
        assert.isTrue(
          audit.report.passed,
          `Expected passed audit, got: ${audit.report.violations.join("; ")}`,
        );
        assert.isTrue(audit.report.isolationDisjoint);
        assert.equal(audit.run.phase, "verified");

        const labels = audit.run.receipts.map((r) => r.label);
        assert.isTrue(labels.some((l) => l.startsWith(`anxiety:intake:${runId}`)));
        assert.isTrue(labels.some((l) => l.startsWith(`anxiety:understand:${runId}`)));
        assert.isTrue(labels.some((l) => l.startsWith(`anxiety:sketches:${runId}`)));
        assert.isTrue(labels.some((l) => l.startsWith(`anxiety:evaluate:${runId}`)));
        assert.isTrue(labels.some((l) => l.startsWith(`anxiety:audit:${runId}`)));
      }).pipe(Effect.provide(layerProcessAndNode)),
  );

  it.effect(
    "AnxietyBridge.evaluateNode discovers ANXIETY_BIN / PATH and handles exit codes 0, 2, 3, 4, 75, timeout, and missing binary (#4936)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-node-eval-bridge-" });
        const fakeBin = path.join(tmpDir, "anxiety");
        yield* fs.writeFileString(fakeBin, "#!/bin/sh\nexit 0\n");

        const capturedCalls: Array<{
          readonly command: string;
          readonly args: ReadonlyArray<string>;
          readonly stdin: string | undefined;
        }> = [];

        const responses: Array<{
          readonly code: number | null;
          readonly stdout: string;
          readonly stderr?: string;
          readonly timedOut?: boolean;
        }> = [
          // 0: pass
          {
            code: 0,
            stdout: JSON.stringify(
              makeStubNodeVerdict({ nodeId: "commit:ok", scale: "commit", verdict: "pass" }),
            ),
          },
          // 2: block
          {
            code: 2,
            stdout: JSON.stringify(
              makeStubNodeVerdict({
                nodeId: "commit:blk",
                scale: "commit",
                verdict: "block",
                blockingReasons: ["intent_mismatch"],
                agentRemediation: "Implement the missing timeout guard.",
                userNotice: "Commit missed the timeout guard.",
              }),
            ),
          },
          // 3: unproved
          {
            code: 3,
            stdout: JSON.stringify(
              makeStubNodeVerdict({
                nodeId: "milestone:unp",
                scale: "milestone",
                verdict: "unproved",
                blockingReasons: ["consistency_disagreement"],
              }),
            ),
          },
          // 4: contract error
          {
            code: 4,
            stdout: JSON.stringify({
              schemaVersion: 1,
              ok: false,
              errorCode: "invalid_scale",
              message: "Bad node payload",
            }),
          },
          // 75: offline degraded local YDF
          {
            code: 75,
            stdout: JSON.stringify(
              makeStubNodeVerdict({
                nodeId: "commit:off",
                scale: "commit",
                verdict: "offline",
                blockingReasons: ["decisions_api_offline: timeout"],
              }),
            ),
          },
          // timeout -> null
          {
            code: null,
            stdout: "",
            timedOut: true,
          },
        ];

        const mockRunnerLayer = Layer.succeed(
          ProcessRunner.ProcessRunner,
          ProcessRunner.ProcessRunner.of({
            run: (opts) => {
              capturedCalls.push({
                command: opts.command,
                args: [...(opts.args ?? [])],
                stdin: typeof opts.stdin === "string" ? opts.stdin : undefined,
              });
              const next = responses.shift() ?? { code: 0, stdout: "" };
              return Effect.succeed({
                code: next.code as ProcessRunner.ProcessRunOutput["code"],
                signal: null,
                stdout: next.stdout,
                stderr: next.stderr ?? "",
                stdoutTruncated: false,
                stderrTruncated: false,
                stdoutInvalidUtf8: false,
                stderrInvalidUtf8: false,
                timedOut: next.timedOut === true,
              });
            },
          }),
        );

        // Discovers binary via ANXIETY_BIN without hardcoded usernames
        const bridgeFromEnv = yield* AnxietyBridge.makeAnxietyBridge({
          env: { ANXIETY_BIN: fakeBin, PATH: "" },
        }).pipe(Effect.provide(mockRunnerLayer));

        const r0 = yield* bridgeFromEnv.evaluateNode({
          nodeId: "commit:ok",
          scale: "commit",
          commit: "HEAD",
          workspaceRoot: tmpDir,
        });
        assert.isNotNull(r0);
        assert.strictEqual(r0!.exitCode, 0);
        assert.strictEqual(r0!.outcome, "pass");
        assert.strictEqual(r0!.degradedLocal, false);
        assert.strictEqual(r0!.verdict?.nodeId, "commit:ok");
        assert.strictEqual(capturedCalls[0]?.command, fakeBin);
        assert.deepEqual(capturedCalls[0]?.args, [
          "decide",
          "node",
          "--invisible",
          "--json",
          "--strict",
          "--require-online",
        ]);
        assert.include(capturedCalls[0]?.stdin ?? "", '"visibility":"invisible"');

        // Also discovers via PATH when ANXIETY_BIN is unset
        const bridgeFromPath = yield* AnxietyBridge.makeAnxietyBridge({
          env: { PATH: tmpDir },
        }).pipe(Effect.provide(mockRunnerLayer));

        const r2 = yield* bridgeFromPath.evaluateNode({
          nodeId: "commit:blk",
          scale: "commit",
          workspaceRoot: tmpDir,
        });
        assert.strictEqual(r2?.exitCode, 2);
        assert.strictEqual(r2?.outcome, "block");
        assert.strictEqual(r2?.verdict?.agentRemediation, "Implement the missing timeout guard.");
        assert.strictEqual(r2?.errorMessage, "Commit missed the timeout guard.");

        const r3 = yield* bridgeFromPath.evaluateNode({
          nodeId: "milestone:unp",
          scale: "milestone",
          workspaceRoot: tmpDir,
        });
        assert.strictEqual(r3?.exitCode, 3);
        assert.strictEqual(r3?.outcome, "unproved");
        assert.isTrue(r3?.verdict?.combined.escalatedMitosis);

        const r4 = yield* bridgeFromPath.evaluateNode({
          nodeId: "commit:bad",
          scale: "commit",
          workspaceRoot: tmpDir,
        });
        assert.strictEqual(r4?.exitCode, 4);
        assert.strictEqual(r4?.outcome, "contract_error");
        assert.isNull(r4?.verdict);
        assert.include(r4?.errorMessage ?? "", "invalid_scale");

        const r75 = yield* bridgeFromPath.evaluateNode({
          nodeId: "commit:off",
          scale: "commit",
          workspaceRoot: tmpDir,
        });
        assert.strictEqual(r75?.exitCode, 75);
        assert.strictEqual(r75?.outcome, "offline");
        assert.isTrue(r75?.degradedLocal);
        assert.strictEqual(r75?.verdict?.backendMode, "degraded_local_ydf");

        const rTimeout = yield* bridgeFromPath.evaluateNode({
          nodeId: "commit:timeout",
          scale: "commit",
          workspaceRoot: tmpDir,
        });
        assert.isNull(rTimeout);

        // Missing binary degrades cleanly to null
        const missingBridge = yield* AnxietyBridge.makeAnxietyBridge({
          binPath: path.join(tmpDir, "does-not-exist"),
        }).pipe(Effect.provide(mockRunnerLayer));
        assert.isNull(
          yield* missingBridge.evaluateNode({
            nodeId: "commit:missing",
            scale: "commit",
            workspaceRoot: tmpDir,
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "wires GoldStandardService.evaluateNode & MCP evaluate_node with noisy-AND rollup, side1Inputs isolation, offline degradation, and visibility mode (#4936)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-node-service-mcp-" });
        const side1File = path.join(tmpDir, "side1.md");
        const side2File = path.join(tmpDir, "side2.md");
        const evidenceFile = path.join(tmpDir, "evidence.txt");
        const nodeArtifact1 = path.join(tmpDir, "node-commit-1.json");
        const nodeArtifact2 = path.join(tmpDir, "node-milestone-1.json");
        yield* fs.writeFileString(side1File, "side1\n");
        yield* fs.writeFileString(side2File, "side2\n");
        yield* fs.writeFileString(evidenceFile, "evidence\n");
        yield* fs.writeFileString(nodeArtifact1, '{"node":"commit:1"}\n');
        yield* fs.writeFileString(nodeArtifact2, '{"node":"milestone:1"}\n');

        const observedAuditInputs: Array<AnxietyBridge.AnxietyGateInput> = [];
        const observedNodeInputs: Array<AnxietyBridge.DecisionNodeInput> = [];
        let nodeMode: "pass" | "offline" | "block" = "pass";

        const stubAnxiety: AnxietyBridge.AnxietyBridgeShape = {
          runGate: (hook, input) => {
            if (hook === "audit") observedAuditInputs.push(input);
            return Effect.succeed({
              exitCode: 0,
              degradedLocal: false,
              verdict: makeStubVerdict({ runId: input.runId, hook, verdict: "pass" }),
              errorMessage: null,
            });
          },
          evaluateNode: (input) => {
            observedNodeInputs.push(input);
            if (nodeMode === "offline") {
              return Effect.succeed({
                exitCode: 75,
                outcome: "offline",
                degradedLocal: true,
                verdict: makeStubNodeVerdict({
                  nodeId: input.nodeId ?? "commit:off",
                  scale: input.scale,
                  verdict: "offline",
                  blockingReasons: ["decisions_api_offline"],
                }),
                errorMessage: "decisions_api_offline",
              });
            }
            if (nodeMode === "block") {
              return Effect.succeed({
                exitCode: 2,
                outcome: "block",
                degradedLocal: false,
                verdict: makeStubNodeVerdict({
                  nodeId: input.nodeId ?? "commit:blk",
                  scale: input.scale,
                  verdict: "block",
                  blockingReasons: ["intent_mismatch"],
                  agentRemediation: "Fix intent mismatch before continuing.",
                  userNotice: "Change did not match its stated goal.",
                }),
                errorMessage: "Change did not match its stated goal.",
              });
            }
            const artifactPath = input.scale === "commit" ? nodeArtifact1 : nodeArtifact2;
            return Effect.succeed({
              exitCode: 0,
              outcome: "pass",
              degradedLocal: false,
              verdict: makeStubNodeVerdict({
                nodeId: input.nodeId ?? `${input.scale}:1`,
                scale: input.scale,
                verdict: "pass",
                visibility: input.visibility ?? "invisible",
                planProb: input.scale === "commit" ? 0.95 : 0.9,
                intentProb: input.scale === "commit" ? 0.95 : 0.9,
                passProb: input.scale === "commit" ? 0.95 : 0.9,
                externalArtifacts: [
                  {
                    label: `anxiety:node:${input.scale}:${input.nodeId ?? "1"}`,
                    pathOrUri: artifactPath,
                  },
                ],
              }),
              errorMessage: null,
            });
          },
          reopenRun: () => Effect.succeed(true),
          markMitosis: () => Effect.succeed(true),
          recordFailure: () => Effect.succeed(true),
        };

        const service = yield* GoldStandardService.makeGoldStandardService(tmpDir, {
          runner: makeFakeRunner({ side1Path: side1File, side2Path: side2File }),
          anxiety: stubAnxiety,
          workspaceRoot: tmpDir,
          enabled: true,
        });

        const fakeThreadMgmt = Layer.succeed(ThreadManagementService.ThreadManagementService, {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed({
              id: threadId,
              deletedAt: null,
              archivedAt: null,
              activeRunId: RunId.make("run:mcp-node-1"),
              providerInstanceId: SCOPE.thread!.providerInstanceId,
              runtimeMode: "full-access",
              interactionMode: "gold-standard",
              modelSelection: { model: "claude-opus-5-6" },
              lineage: { relationshipToParent: null, parentThreadId: null },
            }),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

        const handlerDeps = Layer.mergeAll(
          Layer.succeed(GoldStandardService.GoldStandardService, service),
          Layer.succeed(McpInvocationContext.McpInvocationContext, SCOPE),
          fakeThreadMgmt,
          ProviderContinuationRequests.layer,
        );
        const toolkitLayer = McpToolAccess.HandlersLayer.layer(GoldStandardHandlers.layer).pipe(
          Layer.provide(handlerDeps),
        );

        const toolkit = yield* GoldStandardToolkit.pipe(Effect.provide(toolkitLayer));
        const callGoldStandard = (
          params: Parameters<typeof toolkit.handle<"t3_gold_standard">>[1],
        ) =>
          toolkit.handle("t3_gold_standard", params).pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.provide(handlerDeps),
            Effect.map((items) => {
              const last = items.at(-1)!;
              assert.strictEqual(
                last.isFailure,
                false,
                `Expected MCP success, got: ${JSON.stringify(last.result)}`,
              );
              if (last.isFailure || !("summary" in last.result)) {
                throw new Error(`Unexpected MCP failure: ${JSON.stringify(last.result)}`);
              }
              return last.result;
            }),
          );

        // 1. MCP init defaults to invisible mode (and supports explicit visibility option)
        const initRes = yield* callGoldStandard({
          action: "init",
          runId: "gs:mcp-node-1",
          rootClaim: "Wire Anxiety milestone gates cleanly into Gold Standard Mode.",
          visibility: "invisible",
          ideas: [
            {
              id: "idea:1",
              quote: "Wire Anxiety milestone gates cleanly into Gold Standard Mode.",
              cellId: "cell:root",
              status: "verified",
            },
          ],
        });
        assert.strictEqual(initRes.summary.invisible, true);
        assert.strictEqual(initRes.summary.visibility, "invisible");

        yield* service.understand(SCOPE, { runId: "gs:mcp-node-1" });

        // 2. MCP evaluate_node at commit scale
        const commitEval = yield* callGoldStandard({
          action: "evaluate_node",
          runId: "gs:mcp-node-1",
          scale: "commit",
          nodeId: "commit:c1",
          commit: "HEAD",
          declaredIntent: "Add invisible commit node evaluator",
        });
        assert.strictEqual(commitEval.nodeExitCode, 0);
        assert.strictEqual(commitEval.nodeVerdict?.verdict, "pass");
        assert.strictEqual(commitEval.summary.invisible, true);
        assert.isNull(commitEval.summary.blockingNodeReason);

        // 3. MCP evaluate_node at milestone scale rolls up child commit verdict via noisy-AND
        const milestoneEval = yield* callGoldStandard({
          action: "evaluate_node",
          runId: "gs:mcp-node-1",
          scale: "milestone",
          nodeId: "milestone:m1",
          declaredIntent: "Milestone 1 complete",
        });
        assert.isNotNull(milestoneEval.nodeRollup);
        assert.deepEqual(milestoneEval.nodeRollup?.childIds, ["commit:c1"]);
        assert.strictEqual(observedNodeInputs.at(-1)?.childVerdicts?.length, 1);

        // 4. Offline exit 75 degrades cleanly without blocking
        nodeMode = "offline";
        const offlineEval = yield* callGoldStandard({
          action: "evaluate_node",
          runId: "gs:mcp-node-1",
          scale: "commit",
          nodeId: "commit:c-offline",
          commit: "HEAD",
        });
        assert.strictEqual(offlineEval.nodeExitCode, 75);
        assert.isTrue(offlineEval.nodeDegradedLocal);
        assert.isNull(offlineEval.summary.blockingNodeReason);

        // 5. Audit isolates anxiety:node:* strictly inside side1Inputs (never side2Inputs)
        nodeMode = "pass";
        const ev = yield* service.evaluate(SCOPE, {
          runId: "gs:mcp-node-1",
          cellId: "cell:root",
          summary: "Wired Anxiety milestone gates cleanly into Gold Standard Mode.",
          evidencePaths: [evidenceFile],
          externalArtifacts: [{ label: "evidence", pathOrUri: evidenceFile }],
        });
        assert.strictEqual(ev.verdict._tag, "Agreed");

        const audit = yield* service.audit(SCOPE, {
          runId: "gs:mcp-node-1",
          side1Inputs: [side1File],
          side2Inputs: [side2File],
        });
        assert.isTrue(
          audit.report.passed,
          `Expected passed audit, got: ${audit.report.violations.join("; ")}`,
        );
        const auditSide1 = observedAuditInputs[0]?.side1Inputs ?? [];
        const auditSide2 = observedAuditInputs[0]?.side2Inputs ?? [];
        assert.include(auditSide1, nodeArtifact1);
        assert.include(auditSide1, nodeArtifact2);
        assert.notInclude(auditSide2, nodeArtifact1);
        assert.notInclude(auditSide2, nodeArtifact2);

        // 6. Blocking node verdict surfaces plain-English blockingNodeReason & agentRemediation
        nodeMode = "block";
        const blockedEval = yield* callGoldStandard({
          action: "evaluate_node",
          runId: "gs:mcp-node-1",
          scale: "commit",
          nodeId: "commit:c-block",
          commit: "HEAD",
        });
        assert.strictEqual(blockedEval.nodeExitCode, 2);
        assert.strictEqual(blockedEval.agentRemediation, "Fix intent mismatch before continuing.");
        assert.strictEqual(
          blockedEval.summary.blockingNodeReason,
          "Change did not match its stated goal.",
        );
        assert.strictEqual(blockedEval.summary.blockedNodeCount, 1);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "rejects git flag injection and out-of-workspace file exfiltration in both GoldStandardService.evaluateNode and AnxietyBridge.evaluateNode",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const workspaceDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-node-sec-ws-" });
        const outsideDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-node-sec-out-" });
        const secretFile = path.join(outsideDir, "secret.txt");
        const insideFile = path.join(workspaceDir, "safe.ts");
        const escapeLink = path.join(workspaceDir, "escape.ts");
        const fakeBin = path.join(workspaceDir, "anxiety");
        yield* fs.writeFileString(secretFile, "SECRET_KEY=top-secret\n");
        yield* fs.writeFileString(insideFile, "export const ok = true;\n");
        yield* fs.symlink(secretFile, escapeLink);
        yield* fs.writeFileString(fakeBin, "#!/bin/sh\nexit 0\n");

        let spawnedCount = 0;
        const mockRunnerLayer = Layer.succeed(
          ProcessRunner.ProcessRunner,
          ProcessRunner.ProcessRunner.of({
            run: () => {
              spawnedCount += 1;
              return Effect.succeed({
                code: 0 as ProcessRunner.ProcessRunOutput["code"],
                signal: null,
                stdout: "not valid json at all",
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
                stdoutInvalidUtf8: false,
                stderrInvalidUtf8: false,
                timedOut: false,
              });
            },
          }),
        );

        const bridge = yield* AnxietyBridge.makeAnxietyBridge({
          binPath: fakeBin,
        }).pipe(Effect.provide(mockRunnerLayer));

        // Defense-in-depth on AnxietyBridge.evaluateNode: zero subprocesses spawned on invalid inputs
        const badCommit = yield* bridge.evaluateNode({
          scale: "commit",
          commit: "--output=/tmp/pwn",
          workspaceRoot: workspaceDir,
        });
        assert.strictEqual(badCommit?.outcome, "contract_error");
        assert.strictEqual(badCommit?.exitCode, 4);

        const badRange = yield* bridge.evaluateNode({
          scale: "milestone",
          range: "HEAD..--output=/tmp/pwn",
          workspaceRoot: workspaceDir,
        });
        assert.strictEqual(badRange?.outcome, "contract_error");

        const absOutside = yield* bridge.evaluateNode({
          scale: "milestone",
          files: [secretFile],
          workspaceRoot: workspaceDir,
        });
        assert.strictEqual(absOutside?.outcome, "contract_error");

        const relEscape = yield* bridge.evaluateNode({
          scale: "milestone",
          files: [path.relative(workspaceDir, secretFile)],
          workspaceRoot: workspaceDir,
        });
        assert.strictEqual(relEscape?.outcome, "contract_error");

        const symlinkEscape = yield* bridge.evaluateNode({
          scale: "milestone",
          files: ["escape.ts"],
          workspaceRoot: workspaceDir,
        });
        assert.strictEqual(symlinkEscape?.outcome, "contract_error");
        assert.strictEqual(spawnedCount, 0);

        // Exit 0 with undecodable stdout MUST return contract_error (never pass)
        const undecodableZero = yield* bridge.evaluateNode({
          scale: "milestone",
          files: ["safe.ts"],
          workspaceRoot: workspaceDir,
        });
        assert.strictEqual(spawnedCount, 1);
        assert.strictEqual(undecodableZero?.outcome, "contract_error");
        assert.isNull(undecodableZero?.verdict);

        // GoldStandardService.evaluateNode rejects the same payloads with invalid_request before calling bridge
        const service = yield* GoldStandardService.makeGoldStandardService(workspaceDir, {
          anxiety: bridge,
          workspaceRoot: workspaceDir,
          enabled: true,
        });
        yield* service.init(SCOPE, {
          runId: "gs:sec-1",
          rootClaim: "Verify security boundaries.",
        });
        const spawnedAfterInit = spawnedCount;

        const serviceBadCommit = yield* Effect.exit(
          service.evaluateNode(SCOPE, {
            runId: "gs:sec-1",
            scale: "commit",
            commit: "--output=/tmp/pwn",
          }),
        );
        assert.isTrue(Exit.isFailure(serviceBadCommit));

        const serviceBadRange = yield* Effect.exit(
          service.evaluateNode(SCOPE, {
            runId: "gs:sec-1",
            scale: "milestone",
            range: "HEAD..--output=/tmp/pwn",
          }),
        );
        assert.isTrue(Exit.isFailure(serviceBadRange));

        const serviceOutsideFile = yield* Effect.exit(
          service.evaluateNode(SCOPE, {
            runId: "gs:sec-1",
            scale: "milestone",
            files: [secretFile],
          }),
        );
        assert.isTrue(Exit.isFailure(serviceOutsideFile));

        const serviceSymlinkFile = yield* Effect.exit(
          service.evaluateNode(SCOPE, {
            runId: "gs:sec-1",
            scale: "milestone",
            files: ["escape.ts"],
          }),
        );
        assert.isTrue(Exit.isFailure(serviceSymlinkFile));
        assert.strictEqual(spawnedCount, spawnedAfterInit);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "prevents post-milestone blocked commits, contract_error plan evals, and anxiety external artifacts from bypassing audit or T4a re-roll protection",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-node-audit-bypass-" });
        const side1File = path.join(tmpDir, "side1.md");
        const side2File = path.join(tmpDir, "side2.md");
        const evidenceFile = path.join(tmpDir, "evidence.txt");
        const planArtifact = path.join(tmpDir, "plan-node.json");
        const extraNodeArtifact = path.join(tmpDir, "extra-node.json");
        yield* fs.writeFileString(side1File, "side1\n");
        yield* fs.writeFileString(side2File, "side2\n");
        yield* fs.writeFileString(evidenceFile, "evidence\n");
        yield* fs.writeFileString(planArtifact, '{"scale":"plan"}\n');
        yield* fs.writeFileString(extraNodeArtifact, '{"scale":"commit"}\n');

        let planEvalMode: "contract_error" | "block" = "contract_error";
        let commitMode: "pass" | "block" = "pass";
        const observedPlanChildren: Array<ReadonlyArray<string>> = [];

        const stubAnxiety: AnxietyBridge.AnxietyBridgeShape = {
          runGate: (_hook, input) =>
            Effect.succeed({
              exitCode: 0,
              degradedLocal: false,
              verdict: makeStubVerdict({ runId: input.runId, hook: _hook, verdict: "pass" }),
              errorMessage: null,
            }),
          evaluateNode: (input) => {
            if (input.scale === "plan" && input.nodeId?.endsWith(":audit")) {
              observedPlanChildren.push((input.childVerdicts ?? []).map((v) => v.nodeId));
              if (planEvalMode === "contract_error") {
                return Effect.succeed({
                  exitCode: 4,
                  outcome: "contract_error",
                  degradedLocal: false,
                  verdict: null,
                  errorMessage: "input_error: simulated exit 4",
                });
              }
              return Effect.succeed({
                exitCode: 2,
                outcome: "block",
                degradedLocal: false,
                verdict: makeStubNodeVerdict({
                  nodeId: input.nodeId,
                  scale: "plan",
                  verdict: "block",
                  blockingReasons: ["intent_match_failed (noul=0.250 < 0.50)"],
                  externalArtifacts: [
                    { label: `anxiety:node:plan:${input.nodeId}`, pathOrUri: planArtifact },
                  ],
                }),
                errorMessage: "intent_match_failed (noul=0.250 < 0.50)",
              });
            }
            const isCommitBlock = input.scale === "commit" && commitMode === "block";
            return Effect.succeed({
              exitCode: isCommitBlock ? 2 : 0,
              outcome: isCommitBlock ? "block" : "pass",
              degradedLocal: false,
              verdict: makeStubNodeVerdict({
                nodeId: input.nodeId ?? `${input.scale}:1`,
                scale: input.scale,
                verdict: isCommitBlock ? "block" : "pass",
                blockingReasons: isCommitBlock ? ["plan_alignment_failed (noul=0.200 < 0.50)"] : [],
                externalArtifacts:
                  input.scale === "commit"
                    ? [
                        {
                          label: `anxiety:node:commit:${input.nodeId ?? "c"}`,
                          pathOrUri: extraNodeArtifact,
                        },
                      ]
                    : [],
              }),
              errorMessage: isCommitBlock ? "plan_alignment_failed (noul=0.200 < 0.50)" : null,
            });
          },
          reopenRun: () => Effect.succeed(true),
          markMitosis: () => Effect.succeed(true),
          recordFailure: () => Effect.succeed(true),
        };

        const service = yield* GoldStandardService.makeGoldStandardService(tmpDir, {
          runner: makeFakeRunner({ side1Path: side1File, side2Path: side2File }),
          anxiety: stubAnxiety,
          workspaceRoot: tmpDir,
          enabled: true,
        });

        const runId = "gs:audit-security-1";
        yield* service.init(SCOPE, {
          runId,
          rootClaim: "Wire Anxiety milestone gates cleanly into Gold Standard Mode.",
          ideas: [
            {
              id: "idea:1",
              quote: "Wire Anxiety milestone gates cleanly into Gold Standard Mode.",
              cellId: "cell:root",
              status: "verified",
            },
          ],
        });
        yield* service.understand(SCOPE, { runId });
        yield* service.evaluate(SCOPE, {
          runId,
          cellId: "cell:root",
          summary: "Wired Anxiety milestone gates cleanly into Gold Standard Mode.",
          evidencePaths: [evidenceFile],
          externalArtifacts: [{ label: "evidence", pathOrUri: evidenceFile }],
        });

        // Record passing milestone, THEN a post-milestone blocked commit
        yield* service.evaluateNode(SCOPE, {
          runId,
          scale: "milestone",
          nodeId: "milestone:m1",
        });
        commitMode = "block";
        yield* service.evaluateNode(SCOPE, {
          runId,
          scale: "commit",
          nodeId: "commit:post-m1-bad",
          commit: "HEAD",
        });

        // 4a + 4b: plan audit receives BOTH milestone:m1 and commit:post-m1-bad; exit-4 contract_error STILL blocks audit!
        planEvalMode = "contract_error";
        const failedAudit1 = yield* service.audit(SCOPE, {
          runId,
          side1Inputs: [side1File],
          side2Inputs: [side2File],
        });
        assert.isFalse(failedAudit1.report.passed);
        assert.include(observedPlanChildren[0] ?? [], "milestone:m1");
        assert.include(observedPlanChildren[0] ?? [], "commit:post-m1-bad");
        assert.isTrue(
          failedAudit1.report.violations.some((v) => v.includes("Unresolved commit check")),
        );
        // No raw machine codes leaked into audit violations
        assert.isFalse(failedAudit1.report.violations.some((v) => v.includes("noul=")));

        // 4c: Immediate retry on same deliverable state MUST be blocked by T4a
        const rerollExit1 = yield* Effect.exit(
          service.audit(SCOPE, {
            runId,
            side1Inputs: [side1File],
            side2Inputs: [side2File],
          }),
        );
        assert.isTrue(Exit.isFailure(rerollExit1));

        // 4c: Even after planNodeEval appends anxiety:node:plan:* artifact (and spamming evaluateNode), T4a still blocks re-roll!
        commitMode = "pass";
        yield* service.evaluateNode(SCOPE, {
          runId,
          scale: "commit",
          nodeId: "commit:spam-node",
          commit: "HEAD",
        });
        const rerollExit2 = yield* Effect.exit(
          service.audit(SCOPE, {
            runId,
            side1Inputs: [side1File],
            side2Inputs: [side2File],
          }),
        );
        assert.isTrue(Exit.isFailure(rerollExit2));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "never spawns anxiety or downgrades an already-verified run on post-verification commits or checkpoints",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-node-verified-immut-" });
        const side1File = path.join(tmpDir, "side1.md");
        const side2File = path.join(tmpDir, "side2.md");
        const evidenceFile = path.join(tmpDir, "evidence.txt");
        yield* fs.writeFileString(side1File, "side1\n");
        yield* fs.writeFileString(side2File, "side2\n");
        yield* fs.writeFileString(evidenceFile, "evidence\n");

        let postVerifyNodeCalls = 0;
        let verifiedYet = false;
        const stubAnxiety: AnxietyBridge.AnxietyBridgeShape = {
          runGate: (hook, input) =>
            Effect.succeed({
              exitCode: 0,
              degradedLocal: false,
              verdict: makeStubVerdict({ runId: input.runId, hook, verdict: "pass" }),
              errorMessage: null,
            }),
          evaluateNode: (input) => {
            if (verifiedYet) {
              postVerifyNodeCalls += 1;
              return Effect.succeed({
                exitCode: 2,
                outcome: "block",
                degradedLocal: false,
                verdict: makeStubNodeVerdict({
                  nodeId: input.nodeId ?? "commit:post",
                  scale: input.scale,
                  verdict: "block",
                  blockingReasons: ["plan_alignment_failed (noul=0.100 < 0.50)"],
                }),
                errorMessage: "plan_alignment_failed",
              });
            }
            return Effect.succeed({
              exitCode: 0,
              outcome: "pass",
              degradedLocal: false,
              verdict: makeStubNodeVerdict({
                nodeId: input.nodeId ?? `${input.scale}:ok`,
                scale: input.scale,
                verdict: "pass",
              }),
              errorMessage: null,
            });
          },
          reopenRun: () => Effect.succeed(true),
          markMitosis: () => Effect.succeed(true),
          recordFailure: () => Effect.succeed(true),
        };

        const service = yield* GoldStandardService.makeGoldStandardService(tmpDir, {
          runner: makeFakeRunner({ side1Path: side1File, side2Path: side2File }),
          anxiety: stubAnxiety,
          workspaceRoot: tmpDir,
          enabled: true,
        });

        const runId = "gs:verified-immutable-1";
        yield* service.init(SCOPE, {
          runId,
          rootClaim: "Wire Anxiety milestone gates cleanly into Gold Standard Mode.",
          ideas: [
            {
              id: "idea:1",
              quote: "Wire Anxiety milestone gates cleanly into Gold Standard Mode.",
              cellId: "cell:root",
              status: "verified",
            },
          ],
        });
        yield* service.understand(SCOPE, { runId });
        yield* service.evaluate(SCOPE, {
          runId,
          cellId: "cell:root",
          summary: "Wired Anxiety milestone gates cleanly into Gold Standard Mode.",
          evidencePaths: [evidenceFile],
          externalArtifacts: [{ label: "evidence", pathOrUri: evidenceFile }],
        });
        const audit = yield* service.audit(SCOPE, {
          runId,
          side1Inputs: [side1File],
          side2Inputs: [side2File],
        });
        assert.isTrue(audit.report.passed);
        assert.strictEqual(audit.run.phase, "verified");

        verifiedYet = true;

        // Post-verification commit and milestone hooks MUST be no-ops and NEVER downgrade the verified run!
        const postCommit = yield* service.evaluateActiveCommitNode({
          cwd: tmpDir,
          commitSha: "feedface12345678",
          subject: "chore: unrelated follow-up commit",
          threadId: SCOPE.thread!.threadId,
        });
        const postCwdCommit = yield* service.evaluateActiveCommitNode({
          cwd: tmpDir,
          commitSha: "deadc0de12345678",
          subject: "chore: cwd-only follow-up commit",
        });
        const postMilestone = yield* service.evaluateActiveMilestoneNode({
          threadId: SCOPE.thread!.threadId,
          checkpointId: "cp:post-verified",
          workspaceRoot: tmpDir,
          files: ["evidence.txt"],
        });

        assert.isNull(postCommit);
        assert.isNull(postCwdCommit);
        assert.isNull(postMilestone);
        assert.strictEqual(postVerifyNodeCalls, 0);

        const after = yield* service.status(SCOPE, { runId });
        assert.strictEqual(after.run.phase, "verified");
        assert.isTrue(after.run.metaAudit?.passed);
        assert.isTrue(after.summary.verified);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "keeps foreground GoldStandardService calls unblocked while background evaluateActiveCommitNode runs anxiety.evaluateNode",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-node-lock-contention-" });
        const evalStarted = yield* Deferred.make<void>();
        const releaseBgEval = yield* Deferred.make<void>();

        const stubAnxiety: AnxietyBridge.AnxietyBridgeShape = {
          runGate: () => Effect.succeed(null),
          evaluateNode: (input) => {
            if (input.nodeId === "commit:1234567890ab") {
              return Deferred.succeed(evalStarted, undefined).pipe(
                Effect.andThen(Deferred.await(releaseBgEval)),
                Effect.as({
                  exitCode: 0,
                  outcome: "pass" as const,
                  degradedLocal: false,
                  verdict: makeStubNodeVerdict({
                    nodeId: input.nodeId,
                    scale: "commit",
                    verdict: "pass",
                  }),
                  errorMessage: null,
                }),
              );
            }
            return Effect.succeed({
              exitCode: 0,
              outcome: "pass" as const,
              degradedLocal: false,
              verdict: makeStubNodeVerdict({
                nodeId: input.nodeId ?? "commit:fg",
                scale: input.scale,
                verdict: "pass",
              }),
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
        yield* service.init(SCOPE, {
          runId: "gs:lock-test",
          rootClaim: "Keep foreground calls responsive.",
        });

        const bgFiber = yield* service
          .evaluateActiveCommitNode({
            cwd: tmpDir,
            commitSha: "1234567890abcdef",
            subject: "feat: slow background commit eval",
            threadId: SCOPE.thread!.threadId,
          })
          .pipe(Effect.forkScoped);

        yield* Deferred.await(evalStarted);

        // Foreground evaluateNode acquires withThreadLock and MUST complete immediately while bg eval is still waiting!
        const fgResult = yield* service.evaluateNode(SCOPE, {
          runId: "gs:lock-test",
          scale: "commit",
          nodeId: "commit:fg-fast",
          declaredIntent: "Foreground check",
        });
        assert.strictEqual(fgResult.nodeVerdict?.nodeId, "commit:fg-fast");

        yield* Deferred.succeed(releaseBgEval, undefined);
        const bgVerdict = yield* Fiber.join(bgFiber);
        assert.strictEqual(bgVerdict?.nodeId, "commit:1234567890ab");

        const status = yield* service.status(SCOPE, { runId: "gs:lock-test" });
        assert.strictEqual(status.summary.evaluatedNodeCount, 2);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "decodes a real $0 empty-diff DecisionNodeVerdict from ~/.local/bin/anxiety when installed",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const binPath = path.join(NodeOS.homedir(), ".local", "bin", "anxiety");
        if (!(yield* fs.exists(binPath).pipe(Effect.orElseSucceed(() => false)))) {
          return;
        }
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-node-empty-diff-" });
        const anxietyDataDir = path.join(tmpDir, "anxiety-data");
        yield* fs.makeDirectory(anxietyDataDir, { recursive: true });

        const bridge = yield* AnxietyBridge.makeAnxietyBridge({
          binPath,
          env: { ANXIETY_DATA_DIR: anxietyDataDir },
        });
        const res = yield* bridge.evaluateNode({
          nodeId: "commit:empty-diff-check",
          scale: "commit",
          visibility: "invisible",
          workspaceRoot: tmpDir,
        });
        assert.isNotNull(res);
        assert.strictEqual(res!.exitCode, 0);
        assert.strictEqual(res!.outcome, "pass");
        assert.isNotNull(res!.verdict);
        assert.strictEqual(res!.verdict?.backendMode, "empty_diff");
        assert.strictEqual(res!.verdict?.totalOutputTokens, 0);
        assert.isTrue(res!.verdict?.ok);
      }).pipe(Effect.provide(layerProcessAndNode)),
  );
});
