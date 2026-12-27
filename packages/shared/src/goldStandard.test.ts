import { assert, describe, it } from "@effect/vitest";
import { IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DecisionRouteVote, TriRouteDecisionInput } from "@t3tools/contracts/goldStandard";

import {
  computeFractalBudget,
  createGoldStandardRun,
  decomposeGoldStandardCell,
  evaluateGoldStandardCell,
  evaluateTriRouteDecision,
  FIVE_WHYS_BRANCHING,
  FIVE_WHYS_DEPTH,
  GOLD_STANDARD_CHEMICAL_ROSTER,
  recomposeGoldStandardCell,
  recordGoldStandardIdea,
  recordGoldStandardReceipt,
  recordUnderstandingConsensus,
  runAuditOfAuditing,
  verifyAuditIsolation,
} from "./goldStandard.ts";

const NOW = IsoDateTime.make("2026-12-27T19:00:00.000Z");
const THREAD_ID = ThreadId.make("thread:gold-standard-test");

function vote(
  routeId: string,
  constituentA: boolean,
  constituentB: boolean,
  composite: boolean,
  model = "gemini-4-hydrogen",
): DecisionRouteVote {
  return {
    routeId,
    model,
    constituentA,
    constituentB,
    composite,
    evidence: `evidence-${routeId}`,
  };
}

function decision(
  r1: DecisionRouteVote,
  r2: DecisionRouteVote,
  r3: DecisionRouteVote,
): TriRouteDecisionInput {
  return {
    predicateA: "Concise?",
    predicateB: "Complete?",
    compositePredicate: "Concise AND complete?",
    routes: [r1, r2, r3],
  };
}

describe("Gold Standard Mode — 3-Route Composite & Constituent Decision Law", () => {
  it("accepts ONLY when 3 distinct routes agree unanimously and satisfy P === (A && B)", () => {
    const verdict = evaluateTriRouteDecision(
      decision(
        vote("route-h", true, true, true, "gemini-4-hydrogen"),
        vote("route-he", true, true, true, "gemini-helium"),
        vote("route-c", true, true, true, "gemini-4-carbon"),
      ),
    );
    assert.strictEqual(verdict._tag, "Agreed");
    if (verdict._tag === "Agreed") {
      assert.strictEqual(verdict.unanimousA, true);
      assert.strictEqual(verdict.unanimousB, true);
      assert.strictEqual(verdict.unanimousComposite, true);
      assert.strictEqual(verdict.homomorphismHolds, true);
    }
  });

  it("forces MitosisRequired on duplicate routeIds (prevents cloned single-route rubber-stamps)", () => {
    const verdict = evaluateTriRouteDecision(
      decision(
        vote("route-1", true, true, true),
        vote("route-1", true, true, true),
        vote("route-3", true, true, true),
      ),
    );
    assert.strictEqual(verdict._tag, "MitosisRequired");
    if (verdict._tag === "MitosisRequired") {
      assert.strictEqual(verdict.reason, "duplicate_route_ids");
    }
  });

  it("forces MitosisRequired when a route violates homomorphism P !== (A && B)", () => {
    const verdict = evaluateTriRouteDecision(
      decision(
        vote("route-1", true, false, true),
        vote("route-2", true, true, true),
        vote("route-3", true, true, true),
      ),
    );
    assert.strictEqual(verdict._tag, "MitosisRequired");
    if (verdict._tag === "MitosisRequired") {
      assert.strictEqual(verdict.reason, "homomorphism_violation");
      assert.deepStrictEqual(verdict.failingRoutes, ["route-1"]);
    }
  });

  it("forces MitosisRequired when any route disagrees with the others", () => {
    const verdict = evaluateTriRouteDecision(
      decision(
        vote("route-1", true, true, true),
        vote("route-2", true, true, true),
        vote("route-3", true, false, false),
      ),
    );
    assert.strictEqual(verdict._tag, "MitosisRequired");
    if (verdict._tag === "MitosisRequired") {
      assert.strictEqual(verdict.reason, "route_disagreement");
      assert.deepStrictEqual(verdict.failingRoutes, ["route-3"]);
    }
  });

  it("forces MitosisRequired when all 3 routes unanimously agree a constituent is false", () => {
    const verdict = evaluateTriRouteDecision(
      decision(
        vote("route-1", true, false, false),
        vote("route-2", true, false, false),
        vote("route-3", true, false, false),
      ),
    );
    assert.strictEqual(verdict._tag, "MitosisRequired");
    if (verdict._tag === "MitosisRequired") {
      assert.strictEqual(verdict.reason, "constituent_false");
    }
  });
});

describe("Gold Standard Mode — Recursive Mitosis, Anabolism & Audit-of-Auditing", () => {
  it("runs full biological lifecycle: fail root -> decompose -> verify leaves -> recompose -> meta-audit proved", () => {
    let run = createGoldStandardRun({
      runId: "gs-test-1",
      threadId: THREAD_ID,
      rootClaim: "All requirements from R623 are proved on disk",
      maxDepth: 4,
      now: NOW,
    });

    run = recordUnderstandingConsensus(
      run,
      {
        scoutModels: ["gemini-4-hydrogen", "gemini-helium"],
        questions: ["Approve testnet-only launch?"],
        summary: "Consensus questions distilled in fast understanding mode",
        recordedAt: NOW,
      },
      NOW,
    );
    assert.strictEqual(run.phase, "executing");

    // Step 1: Root fails tri-route check -> triggers MitosisRequired
    const evalRoot = evaluateGoldStandardCell(run, {
      cellId: run.rootCellId,
      summary: "Initial broad summary",
      decisionInput: decision(
        vote("r1", true, false, false),
        vote("r2", true, true, true),
        vote("r3", true, false, false),
      ),
      now: NOW,
    });
    assert.strictEqual(evalRoot.ok, true);
    if (!evalRoot.ok) return;
    assert.strictEqual(evalRoot.value.verdict._tag, "MitosisRequired");
    run = evalRoot.value.state;
    assert.strictEqual(run.phase, "decomposing");

    // Step 2: Refuse degenerate 1-child split
    const badSplit = decomposeGoldStandardCell(run, {
      cellId: run.rootCellId,
      children: [{ claim: "Only one child" }],
      now: NOW,
    });
    assert.strictEqual(badSplit.ok, false);
    if (!badSplit.ok) {
      assert.strictEqual(badSplit.error._tag, "InsufficientSplit");
    }

    // Step 3: Valid mitosis into 2 child cells
    const split = decomposeGoldStandardCell(run, {
      cellId: run.rootCellId,
      children: [
        { id: "cell:idea", claim: "Idea & mechanics match transcript" },
        { id: "cell:econ", claim: "Economics pass non-Ponzi & non-MLM laws" },
      ],
      now: NOW,
    });
    assert.strictEqual(split.ok, true);
    if (!split.ok) return;
    run = split.value.state;

    // Step 4: Refuse bottom-up recomposition while children are still unverified
    const prematureRecompose = recomposeGoldStandardCell(run, {
      cellId: run.rootCellId,
      synthesizedSummary: "Premature merge",
      decisionInput: decision(
        vote("r1", true, true, true),
        vote("r2", true, true, true),
        vote("r3", true, true, true),
      ),
      now: NOW,
    });
    assert.strictEqual(prematureRecompose.ok, false);
    if (!prematureRecompose.ok) {
      assert.strictEqual(prematureRecompose.error._tag, "ChildrenNotVerified");
    }

    // Step 5: Verify both child leaves unanimously
    const unanimous = decision(
      vote("route-h", true, true, true, "gemini-4-hydrogen"),
      vote("route-c", true, true, true, "gemini-4-carbon"),
      vote("route-ne", true, true, true, "gemini-4-neon"),
    );
    const evalIdea = evaluateGoldStandardCell(run, {
      cellId: "cell:idea",
      summary: "Verified idea summary",
      decisionInput: unanimous,
      now: NOW,
    });
    assert.strictEqual(evalIdea.ok, true);
    if (!evalIdea.ok) return;
    run = evalIdea.value.state;

    const evalEcon = evaluateGoldStandardCell(run, {
      cellId: "cell:econ",
      summary: "Verified economics summary",
      decisionInput: unanimous,
      now: NOW,
    });
    assert.strictEqual(evalEcon.ok, true);
    if (!evalEcon.ok) return;
    run = evalEcon.value.state;

    // Step 6: Bottom-up anabolism (recomposition) succeeds once all children are verified
    const recompose = recomposeGoldStandardCell(run, {
      cellId: run.rootCellId,
      synthesizedSummary: "Concise, lossless root synthesis",
      decisionInput: unanimous,
      now: NOW,
    });
    assert.strictEqual(recompose.ok, true);
    if (!recompose.ok) return;
    assert.strictEqual(recompose.value.verdict._tag, "Agreed");
    run = recompose.value.state;

    // Step 7: Audit-of-Auditing catches contaminated isolation first
    const badIsolation = verifyAuditIsolation({
      side1Inputs: ["/audit/raw.md", "/audit/shared.md"],
      side2Inputs: ["/audit/worker.md", "/audit/shared.md"],
      side1Elements: ["Fable", "C", "Ne", "H"],
      side2Elements: ["Fable", "C", "Ne"],
    });
    assert.strictEqual(badIsolation.disjoint, false);
    const failedMeta = runAuditOfAuditing(run, { isolation: badIsolation, now: NOW });
    assert.strictEqual(failedMeta.report.passed, false);
    assert.strictEqual(failedMeta.state.phase, "meta_auditing");

    // Step 8: Clean disjoint isolation + passing canary marks run PROVED
    const cleanIsolation = verifyAuditIsolation({
      side1Inputs: ["/audit/r623-trip-isolated.md"],
      side2Inputs: ["/audit/worker-output.md"],
      side1Elements: ["Fable", "C", "Ne", "H"],
      side2Elements: ["Fable", "C", "Ne"],
    });
    const passedMeta = runAuditOfAuditing(run, {
      isolation: cleanIsolation,
      canary: {
        description: "P0 PII leak in source.zip detected independently",
        detectedBy: ["worker-neon", "worker-carbon"],
        passed: true,
      },
      now: NOW,
    });
    assert.strictEqual(passedMeta.report.passed, true);
    assert.strictEqual(passedMeta.report.verifiedCells, 3);
    assert.strictEqual(passedMeta.report.maxDepthReached, 1);
    assert.strictEqual(passedMeta.state.phase, "proved");
  });

  it("declares the full Google periodic-table + cross-family chemical roster", () => {
    assert.deepStrictEqual(
      GOLD_STANDARD_CHEMICAL_ROSTER.map((entry) => entry.element),
      ["H", "He", "C", "Ne", "Fable", "Opus"],
    );
    const helium = GOLD_STANDARD_CHEMICAL_ROSTER.find((entry) => entry.element === "He");
    assert.strictEqual(helium?.preferredModels[0], "gemini-helium");
  });

  it("blocks verifier loopholes: direct parent evaluate, path containment, missing understanding/canary, single-family audit, stale receipts, and unhandled ideas", () => {
    let run = createGoldStandardRun({
      runId: "gs-verify-verifiers",
      threadId: THREAD_ID,
      rootClaim: "All ideas verified with zero loopholes",
      now: NOW,
    });

    // Decompose root into two children
    const split = decomposeGoldStandardCell(run, {
      cellId: run.rootCellId,
      children: [
        { id: "cell:a", claim: "Idea A" },
        { id: "cell:b", claim: "Idea B" },
      ],
      now: NOW,
    });
    assert.strictEqual(split.ok, true);
    if (!split.ok) return;
    run = split.value.state;

    // 1. Direct evaluate on decomposed parent MUST fail with CellHasChildren
    const unanimous = decision(
      {
        ...vote("r1", true, true, true, "claude-fable-5-2"),
        witnessThreadId: ThreadId.make("t:1"),
      },
      { ...vote("r2", true, true, true, "gemini-4-carbon"), witnessThreadId: ThreadId.make("t:2") },
      { ...vote("r3", true, true, true, "gemini-4-neon"), witnessThreadId: ThreadId.make("t:3") },
    );
    const bypass = evaluateGoldStandardCell(run, {
      cellId: run.rootCellId,
      summary: "Attempting to skip children",
      decisionInput: unanimous,
      now: NOW,
    });
    assert.strictEqual(bypass.ok, false);
    if (!bypass.ok) {
      assert.strictEqual(bypass.error._tag, "CellHasChildren");
    }

    // 2. Duplicate witnessThreadId across routes MUST force MitosisRequired
    const dupWitnessVerdict = evaluateTriRouteDecision(
      decision(
        {
          ...vote("r1", true, true, true, "claude-fable-5-2"),
          witnessThreadId: ThreadId.make("t:same"),
        },
        {
          ...vote("r2", true, true, true, "gemini-4-carbon"),
          witnessThreadId: ThreadId.make("t:same"),
        },
        { ...vote("r3", true, true, true, "gemini-4-neon"), witnessThreadId: ThreadId.make("t:3") },
      ),
    );
    assert.strictEqual(dupWitnessVerdict._tag, "MitosisRequired");
    if (dupWitnessVerdict._tag === "MitosisRequired") {
      assert.strictEqual(dupWitnessVerdict.reason, "duplicate_witness_threads");
    }

    // 3. Path containment & .. traversal MUST fail isolation
    const contained = verifyAuditIsolation({
      side1Inputs: ["/audit/raw/r623.md"],
      side2Inputs: ["/audit/raw"],
      side1Elements: ["Fable", "Ne"],
      side2Elements: ["Fable", "C"],
    });
    assert.strictEqual(contained.disjoint, false);

    const traversed = verifyAuditIsolation({
      side1Inputs: ["/audit/a/../raw.md"],
      side2Inputs: ["/audit/raw.md"],
      side1Elements: ["Fable", "Ne"],
      side2Elements: ["Fable", "C"],
    });
    assert.strictEqual(traversed.disjoint, false);

    // Complete leaves and recompose root cleanly
    const evalA = evaluateGoldStandardCell(run, {
      cellId: "cell:a",
      summary: "Verified A",
      decisionInput: unanimous,
      now: NOW,
    });
    assert.strictEqual(evalA.ok, true);
    if (!evalA.ok) return;
    run = evalA.value.state;

    const evalB = evaluateGoldStandardCell(run, {
      cellId: "cell:b",
      summary: "Verified B",
      decisionInput: unanimous,
      now: NOW,
    });
    assert.strictEqual(evalB.ok, true);
    if (!evalB.ok) return;
    run = evalB.value.state;

    const rec = recomposeGoldStandardCell(run, {
      cellId: run.rootCellId,
      synthesizedSummary: "Clean root synthesis",
      decisionInput: unanimous,
      now: NOW,
    });
    assert.strictEqual(rec.ok, true);
    if (!rec.ok) return;
    run = rec.value.state;

    const cleanIso = verifyAuditIsolation({
      side1Inputs: ["/audit/side1/r623.md"],
      side2Inputs: ["/audit/side2/disk.md"],
      side1Elements: ["Fable", "Ne"],
      side2Elements: ["Fable", "C"],
    });

    // 4. Missing understanding consensus + missing canary MUST fail meta-audit
    const noUnderstandOrCanary = runAuditOfAuditing(run, { isolation: cleanIso, now: NOW });
    assert.strictEqual(noUnderstandOrCanary.report.passed, false);
    assert.strictEqual(noUnderstandOrCanary.report.understandingComplete, false);
    assert.strictEqual(noUnderstandOrCanary.report.canaryPassed, false);

    // Record fast understanding consensus
    run = recordUnderstandingConsensus(
      run,
      {
        scoutModels: ["gemini-4-hydrogen", "gemini-helium"],
        questions: [],
        summary: "Zero open ambiguities",
        recordedAt: NOW,
      },
      NOW,
    );

    // 5. Single-family audit (no Anthropic catalyst) MUST fail crossFamilyVerified
    const singleFamilyIso = verifyAuditIsolation({
      side1Inputs: ["/audit/side1/r623.md"],
      side2Inputs: ["/audit/side2/disk.md"],
      side1Elements: ["H", "C", "Ne"],
      side2Elements: ["C", "Ne"],
    });
    const singleFamilyMeta = runAuditOfAuditing(run, {
      isolation: singleFamilyIso,
      canary: { description: "Canary caught", detectedBy: ["r1"], passed: true },
      now: NOW,
    });
    assert.strictEqual(singleFamilyMeta.report.passed, false);
    assert.strictEqual(singleFamilyMeta.report.crossFamilyVerified, false);

    // 6. Stale receipt uploaded after maxLagSeconds MUST fail receiptsFresh
    const staleRun = recordGoldStandardReceipt(
      run,
      {
        id: "rcpt-stale",
        label: "Late receipt",
        pathOrUri: "/audit/receipt.json",
        capturedAt: IsoDateTime.make("2026-12-27T19:00:00.000Z"),
        uploadedAt: IsoDateTime.make("2026-12-27T19:20:00.000Z"),
        maxLagSeconds: 60,
      },
      NOW,
    );
    const staleMeta = runAuditOfAuditing(staleRun, {
      isolation: cleanIso,
      canary: { description: "Canary caught", detectedBy: ["r1"], passed: true },
      now: NOW,
    });
    assert.strictEqual(staleMeta.report.passed, false);
    assert.strictEqual(staleMeta.report.receiptsFresh, false);

    // 7. Unhandled idea in no-lost-ideas ledger MUST block proof
    const withPendingIdea = recordGoldStandardIdea(
      run,
      {
        id: "idea-1",
        quote: "Don't lose crazy ideas",
        sourceLink: "https://og.pisspoursoftware.xyz/recording/test#2039",
        status: "pending",
      },
      NOW,
    );
    const pendingIdeaMeta = runAuditOfAuditing(withPendingIdea, {
      isolation: cleanIso,
      canary: { description: "Canary caught", detectedBy: ["r1"], passed: true },
      now: NOW,
    });
    assert.strictEqual(pendingIdeaMeta.report.passed, false);

    // 8. Fresh receipt + handled idea + cross-family isolation + canary + understanding => PROVED
    let completeRun = recordGoldStandardIdea(
      run,
      {
        id: "idea-1",
        quote: "Don't lose crazy ideas",
        sourceLink: "https://og.pisspoursoftware.xyz/recording/test#2039",
        cellId: "cell:a",
        status: "verified",
      },
      NOW,
    );
    completeRun = recordGoldStandardReceipt(
      completeRun,
      {
        id: "rcpt-fresh",
        label: "Real-time receipt",
        pathOrUri: "/audit/receipt.json",
        capturedAt: IsoDateTime.make("2026-12-27T19:00:00.000Z"),
        uploadedAt: IsoDateTime.make("2026-12-27T19:00:12.000Z"),
        maxLagSeconds: 60,
      },
      NOW,
    );
    const provedMeta = runAuditOfAuditing(completeRun, {
      isolation: cleanIso,
      canary: { description: "Canary caught", detectedBy: ["r1"], passed: true },
      now: NOW,
    });
    assert.strictEqual(provedMeta.report.passed, true);
    assert.strictEqual(provedMeta.report.understandingComplete, true);
    assert.strictEqual(provedMeta.report.crossFamilyVerified, true);
    assert.strictEqual(provedMeta.report.receiptsFresh, true);
    assert.strictEqual(provedMeta.state.phase, "proved");
  });

  it("computes 5-ary exponential 125-Whys tree and biological density sizing", () => {
    assert.strictEqual(FIVE_WHYS_BRANCHING, 5);
    assert.strictEqual(FIVE_WHYS_DEPTH, 3);
    const budget = computeFractalBudget({ uniqueIdeas: 12, windowMinutes: 10 });
    assert.strictEqual(budget.totalNodes, 156); // 1 + 5 + 25 + 125
    assert.strictEqual(budget.leafCount, 125);
    assert.strictEqual(budget.informationDensityPerMinute, 1.2);
    assert.include(budget.recommendedElements, "Fable");
    assert.include(budget.recommendedElements, "Ne");
  });
});
