import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as ThreadShareService from "../../../share/ThreadShareService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ShareToolkit } from "./tools.ts";

const mapError = (err: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: err.message });

export const layer = McpToolAccess.toLayer(ShareToolkit, {
  t3_thread_share: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const shares = yield* ThreadShareService.ThreadShareService;
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const callerThreadId = scope.thread?.threadId;
      const resolvedThreadId: ThreadId | undefined = input.threadId ?? callerThreadId;

      if (input.action === "list") {
        return yield* shares
          .list(input.threadId ? { threadId: input.threadId } : {})
          .pipe(Effect.mapError(mapError));
      }

      if (!resolvedThreadId) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Pass `threadId` when calling outside a thread.",
        });
      }

      if (input.action === "revoke") {
        return yield* shares
          .revoke({
            threadId: resolvedThreadId,
            ...(input.slug ? { slug: input.slug } : {}),
          })
          .pipe(Effect.mapError(mapError));
      }

      if (input.action === "feedback") {
        return yield* shares
          .feedback({ threadId: resolvedThreadId })
          .pipe(Effect.mapError(mapError));
      }

      const payload = {
        threadId: resolvedThreadId,
        ...(input.messageId !== undefined ? { messageId: input.messageId } : {}),
        ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
        ...(input.allowedEmails !== undefined ? { allowedEmails: input.allowedEmails } : {}),
        ...(input.mode !== undefined ? { mode: input.mode } : {}),
        ...(input.allowComments !== undefined ? { allowComments: input.allowComments } : {}),
        ...(input.teaserOnly !== undefined ? { teaserOnly: input.teaserOnly } : {}),
        ...(input.regenerateArt !== undefined ? { regenerateArt: input.regenerateArt } : {}),
        ...(input.palette !== undefined ? { palette: input.palette } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
      };

      return input.action === "update"
        ? yield* shares.update(payload).pipe(Effect.mapError(mapError))
        : yield* shares.publish(payload).pipe(Effect.mapError(mapError));
    }),
  ),
});
