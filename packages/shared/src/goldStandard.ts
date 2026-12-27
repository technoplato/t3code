import type { IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  CanaryCheck,
  ChemicalElement,
  GoldStandardCell,
  GoldStandardIdea,
  GoldStandardReceipt,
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

export const FIVE_WHYS_BRANCHING = 5;
export const FIVE_WHYS_DEPTH = 3;

export interface FractalBudget {
  readonly branching: number;
  readonly depth: number;
  readonly totalNodes: number;
  readonly leafCount: number;
  readonly informationDensityPerMinute: number;
  readonly recommendedElements: ReadonlyArray<ChemicalElement>;
}

/**
 * Exponential N-ary why-tree (default 5-ary, depth 3 => 1 + 5 + 25 + 125 = 156 nodes)
 * paired with biological density/buoyancy sizing: denser ideas pull heavier cross-family tiers.
 */
export function computeFractalBudget(input: {
  readonly uniqueIdeas: number;
  readonly windowMinutes: number;
  readonly branching?: number | undefined;
  readonly depth?: number | undefined;
}): FractalBudget {
  const branching = Math.max(1, Math.floor(input.branching ?? FIVE_WHYS_BRANCHING));
  const depth = Math.max(0, Math.floor(input.depth ?? FIVE_WHYS_DEPTH));
  let totalNodes = 0;
  let layer = 1;
  for (let level = 0; level <= depth; level += 1) {
    totalNodes += layer;
    layer *= branching;
  }
  const leafCount = branching ** depth;
  const minutes = Math.max(0.1, input.windowMinutes);
  const informationDensityPerMinute =
    Math.round((Math.max(0, input.uniqueIdeas) / minutes) * 100) / 100;
  const recommendedElements: ReadonlyArray<ChemicalElement> =
    informationDensityPerMinute >= 1.0
      ? ["H", "He", "C", "Ne", "Fable", "Opus"]
      : informationDensityPerMinute >= 0.4
        ? ["H", "He", "C", "Ne", "Fable"]
        : ["H", "He", "C", "Fable"];
  return {
    branching,
    depth,
    totalNodes,
    leafCount,
    informationDensityPerMinute,
    recommendedElements,
  };
}

export type GoldStandardMutationError =
  | { readonly _tag: "CellNotFound"; readonly cellId: string }
  | { readonly _tag: "CellAlreadyVerified"; readonly cellId: string }
  | { readonly _tag: "CellHasChildren"; readonly cellId: string }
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
 * Enforces distinct routes, distinct witness threads (when supplied), P === (A && B)
 * homomorphism, and unanimous true; any violation returns MitosisRequired.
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

  const witnessIds = input.routes
    .map((route) => route.witnessThreadId)
    .filter((id): id is ThreadId => id !== undefined);
  if (witnessIds.length > 0 && new Set(witnessIds).size !== witnessIds.length) {
    return {
      _tag: "MitosisRequired",
      reason: "duplicate_witness_threads",
      failingRoutes: [...routeIds],
      detail: "Each decision route must be witnessed by a distinct thread.",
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

export function recordGoldStandardIdea(
  state: GoldStandardRunState,
  idea: GoldStandardIdea,
  now: IsoDateTime,
): GoldStandardRunState {
  const existing = state.ideas ?? [];
  const nextIdeas = existing.some((entry) => entry.id === idea.id)
    ? existing.map((entry) => (entry.id === idea.id ? idea : entry))
    : [...existing, idea];
  return {
    ...state,
    ideas: nextIdeas,
    metaAudit: null,
    updatedAt: now,
  };
}

export function recordGoldStandardReceipt(
  state: GoldStandardRunState,
  receipt: GoldStandardReceipt,
  now: IsoDateTime,
): GoldStandardRunState {
  const existing = state.receipts ?? [];
  const nextReceipts = existing.some((entry) => entry.id === receipt.id)
    ? existing.map((entry) => (entry.id === receipt.id ? receipt : entry))
    : [...existing, receipt];
  return {
    ...state,
    receipts: nextReceipts,
    metaAudit: null,
    updatedAt: now,
  };
}

function applyCellEvaluation(
  state: GoldStandardRunState,
  existing: GoldStandardCell,
  input: {
    readonly cellId: string;
    readonly summary: string;
    readonly decisionInput: TriRouteDecisionInput;
    readonly evidencePaths?: ReadonlyArray<string> | undefined;
    readonly now: IsoDateTime;
  },
): {
  readonly state: GoldStandardRunState;
  readonly verdict: TriRouteDecisionVerdict;
} {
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
  if (existing.childrenIds.length > 0) {
    return { ok: false, error: { _tag: "CellHasChildren", cellId: input.cellId } };
  }
  return { ok: true, value: applyCellEvaluation(state, existing, input) };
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
  return {
    ok: true,
    value: applyCellEvaluation(state, parent, {
      cellId: input.cellId,
      summary: input.synthesizedSummary,
      decisionInput: input.decisionInput,
      evidencePaths: input.evidencePaths,
      now: input.now,
    }),
  };
}

function normalizeAuditPath(raw: string): string {
  const trimmed = raw.trim().replaceAll("\\", "/");
  if (trimmed.length === 0) return "";
  const absolute = trimmed.startsWith("/");
  const resolved: Array<string> = [];
  for (const part of trimmed.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (resolved.length > 0 && resolved[resolved.length - 1] !== "..") {
        resolved.pop();
      } else if (!absolute) {
        resolved.push("..");
      }
      continue;
    }
    resolved.push(part);
  }
  if (absolute) {
    return resolved.length === 0 ? "/" : `/${resolved.join("/")}`;
  }
  return resolved.join("/");
}

function pathsOverlap(left: string, right: string): boolean {
  if (left === right) return true;
  if (left === "/" || right === "/") return left.startsWith("/") && right.startsWith("/");
  return left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

const GOOGLE_CHEMICAL_ELEMENTS: ReadonlySet<ChemicalElement> = new Set(["H", "He", "C", "Ne"]);
const ANTHROPIC_CATALYST_ELEMENTS: ReadonlySet<ChemicalElement> = new Set(["Fable", "Opus"]);

/** Requires both periodic-table Google elements and cross-family Anthropic catalysts. */
export function hasCrossFamilyElements(elements: ReadonlyArray<ChemicalElement>): boolean {
  const hasGoogle = elements.some((element) => GOOGLE_CHEMICAL_ELEMENTS.has(element));
  const hasAnthropic = elements.some((element) => ANTHROPIC_CATALYST_ELEMENTS.has(element));
  return hasGoogle && hasAnthropic;
}

/**
 * Proves zero-contamination isolation between Audit Side 1 (raw recording /
 * user prompt truth) and Audit Side 2 (worker output / disk verification),
 * including POSIX `..` normalization and bidirectional directory containment.
 */
export function verifyAuditIsolation(input: {
  readonly side1Inputs: ReadonlyArray<string>;
  readonly side2Inputs: ReadonlyArray<string>;
  readonly side1Elements: ReadonlyArray<ChemicalElement>;
  readonly side2Elements: ReadonlyArray<ChemicalElement>;
}): IsolationAttestation {
  const side1 = input.side1Inputs.map(normalizeAuditPath).filter((p) => p.length > 0);
  const side2 = input.side2Inputs.map(normalizeAuditPath).filter((p) => p.length > 0);
  const overlapping = side2.filter((s2) => side1.some((s1) => pathsOverlap(s1, s2)));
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
 * decomposition/recomposition tree, fast understanding consensus, cross-family
 * zero-contamination isolation, mandatory canary, real-time receipts, and
 * zero lost ideas before marking a run `proved`.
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

  // Reachability walk from root prevents orphaned cells.
  const reachable = new Set<string>();
  const stack: Array<string> = [state.rootCellId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (reachable.has(id)) continue;
    const cell = state.cells[id];
    if (cell === undefined) continue;
    reachable.add(id);
    for (const childId of cell.childrenIds) {
      stack.push(childId);
    }
  }

  for (const cell of cells) {
    if (!reachable.has(cell.id)) {
      violations.push(`Cell ${cell.id} is orphaned and unreachable from root ${state.rootCellId}.`);
    }
    if (cell.depth > maxDepthReached) {
      maxDepthReached = cell.depth;
    }
    if (cell.status === "verified" && cell.decision?._tag === "Agreed") {
      verifiedCells += 1;
    } else {
      violations.push(`Cell ${cell.id} is not verified (status=${cell.status}).`);
    }
    for (const childId of cell.childrenIds) {
      const child = state.cells[childId];
      if (child === undefined) {
        violations.push(`Cell ${cell.id} references missing child ${childId}.`);
      } else {
        if (child.parentId !== cell.id) {
          violations.push(`Child ${childId} parentId mismatch (expected ${cell.id}).`);
        }
        if (child.status !== "verified") {
          violations.push(`Parent ${cell.id} has unverified child ${childId}.`);
        }
      }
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

  const understandingComplete =
    state.understanding !== null && state.understanding.scoutModels.length >= 2;
  if (!understandingComplete) {
    violations.push(
      "Fast understanding-mode consensus with at least 2 scout models is required before proof.",
    );
  }

  const isolationDisjoint = isolation?.disjoint === true;
  if (!isolationDisjoint) {
    violations.push(
      isolation === null
        ? "Missing Side-1 vs Side-2 zero-contamination isolation attestation."
        : `Side-1 and Side-2 shared inputs: ${isolation.overlappingInputs.join(", ") || "empty input set"}.`,
    );
  }

  const crossFamilyVerified =
    isolation !== null &&
    hasCrossFamilyElements(isolation.side1Elements) &&
    hasCrossFamilyElements(isolation.side2Elements);
  if (!crossFamilyVerified) {
    violations.push(
      "Both Side 1 and Side 2 require cross-family verification (Google periodic tier + Anthropic Fable/Opus).",
    );
  }

  const canaryPassed = canary !== null && canary.passed;
  if (!canaryPassed) {
    violations.push(
      canary === null
        ? "Missing required canary audit check."
        : `Canary audit check failed: ${canary.description}`,
    );
  }

  let receiptsFresh = true;
  for (const receipt of state.receipts ?? []) {
    const capturedMs = Date.parse(receipt.capturedAt);
    const uploadedMs = Date.parse(receipt.uploadedAt);
    const lagMs = uploadedMs - capturedMs;
    if (
      !Number.isFinite(capturedMs) ||
      !Number.isFinite(uploadedMs) ||
      lagMs < 0 ||
      lagMs > receipt.maxLagSeconds * 1000
    ) {
      receiptsFresh = false;
      violations.push(
        `Receipt ${receipt.id} failed real-time freshness window (maxLagSeconds=${receipt.maxLagSeconds}).`,
      );
    }
  }

  for (const idea of state.ideas ?? []) {
    if (idea.status === "pending") {
      violations.push(`Captured idea ${idea.id} is still unhandled (status=pending).`);
    } else if (idea.status === "verified" && idea.cellId !== undefined) {
      if (state.cells[idea.cellId]?.status !== "verified") {
        violations.push(`Idea ${idea.id} points to unverified cell ${idea.cellId}.`);
      }
    }
  }

  const passed = violations.length === 0;
  const report: MetaAuditReport = {
    passed,
    totalCells: cells.length,
    verifiedCells,
    maxDepthReached,
    isolationDisjoint,
    understandingComplete,
    crossFamilyVerified,
    receiptsFresh,
    canaryPassed,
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
