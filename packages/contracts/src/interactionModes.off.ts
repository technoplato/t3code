import type { InteractionModesSeam } from "./interactionModes.surface.ts";

export const interactionModes: InteractionModesSeam = {
  offered: [
    { value: "default", rank: 1, inheritedByChildren: true, allowedInPiSession: true },
    { value: "plan", rank: 0, inheritedByChildren: true, allowedInPiSession: false },
  ],
};
