import type { NitroInteractionModeUiSeam } from "./interactionModeUi.surface.tsx";

const EMPTY_TOGGLES: ReadonlyArray<never> = [];

export const interactionModeUi: NitroInteractionModeUiSeam = {
  extraInteractionModeToggles: EMPTY_TOGGLES,
  extraModeToggleToastTitle: () => null,
  InteractionModeStatusCard: () => null,
};
