import type { ThemeAppearance } from "@t3tools/shared/themePalettes";

export interface ResolvedWindowTheme {
  readonly themeId: string;
  readonly appearance: ThemeAppearance;
  readonly source: "app" | "project";
}

export function resolveWindowTheme(input: {
  /** After light/dark halves are applied. */
  readonly appTheme: { readonly themeId: string; readonly appearance: ThemeAppearance };
  /** The user's appearance mode, with system already resolved. */
  readonly requestedAppearance: ThemeAppearance;
  readonly enabled: boolean;
  readonly projectThemeId: string | null | undefined;
  /** null when this client cannot resolve the id. */
  readonly appearancesOf: (themeId: string) => ReadonlyArray<ThemeAppearance> | null;
}): ResolvedWindowTheme {
  const { appTheme, projectThemeId } = input;
  const app: ResolvedWindowTheme = { ...appTheme, source: "app" };
  if (!input.enabled || projectThemeId == null) return app;
  const appearances = input.appearancesOf(projectThemeId);
  if (!appearances?.length) return app;
  const appearance = appearances.includes(input.requestedAppearance)
    ? input.requestedAppearance
    : appearances[0]!;
  return { themeId: projectThemeId, appearance, source: "project" };
}

export type ProjectGroupThemeState =
  | { readonly kind: "default" }
  | { readonly kind: "uniform"; readonly themeId: string }
  | { readonly kind: "mixed" };

export function projectGroupThemeState(
  members: ReadonlyArray<{ readonly themeId?: string | null | undefined }>,
): ProjectGroupThemeState {
  if (members.length === 0) return { kind: "default" };
  const first = members[0]!.themeId ?? null;
  for (let index = 1; index < members.length; index += 1) {
    if ((members[index]!.themeId ?? null) !== first) return { kind: "mixed" };
  }
  return first === null ? { kind: "default" } : { kind: "uniform", themeId: first };
}
