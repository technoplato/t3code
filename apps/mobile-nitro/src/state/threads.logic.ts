import { resolveInteractionModePromptSubmission } from "@t3tools/client-runtime/interaction-mode";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";

export function resolveNitroThreadMessageSubmission(input: {
  readonly text: string;
  readonly composerInteractionMode: ProviderInteractionMode | undefined;
  readonly threadInteractionMode: ProviderInteractionMode;
  readonly hasAttachmentsOrContext: boolean;
}) {
  return resolveInteractionModePromptSubmission({
    text: input.text,
    currentMode: input.composerInteractionMode ?? input.threadInteractionMode,
    hasAttachmentsOrContext: input.hasAttachmentsOrContext,
  });
}
