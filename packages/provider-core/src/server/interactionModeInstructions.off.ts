import type { InteractionModeInstructionsSeam } from "./interactionModeInstructions.surface.ts";

export const interactionModeInstructions: InteractionModeInstructionsSeam = {
  instructionsForMode: () => undefined,
  needsResetFromMode: () => false,
  codexAdditionalContext: () => undefined,
  claudePolicyTag: () => undefined,
  piExtensionModeInstructions: {},
};
