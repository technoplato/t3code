import { MessageId, ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  ThreadShareArtKind,
  ThreadShareArtPalette,
  ThreadShareFeedbackResult,
  ThreadShareListResult,
  ThreadShareMode,
  ThreadSharePublishResult,
  ThreadShareRevokeResult,
  ThreadShareVisibility,
} from "@t3tools/contracts/threadShare";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadShareService from "../../../share/ThreadShareService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ThreadShareTool = Tool.make("t3_thread_share", {
  description:
    "Share a thread or message on threads.pisspoursoftware.xyz via self-hosted InstantDB with AI OG art. Actions: publish, update, list, revoke, feedback. Omit `threadId` for this thread.",
  parameters: Schema.Struct({
    action: Schema.Literals(["publish", "update", "list", "revoke", "feedback"]),
    threadId: Schema.optional(ThreadId),
    messageId: Schema.optional(Schema.NullOr(MessageId)),
    visibility: Schema.optional(ThreadShareVisibility),
    allowedEmails: Schema.optional(Schema.Array(Schema.String)),
    mode: Schema.optional(ThreadShareMode),
    allowComments: Schema.optional(Schema.Boolean),
    teaserOnly: Schema.optional(Schema.Boolean),
    regenerateArt: Schema.optional(Schema.Boolean),
    palette: Schema.optional(ThreadShareArtPalette),
    kind: Schema.optional(ThreadShareArtKind),
    slug: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Union([
    ThreadSharePublishResult,
    ThreadShareListResult,
    ThreadShareRevokeResult,
    ThreadShareFeedbackResult,
  ]),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadShareService.ThreadShareService,
  ],
})
  .annotate(Tool.Title, "Share thread or message")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ShareToolkit = Toolkit.make(ThreadShareTool);
