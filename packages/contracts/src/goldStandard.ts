import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/** Plain user-visible reason shown when a turn asks for gold-standard while the server switch is off. */
export const GOLD_STANDARD_DISABLED_NOTICE =
  "Gold Standard mode is off on this server; running this turn in default mode.";

/** Periodic-table Google tiers (H -> He -> C -> Ne). */
export const PeriodicTier = Schema.Literals(["H", "He", "C", "Ne"]);
export type PeriodicTier = typeof PeriodicTier.Type;

/** Cross-family Anthropic catalyst models paired against Google tiers. */
export const CatalystFamily = Schema.Literals(["Fable", "Opus"]);
export type CatalystFamily = typeof CatalystFamily.Type;

/** Combined orchestration tier identifier across Google and Anthropic families. */
export const GoldStandardTier = Schema.Literals(["H", "He", "C", "Ne", "Fable", "Opus"]);
export type GoldStandardTier = typeof GoldStandardTier.Type;

export const GoldStandardPhase = Schema.Literals([
  "understanding",
  "decomposing",
  "executing",
  "auditing",
  "recomposing",
  "meta_auditing",
  "verified",
]);
export type GoldStandardPhase = typeof GoldStandardPhase.Type;

/** Self-similar evaluation scale shared across commit -> milestone -> plan rollups. */
export const DecisionNodeScale = Schema.Literals(["commit", "milestone", "plan"]);
export type DecisionNodeScale = typeof DecisionNodeScale.Type;

/** Visibility mode for Gold Standard & DecisionNode evaluations (invisible by default). */
export const DecisionNodeVisibility = Schema.Literals(["invisible", "standard"]);
export type DecisionNodeVisibility = typeof DecisionNodeVisibility.Type;

export const GoldStandardVisibilityMode = DecisionNodeVisibility;
export type GoldStandardVisibilityMode = typeof GoldStandardVisibilityMode.Type;

export const DecisionNodeOutcome = Schema.Literals(["pass", "block", "unproved", "offline"]);
export type DecisionNodeOutcome = typeof DecisionNodeOutcome.Type;

export const DecisionNodeBackendMode = Schema.Literals([
  "decisions_api",
  "degraded_local_ydf",
  "empty_diff",
  "dry_run",
]);
export type DecisionNodeBackendMode = typeof DecisionNodeBackendMode.Type;

export const DecisionNodeHazardSource = Schema.Literals([
  "declared",
  "smell",
  "memory",
  "taxonomy",
  "child",
]);
export type DecisionNodeHazardSource = typeof DecisionNodeHazardSource.Type;

export const DecisionNodeGateAction = Schema.Literals([
  "proceed",
  "clarify",
  "add_check",
  "decompose",
  "block",
]);
export type DecisionNodeGateAction = typeof DecisionNodeGateAction.Type;

export const DecisionNodeHazardScore = Schema.Struct({
  id: Schema.String,
  taxonomyId: Schema.String,
  source: DecisionNodeHazardSource,
  title: Schema.String,
  possibleProb: Schema.Finite,
  happenedProb: Schema.Finite,
  active: Schema.Boolean,
  manifested: Schema.Boolean,
  blastRadius: Schema.Finite,
});
export type DecisionNodeHazardScore = typeof DecisionNodeHazardScore.Type;

export const DecisionNodeRollup = Schema.Struct({
  childCount: NonNegativeInt,
  childIds: Schema.Array(Schema.String),
  childScales: Schema.Array(DecisionNodeScale),
  planAlignmentProb: Schema.Finite,
  intentMatchProb: Schema.Finite,
  defectFreeProb: Schema.Finite,
  compositeProb: Schema.Finite,
  blockedChildIds: Schema.Array(Schema.String),
  unprovedChildIds: Schema.Array(Schema.String),
  offlineChildIds: Schema.Array(Schema.String),
  propagatedActiveHazards: Schema.Array(Schema.String),
  propagatedManifestedHazards: Schema.Array(Schema.String),
});
export type DecisionNodeRollup = typeof DecisionNodeRollup.Type;

export const DecisionNodeLocalForest = Schema.Struct({
  modelVersion: Schema.String,
  pMisinterpretation: Schema.Finite,
  expectedBlastRadius: Schema.Finite,
  recommendedGateAction: DecisionNodeGateAction,
  inferenceMs: Schema.Finite,
});
export type DecisionNodeLocalForest = typeof DecisionNodeLocalForest.Type;

export const DecisionNodeExternalArtifact = Schema.Struct({
  label: Schema.String,
  pathOrUri: Schema.String,
});
export type DecisionNodeExternalArtifact = typeof DecisionNodeExternalArtifact.Type;

/** Homogeneous zero-output-token gemini-decision-2 verdict across commit -> milestone -> plan. */
export const DecisionNodeVerdict = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  ok: Schema.Boolean,
  verdict: DecisionNodeOutcome,
  nodeId: Schema.String,
  parentNodeId: Schema.NullOr(Schema.String),
  scale: DecisionNodeScale,
  visibility: DecisionNodeVisibility,
  backendMode: DecisionNodeBackendMode,
  degradedLocal: Schema.Boolean,
  model: Schema.String,
  account: Schema.NullOr(Schema.String),
  elapsedMs: Schema.Finite,
  estUsd: Schema.Finite,
  totalInputTokens: NonNegativeInt,
  totalOutputTokens: NonNegativeInt,
  contextMode: Schema.String,
  filesEvaluated: Schema.Array(Schema.String),
  diffChars: NonNegativeInt,
  truncated: Schema.Boolean,
  questions: Schema.Struct({
    intentMatch: Schema.Struct({
      noul: Schema.Finite,
      confidence: Schema.NullOr(Schema.Finite),
      passed: Schema.Boolean,
    }),
    planAlignment: Schema.Struct({
      noul: Schema.Finite,
      confidence: Schema.NullOr(Schema.Finite),
      score: Schema.Finite,
      expectedScore: Schema.Finite,
      scoreConfidence: Schema.NullOr(Schema.Finite),
      minScore: Schema.Finite,
      passed: Schema.Boolean,
    }),
    failureModesPresent: Schema.Struct({
      activeHazards: Schema.Array(DecisionNodeHazardScore),
      novelRiskPossible: Schema.Finite,
      primaryRiskAxis: Schema.NullOr(Schema.String),
      candidateCount: NonNegativeInt,
    }),
    failureOccurred: Schema.Struct({
      manifestedHazards: Schema.Array(DecisionNodeHazardScore),
      anyManifested: Schema.Finite,
      novelManifested: Schema.Finite,
      maxProb: Schema.Finite,
      occurred: Schema.Boolean,
    }),
  }),
  consistency: Schema.Struct({
    passed: Schema.Boolean,
    laws: Schema.Struct({
      frechet_hoeffding: Schema.Boolean,
      contrapositive: Schema.Boolean,
      three_route_consensus: Schema.Boolean,
      unimodal_spread: Schema.Boolean,
    }),
    pPass: Schema.Finite,
    pC1: Schema.Finite,
    pC2: Schema.Finite,
    maxRouteSpread: Schema.Finite,
    scoreConfidence: Schema.Finite,
    failingLeg: Schema.NullOr(Schema.String),
  }),
  combined: Schema.Struct({
    planAlignmentProb: Schema.Finite,
    intentMatchProb: Schema.Finite,
    passProb: Schema.Finite,
    escalatedMitosis: Schema.Boolean,
  }),
  rollup: Schema.NullOr(DecisionNodeRollup),
  localForest: Schema.NullOr(DecisionNodeLocalForest),
  blockingReasons: Schema.Array(Schema.String),
  agentRemediation: Schema.NullOr(Schema.String),
  userNotice: Schema.NullOr(Schema.String),
  externalArtifacts: Schema.Array(DecisionNodeExternalArtifact),
  sha256: Schema.String,
  evaluatedAt: Schema.String,
});
export type DecisionNodeVerdict = typeof DecisionNodeVerdict.Type;

/** Ground-truth source message captured directly from the thread projection. */
export const GoldStandardSourceMessage = Schema.Struct({
  messageId: TrimmedNonEmptyString,
  role: Schema.Literal("user"),
  text: Schema.String,
  createdAt: IsoDateTime,
  sourceKind: Schema.optional(Schema.Literals(["human", "parent_delegation", "peer_captain"])),
});
export type GoldStandardSourceMessage = typeof GoldStandardSourceMessage.Type;

/** Caller reference requesting server-verified lines from Tandem's recording mirror. */
export const GoldStandardRecordingRef = Schema.Struct({
  recordingId: TrimmedNonEmptyString,
  lineStart: Schema.optional(NonNegativeInt),
  lineEnd: Schema.optional(NonNegativeInt),
});
export type GoldStandardRecordingRef = typeof GoldStandardRecordingRef.Type;

/** Server-verified Tandem recording slice loaded directly from the mirror on disk. */
export const GoldStandardRecordingSlice = Schema.Struct({
  recordingId: TrimmedNonEmptyString,
  lineStart: Schema.optional(NonNegativeInt),
  lineEnd: Schema.optional(NonNegativeInt),
  path: Schema.optional(TrimmedNonEmptyString),
  lines: Schema.Array(Schema.String),
  totalMichaelLines: Schema.optional(NonNegativeInt),
  verifiedFromMirror: Schema.Boolean,
  excerptDigest: TrimmedNonEmptyString,
});
export type GoldStandardRecordingSlice = typeof GoldStandardRecordingSlice.Type;

/** Caller-submitted file artifact pointer; T3 reads real OS mtime and SHA-256 bytes from disk. */
export const GoldStandardExternalArtifactInput = Schema.Struct({
  label: TrimmedNonEmptyString,
  pathOrUri: TrimmedNonEmptyString,
});
export type GoldStandardExternalArtifactInput = typeof GoldStandardExternalArtifactInput.Type;

/** Pinned source truth captured by T3 itself so Question B has real authority to compare against. */
export const GoldStandardSourceSnapshot = Schema.Struct({
  threadId: ThreadId,
  messages: Schema.Array(GoldStandardSourceMessage),
  recordingSlices: Schema.Array(GoldStandardRecordingSlice),
  sourceDigest: TrimmedNonEmptyString,
  capturedAt: IsoDateTime,
});
export type GoldStandardSourceSnapshot = typeof GoldStandardSourceSnapshot.Type;

export const ScoutQuestion = Schema.Struct({
  question: TrimmedNonEmptyString,
  why: TrimmedNonEmptyString,
  sourceRef: Schema.optional(TrimmedNonEmptyString),
  defaultAction: Schema.optional(TrimmedNonEmptyString),
});
export type ScoutQuestion = typeof ScoutQuestion.Type;

export const ScoutReport = Schema.Struct({
  scoutId: TrimmedNonEmptyString,
  model: TrimmedNonEmptyString,
  witnessThreadId: ThreadId,
  understood: TrimmedNonEmptyString,
  questions: Schema.Array(ScoutQuestion),
  startedAt: IsoDateTime,
  completedAt: IsoDateTime,
  elapsedMs: NonNegativeInt,
});
export type ScoutReport = typeof ScoutReport.Type;

export const ConsensusQuestion = Schema.Struct({
  question: TrimmedNonEmptyString,
  agreedByScouts: Schema.Array(TrimmedNonEmptyString),
  why: TrimmedNonEmptyString,
  defaultAction: Schema.optional(TrimmedNonEmptyString),
});
export type ConsensusQuestion = typeof ConsensusQuestion.Type;

/** Append-only understanding reading so second readings compare against earlier ones without loss. */
export const UnderstandingReading = Schema.Struct({
  readingIndex: PositiveInt,
  scoutReports: Schema.Array(ScoutReport),
  consensusQuestions: Schema.Array(ConsensusQuestion),
  summary: TrimmedNonEmptyString,
  diffFromPrevious: Schema.NullOr(TrimmedNonEmptyString),
  elapsedMs: NonNegativeInt,
  recordedAt: IsoDateTime,
});
export type UnderstandingReading = typeof UnderstandingReading.Type;

export const DecisionRouteVote = Schema.Struct({
  routeId: TrimmedNonEmptyString,
  model: TrimmedNonEmptyString,
  witnessThreadId: ThreadId,
  compositeWitnessThreadId: Schema.optional(ThreadId),
  responded: Schema.Boolean,
  constituentA: Schema.Boolean,
  constituentB: Schema.Boolean,
  composite: Schema.Boolean,
  compositeAskedBlind: Schema.Boolean,
  calibrationPassed: Schema.Boolean,
  calibrationTestedDefect: Schema.optional(Schema.Boolean),
  evidence: TrimmedNonEmptyString,
  candidateSha256: TrimmedNonEmptyString,
  recordedAt: IsoDateTime,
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
  "evaluation_interrupted",
  "judge_no_response",
  "judge_parse_error",
  "duplicate_route_ids",
  "duplicate_witness_threads",
  "single_family_routes",
  "composite_not_blind",
  "calibration_failed",
  "composite_mismatch",
  "route_disagreement",
  "constituent_false",
  "anxiety_gate_blocked",
]);
export type MitosisReason = typeof MitosisReason.Type;

export const TriRouteDecisionAgreed = Schema.TaggedStruct("Agreed", {
  unanimousA: Schema.Literal(true),
  unanimousB: Schema.Literal(true),
  unanimousComposite: Schema.Literal(true),
  compositeConsistent: Schema.Literal(true),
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

export const CellEvaluationAttempt = Schema.Struct({
  attemptNumber: PositiveInt,
  summary: TrimmedNonEmptyString,
  candidateSha256: TrimmedNonEmptyString,
  verdict: TriRouteDecisionVerdict,
  routes: Schema.Array(DecisionRouteVote),
  recordedAt: IsoDateTime,
});
export type CellEvaluationAttempt = typeof CellEvaluationAttempt.Type;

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
  history: Schema.Array(CellEvaluationAttempt),
  childrenIds: Schema.Array(TrimmedNonEmptyString),
  coveredIdeaIds: Schema.Array(TrimmedNonEmptyString),
  evidencePaths: Schema.Array(TrimmedNonEmptyString),
  evaluatedSourceDigest: Schema.optional(TrimmedNonEmptyString),
  lastRecomposeChildrenDigest: Schema.optional(TrimmedNonEmptyString),
});
export type GoldStandardCell = typeof GoldStandardCell.Type;

export const GoldStandardFractalBudget = Schema.Struct({
  branching: PositiveInt,
  depth: NonNegativeInt,
  totalNodes: PositiveInt,
  leafCount: PositiveInt,
  informationDensityPerMinute: Schema.Finite,
  recommendedTiers: Schema.Array(GoldStandardTier),
});
export type GoldStandardFractalBudget = typeof GoldStandardFractalBudget.Type;

export const ChildThreadActivityCheck = Schema.Struct({
  threadId: ThreadId,
  role: Schema.Literals(["scout", "route_composite", "route_constituents", "meta_auditor"]),
  model: TrimmedNonEmptyString,
  accessedPaths: Schema.Array(TrimmedNonEmptyString),
  forbiddenHits: Schema.Array(TrimmedNonEmptyString),
  isolated: Schema.Boolean,
});
export type ChildThreadActivityCheck = typeof ChildThreadActivityCheck.Type;

export const IsolationCheck = Schema.Struct({
  side1Inputs: Schema.Array(TrimmedNonEmptyString),
  side2Inputs: Schema.Array(TrimmedNonEmptyString),
  overlappingInputs: Schema.Array(TrimmedNonEmptyString),
  disjoint: Schema.Boolean,
  side1Tiers: Schema.Array(GoldStandardTier),
  side2Tiers: Schema.Array(GoldStandardTier),
  side1Models: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  side2Models: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  verifiedFromChildThreads: Schema.Boolean,
  childChecks: Schema.Array(ChildThreadActivityCheck),
});
export type IsolationCheck = typeof IsolationCheck.Type;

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
  eventKind: Schema.Literals([
    "init",
    "understand",
    "source_changed",
    "seal",
    "evaluate",
    "node_eval",
    "decompose",
    "recompose",
    "audit",
    "external",
  ]),
  label: TrimmedNonEmptyString,
  pathOrUri: TrimmedNonEmptyString,
  digest: TrimmedNonEmptyString,
  capturedAt: IsoDateTime,
  recordedAt: IsoDateTime,
  maxLagSeconds: PositiveInt,
});
export type GoldStandardReceipt = typeof GoldStandardReceipt.Type;

export const MetaAuditorVerdict = Schema.Struct({
  witnessThreadId: ThreadId,
  model: TrimmedNonEmptyString,
  passed: Schema.Boolean,
  findings: Schema.Array(TrimmedNonEmptyString),
  auditedAt: IsoDateTime,
});
export type MetaAuditorVerdict = typeof MetaAuditorVerdict.Type;

export const MetaAuditReport = Schema.Struct({
  passed: Schema.Boolean,
  sourceCaptured: Schema.Boolean,
  totalCells: NonNegativeInt,
  verifiedCells: NonNegativeInt,
  maxDepthReached: NonNegativeInt,
  understandingComplete: Schema.Boolean,
  readingCount: NonNegativeInt,
  allRoutesBlindAndCalibrated: Schema.Boolean,
  isolationDisjoint: Schema.Boolean,
  isolationVerifiedFromThreads: Schema.Boolean,
  crossFamilyVerified: Schema.Boolean,
  receiptsCount: NonNegativeInt,
  receiptsFresh: Schema.Boolean,
  ideasTotal: NonNegativeInt,
  ideasHandled: NonNegativeInt,
  canaryPassed: Schema.Boolean,
  metaAuditorPassed: Schema.Boolean,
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
  /** Null means unbounded recursive decomposition until routes agree. */
  maxDepth: Schema.NullOr(PositiveInt),
  source: Schema.NullOr(GoldStandardSourceSnapshot),
  fractalBudget: Schema.NullOr(GoldStandardFractalBudget),
  cells: Schema.Record(Schema.String, GoldStandardCell),
  ideas: Schema.Array(GoldStandardIdea),
  receipts: Schema.Array(GoldStandardReceipt),
  readings: Schema.Array(UnderstandingReading),
  understanding: Schema.NullOr(UnderstandingReading),
  openQuestions: Schema.optional(Schema.Array(ConsensusQuestion)),
  openQuestionsSourceDigest: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  isolation: Schema.NullOr(IsolationCheck),
  canary: Schema.NullOr(CanaryCheck),
  metaAuditor: Schema.NullOr(MetaAuditorVerdict),
  metaAudit: Schema.NullOr(MetaAuditReport),
  metaAuditHistory: Schema.Array(MetaAuditReport),
  lastFailedAuditTargetDigest: Schema.NullOr(TrimmedNonEmptyString),
  visibility: Schema.optional(GoldStandardVisibilityMode),
  nodeVerdicts: Schema.optional(Schema.Array(DecisionNodeVerdict)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type GoldStandardRunState = typeof GoldStandardRunState.Type;

/** Compact wire summary streamed to Web, Desktop, Mobile, and Mobile-Nitro clients. */
export const GoldStandardRunSummary = Schema.Struct({
  runId: TrimmedNonEmptyString,
  threadId: ThreadId,
  phase: GoldStandardPhase,
  verified: Schema.Boolean,
  rootClaim: TrimmedNonEmptyString,
  rootSummary: Schema.String,
  totalCells: NonNegativeInt,
  verifiedCells: NonNegativeInt,
  mitosisCells: NonNegativeInt,
  maxDepthReached: NonNegativeInt,
  totalAttempts: NonNegativeInt,
  failedAuditCount: NonNegativeInt,
  readingCount: NonNegativeInt,
  consensusQuestions: Schema.Array(ConsensusQuestion),
  ideasTotal: NonNegativeInt,
  ideasHandled: NonNegativeInt,
  receiptsCount: NonNegativeInt,
  violations: Schema.Array(TrimmedNonEmptyString),
  /** Additive optional fields for mixed-version fleet backward compatibility. */
  visibility: Schema.optional(GoldStandardVisibilityMode),
  invisible: Schema.optional(Schema.Boolean),
  blockingNodeReason: Schema.optional(Schema.NullOr(Schema.String)),
  nodeRollup: Schema.optional(Schema.NullOr(DecisionNodeRollup)),
  evaluatedNodeCount: Schema.optional(NonNegativeInt),
  blockedNodeCount: Schema.optional(NonNegativeInt),
  unprovedNodeCount: Schema.optional(NonNegativeInt),
  updatedAt: IsoDateTime,
});
export type GoldStandardRunSummary = typeof GoldStandardRunSummary.Type;

export const GoldStandardThreadQueryInput = Schema.Struct({
  threadId: ThreadId,
});
export type GoldStandardThreadQueryInput = typeof GoldStandardThreadQueryInput.Type;

export const GoldStandardThreadRunStatus = Schema.Literals(["off", "on"]);
export type GoldStandardThreadRunStatus = typeof GoldStandardThreadRunStatus.Type;

export const GoldStandardThreadRunResult = Schema.Struct({
  threadId: ThreadId,
  status: GoldStandardThreadRunStatus.pipe(
    Schema.withDecodingDefault(Effect.succeed("on" as const)),
  ),
  summary: Schema.NullOr(GoldStandardRunSummary),
});
export type GoldStandardThreadRunResult = typeof GoldStandardThreadRunResult.Type;

export class GoldStandardError extends Schema.TaggedError<GoldStandardError>()(
  "GoldStandardError",
  {
    message: Schema.String,
  },
) {}
