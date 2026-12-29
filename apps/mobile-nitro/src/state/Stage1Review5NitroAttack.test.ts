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
import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Schema from "effect/Schema";

import { interactionModeUi } from "../features/thread/interactionModeUi.tsx";
import { buildQueuedNewChatStartTurnInput } from "./threadOutbox.logic.ts";
import { resolveNitroThreadMessageSubmission } from "./threads.logic.ts";

// Mirror exact QueuedNewChat schema check used by apps/mobile-nitro/src/state/threadOutbox.ts:93 & 475
const QueuedNewChatSubset = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  messageId: MessageId,
  commandId: CommandId,
  text: Schema.String,
  title: Schema.String,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  projectId: ProjectId,
  createdAt: Schema.String,
});

describe("Stage 1 Review 5 — Mobile-Nitro Client Attack Suite (neon5)", () => {
  it("Part 6 — off-side Nitro UI seam exposes zero toggles, toast titles, or status cards", () => {
    const rawUnoffered = GOLD_STANDARD_WIRE_MODE as never;
    assert.deepStrictEqual(interactionModeUi.extraInteractionModeToggles, []);
    assert.isNull(interactionModeUi.extraModeToggleToastTitle(rawUnoffered, ((s: unknown) => String(s)) as never));
    assert.isNull(
      interactionModeUi.InteractionModeStatusCard({
        threadRef: {
          environmentId: EnvironmentId.make("env:nitro"),
          threadId: ThreadId.make("thread:nitro"),
        },
        shellInteractionMode: rawUnoffered,
        isRunning: false,
        hasAssistantReply: true,
      }),
    );
  });

  it("Part 6 — Nitro outbox logic and message submission default unoffered modes and pass /gold as plain text", () => {
    const built = buildQueuedNewChatStartTurnInput({
      chat: {
        commandId: CommandId.make("cmd:1"),
        threadId: ThreadId.make("thread:1"),
        messageId: MessageId.make("msg:1"),
        text: "hello",
        title: "hello",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: GOLD_STANDARD_WIRE_MODE as never,
        projectId: ProjectId.make("proj:1"),
        projectCwd: "/tmp",
        branch: null,
        startFromOrigin: false,
        createdAt: "2026-12-28T00:00:00.000Z",
      },
      workspace: { workspaceMode: "local", branch: null, worktreePath: null },
      uploadedReferences: [],
    });
    assert.strictEqual(built.interactionMode, "default");
    assert.strictEqual(built.bootstrap.createThread.interactionMode, "default");

    const sub = resolveNitroThreadMessageSubmission({
      text: GOLD_STANDARD_SLASH_COMMAND,
      composerInteractionMode: GOLD_STANDARD_WIRE_MODE as never,
      threadInteractionMode: GOLD_STANDARD_WIRE_MODE as never,
      hasAttachmentsOrContext: false,
    });
    assert.deepStrictEqual(sub, {
      kind: "send",
      text: GOLD_STANDARD_SLASH_COMMAND,
      interactionMode: "default",
      modeChanged: false,
    });
  });

  it("Part 6 ATTACK — Nitro threadOutbox.ts uses Schema.is(QueuedNewChat) which drops pre-existing saved chats with unoffered interactionMode instead of decoding to default", () => {
    const savedOnDisk = {
      environmentId: "env:nitro",
      threadId: "thread:saved-offline",
      messageId: "msg:saved-offline",
      commandId: "cmd:saved-offline",
      text: "Offline task queued while Gold Standard existed",
      title: "Offline task",
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: GOLD_STANDARD_WIRE_MODE,
      projectId: "proj:nitro",
      createdAt: "2026-12-28T00:00:00.000Z",
    };
    const isQueuedNewChat = Schema.is(QueuedNewChatSubset);
    const decodeQueuedNewChat = Schema.decodeUnknownOption(QueuedNewChatSubset);
    // Decode succeeds and normalizes to "default", proving the data is valid on ingress:
    const decoded = decodeQueuedNewChat(savedOnDisk);
    assert.strictEqual(decoded._tag, "Some");
    if (decoded._tag === "Some") {
      assert.strictEqual(decoded.value.interactionMode, "default");
    }
    // BUG IN apps/mobile-nitro/src/state/threadOutbox.ts:475:
    // saved.value.chats.filter(isQueuedNewChat) uses Schema.is (Type-side check), which returns FALSE!
    assert.strictEqual(
      isQueuedNewChat(savedOnDisk),
      true,
      "Schema.is(QueuedNewChat) returned false for saved gold-standard outbox chat, so startThreadOutbox() silently drops it instead of loading as default",
    );
  });
});
