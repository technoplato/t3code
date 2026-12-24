import { BUILT_IN_THEMES, type ThemeDefinition } from "@t3tools/shared/themePalettes";

import { useCustomThemes } from "../../hooks/useCustomThemes";
import { useEnvironmentThemeDefinitions } from "../../hooks/useEnvironmentTheme";
import {
  getThemeCardDefinition,
  STANDARD_THEME_CARDS,
  type ThemeCardDefinition,
} from "./ThemePreviewCircles";

export type ProjectThemeSourceKind = "standard" | "built-in" | "published" | "custom";

export interface ProjectThemeOption {
  readonly id: string;
  readonly label: string;
  readonly source: ProjectThemeSourceKind;
  readonly previews: ThemeCardDefinition["previews"];
  readonly searchAliases: ReadonlyArray<string>;
}

const THEME_SEARCH_ALIASES: Readonly<Record<string, ReadonlyArray<string>>> = {
  "black-flag": ["black-flag", "black flag", "silvia", "obsidian", "chrome"],
  scribe: ["scribe", "gilded plum", "plum", "gold", "umber"],
  "t3-code": ["t3-code", "t3 code", "standard", "stock"],
};

export function buildProjectThemeOptions(input: {
  readonly customThemes: ReadonlyArray<ThemeDefinition>;
  readonly environmentThemes: ReadonlyArray<ThemeDefinition>;
}): ReadonlyArray<ProjectThemeOption> {
  const seen = new Set<string>();
  const options: ProjectThemeOption[] = [];

  const pushDefinition = (definition: ThemeDefinition, source: ProjectThemeSourceKind) => {
    if (seen.has(definition.id)) return;
    seen.add(definition.id);
    const card = getThemeCardDefinition(definition);
    options.push({
      id: definition.id,
      label: card.label,
      source,
      previews: card.previews,
      searchAliases: THEME_SEARCH_ALIASES[definition.id] ?? [definition.id],
    });
  };

  const standard = STANDARD_THEME_CARDS[0]!;
  seen.add("t3-code");
  options.push({
    id: "t3-code",
    label: standard.label,
    source: "standard",
    previews: standard.previews,
    searchAliases: THEME_SEARCH_ALIASES["t3-code"]!,
  });

  for (const definition of BUILT_IN_THEMES) pushDefinition(definition, "built-in");
  for (const definition of input.environmentThemes) pushDefinition(definition, "published");
  for (const definition of input.customThemes) pushDefinition(definition, "custom");

  return options;
}

/** Ordered list of all selectable per-project themes available in this browser. */
export function useProjectThemeOptions(): ReadonlyArray<ProjectThemeOption> {
  const customThemes = useCustomThemes();
  const environmentThemes = useEnvironmentThemeDefinitions();
  return buildProjectThemeOptions({ customThemes, environmentThemes });
}

export function findProjectThemeOption(
  options: ReadonlyArray<ProjectThemeOption>,
  themeId: string | null | undefined,
): ProjectThemeOption | null {
  if (!themeId) return null;
  return options.find((option) => option.id === themeId) ?? null;
}
