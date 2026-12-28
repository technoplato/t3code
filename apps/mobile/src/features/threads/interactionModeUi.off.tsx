import type { MobileInteractionModeUiSeam } from "./interactionModeUi.surface";

const EMPTY_TOGGLES: ReadonlyArray<never> = [];

export const interactionModeUi: MobileInteractionModeUiSeam = {
  extraInteractionModeToggles: EMPTY_TOGGLES,
  extraModeToggleToastTitle: () => null,
  InteractionModeStatusStrip: () => null,
};
