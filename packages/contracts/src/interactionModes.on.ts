import { GOLD_STANDARD_WIRE_MODE } from "./goldStandardStrings.on.ts";
import { ExtraInteractionMode, type InteractionModesSeam } from "./interactionModes.surface.ts";

export const GOLD_STANDARD_INTERACTION_MODE = ExtraInteractionMode.make(GOLD_STANDARD_WIRE_MODE);

export const interactionModes: InteractionModesSeam = {
  offered: [
    { value: "default", rank: 1, inheritedByChildren: true, allowedInPiSession: true },
    { value: "plan", rank: 0, inheritedByChildren: true, allowedInPiSession: false },
    {
      value: GOLD_STANDARD_INTERACTION_MODE,
      rank: 1,
      inheritedByChildren: false,
      allowedInPiSession: true,
    },
  ],
};
