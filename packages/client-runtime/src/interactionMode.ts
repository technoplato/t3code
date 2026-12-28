import { interactionModeClient } from "./interactionMode.off.ts";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  parseProviderInteractionMode,
  type InteractionModeClientSeam,
  type InteractionModePromptSubmission,
} from "./interactionMode.surface.ts";

export {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  parseProviderInteractionMode,
  type InteractionModeClientSeam,
  type InteractionModePromptSubmission,
};

export const EXTRA_INTERACTION_MODES = interactionModeClient.extraModes;
export const hasExtraInteractionModes = () => interactionModeClient.extraModes.length > 0;
export const isExtraInteractionMode = interactionModeClient.isExtraInteractionMode;
export const effectiveThreadInteractionMode = interactionModeClient.effectiveThreadInteractionMode;
export const resolveUserSendInteractionMode = interactionModeClient.resolveUserSendInteractionMode;
export const toggleExtraInteractionMode = interactionModeClient.toggleExtraInteractionMode;
export const resolveInteractionModePromptSubmission = interactionModeClient.resolvePromptSubmission;
