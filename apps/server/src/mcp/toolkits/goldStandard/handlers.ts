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
            predicateA: input.predicateA,
            predicateB: input.predicateB,
            compositePredicate: input.compositePredicate,
            maxDepth: input.maxDepth,
            ideas: input.ideas,
            reset: input.reset,
          });
        }
        case "understand": {
          const runId = yield* requireField(input.runId, "runId", "understand");
          const summary = yield* requireField(input.summary, "summary", "understand");
          return yield* service.understand(scope, {
            runId,
            scoutModels: input.scoutModels ?? [],
            questions: input.questions ?? [],
            summary,
            ideas: input.ideas,
          });
        }
        case "evaluate": {
          const runId = yield* requireField(input.runId, "runId", "evaluate");
          const cellId = yield* requireField(input.cellId, "cellId", "evaluate");
          const summary = yield* requireField(input.summary, "summary", "evaluate");
          const routes = yield* requireField(input.routes, "routes", "evaluate");
          return yield* service.evaluate(scope, {
            runId,
            cellId,
            summary,
            routes,
            evidencePaths: input.evidencePaths,
            ideas: input.ideas,
            receipts: input.receipts,
            verifyWitnessThread,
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
          const routes = yield* requireField(input.routes, "routes", "recompose");
          return yield* service.recompose(scope, {
            runId,
            cellId,
            synthesizedSummary,
            routes,
            evidencePaths: input.evidencePaths,
            ideas: input.ideas,
            receipts: input.receipts,
            verifyWitnessThread,
          });
        }
        case "audit": {
          const runId = yield* requireField(input.runId, "runId", "audit");
          return yield* service.audit(scope, {
            runId,
            side1Inputs: input.side1Inputs,
            side2Inputs: input.side2Inputs,
            side1Elements: input.side1Elements,
            side2Elements: input.side2Elements,
            canary: input.canary,
            ideas: input.ideas,
            receipts: input.receipts,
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
