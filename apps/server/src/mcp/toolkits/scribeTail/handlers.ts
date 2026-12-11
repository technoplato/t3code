import * as Effect from "effect/Effect";

import * as ScribeTailService from "../../../scribe/ScribeTailService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ScribeTailToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ScribeTailToolkit, {
  t3_scribe_tail: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const service = yield* ScribeTailService.ScribeTailService;
      const scope = yield* McpInvocationContext.McpInvocationContext;

      switch (input.action) {
        case "help":
          return yield* service.help();
        case "status":
          return yield* service.status(scope, input.threadId);
        case "stop":
          return yield* service.stop(scope, input.threadId);
        case "update":
          return yield* service.update(scope, {
            ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
            ...(input.context !== undefined ? { context: input.context } : {}),
            ...(input.flags !== undefined ? { flags: input.flags } : {}),
            ...(input.logTo !== undefined ? { logTo: input.logTo } : {}),
            ...(input.heartbeatSeconds !== undefined
              ? { heartbeatSeconds: input.heartbeatSeconds }
              : {}),
          });
        case "start":
          return yield* service.start(scope, {
            ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
            ...(input.context !== undefined ? { context: input.context } : {}),
            ...(input.flags !== undefined ? { flags: input.flags } : {}),
            ...(input.logTo !== undefined ? { logTo: input.logTo } : {}),
            ...(input.recording !== undefined ? { recording: input.recording } : {}),
            ...(input.heartbeatSeconds !== undefined
              ? { heartbeatSeconds: input.heartbeatSeconds }
              : {}),
            ...(input.model !== undefined ? { model: input.model } : {}),
          });
      }
    }),
  ),
});
