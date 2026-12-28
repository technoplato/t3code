import { resolveGoldStandardPromptSubmissionForSettings } from "@t3tools/client-runtime/interaction-mode";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import type { ServerSettings } from "@t3tools/contracts/settings";

export function resolveNitroThreadMessageSubmission(input: {
  readonly text: string;
  readonly composerInteractionMode: ProviderInteractionMode | undefined;
  readonly threadInteractionMode: ProviderInteractionMode;
  readonly hasAttachmentsOrContext: boolean;
  readonly serverSettings: Pick<ServerSettings, "goldStandardEnabled"> | null | undefined;
}) {
  return resolveGoldStandardPromptSubmissionForSettings({
    text: input.text,
    currentMode: input.composerInteractionMode ?? input.threadInteractionMode,
    hasAttachmentsOrContext: input.hasAttachmentsOrContext,
    settings: input.serverSettings,
  });
}
