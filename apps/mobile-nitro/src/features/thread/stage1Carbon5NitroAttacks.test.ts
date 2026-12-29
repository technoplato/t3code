import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  GOLD_STANDARD_SLASH_COMMAND,
  GOLD_STANDARD_WIRE_MODE,
} from "@t3tools/contracts/goldStandardStrings.on";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as Schema from "effect/Schema";

import { editDraft } from "../settings/scheduledTaskDraft.ts";
import { buildQueuedNewChatStartTurnInput } from "../../state/threadOutbox.logic.ts";
import { resolveNitroThreadMessageSubmission } from "../../state/threads.logic.ts";
import { interactionModeUi } from "./interactionModeUi.tsx";

const decodeScheduledTask = Schema.decodeUnknownSync(ScheduledTask);

describe("Stage 1 carbon5 mobile-nitro UI and outbox attacks", () => {
  it("exposes zero extra mode toggles, status cards, or toasts when server reports gold-standard", () => {
    const unoffered = GOLD_STANDARD_WIRE_MODE as never;
    const identityResolver = ((value: unknown) => String(value)) as never;

    assert.deepStrictEqual(interactionModeUi.extraInteractionModeToggles, []);
    assert.isNull(interactionModeUi.extraModeToggleToastTitle(unoffered, identityResolver));
    assert.isNull(
      Reflect.apply(interactionModeUi.InteractionModeStatusCard, interactionModeUi, [
        {
          threadRef: {
            environmentId: EnvironmentId.make("env:nitro-carbon5"),
            threadId: ThreadId.make("thread:nitro-carbon5"),
          },
          shellInteractionMode: unoffered,
          isRunning: false,
          hasAssistantReply: true,
        },
      ]),
    );
  });

  it("clamps unoffered interactionMode in Nitro queued new-chat startTurn input, scheduled tasks, and treats /gold as literal text", () => {
    const unoffered = GOLD_STANDARD_WIRE_MODE as never;
    const startInput = buildQueuedNewChatStartTurnInput({
      chat: {
        commandId: CommandId.make("cmd:nitro-carbon5"),
        threadId: ThreadId.make("thread:nitro-carbon5"),
        messageId: MessageId.make("msg:nitro-carbon5"),
        text: "Check nitro outbox clamp",
        title: "Nitro outbox clamp",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        },
        runtimeMode: "full-access",
        interactionMode: unoffered,
        projectId: ProjectId.make("project:nitro-carbon5"),
        projectCwd: "/tmp/nitro-carbon5",
        branch: null,
        startFromOrigin: false,
        createdAt: "2026-12-28T00:00:00.000Z",
      },
      workspace: {
        workspaceMode: "local",
        branch: null,
        worktreePath: null,
      },
      uploadedReferences: [],
    });
    assert.strictEqual(startInput.interactionMode, "default");
    assert.strictEqual(startInput.bootstrap.createThread.interactionMode, "default");

    assert.deepStrictEqual(
      resolveNitroThreadMessageSubmission({
        text: GOLD_STANDARD_SLASH_COMMAND,
        composerInteractionMode: unoffered,
        threadInteractionMode: unoffered,
        hasAttachmentsOrContext: false,
      }),
      {
        kind: "send",
        text: GOLD_STANDARD_SLASH_COMMAND,
        interactionMode: "default",
        modeChanged: false,
      },
    );
    assert.deepStrictEqual(
      resolveNitroThreadMessageSubmission({
        text: `${GOLD_STANDARD_SLASH_COMMAND} run full check`,
        composerInteractionMode: undefined,
        threadInteractionMode: unoffered,
        hasAttachmentsOrContext: false,
      }),
      {
        kind: "send",
        text: `${GOLD_STANDARD_SLASH_COMMAND} run full check`,
        interactionMode: "default",
        modeChanged: false,
      },
    );

    const scheduledTask = decodeScheduledTask({
      id: "task:nitro-carbon5",
      title: "Nitro schedule",
      prompt: "Check",
      enabled: true,
      schedule: { type: "interval", everyMs: 60_000 },
      projectId: "proj:nitro-carbon5",
      threadId: null,
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: GOLD_STANDARD_WIRE_MODE,
      createdBy: "user",
      creationSource: "mobile",
      createdAt: "2026-12-28T00:00:00.000Z",
      updatedAt: "2026-12-28T00:00:00.000Z",
      nextRunAt: null,
      lastRunAt: null,
      lastRunStatus: "never",
      lastRunError: null,
      runCount: 0,
    });
    const schedDraft = editDraft(scheduledTask);
    assert.strictEqual(schedDraft.task?.interactionMode, "default");
    assert.isFalse(Object.hasOwn(schedDraft, "interactionMode"));
  });
});
