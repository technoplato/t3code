import {
  GOLD_STANDARD_CODEX_CONTEXT_KEY,
  GOLD_STANDARD_MODE_INSTRUCTIONS,
  GOLD_STANDARD_NO_MCP_INSTRUCTIONS,
  GOLD_STANDARD_WIRE_MODE,
} from "@t3tools/contracts/goldStandardStrings.on";
import { GOLD_STANDARD_INTERACTION_MODE } from "@t3tools/contracts/interactionModes.on";

import type { InteractionModeInstructionsSeam } from "./interactionModeInstructions.surface.ts";

export const interactionModeInstructions: InteractionModeInstructionsSeam = {
  instructionsForMode: (mode, hasT3Mcp) =>
    mode === GOLD_STANDARD_INTERACTION_MODE
      ? hasT3Mcp
        ? GOLD_STANDARD_MODE_INSTRUCTIONS
        : GOLD_STANDARD_NO_MCP_INSTRUCTIONS
      : undefined,
  needsResetFromMode: (previousMode) => previousMode === GOLD_STANDARD_INTERACTION_MODE,
  codexAdditionalContext: (mode) =>
    mode === GOLD_STANDARD_INTERACTION_MODE
      ? {
          [GOLD_STANDARD_CODEX_CONTEXT_KEY]: {
            kind: "application" as const,
            value: GOLD_STANDARD_MODE_INSTRUCTIONS,
          },
        }
      : undefined,
  claudePolicyTag: (mode) =>
    mode === GOLD_STANDARD_INTERACTION_MODE ? GOLD_STANDARD_WIRE_MODE : undefined,
  piExtensionModeInstructions: {
    [GOLD_STANDARD_WIRE_MODE]: GOLD_STANDARD_MODE_INSTRUCTIONS.trim(),
  },
};
