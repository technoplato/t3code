import { assert, describe, it } from "@effect/vitest";
import { IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DecisionRouteVote, TriRouteDecisionInput } from "@t3tools/contracts/goldStandard";

import {
  createGoldStandardRun,
  decomposeGoldStandardCell,
  evaluateGoldStandardCell,
  evaluateTriRouteDecision,
  GOLD_STANDARD_CHEMICAL_ROSTER,
  recomposeGoldStandardCell,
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
  });
});
