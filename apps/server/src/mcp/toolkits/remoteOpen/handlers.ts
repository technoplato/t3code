import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as RemoteOpenService from "../../../remoteOpen/RemoteOpenService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { RemoteOpenToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(RemoteOpenToolkit, {
  t3_thread_open_on_device: McpToolAccess.reads(({ action, deviceId, threadId }) =>
    Effect.gen(function* () {
      const remoteOpen = yield* RemoteOpenService.RemoteOpenService;
      if (action === "list_devices") {
        const devices = yield* remoteOpen.listDevices;
        return { devices: [...devices] };
      }
      if (!deviceId) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "`deviceId` is required when `action` is `open`.",
        });
      }
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const targetThreadId = threadId ?? scope.thread?.threadId;
      if (!targetThreadId) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "`threadId` is required when calling outside an active thread.",
        });
      }
      return yield* remoteOpen
        .openThread({
          deviceId,
          threadId: targetThreadId,
        })
        .pipe(
          Effect.catchTags({
            RemoteOpenError: (error) =>
              Effect.fail(
                new OrchestratorMcpFailure({
                  code:
                    error.reason === "device-not-found" ? "invalid_request" : "orchestration_error",
                  message: error.message,
                }),
              ),
          }),
        );
    }),
  ),
});
