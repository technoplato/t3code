import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { PROVENANCE_SCHEMA_VERSION } from "@t3tools/contracts/provenance";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProvenanceService from "../../../provenance/ProvenanceService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ProvenanceToolkit } from "./tools.ts";

const mapError = (err: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: err.message });

export const layer = McpToolAccess.toLayer(ProvenanceToolkit, {
  t3_provenance_moments: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const resolvedThreadId: ThreadId | undefined = input.threadId ?? scope.thread?.threadId;
      if (!resolvedThreadId) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Pass `threadId` when calling outside a thread.",
        });
      }
      const provenance = yield* Effect.serviceOption(ProvenanceService.ProvenanceService);
      if (Option.isNone(provenance)) {
        return {
          schemaVersion: PROVENANCE_SCHEMA_VERSION,
          moments: [],
        };
      }
      return yield* provenance.value
        .messageMoments({
          threadId: resolvedThreadId,
          ...(input.messageIds !== undefined ? { messageIds: input.messageIds } : {}),
        })
        .pipe(Effect.mapError(mapError));
    }),
  ),
});
