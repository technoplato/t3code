import * as Function from "effect/Function";
import type { DesktopBridge, DesktopWindowChrome } from "@t3tools/contracts/ipc";
import { safeErrorLogAttributes } from "@t3tools/client-runtime/errors";
import * as Schema from "effect/Schema";
import { useContext, useSyncExternalStore } from "react";
import {
  applyThemePalette,
  CUSTOM_THEMES_STORAGE_KEY,
  invalidateCustomThemes,
  canonicalThemePreference,
  isKnownThemePreference,
  getThemePreferenceMode,
  getThemePreviewAppearance,
  parseThemeHalves,
  resolveDesktopTheme,
  resolveThemeAppearance,
  resolveThemeHalf,
  resolveWindowChrome,
  subscribeToThemePreview,
  THEME_PREVIEW_ID,
  THEME_APPEARANCE_MODE_STORAGE_KEY,
  THEME_FOLLOW_SYSTEM_STORAGE_KEY,
  THEME_HALVES_STORAGE_KEY,
  ThemePreference,
  type ThemeAppearance,
  type ThemeHalves,
  type ThemePreferenceMode,
} from "../themePalette";
import { WindowThemeContext } from "../windowThemeContext";

type Theme = ThemePreference;
type ThemeSnapshot = {
  theme: Theme;
  resolvedTheme: ThemeAppearance;
  systemDark: boolean;
  followSystem: boolean;
  appearanceMode: ThemePreferenceMode;
  themeHalves: ThemeHalves | null;
};

type DesktopThemeBridge = Pick<DesktopBridge, "setTheme">;

const STORAGE_KEY = "t3code:theme";
const MEDIA_QUERY = "(prefers-color-scheme: dark)";
const DEFAULT_THEME_SNAPSHOT: ThemeSnapshot = {
  theme: "system",
  resolvedTheme: "light",
  systemDark: false,
  followSystem: true,
  appearanceMode: "system",
  themeHalves: null,
};

export function readThemeHalves(): ThemeHalves | null {
  return readStoredThemeHalves();
}

/** Capture before setTheme clears the mix; unresolved published ids may still be valid. */
export function readThemeHalvesRaw(): { light?: string; dark?: string } {
  if (typeof window === "undefined") return {};
  return readStoredThemeHalvesRaw();
}

function readStoredThemeHalves(onReadFailure?: () => void): ThemeHalves | null {
  if (typeof window === "undefined") return null;
  try {
    return parseThemeHalves(window.localStorage.getItem(THEME_HALVES_STORAGE_KEY));
  } catch {
    onReadFailure?.();
    return null;
  }
}

// Pruning unresolved published palettes would erase their halves when merging.
function readStoredThemeHalvesRaw(): { light?: string; dark?: string } {
  try {
    const value: unknown = JSON.parse(
      window.localStorage.getItem(THEME_HALVES_STORAGE_KEY) ?? "null",
    );
    if (value === null || typeof value !== "object") return {};
    const halves: { light?: string; dark?: string } = {};
    for (const appearance of ["light", "dark"] as const) {
      const themeId = (value as Record<string, unknown>)[appearance];
      if (typeof themeId === "string") halves[appearance] = themeId;
    }
    return halves;
  } catch {
    return {};
  }
}

function themeHalvesSignature(halves: ThemeHalves | null): string {
  return `${halves?.light ?? ""}|${halves?.dark ?? ""}`;
}

const THEME_COLOR_META_NAME = "theme-color";
const DYNAMIC_THEME_COLOR_SELECTOR = `meta[name="${THEME_COLOR_META_NAME}"][data-dynamic-theme-color="true"]`;

export class ThemeStorageError extends Schema.TaggedError<ThemeStorageError>()(
  "ThemeStorageError",
  {
    operation: Schema.Literals(["read", "write"]),
    storageKey: Schema.String,
    theme: Schema.optional(ThemePreference),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} theme preference for ${this.storageKey}.`;
  }
}

const isThemeStorageError = Schema.is(ThemeStorageError);

export class DesktopThemeSyncError extends Schema.TaggedError<DesktopThemeSyncError>()(
  "DesktopThemeSyncError",
  {
    theme: ThemePreference,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to sync the ${this.theme} theme to the desktop shell.`;
  }
}

const isDesktopThemeSyncError = Schema.is(DesktopThemeSyncError);

export interface MainWindowThemeOverride {
  readonly themeId: string;
  readonly appearance: ThemeAppearance;
  readonly source: "app" | "project";
  readonly projectName: string | null;
  readonly previewing: boolean;
}

let listeners: Array<() => void> = [];
let lastSnapshot: ThemeSnapshot | null = null;
let lastDesktopTheme: "light" | "dark" | "system" | null = null;
let lastAppliedTheme: ThemeSnapshot | null = null;
let lastAppliedPaintSignature: string | null = null;
let mainWindowThemeOverride: MainWindowThemeOverride | null = null;
const lastSyncedWindowChrome = new Map<string, string>();
let loggedThemeReadFailure = false;

export function syncDesktopWindowChrome(
  popout: string | null,
  chrome: DesktopWindowChrome | null,
): void {
  if (typeof window === "undefined") return;
  const bridge = window.desktopBridge;
  if (!bridge || typeof bridge.setWindowChrome !== "function") return;
  const key = popout ?? "__main__";
  const signature = chrome ? `${chrome.backgroundColor}|${chrome.symbolColor}` : "null";
  if (lastSyncedWindowChrome.get(key) === signature) return;
  lastSyncedWindowChrome.set(key, signature);
  void bridge.setWindowChrome({ popout, chrome }).catch(() => {
    if (lastSyncedWindowChrome.get(key) === signature) {
      lastSyncedWindowChrome.delete(key);
    }
  });
}

export function clearSyncedWindowChrome(popout: string): void {
  lastSyncedWindowChrome.delete(popout);
}

function getMainWindowThemeOverride(): MainWindowThemeOverride | null {
  return mainWindowThemeOverride;
}

export function useMainWindowThemeOverride(): MainWindowThemeOverride | null {
  return useSyncExternalStore(subscribe, getMainWindowThemeOverride, () => null);
}

export function setMainWindowThemeOverride(
  next: MainWindowThemeOverride | null,
  { suppressTransitions = true } = {},
): void {
  if (
    mainWindowThemeOverride?.themeId === next?.themeId &&
    mainWindowThemeOverride?.appearance === next?.appearance &&
    mainWindowThemeOverride?.source === next?.source &&
    mainWindowThemeOverride?.projectName === next?.projectName &&
    mainWindowThemeOverride?.previewing === next?.previewing
  ) {
    return;
  }
  mainWindowThemeOverride = next;
  lastAppliedTheme = null;
  lastAppliedPaintSignature = null;
  applyTheme(readSnapshot(), { suppressTransitions });
  emitChange();
}

function emitChange() {
  for (const listener of listeners) listener();
}

function getSystemDark() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(MEDIA_QUERY).matches
  );
}

function readStoredFollowSystem(theme: Theme, onReadFailure?: () => void): boolean {
  if (typeof window === "undefined") return theme === "system";

  try {
    const raw = window.localStorage.getItem(THEME_FOLLOW_SYSTEM_STORAGE_KEY);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    onReadFailure?.();
  }

  return theme === "system";
}

function isThemePreferenceMode(value: string | null): value is ThemePreferenceMode {
  return value === "light" || value === "dark" || value === "system";
}

export function readAppearanceModePreference(
  theme: Theme,
  onReadFailure?: () => void,
): ThemePreferenceMode {
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(THEME_APPEARANCE_MODE_STORAGE_KEY);
      if (isThemePreferenceMode(raw)) return raw;
    } catch {
      onReadFailure?.();
    }
  }

  if (readStoredFollowSystem(theme, onReadFailure)) return "system";
  return getThemePreferenceMode(theme) ?? "light";
}

function writeAppearanceModePreference(appearanceMode: ThemePreferenceMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(THEME_APPEARANCE_MODE_STORAGE_KEY, appearanceMode);
  } catch (cause) {
    throw new ThemeStorageError({
      operation: "write",
      storageKey: THEME_APPEARANCE_MODE_STORAGE_KEY,
      cause,
    });
  }
}

export function readThemePreference(): Theme {
  if (typeof window === "undefined") return DEFAULT_THEME_SNAPSHOT.theme;
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch (cause) {
    throw new ThemeStorageError({
      operation: "read",
      storageKey: STORAGE_KEY,
      cause,
    });
  }
  if (raw !== null && isKnownThemePreference(raw)) {
    return canonicalThemePreference(raw);
  }
  return DEFAULT_THEME_SNAPSHOT.theme;
}

function writeThemePreference(theme: Theme): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch (cause) {
    throw new ThemeStorageError({
      operation: "write",
      storageKey: STORAGE_KEY,
      theme,
      cause,
    });
  }
}

function getStored(onReadFailure?: () => void): Theme {
  try {
    const theme = readThemePreference();
    loggedThemeReadFailure = false;
    return theme;
  } catch (cause) {
    onReadFailure?.();
    if (loggedThemeReadFailure) return DEFAULT_THEME_SNAPSHOT.theme;
    loggedThemeReadFailure = true;
    const error = isThemeStorageError(cause)
      ? cause
      : new ThemeStorageError({
          operation: "read",
          storageKey: STORAGE_KEY,
          cause,
        });
    console.error(error.message, {
      operation: error.operation,
      storageKey: error.storageKey,
      ...safeErrorLogAttributes(error),
    });
    return DEFAULT_THEME_SNAPSHOT.theme;
  }
}

function ensureThemeColorMetaTag(target: Document): HTMLMetaElement {
  let element = target.querySelector<HTMLMetaElement>(DYNAMIC_THEME_COLOR_SELECTOR);
  if (element) {
    return element;
  }

  element = target.createElement("meta");
  element.name = THEME_COLOR_META_NAME;
  element.setAttribute("data-dynamic-theme-color", "true");
  target.head.append(element);
  return element;
}

function normalizeThemeColor(value: string | null | undefined): string | null {
  const normalizedValue = value?.trim().toLowerCase();
  if (
    !normalizedValue ||
    normalizedValue === "transparent" ||
    normalizedValue === "rgba(0, 0, 0, 0)" ||
    normalizedValue === "rgba(0 0 0 / 0)"
  ) {
    return null;
  }

  return value?.trim() ?? null;
}

function resolveBrowserChromeSurface(target: Document): HTMLElement {
  return (
    target.querySelector<HTMLElement>("main[data-slot='sidebar-inset']") ??
    target.querySelector<HTMLElement>("[data-slot='sidebar-inner']") ??
    target.body
  );
}

export function syncBrowserChromeTheme(target: Document = document) {
  if (typeof document === "undefined" || !target) return;
  const view = target.defaultView ?? (typeof window !== "undefined" ? window : null);
  const readComputedStyle = view?.getComputedStyle ?? globalThis.getComputedStyle;
  if (typeof readComputedStyle !== "function") return;
  const rootStyles = readComputedStyle(target.documentElement);
  const themeChromeColor = target.documentElement.dataset.themeId
    ? normalizeThemeColor(rootStyles.getPropertyValue("--app-chrome-background"))
    : null;
  const surfaceColor = normalizeThemeColor(
    readComputedStyle(resolveBrowserChromeSurface(target)).backgroundColor,
  );
  const fallbackColor = normalizeThemeColor(readComputedStyle(target.body).backgroundColor);
  const backgroundColor = themeChromeColor ?? surfaceColor ?? fallbackColor;
  if (!backgroundColor) return;

  target.documentElement.style.backgroundColor = backgroundColor;
  target.body.style.backgroundColor = backgroundColor;
  const themeColorMetas = target.querySelectorAll<HTMLMetaElement>(
    `meta[name="${THEME_COLOR_META_NAME}"]`,
  );
  if (themeColorMetas.length === 0) {
    ensureThemeColorMetaTag(target).setAttribute("content", backgroundColor);
    return;
  }
  for (const element of themeColorMetas) {
    element.setAttribute("content", backgroundColor);
  }
}

function resolveEffectiveMainWindowPaint(snapshot: ThemeSnapshot): {
  readonly theme: ThemePreference;
  readonly appearance: ThemeAppearance;
} {
  if (mainWindowThemeOverride !== null && mainWindowThemeOverride.source === "project") {
    const theme =
      mainWindowThemeOverride.themeId === "t3-code"
        ? mainWindowThemeOverride.appearance
        : mainWindowThemeOverride.themeId;
    return { theme, appearance: mainWindowThemeOverride.appearance };
  }
  return {
    theme: resolveThemeHalf(snapshot.theme, snapshot.themeHalves, snapshot.resolvedTheme),
    appearance: snapshot.resolvedTheme,
  };
}

function applyTheme(
  snapshot: ThemeSnapshot,
  { suppressTransitions = false, preservePreview = true } = {},
) {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  if (preservePreview && document.documentElement.dataset?.themeId === THEME_PREVIEW_ID) {
    return;
  }
  const effective = resolveEffectiveMainWindowPaint(snapshot);
  const paintSignature = `${effective.theme}|${effective.appearance}`;
  if (lastAppliedTheme === snapshot && lastAppliedPaintSignature === paintSignature) {
    syncDesktopTheme(snapshot);
    return;
  }

  if (suppressTransitions) {
    document.documentElement.classList.add("no-transitions");
  }
  applyThemePalette(effective.theme, effective.appearance, document);
  document.documentElement.classList.toggle("dark", effective.appearance === "dark");
  lastAppliedTheme = snapshot;
  lastAppliedPaintSignature = paintSignature;
  syncBrowserChromeTheme(document);
  syncDesktopTheme(snapshot);
  syncDesktopWindowChrome(null, resolveWindowChrome(effective.theme, effective.appearance));
  if (suppressTransitions) {
    // Force a reflow so the no-transitions class takes effect before removal
    void document.documentElement.offsetHeight;
    requestAnimationFrame(() => {
      document.documentElement.classList.remove("no-transitions");
    });
  }
}

async function syncDesktopThemePreference(
  bridge: DesktopThemeBridge,
  theme: Theme,
  followSystem?: boolean,
  appearanceMode?: ThemePreferenceMode,
  halves: ThemeHalves | null = readStoredThemeHalves(),
): Promise<void> {
  try {
    await bridge.setTheme(resolveDesktopTheme(theme, followSystem, appearanceMode, halves));
  } catch (cause) {
    throw new DesktopThemeSyncError({ theme, cause });
  }
}

function syncDesktopTheme({
  theme,
  followSystem,
  appearanceMode,
  themeHalves: halves,
}: ThemeSnapshot) {
  if (typeof window === "undefined") return;
  const bridge = window.desktopBridge;
  const desktopTheme = resolveDesktopTheme(theme, followSystem, appearanceMode, halves);
  if (!bridge || typeof bridge.setTheme !== "function" || lastDesktopTheme === desktopTheme) {
    return;
  }

  lastDesktopTheme = desktopTheme;
  void syncDesktopThemePreference(bridge, theme, followSystem, appearanceMode, halves).catch(
    (cause: unknown) => {
      const error = isDesktopThemeSyncError(cause)
        ? cause
        : new DesktopThemeSyncError({ theme, cause });
      console.error(error.message, {
        theme: error.theme,
        ...safeErrorLogAttributes(error),
      });
      if (lastDesktopTheme === desktopTheme) {
        lastDesktopTheme = null;
      }
    },
  );
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  let failed = false;
  const initial = readSnapshot({
    onReadFailure: () => {
      failed = true;
    },
  });
  applyTheme(initial);
  // Missing preferences are valid. Only retry a failed startup read, once.
  if (failed) {
    requestAnimationFrame(() => {
      if (lastSnapshot !== initial) return;
      const recovered = readSnapshot();
      if (recovered === initial) return;
      applyTheme(recovered);
      emitChange();
    });
  }
}

function getSnapshot(): ThemeSnapshot {
  if (typeof window === "undefined") return DEFAULT_THEME_SNAPSHOT;
  return lastSnapshot ?? readSnapshot();
}

// Paint and notify subscribers from the same storage read.
function readSnapshot({
  onReadFailure,
  theme = getStored(onReadFailure),
}: { onReadFailure?: () => void; theme?: Theme } = {}): ThemeSnapshot {
  const appearanceMode = readAppearanceModePreference(theme, onReadFailure);
  const followSystem = appearanceMode === "system";
  const systemDark = followSystem ? getSystemDark() : false;
  const themeHalves = readStoredThemeHalves(onReadFailure);

  const resolvedTheme = resolveThemeAppearance(
    theme,
    systemDark,
    followSystem,
    appearanceMode,
    themeHalves,
  );
  if (
    lastSnapshot &&
    lastSnapshot.theme === theme &&
    lastSnapshot.resolvedTheme === resolvedTheme &&
    lastSnapshot.systemDark === systemDark &&
    lastSnapshot.followSystem === followSystem &&
    lastSnapshot.appearanceMode === appearanceMode &&
    themeHalvesSignature(lastSnapshot.themeHalves) === themeHalvesSignature(themeHalves)
  ) {
    return lastSnapshot;
  }

  lastSnapshot = { theme, resolvedTheme, systemDark, followSystem, appearanceMode, themeHalves };
  return lastSnapshot;
}

function getServerSnapshot() {
  return DEFAULT_THEME_SNAPSHOT;
}

function handleSystemAppearanceChange() {
  applyTheme(readSnapshot(), { suppressTransitions: true });
  emitChange();
}

function handleStorageChange(e: StorageEvent) {
  if (
    e.key === STORAGE_KEY ||
    e.key === THEME_FOLLOW_SYSTEM_STORAGE_KEY ||
    e.key === THEME_APPEARANCE_MODE_STORAGE_KEY ||
    e.key === THEME_HALVES_STORAGE_KEY
  ) {
    applyTheme(readSnapshot(), { suppressTransitions: true });
    emitChange();
  } else if (e.key === CUSTOM_THEMES_STORAGE_KEY || e.key === null) {
    invalidateCustomThemes();
    lastAppliedTheme = null;
    applyTheme(readSnapshot(), { suppressTransitions: true });
    emitChange();
  }
}

let removeWindowListeners: (() => void) | null = null;

function subscribe(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  listeners.push(listener);

  if (!removeWindowListeners) {
    const mq = typeof window.matchMedia === "function" ? window.matchMedia(MEDIA_QUERY) : null;
    mq?.addEventListener("change", handleSystemAppearanceChange);
    window.addEventListener("storage", handleStorageChange);
    removeWindowListeners = () => {
      mq?.removeEventListener("change", handleSystemAppearanceChange);
      window.removeEventListener("storage", handleStorageChange);
    };
    // Changes made while nothing listened (e.g. since first paint) fired no event.
    const previous = lastSnapshot;
    const next = readSnapshot();
    applyTheme(next, { suppressTransitions: true });
    if (next !== previous) emitChange();
  }

  return () => {
    listeners = listeners.filter((l) => l !== listener);
    if (listeners.length === 0) {
      removeWindowListeners?.();
      removeWindowListeners = null;
    }
  };
}

/** For shortcuts and other handlers outside React that read the theme at event time. */
export function getThemeSnapshot(): ThemeSnapshot {
  return getSnapshot();
}

/** For code outside React (worker pools) that follows the rendered appearance. */
export function subscribeRenderedAppearance(listener: () => void): () => void {
  const unsubscribeTheme = subscribe(listener);
  const unsubscribePreview = subscribeToThemePreview(listener);
  return () => {
    unsubscribeTheme();
    unsubscribePreview();
  };
}

export function getRenderedAppearance(): ThemeAppearance {
  return (
    getThemePreviewAppearance() ??
    (mainWindowThemeOverride?.source === "project" ? mainWindowThemeOverride.appearance : null) ??
    getSnapshot().resolvedTheme
  );
}

export function useRenderedAppearance() {
  const windowTheme = useContext(WindowThemeContext);
  const { resolvedTheme } = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const previewAppearance = useSyncExternalStore(
    subscribeToThemePreview,
    getThemePreviewAppearance,
    () => null,
  );
  const mainOverrideAppearance = useSyncExternalStore(
    subscribe,
    () =>
      mainWindowThemeOverride?.source === "project" ? mainWindowThemeOverride.appearance : null,
    () => null,
  );
  if (windowTheme) return windowTheme.appearance;
  return previewAppearance ?? mainOverrideAppearance ?? resolvedTheme;
}

export function setTheme(next: Theme): boolean {
  if (typeof window === "undefined") return false;
  try {
    // Save the current mode first; inferring it from the new theme can switch dark to light.
    Function.pipe(getStored(), readAppearanceModePreference, writeAppearanceModePreference);
    // A whole theme replaces the mix; retain it to restore on a failed preference write.
    const previousHalvesRaw = window.localStorage.getItem(THEME_HALVES_STORAGE_KEY);
    window.localStorage.removeItem(THEME_HALVES_STORAGE_KEY);
    try {
      writeThemePreference(next);
    } catch (cause) {
      if (previousHalvesRaw !== null) {
        try {
          window.localStorage.setItem(THEME_HALVES_STORAGE_KEY, previousHalvesRaw);
        } catch {}
      }
      throw cause;
    }
  } catch (cause) {
    const error = isThemeStorageError(cause)
      ? cause
      : new ThemeStorageError({
          operation: "write",
          storageKey: STORAGE_KEY,
          theme: next,
          cause,
        });
    console.error(error.message, {
      operation: error.operation,
      storageKey: error.storageKey,
      theme: next,
      ...safeErrorLogAttributes(error),
    });
    return false;
  }
  applyTheme(readSnapshot({ theme: canonicalThemePreference(next) }), {
    suppressTransitions: true,
  });
  emitChange();
  return true;
}

export function setAppearanceMode(nextAppearanceMode: ThemePreferenceMode): boolean {
  if (typeof window === "undefined") return false;
  try {
    writeAppearanceModePreference(nextAppearanceMode);
  } catch (cause) {
    const error = isThemeStorageError(cause)
      ? cause
      : new ThemeStorageError({
          operation: "write",
          storageKey: THEME_APPEARANCE_MODE_STORAGE_KEY,
          cause,
        });
    console.error(error.message, {
      operation: error.operation,
      storageKey: error.storageKey,
      ...safeErrorLogAttributes(error),
    });
    return false;
  }
  applyTheme(readSnapshot(), { suppressTransitions: true });
  emitChange();
  return true;
}

function setThemeHalf(appearance: ThemeAppearance, themeId: string | null): boolean {
  if (typeof window === "undefined") return false;
  try {
    const current = readStoredThemeHalvesRaw();
    const next: { light?: string; dark?: string } = { ...current };
    if (themeId === null) delete next[appearance];
    else next[appearance] = themeId;
    if (next.light === undefined && next.dark === undefined) {
      window.localStorage.removeItem(THEME_HALVES_STORAGE_KEY);
    } else {
      window.localStorage.setItem(THEME_HALVES_STORAGE_KEY, JSON.stringify(next));
    }
  } catch (cause) {
    const error = new ThemeStorageError({
      operation: "write",
      storageKey: THEME_HALVES_STORAGE_KEY,
      cause,
    });
    console.error(error.message, {
      operation: error.operation,
      storageKey: error.storageKey,
      ...safeErrorLogAttributes(error),
    });
    return false;
  }
  applyTheme(readSnapshot(), { suppressTransitions: true });
  emitChange();
  return true;
}

function clearThemeHalves(): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.removeItem(THEME_HALVES_STORAGE_KEY);
  } catch (cause) {
    const error = new ThemeStorageError({
      operation: "write",
      storageKey: THEME_HALVES_STORAGE_KEY,
      cause,
    });
    console.error(error.message, {
      operation: error.operation,
      storageKey: error.storageKey,
      ...safeErrorLogAttributes(error),
    });
    return false;
  }
  applyTheme(readSnapshot(), { suppressTransitions: true });
  emitChange();
  return true;
}

export function refreshTheme({ preservePreview = false } = {}): void {
  if (typeof window === "undefined") return;
  lastAppliedTheme = null;
  lastAppliedPaintSignature = null;
  applyTheme(readSnapshot(), { suppressTransitions: true, preservePreview });
  emitChange();
}

export function useTheme() {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const { theme, resolvedTheme } = snapshot;

  const setFollowSystem = (nextFollowSystem: boolean): boolean => {
    const currentMode = readAppearanceModePreference(theme);
    const nextMode = nextFollowSystem
      ? "system"
      : currentMode === "system"
        ? (getThemePreferenceMode(theme) ?? "light")
        : currentMode;
    return setAppearanceMode(nextMode);
  };

  return {
    theme,
    setTheme,
    setAppearanceMode,
    setFollowSystem,
    setThemeHalf,
    clearThemeHalves,
    refreshTheme,
    followSystem: snapshot.followSystem,
    appearanceMode: snapshot.appearanceMode,
    resolvedTheme,
    systemDark: snapshot.systemDark,
    themeHalves: snapshot.themeHalves,
  } as const;
}
