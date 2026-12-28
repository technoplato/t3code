import type { InteractionModeClientSeam } from "./interactionMode.surface.ts";

export const interactionModeClient: InteractionModeClientSeam = {
  extraModes: [],
  isExtraInteractionMode: () => false,
  effectiveThreadInteractionMode: (mode) => (mode === "plan" ? "plan" : "default"),
  resolveUserSendInteractionMode: () => "default",
  toggleExtraInteractionMode: () => "default",
  resolvePromptSubmission: (input) => ({
    kind: "send",
    text: input.text,
    interactionMode: "default",
    modeChanged: false,
  }),
};
