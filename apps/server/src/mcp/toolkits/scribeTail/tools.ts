import { NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ScribeTailService from "../../../scribe/ScribeTailService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ScribeTailStatusSchema = Schema.Struct({
  active: Schema.Boolean,
  threadId: ThreadId,
  childThreadId: Schema.NullOr(ThreadId),
  childThreadLink: Schema.NullOr(Schema.String),
  taskId: Schema.NullOr(NodeId),
  recording: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  providerInstanceId: Schema.NullOr(ProviderInstanceId),
  context: Schema.NullOr(Schema.String),
  flags: Schema.Array(Schema.String),
  logTo: Schema.Array(Schema.String),
  heartbeatSeconds: Schema.Number,
  batchesDelivered: Schema.Number,
  lastSpeechAt: Schema.NullOr(Schema.String),
  watcherPid: Schema.NullOr(Schema.Number),
  lastError: Schema.optional(Schema.NullOr(Schema.String)),
});

const ScribeTailStopSchema = Schema.Struct({
  stopped: Schema.Boolean,
  threadId: ThreadId,
  childThreadId: Schema.NullOr(ThreadId),
});

const ScribeTailHelpSchema = Schema.Struct({
  guide: Schema.String,
});

const ScribeTailTool = Tool.make("t3_scribe_tail", {
  description:
    'Live-tail Tandem (formerly Scribe) speech (`recording`: `"current"`, `"all"`, or id) via a 0-token watcher + silent Gemini 4 Hydrogen subagent. Actions: start, update, status, stop, help.',
  parameters: Schema.Struct({
    action: Schema.Literals(["start", "update", "status", "stop", "help"]),
    threadId: Schema.optional(ThreadId),
    context: Schema.optional(Schema.String),
    flags: Schema.optional(Schema.Array(Schema.String)),
    logTo: Schema.optional(Schema.Array(Schema.String)),
    recording: Schema.optional(Schema.String),
    heartbeatSeconds: Schema.optional(Schema.Number),
    model: Schema.optional(Schema.String),
  }),
  success: Schema.Union([ScribeTailStatusSchema, ScribeTailStopSchema, ScribeTailHelpSchema]),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ScribeTailService.ScribeTailService,
  ],
})
  .annotate(Tool.Title, "Live-tail Tandem recording")
  .annotate(Tool.Strict, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ScribeTailToolkit = Toolkit.make(ScribeTailTool);
