import type { InteractionModeUiSeam } from "./interactionModeUi.surface";

const EMPTY_BANNERS: ReadonlyArray<never> = [];
const EMPTY_SLASH_COMMANDS: ReadonlyArray<never> = [];
const EMPTY_PALETTE_ACTIONS: ReadonlyArray<never> = [];

export const interactionModeUi: InteractionModeUiSeam = {
  hasExtraModes: false,
  useExtraModeBannerItems: () => EMPTY_BANNERS,
  ExtraModeChip: () => null,
  ExtraModePermissionsSection: () => null,
  ExtraModePermissionsIndicator: () => null,
  extraModeSlashCommandItems: () => EMPTY_SLASH_COMMANDS,
  extraModeCommandPaletteActions: () => EMPTY_PALETTE_ACTIONS,
  extraModeToggleToastTitle: () => null,
};
