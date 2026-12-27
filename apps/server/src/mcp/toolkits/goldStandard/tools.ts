import { PositiveInt, ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  CanaryCheck,
  DecisionRouteVote,
  GoldStandardIdea,
  GoldStandardReceipt,
  GoldStandardRecordingSlice,
  GoldStandardRunState,
  GoldStandardRunSummary,
  GoldStandardTier,
  MetaAuditReport,
  ScoutReport,
  TriRouteDecisionVerdict,
  UnderstandingReading,
} from "@t3tools/contracts/goldStandard";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as GoldStandardService from "../../../goldStandard/GoldStandardService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const TierSpecSchema = Schema.Struct({
  tier: GoldStandardTier,
  family: Schema.Literals(["google", "anthropic"]),
  atomicNumber: Schema.NullOr(Schema.Number),
  role: Schema.String,
  preferredModels: Schema.Array(Schema.String),
});

const GoldStandardOutputSchema = Schema.Struct({
  run: GoldStandardRunState,
  summary: GoldStandardRunSummary,
  reading: Schema.optional(UnderstandingReading),
  verdict: Schema.optional(TriRouteDecisionVerdict),
  childIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  report: Schema.optional(MetaAuditReport),
  roster: Schema.optional(Schema.Array(TierSpecSchema)),
});

const GoldStandardChildSpec = Schema.Struct({
  id: Schema.optional(TrimmedNonEmptyString),
  claim: TrimmedNonEmptyString,
  summary: Schema.optional(Schema.String),
  coveredIdeaIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});

const GoldStandardTool = Tool.make("t3_gold_standard", {
  description:
    "Gold Standard Mode engine: init (pins user source), understand (runs fast live scouts & consensus), evaluate/recompose (seals & runs 3-route blind P vs A/B cross-family judges with calibration), decompose (recursive mitosis), audit (child-thread isolation + blind meta-auditor), status.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      "init",
      "understand",
      "evaluate",
      "decompose",
      "recompose",
      "audit",
      "status",
    ]),
    runId: Schema.optional(TrimmedNonEmptyString),
    threadId: Schema.optional(ThreadId),
    rootClaim: Schema.optional(TrimmedNonEmptyString),
    rootSummary: Schema.optional(Schema.String),
    predicateA: Schema.optional(TrimmedNonEmptyString),
    predicateB: Schema.optional(TrimmedNonEmptyString),
    compositePredicate: Schema.optional(TrimmedNonEmptyString),
    maxDepth: Schema.optional(Schema.NullOr(PositiveInt)),
    recordingSlices: Schema.optional(Schema.Array(GoldStandardRecordingSlice)),
    cellId: Schema.optional(TrimmedNonEmptyString),
    summary: Schema.optional(TrimmedNonEmptyString),
    synthesizedSummary: Schema.optional(TrimmedNonEmptyString),
    scoutReports: Schema.optional(Schema.Array(ScoutReport)),
    routes: Schema.optional(
      Schema.Tuple([DecisionRouteVote, DecisionRouteVote, DecisionRouteVote]),
    ),
    children: Schema.optional(Schema.Array(GoldStandardChildSpec)),
    evidencePaths: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    side1Inputs: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    side2Inputs: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    side1Tiers: Schema.optional(Schema.Array(GoldStandardTier)),
    side2Tiers: Schema.optional(Schema.Array(GoldStandardTier)),
    canary: Schema.optional(CanaryCheck),
    ideas: Schema.optional(Schema.Array(GoldStandardIdea)),
    receipts: Schema.optional(Schema.Array(GoldStandardReceipt)),
    reset: Schema.optional(Schema.Boolean),
  }),
  success: GoldStandardOutputSchema,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    GoldStandardService.GoldStandardService,
  ],
})
  .annotate(Tool.Title, "Gold Standard verification engine")
  .annotate(Tool.Strict, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.goldStandardThreadsOnly);

export const GoldStandardToolkit = Toolkit.make(GoldStandardTool);
