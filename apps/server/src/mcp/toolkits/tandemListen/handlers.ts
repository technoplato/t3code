import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as TandemListenService from "../../../tandem/TandemListenService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { TandemListenToolkit } from "./tools.ts";

// Capture the Context.Reference at layer build time so per-request fibers never fall back to the default.
export const layer = McpToolAccess.toLayer(
  TandemListenToolkit,
  Effect.map(TandemListenService.TandemListenService, (tandemListen) => ({
    t3_tandem_listen: McpToolAccess.either(
      (input) => input.action === "status",
      McpToolAccess.reads(() => tandemListen.status),
      McpToolAccess.writesThreads(
        (input) => [input.threadId],
        (input) =>
          Effect.gen(function* () {
            const scope = yield* McpInvocationContext.McpInvocationContext;
            const threadId = input.threadId ?? scope.thread?.threadId;

            switch (input.action) {
              case "status":
                return yield* tandemListen.status;
              case "cancel":
                if (threadId === undefined) {
                  return yield* new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message:
                      "`threadId` is required when calling `t3_tandem_listen` with `cancel`.",
                  });
                }
                return yield* tandemListen.cancel({ threadId });
              case "stop":
                if (threadId === undefined) {
                  return yield* new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: "`threadId` is required when calling `t3_tandem_listen` with `stop`.",
                  });
                }
                return yield* tandemListen
                  .stop({
                    threadId,
                    ...(input.send === undefined ? {} : { send: input.send }),
                  })
                  .pipe(
                    Effect.catchTags({
                      TandemListenError: (error) =>
                        Effect.fail(
                          new OrchestratorMcpFailure({
                            code: "orchestration_error",
                            message: error.message,
                          }),
                        ),
                    }),
                  );
              case "start":
                if (threadId === undefined) {
                  return yield* new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: "`threadId` is required when calling `t3_tandem_listen` with `start`.",
                  });
                }
                return yield* tandemListen
                  .start({
                    threadId,
                    ...(input.autoSend === undefined ? {} : { autoSend: input.autoSend }),
                  })
                  .pipe(
                    Effect.catchTags({
                      TandemListenError: (error) =>
                        Effect.fail(
                          new OrchestratorMcpFailure({
                            code:
                              error.reason === "thread-not-found"
                                ? "invalid_request"
                                : "orchestration_error",
                            message: error.message,
                          }),
                        ),
                    }),
                  );
            }
          }),
      ),
    ),
  })),
);
