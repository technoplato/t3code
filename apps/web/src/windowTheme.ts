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
  clearSyncedWindowChrome,
  getMainWindowThemeOverride,
  getThemeSnapshot,
  setMainWindowThemeOverride,
  syncBrowserChromeTheme,
  useTheme,
} from "./hooks/useTheme";
import { readProject, readThreadShell, useProject, useQuietThreadShell } from "./state/entities";
import { useEnvironmentShellStatus } from "./state/shell";
import {
  applyThemePalette,
  getThemeDefinition,
  resolveThemeAppearances,
  resolveThemeHalf,
  resolveWindowChrome,
  type ThemeAppearance,
} from "./themePalette";
import type { ThreadPopoutTheme, ThreadPopoutTheming } from "./threadPopoutStore";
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

function resolveAppThemeId(
  theme: string,
  halves: ReturnType<typeof getThemeSnapshot>["themeHalves"],
  resolvedTheme: ThemeAppearance,
): string {
  const active = resolveThemeHalf(theme, halves, resolvedTheme);
  return getThemeDefinition(active)?.id ?? "t3-code";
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
function resolvePopoutWindowThemeSync(threadRef: ScopedThreadRef): WindowThemeContextValue {
  const snapshot = getThemeSnapshot();
  const appThemeId = resolveAppThemeId(
    snapshot.theme,
    snapshot.themeHalves,
    snapshot.resolvedTheme,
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
    appearancesOf: resolveThemeAppearances,
  });
  return {
    ...resolved,
    projectName: project?.title ?? null,
    previewing: false,
  };
}

function themePreferenceOf({ themeId, appearance }: ThreadPopoutTheme): string {
  return themeId === "t3-code" ? appearance : themeId;
}

/** Everything `openThreadPopout` needs to theme the thread's window. */
export function threadPopoutTheming(threadRef: ScopedThreadRef): ThreadPopoutTheming {
  const initialTheme = resolvePopoutWindowThemeSync(threadRef);
  return {
    initialTheme,
    initialChrome: resolveWindowChrome(themePreferenceOf(initialTheme), initialTheme.appearance),
    paint: (theme, target) => {
      applyThemePalette(themePreferenceOf(theme), theme.appearance, target);
      target.documentElement.classList.toggle("dark", theme.appearance === "dark");
      syncBrowserChromeTheme(target);
    },
    release: clearSyncedWindowChrome,
  };
}

/** Reactive resolved theme for an independent pop-out window. */
export function usePopoutWindowTheme(
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null,
): WindowThemeContextValue {
  const { theme, resolvedTheme, systemDark, appearanceMode, themeHalves } = useTheme();
  useCustomThemes();
  useEnvironmentThemeDefinitions();
  const projectThemesEnabled = useClientSettings((settings) => settings.projectThemesEnabled);
  const project = useProject(
    environmentId !== null && projectId !== null ? scopeProjectRef(environmentId, projectId) : null,
  );
  const appThemeId = resolveAppThemeId(theme, themeHalves, resolvedTheme);
  const requestedAppearance = resolveRequestedAppearance(appearanceMode, systemDark);
  const resolved = resolveWindowTheme({
    appTheme: { themeId: appThemeId, appearance: resolvedTheme },
    requestedAppearance,
    enabled: projectThemesEnabled,
    projectThemeId: project?.themeId,
    appearancesOf: resolveThemeAppearances,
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
  useCustomThemes();
  useEnvironmentThemeDefinitions();
  if (popoutTheme) return popoutTheme;
  const override = getMainWindowThemeOverride();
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
    themeId: resolveAppThemeId(theme, themeHalves, resolvedTheme),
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
  const customThemes = useCustomThemes();
  const environmentThemes = useEnvironmentThemeDefinitions();
  const projectThemesEnabled = useClientSettings((settings) => settings.projectThemesEnabled);
  const preview = useProjectThemePreview();
  const themeEditorOpen = useThemeEditorStore((store) => store.session !== null);
  const lastResolvedRef = useRef<WindowThemeContextValue | null>(null);

  const appThemeId = resolveAppThemeId(theme, themeHalves, resolvedTheme);
  const requestedAppearance = resolveRequestedAppearance(appearanceMode, systemDark);
  const activePreview = themeEditorOpen ? null : preview;
  const effectiveProjectThemeId =
    activePreview !== null ? activePreview.themeId : (project?.themeId ?? null);
  const resolved = resolveWindowTheme({
    appTheme: { themeId: appThemeId, appearance: resolvedTheme },
    requestedAppearance,
    enabled: activePreview !== null ? true : projectThemesEnabled,
    projectThemeId: effectiveProjectThemeId,
    appearancesOf: resolveThemeAppearances,
  });

  const nextValue: WindowThemeContextValue = {
    ...resolved,
    projectName:
      activePreview !== null
        ? (activePreview.projectName ?? project?.title ?? null)
        : (project?.title ?? null),
    previewing: activePreview !== null,
  };
  const activeThemeDefinition =
    environmentThemes.find((candidate) => candidate.id === nextValue.themeId) ??
    customThemes.find((candidate) => candidate.id === nextValue.themeId) ??
    null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies the resolved per-project window theme to the DOM, desktop chrome, and cold-boot cache
  useEffect(() => {
    if (loading && activePreview === null && lastResolvedRef.current !== null) {
      return;
    }
    lastResolvedRef.current = nextValue;
    setMainWindowThemeOverride(
      { ...nextValue, definition: activeThemeDefinition },
      { suppressTransitions: true },
    );
    if (activePreview === null) {
      persistLastWindowTheme(
        pathname,
        projectThemesEnabled && nextValue.source === "project" ? nextValue.themeId : null,
      );
    }
  }, [loading, activePreview, pathname, projectThemesEnabled, nextValue, activeThemeDefinition]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the main window project override if the app shell unmounts
  useEffect(() => () => setMainWindowThemeOverride(null, { suppressTransitions: true }), []);

  return null;
}
