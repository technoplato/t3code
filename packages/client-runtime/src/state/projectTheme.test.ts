import { describe, expect, it } from "vite-plus/test";
import type { ThemeAppearance } from "@t3tools/shared/themePalettes";

import { projectGroupThemeState, resolveWindowTheme } from "./projectTheme.ts";

const APPEARANCES: Record<string, ReadonlyArray<ThemeAppearance>> = {
  "t3-code": ["light", "dark"],
  "black-flag": ["dark", "light"],
  scribe: ["dark", "light"],
  "dark-only": ["dark"],
  "light-only": ["light"],
};

const appearancesOf = (themeId: string) => APPEARANCES[themeId] ?? null;

describe("resolveWindowTheme", () => {
  it.each([
    {
      name: "uses the project theme when enabled and known",
      input: {
        appTheme: { themeId: "iris", appearance: "dark" as const },
        requestedAppearance: "dark" as const,
        enabled: true,
        projectThemeId: "black-flag",
      },
      expected: { themeId: "black-flag", appearance: "dark", source: "project" },
    },
    {
      name: "follows requestedAppearance rather than a dark-only app theme appearance",
      input: {
        appTheme: { themeId: "dark-only", appearance: "dark" as const },
        requestedAppearance: "light" as const,
        enabled: true,
        projectThemeId: "scribe",
      },
      expected: { themeId: "scribe", appearance: "light", source: "project" },
    },
    {
      name: "forces a single-appearance project theme's own appearance",
      input: {
        appTheme: { themeId: "t3-code", appearance: "light" as const },
        requestedAppearance: "light" as const,
        enabled: true,
        projectThemeId: "dark-only",
      },
      expected: { themeId: "dark-only", appearance: "dark", source: "project" },
    },
    {
      name: "treats explicit t3-code as a project override over a tinted app theme",
      input: {
        appTheme: { themeId: "iris", appearance: "dark" as const },
        requestedAppearance: "dark" as const,
        enabled: true,
        projectThemeId: "t3-code",
      },
      expected: { themeId: "t3-code", appearance: "dark", source: "project" },
    },
    {
      name: "falls back to the app theme when disabled",
      input: {
        appTheme: { themeId: "iris", appearance: "dark" as const },
        requestedAppearance: "dark" as const,
        enabled: false,
        projectThemeId: "black-flag",
      },
      expected: { themeId: "iris", appearance: "dark", source: "app" },
    },
    {
      name: "falls back to the app theme when unassigned",
      input: {
        appTheme: { themeId: "iris", appearance: "light" as const },
        requestedAppearance: "light" as const,
        enabled: true,
        projectThemeId: null,
      },
      expected: { themeId: "iris", appearance: "light", source: "app" },
    },
    {
      name: "falls back to the app theme when the project theme id is unknown on this client",
      input: {
        appTheme: { themeId: "grove", appearance: "dark" as const },
        requestedAppearance: "dark" as const,
        enabled: true,
        projectThemeId: "browser-only-custom",
      },
      expected: { themeId: "grove", appearance: "dark", source: "app" },
    },
  ])("$name", ({ input, expected }) => {
    expect(resolveWindowTheme({ ...input, appearancesOf })).toEqual(expected);
  });
});

describe("projectGroupThemeState", () => {
  it("distinguishes default, uniform, and mixed member themes", () => {
    expect(projectGroupThemeState([])).toEqual({ kind: "default" });
    expect(projectGroupThemeState([{ themeId: null }, { themeId: undefined }])).toEqual({
      kind: "default",
    });
    expect(projectGroupThemeState([{ themeId: "black-flag" }, { themeId: "black-flag" }])).toEqual({
      kind: "uniform",
      themeId: "black-flag",
    });
    expect(projectGroupThemeState([{ themeId: "black-flag" }, { themeId: null }])).toEqual({
      kind: "mixed",
    });
    expect(projectGroupThemeState([{ themeId: "black-flag" }, { themeId: "scribe" }])).toEqual({
      kind: "mixed",
    });
  });
});
