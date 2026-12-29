import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  MessageId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { GOLD_STANDARD_WIRE_MODE } from "@t3tools/contracts/goldStandardStrings.on";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as Schema from "effect/Schema";

import { editDraft } from "../settings/scheduledTaskDraft";
import {
  QueuedThreadMessageSchema,
  resolveQueuedThreadSettings,
} from "../../state/thread-outbox-model";
import { interactionModeUi } from "./interactionModeUi";

const decodeQueuedThreadMessage = Schema.decodeUnknownSync(QueuedThreadMessageSchema);
const decodeScheduledTask = Schema.decodeUnknownSync(ScheduledTask);

describe("Stage 1 carbon5 mobile UI and outbox attacks", () => {
  it("exposes zero extra mode toggles, status strips, or toasts when server reports gold-standard", () => {
    const unoffered = GOLD_STANDARD_WIRE_MODE as never;
    const identityResolver = ((value: unknown) => String(value)) as never;

    assert.deepStrictEqual(interactionModeUi.extraInteractionModeToggles, []);
    assert.isNull(interactionModeUi.extraModeToggleToastTitle(unoffered, identityResolver));
    assert.isNull(
      Reflect.apply(interactionModeUi.InteractionModeStatusStrip, interactionModeUi, [
        {
          environmentId: EnvironmentId.make("env:mobile-carbon5"),
          threadId: ThreadId.make("thread:mobile-carbon5"),
          threadKey: "env:mobile-carbon5:thread:mobile-carbon5",
          threadInteractionMode: unoffered,
          isRunning: false,
          hasAssistantReply: true,
        },
      ]),
    );
  });

  it("clamps unoffered interactionMode in stored mobile outbox rows, resolveQueuedThreadSettings, and scheduled task drafts", () => {
    const unoffered = GOLD_STANDARD_WIRE_MODE as never;
    const modelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    };
    const decoded = decodeQueuedThreadMessage({
      schemaVersion: 4,
      environmentId: "env:mobile-carbon5",
      threadId: "thread:mobile-carbon5",
      messageId: "msg:mobile-carbon5",
      commandId: "cmd:mobile-carbon5",
      text: "hello",
      attachments: [],
      runtimeMode: "full-access",
      interactionMode: GOLD_STANDARD_WIRE_MODE,
      createdAt: "2026-12-28T00:00:00.000Z",
    });
    assert.strictEqual(decoded.interactionMode, "default");

    const resolved = resolveQueuedThreadSettings(
      {
        environmentId: EnvironmentId.make("env:mobile-carbon5"),
        threadId: ThreadId.make("thread:mobile-carbon5"),
        messageId: MessageId.make("msg:mobile-carbon5"),
        commandId: CommandId.make("cmd:mobile-carbon5"),
        text: "hello",
        attachments: [],
        interactionMode: unoffered,
        createdAt: IsoDateTime.make("2026-12-28T00:00:00.000Z"),
      },
      {
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: unoffered,
      },
      [],
    );
    assert.strictEqual(resolved.interactionMode, "default");

    const preservedPlan = resolveQueuedThreadSettings(
      {
        environmentId: EnvironmentId.make("env:mobile-carbon5"),
        threadId: ThreadId.make("thread:mobile-carbon5"),
        messageId: MessageId.make("msg:mobile-carbon5"),
        commandId: CommandId.make("cmd:mobile-carbon5"),
        text: "hello",
        attachments: [],
        interactionMode: "plan",
        createdAt: IsoDateTime.make("2026-12-28T00:00:00.000Z"),
      },
      {
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
      },
      [],
    );
    assert.strictEqual(preservedPlan.interactionMode, "plan");

    const scheduledTask = decodeScheduledTask({
      id: "task:mobile-carbon5",
      title: "Mobile schedule",
      prompt: "Check",
      enabled: true,
      schedule: { type: "interval", everyMs: 60_000 },
      projectId: "proj:mobile-carbon5",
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
