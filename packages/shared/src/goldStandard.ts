import type { IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  CanaryCheck,
  CellEvaluationAttempt,
  ChildThreadActivityCheck,
  ConsensusQuestion,
  DecisionNodeRollup,
  DecisionNodeScale,
  DecisionNodeVerdict,
  GoldStandardCell,
  GoldStandardFractalBudget,
  GoldStandardIdea,
  GoldStandardPhase,
  GoldStandardReceipt,
  GoldStandardRunState,
  GoldStandardRunSummary,
  GoldStandardSourceSnapshot,
  GoldStandardTier,
  GoldStandardVisibilityMode,
  IsolationCheck,
  MetaAuditorVerdict,
  MetaAuditReport,
  ScoutReport,
  TriRouteDecisionInput,
  TriRouteDecisionVerdict,
  UnderstandingReading,
} from "@t3tools/contracts/goldStandard";

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const;

function utf8Bytes(text: string): Uint8Array {
  const bytes: Array<number> = [];
  for (let i = 0; i < text.length; i += 1) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      }
    }
    if (cp < 0x80) {
      bytes.push(cp);
    } else if (cp < 0x800) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

/** Pure synchronous FIPS 180-4 SHA-256 hex digest (Node, Web, and Hermes compatible). */
export function sha256Hex(text: string): string {
  const input = utf8Bytes(text);
  const bitLen = input.length * 8;
  const paddedLen = Math.ceil((input.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(input);
  padded[input.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x1_0000_0000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, "0")).join("");
}

/** Stable sorted-key canonical JSON stringification for cryptographic digests and seals. */
export function canonicalJsonString(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonString(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJsonString(record[key])}`).join(",")}}`;
}

/** True 256-bit SHA-256 hex digest of canonical JSON (64 lowercase hex chars). */
export function canonicalSha256(value: unknown): string {
  return sha256Hex(canonicalJsonString(value));
}

export interface GoldStandardTierSpec {
  readonly tier: GoldStandardTier;
  readonly family: "google" | "anthropic";
  readonly atomicNumber: number | null;
  readonly role: string;
  readonly preferredModels: ReadonlyArray<string>;
}

/**
 * Orchestration ladder for Gold Standard Mode:
 * Google periodic tiers (H -> He -> C -> Ne) paired with Anthropic catalysts
 * (Fable / Opus) so single-family blind spots cannot pass unchallenged.
 * Live execution always resolves against `orchestrator_capabilities`.
 */
export const GOLD_STANDARD_TIER_LADDER: ReadonlyArray<GoldStandardTierSpec> = [
  {
    tier: "H",
    family: "google",
    atomicNumber: 1,
    role: "Fast parallel extraction, recording sweeps, blind twin cross-audits, immediate clarifying questions",
    preferredModels: ["gemini-4-hydrogen"],
  },
  {
    tier: "He",
    family: "google",
    atomicNumber: 2,
    role: "Low-latency decision gate for fast understanding-mode question consensus and rapid route checks",
    preferredModels: ["gemini-helium", "claude-haiku-5-5"],
  },
  {
    tier: "C",
    family: "google",
    atomicNumber: 6,
    role: "Structural backbone, schema/spec verification, and bottom-up recomposition review",
    preferredModels: ["gemini-4-carbon"],
  },
  {
    tier: "Ne",
    family: "google",
    atomicNumber: 10,
    role: "Deep independent verification, supervisor steering, and meta-audit adjudication",
    preferredModels: ["gemini-4-neon"],
  },
  {
    tier: "Fable",
    family: "anthropic",
    atomicNumber: null,
    role: "Cross-family adversarial reasoning and blind ledger verification",
    preferredModels: ["claude-fable-5-2"],
  },
  {
    tier: "Opus",
    family: "anthropic",
    atomicNumber: null,
    role: "Cross-family architecture, deep verification, and code review",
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
export const DEFAULT_MAX_RECEIPT_LAG_SECONDS = 300;

const DECISION_NODE_SCALE_RANK: Readonly<Record<DecisionNodeScale, number>> = {
  commit: 1,
  milestone: 2,
  plan: 3,
};

/**
 * Permutation-invariant calibrated noisy-AND matching anxiety/src/anxiety/node_eval.py
 * and anxiety/ts/anxietyBridge.ts. Used identically across commit -> milestone -> plan rollups.
 */
export function calibratedNoisyAnd(probs: ReadonlyArray<number>): number {
  if (probs.length === 0) return 1.0;
  const ordered = probs
    .map((p) => (Number.isFinite(p) ? Math.max(0.0, Math.min(1.0, p)) : 0.0))
    .sort((a, b) => b - a);
  let acc = ordered[0]!;
  for (let i = 1; i < ordered.length; i += 1) {
    const nxt = ordered[i]!;
    const lo = acc <= nxt ? acc : nxt;
    const hi = acc <= nxt ? nxt : acc;
    acc = lo * (0.85 + 0.15 * hi);
  }
  return Math.round(acc * 10000) / 10000;
}

/** Pure bottom-up rollup of child DecisionNodeVerdicts for parent scale composition. */
export function rollupDecisionNodeVerdicts(
  children: ReadonlyArray<DecisionNodeVerdict>,
): DecisionNodeRollup | null {
  if (children.length === 0) return null;
  const childIds: Array<string> = [];
  const childScales: Array<DecisionNodeScale> = [];
  const planProbs: Array<number> = [];
  const intentProbs: Array<number> = [];
  const defectFreeProbs: Array<number> = [];
  const compProbs: Array<number> = [];
  const blockedChildIds: Array<string> = [];
  const unprovedChildIds: Array<string> = [];
  const offlineChildIds: Array<string> = [];
  const activeHz: Array<string> = [];
  const manifestedHz: Array<string> = [];

  for (const ch of children) {
    childIds.push(ch.nodeId);
    if (!childScales.includes(ch.scale)) {
      childScales.push(ch.scale);
    }
    if (ch.verdict === "block") blockedChildIds.push(ch.nodeId);
    else if (ch.verdict === "unproved") unprovedChildIds.push(ch.nodeId);
    else if (ch.verdict === "offline") offlineChildIds.push(ch.nodeId);

    planProbs.push(ch.combined.planAlignmentProb);
    intentProbs.push(ch.combined.intentMatchProb);
    const rawFail = ch.questions.failureOccurred.maxProb;
    defectFreeProbs.push(
      Number.isFinite(rawFail) ? Math.max(0.0, Math.min(1.0, 1.0 - rawFail)) : 0.0,
    );
    compProbs.push(ch.combined.passProb);

    for (const h of ch.questions.failureModesPresent.activeHazards) {
      if (h.id.length > 0 && !activeHz.includes(h.id)) activeHz.push(h.id);
    }
    for (const h of ch.questions.failureOccurred.manifestedHazards) {
      if (h.id.length > 0 && !manifestedHz.includes(h.id)) manifestedHz.push(h.id);
    }
  }

  return {
    childCount: children.length,
    childIds,
    childScales,
    planAlignmentProb: calibratedNoisyAnd(planProbs),
    intentMatchProb: calibratedNoisyAnd(intentProbs),
    defectFreeProb: calibratedNoisyAnd(defectFreeProbs),
    compositeProb: calibratedNoisyAnd(compProbs),
    blockedChildIds,
    unprovedChildIds,
    offlineChildIds,
    propagatedActiveHazards: activeHz,
    propagatedManifestedHazards: manifestedHz,
  };
}

/**
 * Returns blocking or unproved node verdicts that have not been superseded by a newer
 * passing verdict at the same or higher scale (or by a subsequent passed meta-audit).
 */
export function findUnresolvedBlockingNodeVerdicts(
  run: Pick<GoldStandardRunState, "phase" | "metaAudit" | "nodeVerdicts">,
): ReadonlyArray<DecisionNodeVerdict> {
  const verdicts = run.nodeVerdicts ?? [];
  if (verdicts.length === 0) return [];
  const auditPassedAt =
    run.phase === "verified" && run.metaAudit?.passed === true ? run.metaAudit.auditedAt : null;
  const unresolved: Array<DecisionNodeVerdict> = [];
  for (let i = 0; i < verdicts.length; i += 1) {
    const current = verdicts[i]!;
    if (current.verdict !== "block" && current.verdict !== "unproved") continue;
    if (auditPassedAt !== null && auditPassedAt >= current.evaluatedAt) continue;
    const currentRank = DECISION_NODE_SCALE_RANK[current.scale];
    let superseded = false;
    for (let j = i + 1; j < verdicts.length; j += 1) {
      const later = verdicts[j]!;
      if (later.verdict === "pass" && DECISION_NODE_SCALE_RANK[later.scale] >= currentRank) {
        superseded = true;
        break;
      }
    }
    if (!superseded) {
      unresolved.push(current);
    }
  }
  return unresolved;
}

const BLOCKING_REASON_PLAIN_ENGLISH: ReadonlyArray<readonly [string, string]> = [
  ["intent_match_failed", "A change did not match its stated goal."],
  ["plan_alignment_failed", "A change drifted from the active plan."],
  ["hazard_manifested:", "A background check flagged a likely defect in this change."],
  ["failure_manifested", "A background check flagged a likely defect in this change."],
  [
    "novel_failure_manifested",
    "A background check flagged an unexpected failure risk in this change.",
  ],
  ["child_nodes_blocked:", "An earlier step was flagged and still needs to be resolved."],
  ["rollup_plan_alignment_below_threshold", "Recent steps drifted from the active plan."],
  ["rollup_intent_match_below_threshold", "Recent steps did not match their stated goals."],
  [
    "consistency_disagreement:",
    "Verification checks disagreed; split into smaller steps and re-check.",
  ],
  [
    "child_nodes_unproved:",
    "An earlier step could not be verified; split into smaller steps and re-check.",
  ],
  ["decisions_api_offline:", "Verification service was temporarily unreachable."],
];

function translateBlockingReasonCode(reason: string): string | null {
  const trimmed = reason.trim();
  if (trimmed.length === 0) return null;
  for (const [prefix, message] of BLOCKING_REASON_PLAIN_ENGLISH) {
    if (trimmed.startsWith(prefix)) return message;
  }
  return null;
}

/** Plain-English summary reason for a blocking/unproved DecisionNodeVerdict. */
export function formatBlockingNodeReason(verdict: DecisionNodeVerdict): string {
  const userNotice = verdict.userNotice?.trim();
  if (userNotice && userNotice.length > 0) return userNotice;
  for (const reason of verdict.blockingReasons) {
    const translated = translateBlockingReasonCode(reason);
    if (translated !== null) return translated;
  }
  return verdict.verdict === "unproved"
    ? "Verification checks disagreed; split into smaller steps and re-check."
    : "A background check flagged a mismatch or risk in this change.";
}

/** Appends or replaces a DecisionNodeVerdict by nodeId (latest evaluation moves to the end). */
export function recordDecisionNodeVerdict(
  state: GoldStandardRunState,
  verdict: DecisionNodeVerdict,
  now: IsoDateTime,
): GoldStandardRunState {
  const prior = state.nodeVerdicts ?? [];
  const nextVerdicts = [...prior.filter((entry) => entry.nodeId !== verdict.nodeId), verdict];
  const isBlocking = verdict.verdict === "block" || verdict.verdict === "unproved";
  const nextPhase = isBlocking ? downgradeVerifiedPhase(state.phase) : state.phase;
  return {
    ...state,
    phase: nextPhase,
    metaAudit: isBlocking && state.phase === "verified" ? null : state.metaAudit,
    nodeVerdicts: nextVerdicts,
    updatedAt: now,
  };
}

export function inferModelFamily(modelId: string): "google" | "anthropic" | "openai" | "other" {
  const lower = modelId.trim().toLowerCase();
  if (lower.includes("gemini") || lower.includes("helium") || lower.includes("hydrogen")) {
    return "google";
  }
  if (
    lower.includes("claude") ||
    lower.includes("fable") ||
    lower.includes("opus") ||
    lower.includes("sonnet") ||
    lower.includes("haiku")
  ) {
    return "anthropic";
  }
  if (
    lower.includes("gpt") ||
    lower.includes("codex") ||
    lower.startsWith("o1") ||
    lower.startsWith("o3")
  ) {
    return "openai";
  }
  return "other";
}

export function inferGoldStandardTier(modelId: string): GoldStandardTier | null {
  const lower = modelId.trim().toLowerCase();
  if (lower.includes("hydrogen")) return "H";
  if (lower.includes("helium") || lower.includes("haiku")) return "He";
  if (lower.includes("carbon")) return "C";
  if (lower.includes("neon")) return "Ne";
  if (lower.includes("fable")) return "Fable";
  if (lower.includes("opus")) return "Opus";
  return null;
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
}): GoldStandardFractalBudget {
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
  const recommendedTiers: ReadonlyArray<GoldStandardTier> =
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
    recommendedTiers,
  };
}

export type GoldStandardMutationError =
  | { readonly _tag: "UnderstandingRequired" }
  | { readonly _tag: "OpenQuestionsPending"; readonly questions: ReadonlyArray<string> }
  | { readonly _tag: "CellNotFound"; readonly cellId: string }
  | { readonly _tag: "EmptySummary"; readonly cellId: string }
  | { readonly _tag: "CellAlreadyVerified"; readonly cellId: string }
  | { readonly _tag: "CellRequiresDecomposition"; readonly cellId: string }
  | { readonly _tag: "CellHasChildren"; readonly cellId: string }
  | { readonly _tag: "MaxDepthExceeded"; readonly cellId: string; readonly maxDepth: number }
  | { readonly _tag: "InsufficientSplit"; readonly cellId: string; readonly childCount: number }
  | {
      readonly _tag: "TrivialDecomposition";
      readonly cellId: string;
      readonly detail: string;
    }
  | { readonly _tag: "DuplicateChildId"; readonly cellId: string; readonly duplicateId: string }
  | {
      readonly _tag: "UncoveredParentIdeas";
      readonly cellId: string;
      readonly missingIdeaIds: ReadonlyArray<string>;
    }
  | { readonly _tag: "InsufficientScouts"; readonly scoutCount: number }
  | {
      readonly _tag: "ChildrenNotVerified";
      readonly cellId: string;
      readonly unverifiedChildren: ReadonlyArray<string>;
    }
  | { readonly _tag: "NoChildrenToRecompose"; readonly cellId: string }
  | { readonly _tag: "DuplicateReceiptId"; readonly receiptId: string }
  | { readonly _tag: "DuplicateCandidateSummary"; readonly cellId: string }
  | { readonly _tag: "RecomposeRequiresDecomposition"; readonly cellId: string };

export type GoldStandardResult<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: GoldStandardMutationError };

/**
 * Enforces distinct routeIds, distinct witness threads, cross-family routes,
 * blind composite P evaluation, passing calibration on every route,
 * P === (A && B) consistency, and unanimous agreement across all three routes.
 */
export function evaluateTriRouteDecision(input: TriRouteDecisionInput): TriRouteDecisionVerdict {
  const [r1, r2, r3] = input.routes;
  const routeIds = [r1.routeId, r2.routeId, r3.routeId] as const;

  const unresponsiveRoutes = input.routes
    .filter((route) => !route.responded)
    .map((route) => route.routeId);
  if (unresponsiveRoutes.length > 0) {
    return {
      _tag: "MitosisRequired",
      reason: "judge_no_response",
      failingRoutes: unresponsiveRoutes,
      detail: `Judge route(s) did not return a valid structured verdict: ${unresponsiveRoutes.join(", ")}.`,
    };
  }

  if (new Set(routeIds).size !== 3) {
    return {
      _tag: "MitosisRequired",
      reason: "duplicate_route_ids",
      failingRoutes: [...routeIds],
      detail: "All three decision routes must carry distinct routeId values.",
    };
  }

  const witnessIds = input.routes.map((route) => route.witnessThreadId);
  if (new Set(witnessIds).size !== 3) {
    return {
      _tag: "MitosisRequired",
      reason: "duplicate_witness_threads",
      failingRoutes: [...routeIds],
      detail: "Each decision route must be witnessed by a distinct T3 child thread.",
    };
  }

  const compositeWitnessIds = input.routes
    .map((route) => route.compositeWitnessThreadId)
    .filter((id): id is ThreadId => id !== undefined);
  if (
    compositeWitnessIds.length > 0 &&
    (new Set(compositeWitnessIds).size !== compositeWitnessIds.length ||
      compositeWitnessIds.some((id) => witnessIds.includes(id)))
  ) {
    return {
      _tag: "MitosisRequired",
      reason: "duplicate_witness_threads",
      failingRoutes: [...routeIds],
      detail: "Blind composite judgment threads must be distinct from constituent judge threads.",
    };
  }

  const families = new Set(
    input.routes
      .map((route) => inferModelFamily(route.model))
      .filter((family) => family !== "other"),
  );
  if (families.size < 2) {
    return {
      _tag: "MitosisRequired",
      reason: "single_family_routes",
      failingRoutes: [...routeIds],
      detail: "Tri-route verification requires at least two distinct model families.",
    };
  }

  const nonBlindRoutes = input.routes
    .filter((route) => !route.compositeAskedBlind)
    .map((route) => route.routeId);
  if (nonBlindRoutes.length > 0) {
    return {
      _tag: "MitosisRequired",
      reason: "composite_not_blind",
      failingRoutes: nonBlindRoutes,
      detail: `Composite predicate P must be evaluated blind to A and B on route(s): ${nonBlindRoutes.join(", ")}.`,
    };
  }

  const uncalibratedRoutes = input.routes
    .filter((route) => !route.calibrationPassed)
    .map((route) => route.routeId);
  if (uncalibratedRoutes.length > 0) {
    return {
      _tag: "MitosisRequired",
      reason: "calibration_failed",
      failingRoutes: uncalibratedRoutes,
      detail: `Calibration check failed on route(s): ${uncalibratedRoutes.join(", ")}; judge verdict disqualified.`,
    };
  }

  const consistencyViolations = input.routes
    .filter((route) => route.composite !== (route.constituentA && route.constituentB))
    .map((route) => route.routeId);
  if (consistencyViolations.length > 0) {
    return {
      _tag: "MitosisRequired",
      reason: "composite_mismatch",
      failingRoutes: consistencyViolations,
      detail: `Blind composite P disagreed with (A && B) on route(s): ${consistencyViolations.join(", ")}.`,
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
    compositeConsistent: true,
    routeIds: [r1.routeId, r2.routeId, r3.routeId],
  };
}

export function createGoldStandardRun(input: {
  readonly runId: string;
  readonly threadId: ThreadId;
  readonly rootClaim: string;
  readonly rootSummary?: string | undefined;
  readonly maxDepth?: number | null | undefined;
  readonly source?: GoldStandardSourceSnapshot | null | undefined;
  readonly ideas?: ReadonlyArray<GoldStandardIdea> | undefined;
  readonly windowMinutes?: number | undefined;
  readonly visibility?: GoldStandardVisibilityMode | undefined;
  readonly now: IsoDateTime;
}): GoldStandardRunState {
  const rootCellId = "cell:root";
  const ideas = [...(input.ideas ?? [])];
  const rootCell: GoldStandardCell = {
    id: rootCellId,
    parentId: null,
    depth: 0,
    claim: input.rootClaim,
    summary: input.rootSummary ?? "",
    status: "pending",
    decision: null,
    routes: [],
    history: [],
    childrenIds: [],
    coveredIdeaIds: ideas.map((idea) => idea.id),
    evidencePaths: [],
  };
  const fractalBudget = computeFractalBudget({
    uniqueIdeas: Math.max(ideas.length, input.source?.messages.length ?? 1),
    windowMinutes: input.windowMinutes ?? 10,
  });
  return {
    runId: input.runId,
    threadId: input.threadId,
    rootCellId,
    phase: "understanding",
    predicateA: DEFAULT_GOLD_STANDARD_PREDICATE_A,
    predicateB: DEFAULT_GOLD_STANDARD_PREDICATE_B,
    compositePredicate: DEFAULT_GOLD_STANDARD_COMPOSITE,
    maxDepth:
      input.maxDepth === undefined || input.maxDepth === null ? null : Math.max(1, input.maxDepth),
    source: input.source ?? null,
    fractalBudget,
    cells: { [rootCellId]: rootCell },
    ideas,
    receipts: [],
    readings: [],
    understanding: null,
    openQuestions: [],
    openQuestionsSourceDigest: null,
    isolation: null,
    canary: null,
    metaAuditor: null,
    metaAudit: null,
    metaAuditHistory: [],
    lastFailedAuditTargetDigest: null,
    visibility: input.visibility ?? "invisible",
    nodeVerdicts: [],
    createdAt: input.now,
    updatedAt: input.now,
  };
}

function downgradeVerifiedPhase(phase: GoldStandardPhase): GoldStandardPhase {
  return phase === "verified" ? "auditing" : phase;
}

/** Deterministic SHA-256 digest of a parent cell's verified children used to block recompose re-rolls. */
export function computeChildrenDigest(
  state: GoldStandardRunState,
  parent: GoldStandardCell,
): string {
  return canonicalSha256(
    parent.childrenIds.map((id) => {
      const child = state.cells[id];
      return {
        id,
        status: child?.status ?? "missing",
        summary: child?.summary ?? "",
        attempts: child?.history.length ?? 0,
      };
    }),
  );
}

/**
 * Deterministic SHA-256 digest of the audited work product (cells + external artifacts + source).
 * Intentionally excludes readingsCount so calling `understand` cannot re-roll a failed meta-audit (F7a).
 */
export function computeAuditTargetDigest(state: GoldStandardRunState): string {
  return canonicalSha256({
    sourceDigest: state.source?.sourceDigest ?? null,
    externalReceiptDigests: state.receipts
      .filter((r) => r.eventKind === "external" && !r.label.startsWith("anxiety:"))
      .map((r) => r.digest)
      .sort(),
    ideas: state.ideas,
    cells: Object.values(state.cells)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((cell) => ({
        id: cell.id,
        status: cell.status,
        summary: cell.summary,
        childrenIds: cell.childrenIds,
        evidencePaths: cell.evidencePaths,
        attempts: cell.history.length,
        evaluatedSourceDigest: cell.evaluatedSourceDigest ?? null,
      })),
  });
}

/**
 * Re-opens previously verified cells when new human words arrive after verification
 * and clears previous open questions answered by the new human message so the thread never deadlocks (F3/F12).
 */
export function reopenCellsForSourceChange(
  state: GoldStandardRunState,
  newSource: GoldStandardSourceSnapshot,
  now: IsoDateTime,
): GoldStandardRunState {
  const nextCells: Record<string, GoldStandardCell> = {};
  let reopenedAny = false;
  for (const [id, cell] of Object.entries(state.cells)) {
    if (cell.status === "verified" && cell.evaluatedSourceDigest !== newSource.sourceDigest) {
      reopenedAny = true;
      nextCells[id] = {
        ...cell,
        status: "pending",
        decision: null,
        routes: [],
      };
    } else {
      nextCells[id] = cell;
    }
  }
  return {
    ...state,
    source: newSource,
    cells: nextCells,
    openQuestions: [],
    openQuestionsSourceDigest: null,
    phase: reopenedAny || state.phase === "verified" ? "executing" : state.phase,
    metaAudit: null,
    lastFailedAuditTargetDigest: null,
    updatedAt: now,
  };
}

function normalizeQuestionKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Distills fast consensus questions across >= 2 independent scout reports,
 * preserves reading history, and diffs reading #N against reading #(N-1).
 */
export function recordUnderstandingReading(
  state: GoldStandardRunState,
  input: {
    readonly scoutReports: ReadonlyArray<ScoutReport>;
    readonly summary?: string | undefined;
    readonly now: IsoDateTime;
  },
): GoldStandardResult<{
  readonly state: GoldStandardRunState;
  readonly reading: UnderstandingReading;
}> {
  if (input.scoutReports.length < 2) {
    return {
      ok: false,
      error: { _tag: "InsufficientScouts", scoutCount: input.scoutReports.length },
    };
  }

  const buckets = new Map<
    string,
    {
      question: string;
      why: string;
      defaultAction?: string | undefined;
      scouts: Set<string>;
    }
  >();

  for (const report of input.scoutReports) {
    for (const q of report.questions) {
      const key = normalizeQuestionKey(q.question);
      if (key.length === 0) continue;
      const existing = buckets.get(key);
      if (existing) {
        existing.scouts.add(report.scoutId);
      } else {
        buckets.set(key, {
          question: q.question.trim(),
          why: q.why.trim(),
          defaultAction: q.defaultAction?.trim(),
          scouts: new Set([report.scoutId]),
        });
      }
    }
  }

  const sorted = [...buckets.values()].sort((a, b) => b.scouts.size - a.scouts.size);
  const majority = sorted.filter((entry) => entry.scouts.size >= 2);
  const chosen = (majority.length > 0 ? majority : sorted).slice(0, 4);

  const freshConsensusQuestions: Array<ConsensusQuestion> = chosen.map((entry) => ({
    question: entry.question,
    agreedByScouts: [...entry.scouts],
    why: entry.why,
    ...(entry.defaultAction ? { defaultAction: entry.defaultAction } : {}),
  }));

  // F12: Re-rolling scouts on the SAME sourceDigest can NEVER drop open questions until the user replies!
  const currentSourceDigest = state.source?.sourceDigest ?? null;
  const priorOpen = state.openQuestions ?? [];
  const sameSourceAsPriorOpen =
    priorOpen.length > 0 &&
    state.openQuestionsSourceDigest !== undefined &&
    state.openQuestionsSourceDigest === currentSourceDigest;

  const mergedQuestionsMap = new Map<string, ConsensusQuestion>();
  if (sameSourceAsPriorOpen) {
    for (const q of priorOpen) {
      mergedQuestionsMap.set(normalizeQuestionKey(q.question), q);
    }
  }
  for (const q of freshConsensusQuestions) {
    const key = normalizeQuestionKey(q.question);
    if (!mergedQuestionsMap.has(key)) {
      mergedQuestionsMap.set(key, q);
    }
  }
  const consensusQuestions: Array<ConsensusQuestion> = [...mergedQuestionsMap.values()].slice(0, 4);

  const elapsedMs = input.scoutReports.reduce((max, report) => Math.max(max, report.elapsedMs), 0);
  const previous = state.readings[state.readings.length - 1] ?? null;
  const readingIndex = state.readings.length + 1;
  const summary =
    input.summary?.trim() ||
    input.scoutReports.map((report) => `${report.scoutId}: ${report.understood}`).join(" | ");

  let diffFromPrevious: string | null = null;
  if (previous !== null) {
    const prevKeys = new Set(
      previous.consensusQuestions.map((q) => normalizeQuestionKey(q.question)),
    );
    const nextKeys = new Set(consensusQuestions.map((q) => normalizeQuestionKey(q.question)));
    const added = consensusQuestions
      .filter((q) => !prevKeys.has(normalizeQuestionKey(q.question)))
      .map((q) => q.question);
    const resolved = previous.consensusQuestions
      .filter((q) => !nextKeys.has(normalizeQuestionKey(q.question)))
      .map((q) => q.question);
    const summaryChanged = previous.summary.trim() !== summary.trim();
    const parts = [
      ...(added.length > 0 ? [`added questions: ${added.join("; ")}`] : []),
      ...(resolved.length > 0 ? [`dropped questions: ${resolved.join("; ")}`] : []),
      ...(summaryChanged ? ["updated synthesis after second reading"] : []),
    ];
    diffFromPrevious =
      parts.length > 0 ? parts.join(" | ") : "confirmed previous reading unchanged";
  }

  const reading: UnderstandingReading = {
    readingIndex,
    scoutReports: [...input.scoutReports],
    consensusQuestions,
    summary,
    diffFromPrevious,
    elapsedMs,
    recordedAt: input.now,
  };

  const nextPhase: GoldStandardPhase =
    consensusQuestions.length > 0
      ? "understanding"
      : state.phase === "understanding"
        ? "executing"
        : downgradeVerifiedPhase(state.phase);

  return {
    ok: true,
    value: {
      reading,
      state: {
        ...state,
        phase: nextPhase,
        readings: [...state.readings, reading],
        understanding: reading,
        openQuestions: consensusQuestions,
        openQuestionsSourceDigest: consensusQuestions.length > 0 ? currentSourceDigest : null,
        metaAudit: null,
        updatedAt: input.now,
      },
    },
  };
}

export function recordGoldStandardIdea(
  state: GoldStandardRunState,
  idea: GoldStandardIdea,
  now: IsoDateTime,
): GoldStandardRunState {
  const nextIdeas = state.ideas.some((entry) => entry.id === idea.id)
    ? state.ideas.map((entry) => (entry.id === idea.id ? idea : entry))
    : [...state.ideas, idea];
  const root = state.cells[state.rootCellId];
  const nextCells =
    root && !root.coveredIdeaIds.includes(idea.id)
      ? {
          ...state.cells,
          [state.rootCellId]: {
            ...root,
            coveredIdeaIds: [...root.coveredIdeaIds, idea.id],
          },
        }
      : state.cells;
  const fractalBudget = computeFractalBudget({
    uniqueIdeas: Math.max(nextIdeas.length, state.source?.messages.length ?? 1),
    windowMinutes: 10,
    branching: state.fractalBudget?.branching,
    depth: state.fractalBudget?.depth,
  });
  return {
    ...state,
    phase: downgradeVerifiedPhase(state.phase),
    cells: nextCells,
    ideas: nextIdeas,
    fractalBudget,
    metaAudit: null,
    updatedAt: now,
  };
}

export function recordGoldStandardReceipt(
  state: GoldStandardRunState,
  receipt: GoldStandardReceipt,
  now: IsoDateTime,
): GoldStandardResult<GoldStandardRunState> {
  if (state.receipts.some((entry) => entry.id === receipt.id)) {
    return {
      ok: false,
      error: { _tag: "DuplicateReceiptId", receiptId: receipt.id },
    };
  }
  return {
    ok: true,
    value: {
      ...state,
      phase: downgradeVerifiedPhase(state.phase),
      receipts: [...state.receipts, receipt],
      metaAudit: null,
      updatedAt: now,
    },
  };
}

function nextPhaseAfterCellEvaluation(
  cells: Readonly<Record<string, GoldStandardCell>>,
  verdict: TriRouteDecisionVerdict,
): GoldStandardPhase {
  if (verdict._tag === "MitosisRequired") {
    return "decomposing";
  }
  const allCells = Object.values(cells);
  if (allCells.every((cell) => cell.status === "verified")) {
    return "auditing";
  }
  const hasParentReadyToRecompose = allCells.some(
    (cell) =>
      cell.status !== "verified" &&
      cell.childrenIds.length > 0 &&
      cell.childrenIds.every((childId) => cells[childId]?.status === "verified"),
  );
  return hasParentReadyToRecompose ? "recomposing" : "executing";
}

/**
 * Write-ahead attempt seal persisted BEFORE spawning judges (F7c):
 * if the evaluation fiber is interrupted or killed mid-judge, disk already holds a
 * permanent mitosis attempt so direct retry is impossible without decomposing.
 */
export function beginCellEvaluationAttempt(
  state: GoldStandardRunState,
  input: {
    readonly cellId: string;
    readonly summary: string;
    readonly candidateSha256: string;
    readonly evidencePaths?: ReadonlyArray<string> | undefined;
    readonly lastRecomposeChildrenDigest?: string | undefined;
    readonly now: IsoDateTime;
  },
): GoldStandardResult<{
  readonly state: GoldStandardRunState;
  readonly attemptNumber: number;
}> {
  const existing = state.cells[input.cellId];
  if (existing === undefined) {
    return { ok: false, error: { _tag: "CellNotFound", cellId: input.cellId } };
  }
  const attemptNumber = existing.history.length + 1;
  const interruptedVerdict: TriRouteDecisionVerdict = {
    _tag: "MitosisRequired",
    reason: "evaluation_interrupted",
    failingRoutes: [],
    detail: "Evaluation was started and interrupted before all three routes completed.",
  };
  const attempt: CellEvaluationAttempt = {
    attemptNumber,
    summary: input.summary,
    candidateSha256: input.candidateSha256,
    verdict: interruptedVerdict,
    routes: [],
    recordedAt: input.now,
  };
  const nextCell: GoldStandardCell = {
    ...existing,
    summary: input.summary,
    status: "mitosis",
    decision: interruptedVerdict,
    routes: [],
    history: [...existing.history, attempt],
    evidencePaths:
      input.evidencePaths === undefined ? existing.evidencePaths : [...input.evidencePaths],
    ...(input.lastRecomposeChildrenDigest === undefined
      ? {}
      : { lastRecomposeChildrenDigest: input.lastRecomposeChildrenDigest }),
  };
  return {
    ok: true,
    value: {
      attemptNumber,
      state: {
        ...state,
        phase: "decomposing",
        cells: { ...state.cells, [input.cellId]: nextCell },
        metaAudit: null,
        updatedAt: input.now,
      },
    },
  };
}

/** Finalizes a write-ahead sealed attempt once all three judge routes have returned (F7c). */
export function finalizeCellEvaluationAttempt(
  state: GoldStandardRunState,
  input: {
    readonly cellId: string;
    readonly attemptNumber: number;
    readonly summary: string;
    readonly decisionInput: TriRouteDecisionInput;
    readonly evidencePaths?: ReadonlyArray<string> | undefined;
    readonly lastRecomposeChildrenDigest?: string | undefined;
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
  const candidateSha256 =
    input.decisionInput.routes[0]?.candidateSha256 ??
    canonicalSha256({ cellId: input.cellId, summary: input.summary });
  const completedAttempt: CellEvaluationAttempt = {
    attemptNumber: input.attemptNumber,
    summary: input.summary,
    candidateSha256,
    verdict,
    routes: [...input.decisionInput.routes],
    recordedAt: input.now,
  };
  const replacedHistory = existing.history.some((a) => a.attemptNumber === input.attemptNumber)
    ? existing.history.map((a) => (a.attemptNumber === input.attemptNumber ? completedAttempt : a))
    : [...existing.history, completedAttempt];
  const nextCell: GoldStandardCell = {
    ...existing,
    summary: input.summary,
    status: verdict._tag === "Agreed" ? "verified" : "mitosis",
    decision: verdict,
    routes: [...input.decisionInput.routes],
    history: replacedHistory,
    evidencePaths:
      input.evidencePaths === undefined ? existing.evidencePaths : [...input.evidencePaths],
    ...(state.source === null ? {} : { evaluatedSourceDigest: state.source.sourceDigest }),
    ...(input.lastRecomposeChildrenDigest === undefined
      ? {}
      : { lastRecomposeChildrenDigest: input.lastRecomposeChildrenDigest }),
  };
  const nextCells = { ...state.cells, [input.cellId]: nextCell };
  return {
    ok: true,
    value: {
      verdict,
      state: {
        ...state,
        phase: nextPhaseAfterCellEvaluation(nextCells, verdict),
        cells: nextCells,
        metaAudit: null,
        updatedAt: input.now,
      },
    },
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
  const candidateSha256 =
    input.decisionInput.routes[0]?.candidateSha256 ??
    canonicalSha256({ cellId: input.cellId, summary: input.summary });
  const attempt: CellEvaluationAttempt = {
    attemptNumber: existing.history.length + 1,
    summary: input.summary,
    candidateSha256,
    verdict,
    routes: [...input.decisionInput.routes],
    recordedAt: input.now,
  };
  const nextCell: GoldStandardCell = {
    ...existing,
    summary: input.summary,
    status: verdict._tag === "Agreed" ? "verified" : "mitosis",
    decision: verdict,
    routes: [...input.decisionInput.routes],
    history: [...existing.history, attempt],
    evidencePaths:
      input.evidencePaths === undefined ? existing.evidencePaths : [...input.evidencePaths],
    ...(state.source === null ? {} : { evaluatedSourceDigest: state.source.sourceDigest }),
  };
  const nextCells = { ...state.cells, [input.cellId]: nextCell };
  return {
    verdict,
    state: {
      ...state,
      phase: nextPhaseAfterCellEvaluation(nextCells, verdict),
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
  if (state.readings.length === 0) {
    return { ok: false, error: { _tag: "UnderstandingRequired" } };
  }
  const openQuestions = state.openQuestions ?? [];
  if (openQuestions.length > 0) {
    return {
      ok: false,
      error: {
        _tag: "OpenQuestionsPending",
        questions: openQuestions.map((q) => q.question),
      },
    };
  }
  const existing = state.cells[input.cellId];
  if (existing === undefined) {
    return { ok: false, error: { _tag: "CellNotFound", cellId: input.cellId } };
  }
  const trimmedSummary = input.summary.trim();
  if (trimmedSummary.length === 0) {
    return { ok: false, error: { _tag: "EmptySummary", cellId: input.cellId } };
  }
  if (existing.status === "verified") {
    return { ok: false, error: { _tag: "CellAlreadyVerified", cellId: input.cellId } };
  }
  if (existing.childrenIds.length > 0) {
    return { ok: false, error: { _tag: "CellHasChildren", cellId: input.cellId } };
  }
  if (existing.status === "mitosis") {
    return { ok: false, error: { _tag: "CellRequiresDecomposition", cellId: input.cellId } };
  }
  return {
    ok: true,
    value: applyCellEvaluation(state, existing, { ...input, summary: trimmedSummary }),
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
      readonly coveredIdeaIds?: ReadonlyArray<string> | undefined;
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
  if (state.maxDepth !== null && parent.depth >= state.maxDepth) {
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

  const normalizeClaimKey = (claim: string) => claim.toLowerCase().replace(/\s+/g, " ").trim();
  const parentClaimKey = normalizeClaimKey(parent.claim);
  const seenChildClaims = new Set<string>(
    parent.childrenIds.map((cid) => normalizeClaimKey(state.cells[cid]?.claim ?? "")),
  );
  const seenNewIds = new Set<string>();
  const resolvedChildren: Array<{
    readonly childId: string;
    readonly claim: string;
    readonly summary: string;
    readonly coveredIdeaIds: ReadonlyArray<string>;
  }> = [];

  for (const [index, child] of input.children.entries()) {
    const childId = child.id?.trim() || `${input.cellId}.${parent.childrenIds.length + index + 1}`;
    if (state.cells[childId] !== undefined || seenNewIds.has(childId)) {
      return {
        ok: false,
        error: { _tag: "DuplicateChildId", cellId: input.cellId, duplicateId: childId },
      };
    }
    const claimKey = normalizeClaimKey(child.claim);
    if (claimKey.length === 0) {
      return {
        ok: false,
        error: {
          _tag: "TrivialDecomposition",
          cellId: input.cellId,
          detail: "Child cell claim cannot be empty.",
        },
      };
    }
    if (claimKey === parentClaimKey) {
      return {
        ok: false,
        error: {
          _tag: "TrivialDecomposition",
          cellId: input.cellId,
          detail: `Child cell ${childId} duplicates parent claim; decompose into genuinely smaller sub-claims.`,
        },
      };
    }
    if (seenChildClaims.has(claimKey)) {
      return {
        ok: false,
        error: {
          _tag: "TrivialDecomposition",
          cellId: input.cellId,
          detail: `Child cell ${childId} duplicates another child's claim; each child must cover a distinct part.`,
        },
      };
    }
    seenChildClaims.add(claimKey);
    seenNewIds.add(childId);
    resolvedChildren.push({
      childId,
      claim: child.claim,
      summary: child.summary ?? "",
      coveredIdeaIds: [...(child.coveredIdeaIds ?? [])],
    });
  }

  if (parent.coveredIdeaIds.length > 0) {
    const anyChildDeclaresIdeas = resolvedChildren.some((c) => c.coveredIdeaIds.length > 0);
    if (anyChildDeclaresIdeas) {
      const coveredByChildren = new Set([
        ...parent.childrenIds.flatMap((cid) => state.cells[cid]?.coveredIdeaIds ?? []),
        ...resolvedChildren.flatMap((c) => c.coveredIdeaIds),
      ]);
      const missingIdeaIds = parent.coveredIdeaIds.filter((id) => !coveredByChildren.has(id));
      if (missingIdeaIds.length > 0) {
        return {
          ok: false,
          error: { _tag: "UncoveredParentIdeas", cellId: input.cellId, missingIdeaIds },
        };
      }
    }
  }

  const nextCells: Record<string, GoldStandardCell> = { ...state.cells };
  const childIds: Array<string> = [];
  for (const child of resolvedChildren) {
    childIds.push(child.childId);
    nextCells[child.childId] = {
      id: child.childId,
      parentId: input.cellId,
      depth: parent.depth + 1,
      claim: child.claim,
      summary: child.summary,
      status: "pending",
      decision: null,
      routes: [],
      history: [],
      childrenIds: [],
      coveredIdeaIds: child.coveredIdeaIds,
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
 * Bottom-up recomposition: synthesizes a parent cell ONLY once EVERY child cell
 * is verified, and subjects the synthesis to the same blind 3-route decision gate.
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
  const trimmedSummary = input.synthesizedSummary.trim();
  if (trimmedSummary.length === 0) {
    return { ok: false, error: { _tag: "EmptySummary", cellId: input.cellId } };
  }
  if (parent.status === "verified") {
    return { ok: false, error: { _tag: "CellAlreadyVerified", cellId: input.cellId } };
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
  const childrenDigest = computeChildrenDigest(state, parent);
  // T4b: A failed recompose cannot be re-rolled until new child decomposition/verification occurs.
  if (
    parent.status === "mitosis" &&
    parent.lastRecomposeChildrenDigest !== undefined &&
    parent.lastRecomposeChildrenDigest === childrenDigest
  ) {
    return {
      ok: false,
      error: { _tag: "RecomposeRequiresDecomposition", cellId: input.cellId },
    };
  }
  const candidateSha256 =
    input.decisionInput.routes[0]?.candidateSha256 ??
    canonicalSha256({
      cellId: input.cellId,
      synthesizedSummary: trimmedSummary,
      evidencePaths: input.evidencePaths ?? [],
    });
  if (
    parent.history.some(
      (attempt) =>
        attempt.verdict._tag === "MitosisRequired" &&
        (attempt.candidateSha256 === candidateSha256 || attempt.summary.trim() === trimmedSummary),
    )
  ) {
    return {
      ok: false,
      error: { _tag: "DuplicateCandidateSummary", cellId: input.cellId },
    };
  }
  const applied = applyCellEvaluation(state, parent, {
    cellId: input.cellId,
    summary: trimmedSummary,
    decisionInput: input.decisionInput,
    evidencePaths: input.evidencePaths,
    now: input.now,
  });
  const updatedParent = applied.state.cells[input.cellId]!;
  return {
    ok: true,
    value: {
      verdict: applied.verdict,
      state: {
        ...applied.state,
        cells: {
          ...applied.state.cells,
          [input.cellId]: {
            ...updatedParent,
            lastRecomposeChildrenDigest: childrenDigest,
          },
        },
      },
    },
  };
}

export function normalizeAuditPath(raw: string): string {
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

export function auditPathsOverlap(left: string, right: string): boolean {
  if (left === right) return true;
  if (left === "/" || right === "/") return left.startsWith("/") && right.startsWith("/");
  return left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

const GOOGLE_TIERS: ReadonlySet<GoldStandardTier> = new Set(["H", "He", "C", "Ne"]);
const ANTHROPIC_CATALYSTS: ReadonlySet<GoldStandardTier> = new Set(["Fable", "Opus"]);

/** Requires both periodic-table Google tiers and cross-family Anthropic catalysts. */
export function hasCrossFamilyTiers(tiers: ReadonlyArray<GoldStandardTier>): boolean {
  const hasGoogle = tiers.some((tier) => GOOGLE_TIERS.has(tier));
  const hasAnthropic = tiers.some((tier) => ANTHROPIC_CATALYSTS.has(tier));
  return hasGoogle && hasAnthropic;
}

/** Requires at least two distinct known model families (e.g. Anthropic+Google, Anthropic+OpenAI, Google+OpenAI). */
export function hasCrossFamilyModels(models: ReadonlyArray<string>): boolean {
  const families = new Set(models.map(inferModelFamily).filter((family) => family !== "other"));
  return families.size >= 2;
}

/** Derives a non-forgeable canary report directly from recorded route calibration checks. */
export function deriveCanaryFromRun(state: GoldStandardRunState): CanaryCheck | null {
  const cells = Object.values(state.cells);
  if (cells.length === 0) return null;
  const detectedBy = new Set<string>();
  let allPassed = true;
  let totalRoutes = 0;
  let testedDefect = false;

  for (const cell of cells) {
    if (cell.routes.length < 3) {
      allPassed = false;
      continue;
    }
    for (const route of cell.routes) {
      totalRoutes += 1;
      if (route.calibrationTestedDefect !== false) {
        testedDefect = true;
      }
      if (route.responded && route.calibrationPassed) {
        detectedBy.add(route.routeId);
      } else {
        allPassed = false;
      }
    }
  }
  if (totalRoutes === 0) return null;
  return {
    description:
      "Dynamic hidden-answer calibration (defective + valid controls) verified on live judge routes",
    detectedBy: [...detectedBy],
    passed: allPassed && testedDefect && detectedBy.size >= 3,
  };
}

/**
 * Checks Side 1 vs Side 2 path disjointness (including POSIX `..` normalization
 * and bidirectional directory containment) alongside real child-thread activity checks.
 */
export function verifyAuditIsolation(input: {
  readonly side1Inputs: ReadonlyArray<string>;
  readonly side2Inputs: ReadonlyArray<string>;
  readonly side1Tiers: ReadonlyArray<GoldStandardTier>;
  readonly side2Tiers: ReadonlyArray<GoldStandardTier>;
  readonly side1Models?: ReadonlyArray<string> | undefined;
  readonly side2Models?: ReadonlyArray<string> | undefined;
  readonly childSide1Paths?: ReadonlyArray<string> | undefined;
  readonly childSide2Paths?: ReadonlyArray<string> | undefined;
  readonly childChecks?: ReadonlyArray<ChildThreadActivityCheck> | undefined;
  readonly verifiedFromChildThreads?: boolean | undefined;
}): IsolationCheck {
  const side1 = input.side1Inputs.map(normalizeAuditPath).filter((p) => p.length > 0);
  const side2 = input.side2Inputs.map(normalizeAuditPath).filter((p) => p.length > 0);
  const childSide1 = (input.childSide1Paths ?? [])
    .map(normalizeAuditPath)
    .filter((p) => p.length > 0);
  const childSide2 = (input.childSide2Paths ?? [])
    .map(normalizeAuditPath)
    .filter((p) => p.length > 0);

  const declaredOverlap = side2.filter((s2) => side1.some((s1) => auditPathsOverlap(s1, s2)));
  const childOverlap = childSide2.filter((s2) =>
    childSide1.some((s1) => auditPathsOverlap(s1.toLowerCase(), s2.toLowerCase())),
  );
  const overlapping = [...new Set([...declaredOverlap, ...childOverlap])];

  const childChecks = [...(input.childChecks ?? [])];
  const allChildrenIsolated = childChecks.every(
    (check) => check.isolated && check.forbiddenHits.length === 0,
  );
  const verifiedFromChildThreads =
    input.verifiedFromChildThreads === true &&
    childChecks.length > 0 &&
    allChildrenIsolated &&
    childOverlap.length === 0;
  const hasRealEvidence = childChecks.length > 0 || (side1.length > 0 && side2.length > 0);
  return {
    side1Inputs: side1,
    side2Inputs: side2,
    overlappingInputs: overlapping,
    disjoint: hasRealEvidence && overlapping.length === 0 && allChildrenIsolated,
    side1Tiers: [...input.side1Tiers],
    side2Tiers: [...input.side2Tiers],
    ...(input.side1Models === undefined ? {} : { side1Models: [...input.side1Models] }),
    ...(input.side2Models === undefined ? {} : { side2Models: [...input.side2Models] }),
    verifiedFromChildThreads,
    childChecks,
  };
}

/**
 * Audit-of-Auditing: checks source capture, understanding scouts, blind
 * calibrated routes, child-thread isolation, receipts, ideas, and meta-auditor.
 */
export function runAuditOfAuditing(
  state: GoldStandardRunState,
  input: {
    readonly isolation?: IsolationCheck | undefined;
    readonly canary?: CanaryCheck | undefined;
    readonly metaAuditor?: MetaAuditorVerdict | undefined;
    readonly maxAllowedLagSeconds?: number | undefined;
    readonly now: IsoDateTime;
  },
): { readonly state: GoldStandardRunState; readonly report: MetaAuditReport } {
  const isolation = input.isolation ?? state.isolation;
  const canary = input.canary ?? state.canary ?? deriveCanaryFromRun(state);
  const metaAuditor = input.metaAuditor ?? state.metaAuditor;
  const maxAllowedLagSeconds = Math.max(
    1,
    input.maxAllowedLagSeconds ?? DEFAULT_MAX_RECEIPT_LAG_SECONDS,
  );
  const cells = Object.values(state.cells);
  const violations: Array<string> = [];

  // T1: Decision predicates are owned by T3 and cannot be swapped for trivial questions.
  if (
    state.predicateA !== DEFAULT_GOLD_STANDARD_PREDICATE_A ||
    state.predicateB !== DEFAULT_GOLD_STANDARD_PREDICATE_B ||
    state.compositePredicate !== DEFAULT_GOLD_STANDARD_COMPOSITE
  ) {
    violations.push(
      "Non-canonical decision predicates detected; Gold Standard predicates are owned by T3.",
    );
  }

  // T3: Real pinned source messages on this thread are required ground truth (never recording-only cherry-pick).
  const sourceCaptured = state.source !== null && state.source.messages.length > 0;
  if (!sourceCaptured) {
    violations.push(
      "Missing pinned source messages on this thread (Question B requires the user's or parent's own words).",
    );
  }
  for (const slice of state.source?.recordingSlices ?? []) {
    if (!slice.verifiedFromMirror || slice.lines.length === 0) {
      violations.push(
        `Recording slice ${slice.recordingId} was not loaded and verified from the Tandem mirror.`,
      );
    }
  }

  let verifiedCells = 0;
  let maxDepthReached = 0;
  let allRoutesBlindAndCalibrated = cells.length > 0;
  const routeWitnessThreads = new Set<ThreadId>();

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
    if (cell.summary.trim().length === 0) {
      violations.push(`Cell ${cell.id} has an empty summary.`);
    }
    if (cell.status === "verified" && cell.decision?._tag === "Agreed") {
      verifiedCells += 1;
      if (
        state.source !== null &&
        cell.evaluatedSourceDigest !== undefined &&
        cell.evaluatedSourceDigest !== state.source.sourceDigest
      ) {
        violations.push(
          `User source changed after cell ${cell.id} was verified; re-evaluate against the latest user words.`,
        );
      }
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
      for (const route of cell.routes) {
        routeWitnessThreads.add(route.witnessThreadId);
        if (route.compositeWitnessThreadId !== undefined) {
          routeWitnessThreads.add(route.compositeWitnessThreadId);
        }
        if (!route.responded || !route.compositeAskedBlind || !route.calibrationPassed) {
          allRoutesBlindAndCalibrated = false;
        }
      }
      const recheck = evaluateTriRouteDecision({
        predicateA: state.predicateA,
        predicateB: state.predicateB,
        compositePredicate: state.compositePredicate,
        routes: [cell.routes[0]!, cell.routes[1]!, cell.routes[2]!],
      });
      if (recheck._tag !== "Agreed") {
        allRoutesBlindAndCalibrated = false;
        violations.push(`Cell ${cell.id} failed tri-route re-verification (${recheck.reason}).`);
      }
    } else {
      allRoutesBlindAndCalibrated = false;
      violations.push(`Cell ${cell.id} is missing 3 recorded route votes.`);
    }
  }

  const root = state.cells[state.rootCellId];
  if (root === undefined || root.status !== "verified") {
    violations.push(`Root cell ${state.rootCellId} is not verified.`);
  }

  const understandingComplete =
    state.readings.length >= 1 &&
    state.readings.every((reading) => reading.scoutReports.length >= 2);
  if (!understandingComplete) {
    violations.push(
      "Fast understanding-mode consensus with at least 2 witnessed scouts is required before verification.",
    );
  }

  // F12: Any open clarifying question blocks verification until the user replies.
  const openQuestions = state.openQuestions ?? state.understanding?.consensusQuestions ?? [];
  if (openQuestions.length > 0) {
    violations.push(
      `Open clarifying question(s) await user reply before verification: ${openQuestions.map((q) => q.question).join("; ")}`,
    );
  }

  const isolationDisjoint = isolation?.disjoint === true;
  if (!isolationDisjoint) {
    violations.push(
      isolation === null
        ? "Missing Side-1 vs Side-2 isolation check."
        : `Side-1 and Side-2 isolation failed: ${isolation.overlappingInputs.join(", ") || "empty inputs or contaminated child thread"}.`,
    );
  }

  const isolationVerifiedFromThreads = isolation?.verifiedFromChildThreads === true;
  if (!isolationVerifiedFromThreads) {
    violations.push(
      "Isolation must be verified from actual child-thread tool/file activity, not self-reported strings alone.",
    );
  }

  const side1CrossFamily =
    isolation !== null &&
    (hasCrossFamilyModels(isolation.side1Models ?? []) ||
      hasCrossFamilyTiers(isolation.side1Tiers));
  const side2CrossFamily =
    isolation !== null &&
    (hasCrossFamilyModels(isolation.side2Models ?? []) ||
      hasCrossFamilyTiers(isolation.side2Tiers));
  const crossFamilyVerified = side1CrossFamily && side2CrossFamily;
  if (!crossFamilyVerified) {
    violations.push(
      "Both Side 1 and Side 2 require at least two distinct model families (e.g. Anthropic + Google or Anthropic + OpenAI).",
    );
  }

  const canaryPassed = canary !== null && canary.passed && canary.detectedBy.length >= 1;
  if (!canaryPassed) {
    violations.push(
      canary === null
        ? "Missing required calibration/canary audit check."
        : `Canary audit check failed or lacked detectors: ${canary.description}`,
    );
  }

  const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
  const receiptsCount = state.receipts.length;
  const externalReceipts = state.receipts.filter((r) => r.eventKind === "external");
  let receiptsFresh = receiptsCount > 0 && externalReceipts.length > 0;
  if (receiptsCount === 0) {
    violations.push(
      "At least one real-time server-stamped receipt is required before verification.",
    );
  }
  if (externalReceipts.length === 0) {
    violations.push(
      "At least one fresh on-disk external evidence receipt is required before verification.",
    );
  }
  for (const receipt of state.receipts) {
    const capturedMs = Date.parse(receipt.capturedAt);
    const recordedMs = Date.parse(receipt.recordedAt);
    const lagMs = recordedMs - capturedMs;
    const effectiveMaxLagSeconds = Math.min(receipt.maxLagSeconds, maxAllowedLagSeconds);
    if (
      !Number.isFinite(capturedMs) ||
      !Number.isFinite(recordedMs) ||
      lagMs < 0 ||
      lagMs > effectiveMaxLagSeconds * 1000
    ) {
      receiptsFresh = false;
      violations.push(
        `Receipt ${receipt.id} failed real-time freshness window (maxLagSeconds=${effectiveMaxLagSeconds}).`,
      );
    }
    if (receipt.eventKind === "external" && !SHA256_HEX_RE.test(receipt.digest)) {
      receiptsFresh = false;
      violations.push(`External receipt ${receipt.id} lacks a valid 64-hex SHA-256 digest.`);
    }
  }

  const normalizeQuoteForGrounding = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const pinnedSourceCorpus = normalizeQuoteForGrounding(
    [
      ...(state.source?.messages.map((m) => m.text) ?? []),
      ...(state.source?.recordingSlices.flatMap((s) => s.lines) ?? []),
    ].join(" "),
  );

  const CONCRETE_OWNER_REF = /^(?:#\d+|https?:\/\/\S+|t3-thread:\/\/\S+)$/i;
  const ideasTotal = state.ideas.length;
  let ideasHandled = 0;
  if (ideasTotal === 0) {
    violations.push(
      "At least one requirement/idea grounded in the pinned user source must be tracked before verification.",
    );
  }
  for (const idea of state.ideas) {
    const normalizedQuote = normalizeQuoteForGrounding(idea.quote);
    if (
      normalizedQuote.length < 3 ||
      pinnedSourceCorpus.length === 0 ||
      !pinnedSourceCorpus.includes(normalizedQuote)
    ) {
      violations.push(
        `Idea ${idea.id} quote is not grounded in the pinned user source: "${idea.quote}".`,
      );
      continue;
    }
    if (idea.status === "pending") {
      violations.push(`Captured idea ${idea.id} is still unhandled (status=pending).`);
    } else if (idea.status === "handed_off") {
      const ref = idea.ownerRef?.trim() ?? "";
      if (ref.length === 0 || !CONCRETE_OWNER_REF.test(ref)) {
        violations.push(
          `Handed-off idea ${idea.id} requires a concrete ownerRef (#issue, https://, or t3-thread:// link).`,
        );
      } else {
        ideasHandled += 1;
      }
    } else if (idea.status === "verified") {
      if (idea.cellId === undefined) {
        violations.push(`Verified idea ${idea.id} must reference a verified cellId.`);
      } else if (state.cells[idea.cellId]?.status !== "verified") {
        violations.push(`Idea ${idea.id} points to unverified cell ${idea.cellId}.`);
      } else {
        ideasHandled += 1;
      }
    }
  }

  const judgeModels = new Set<string>();
  for (const cell of cells) {
    for (const route of cell.routes) {
      judgeModels.add(route.model);
    }
  }
  const route1Model =
    root?.routes[0]?.model ?? cells.find((c) => c.routes.length > 0)?.routes[0]?.model;
  const route1Family = route1Model ? inferModelFamily(route1Model) : "other";
  const metaFamily = metaAuditor ? inferModelFamily(metaAuditor.model) : "other";
  // F9: Never skip family check on "other", and watcher must NEVER be one of the watched judges.
  const metaFamilyDistinct =
    metaAuditor !== null &&
    route1Family !== "other" &&
    metaFamily !== "other" &&
    metaFamily !== route1Family;
  const metaNotAJudge = metaAuditor !== null && !judgeModels.has(metaAuditor.model);

  const metaAuditorDistinct =
    metaAuditor !== null &&
    metaAuditor.witnessThreadId !== state.threadId &&
    !routeWitnessThreads.has(metaAuditor.witnessThreadId);
  const metaAuditorPassed =
    metaAuditor !== null &&
    metaAuditor.passed &&
    metaAuditorDistinct &&
    metaFamilyDistinct &&
    metaNotAJudge;
  if (!metaAuditorPassed) {
    violations.push(
      metaAuditor === null
        ? "Missing independent blind meta-auditor verdict."
        : !metaAuditorDistinct
          ? "Meta-auditor must run in a fresh child thread distinct from the parent and route judges."
          : !metaNotAJudge
            ? `Independent meta-auditor (${metaAuditor.model}) cannot be one of the watched judge models.`
            : !metaFamilyDistinct
              ? `Independent meta-auditor (${metaAuditor.model}) must belong to a known model family distinct from Route 1 (${route1Model}).`
              : `Independent meta-auditor rejected the run: ${metaAuditor.findings.join("; ") || "failed audit"}.`,
    );
  }

  const passed = violations.length === 0;
  const report: MetaAuditReport = {
    passed,
    sourceCaptured,
    totalCells: cells.length,
    verifiedCells,
    maxDepthReached,
    understandingComplete,
    readingCount: state.readings.length,
    allRoutesBlindAndCalibrated,
    isolationDisjoint,
    isolationVerifiedFromThreads,
    crossFamilyVerified,
    receiptsCount,
    receiptsFresh,
    ideasTotal,
    ideasHandled,
    canaryPassed,
    metaAuditorPassed,
    violations,
    auditedAt: input.now,
  };

  const auditTargetDigest = computeAuditTargetDigest(state);

  return {
    report,
    state: {
      ...state,
      phase: passed ? "verified" : "meta_auditing",
      isolation,
      canary,
      metaAuditor,
      metaAudit: report,
      metaAuditHistory: [...state.metaAuditHistory, report],
      lastFailedAuditTargetDigest: passed ? null : auditTargetDigest,
      updatedAt: input.now,
    },
  };
}

/** Projects a run state into the compact wire summary streamed to all T3 clients. */
export function summarizeGoldStandardRun(run: GoldStandardRunState): GoldStandardRunSummary {
  const cells = Object.values(run.cells);
  const root = run.cells[run.rootCellId];
  let verifiedCells = 0;
  let mitosisCells = 0;
  let maxDepthReached = 0;
  let totalAttempts = 0;
  for (const cell of cells) {
    if (cell.status === "verified") verifiedCells += 1;
    if (cell.status === "mitosis") mitosisCells += 1;
    if (cell.depth > maxDepthReached) maxDepthReached = cell.depth;
    totalAttempts += cell.history.length;
  }
  const ideasHandled = run.ideas.filter((idea) => idea.status !== "pending").length;
  const failedAuditCount = run.metaAuditHistory.filter((entry) => !entry.passed).length;
  const visibility: GoldStandardVisibilityMode = run.visibility ?? "standard";
  const invisible = visibility === "invisible";
  const verdicts = run.nodeVerdicts ?? [];
  const nodeRollup = rollupDecisionNodeVerdicts(verdicts);
  const unresolvedBlocking = findUnresolvedBlockingNodeVerdicts(run);
  const blockedNodeCount = unresolvedBlocking.filter((v) => v.verdict === "block").length;
  const unprovedNodeCount = unresolvedBlocking.filter((v) => v.verdict === "unproved").length;
  const latestBlocking = unresolvedBlocking.at(-1) ?? null;
  const blockingNodeReason =
    latestBlocking === null ? null : formatBlockingNodeReason(latestBlocking);
  return {
    runId: run.runId,
    threadId: run.threadId,
    phase: run.phase,
    verified:
      run.phase === "verified" && run.metaAudit?.passed === true && unresolvedBlocking.length === 0,
    rootClaim: root?.claim ?? "",
    rootSummary: root?.summary ?? "",
    totalCells: cells.length,
    verifiedCells,
    mitosisCells,
    maxDepthReached,
    totalAttempts,
    failedAuditCount,
    readingCount: run.readings.length,
    consensusQuestions: run.openQuestions ?? run.understanding?.consensusQuestions ?? [],
    ideasTotal: run.ideas.length,
    ideasHandled,
    receiptsCount: run.receipts.length,
    violations: run.metaAudit?.violations ?? [],
    visibility,
    invisible,
    blockingNodeReason,
    nodeRollup,
    evaluatedNodeCount: verdicts.length,
    blockedNodeCount,
    unprovedNodeCount,
    updatedAt: run.updatedAt,
  };
}
