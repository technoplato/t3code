import { effectiveThreadInteractionMode } from "@t3tools/client-runtime/interaction-mode";
import type { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { restoreAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";

export interface QueuedNewChatStartTurnSource {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly text: string;
  readonly title: string;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly projectId: ProjectId;
  readonly projectCwd: string;
  readonly branch: string | null;
  readonly startFromOrigin: boolean;
  readonly repositories?: ReadonlyArray<string> | undefined;
  readonly context?: OrchestrationMessageContext | undefined;
  readonly createdAt: string;
}

export function buildQueuedNewChatStartTurnInput(input: {
  readonly chat: QueuedNewChatStartTurnSource;
  readonly workspace: {
    readonly workspaceMode: "local" | "worktree";
    readonly branch: string | null;
    readonly worktreePath: string | null;
  };
  readonly uploadedReferences: ReadonlyArray<ChatAttachment>;
}) {
  const { chat, workspace, uploadedReferences } = input;
  const isWorktree = workspace.workspaceMode === "worktree";
  const interactionMode = effectiveThreadInteractionMode(chat.interactionMode);
  return {
    commandId: chat.commandId,
    creationSource: "mobile" as const,
    threadId: chat.threadId,
    message: {
      messageId: chat.messageId,
      role: "user" as const,
      text: restoreAttachmentOnlyBootstrapPrompt(chat.text, uploadedReferences.length > 0),
      attachments: uploadedReferences,
      ...(chat.context ? { context: chat.context } : {}),
    },
    modelSelection: chat.modelSelection,
    titleSeed: chat.title,
    runtimeMode: chat.runtimeMode,
    interactionMode,
    bootstrap: {
      createThread: {
        projectId: chat.projectId,
        title: chat.title,
        modelSelection: chat.modelSelection,
        runtimeMode: chat.runtimeMode,
        interactionMode,
        branch: workspace.branch,
        worktreePath: workspace.worktreePath,
        createdAt: chat.createdAt,
      },
      ...(isWorktree
        ? {
            prepareWorktree: {
              projectCwd: chat.projectCwd,
              baseBranch: chat.branch ?? "HEAD",
              ...(chat.startFromOrigin ? { startFromOrigin: true } : {}),
              ...(chat.repositories === undefined
                ? {}
                : { repositories: chat.repositories.map((path) => ({ path })) }),
            },
            runSetupScript: true,
          }
        : {}),
    },
    createdAt: chat.createdAt,
  };
}
