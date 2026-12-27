import type { IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  CanaryCheck,
  ChemicalElement,
  GoldStandardCell,
  GoldStandardRunState,
  IsolationAttestation,
  MetaAuditReport,
  TriRouteDecisionInput,
  TriRouteDecisionVerdict,
  UnderstandingConsensus,
} from "@t3tools/contracts/goldStandard";

export interface ChemicalRoleSpec {
  readonly element: ChemicalElement;
  readonly atomicNumber: number | null;
  readonly role: string;
  readonly preferredModels: ReadonlyArray<string>;
}

/**
 * Periodic-table orchestration ladder for Gold Standard Mode:
 * H (lightest scouts) -> He (fast consensus gate) -> C (structural synthesis)
 * -> Ne (deep verifier) + cross-family Fable / Opus catalysts.
 */
export const GOLD_STANDARD_CHEMICAL_ROSTER: ReadonlyArray<ChemicalRoleSpec> = [
  {
    element: "H",
    atomicNumber: 1,
    role: "Fast parallel extraction, recording sweeps, blind twin cross-audits, immediate clarifying questions",
    preferredModels: ["gemini-4-hydrogen"],
  },
  {
    element: "He",
    atomicNumber: 2,
    role: "Low-latency noble decision gate for fast understanding-mode question consensus and 3-route checks",
    preferredModels: ["gemini-helium", "claude-haiku-5-5"],
  },
  {
    element: "C",
    atomicNumber: 6,
    role: "Structural backbone, schema/spec verification, and bottom-up recomposition review",
    preferredModels: ["gemini-4-carbon"],
  },
  {
    element: "Ne",
    atomicNumber: 10,
    role: "Deep independent verification, supervisor steering, and meta-audit adjudication",
    preferredModels: ["gemini-4-neon"],
  },
  {
    element: "Fable",
    atomicNumber: null,
    role: "Cross-family adversarial reasoning and zero-contamination blind ledger audit",
    preferredModels: ["claude-fable-5-2"],
  },
  {
    element: "Opus",
    atomicNumber: null,
    role: "Cross-family architecture, formal proof, and deep implementation review",
    preferredModels: ["claude-opus-5-6", "claude-opus-5-5"],
  },
];

export const DEFAULT_GOLD_STANDARD_PREDICATE_A =
  "Is this summary concise and free of redundant filler?";
export const DEFAULT_GOLD_STANDARD_PREDICATE_B =
  "Is this summary missing zero requirements or information from the source?";
export const DEFAULT_GOLD_STANDARD_COMPOSITE =
  "Is this a concise summary that is missing zero information?";

export type GoldStandardMutationError =
  | { readonly _tag: "CellNotFound"; readonly cellId: string }
  | { readonly _tag: "CellAlreadyVerified"; readonly cellId: string }
  | { readonly _tag: "MaxDepthExceeded"; readonly cellId: string; readonly maxDepth: number }
  | { readonly _tag: "InsufficientSplit"; readonly cellId: string; readonly childCount: number }
  | {
      readonly _tag: "ChildrenNotVerified";
      readonly cellId: string;
      readonly unverifiedChildren: ReadonlyArray<string>;
    }
  | { readonly _tag: "NoChildrenToRecompose"; readonly cellId: string };

export type GoldStandardResult<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: GoldStandardMutationError };

/**
 * Enforces distinct routes, P === (A && B) homomorphism, and unanimous true;
 * any violation returns MitosisRequired with the failing route witnesses.
 */
export function evaluateTriRouteDecision(input: TriRouteDecisionInput): TriRouteDecisionVerdict {
  const [r1, r2, r3] = input.routes;
  const routeIds = [r1.routeId, r2.routeId, r3.routeId] as const;

  if (new Set(routeIds).size !== 3) {
    return {
      _tag: "MitosisRequired",
      reason: "duplicate_route_ids",
      failingRoutes: [...routeIds],
      detail: "All three decision routes must carry distinct routeId values.",
    };
  }

  const homomorphismViolations = input.routes
    .filter((route) => route.composite !== (route.constituentA && route.constituentB))
    .map((route) => route.routeId);

  if (homomorphismViolations.length > 0) {
    return {
      _tag: "MitosisRequired",
      reason: "homomorphism_violation",
      failingRoutes: homomorphismViolations,
      detail: `Composite verdict disagreed with (A && B) on route(s): ${homomorphismViolations.join(", ")}.`,
    };
  }

  const allAgreeA = r1.constituentA === r2.constituentA && r2.constituentA === r3.constituentA;
  const allAgreeB = r1.constituentB === r2.constituentB && r2.constituentB === r3.constituentB;
  const allAgreeP = r1.composite === r2.composite && r2.composite === r3.composite;

  if (!allAgreeA || !allAgreeB || !allAgreeP) {
    const dissenting = input.routes
      .filter((route) => !(route.constituentA && route.constituentB && route.composite))
      .map((route) => route.routeId);
    return {
      _tag: "MitosisRequired",
      reason: "route_disagreement",
      failingRoutes: dissenting.length > 0 ? dissenting : [...routeIds],
      detail: "The three decision routes did not reach unanimous agreement across A, B, and P.",
    };
  }

  if (!r1.constituentA || !r1.constituentB || !r1.composite) {
    const failedParts = [
      ...(r1.constituentA ? [] : ["A"]),
      ...(r1.constituentB ? [] : ["B"]),
      ...(r1.composite ? [] : ["P"]),
    ];
    return {
      _tag: "MitosisRequired",
      reason: "constituent_false",
      failingRoutes: [...routeIds],
      detail: `All three routes unanimously evaluated ${failedParts.join(", ")} as false; decompose further.`,
    };
  }

  return {
    _tag: "Agreed",
    unanimousA: true,
    unanimousB: true,
    unanimousComposite: true,
    homomorphismHolds: true,
    routeIds: [r1.routeId, r2.routeId, r3.routeId],
  };
}

export function createGoldStandardRun(input: {
  readonly runId: string;
  readonly threadId: ThreadId;
  readonly rootClaim: string;
  readonly rootSummary?: string | undefined;
  readonly predicateA?: string | undefined;
  readonly predicateB?: string | undefined;
  readonly compositePredicate?: string | undefined;
  readonly maxDepth?: number | undefined;
  readonly now: IsoDateTime;
}): GoldStandardRunState {
  const rootCellId = "cell:root";
  const rootCell: GoldStandardCell = {
    id: rootCellId,
    parentId: null,
    depth: 0,
    claim: input.rootClaim,
    summary: input.rootSummary ?? "",
    status: "pending",
    decision: null,
    routes: [],
    childrenIds: [],
    evidencePaths: [],
  };
  return {
    runId: input.runId,
    threadId: input.threadId,
    rootCellId,
    phase: "understanding",
    predicateA: input.predicateA ?? DEFAULT_GOLD_STANDARD_PREDICATE_A,
    predicateB: input.predicateB ?? DEFAULT_GOLD_STANDARD_PREDICATE_B,
    compositePredicate: input.compositePredicate ?? DEFAULT_GOLD_STANDARD_COMPOSITE,
    maxDepth: Math.max(1, input.maxDepth ?? 6),
    cells: { [rootCellId]: rootCell },
    understanding: null,
    isolation: null,
    canary: null,
    metaAudit: null,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function recordUnderstandingConsensus(
  state: GoldStandardRunState,
  understanding: UnderstandingConsensus,
  now: IsoDateTime,
): GoldStandardRunState {
  return {
    ...state,
    phase: state.phase === "understanding" ? "executing" : state.phase,
    understanding,
    updatedAt: now,
  };
}

export function evaluateGoldStandardCell(
  state: GoldStandardRunState,
  input: {
    readonly cellId: string;
    readonly summary: string;
    readonly decisionInput: TriRouteDecisionInput;
    readonly evidencePaths?: ReadonlyArray<string> | undefined;
    readonly now: IsoDateTime;
  },
): GoldStandardResult<{
  readonly state: GoldStandardRunState;
  readonly verdict: TriRouteDecisionVerdict;
}> {
  const existing = state.cells[input.cellId];
  if (existing === undefined) {
    return { ok: false, error: { _tag: "CellNotFound", cellId: input.cellId } };
  }
  const verdict = evaluateTriRouteDecision(input.decisionInput);
  const nextCell: GoldStandardCell = {
    ...existing,
    summary: input.summary,
    status: verdict._tag === "Agreed" ? "verified" : "mitosis",
    decision: verdict,
    routes: [...input.decisionInput.routes],
    evidencePaths:
      input.evidencePaths === undefined ? existing.evidencePaths : [...input.evidencePaths],
  };
  const nextCells = { ...state.cells, [input.cellId]: nextCell };
  const allVerified = Object.values(nextCells).every((cell) => cell.status === "verified");
  return {
    ok: true,
    value: {
      verdict,
      state: {
        ...state,
        phase:
          verdict._tag === "MitosisRequired"
            ? "decomposing"
            : allVerified
              ? "auditing"
              : "recomposing",
        cells: nextCells,
        metaAudit: null,
        updatedAt: input.now,
      },
    },
  };
}

/**
 * Recursive biological mitosis: splits an unverified cell into >= 2 smaller
 * child cells until every leaf reaches unanimous 3-route agreement.
 */
export function decomposeGoldStandardCell(
  state: GoldStandardRunState,
  input: {
    readonly cellId: string;
    readonly children: ReadonlyArray<{
      readonly id?: string | undefined;
      readonly claim: string;
      readonly summary?: string | undefined;
    }>;
    readonly now: IsoDateTime;
  },
): GoldStandardResult<{
  readonly state: GoldStandardRunState;
  readonly childIds: ReadonlyArray<string>;
}> {
  const parent = state.cells[input.cellId];
  if (parent === undefined) {
    return { ok: false, error: { _tag: "CellNotFound", cellId: input.cellId } };
  }
  if (parent.status === "verified") {
    return { ok: false, error: { _tag: "CellAlreadyVerified", cellId: input.cellId } };
  }
  if (parent.depth >= state.maxDepth) {
    return {
      ok: false,
      error: { _tag: "MaxDepthExceeded", cellId: input.cellId, maxDepth: state.maxDepth },
    };
  }
  if (input.children.length < 2) {
    return {
      ok: false,
      error: {
        _tag: "InsufficientSplit",
        cellId: input.cellId,
        childCount: input.children.length,
      },
    };
  }

  const nextCells: Record<string, GoldStandardCell> = { ...state.cells };
  const childIds: Array<string> = [];
  for (const [index, child] of input.children.entries()) {
    const childId = child.id ?? `${input.cellId}.${parent.childrenIds.length + index + 1}`;
    childIds.push(childId);
    nextCells[childId] = {
      id: childId,
      parentId: input.cellId,
      depth: parent.depth + 1,
      claim: child.claim,
      summary: child.summary ?? "",
      status: "pending",
      decision: null,
      routes: [],
      childrenIds: [],
      evidencePaths: [],
    };
  }

  nextCells[input.cellId] = {
    ...parent,
    status: "mitosis",
    childrenIds: [...parent.childrenIds, ...childIds],
  };

  return {
    ok: true,
    value: {
      childIds,
      state: {
        ...state,
        phase: "decomposing",
        cells: nextCells,
        metaAudit: null,
        updatedAt: input.now,
      },
    },
  };
}

/**
 * Bottom-up biological anabolism: recomposes a parent cell ONLY once EVERY
 * child cell is verified, and requires the recomposed synthesis to pass the
 * exact same 3-route composite + constituent homomorphism invariant.
 */
export function recomposeGoldStandardCell(
  state: GoldStandardRunState,
  input: {
    readonly cellId: string;
    readonly synthesizedSummary: string;
    readonly decisionInput: TriRouteDecisionInput;
    readonly evidencePaths?: ReadonlyArray<string> | undefined;
    readonly now: IsoDateTime;
  },
): GoldStandardResult<{
  readonly state: GoldStandardRunState;
  readonly verdict: TriRouteDecisionVerdict;
}> {
  const parent = state.cells[input.cellId];
  if (parent === undefined) {
    return { ok: false, error: { _tag: "CellNotFound", cellId: input.cellId } };
  }
  if (parent.childrenIds.length === 0) {
    return { ok: false, error: { _tag: "NoChildrenToRecompose", cellId: input.cellId } };
  }
  const unverifiedChildren = parent.childrenIds.filter(
    (childId) => state.cells[childId]?.status !== "verified",
  );
  if (unverifiedChildren.length > 0) {
    return {
      ok: false,
      error: {
        _tag: "ChildrenNotVerified",
        cellId: input.cellId,
        unverifiedChildren,
      },
    };
  }
  return evaluateGoldStandardCell(state, {
    cellId: input.cellId,
    summary: input.synthesizedSummary,
    decisionInput: input.decisionInput,
    evidencePaths: input.evidencePaths,
    now: input.now,
  });
}

function normalizeAuditPath(raw: string): string {
  return raw.trim().replaceAll("\\", "/").replace(/\/+$/, "");
}

/**
 * Proves zero-contamination isolation between Audit Side 1 (raw recording /
 * user prompt truth) and Audit Side 2 (worker output / disk verification).
 */
export function verifyAuditIsolation(input: {
  readonly side1Inputs: ReadonlyArray<string>;
  readonly side2Inputs: ReadonlyArray<string>;
  readonly side1Elements: ReadonlyArray<ChemicalElement>;
  readonly side2Elements: ReadonlyArray<ChemicalElement>;
}): IsolationAttestation {
  const side1 = input.side1Inputs.map(normalizeAuditPath).filter((p) => p.length > 0);
  const side2 = input.side2Inputs.map(normalizeAuditPath).filter((p) => p.length > 0);
  const side1Set = new Set(side1);
  const overlapping = side2.filter((p) => side1Set.has(p));
  return {
    side1Inputs: side1,
    side2Inputs: side2,
    overlappingInputs: overlapping,
    disjoint: side1.length > 0 && side2.length > 0 && overlapping.length === 0,
    side1Elements: [...input.side1Elements],
    side2Elements: [...input.side2Elements],
  };
}

/**
 * Immune-system Audit-of-Auditing: verifies structural completeness of the
 * decomposition/recomposition tree, zero-contamination isolation between Side 1
 * and Side 2, and canary detection before marking a run `proved`.
 */
export function runAuditOfAuditing(
  state: GoldStandardRunState,
  input: {
    readonly isolation?: IsolationAttestation | undefined;
    readonly canary?: CanaryCheck | undefined;
    readonly now: IsoDateTime;
  },
): { readonly state: GoldStandardRunState; readonly report: MetaAuditReport } {
  const isolation = input.isolation ?? state.isolation;
  const canary = input.canary ?? state.canary;
  const cells = Object.values(state.cells);
  const violations: Array<string> = [];

  let verifiedCells = 0;
  let maxDepthReached = 0;

  for (const cell of cells) {
    if (cell.depth > maxDepthReached) {
      maxDepthReached = cell.depth;
    }
    if (cell.status === "verified" && cell.decision?._tag === "Agreed") {
      verifiedCells += 1;
    } else {
      violations.push(`Cell ${cell.id} is not verified (status=${cell.status}).`);
    }
    if (cell.routes.length === 3) {
      const recheck = evaluateTriRouteDecision({
        predicateA: state.predicateA,
        predicateB: state.predicateB,
        compositePredicate: state.compositePredicate,
        routes: [cell.routes[0]!, cell.routes[1]!, cell.routes[2]!],
      });
      if (recheck._tag !== "Agreed") {
        violations.push(`Cell ${cell.id} failed tri-route re-verification (${recheck.reason}).`);
      }
    } else {
      violations.push(`Cell ${cell.id} is missing 3 recorded route votes.`);
    }
  }

  const root = state.cells[state.rootCellId];
  if (root === undefined || root.status !== "verified") {
    violations.push(`Root cell ${state.rootCellId} is not verified.`);
  }

  const isolationDisjoint = isolation?.disjoint === true;
  if (!isolationDisjoint) {
    violations.push(
      isolation === null
        ? "Missing Side-1 vs Side-2 zero-contamination isolation attestation."
        : `Side-1 and Side-2 shared inputs: ${isolation.overlappingInputs.join(", ") || "empty input set"}.`,
    );
  }

  if (canary !== null && !canary.passed) {
    violations.push(`Canary audit check failed: ${canary.description}`);
  }

  const passed = violations.length === 0;
  const report: MetaAuditReport = {
    passed,
    totalCells: cells.length,
    verifiedCells,
    maxDepthReached,
    isolationDisjoint,
    canaryPassed: canary === null ? null : canary.passed,
    violations,
    auditedAt: input.now,
  };

  return {
    report,
    state: {
      ...state,
      phase: passed ? "proved" : "meta_auditing",
      isolation,
      canary,
      metaAudit: report,
      updatedAt: input.now,
    },
  };
}
