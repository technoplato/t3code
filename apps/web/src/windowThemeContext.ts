import type { ThemeAppearance } from "@t3tools/shared/themePalettes";
import { createContext } from "react";

export interface WindowThemeContextValue {
  readonly themeId: string;
  readonly appearance: ThemeAppearance;
  readonly source: "app" | "project";
  readonly projectName: string | null;
  readonly previewing: boolean;
}

/**
 * Provided by pop-out windows (and read by `useWindowTheme` / `useRenderedAppearance`)
 * so every thread window paints and queries its own resolved project theme independently.
 */
export const WindowThemeContext = createContext<WindowThemeContextValue | null>(null);
