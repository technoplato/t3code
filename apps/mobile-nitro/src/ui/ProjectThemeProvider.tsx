import { useAtomValue } from "@effect/atom-react";
import { resolveWindowTheme } from "@t3tools/client-runtime/state/project-theme";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { getMobileThemeAppearances } from "@t3tools/shared/mobileTheme";
import { publishedThemeDefinitions } from "@t3tools/shared/themeFile";
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import { useMemo, type ReactNode } from "react";

import { environmentPresentations } from "../state/environments.ts";
import { preferencesAtom } from "../state/preferences.ts";
import { projectAtomOrNone } from "../state/threads.ts";
import { ProjectThemeContext, resolveProjectTheme, useAppAppearance } from "./theme.ts";

export function usePublishedEnvironmentThemes(): ReadonlyArray<ThemeDefinition> {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  return useMemo(() => {
    const byId = new Map<string, ThemeDefinition>();
    for (const presentation of presentations.values()) {
      for (const def of publishedThemeDefinitions(
        presentation.serverConfig?.environmentThemes ?? [],
      )) {
        if (!byId.has(def.id)) byId.set(def.id, def);
      }
    }
    return [...byId.values()];
  }, [presentations]);
}

/** Applies a project's assigned theme to a Nitro thread or draft screen without touching the sidebar. */
export function ProjectThemeProvider(props: {
  readonly projectRef: ScopedProjectRef | null;
  readonly children: ReactNode;
}) {
  const appearance = useAppAppearance();
  const appThemeId = useAtomValue(preferencesAtom, (preferences) =>
    appearance === "dark" ? preferences.darkThemeId : preferences.lightThemeId,
  );
  const projectThemesEnabled = useAtomValue(
    preferencesAtom,
    (preferences) => preferences.projectThemesEnabled,
  );
  const project = useAtomValue(
    projectAtomOrNone(props.projectRef?.environmentId, props.projectRef?.projectId),
  );
  const publishedThemes = usePublishedEnvironmentThemes();
  const resolved = resolveWindowTheme({
    appTheme: { themeId: appThemeId, appearance },
    requestedAppearance: appearance,
    enabled: projectThemesEnabled,
    projectThemeId: project?.themeId,
    appearancesOf: (themeId) => getMobileThemeAppearances(themeId, publishedThemes),
  });

  const overrideTheme = useMemo(() => {
    if (resolved.source !== "project") return null;
    return resolveProjectTheme(resolved.themeId, resolved.appearance, publishedThemes);
  }, [publishedThemes, resolved.source, resolved.themeId, resolved.appearance]);

  if (overrideTheme === null) return props.children;
  return (
    <ProjectThemeContext.Provider value={overrideTheme}>
      {props.children}
    </ProjectThemeContext.Provider>
  );
}
