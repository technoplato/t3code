import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  TandemListenCancelResult,
  TandemListenStatus,
  TandemListenStopResult,
} from "@t3tools/contracts/tandemListen";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const TandemListenTool = Tool.make("t3_tandem_listen", {
  description:
    "Control direct Tandem Listen speech capture on a T3 thread (actions: start, stop, cancel, status) without opening T3's microphone.",
  parameters: Schema.Struct({
    action: Schema.Literals(["start", "stop", "cancel", "status"]),
    threadId: Schema.optionalKey(ThreadId),
    send: Schema.optionalKey(Schema.Boolean),
    autoSend: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Union([TandemListenStatus, TandemListenStopResult, TandemListenCancelResult]),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Control Tandem Listen speech capture")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

export const TandemListenToolkit = Toolkit.make(TandemListenTool);
