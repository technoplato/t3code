import { GOLD_STANDARD_DISABLED_NOTICE } from "@t3tools/contracts/goldStandard";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as GoldStandardService from "../../../goldStandard/GoldStandardService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { GoldStandardToolkit } from "./tools.ts";

function requireField<T>(
  value: T | undefined,
  name: string,
  action: string,
): Effect.Effect<T, OrchestratorMcpFailure> {
  return value === undefined
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Action "${action}" requires "${name}".`,
        }),
      )
    : Effect.succeed(value);
}

export const layer = McpToolAccess.toLayer(GoldStandardToolkit, {
  t3_gold_standard: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const service = yield* GoldStandardService.GoldStandardService;
      const scope = yield* McpInvocationContext.McpInvocationContext;
      if (scope.goldStandard !== true) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: GOLD_STANDARD_DISABLED_NOTICE,
        });
      }
      const threads = yield* ThreadManagementService.ThreadManagementService;

      const verifyWitnessThread: GoldStandardService.WitnessThreadLookup = (threadId) =>
        threads.getThreadShell(threadId).pipe(
          Effect.map((shell) =>
            shell === null || shell.deletedAt !== null
              ? null
              : { threadId: shell.id, model: shell.modelSelection.model },
          ),
          Effect.mapError(
            (cause) =>
              new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `Could not verify witness thread ${threadId}: ${String(cause)}`,
              }),
          ),
        );

      switch (input.action) {
        case "init": {
          const rootClaim = yield* requireField(input.rootClaim, "rootClaim", "init");
          return yield* service.init(scope, {
            runId: input.runId,
            threadId: input.threadId,
            rootClaim,
            rootSummary: input.rootSummary,
            maxDepth: input.maxDepth,
            visibility: input.visibility,
            recordingRefs: input.recordingRefs,
            ideas: input.ideas,
          });
        }
        case "understand": {
          const runId = yield* requireField(input.runId, "runId", "understand");
          return yield* service.understand(scope, {
            runId,
            summary: input.summary,
            recordingRefs: input.recordingRefs,
            ideas: input.ideas,
          });
        }
        case "evaluate": {
          const runId = yield* requireField(input.runId, "runId", "evaluate");
          const cellId = yield* requireField(input.cellId, "cellId", "evaluate");
          const summary = yield* requireField(input.summary, "summary", "evaluate");
          return yield* service.evaluate(scope, {
            runId,
            cellId,
            summary,
            evidencePaths: input.evidencePaths,
            ideas: input.ideas,
            externalArtifacts: input.externalArtifacts,
            verifyWitnessThread,
          });
        }
        case "evaluate_node": {
          const runId = yield* requireField(input.runId, "runId", "evaluate_node");
          const scale =
            input.scale ??
            (input.commit !== undefined || input.staged === true ? "commit" : "milestone");
          return yield* service.evaluateNode(scope, {
            runId,
            scale,
            nodeId: input.nodeId,
            parentNodeId: input.parentNodeId,
            parentContract: input.parentContract,
            declaredIntent: input.declaredIntent ?? input.summary,
            artifactContext: input.artifactContext,
            staged: input.staged,
            commit: input.commit,
            range: input.range,
            files: input.files,
            declaredRisks: input.declaredRisks,
            visibility: input.visibility,
          });
        }
        case "decompose": {
          const runId = yield* requireField(input.runId, "runId", "decompose");
          const cellId = yield* requireField(input.cellId, "cellId", "decompose");
          const children = yield* requireField(input.children, "children", "decompose");
          return yield* service.decompose(scope, { runId, cellId, children });
        }
        case "recompose": {
          const runId = yield* requireField(input.runId, "runId", "recompose");
          const cellId = yield* requireField(input.cellId, "cellId", "recompose");
          const synthesizedSummary = yield* requireField(
            input.synthesizedSummary ?? input.summary,
            "synthesizedSummary",
            "recompose",
          );
          return yield* service.recompose(scope, {
            runId,
            cellId,
            synthesizedSummary,
            evidencePaths: input.evidencePaths,
            ideas: input.ideas,
            externalArtifacts: input.externalArtifacts,
            verifyWitnessThread,
          });
        }
        case "audit": {
          const runId = yield* requireField(input.runId, "runId", "audit");
          return yield* service.audit(scope, {
            runId,
            side1Inputs: input.side1Inputs,
            side2Inputs: input.side2Inputs,
            ideas: input.ideas,
            externalArtifacts: input.externalArtifacts,
          });
        }
        case "status": {
          const runId = yield* requireField(input.runId, "runId", "status");
          return yield* service.status(scope, { runId });
        }
      }
    }),
  ),
});
