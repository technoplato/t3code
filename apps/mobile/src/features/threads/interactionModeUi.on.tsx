import { GOLD_STANDARD_INTERACTION_MODE } from "@t3tools/client-runtime/interaction-mode.on";
import { GOLD_STANDARD_WIRE_MODE } from "@t3tools/contracts/goldStandardStrings.on";
import { msg } from "gt-react-native";

import { GoldStandardStatusStrip } from "./GoldStandardStatusStrip.on";
import type { MobileInteractionModeUiSeam } from "./interactionModeUi.surface";

const GOLD_STANDARD_LABEL = msg("Gold Standard");
const GOLD_STANDARD_ENABLED_TOAST = msg("Gold Standard mode enabled");
const GOLD_STANDARD_DISABLED_TOAST = msg("Gold Standard mode turned off");

export const interactionModeUi: MobileInteractionModeUiSeam = {
  extraInteractionModeToggles: [
    {
      id: GOLD_STANDARD_WIRE_MODE,
      mode: GOLD_STANDARD_INTERACTION_MODE,
      label: (m) => m(GOLD_STANDARD_LABEL),
    },
  ],
  extraModeToggleToastTitle: (nextMode, resolve) =>
    resolve(
      nextMode === GOLD_STANDARD_INTERACTION_MODE
        ? GOLD_STANDARD_ENABLED_TOAST
        : GOLD_STANDARD_DISABLED_TOAST,
    ),
  InteractionModeStatusStrip: GoldStandardStatusStrip,
};
