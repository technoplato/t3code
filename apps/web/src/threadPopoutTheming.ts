import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import {
  clearSyncedWindowChrome,
  syncBrowserChromeTheme,
  syncDesktopWindowChrome,
} from "./hooks/useTheme";
import { applyThemePalette, resolveWindowChrome } from "./themePalette";
import type { ThreadPopoutTheme, ThreadPopoutTheming } from "./threadPopoutStore";
import { resolvePopoutWindowThemeSync } from "./windowTheme";

const preferenceOf = ({ themeId, appearance }: ThreadPopoutTheme) =>
  themeId === "t3-code" ? appearance : themeId;

const chromeOf = (theme: ThreadPopoutTheme) =>
  resolveWindowChrome(preferenceOf(theme), theme.appearance);

export const threadPopoutTheming: ThreadPopoutTheming = {
  initialTheme: (threadRef: ScopedThreadRef) => resolvePopoutWindowThemeSync(threadRef),
  prepareChrome: async (name, theme) => {
    await window.desktopBridge?.setWindowChrome?.({ popout: name, chrome: chromeOf(theme) });
  },
  apply: (child, theme) => {
    applyThemePalette(preferenceOf(theme), theme.appearance, child);
    child.documentElement.classList.toggle("dark", theme.appearance === "dark");
    syncBrowserChromeTheme(child);
  },
  clearChrome: clearSyncedWindowChrome,
};

export function syncThreadPopoutChrome(name: string, theme: ThreadPopoutTheme): void {
  syncDesktopWindowChrome(name, chromeOf(theme));
}
