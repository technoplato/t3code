import {
  createNavigationContainerRef,
  type NavigationAction,
  type NavigationContainerRef,
} from "@react-navigation/native";

import type {
  WorkspaceDetail,
  WorkspaceDetailSheet,
} from "../features/layout/workspace/workspace-detail-selection";

/**
 * The app's single navigation container. Work that outlives a screen (a draft
 * route's branch checkout, notification taps, quick actions, Connect
 * onboarding) navigates through it instead of mounting hooks in the navigator.
 */
export const rootNavigationRef = createNavigationContainerRef<ReactNavigation.RootParamList>();

type RootWorkspaceDetailSelector = (detail: WorkspaceDetail, sheet?: WorkspaceDetailSheet) => void;
let rootWorkspaceDetailSelector: RootWorkspaceDetailSelector | null = null;
let rootNewTaskLauncher: (() => void) | null = null;

/**
 * Registers the primary AdaptiveWorkspaceLayout's `selectDetail` callback so notification taps
 * and Home Screen Quick Actions switch threads through the exact same path as sidebar row taps
 * (closing open inspectors/overlays, switching tabs, and preloading thread state).
 */
export function attachRootWorkspaceDetailSelector(
  selector: RootWorkspaceDetailSelector,
): () => void {
  rootWorkspaceDetailSelector = selector;
  return () => {
    if (rootWorkspaceDetailSelector === selector) rootWorkspaceDetailSelector = null;
  };
}

/**
 * Registers the primary AdaptiveWorkspaceLayout's `startNewTask` callback so the Home Screen
 * "New chat" Quick Action uses the same project-default and draft-creation flow as Compose.
 */
export function attachRootNewTaskLauncher(launcher: () => void): () => void {
  rootNewTaskLauncher = launcher;
  return () => {
    if (rootNewTaskLauncher === launcher) rootNewTaskLauncher = null;
  };
}

export function launchRootNewTask(fallback: () => void): void {
  whenRootNavigationReady(() => {
    if (rootNewTaskLauncher) {
      rootNewTaskLauncher();
      return;
    }
    fallback();
  });
}

export function selectRootWorkspaceDetail(
  detail: WorkspaceDetail,
  sheet: WorkspaceDetailSheet | undefined,
  fallback: () => void,
): void {
  whenRootNavigationReady(() => {
    if (rootWorkspaceDetailSelector) {
      rootWorkspaceDetailSelector(detail, sheet);
      return;
    }
    fallback();
  });
}

/**
 * Ref callback for the container. Android activity replacement mounts the new
 * root before the old one unmounts, so the old container must not clear the
 * ref the new one already owns.
 */
export function attachRootNavigation(
  navigation: NavigationContainerRef<ReactNavigation.RootParamList> | null,
  options?: { readonly primary?: boolean },
): () => void {
  const primary = options?.primary ?? true;
  if (primary || rootNavigationRef.current === null) {
    rootNavigationRef.current = navigation;
  }
  return () => {
    if (rootNavigationRef.current === navigation) rootNavigationRef.current = null;
  };
}

const pendingUntilReady: Array<() => void> = [];

/** Runs `navigate` now if the container is ready, otherwise once it becomes ready. */
export function whenRootNavigationReady(navigate: () => void): void {
  if (rootNavigationRef.isReady()) {
    navigate();
    return;
  }
  pendingUntilReady.push(navigate);
}

/** Wired to the container's `onReady`. */
export function flushRootNavigationQueue(): void {
  for (const navigate of pendingUntilReady.splice(0)) {
    try {
      navigate();
    } catch (error) {
      console.error("[navigation] queued navigation failed", error);
    }
  }
}

/**
 * `useLinkTo` for app services that live outside the navigator: the same
 * leading-'/' guard, then the href's action dispatched at the root once ready.
 */
export function linkToRootPath(href: string, toAction: (href: string) => NavigationAction): void {
  if (!href.startsWith("/")) throw new Error(`The href must start with '/' (${href}).`);
  whenRootNavigationReady(() => {
    rootNavigationRef.dispatch({
      target: rootNavigationRef.getRootState()?.key,
      ...toAction(href),
    });
  });
}
