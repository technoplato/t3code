import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";

export interface InteractionModeInstructionsSeam {
  readonly instructionsForMode: (
    mode: ProviderInteractionMode | undefined,
    hasT3Mcp: boolean,
  ) => string | undefined;
  readonly needsResetFromMode: (previousMode: ProviderInteractionMode | undefined) => boolean;
  readonly codexAdditionalContext: (
    mode: ProviderInteractionMode | undefined,
  ) =>
    | Readonly<Record<string, { readonly kind: "application"; readonly value: string }>>
    | undefined;
  readonly claudePolicyTag: (mode: ProviderInteractionMode | undefined) => string | undefined;
  readonly piExtensionModeInstructions: Readonly<Record<string, string>>;
}
