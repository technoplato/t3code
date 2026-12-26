import { useAtomValue } from "@effect/atom-react";
import { resolveWindowTheme } from "@t3tools/client-runtime/state/project-theme";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { getMobileThemeAppearances } from "@t3tools/shared/mobileTheme";
import { publishedThemeDefinitions } from "@t3tools/shared/themeFile";
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import * as Atom from "effect/reactivity/Atom";
import { useMemo, type ReactNode } from "react";

import { environmentPresentations } from "../state/environments.ts";
import { preferencesAtom } from "../state/preferences.ts";
import { environmentProjects } from "../state/threads.ts";
import { ProjectThemeContext, resolveProjectTheme, useAppAppearance } from "./theme.ts";

const NO_PROJECT = Atom.make<EnvironmentProject | null>(null);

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
    props.projectRef === null ? NO_PROJECT : environmentProjects.projectAtom(props.projectRef),
  );
  const publishedThemes = usePublishedEnvironmentThemes();
  const resolved = resolveWindowTheme({
    appTheme: { themeId: appThemeId, appearance },
    requestedAppearance: appearance,
    enabled: projectThemesEnabled,
    projectThemeId: project?.themeId ?? null,
    appearancesOf: (id) => getMobileThemeAppearances(id, publishedThemes),
  });

  const overrideTheme = useMemo(() => {
    if (resolved.source !== "project") return null;
    return resolveProjectTheme(resolved.themeId, resolved.appearance, publishedThemes);
  }, [publishedThemes, resolved.appearance, resolved.source, resolved.themeId]);

  // Keep the provider mounted when overrideTheme is null so switching between themed and
  // unthemed projects never unmounts draft or thread screens.
  return (
    <ProjectThemeContext.Provider value={overrideTheme}>
      {props.children}
    </ProjectThemeContext.Provider>
  );
}
