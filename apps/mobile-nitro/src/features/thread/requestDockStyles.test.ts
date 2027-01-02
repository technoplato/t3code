import { describe, expect, it } from "vite-plus/test";

import { getRequestDockStyles } from "./requestDockStyles.ts";
import type { Theme } from "../../ui/theme.ts";

function fakeTheme(overrides: Partial<Theme>): Theme {
  return {
    screen: "#ffffff",
    borderSubtle: "rgba(0, 0, 0, 0.12)",
    cardAlt: "#f6f5f2",
    border: "#d8d5ce",
    icon: "#1c1917",
    iconSubtle: "#78716c",
    ...overrides,
  } as Theme;
}

describe("getRequestDockStyles", () => {
  it("caches style objects per theme instance to avoid per-render allocation", () => {
    const light = fakeTheme({});
    const dark = fakeTheme({
      screen: "#0d0d10",
      cardAlt: "#17171c",
      border: "#2e2e36",
      borderSubtle: "rgba(255, 255, 255, 0.14)",
    });

    const first = getRequestDockStyles(light);
    const second = getRequestDockStyles(light);
    const darkStyles = getRequestDockStyles(dark);

    expect(second).toBe(first);
    expect(second.dockTray).toBe(first.dockTray);
    expect(second.unifiedCard).toBe(first.unifiedCard);
    expect(darkStyles).not.toBe(first);
    expect(first.dockTray.background).toBe("#ffffff");
    expect(darkStyles.dockTray.background).toBe("#0d0d10");
  });
});
