import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { resolveWindowTheme } from "@t3tools/client-runtime/state/project-theme";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useLocation } from "@tanstack/react-router";
import { useContext, useEffect, useRef, useSyncExternalStore } from "react";

import { useThemeEditorStore } from "./components/settings/themeEditorStore";
import { useComposerDraftStore } from "./composerDraftStore";
import { useCustomThemes } from "./hooks/useCustomThemes";
import { useEnvironmentThemeDefinitions } from "./hooks/useEnvironmentTheme";
import { getClientSettings, useClientSettings } from "./hooks/useSettings";
import { useShownThreadRouteTarget } from "./hooks/useShownThreadRouteTarget";
import {
  getThemeSnapshot,
  setMainWindowThemeOverride,
  useMainWindowThemeOverride,
  useTheme,
} from "./hooks/useTheme";
import { readProject, readThreadShell, useProject, useQuietThreadShell } from "./state/entities";
import { useEnvironmentShellStatus } from "./state/shell";
import {
  findThemeDefinition,
  getThemeDefinition,
  getThemeModes,
  resolveThemeHalf,
  type ThemeAppearance,
  type ThemeDefinition,
  type ThemePreference,
} from "./themePalette";
import { isThreadRouteSnapshotAuthoritative } from "./threadRoutes";
import { WindowThemeContext, type WindowThemeContextValue } from "./windowThemeContext";

export { WindowThemeContext, type WindowThemeContextValue };

const LAST_WINDOW_THEME_STORAGE_KEY = "t3code:last-window-theme:v1";

export interface ProjectThemePreview {
  /** null previews the app theme (clear override). */
  readonly themeId: string | null;
  readonly projectName?: string | null;
}

let projectThemePreview: ProjectThemePreview | null = null;
const previewListeners = new Set<() => void>();

function emitPreviewChange(): void {
  for (const listener of previewListeners) listener();
}

function getProjectThemePreview(): ProjectThemePreview | null {
  return projectThemePreview;
}

export function setProjectThemePreview(next: ProjectThemePreview | null): void {
  if (
    projectThemePreview?.themeId === next?.themeId &&
    projectThemePreview?.projectName === next?.projectName
  ) {
    return;
  }
  projectThemePreview = next;
  emitPreviewChange();
}

export function clearProjectThemePreview(): void {
  setProjectThemePreview(null);
}

function subscribeProjectThemePreview(listener: () => void): () => void {
  previewListeners.add(listener);
  return () => previewListeners.delete(listener);
}

function useProjectThemePreview(): ProjectThemePreview | null {
  return useSyncExternalStore(subscribeProjectThemePreview, getProjectThemePreview, () => null);
}

type ThemeLookup = (theme: ThemePreference) => ThemeDefinition | null;

function useThemeLookup(): ThemeLookup {
  const customThemes = useCustomThemes();
  const environmentThemes = useEnvironmentThemeDefinitions();
  return (theme) => findThemeDefinition(theme, customThemes, environmentThemes);
}

function themeAppearances(
  themeId: string,
  lookup: ThemeLookup,
): ReadonlyArray<ThemeAppearance> | null {
  if (themeId === "t3-code") return ["light", "dark"];
  const definition = lookup(themeId);
  return definition ? getThemeModes(definition) : null;
}

function resolveAppThemeId(
  theme: string,
  halves: ReturnType<typeof getThemeSnapshot>["themeHalves"],
  resolvedTheme: ThemeAppearance,
  lookup: ThemeLookup,
): string {
  const active = resolveThemeHalf(theme, halves, resolvedTheme);
  return lookup(active)?.id ?? "t3-code";
}

function resolveRequestedAppearance(
  appearanceMode: "light" | "dark" | "system",
  systemDark: boolean,
): ThemeAppearance {
  return appearanceMode === "system" ? (systemDark ? "dark" : "light") : appearanceMode;
}

function persistLastWindowTheme(path: string, themeId: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (themeId === null) {
      window.localStorage.removeItem(LAST_WINDOW_THEME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(LAST_WINDOW_THEME_STORAGE_KEY, JSON.stringify({ path, themeId }));
    }
  } catch {
    // Storage failures simply fall back to the app theme on cold boot.
  }
}

/** Synchronously resolves a pop-out's initial theme before `window.open` creates its frame. */
export function resolvePopoutWindowThemeSync(threadRef: ScopedThreadRef): WindowThemeContextValue {
  const snapshot = getThemeSnapshot();
  const appThemeId = resolveAppThemeId(
    snapshot.theme,
    snapshot.themeHalves,
    snapshot.resolvedTheme,
    getThemeDefinition,
  );
  const requestedAppearance = resolveRequestedAppearance(
    snapshot.appearanceMode,
    snapshot.systemDark,
  );
  const shell = readThreadShell(threadRef);
  const project = shell ? readProject(scopeProjectRef(shell.environmentId, shell.projectId)) : null;
  const resolved = resolveWindowTheme({
    appTheme: { themeId: appThemeId, appearance: snapshot.resolvedTheme },
    requestedAppearance,
    enabled: getClientSettings().projectThemesEnabled,
    projectThemeId: project?.themeId,
    appearancesOf: (themeId) => themeAppearances(themeId, getThemeDefinition),
  });
  return {
    ...resolved,
    projectName: project?.title ?? null,
    previewing: false,
  };
}

/** Reactive resolved theme for an independent pop-out window. */
export function usePopoutWindowTheme(
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null,
): WindowThemeContextValue {
  const { theme, resolvedTheme, systemDark, appearanceMode, themeHalves } = useTheme();
  const lookup = useThemeLookup();
  const projectThemesEnabled = useClientSettings((settings) => settings.projectThemesEnabled);
  const project = useProject(
    environmentId !== null && projectId !== null ? scopeProjectRef(environmentId, projectId) : null,
  );
  const appThemeId = resolveAppThemeId(theme, themeHalves, resolvedTheme, lookup);
  const requestedAppearance = resolveRequestedAppearance(appearanceMode, systemDark);
  const resolved = resolveWindowTheme({
    appTheme: { themeId: appThemeId, appearance: resolvedTheme },
    requestedAppearance,
    enabled: projectThemesEnabled,
    projectThemeId: project?.themeId,
    appearancesOf: (themeId) => themeAppearances(themeId, lookup),
  });
  return {
    ...resolved,
    projectName: project?.title ?? null,
    previewing: false,
  };
}

/** Effective theme painted in the current window (main window or thread pop-out). */
export function useWindowTheme(): WindowThemeContextValue {
  const popoutTheme = useContext(WindowThemeContext);
  const { theme, resolvedTheme, themeHalves } = useTheme();
  const lookup = useThemeLookup();
  const override = useMainWindowThemeOverride();
  if (popoutTheme) return popoutTheme;
  if (override && override.source === "project") {
    return {
      themeId: override.themeId,
      appearance: override.appearance,
      source: override.source,
      projectName: override.projectName,
      previewing: override.previewing,
    };
  }
  return {
    themeId: resolveAppThemeId(theme, themeHalves, resolvedTheme, lookup),
    appearance: resolvedTheme,
    source: "app",
    projectName: null,
    previewing: false,
  };
}

/** Active project shown in the main window (including under Settings / Usage modals). */
export function useActiveWindowProject() {
  const { shownTarget } = useShownThreadRouteTarget();
  const serverShell = useQuietThreadShell(
    shownTarget?.kind === "server" ? shownTarget.threadRef : null,
  );
  const draftSession = useComposerDraftStore((state) =>
    shownTarget?.kind === "draft"
      ? (state.draftThreadsByThreadKey[shownTarget.draftId] ?? null)
      : null,
  );
  const projectRef =
    shownTarget?.kind === "server"
      ? serverShell
        ? scopeProjectRef(serverShell.environmentId, serverShell.projectId)
        : null
      : shownTarget?.kind === "draft" && draftSession
        ? scopeProjectRef(draftSession.environmentId, draftSession.projectId)
        : null;
  const project = useProject(projectRef);
  const shellStatus = useEnvironmentShellStatus(
    shownTarget?.kind === "server" ? shownTarget.threadRef.environmentId : null,
  );
  const loading =
    shownTarget?.kind === "server" &&
    serverShell === null &&
    !isThreadRouteSnapshotAuthoritative(shellStatus);
  return { project, loading, shownTarget };
}

/** Keeps the main window's painted theme, native chrome, and cold-boot cache in sync. */
export function MainWindowThemeCoordinator() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const { project, loading } = useActiveWindowProject();
  const { theme, resolvedTheme, systemDark, appearanceMode, themeHalves } = useTheme();
  const lookup = useThemeLookup();
  const projectThemesEnabled = useClientSettings((settings) => settings.projectThemesEnabled);
  const preview = useProjectThemePreview();
  const themeEditorOpen = useThemeEditorStore((store) => store.session !== null);
  const hasResolvedRef = useRef(false);

  const appThemeId = resolveAppThemeId(theme, themeHalves, resolvedTheme, lookup);
  const requestedAppearance = resolveRequestedAppearance(appearanceMode, systemDark);
  const activePreview = themeEditorOpen ? null : preview;
  const effectiveProjectThemeId =
    activePreview !== null ? activePreview.themeId : (project?.themeId ?? null);
  const resolved = resolveWindowTheme({
    appTheme: { themeId: appThemeId, appearance: resolvedTheme },
    requestedAppearance,
    enabled: activePreview !== null ? true : projectThemesEnabled,
    projectThemeId: effectiveProjectThemeId,
    appearancesOf: (themeId) => themeAppearances(themeId, lookup),
  });

  const { themeId, appearance, source } = resolved;
  const projectName = activePreview?.projectName ?? project?.title ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies the resolved per-project window theme to the DOM, desktop chrome, and cold-boot cache
  useEffect(() => {
    if (loading && activePreview === null && hasResolvedRef.current) {
      return;
    }
    hasResolvedRef.current = true;
    setMainWindowThemeOverride(
      { themeId, appearance, source, projectName, previewing: activePreview !== null },
      { suppressTransitions: true },
    );
    if (activePreview === null) {
      persistLastWindowTheme(
        pathname,
        projectThemesEnabled && source === "project" ? themeId : null,
      );
    }
  }, [
    loading,
    activePreview,
    pathname,
    projectThemesEnabled,
    themeId,
    appearance,
    source,
    projectName,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the main window project override if the app shell unmounts
  useEffect(() => () => setMainWindowThemeOverride(null, { suppressTransitions: true }), []);

  return null;
}
