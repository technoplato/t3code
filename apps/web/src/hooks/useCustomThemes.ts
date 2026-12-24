import { useSyncExternalStore } from "react";

import {
  getCustomThemes,
  getThemeDefinition,
  subscribeToCustomThemes,
  type ThemeDefinition,
} from "../themePalette";

const EMPTY_CUSTOM_THEMES: readonly [] = [];

export function useCustomThemes() {
  return useSyncExternalStore(subscribeToCustomThemes, getCustomThemes, () => EMPTY_CUSTOM_THEMES);
}

/** Tracks one theme through custom and published theme changes. */
export function useThemeDefinition(themeId: string | null | undefined): ThemeDefinition | null {
  return useSyncExternalStore(
    subscribeToCustomThemes,
    () => (themeId ? getThemeDefinition(themeId) : null),
    () => null,
  );
}
