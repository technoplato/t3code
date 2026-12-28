import { GOLD_STANDARD_INTERACTION_MODE } from "@t3tools/client-runtime/interaction-mode.on";
import { GOLD_STANDARD_WIRE_MODE } from "@t3tools/contracts/goldStandardStrings.on";
import { msg } from "gt-i18n";

import { GoldStandardStatusCard } from "./GoldStandardStatusCard.on.tsx";
import type { NitroInteractionModeUiSeam } from "./interactionModeUi.surface.tsx";

const GOLD_STANDARD_LABEL = msg("Gold Standard");
const GOLD_STANDARD_ENABLED_TOAST = msg("Gold Standard mode enabled");
const GOLD_STANDARD_DISABLED_TOAST = msg("Gold Standard mode turned off");

export const interactionModeUi: NitroInteractionModeUiSeam = {
  extraInteractionModeToggles: [
    {
      key: GOLD_STANDARD_WIRE_MODE,
      mode: GOLD_STANDARD_INTERACTION_MODE,
      label: (m) => m(GOLD_STANDARD_LABEL),
    },
  ],
  extraModeToggleToastTitle: (nextMode, m) =>
    m(
      nextMode === GOLD_STANDARD_INTERACTION_MODE
        ? GOLD_STANDARD_ENABLED_TOAST
        : GOLD_STANDARD_DISABLED_TOAST,
    ),
  InteractionModeStatusCard: GoldStandardStatusCard,
};
