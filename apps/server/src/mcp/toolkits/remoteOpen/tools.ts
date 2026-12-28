import { ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { RemoteOpenDevice, RemoteOpenThreadResult } from "@t3tools/contracts/remoteOpen";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ThreadOpenOnDeviceTool = Tool.make("t3_thread_open_on_device", {
  description:
    "List paired T3 devices where T3 Code is installed or connected (`list_devices`), or open a thread on one of them (`open`, passing `deviceId` and optional `threadId`; defaults to this thread).",
  parameters: Schema.Struct({
    action: Schema.Literals(["list_devices", "open"]),
    deviceId: Schema.optionalKey(TrimmedNonEmptyString),
    threadId: Schema.optionalKey(ThreadId),
  }),
  success: Schema.Union([
    Schema.Struct({ devices: Schema.Array(RemoteOpenDevice) }),
    RemoteOpenThreadResult,
  ]),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Open thread on another paired device")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false);

export const RemoteOpenToolkit = Toolkit.make(ThreadOpenOnDeviceTool);
