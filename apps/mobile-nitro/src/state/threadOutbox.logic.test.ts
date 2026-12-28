import { describe, expect, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { buildQueuedNewChatStartTurnInput } from "./threadOutbox.logic.ts";

describe("buildQueuedNewChatStartTurnInput", () => {
  it("downgrades a queued gold-standard new chat to default while off", () => {
    const startTurn = buildQueuedNewChatStartTurnInput({
      chat: {
        commandId: CommandId.make("cmd-outbox-1"),
        threadId: ThreadId.make("thread-outbox-1"),
        messageId: MessageId.make("msg-outbox-1"),
        text: "Ship it",
        title: "Ship it",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
        runtimeMode: "full-access",
        interactionMode: "gold-standard",
        projectId: ProjectId.make("project-1"),
        projectCwd: "/repo",
        branch: "main",
        startFromOrigin: false,
        createdAt: "2026-12-28T00:00:00.000Z",
      },
      workspace: {
        workspaceMode: "local",
        branch: "main",
        worktreePath: null,
      },
      uploadedReferences: [],
      serverSettings: { goldStandardEnabled: false },
    });

    expect(startTurn.interactionMode).toBe("default");
    expect(startTurn.bootstrap.createThread.interactionMode).toBe("default");
  });
});
