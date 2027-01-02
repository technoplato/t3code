import { installPermissionUpdateNotice } from "./features/connection/permissionUpdateNotice";
import { installComposerAttachmentUploads } from "./state/composer-attachment-uploads";
import { installThreadOutboxDelivery } from "./state/threadOutboxDelivery";
import * as Application from "expo-application";
import * as Linking from "expo-linking";
import * as SplashScreen from "expo-splash-screen";
import { requireNativeModule } from "expo";
import { useLocale } from "gt-react-native";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform, StatusBar } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import {
  CommonActions,
  createPathConfigForStaticNavigation,
  createStaticNavigation,
  getActionFromState,
  getStateFromPath,
  type NavigationAction,
  type NavigationState,
} from "@react-navigation/native";
import * as Function from "effect/Function";
import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";

import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { ProjectChipIconRasterizer } from "./native/ProjectChipIconImages";
import { AttachmentPickerHost } from "./features/attachments/AttachmentPickerHost";
import { ThreadArrangementHost } from "./features/threads/ThreadArrangementSheet";
import * as Dialog from "./components/ui/Dialog";
import { useAuth } from "@clerk/expo";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { subscribeMovedThreadDrafts } from "@t3tools/client-runtime/state/peerLinks";
import { environmentCatalog } from "./connection/catalog";
import { AccountSheetHost } from "./features/layout/account-presentation";
import { CloudAuthProvider } from "./features/cloud/CloudAuthProvider";
import { prepareNativeShowcaseCapture } from "./features/showcase/nativeShowcaseScene";
import { installShowcaseCapture } from "./features/showcase/ShowcaseCaptureCoordinator";
import {
  presentPendingIncomingShare,
  pruneIncomingShareImports,
  startIncomingShareInbox,
} from "./features/sharing/IncomingShareProvider";
import {
  installAgentNotificationNavigation,
  setAgentNotificationPathname,
} from "./features/agent-awareness/notificationNavigation";
import { installDirectApplePush } from "./features/agent-awareness/directPush";
import {
  installAppShortcuts,
  republishAppShortcuts,
} from "./features/shortcuts/appShortcutsRuntime";
import { requestUsageLimitsTab } from "./features/usage/UsageRouteScreen";
import {
  AppearancePreferencesProvider,
  installAppearanceRuntime,
  useAppearancePreferences,
} from "./features/settings/appearance/AppearancePreferencesProvider";
import { installAgentThreadRowLayout } from "./features/threads/agentThreadRowLayout";
import { RootStack, rootPathnameFromState, workspaceLocationFromState } from "./Stack";
import { I18nProvider } from "./i18n/I18nProvider";
import { appAtomRegistry } from "./state/atom-registry";
import { startMobileThreadNavigationHistorySync } from "./state/thread-navigation-history";
import { startMobileThreadScrollPositionSync } from "./state/thread-scroll-positions";
import { startMobileReadAloudSettingsSync } from "./features/read-aloud/useReadAloudSettings";
import {
  moveComposerDraftContent,
  subscribeComposerDraftModelReconciliation,
  unsentComposerDraftKeysAtom,
} from "./state/use-composer-drafts";
import {
  environmentThreadShells,
  appOpenedAtAtom,
  foregroundReturnsAtom,
  installIdleThreadPages,
  threadEnvironment,
} from "./state/threads";
import { environmentShell, shellCachesReadAtom } from "./state/shell";
import { serverEnvironment } from "./state/server";
import { OverlayPortalHost, OverlayPortalProvider } from "./components/ui/OverlayPortal";
import { useControlTheme } from "./components/ui/useControlTheme";
import { preloadWelcomeArt } from "./components/ui/WelcomeIntro";
import {
  consumeInitialAppURL,
  normalizeAppLinkUrl,
  restoreDraftLinkState,
  rewriteThreadLinkPath,
  shouldHandleAppLink,
  takeCachedAndroidNotificationPath,
} from "./lib/appLinking";
import { consumeAndroidLaunchIntent } from "./native/androidLaunchIntent";
import { consumeIosLaunchURL } from "./native/iosLaunchURL";
import { hasCloudPublicConfig } from "./features/cloud/publicConfig";
import { WelcomeAfterSignOut } from "./features/connection/WelcomeRouteScreen";
import { takeScheduledTaskNewLink } from "./features/settings/scheduled-task-editor-state";
import {
  pairingFormLinkAction,
  startDevAutoConnect,
  withoutPairingTarget,
} from "./features/connection/devAutoConnect";
import { installBootstrapPairing } from "./features/connection/bootstrapPairing";
import {
  resolvePendingNewTaskPromptLink,
  takeNewTaskPromptLink,
} from "./features/prompt-links/newTaskPromptLink";
import {
  resolvePendingThreadPromptLink,
  takeThreadPromptLink,
} from "./features/prompt-links/threadPromptLink";
import { takeThreadMessageLink } from "./features/threads/threadMessageLink";
import {
  disposeOnFoundationReplace,
  type FoundationHotModule,
} from "./lib/foundation-fast-refresh";
import {
  holdLaunchSplashForWelcome,
  launchSplashWelcomeHeld,
  markLaunchSplashHidden,
  useLaunchSplashWelcomeHeld,
} from "./lib/launch-splash";
import { useMobileNavigationTheme } from "./lib/useMobileNavigationTheme";
import { installUiRuntimeMemoryWarningGc } from "./lib/useUiRuntimeMemoryWarningGc";
import { SubscriptionUsageCoordinator } from "./widgets/SubscriptionUsageCoordinator";
import { ConnectDeviceApprovalCoordinator } from "./features/connection/ConnectDeviceApprovalCoordinator";
import { RemoteOpenCoordinator } from "./features/connection/RemoteOpenCoordinator";
import { installSubscriptionUsageRefresh } from "./widgets/useSubscriptionUsage";
import { GlobalVoiceInputControl } from "./features/voice-input/GlobalVoiceInputControl";
import { installPendingDictationRecovery } from "./features/voice-input/pendingDictations";
import { localVoiceTranscriberAtom } from "./features/voice-input/VoiceInputProvider";
import {
  launchSplashHomeRowsPending,
  settleLaunchSplashHomeRows,
  splashCanHide,
  useLaunchSplashHomeRowsPending,
} from "./features/home/home-launch-splash";
import {
  restoreSettingsLinkState,
  settingsLinkAction,
} from "./features/settings/settings-navigation";
import {
  hydrateWorkspaceSelections,
  launchWorkspaceURL,
  markWorkspaceThreadReopened,
  recordWorkspaceSelections,
  settingsLinkPage,
} from "./features/layout/workspace/workspace-selection-store";
import {
  type SelectWorkspaceDetailAction,
  workspaceDetailLinkAction,
} from "./features/layout/workspace/workspace-detail-selection";
import { startOpeningDetail } from "./features/layout/workspace/useSelectWorkspaceDetail";
import { NativeLayoutMetricsProvider } from "./native/native-layout-metrics";
import { clearSceneSplashScreens } from "./native/multiWindow";
import { workspaceRoutesOf } from "./features/layout/workspace-overlay-routes";
import { newThreadChooserStep } from "./features/threads/new-thread-chooser";
import {
  attachRootNavigation,
  flushRootNavigationQueue,
  linkToRootPath,
  rootNavigationRef,
  selectRootWorkspaceDetail,
  whenRootNavigationReady,
} from "./lib/rootNavigation";
import { pruneNewTaskFlowStates } from "./features/threads/new-task-flow-state";
import { pruneNewTaskBranchCheckouts } from "./features/threads/NewTaskDraftRouteScreen";
import { installAppUpdateChecks } from "./features/updates/app-updates";
import { installStoreUpdateChecks } from "./features/app-store/storeUpdate";
import { markLaunchSettled } from "./lib/launchSettled";
import { perfProbe } from "./features/development/perf-probe-hooks";
import { markMobileBootMilestone } from "./features/observability/perfTelemetry";

import "../global.css";

if (process.env.EXPO_PUBLIC_SHOWCASE === "1") {
  prepareNativeShowcaseCapture();
}

void hydrateWorkspaceSelections();

const linkingConfig = {
  initialRouteName: "Home",
  screens: createPathConfigForStaticNavigation(RootStack, { initialRouteName: "Home" }) ?? {},
} as const;

function getAppStateFromPath(path: string, options: Parameters<typeof getStateFromPath>[1]) {
  const normalizedPath = rewriteThreadLinkPath(path);
  return Function.pipe(
    getStateFromPath(normalizedPath, options),
    (state) => restoreDraftLinkState(state, normalizedPath),
    (state) => restoreSettingsLinkState(state, settingsLinkPage()),
    takeThreadPromptLink,
    takeThreadMessageLink,
    takeNewTaskPromptLink,
    withoutPairingTarget,
    startDevAutoConnect,
    takeScheduledTaskNewLink,
  );
}

const appLinking = {
  prefixes: [
    Linking.createURL("/"),
    "t3code://",
    "t3code-dev://",
    "t3code-preview://",
    "t3-thread://",
    // iOS also registers the bundle identifier as a scheme; a fork's build is reached by it.
    ...(Application.applicationId ? [`${Application.applicationId}://`] : []),
    DEFAULT_HOSTED_APP_URL,
  ],
  config: { initialRouteName: "Home" },
  filter: (url: string) => shouldHandleAppLink(url, hasCloudPublicConfig()),
  subscribe(listener: (url: string) => void) {
    const subscription = Linking.addEventListener("url", ({ url }) => {
      if (Platform.OS === "android" && rootNavigationRef.isReady()) {
        takeCachedAndroidNotificationPath(Linking, url);
      }
      listener(normalizeAppLinkUrl(url));
    });
    return () => subscription.remove();
  },
  getInitialURL: async () => {
    const initial = await consumeInitialAppURL({
      getInitialURL: () => Linking.getInitialURL(),
      clearInitialURL: () => Linking.clearInitialURL(),
      consumeNativeLaunchIntent: (url) =>
        Platform.OS === "ios" ? consumeIosLaunchURL(url) : consumeAndroidLaunchIntent("url"),
      cloudConfigured: hasCloudPublicConfig(),
      isAndroid: Platform.OS === "android",
    });
    if (initial) return normalizeAppLinkUrl(initial);
    return await launchWorkspaceURL();
  },
  getActionFromState: (
    state: Parameters<typeof getActionFromState>[0],
    options: Parameters<typeof getActionFromState>[1],
  ): ReturnType<typeof getActionFromState> => {
    const current = rootNavigationRef.isReady() ? rootNavigationRef.getRootState() : undefined;
    const selection = workspaceDetailLinkAction(state);
    // A link to a chat is a choice of that chat, also when the app had reopened that same chat.
    if (selection?.payload.detail.name === "Thread") markWorkspaceThreadReopened(undefined);
    return (
      // Our router handles the selection; React Navigation's type only lists its own actions.
      (selection as ReturnType<typeof getActionFromState>) ??
      pairingFormLinkAction(state, current) ??
      settingsLinkAction(state, current) ??
      getActionFromState(state, options)
    );
  },
  getStateFromPath: getAppStateFromPath,
};

function appLinkAction(href: string): NavigationAction {
  const state = getAppStateFromPath(href, linkingConfig);
  if (!state) throw new Error(`Failed to parse the href to a navigation state (${href}).`);
  return appLinking.getActionFromState(state, linkingConfig) ?? CommonActions.reset(state);
}

function isSelectWorkspaceDetailAction(
  action: NavigationAction,
): action is NavigationAction & SelectWorkspaceDetailAction {
  return action.type === "SELECT_WORKSPACE_DETAIL" && "payload" in action && action.payload != null;
}

function linkToAppPath(href: string): void {
  if (!href.startsWith("/")) {
    linkToRootPath(href, appLinkAction);
    return;
  }
  if (href === "/new") {
    whenRootNavigationReady(() => {
      const current = rootNavigationRef.getRootState();
      const step = newThreadChooserStep(current?.routes.slice(0, current.index + 1) ?? []);
      if (step.kind === "stay") return;
      if (step.kind === "reset") {
        rootNavigationRef.dispatch({
          type: "RESET",
          target: current?.key,
          payload: { ...current, index: step.routes.length - 1, routes: step.routes },
        });
        return;
      }
      rootNavigationRef.dispatch({
        target: current?.key,
        ...CommonActions.navigate(step.route.name, step.route.params),
      });
    });
    return;
  }
  if (href === "/history" || href === "/recents") {
    whenRootNavigationReady(() => {
      const current = rootNavigationRef.getRootState();
      if (current) {
        const { workspace, overlays } = workspaceRoutesOf(
          current.routes.slice(0, current.index + 1),
        );
        const existingHistory = overlays.find((route) => route.name === "ThreadHistory");
        if (existingHistory && overlays.at(-1) === existingHistory) return;
        if (overlays.length > 0) {
          const routes = [...workspace, existingHistory ?? { name: "ThreadHistory" }];
          rootNavigationRef.dispatch({
            type: "RESET",
            target: current.key,
            payload: { ...current, index: routes.length - 1, routes },
          });
          return;
        }
      }
      const action = appLinkAction(href);
      rootNavigationRef.dispatch({
        target: rootNavigationRef.getRootState()?.key,
        ...action,
      });
    });
    return;
  }
  if (href === "/settings/usage?tab=limits") {
    requestUsageLimitsTab();
  }
  whenRootNavigationReady(() => {
    const action = appLinkAction(href);
    if (isSelectWorkspaceDetailAction(action)) {
      const { detail, sheet } = action.payload;
      startOpeningDetail(detail);
      selectRootWorkspaceDetail(detail, sheet, () => {
        rootNavigationRef.dispatch({
          target: rootNavigationRef.getRootState()?.key,
          ...action,
        });
      });
      return;
    }
    rootNavigationRef.dispatch({
      target: rootNavigationRef.getRootState()?.key,
      ...action,
    });
  });
}

const Navigation = createStaticNavigation(RootStack);

function handleNavigationStateChange(state: NavigationState | undefined): void {
  recordWorkspaceSelections(state);
  presentPendingIncomingShare();
  resolvePendingNewTaskPromptLink(state);
  resolvePendingThreadPromptLink(state);
  if (!state) return;
  // A launch that opens another route has no Home rows for the splash to wait for.
  if (state.routes[state.index]?.name !== "Home") settleLaunchSplashHomeRows();
  setAgentNotificationPathname(workspaceLocationFromState(state).pathname);
  pruneNewTaskFlowStates(state);
  pruneNewTaskBranchCheckouts(state);
  pruneIncomingShareImports(state);
}

function handleNavigationReady(): void {
  handleNavigationStateChange(rootNavigationRef.getRootState());
  flushRootNavigationQueue();
  if (Platform.OS === "android") {
    // Expo caches a tap even when the URL event arrives before navigation mounts.
    const path = takeCachedAndroidNotificationPath(Linking);
    if (path) linkToAppPath(path);
  }
}

declare const module: { readonly hot?: FoundationHotModule } | undefined;

/** Counts returns from the background, not Control Center or the app switcher. */
function installForegroundReturns(): () => void {
  let backgrounded = AppState.currentState === "background";
  appAtomRegistry.set(appOpenedAtAtom, backgrounded ? null : 0);
  const subscription = AppState.addEventListener("change", (state) => {
    appAtomRegistry.update(appOpenedAtAtom, (openedAt) =>
      state === "background" ? null : (openedAt ?? Date.now()),
    );
    if (state === "background") backgrounded = true;
    if (state !== "active" || !backgrounded) return;
    backgrounded = false;
    appAtomRegistry.update(foregroundReturnsAtom, (count) => count + 1);
  });
  return () => subscription.remove();
}

const appServiceDisposers = [
  installUiRuntimeMemoryWarningGc(),
  installForegroundReturns(),
  subscribeComposerDraftModelReconciliation({
    registry: appAtomRegistry,
    threadShellAtom: environmentThreadShells.threadShellAtom,
    threadRefsAtom: environmentThreadShells.threadRefsAtom,
    shellStateAtom: environmentShell.stateAtom,
    pendingThreadIdsAtom: threadEnvironment.pendingThreadIdsAtom,
    configValueAtom: serverEnvironment.configValueAtom,
  }),
  subscribeMovedThreadDrafts({
    registry: appAtomRegistry,
    draftKeysAtom: unsentComposerDraftKeysAtom,
    threadShellAtom: environmentThreadShells.quietThreadShellAtom,
    threadRefsAtom: environmentThreadShells.threadRefsAtom,
    catalogValueAtom: environmentCatalog.catalogValueAtom,
    move: (from, to) => moveComposerDraftContent(scopedThreadKey(from), scopedThreadKey(to)),
  }),
  installAppearanceRuntime(),
  installAgentThreadRowLayout(),
  startMobileThreadNavigationHistorySync(),
  startMobileThreadScrollPositionSync(),
  startMobileReadAloudSettingsSync(),
  installSubscriptionUsageRefresh(),
  installPermissionUpdateNotice(),
  installThreadOutboxDelivery(),
  installIdleThreadPages(),
  installComposerAttachmentUploads(),
  startIncomingShareInbox(),
  installAgentNotificationNavigation(linkToAppPath),
  installDirectApplePush(),
  installAppShortcuts(linkToAppPath),
  installAppUpdateChecks(),
  installStoreUpdateChecks(),
  installShowcaseCapture(rootPathnameFromState),
  installBootstrapPairing(),
  installPendingDictationRecovery(localVoiceTranscriberAtom),
];
disposeOnFoundationReplace(typeof module === "undefined" ? undefined : module.hot, () => {
  for (const dispose of appServiceDisposers) dispose();
});

// Cached shells are local reads that end in a fraction of this time; the limit keeps a failed
// read, or a list that does not lay out, from holding the splash screen.
const SPLASH_WAIT_MS = 1_500;
// Bundled images decode in a few frames; Welcome must open before the splash hold ends.
const WELCOME_PRELOAD_MS = 1_500;

function ConnectLaunch() {
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const empty = useAtomValue(environmentCatalog.catalogValueAtom, (catalog) =>
    catalog.isReady ? catalog.entries.size === 0 : undefined,
  );
  const pending = !isSignedIn && (empty === undefined || (empty && !isLoaded));
  const decided = useRef(false);
  const { colorScheme } = useControlTheme();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Choose the first route once, even when account restoration outlasts the native splash.
  useLayoutEffect(() => {
    if (decided.current || pending) return;
    decided.current = true;
    if (!empty || isSignedIn) return;
    whenRootNavigationReady(() => {
      // A notification or link already chose its own destination.
      const routes = rootNavigationRef.getRootState()?.routes;
      if (routes?.length !== 1 || routes[0]?.name !== "Home") return;
      holdLaunchSplashForWelcome();
      // Welcome opens over the splash, so its first frame must already hold the decoded artwork.
      void Promise.race([
        preloadWelcomeArt(colorScheme).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, WELCOME_PRELOAD_MS)),
      ]).then(() => {
        const current = rootNavigationRef.getRootState()?.routes;
        if (current?.length === 1 && current[0]?.name === "Home") {
          rootNavigationRef.navigate("Welcome");
        }
      });
    });
  }, [colorScheme, pending, empty, isSignedIn]);

  return <SplashScreenCoordinator welcomePending={pending} />;
}

function SplashScreenCoordinator({
  welcomePending = false,
}: {
  readonly welcomePending?: boolean;
}) {
  const { isReady } = useAppearancePreferences();
  const shellCachesRead = useAtomValue(shellCachesReadAtom);
  const homeRowsPending = useLaunchSplashHomeRowsPending();
  const [waitEnded, setWaitEnded] = useState(false);
  const welcomeHeld = useLaunchSplashWelcomeHeld();
  const hidden = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the limit on how long the native splash screen waits for cached shells and their rows
  useEffect(() => {
    const timer = setTimeout(() => setWaitEnded(true), SPLASH_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hides the native splash screen once preferences have loaded and the cached rows are laid out
  useEffect(() => {
    const canHide = splashCanHide({
      preferencesReady: isReady,
      shellCachesRead,
      // Home holds the splash in a layout effect of the commit that gives it rows. That can be
      // this commit, after this render read the store.
      homeRowsPending: homeRowsPending || launchSplashHomeRowsPending(),
      waitEnded,
    });
    if (!canHide || hidden.current || (welcomePending && !waitEnded)) return;
    // Launch chose Welcome in a layout effect of this commit; wait for it to draw frame 0.
    if (welcomeHeld || launchSplashWelcomeHeld()) return;
    hidden.current = true;
    settleLaunchSplashHomeRows();
    void SplashScreen.hide();
    void clearSceneSplashScreens();
    markLaunchSplashHidden();
    markMobileBootMilestone("splash-hidden");
    // hide() lets Android draw. Give the first frame a chance to paint before other startup work.
    requestAnimationFrame(() => requestAnimationFrame(markLaunchSettled));
  }, [isReady, shellCachesRead, homeRowsPending, waitEnded, welcomeHeld, welcomePending]);

  return null;
}

function SecondarySceneSplashDismiss() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dismisses any splash overlay attached to a secondary iPad scene on mount
  useEffect(() => {
    void SplashScreen.hide();
    void clearSceneSplashScreens();
  }, []);

  return null;
}

function QuickActionsLanguage() {
  const locale = useLocale();
  const publishedLocale = useRef<string | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the launcher keeps quick action titles from the last publish, so a language switch republishes them
  useEffect(() => {
    if (
      (Platform.OS !== "android" && Platform.OS !== "ios") ||
      publishedLocale.current === locale
    ) {
      return;
    }
    publishedLocale.current = locale;
    republishAppShortcuts();
  }, [locale]);
  return null;
}

export default function App(props: Record<string, unknown>) {
  const isPrimaryScene = props.isPrimaryScene !== false;
  const initialUrl = typeof props.initialUrl === "string" ? props.initialUrl : undefined;
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <CloudAuthProvider>
        <AppearancePreferencesProvider>
          <I18nProvider>
            <AppContent initialUrl={initialUrl} isPrimaryScene={isPrimaryScene} />
          </I18nProvider>
        </AppearancePreferencesProvider>
      </CloudAuthProvider>
    </RegistryContext.Provider>
  );
}

function AppContent(props: {
  readonly initialUrl?: string | undefined;
  readonly isPrimaryScene: boolean;
}) {
  const { initialUrl, isPrimaryScene } = props;
  const { themeAppearance, themeMode, isReady } = useAppearancePreferences();
  const navigationTheme = useMobileNavigationTheme();
  const sceneLinking = useMemo(() => {
    if (isPrimaryScene && !initialUrl) return appLinking;
    if (isPrimaryScene) {
      return {
        ...appLinking,
        getInitialURL: async () => {
          const url = initialUrl ?? (await Linking.getInitialURL()) ?? (await launchWorkspaceURL());
          return url ? normalizeAppLinkUrl(url) : null;
        },
      };
    }
    return {
      ...appLinking,
      getInitialURL: async () => (initialUrl ? normalizeAppLinkUrl(initialUrl) : null),
      // Secondary scenes keep their own navigation; incoming OS links route to the primary scene.
      subscribe: () => () => {},
      getActionFromState: (
        state: Parameters<typeof getActionFromState>[0],
        options: Parameters<typeof getActionFromState>[1],
      ): ReturnType<typeof getActionFromState> =>
        (workspaceDetailLinkAction(state) as ReturnType<typeof getActionFromState>) ??
        getActionFromState(state, options),
    };
  }, [initialUrl, isPrimaryScene]);

  const attachSceneNavigation = useCallback(
    (navigation: Parameters<typeof attachRootNavigation>[0]) =>
      attachRootNavigation(navigation, { primary: isPrimaryScene }),
    [isPrimaryScene],
  );

  const handleSceneNavigationReady = useCallback(() => {
    if (!isPrimaryScene) return;
    handleNavigationReady();
  }, [isPrimaryScene]);

  const handleSceneNavigationStateChange = useCallback(
    (state: NavigationState | undefined) => {
      if (!isPrimaryScene) return;
      handleNavigationStateChange(state);
    },
    [isPrimaryScene],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android draws the next launch splash before JS can restore the saved theme.
  useEffect(() => {
    if (Platform.OS !== "android" || !isReady) return;
    void requireNativeModule<{ setApplicationNightMode(mode: string): Promise<void> }>(
      "T3NativeControls",
    ).setApplicationNightMode(themeMode);
  }, [isReady, themeMode]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- matches the Android navigation bar to the app theme, as StatusBar does for the status bar
  useEffect(() => {
    if (Platform.OS !== "android") return;
    void requireNativeModule<{ setNavigationBarStyle(light: boolean): Promise<void> }>(
      "T3NativeControls",
    ).setNavigationBarStyle(themeAppearance === "light");
  }, [themeAppearance]);

  return (
    <>
      {isPrimaryScene ? (
        hasCloudPublicConfig() ? (
          <ConnectLaunch />
        ) : (
          <SplashScreenCoordinator />
        )
      ) : (
        <SecondarySceneSplashDismiss />
      )}
      {isPrimaryScene ? <QuickActionsLanguage /> : null}
      {isPrimaryScene ? <SubscriptionUsageCoordinator /> : null}
      {isPrimaryScene ? <ConnectDeviceApprovalCoordinator /> : null}
      {isPrimaryScene ? (
        <RemoteOpenCoordinator
          onOpenThread={(environmentId, threadId) => {
            linkToAppPath(
              `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`,
            );
          }}
        />
      ) : null}
      <GestureHandlerRootView
        className="flex-1"
        style={
          Platform.OS === "android"
            ? { flex: 1, backgroundColor: navigationTheme.colors.background }
            : undefined
        }
        onTouchStartCapture={perfProbe?.touchStart}
        onTouchEndCapture={perfProbe?.touchEnd}
        onTouchCancelCapture={perfProbe?.touchEnd}
      >
        <KeyboardProvider statusBarTranslucent>
          <SafeAreaProvider>
            <OverlayPortalProvider>
              <StatusBar barStyle={themeAppearance === "dark" ? "light-content" : "dark-content"} />
              {/* native-stack needs the theme's dark flag to select dark native headers. */}
              <GlobalVoiceInputControl>
                <NativeLayoutMetricsProvider>
                  <Navigation
                    ref={attachSceneNavigation}
                    linking={sceneLinking}
                    onReady={handleSceneNavigationReady}
                    theme={navigationTheme}
                    onStateChange={handleSceneNavigationStateChange}
                  />
                  <Dialog.Host />
                  <AttachmentPickerHost />
                  <ThreadArrangementHost />
                  <AccountSheetHost />
                  {isPrimaryScene ? <ProjectChipIconRasterizer /> : null}
                </NativeLayoutMetricsProvider>
              </GlobalVoiceInputControl>
              <OverlayPortalHost />
              {isPrimaryScene && hasCloudPublicConfig() ? <WelcomeAfterSignOut /> : null}
            </OverlayPortalProvider>
          </SafeAreaProvider>
        </KeyboardProvider>
      </GestureHandlerRootView>
    </>
  );
}
