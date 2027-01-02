import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { PROVENANCE_SCHEMA_VERSION } from "@t3tools/contracts/provenance";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProvenanceService from "../../../provenance/ProvenanceService.ts";
import { assertSameLink } from "../../linkOrigin.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  assertNotSealedVerifierThread,
  threadManagementFailure,
} from "../../OrchestratorMcpService.ts";
import { readableDelegatedTaskId, threadNotFound } from "../../threadAccess.ts";
import { ProvenanceToolkit } from "./tools.ts";

const mapError = (err: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: err.message });

export const layer = McpToolAccess.toLayer(ProvenanceToolkit, {
  t3_provenance_moments: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const resolvedThreadId: ThreadId | undefined = input.threadId ?? scope.thread?.threadId;
      if (!resolvedThreadId) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Pass `threadId` when calling outside a thread.",
        });
      }

      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const exactShell = yield* threadManagement
        .getThreadShell(resolvedThreadId)
        .pipe(Effect.mapError(threadManagementFailure));
      const fallbackId = exactShell === null ? readableDelegatedTaskId(resolvedThreadId) : null;
      const shell =
        fallbackId === null
          ? exactShell
          : yield* threadManagement
              .getThreadShell(fallbackId)
              .pipe(Effect.mapError(threadManagementFailure));
      if (shell === null || shell.deletedAt !== null) {
        return yield* threadNotFound(
          threadManagement,
          scope,
          resolvedThreadId,
          `Thread ${resolvedThreadId} was not found.`,
        );
      }

      yield* assertNotSealedVerifierThread(scope, shell);

      const callerShell =
        scope.thread === undefined
          ? undefined
          : ((yield* threadManagement
              .getThreadShell(scope.thread.threadId)
              .pipe(Effect.orElseSucceed(() => null))) ?? undefined);
      yield* assertSameLink({ scope, caller: callerShell }, shell);

      const provenance = yield* Effect.serviceOption(ProvenanceService.ProvenanceService);
      if (Option.isNone(provenance)) {
        return {
          schemaVersion: PROVENANCE_SCHEMA_VERSION,
          moments: [],
        };
      }
      return yield* provenance.value
        .messageMoments({
          threadId: shell.id,
          ...(input.messageIds !== undefined ? { messageIds: input.messageIds } : {}),
        })
        .pipe(Effect.mapError(mapError));
    }),
  ),
});
