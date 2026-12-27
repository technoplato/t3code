import { PositiveInt, ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  GoldStandardExternalArtifactInput,
  GoldStandardIdea,
  GoldStandardRecordingRef,
  GoldStandardRunState,
  GoldStandardRunSummary,
  GoldStandardTier,
  MetaAuditReport,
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
    "Gold Standard Mode engine: init (pins human user messages & server-verified Scribe recording refs), understand (runs live light scouts & consensus), evaluate/recompose (seals & runs T3-driven 3-route blind P vs A/B cross-family judges with dynamic hidden calibration), decompose (recursive mitosis), audit (child-thread isolation + independent cross-family meta-auditor), status.",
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
    recordingRefs: Schema.optional(Schema.Array(GoldStandardRecordingRef)),
    cellId: Schema.optional(TrimmedNonEmptyString),
    summary: Schema.optional(TrimmedNonEmptyString),
    synthesizedSummary: Schema.optional(TrimmedNonEmptyString),
    children: Schema.optional(Schema.Array(GoldStandardChildSpec)),
    evidencePaths: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    side1Inputs: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    side2Inputs: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    ideas: Schema.optional(Schema.Array(GoldStandardIdea)),
    externalArtifacts: Schema.optional(Schema.Array(GoldStandardExternalArtifactInput)),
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
