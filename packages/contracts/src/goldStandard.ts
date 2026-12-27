import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/**
 * Chemical hierarchy for Gold Standard Mode: Google's periodic-table tiers
 * (H -> He -> C -> Ne) paired with cross-family catalysts (Fable / Opus) so
 * single-family blind spots cannot pass unchallenged.
 */
export const ChemicalElement = Schema.Literals(["H", "He", "C", "Ne", "Fable", "Opus"]);
export type ChemicalElement = typeof ChemicalElement.Type;

export const GoldStandardPhase = Schema.Literals([
  "understanding",
  "decomposing",
  "executing",
  "auditing",
  "recomposing",
  "meta_auditing",
  "proved",
]);
export type GoldStandardPhase = typeof GoldStandardPhase.Type;

export const DecisionRouteVote = Schema.Struct({
  routeId: TrimmedNonEmptyString,
  model: TrimmedNonEmptyString,
  constituentA: Schema.Boolean,
  constituentB: Schema.Boolean,
  composite: Schema.Boolean,
  evidence: TrimmedNonEmptyString,
  witnessThreadId: Schema.optional(ThreadId),
  recordedAt: Schema.optional(IsoDateTime),
});
export type DecisionRouteVote = typeof DecisionRouteVote.Type;

export const TriRouteDecisionInput = Schema.Struct({
  predicateA: TrimmedNonEmptyString,
  predicateB: TrimmedNonEmptyString,
  compositePredicate: TrimmedNonEmptyString,
  routes: Schema.Tuple([DecisionRouteVote, DecisionRouteVote, DecisionRouteVote]),
});
export type TriRouteDecisionInput = typeof TriRouteDecisionInput.Type;

export const MitosisReason = Schema.Literals([
  "duplicate_route_ids",
  "duplicate_witness_threads",
  "homomorphism_violation",
  "route_disagreement",
  "constituent_false",
]);
export type MitosisReason = typeof MitosisReason.Type;

export const TriRouteDecisionAgreed = Schema.TaggedStruct("Agreed", {
  unanimousA: Schema.Literal(true),
  unanimousB: Schema.Literal(true),
  unanimousComposite: Schema.Literal(true),
  homomorphismHolds: Schema.Literal(true),
  routeIds: Schema.Tuple([TrimmedNonEmptyString, TrimmedNonEmptyString, TrimmedNonEmptyString]),
});
export type TriRouteDecisionAgreed = typeof TriRouteDecisionAgreed.Type;

export const TriRouteDecisionMitosis = Schema.TaggedStruct("MitosisRequired", {
  reason: MitosisReason,
  failingRoutes: Schema.Array(TrimmedNonEmptyString),
  detail: TrimmedNonEmptyString,
});
export type TriRouteDecisionMitosis = typeof TriRouteDecisionMitosis.Type;

export const TriRouteDecisionVerdict = Schema.Union([
  TriRouteDecisionAgreed,
  TriRouteDecisionMitosis,
]);
export type TriRouteDecisionVerdict = typeof TriRouteDecisionVerdict.Type;

export const GoldStandardCellStatus = Schema.Literals(["pending", "mitosis", "verified"]);
export type GoldStandardCellStatus = typeof GoldStandardCellStatus.Type;

export const GoldStandardCell = Schema.Struct({
  id: TrimmedNonEmptyString,
  parentId: Schema.NullOr(TrimmedNonEmptyString),
  depth: NonNegativeInt,
  claim: TrimmedNonEmptyString,
  summary: Schema.String,
  status: GoldStandardCellStatus,
  decision: Schema.NullOr(TriRouteDecisionVerdict),
  routes: Schema.Array(DecisionRouteVote),
  childrenIds: Schema.Array(TrimmedNonEmptyString),
  evidencePaths: Schema.Array(TrimmedNonEmptyString),
});
export type GoldStandardCell = typeof GoldStandardCell.Type;

export const UnderstandingConsensus = Schema.Struct({
  scoutModels: Schema.Array(TrimmedNonEmptyString),
  questions: Schema.Array(TrimmedNonEmptyString),
  summary: TrimmedNonEmptyString,
  recordedAt: IsoDateTime,
});
export type UnderstandingConsensus = typeof UnderstandingConsensus.Type;

export const IsolationAttestation = Schema.Struct({
  side1Inputs: Schema.Array(TrimmedNonEmptyString),
  side2Inputs: Schema.Array(TrimmedNonEmptyString),
  overlappingInputs: Schema.Array(TrimmedNonEmptyString),
  disjoint: Schema.Boolean,
  side1Elements: Schema.Array(ChemicalElement),
  side2Elements: Schema.Array(ChemicalElement),
});
export type IsolationAttestation = typeof IsolationAttestation.Type;

export const CanaryCheck = Schema.Struct({
  description: TrimmedNonEmptyString,
  detectedBy: Schema.Array(TrimmedNonEmptyString),
  passed: Schema.Boolean,
});
export type CanaryCheck = typeof CanaryCheck.Type;

export const GoldStandardIdeaStatus = Schema.Literals(["pending", "verified", "handed_off"]);
export type GoldStandardIdeaStatus = typeof GoldStandardIdeaStatus.Type;

export const GoldStandardIdea = Schema.Struct({
  id: TrimmedNonEmptyString,
  quote: TrimmedNonEmptyString,
  sourceLink: Schema.optional(TrimmedNonEmptyString),
  cellId: Schema.optional(TrimmedNonEmptyString),
  ownerRef: Schema.optional(TrimmedNonEmptyString),
  status: GoldStandardIdeaStatus,
});
export type GoldStandardIdea = typeof GoldStandardIdea.Type;

export const GoldStandardReceipt = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  pathOrUri: TrimmedNonEmptyString,
  sha256: Schema.optional(TrimmedNonEmptyString),
  capturedAt: IsoDateTime,
  uploadedAt: IsoDateTime,
  maxLagSeconds: PositiveInt,
});
export type GoldStandardReceipt = typeof GoldStandardReceipt.Type;

export const MetaAuditReport = Schema.Struct({
  passed: Schema.Boolean,
  totalCells: NonNegativeInt,
  verifiedCells: NonNegativeInt,
  maxDepthReached: NonNegativeInt,
  isolationDisjoint: Schema.Boolean,
  understandingComplete: Schema.Boolean,
  crossFamilyVerified: Schema.Boolean,
  receiptsFresh: Schema.Boolean,
  canaryPassed: Schema.NullOr(Schema.Boolean),
  violations: Schema.Array(TrimmedNonEmptyString),
  auditedAt: IsoDateTime,
});
export type MetaAuditReport = typeof MetaAuditReport.Type;

export const GoldStandardRunState = Schema.Struct({
  runId: TrimmedNonEmptyString,
  threadId: ThreadId,
  rootCellId: TrimmedNonEmptyString,
  phase: GoldStandardPhase,
  predicateA: TrimmedNonEmptyString,
  predicateB: TrimmedNonEmptyString,
  compositePredicate: TrimmedNonEmptyString,
  maxDepth: PositiveInt,
  cells: Schema.Record(Schema.String, GoldStandardCell),
  ideas: Schema.optional(Schema.Array(GoldStandardIdea)),
  receipts: Schema.optional(Schema.Array(GoldStandardReceipt)),
  understanding: Schema.NullOr(UnderstandingConsensus),
  isolation: Schema.NullOr(IsolationAttestation),
  canary: Schema.NullOr(CanaryCheck),
  metaAudit: Schema.NullOr(MetaAuditReport),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type GoldStandardRunState = typeof GoldStandardRunState.Type;
