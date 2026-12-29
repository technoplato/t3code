import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  MessageId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  GOLD_STANDARD_SLASH_COMMAND,
  GOLD_STANDARD_WIRE_MODE,
} from "@t3tools/contracts/goldStandardStrings.on";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  resolveInteractionModePromptSubmission,
  resolveUserSendInteractionMode,
} from "@t3tools/client-runtime/interaction-mode";

import { interactionModeUi } from "../features/threads/interactionModeUi";
import { decodeQueuedThreadMessage, resolveQueuedThreadSettings } from "./thread-outbox-model";

describe("Stage 1 Review 5 — Mobile (React Native) Client Attack Suite (neon5)", () => {
  it("Part 6 — off-side Mobile UI seam exposes zero toggles, toast titles, or status strips", () => {
    const rawUnoffered = GOLD_STANDARD_WIRE_MODE as never;
    assert.deepStrictEqual(interactionModeUi.extraInteractionModeToggles, []);
    assert.isNull(
      interactionModeUi.extraModeToggleToastTitle(rawUnoffered, ((s: unknown) => String(s)) as never),
    );
    assert.isNull(
      interactionModeUi.InteractionModeStatusStrip({
        environmentId: EnvironmentId.make("env:mob"),
        threadId: ThreadId.make("thread:mob"),
        threadKey: "env:mob:thread:mob",
        threadInteractionMode: rawUnoffered,
        isRunning: false,
        hasAssistantReply: true,
      }),
    );
  });

  it("Part 6 — Mobile queued thread messages (raw & escaped) decode to default and prompt submissions never send unoffered mode", () => {
    const decodedRaw = decodeQueuedThreadMessage({
      schemaVersion: 1,
      environmentId: EnvironmentId.make("env:mob"),
      threadId: ThreadId.make("thread:mob"),
      messageId: MessageId.make("msg:mob-1"),
      commandId: CommandId.make("cmd:mob-1"),
      text: "Offline message saved in gold-standard",
      attachments: [],
      interactionMode: GOLD_STANDARD_WIRE_MODE,
      createdAt: IsoDateTime.make("2026-12-28T00:00:00.000Z"),
    });
    assert.strictEqual(decodedRaw.interactionMode, "default");

    const decodedEscaped = decodeQueuedThreadMessage(
      JSON.parse(
        JSON.stringify({
          schemaVersion: 1,
          environmentId: "env:mob",
          threadId: "thread:mob",
          messageId: "msg:mob-2",
          commandId: "cmd:mob-2",
          text: "Escaped offline message",
          attachments: [],
          interactionMode: "PLACEHOLDER",
          createdAt: "2026-12-28T00:00:00.000Z",
        }).replace('"PLACEHOLDER"', '"\\u0067old-standard"'),
      ),
    );
    assert.strictEqual(decodedEscaped.interactionMode, "default");

    const resolved = resolveQueuedThreadSettings(
      {
        text: "queued",
        attachments: [],
        interactionMode: GOLD_STANDARD_WIRE_MODE as never,
        createdAt: "2026-12-28T00:00:00.000Z",
      },
      {
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: GOLD_STANDARD_WIRE_MODE as never,
      },
      [],
    );
    assert.strictEqual(resolved.interactionMode, "default");
    assert.strictEqual(resolveUserSendInteractionMode(GOLD_STANDARD_WIRE_MODE as never), "default");
    assert.deepStrictEqual(
      resolveInteractionModePromptSubmission({
        text: GOLD_STANDARD_SLASH_COMMAND,
        currentMode: GOLD_STANDARD_WIRE_MODE as never,
        hasAttachmentsOrContext: false,
      }),
      {
        kind: "send",
        text: GOLD_STANDARD_SLASH_COMMAND,
        interactionMode: "default",
        modeChanged: false,
      },
    );
  });
});
