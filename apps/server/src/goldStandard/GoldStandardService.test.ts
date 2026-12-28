import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DecisionRouteVote, ScoutReport } from "@t3tools/contracts/goldStandard";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as GoldStandardBuildGateTestkit from "../../testkit/goldStandardBuildGate.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GoldStandardRunner from "./GoldStandardRunner.ts";
import * as GoldStandardService from "./GoldStandardService.ts";

const layerGoldStandardTest = Layer.mergeAll(
  NodeServices.layer,
  ServerSettings.layerTest({ goldStandardEnabled: true }).pipe(
    Layer.provideMerge(GoldStandardBuildGateTestkit.GoldStandardBuildGate.layerTest(true)),
  ),
);

const NOW = IsoDateTime.make("2026-12-27T19:00:00.000Z");

const SCOPE: McpInvocationScope = {
  environmentId: EnvironmentId.make("env:test"),
  capabilities: new Set(),
  issuedAt: 0,
  requestNamespace: "test",
  thread: {
    threadId: ThreadId.make("thread:gold-service-test"),
    providerSessionId: "session:test",
    providerInstanceId: ProviderInstanceId.make("claude_test"),
  },
  client: undefined,
};

function makeFakeRunner(options?: {
  readonly failFirstRoot?: boolean;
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
            text: "Build Gold Standard Mode and verify every requirement.",
            createdAt: NOW,
          },
        ],
        recordingSlices: [...(existingSlices ?? [])],
        sourceDigest: "sha:pinned-user-messages",
        capturedAt: NOW,
      }),
    runFastScouts: (_scope, run) => {
      const idx = run.readings.length + 1;
      const reports: ReadonlyArray<ScoutReport> = [
        {
          scoutId: `scout-1-r${idx}`,
          model: "gemini-helium",
          witnessThreadId: ThreadId.make(`thread:scout-he-${idx}`),
          understood: "Build real T3-driven Gold Standard Mode.",
          questions:
            idx === 1
              ? [{ question: "Defer fleet install?", why: "Avoids restarting M5 mid-work" }]
              : [],
          startedAt: NOW,
          completedAt: NOW,
          elapsedMs: 420,
        },
        {
          scoutId: `scout-2-r${idx}`,
          model: "claude-haiku-5-5",
          witnessThreadId: ThreadId.make(`thread:scout-h-${idx}`),
          understood: "Build real T3-driven Gold Standard Mode.",
          questions:
            idx === 1
              ? [{ question: "Defer fleet install?", why: "Avoids restarting M5 mid-work" }]
              : [],
          startedAt: NOW,
          completedAt: NOW,
          elapsedMs: 510,
        },
      ];
      return Effect.succeed(reports);
    },
    runTriRouteJudges: (_scope, _run, cell, _summary, _evidencePaths, candidateSha256) => {
      evalCount += 1;
      const shouldFail =
        options?.failFirstRoot === true && cell.id === "cell:root" && evalCount === 1;
      const votes: readonly [DecisionRouteVote, DecisionRouteVote, DecisionRouteVote] = [
        {
          routeId: "route-fable",
          model: "claude-fable-5-2",
          witnessThreadId: ThreadId.make(`thread:j-fable-ab-${evalCount}`),
          compositeWitnessThreadId: ThreadId.make(`thread:j-fable-p-${evalCount}`),
          responded: true,
          constituentA: true,
          constituentB: !shouldFail,
          composite: !shouldFail,
          compositeAskedBlind: true,
          calibrationPassed: true,
          calibrationTestedDefect: true,
          evidence: "Checked against pinned source.",
          candidateSha256,
          recordedAt: NOW,
        },
        {
          routeId: "route-carbon",
          model: "gemini-4-carbon",
          witnessThreadId: ThreadId.make(`thread:j-carbon-ab-${evalCount}`),
          compositeWitnessThreadId: ThreadId.make(`thread:j-carbon-p-${evalCount}`),
          responded: true,
          constituentA: true,
          constituentB: true,
          composite: true,
          compositeAskedBlind: true,
          calibrationPassed: true,
          calibrationTestedDefect: true,
          evidence: "Checked against pinned source.",
          candidateSha256,
          recordedAt: NOW,
        },
        {
          routeId: "route-neon",
          model: "gemini-4-neon",
          witnessThreadId: ThreadId.make(`thread:j-neon-ab-${evalCount}`),
          compositeWitnessThreadId: ThreadId.make(`thread:j-neon-p-${evalCount}`),
          responded: true,
          constituentA: true,
          constituentB: !shouldFail,
          composite: !shouldFail,
          compositeAskedBlind: true,
          calibrationPassed: true,
          calibrationTestedDefect: true,
          evidence: "Checked against pinned source.",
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
            threadId: ThreadId.make("thread:scout-he-1"),
            role: "scout",
            model: "gemini-helium",
            accessedPaths: ["/audit/side1/source.md"],
            forbiddenHits: [],
            isolated: true,
          },
          {
            threadId: ThreadId.make("thread:j-fable-ab-1"),
            role: "route_constituents",
            model: "claude-fable-5-2",
            accessedPaths: ["/audit/side2/disk.md"],
            forbiddenHits: [],
            isolated: true,
          },
        ],
        side1Tiers: ["He", "H", "Fable"],
        side2Tiers: ["Fable", "C", "Ne"],
        side1Models: ["gemini-helium", "claude-haiku-5-5"],
        side2Models: ["claude-fable-5-2", "gemini-4-carbon", "gemini-4-neon"],
        childSide1Paths: ["/audit/side1/source.md"],
        childSide2Paths: ["/audit/side2/disk.md"],
        metaAuditor: {
          witnessThreadId: ThreadId.make("thread:meta-auditor-1"),
          model: "gemini-4-neon",
          passed: true,
          findings: [],
          auditedAt: NOW,
        },
      }),
  };
}

describe("GoldStandardService (T3-driven runner, ownership, receipts, WS summaries)", () => {
  it.effect(
    "drives init -> understand (2 readings) -> fail -> decompose -> verify leaves -> recompose -> meta-audit -> verified via GoldStandardRunner",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-gold-runner-" });
        const service = yield* GoldStandardService.makeGoldStandardService(tmpDir, {
          runner: makeFakeRunner({ failFirstRoot: true }),
        });

        const init = yield* service.init(SCOPE, {
          runId: "gs-e2e",
          rootClaim: "Deliver Gold Standard Mode",
        });
        assert.strictEqual(init.run.phase, "understanding");
        assert.strictEqual(init.run.source?.messages.length, 1);
        assert.strictEqual(init.run.receipts.length, 1);

        // First understanding reading runs T3 fast scouts automatically
        const reading1 = yield* service.understand(SCOPE, { runId: "gs-e2e" });
        assert.strictEqual(reading1.run.phase, "executing");
        assert.strictEqual(reading1.reading.consensusQuestions.length, 1);
        assert.strictEqual(
          reading1.reading.consensusQuestions[0]?.question,
          "Defer fleet install?",
        );

        // Second reading diffs against the first without overwriting it
        const reading2 = yield* service.understand(SCOPE, { runId: "gs-e2e" });
        assert.strictEqual(reading2.run.readings.length, 2);
        assert.include(reading2.reading.diffFromPrevious ?? "", "dropped questions");

        // Evaluate root via T3's blind 3-route judges -> fails -> MitosisRequired
        const failRoot = yield* service.evaluate(SCOPE, {
          runId: "gs-e2e",
          cellId: "cell:root",
          summary: "Too broad initial draft",
        });
        assert.strictEqual(failRoot.verdict._tag, "MitosisRequired");

        // Decompose into 2 children
        const split = yield* service.decompose(SCOPE, {
          runId: "gs-e2e",
          cellId: "cell:root",
          children: [
            { id: "cell:a", claim: "Contracts & core engine" },
            { id: "cell:b", claim: "Clients & MCP" },
          ],
        });
        assert.deepStrictEqual(split.childIds, ["cell:a", "cell:b"]);

        // Evaluate both leaves automatically via T3's blind 3-route judges
        const evalA = yield* service.evaluate(SCOPE, {
          runId: "gs-e2e",
          cellId: "cell:a",
          summary: "Verified contracts and core",
        });
        assert.strictEqual(evalA.run.phase, "executing");

        const evalB = yield* service.evaluate(SCOPE, {
          runId: "gs-e2e",
          cellId: "cell:b",
          summary: "Verified clients and MCP",
        });
        assert.strictEqual(evalB.run.phase, "recomposing");

        // Recompose root bottom-up
        const recomposed = yield* service.recompose(SCOPE, {
          runId: "gs-e2e",
          cellId: "cell:root",
          synthesizedSummary: "Lossless concise root synthesis",
        });
        assert.strictEqual(recomposed.verdict._tag, "Agreed");

        // Final audit checks real child threads + derived calibration canary + blind meta-auditor -> verified
        const audited = yield* service.audit(SCOPE, {
          runId: "gs-e2e",
          side1Inputs: ["/audit/side1/source.md"],
          side2Inputs: ["/audit/side2/disk.md"],
        });
        assert.strictEqual(audited.report.passed, true);
        assert.strictEqual(audited.run.phase, "verified");
        assert.strictEqual(audited.summary.verified, true);

        // Append-only JSONL receipt log exists on disk
        const receiptLog = path.join(
          tmpDir,
          `${GoldStandardService.safeRunBasename("gs-e2e")}.receipts.jsonl`,
        );
        const receiptLines = (yield* fs.readFileString(receiptLog)).trim().split("\n");
        assert.isAtLeast(receiptLines.length, 6);

        // Fresh service reloads from disk AND serves getForThread for WS clients (A3)
        const reloaded = yield* GoldStandardService.makeGoldStandardService(tmpDir);
        const status = yield* reloaded.status(SCOPE, { runId: "gs-e2e" });
        assert.strictEqual(status.run.phase, "verified");
        const wsSummary = yield* reloaded.getForThread(SCOPE.thread!.threadId);
        assert.strictEqual(wsSummary.summary?.verified, true);
        assert.strictEqual(wsSummary.summary?.verifiedCells, 3);
      }).pipe(Effect.provide(layerGoldStandardTest)),
  );

  it.effect(
    "enforces per-thread run ownership (B5), collision-free run filenames (B13), duplicate init guard, and live catalog selection (C1)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-gold-scope-" });
        const service = yield* GoldStandardService.makeGoldStandardService(tmpDir, {
          runner: makeFakeRunner(),
        });
        const otherScope: McpInvocationScope = {
          ...SCOPE,
          thread: {
            ...SCOPE.thread!,
            threadId: ThreadId.make("thread:other-intruder"),
          },
        };

        yield* service.init(SCOPE, { runId: "x:y", rootClaim: "Colon run" });
        yield* service.init(otherScope, { runId: "x_y", rootClaim: "Underscore run" });

        // Duplicate init on same runId MUST fail (append-only, no reset)
        const dupError = yield* service
          .init(SCOPE, { runId: "x:y", rootClaim: "Accidental overwrite" })
          .pipe(Effect.flip);
        assert.strictEqual(dupError.code, "invalid_request");

        // Thread B must be denied reading or mutating Thread A's run (B5)
        const readDenied = yield* service.status(otherScope, { runId: "x:y" }).pipe(Effect.flip);
        assert.strictEqual(readDenied.code, "capability_denied");

        const reinitDenied = yield* service
          .init(otherScope, { runId: "x:y", rootClaim: "Hijacked" })
          .pipe(Effect.flip);
        assert.strictEqual(reinitDenied.code, "capability_denied");

        // Thread B cannot forge Thread A's threadId on init
        const forgeDenied = yield* service
          .init(otherScope, {
            runId: "forged-run",
            threadId: SCOPE.thread!.threadId,
            rootClaim: "Forged",
          })
          .pipe(Effect.flip);
        assert.strictEqual(forgeDenied.code, "capability_denied");

        // Fresh instance reloads x:y and x_y without filename collision (B13)
        const reloaded = yield* GoldStandardService.makeGoldStandardService(tmpDir);
        const colon = yield* reloaded.status(SCOPE, { runId: "x:y" });
        const underscore = yield* reloaded.status(otherScope, { runId: "x_y" });
        assert.strictEqual(colon.run.cells["cell:root"]?.claim, "Colon run");
        assert.strictEqual(underscore.run.cells["cell:root"]?.claim, "Underscore run");

        // C1: Live model catalog selection picks real cross-family runnable models
        const picked = GoldStandardRunner.selectLiveModelsFromCatalog(
          [
            {
              providerInstanceId: ProviderInstanceId.make("agy-1"),
              canRunChildTask: true,
              models: [
                { id: "gemini-helium" },
                { id: "gemini-4-hydrogen" },
                { id: "gemini-4-carbon" },
                { id: "gemini-4-neon" },
              ],
              quota: { windows: [{ remainingPercent: 90 }] },
            },
            {
              providerInstanceId: ProviderInstanceId.make("claude-1"),
              canRunChildTask: true,
              models: [{ id: "claude-fable-5-2" }, { id: "claude-haiku-5-5" }],
              quota: { windows: [{ remainingPercent: 80 }] },
            },
          ],
          ["claude-fable-5-2", "gemini-4-carbon", "gemini-4-neon"],
          3,
          { requireCrossFamily: true },
        );
        assert.deepStrictEqual(
          picked.map((m) => m.model),
          ["claude-fable-5-2", "gemini-4-carbon", "gemini-4-neon"],
        );
      }).pipe(Effect.provide(layerGoldStandardTest)),
  );
});
