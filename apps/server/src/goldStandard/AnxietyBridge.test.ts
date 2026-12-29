import * as NodeOS from "node:os";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DecisionRouteVote, ScoutReport } from "@t3tools/contracts/goldStandard";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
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
});
