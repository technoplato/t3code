import { assert, describe, it } from "@effect/vitest";
import { IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  GoldStandardRunState,
  GoldStandardRunSummary,
  type DecisionNodeVerdict,
  type DecisionRouteVote,
  type GoldStandardSourceSnapshot,
  type MetaAuditorVerdict,
  type ScoutReport,
  type TriRouteDecisionInput,
} from "@t3tools/contracts/goldStandard";
import * as Schema from "effect/Schema";

import {
  calibratedNoisyAnd,
  computeFractalBudget,
  createGoldStandardRun,
  decomposeGoldStandardCell,
  evaluateGoldStandardCell,
  evaluateTriRouteDecision,
  FIVE_WHYS_BRANCHING,
  FIVE_WHYS_DEPTH,
  formatBlockingNodeReason,
  GOLD_STANDARD_TIER_LADDER,
  recomposeGoldStandardCell,
  recordDecisionNodeVerdict,
  recordGoldStandardIdea,
  recordGoldStandardReceipt,
  recordUnderstandingReading,
  reopenCellsForSourceChange,
  rollupDecisionNodeVerdicts,
  runAuditOfAuditing,
  sha256Hex,
  summarizeGoldStandardRun,
  verifyAuditIsolation,
} from "./goldStandard.ts";

const NOW = IsoDateTime.make("2026-12-27T19:00:00.000Z");
const LATER = IsoDateTime.make("2026-12-27T19:00:12.000Z");
const THREAD_ID = ThreadId.make("thread:gold-standard-test");
const decodeGoldStandardRunSummary = Schema.decodeSync(GoldStandardRunSummary);
const decodeGoldStandardRunState = Schema.decodeSync(GoldStandardRunState);

const PINNED_SOURCE: GoldStandardSourceSnapshot = {
  threadId: THREAD_ID,
  messages: [
    {
      messageId: "msg:1",
      role: "user",
      text: "Build engine, verify economics, and verify every requirement losing zero ideas.",
      createdAt: NOW,
    },
  ],
  recordingSlices: [],
  sourceDigest: sha256Hex("source-1"),
  capturedAt: NOW,
};

function makeScout(
  scoutId: string,
  model: string,
  witnessId: string,
  questions: ReadonlyArray<{ readonly question: string; readonly why: string }> = [],
): ScoutReport {
  return {
    scoutId,
    model,
    witnessThreadId: ThreadId.make(witnessId),
    understood: "Deliver all requirements with blind verification.",
    questions: questions.map((q) => ({ question: q.question, why: q.why })),
    startedAt: NOW,
    completedAt: LATER,
    elapsedMs: 1_200,
  };
}

function vote(
  routeId: string,
  constituentA: boolean,
  constituentB: boolean,
  composite: boolean,
  options?: {
    readonly model?: string;
    readonly witnessThreadId?: string;
    readonly compositeWitnessThreadId?: string;
    readonly compositeAskedBlind?: boolean;
    readonly calibrationPassed?: boolean;
    readonly candidateSha256?: string;
  },
): DecisionRouteVote {
  return {
    routeId,
    model: options?.model ?? "claude-fable-5-2",
    witnessThreadId: ThreadId.make(options?.witnessThreadId ?? `thread:witness:${routeId}`),
    ...(options?.compositeWitnessThreadId === undefined
      ? {}
      : { compositeWitnessThreadId: ThreadId.make(options.compositeWitnessThreadId) }),
    responded: true,
    constituentA,
    constituentB,
    composite,
    compositeAskedBlind: options?.compositeAskedBlind ?? true,
    calibrationPassed: options?.calibrationPassed ?? true,
    calibrationTestedDefect: true,
    evidence: `evidence-${routeId}`,
    candidateSha256: options?.candidateSha256 ?? "sha:candidate-1",
    recordedAt: NOW,
  };
}

function crossFamilyVotes(
  a: boolean,
  b: boolean,
  p: boolean,
  candidateSha256?: string,
): readonly [DecisionRouteVote, DecisionRouteVote, DecisionRouteVote] {
  return [
    vote("route-fable", a, b, p, {
      model: "claude-fable-5-2",
      witnessThreadId: "thread:w:fable-ab",
      compositeWitnessThreadId: "thread:w:fable-p",
      ...(candidateSha256 === undefined ? {} : { candidateSha256 }),
    }),
    vote("route-carbon", a, b, p, {
      model: "gemini-4-carbon",
      witnessThreadId: "thread:w:carbon-ab",
      compositeWitnessThreadId: "thread:w:carbon-p",
      ...(candidateSha256 === undefined ? {} : { candidateSha256 }),
    }),
    vote("route-opus", a, b, p, {
      model: "claude-opus-5-6",
      witnessThreadId: "thread:w:opus-ab",
      compositeWitnessThreadId: "thread:w:opus-p",
      ...(candidateSha256 === undefined ? {} : { candidateSha256 }),
    }),
  ];
}

function decision(
  routes: readonly [DecisionRouteVote, DecisionRouteVote, DecisionRouteVote],
): TriRouteDecisionInput {
  return {
    predicateA: "Concise?",
    predicateB: "Complete?",
    compositePredicate: "Concise AND complete?",
    routes,
  };
}

const PASSING_META_AUDITOR: MetaAuditorVerdict = {
  witnessThreadId: ThreadId.make("thread:meta-auditor-fresh"),
  model: "gemini-4-neon",
  passed: true,
  findings: [],
  auditedAt: LATER,
};

describe("Gold Standard Mode — 3-Route Blind Composite & Constituent Decision Law", () => {
  it("accepts ONLY when 3 distinct cross-family blind calibrated routes agree unanimously and P === (A && B)", () => {
    const verdict = evaluateTriRouteDecision(decision(crossFamilyVotes(true, true, true)));
    assert.strictEqual(verdict._tag, "Agreed");
    if (verdict._tag === "Agreed") {
      assert.strictEqual(verdict.unanimousA, true);
      assert.strictEqual(verdict.unanimousB, true);
      assert.strictEqual(verdict.unanimousComposite, true);
      assert.strictEqual(verdict.compositeConsistent, true);
    }
  });

  it("forces MitosisRequired on duplicate routeIds, duplicate witness threads, or single-family routes", () => {
    const [v1, v2, v3] = crossFamilyVotes(true, true, true);

    const dupIds = evaluateTriRouteDecision(decision([v1, { ...v2, routeId: v1.routeId }, v3]));
    assert.strictEqual(dupIds._tag, "MitosisRequired");
    if (dupIds._tag === "MitosisRequired") assert.strictEqual(dupIds.reason, "duplicate_route_ids");

    const dupWitness = evaluateTriRouteDecision(
      decision([v1, { ...v2, witnessThreadId: v1.witnessThreadId }, v3]),
    );
    assert.strictEqual(dupWitness._tag, "MitosisRequired");
    if (dupWitness._tag === "MitosisRequired") {
      assert.strictEqual(dupWitness.reason, "duplicate_witness_threads");
    }

    const singleFamily = evaluateTriRouteDecision(
      decision([{ ...v1, model: "gemini-4-hydrogen" }, v2, { ...v3, model: "gemini-4-neon" }]),
    );
    assert.strictEqual(singleFamily._tag, "MitosisRequired");
    if (singleFamily._tag === "MitosisRequired") {
      assert.strictEqual(singleFamily.reason, "single_family_routes");
    }
  });

  it("forces MitosisRequired when composite P was not asked blind, calibration failed, or P !== (A && B)", () => {
    const [v1, v2, v3] = crossFamilyVotes(true, true, true);

    const notBlind = evaluateTriRouteDecision(
      decision([{ ...v1, compositeAskedBlind: false }, v2, v3]),
    );
    assert.strictEqual(notBlind._tag, "MitosisRequired");
    if (notBlind._tag === "MitosisRequired") {
      assert.strictEqual(notBlind.reason, "composite_not_blind");
    }

    const badCalib = evaluateTriRouteDecision(
      decision([{ ...v1, calibrationPassed: false }, v2, v3]),
    );
    assert.strictEqual(badCalib._tag, "MitosisRequired");
    if (badCalib._tag === "MitosisRequired") {
      assert.strictEqual(badCalib.reason, "calibration_failed");
    }

    const mismatch = evaluateTriRouteDecision(
      decision([{ ...v1, constituentA: true, constituentB: false, composite: true }, v2, v3]),
    );
    assert.strictEqual(mismatch._tag, "MitosisRequired");
    if (mismatch._tag === "MitosisRequired") {
      assert.strictEqual(mismatch.reason, "composite_mismatch");
      assert.deepStrictEqual(mismatch.failingRoutes, [v1.routeId]);
    }
  });

  it("forces MitosisRequired on route disagreement or unanimous false constituent", () => {
    const [v1, v2, v3] = crossFamilyVotes(true, true, true);

    const disagree = evaluateTriRouteDecision(
      decision([v1, v2, { ...v3, constituentB: false, composite: false }]),
    );
    assert.strictEqual(disagree._tag, "MitosisRequired");
    if (disagree._tag === "MitosisRequired") {
      assert.strictEqual(disagree.reason, "route_disagreement");
      assert.deepStrictEqual(disagree.failingRoutes, [v3.routeId]);
    }

    const allFalse = evaluateTriRouteDecision(decision(crossFamilyVotes(true, false, false)));
    assert.strictEqual(allFalse._tag, "MitosisRequired");
    if (allFalse._tag === "MitosisRequired") {
      assert.strictEqual(allFalse.reason, "constituent_false");
    }
  });
});

describe("Gold Standard Mode — Full Lifecycle, Mitosis, Second Readings & Audit-of-Auditing", () => {
  it("runs complete lifecycle: pinned source -> 2 readings -> fail -> mandatory decompose -> verify leaves -> recompose -> meta-audit verified", () => {
    let run = createGoldStandardRun({
      runId: "gs-test-1",
      threadId: THREAD_ID,
      rootClaim: "All requirements from R623 are verified on disk",
      source: PINNED_SOURCE,
      ideas: [
        { id: "idea-1", quote: "Build engine", status: "pending" },
        { id: "idea-2", quote: "Verify economics", status: "pending" },
      ],
      now: NOW,
    });

    // A8: unbounded depth by default
    assert.strictEqual(run.maxDepth, null);
    assert.isNotNull(run.fractalBudget);

    // B14: < 2 scouts rejected immediately
    const tooFewScouts = recordUnderstandingReading(run, {
      scoutReports: [makeScout("s1", "gemini-helium", "t:s1")],
      now: NOW,
    });
    assert.strictEqual(tooFewScouts.ok, false);
    if (!tooFewScouts.ok) assert.strictEqual(tooFewScouts.error._tag, "InsufficientScouts");

    // A4 + A10: Reading #1 and Reading #2 both preserved with diff
    const reading1 = recordUnderstandingReading(run, {
      scoutReports: [
        makeScout("s1", "gemini-helium", "t:s1", [
          { question: "Ship testnet only?", why: "Avoids mainnet risk" },
        ]),
        makeScout("s2", "gemini-4-hydrogen", "t:s2", [
          { question: "Ship testnet only?", why: "Avoids mainnet risk" },
        ]),
      ],
      now: NOW,
    });
    assert.strictEqual(reading1.ok, true);
    if (!reading1.ok) return;
    run = reading1.value.state;
    // F12: With an open clarifying question, phase stays in "understanding" until the user answers.
    assert.strictEqual(run.phase, "understanding");
    assert.strictEqual(run.readings.length, 1);
    assert.strictEqual(run.understanding?.consensusQuestions.length, 1);
    assert.deepStrictEqual(run.understanding?.consensusQuestions[0]?.agreedByScouts, ["s1", "s2"]);

    // Simulate user replying to the clarifying question, then Reading #2 confirms zero open questions.
    run = reopenCellsForSourceChange(
      run,
      {
        ...PINNED_SOURCE,
        messages: [
          ...PINNED_SOURCE.messages,
          {
            messageId: "msg:2",
            role: "user",
            text: "Yes, ship testnet only.",
            createdAt: LATER,
          },
        ],
        sourceDigest: sha256Hex("source-2"),
        capturedAt: LATER,
      },
      LATER,
    );

    const reading2 = recordUnderstandingReading(run, {
      scoutReports: [
        makeScout("s1", "gemini-helium", "t:s1b", []),
        makeScout("s2", "gemini-4-hydrogen", "t:s2b", []),
      ],
      now: LATER,
    });
    assert.strictEqual(reading2.ok, true);
    if (!reading2.ok) return;
    run = reading2.value.state;
    assert.strictEqual(run.phase, "executing");
    assert.strictEqual(run.readings.length, 2);
    assert.isNotNull(run.readings[1]?.diffFromPrevious);
    assert.include(run.readings[1]?.diffFromPrevious ?? "", "dropped questions");

    // B1: empty summary refused
    const emptySummary = evaluateGoldStandardCell(run, {
      cellId: run.rootCellId,
      summary: "   ",
      decisionInput: decision(crossFamilyVotes(true, true, true)),
      now: NOW,
    });
    assert.strictEqual(emptySummary.ok, false);
    if (!emptySummary.ok) assert.strictEqual(emptySummary.error._tag, "EmptySummary");

    // Step 1: Root fails -> MitosisRequired + append-only history preserved
    const [f1, f2, f3] = crossFamilyVotes(true, false, false);
    const evalRoot = evaluateGoldStandardCell(run, {
      cellId: run.rootCellId,
      summary: "Initial broad summary",
      decisionInput: decision([f1, { ...f2, constituentB: true, composite: true }, f3]),
      now: NOW,
    });
    assert.strictEqual(evalRoot.ok, true);
    if (!evalRoot.ok) return;
    assert.strictEqual(evalRoot.value.verdict._tag, "MitosisRequired");
    run = evalRoot.value.state;
    assert.strictEqual(run.phase, "decomposing");
    assert.strictEqual(run.cells[run.rootCellId]?.history.length, 1);

    // B4: Direct re-evaluate of failed mitosis cell MUST be refused (no voting yes without splitting)
    const retryWithoutSplit = evaluateGoldStandardCell(run, {
      cellId: run.rootCellId,
      summary: "Attempting to skip split",
      decisionInput: decision(crossFamilyVotes(true, true, true)),
      now: NOW,
    });
    assert.strictEqual(retryWithoutSplit.ok, false);
    if (!retryWithoutSplit.ok) {
      assert.strictEqual(retryWithoutSplit.error._tag, "CellRequiresDecomposition");
    }

    // B13: Duplicate or colliding child IDs MUST be refused
    const dupId = decomposeGoldStandardCell(run, {
      cellId: run.rootCellId,
      children: [
        { id: "cell:dup", claim: "First" },
        { id: "cell:dup", claim: "Second" },
      ],
      now: NOW,
    });
    assert.strictEqual(dupId.ok, false);
    if (!dupId.ok) assert.strictEqual(dupId.error._tag, "DuplicateChildId");

    const rootCollision = decomposeGoldStandardCell(run, {
      cellId: run.rootCellId,
      children: [
        { id: run.rootCellId, claim: "Overwrite root" },
        { id: "cell:other", claim: "Other" },
      ],
      now: NOW,
    });
    assert.strictEqual(rootCollision.ok, false);
    if (!rootCollision.ok) assert.strictEqual(rootCollision.error._tag, "DuplicateChildId");

    // A8: Dropping a parent idea during decomposition MUST be refused
    const droppedIdeaSplit = decomposeGoldStandardCell(run, {
      cellId: run.rootCellId,
      children: [
        { id: "cell:idea", claim: "Only idea 1", coveredIdeaIds: ["idea-1"] },
        { id: "cell:empty", claim: "Forgot idea 2", coveredIdeaIds: [] },
      ],
      now: NOW,
    });
    assert.strictEqual(droppedIdeaSplit.ok, false);
    if (!droppedIdeaSplit.ok) {
      assert.strictEqual(droppedIdeaSplit.error._tag, "UncoveredParentIdeas");
      if (droppedIdeaSplit.error._tag === "UncoveredParentIdeas") {
        assert.deepStrictEqual(droppedIdeaSplit.error.missingIdeaIds, ["idea-2"]);
      }
    }

    // Valid decomposition covering both parent ideas
    const split = decomposeGoldStandardCell(run, {
      cellId: run.rootCellId,
      children: [
        { id: "cell:idea", claim: "Engine matches transcript", coveredIdeaIds: ["idea-1"] },
        { id: "cell:econ", claim: "Economics verified", coveredIdeaIds: ["idea-2"] },
      ],
      now: NOW,
    });
    assert.strictEqual(split.ok, true);
    if (!split.ok) return;
    run = split.value.state;

    // C2: Verifying 1 of 2 sibling leaves stays in "executing", NOT "recomposing"
    const evalIdea = evaluateGoldStandardCell(run, {
      cellId: "cell:idea",
      summary: "Verified engine leaf",
      decisionInput: decision(crossFamilyVotes(true, true, true)),
      now: NOW,
    });
    assert.strictEqual(evalIdea.ok, true);
    if (!evalIdea.ok) return;
    run = evalIdea.value.state;
    assert.strictEqual(run.phase, "executing");

    // Verifying the second sibling unlocks "recomposing"
    const evalEcon = evaluateGoldStandardCell(run, {
      cellId: "cell:econ",
      summary: "Verified economics leaf",
      decisionInput: decision(crossFamilyVotes(true, true, true)),
      now: NOW,
    });
    assert.strictEqual(evalEcon.ok, true);
    if (!evalEcon.ok) return;
    run = evalEcon.value.state;
    assert.strictEqual(run.phase, "recomposing");

    // Recompose root bottom-up
    const recompose = recomposeGoldStandardCell(run, {
      cellId: run.rootCellId,
      synthesizedSummary: "Concise, lossless root synthesis",
      decisionInput: decision(crossFamilyVotes(true, true, true, "sha:recomposed-root")),
      now: NOW,
    });
    assert.strictEqual(recompose.ok, true);
    if (!recompose.ok) return;
    assert.strictEqual(recompose.value.verdict._tag, "Agreed");
    run = recompose.value.state;
    assert.strictEqual(run.cells[run.rootCellId]?.history.length, 2);

    // Mark ideas handled + add fresh receipt
    run = recordGoldStandardIdea(
      run,
      { id: "idea-1", quote: "Build engine", cellId: "cell:idea", status: "verified" },
      LATER,
    );
    run = recordGoldStandardIdea(
      run,
      { id: "idea-2", quote: "Verify economics", cellId: "cell:econ", status: "verified" },
      LATER,
    );

    const threadVerifiedIso = verifyAuditIsolation({
      side1Inputs: ["/audit/side1/r623.md"],
      side2Inputs: ["/audit/side2/disk.md"],
      side1Tiers: ["Fable", "H", "Ne"],
      side2Tiers: ["Fable", "C", "Ne"],
      verifiedFromChildThreads: true,
      childChecks: [
        {
          threadId: ThreadId.make("t:s1"),
          role: "scout",
          model: "gemini-helium",
          accessedPaths: ["/audit/side1/r623.md"],
          forbiddenHits: [],
          isolated: true,
        },
      ],
    });

    // A6: Empty receipts MUST fail audit
    const noReceipts = runAuditOfAuditing(run, {
      isolation: threadVerifiedIso,
      canary: { description: "Planted defect caught", detectedBy: ["route-fable"], passed: true },
      metaAuditor: PASSING_META_AUDITOR,
      now: LATER,
    });
    assert.strictEqual(noReceipts.report.passed, false);
    assert.strictEqual(noReceipts.report.receiptsFresh, false);

    // Add real-time external artifact receipt with true 64-hex SHA-256 digest (F8)
    const rcptRes = recordGoldStandardReceipt(
      run,
      {
        id: "rcpt-1",
        eventKind: "external",
        label: "Recomposed root test evidence",
        pathOrUri: "/audit/evidence.log",
        digest: sha256Hex("rcpt-1"),
        capturedAt: NOW,
        recordedAt: LATER,
        maxLagSeconds: 60,
      },
      LATER,
    );
    assert.strictEqual(rcptRes.ok, true);
    if (!rcptRes.ok) return;
    run = rcptRes.value;

    // B9 / A7: Self-reported isolation without child-thread verification or missing meta-auditor MUST fail
    const selfReportedIso = verifyAuditIsolation({
      side1Inputs: ["/audit/side1/r623.md"],
      side2Inputs: ["/audit/side2/disk.md"],
      side1Tiers: ["Fable", "Ne"],
      side2Tiers: ["Fable", "C"],
      verifiedFromChildThreads: false,
    });
    const noThreadCheck = runAuditOfAuditing(run, {
      isolation: selfReportedIso,
      canary: { description: "Planted defect caught", detectedBy: ["route-fable"], passed: true },
      metaAuditor: PASSING_META_AUDITOR,
      now: LATER,
    });
    assert.strictEqual(noThreadCheck.report.passed, false);
    assert.strictEqual(noThreadCheck.report.isolationVerifiedFromThreads, false);

    const noMetaAuditor = runAuditOfAuditing(run, {
      isolation: threadVerifiedIso,
      canary: { description: "Planted defect caught", detectedBy: ["route-fable"], passed: true },
      now: LATER,
    });
    assert.strictEqual(noMetaAuditor.report.passed, false);
    assert.strictEqual(noMetaAuditor.report.metaAuditorPassed, false);

    // All real gates satisfied -> phase becomes "verified"
    const verifiedMeta = runAuditOfAuditing(run, {
      isolation: threadVerifiedIso,
      canary: { description: "Planted defect caught", detectedBy: ["route-fable"], passed: true },
      metaAuditor: PASSING_META_AUDITOR,
      now: LATER,
    });
    assert.strictEqual(verifiedMeta.report.passed, true);
    assert.strictEqual(verifiedMeta.report.sourceCaptured, true);
    assert.strictEqual(verifiedMeta.report.allRoutesBlindAndCalibrated, true);
    assert.strictEqual(verifiedMeta.report.isolationVerifiedFromThreads, true);
    assert.strictEqual(verifiedMeta.report.metaAuditorPassed, true);
    assert.strictEqual(verifiedMeta.state.phase, "verified");

    const summary = summarizeGoldStandardRun(verifiedMeta.state);
    assert.strictEqual(summary.verified, true);
    assert.strictEqual(summary.verifiedCells, 3);
    assert.strictEqual(summary.ideasHandled, 2);
    assert.strictEqual(summary.readingCount, 2);
  });

  it("declares the tier ladder, computes 5-ary 125-Whys fractal budgets, and produces NIST FIPS 180-4 SHA-256 digests", () => {
    assert.strictEqual(
      sha256Hex(""),
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    assert.strictEqual(
      sha256Hex("abc"),
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    assert.deepStrictEqual(
      GOLD_STANDARD_TIER_LADDER.map((entry) => entry.tier),
      ["H", "He", "C", "Ne", "Fable", "Opus"],
    );
    const helium = GOLD_STANDARD_TIER_LADDER.find((entry) => entry.tier === "He");
    assert.strictEqual(helium?.preferredModels[0], "gemini-helium");
    assert.strictEqual(FIVE_WHYS_BRANCHING, 5);
    assert.strictEqual(FIVE_WHYS_DEPTH, 3);
    const budget = computeFractalBudget({ uniqueIdeas: 12, windowMinutes: 10 });
    assert.strictEqual(budget.totalNodes, 156);
    assert.strictEqual(budget.leafCount, 125);
    assert.strictEqual(budget.informationDensityPerMinute, 1.2);
    assert.include(budget.recommendedTiers, "Fable");
    assert.include(budget.recommendedTiers, "Ne");
  });

  it("matches anxiety/node_eval.py calibratedNoisyAnd & rollupDecisionNodeVerdicts and keeps wire schemas backward-compatible (#4936)", () => {
    // Exact numerical parity with anxiety/src/anxiety/node_eval.py and ts/anxietyBridge.ts
    assert.strictEqual(calibratedNoisyAnd([]), 1.0);
    assert.strictEqual(calibratedNoisyAnd([0.95, 0.9, 0.8]), 0.7872);
    // Permutation invariance
    assert.strictEqual(calibratedNoisyAnd([0.8, 0.95, 0.9]), 0.7872);
    assert.strictEqual(calibratedNoisyAnd([0.9, 0.8, 0.95]), 0.7872);

    const makeNodeVerdict = (input: {
      readonly nodeId: string;
      readonly scale: "commit" | "milestone" | "plan";
      readonly verdict: "pass" | "block" | "unproved" | "offline";
      readonly planProb: number;
      readonly intentProb: number;
      readonly passProb: number;
      readonly maxFailProb?: number;
      readonly userNotice?: string | null;
      readonly blockingReasons?: ReadonlyArray<string>;
      readonly evaluatedAt?: string;
    }): DecisionNodeVerdict => ({
      schemaVersion: 1,
      ok: input.verdict === "pass",
      verdict: input.verdict,
      nodeId: input.nodeId,
      parentNodeId: null,
      scale: input.scale,
      visibility: "invisible",
      backendMode: input.verdict === "offline" ? "degraded_local_ydf" : "decisions_api",
      degradedLocal: input.verdict === "offline",
      model: "gemini-decision-2",
      account: input.verdict === "offline" ? null : "acct@example.com",
      elapsedMs: 210,
      estUsd: 0.001,
      totalInputTokens: 2048,
      totalOutputTokens: 0,
      contextMode: `${input.scale}:HEAD`,
      filesEvaluated: ["src/app.ts"],
      diffChars: 512,
      truncated: false,
      questions: {
        intentMatch: { noul: input.intentProb, confidence: 0.95, passed: input.verdict === "pass" },
        planAlignment: {
          noul: input.planProb,
          confidence: 0.94,
          score: input.verdict === "pass" ? 4 : 1,
          expectedScore: input.verdict === "pass" ? 3.8 : 1.1,
          scoreConfidence: 0.8,
          minScore: 2,
          passed: input.verdict === "pass",
        },
        failureModesPresent: {
          activeHazards: [
            {
              id: "hz:1",
              taxonomyId: "F3.1",
              source: "memory",
              title: "Silent requirement drop",
              possibleProb: 0.65,
              happenedProb: input.maxFailProb ?? 0.05,
              active: true,
              manifested: input.verdict === "block",
              blastRadius: 3.0,
            },
          ],
          novelRiskPossible: 0.1,
          primaryRiskAxis: "F3",
          candidateCount: 8,
        },
        failureOccurred: {
          manifestedHazards:
            input.verdict === "block"
              ? [
                  {
                    id: "hz:1",
                    taxonomyId: "F3.1",
                    source: "memory",
                    title: "Silent requirement drop",
                    possibleProb: 0.65,
                    happenedProb: input.maxFailProb ?? 0.82,
                    active: true,
                    manifested: true,
                    blastRadius: 3.0,
                  },
                ]
              : [],
          anyManifested: input.maxFailProb ?? 0.05,
          novelManifested: 0.02,
          maxProb: input.maxFailProb ?? 0.05,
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
        pPass: input.passProb,
        pC1: input.planProb,
        pC2: input.intentProb,
        maxRouteSpread: input.verdict === "unproved" ? 0.45 : 0.04,
        scoreConfidence: 0.8,
        failingLeg: input.verdict === "unproved" ? "three_route_consensus" : null,
      },
      combined: {
        planAlignmentProb: input.planProb,
        intentMatchProb: input.intentProb,
        passProb: input.passProb,
        escalatedMitosis: input.verdict === "unproved",
      },
      rollup: null,
      localForest: null,
      blockingReasons: [...(input.blockingReasons ?? [])],
      agentRemediation: input.verdict === "block" ? "Restore missing handler check." : null,
      userNotice: input.userNotice ?? null,
      externalArtifacts: [],
      sha256: "a".repeat(64),
      evaluatedAt: input.evaluatedAt ?? NOW,
    });

    assert.isNull(rollupDecisionNodeVerdicts([]));

    const c1 = makeNodeVerdict({
      nodeId: "commit:1",
      scale: "commit",
      verdict: "pass",
      planProb: 0.95,
      intentProb: 0.95,
      passProb: 0.95,
      maxFailProb: 0.05,
    });
    const c2 = makeNodeVerdict({
      nodeId: "commit:2",
      scale: "commit",
      verdict: "block",
      planProb: 0.9,
      intentProb: 0.9,
      passProb: 0.9,
      maxFailProb: 0.82,
      userNotice: "Commit missed the offline fallback guard.",
      blockingReasons: ["hazard:hz:1"],
    });
    const c3 = makeNodeVerdict({
      nodeId: "commit:3",
      scale: "commit",
      verdict: "offline",
      planProb: 0.8,
      intentProb: 0.8,
      passProb: 0.8,
      maxFailProb: 0.1,
    });

    const rollup = rollupDecisionNodeVerdicts([c1, c2, c3]);
    assert.isNotNull(rollup);
    assert.strictEqual(rollup!.childCount, 3);
    assert.strictEqual(rollup!.planAlignmentProb, 0.7872);
    assert.strictEqual(rollup!.intentMatchProb, 0.7872);
    assert.strictEqual(rollup!.compositeProb, 0.7872);
    assert.deepStrictEqual(rollup!.blockedChildIds, ["commit:2"]);
    assert.deepStrictEqual(rollup!.offlineChildIds, ["commit:3"]);
    assert.deepStrictEqual(rollup!.propagatedManifestedHazards, ["hz:1"]);

    // Run summary tracks invisible mode, blocking reason, and clears once superseded by a newer pass
    let run = createGoldStandardRun({
      runId: "gs:node-rollup",
      threadId: THREAD_ID,
      rootClaim: "Deliver commits faithfully",
      now: NOW,
    });
    assert.strictEqual(run.visibility, "invisible");
    run = recordDecisionNodeVerdict(run, c1, NOW);
    let summary = summarizeGoldStandardRun(run);
    assert.strictEqual(summary.invisible, true);
    assert.isNull(summary.blockingNodeReason);
    assert.strictEqual(summary.blockedNodeCount, 0);

    run = recordDecisionNodeVerdict(run, c2, LATER);
    summary = summarizeGoldStandardRun(run);
    assert.strictEqual(summary.blockedNodeCount, 1);
    assert.strictEqual(summary.blockingNodeReason, "Commit missed the offline fallback guard.");

    // Offline node does NOT clear a prior block
    run = recordDecisionNodeVerdict(run, c3, LATER);
    summary = summarizeGoldStandardRun(run);
    assert.strictEqual(summary.blockedNodeCount, 1);

    // Newer passing commit supersedes the prior blocked commit
    const c4 = makeNodeVerdict({
      nodeId: "commit:4",
      scale: "commit",
      verdict: "pass",
      planProb: 0.96,
      intentProb: 0.97,
      passProb: 0.94,
      maxFailProb: 0.02,
      evaluatedAt: LATER,
    });
    run = recordDecisionNodeVerdict(run, c4, LATER);
    summary = summarizeGoldStandardRun(run);
    assert.strictEqual(summary.blockedNodeCount, 0);
    assert.isNull(summary.blockingNodeReason);
    assert.strictEqual(summary.evaluatedNodeCount, 4);

    // Wire backward compatibility: legacy summaries & states without new optional fields decode cleanly
    const legacySummary = decodeGoldStandardRunSummary({
      runId: "gs:legacy",
      threadId: THREAD_ID,
      phase: "verified",
      verified: true,
      rootClaim: "Legacy run",
      rootSummary: "Done.",
      totalCells: 1,
      verifiedCells: 1,
      mitosisCells: 0,
      maxDepthReached: 0,
      totalAttempts: 1,
      failedAuditCount: 0,
      readingCount: 1,
      consensusQuestions: [],
      ideasTotal: 1,
      ideasHandled: 1,
      receiptsCount: 2,
      violations: [],
      updatedAt: NOW,
    });
    assert.isUndefined(legacySummary.invisible);
    assert.isUndefined(legacySummary.blockingNodeReason);

    const { visibility: _v, nodeVerdicts: _nv, ...legacyStateRaw } = run;
    const decodedLegacyState = decodeGoldStandardRunState(legacyStateRaw);
    assert.strictEqual(decodedLegacyState.runId, "gs:node-rollup");
    assert.isUndefined(decodedLegacyState.visibility);
  });

  it("guards calibratedNoisyAnd and rollupDecisionNodeVerdicts against NaN/non-finite probabilities and empty hazard IDs", () => {
    assert.strictEqual(calibratedNoisyAnd([Number.NaN, 0.9]), 0);
    assert.strictEqual(calibratedNoisyAnd([Number.POSITIVE_INFINITY, 0.9]), 0);
    assert.strictEqual(calibratedNoisyAnd([Number.NEGATIVE_INFINITY, 0.9]), 0);

    const nanChild: DecisionNodeVerdict = {
      schemaVersion: 1,
      ok: false,
      verdict: "block",
      nodeId: "commit:nan",
      parentNodeId: null,
      scale: "commit",
      visibility: "invisible",
      backendMode: "decisions_api",
      degradedLocal: false,
      model: "gemini-decision-2",
      account: "test@example.com",
      elapsedMs: 42,
      estUsd: 0.001,
      totalInputTokens: 1000,
      totalOutputTokens: 0,
      contextMode: "commit:HEAD",
      filesEvaluated: ["a.ts"],
      diffChars: 100,
      truncated: false,
      questions: {
        intentMatch: { noul: 0.8, confidence: 0.8, passed: true },
        planAlignment: {
          noul: 0.8,
          confidence: 0.8,
          score: 3,
          expectedScore: 3,
          scoreConfidence: 0.8,
          minScore: 2,
          passed: true,
        },
        failureModesPresent: {
          activeHazards: [
            {
              id: "",
              taxonomyId: "F3.1",
              source: "memory",
              title: "Blank id",
              possibleProb: 0.7,
              happenedProb: 0.2,
              active: true,
              manifested: false,
              blastRadius: 1,
            },
            {
              id: "hz:real",
              taxonomyId: "F3.1",
              source: "memory",
              title: "Real hazard",
              possibleProb: 0.7,
              happenedProb: 0.2,
              active: true,
              manifested: false,
              blastRadius: 1,
            },
          ],
          novelRiskPossible: 0.1,
          primaryRiskAxis: "F3.1",
          candidateCount: 2,
        },
        failureOccurred: {
          manifestedHazards: [
            {
              id: "",
              taxonomyId: "F3.1",
              source: "memory",
              title: "Blank manifested id",
              possibleProb: 0.7,
              happenedProb: 0.8,
              active: true,
              manifested: true,
              blastRadius: 2,
            },
          ],
          anyManifested: Number.NaN,
          novelManifested: 0,
          maxProb: Number.NaN,
          occurred: true,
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
        pPass: Number.NaN,
        pC1: 0.8,
        pC2: 0.8,
        maxRouteSpread: 0.05,
        scoreConfidence: 0.8,
        failingLeg: null,
      },
      combined: {
        planAlignmentProb: Number.NaN,
        intentMatchProb: 0.8,
        passProb: Number.NaN,
        escalatedMitosis: false,
      },
      rollup: null,
      localForest: null,
      blockingReasons: [],
      agentRemediation: null,
      userNotice: null,
      externalArtifacts: [],
      sha256: "a".repeat(64),
      evaluatedAt: NOW,
    };

    const rollup = rollupDecisionNodeVerdicts([nanChild]);
    assert.isNotNull(rollup);
    assert.isTrue(Number.isFinite(rollup!.planAlignmentProb));
    assert.isTrue(Number.isFinite(rollup!.defectFreeProb));
    assert.isTrue(Number.isFinite(rollup!.compositeProb));
    assert.strictEqual(rollup!.planAlignmentProb, 0);
    assert.strictEqual(rollup!.defectFreeProb, 0);
    assert.strictEqual(rollup!.compositeProb, 0);
    assert.deepStrictEqual(rollup!.propagatedActiveHazards, ["hz:real"]);
    assert.deepStrictEqual(rollup!.propagatedManifestedHazards, []);
  });

  it("never leaks raw machine codes or probabilities from formatBlockingNodeReason when userNotice is null", () => {
    const baseVerdict = (
      verdict: "block" | "unproved",
      blockingReasons: ReadonlyArray<string>,
      userNotice: string | null = null,
    ): DecisionNodeVerdict => ({
      schemaVersion: 1,
      ok: false,
      verdict,
      nodeId: "commit:deadbeef1234",
      parentNodeId: null,
      scale: "commit",
      visibility: "invisible",
      backendMode: "decisions_api",
      degradedLocal: false,
      model: "gemini-decision-2",
      account: "test@example.com",
      elapsedMs: 120,
      estUsd: 0.001,
      totalInputTokens: 2000,
      totalOutputTokens: 0,
      contextMode: "commit:deadbeef1234",
      filesEvaluated: ["src/a.ts"],
      diffChars: 200,
      truncated: false,
      questions: {
        intentMatch: { noul: 0.25, confidence: 0.9, passed: false },
        planAlignment: {
          noul: 0.31,
          confidence: 0.9,
          score: 1,
          expectedScore: 1.2,
          scoreConfidence: 0.8,
          minScore: 2,
          passed: false,
        },
        failureModesPresent: {
          activeHazards: [],
          novelRiskPossible: 0.1,
          primaryRiskAxis: "F3.2",
          candidateCount: 1,
        },
        failureOccurred: {
          manifestedHazards: [],
          anyManifested: 0.85,
          novelManifested: 0.05,
          maxProb: 0.85,
          occurred: verdict === "block",
        },
      },
      consistency: {
        passed: verdict !== "unproved",
        laws: {
          frechet_hoeffding: true,
          contrapositive: true,
          three_route_consensus: true,
          unimodal_spread: verdict !== "unproved",
        },
        pPass: 0.3,
        pC1: 0.31,
        pC2: 0.25,
        maxRouteSpread: 0.4,
        scoreConfidence: 0.7,
        failingLeg: verdict === "unproved" ? "unimodal_spread" : null,
      },
      combined: {
        planAlignmentProb: 0.31,
        intentMatchProb: 0.25,
        passProb: 0.3,
        escalatedMitosis: verdict === "unproved",
      },
      rollup: null,
      localForest: null,
      blockingReasons: [...blockingReasons],
      agentRemediation: "Internal remediation text.",
      userNotice,
      externalArtifacts: [],
      sha256: "b".repeat(64),
      evaluatedAt: NOW,
    });

    const rawCases: ReadonlyArray<{
      readonly verdict: "block" | "unproved";
      readonly raw: string;
      readonly forbidden: ReadonlyArray<string>;
    }> = [
      {
        verdict: "block",
        raw: "intent_match_failed (noul=0.250 < 0.50)",
        forbidden: ["intent_match_failed", "noul=", "0.250"],
      },
      {
        verdict: "block",
        raw: "plan_alignment_failed (noul=0.310 < 0.50 or score=1 < 2)",
        forbidden: ["plan_alignment_failed", "noul=", "score=1"],
      },
      {
        verdict: "block",
        raw: "hazard_manifested:smell_stub_placeholder (F3.2, prob=0.850)",
        forbidden: ["hazard_manifested", "smell_stub_placeholder", "F3.2", "prob="],
      },
      {
        verdict: "unproved",
        raw: "consistency_disagreement:laws=unimodal_spread",
        forbidden: ["consistency_disagreement", "unimodal_spread", "laws="],
      },
      {
        verdict: "block",
        raw: "child_nodes_blocked:commit:a1b2c3d4e5f6",
        forbidden: ["child_nodes_blocked", "commit:", "a1b2c3d4e5f6"],
      },
      {
        verdict: "unproved",
        raw: "child_nodes_unproved:milestone:m1",
        forbidden: ["child_nodes_unproved", "milestone:m1"],
      },
      {
        verdict: "block",
        raw: "unrecognized_internal_code (score=0.001)",
        forbidden: ["unrecognized_internal_code", "score="],
      },
    ];

    for (const tc of rawCases) {
      const formatted = formatBlockingNodeReason(baseVerdict(tc.verdict, [tc.raw], null));
      assert.isAbove(formatted.length, 10);
      for (const token of tc.forbidden) {
        assert.notInclude(formatted, token);
      }
    }

    assert.strictEqual(
      formatBlockingNodeReason(
        baseVerdict(
          "block",
          ["intent_match_failed (noul=0.250 < 0.50)"],
          "Paused to double-check a change against your active plan before continuing.",
        ),
      ),
      "Paused to double-check a change against your active plan before continuing.",
    );
  });
});
