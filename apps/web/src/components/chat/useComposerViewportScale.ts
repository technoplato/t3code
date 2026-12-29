import { useSyncExternalStore } from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";

const BROWSER_ZOOM_LEVELS = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
] as const;

export interface ComposerViewportScaleSnapshot {
  readonly windowZoomFactor: number;
  readonly viewportHeight: number;
}

const DEFAULT_SNAPSHOT: ComposerViewportScaleSnapshot = {
  windowZoomFactor: 1,
  viewportHeight: 0,
};

function estimateBrowserZoomFactor(view: Window): number {
  const { devicePixelRatio, innerHeight, innerWidth, outerHeight, outerWidth } = view;
  if (
    !Number.isFinite(innerWidth) ||
    !Number.isFinite(innerHeight) ||
    !Number.isFinite(outerWidth) ||
    !Number.isFinite(outerHeight) ||
    innerWidth <= 0 ||
    innerHeight <= 0 ||
    outerWidth <= 0 ||
    outerHeight <= 0
  ) {
    return 1;
  }
  const levels = BROWSER_ZOOM_LEVELS.filter((level) => {
    const quarters = (devicePixelRatio / level) * 4;
    return level === 1 || (quarters > 3.99 && Math.abs(quarters - Math.round(quarters)) < 0.01);
  });
  const estimate = Math.min(outerWidth / innerWidth, outerHeight / innerHeight);
  if (!Number.isFinite(estimate) || estimate <= 0) return 1;
  const distance = (level: number) => Math.abs(Math.log(level / estimate));
  return levels.reduce((best, level) => (distance(level) < distance(best) ? level : best));
}

function readWindowZoomFactor(view: Window): number {
  const desktopZoom = window.desktopBridge?.getWindowZoomFactor?.();
  if (typeof desktopZoom === "number" && Number.isFinite(desktopZoom) && desktopZoom > 0) {
    return desktopZoom;
  }
  return estimateBrowserZoomFactor(view);
}

const snapshotCache = new WeakMap<Window, ComposerViewportScaleSnapshot>();

function getViewportScaleSnapshot(view: Window): ComposerViewportScaleSnapshot {
  const windowZoomFactor = readWindowZoomFactor(view);
  const viewportHeight = Number.isFinite(view.innerHeight) ? view.innerHeight : 0;
  const cached = snapshotCache.get(view);
  if (
    cached !== undefined &&
    cached.windowZoomFactor === windowZoomFactor &&
    cached.viewportHeight === viewportHeight
  ) {
    return cached;
  }
  const next: ComposerViewportScaleSnapshot = { windowZoomFactor, viewportHeight };
  snapshotCache.set(view, next);
  return next;
}

function getServerSnapshot(): ComposerViewportScaleSnapshot {
  return DEFAULT_SNAPSHOT;
}

/** Tracks the owner window's zoom factor and CSS viewport height so the composer adapts cleanly. */
export function useComposerViewportScale(): ComposerViewportScaleSnapshot {
  const view = useOwnerWindow();
  const subscribe = (onChange: () => void) => {
    view.addEventListener("resize", onChange);
    view.visualViewport?.addEventListener("resize", onChange);
    return () => {
      view.removeEventListener("resize", onChange);
      view.visualViewport?.removeEventListener("resize", onChange);
    };
  };
  const getSnapshot = () => getViewportScaleSnapshot(view);
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
