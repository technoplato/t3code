import { PositiveInt, ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  CanaryCheck,
  ChemicalElement,
  DecisionRouteVote,
  GoldStandardIdea,
  GoldStandardReceipt,
  GoldStandardRunState,
  MetaAuditReport,
  TriRouteDecisionVerdict,
} from "@t3tools/contracts/goldStandard";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as GoldStandardService from "../../../goldStandard/GoldStandardService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ChemicalRoleSchema = Schema.Struct({
  element: ChemicalElement,
  atomicNumber: Schema.NullOr(Schema.Number),
  role: Schema.String,
  preferredModels: Schema.Array(Schema.String),
});

const GoldStandardOutputSchema = Schema.Struct({
  run: GoldStandardRunState,
  verdict: Schema.optional(TriRouteDecisionVerdict),
  childIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  report: Schema.optional(MetaAuditReport),
  roster: Schema.optional(Schema.Array(ChemicalRoleSchema)),
});

const GoldStandardChildSpec = Schema.Struct({
  id: Schema.optional(TrimmedNonEmptyString),
  claim: TrimmedNonEmptyString,
  summary: Schema.optional(Schema.String),
});

const GoldStandardTool = Tool.make("t3_gold_standard", {
  description:
    "Gold Standard Mode engine: init, understand, evaluate (3-route A/B/P homomorphism), decompose (mitosis), recompose (anabolism), audit (isolation + meta-proof), status.",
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
    maxDepth: Schema.optional(PositiveInt),
    cellId: Schema.optional(TrimmedNonEmptyString),
    summary: Schema.optional(Schema.String),
    synthesizedSummary: Schema.optional(Schema.String),
    scoutModels: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    questions: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    routes: Schema.optional(
      Schema.Tuple([DecisionRouteVote, DecisionRouteVote, DecisionRouteVote]),
    ),
    children: Schema.optional(Schema.Array(GoldStandardChildSpec)),
    evidencePaths: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    side1Inputs: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    side2Inputs: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    side1Elements: Schema.optional(Schema.Array(ChemicalElement)),
    side2Elements: Schema.optional(Schema.Array(ChemicalElement)),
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
  .annotate(Tool.Title, "Gold Standard verification reaction")
  .annotate(Tool.Strict, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const GoldStandardToolkit = Toolkit.make(GoldStandardTool);
