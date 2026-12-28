import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  isOfferedInteractionMode,
  type ProviderInteractionMode,
} from "@t3tools/contracts/providerPolicy";

export type InteractionModePromptSubmission =
  | {
      readonly kind: "toggle-only";
      readonly nextMode: ProviderInteractionMode;
    }
  | {
      readonly kind: "send";
      readonly text: string;
      readonly interactionMode: ProviderInteractionMode;
      readonly modeChanged: boolean;
    };

export interface InteractionModeClientSeam {
  readonly extraModes: ReadonlyArray<ProviderInteractionMode>;
  readonly isExtraInteractionMode: (mode: ProviderInteractionMode | null | undefined) => boolean;
  readonly effectiveThreadInteractionMode: (
    mode: ProviderInteractionMode | null | undefined,
  ) => ProviderInteractionMode;
  readonly resolveUserSendInteractionMode: (
    mode: ProviderInteractionMode | null | undefined,
  ) => ProviderInteractionMode;
  readonly toggleExtraInteractionMode: (
    mode: ProviderInteractionMode | null | undefined,
  ) => ProviderInteractionMode;
  readonly resolvePromptSubmission: (input: {
    readonly text: string;
    readonly currentMode: ProviderInteractionMode;
    readonly hasAttachmentsOrContext: boolean;
  }) => InteractionModePromptSubmission;
}

export function parseProviderInteractionMode(value: unknown): ProviderInteractionMode | null {
  return isOfferedInteractionMode(value) ? value : null;
}

export { DEFAULT_PROVIDER_INTERACTION_MODE };
