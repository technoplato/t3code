import type { ClientViewContent, ClientViewTarget } from "@t3tools/client-runtime/client-view";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { isPresentedRoute } from "./routePresentations.ts";

export interface NavigationRouteSnapshot {
  readonly name: string;
  readonly params?: object | undefined;
}

export type ActiveThreadRouteState = "focused" | "covered" | "inactive";

/** Shallow equality over the route names and thread identity fields of a tab's route stack. */
export function sameNavigationRouteSnapshots(
  left: ReadonlyArray<NavigationRouteSnapshot> | null,
  right: ReadonlyArray<NavigationRouteSnapshot> | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null || left.length !== right.length) return false;
  return left.every((entry, index) => {
    const other = right[index];
    if (other === undefined || entry.name !== other.name) return false;
    const leftParams = (entry.params ?? {}) as Readonly<Record<string, unknown>>;
    const rightParams = (other.params ?? {}) as Readonly<Record<string, unknown>>;
    return (
      leftParams.environmentId === rightParams.environmentId &&
      leftParams.threadId === rightParams.threadId
    );
  });
}

/**
 * Checks whether `threadRef` is the topmost non-presented `Thread` route on the active tab stack:
 * `"focused"` when on top, `"covered"` when a sheet sits above it on the same tab, else `"inactive"`.
 */
export function resolveActiveThreadRouteState(
  activeTabRoutes: ReadonlyArray<NavigationRouteSnapshot>,
  threadRef: ScopedThreadRef,
  isPresented: (routeName: string) => boolean = isPresentedRoute,
): ActiveThreadRouteState {
  let topNonPresentedIndex = -1;
  for (let index = activeTabRoutes.length - 1; index >= 0; index -= 1) {
    const route = activeTabRoutes[index];
    if (route !== undefined && !isPresented(route.name)) {
      topNonPresentedIndex = index;
      break;
    }
  }
  if (topNonPresentedIndex < 0) return "inactive";
  const page = activeTabRoutes[topNonPresentedIndex];
  if (page === undefined || page.name !== "Thread") return "inactive";
  const params = (page.params ?? {}) as Readonly<Record<string, unknown>>;
  if (params.environmentId !== threadRef.environmentId || params.threadId !== threadRef.threadId) {
    return "inactive";
  }
  return topNonPresentedIndex < activeTabRoutes.length - 1 ? "covered" : "focused";
}

/**
 * Keeps a mounted `ThreadScreen` bound to the focused-thread view across `"focused"` and `"covered"`
 * states on its active tab, avoiding cross-tab sheet leaks and sheet-dismissal `null` flickers.
 */
export function bindFocusedThreadView(options: {
  readonly threadRef: ScopedThreadRef;
  readonly readContent: () => ClientViewContent;
  readonly readActiveTabRoutes: () => ReadonlyArray<NavigationRouteSnapshot> | null;
  readonly subscribeActiveTabRoutes: (listener: () => void) => () => void;
  readonly isNavigationFocused: () => boolean;
  readonly subscribeNavigationFocusBlur: (listener: () => void) => () => void;
  readonly viewThread: (
    target: ClientViewTarget,
    readContent?: () => ClientViewContent,
  ) => () => void;
  readonly isPresented?: (routeName: string) => boolean;
}): () => void {
  let stopViewing: (() => void) | null = null;
  let disposed = false;

  const isActive = (): boolean => {
    const routes = options.readActiveTabRoutes();
    if (routes === null) return options.isNavigationFocused();
    return (
      resolveActiveThreadRouteState(
        routes,
        options.threadRef,
        options.isPresented ?? isPresentedRoute,
      ) !== "inactive"
    );
  };

  const sync = () => {
    if (disposed) return;
    if (isActive()) {
      if (stopViewing === null) {
        stopViewing = options.viewThread(options.threadRef, options.readContent);
      }
    } else if (stopViewing !== null) {
      const stop = stopViewing;
      stopViewing = null;
      stop();
    }
  };

  const unsubscribeRoutes = options.subscribeActiveTabRoutes(sync);
  const unsubscribeNav = options.subscribeNavigationFocusBlur(sync);
  sync();

  return () => {
    disposed = true;
    unsubscribeRoutes();
    unsubscribeNav();
    if (stopViewing !== null) {
      const stop = stopViewing;
      stopViewing = null;
      stop();
    }
  };
}
