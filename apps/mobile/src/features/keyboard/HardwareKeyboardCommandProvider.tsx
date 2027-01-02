import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import {
  buildMobileCustomShortcutOverrides,
  captainThreadIdFromCommand,
  extractMobileCaptainShortcutCommands,
  resolveCaptainShortcutTarget,
  selectPrimaryKeybindingsSource,
} from "@t3tools/client-runtime/keybinding-rebind";
import { NO_FOLDABLE_CAPTAIN_ATOM } from "@t3tools/client-runtime/state/captain";
import { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
import { resolveThreadReferenceCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { mergeWithDefaultKeybindings } from "@t3tools/shared/keybindings";
import { msg, useMessages } from "gt-react-native";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PropsWithChildren,
  type ReactNode,
} from "react";

import { Platform } from "react-native";
import { copyThreadReference } from "../../lib/copyThreadReference";

import {
  firstWorkspaceDetailOpen,
  workspaceHasColumns,
} from "../layout/workspace/workspace-selection-store";
import { T3KeyboardCommands } from "../../native/T3KeyboardCommands";
import { readVisibleThreadShells, useQuietThreadShell } from "../../state/entities";
import { appAtomRegistry } from "../../state/atom-registry";
import { useToggleCaptainFold } from "../../state/captainFold";
import { foldableCaptainAtom } from "../../state/threads";
import { connectedEnvironmentIdsAtom, environmentPresentations } from "../../state/presentation";
import { openNewWindow, supportsMultipleWindows } from "../../native/multiWindow";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { GitActionProgress } from "../../state/use-vcs-action-state";
import { useThreadListActions } from "../home/useThreadListActions";
import { CustomSnoozeSheet } from "../threads/CustomSnoozeSheet";
import { GitActionProgressOverlay } from "../threads/GitActionProgressOverlay";
import { CommandPalette } from "./CommandPalette";
import {
  dispatchHardwareKeyboardCommand,
  getRegisteredHardwareKeyboardCommands,
  parseActiveThreadPath,
  subscribeToHardwareKeyboardCommandRegistrations,
  type HardwareKeyboardCommand,
} from "./hardwareKeyboardCommands";
import { threadJumpHints } from "./threadKeyboardShortcuts";
import { selectWorkspaceDetail } from "../layout/workspace/workspace-detail-selection";

const EMPTY_COPY_FEEDBACK: GitActionProgress = {
  phase: "idle",
  label: null,
  description: null,
};
const COPY_FEEDBACK_DISMISS_MS = 3_000;

const CommandPaletteContext = createContext<ReactNode>(null);

/** Render inside the workspace so palette actions share its navigation and pane state. */
export function HardwareKeyboardCommandOverlay() {
  return use(CommandPaletteContext);
}

export function HardwareKeyboardCommandProvider({
  children,
  pathname,
}: PropsWithChildren<{ readonly pathname: string }>) {
  const navigation = useNavigation();
  const messages = useMessages();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [customSnoozeThread, setCustomSnoozeThread] = useState<EnvironmentThreadShell | null>(null);
  const { snoozeThread } = useThreadListActions();
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  const activeThreadRef = useMemo(() => parseActiveThreadPath(pathname), [pathname]);
  // Quiet, so a streaming thread does not rebuild the copy target, `onCommand` and the palette.
  const activeThread = useQuietThreadShell(activeThreadRef);
  const copyTarget = useMemo(
    () =>
      activeThreadRef === null
        ? null
        : resolveThreadReferenceCopyTarget(
            {
              threadRef: activeThreadRef,
              title: activeThread?.title ?? "",
              pullRequests: activeThread?.pullRequests,
              linkedPullRequestUrl:
                (activeThread?.linkedPullRequest ?? activeThread?.branchPullRequest)?.url ?? null,
            },
            messages,
          ),
    [activeThread, activeThreadRef, messages],
  );
  const [copyFeedback, setCopyFeedback] = useState<GitActionProgress>(EMPTY_COPY_FEEDBACK);
  const copyRequestIdRef = useRef(0);
  const copyFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dismissCopyFeedback = useCallback(() => {
    if (copyFeedbackTimerRef.current !== null) {
      clearTimeout(copyFeedbackTimerRef.current);
      copyFeedbackTimerRef.current = null;
    }
    setCopyFeedback(EMPTY_COPY_FEEDBACK);
  }, []);
  const showCopyFeedback = useCallback((feedback: GitActionProgress) => {
    if (copyFeedbackTimerRef.current !== null) {
      clearTimeout(copyFeedbackTimerRef.current);
    }
    setCopyFeedback(feedback);
    copyFeedbackTimerRef.current = setTimeout(() => {
      copyFeedbackTimerRef.current = null;
      setCopyFeedback(EMPTY_COPY_FEEDBACK);
    }, COPY_FEEDBACK_DISMISS_MS);
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the copy feedback timer on unmount
  useEffect(
    () => () => {
      if (copyFeedbackTimerRef.current !== null) {
        clearTimeout(copyFeedbackTimerRef.current);
      }
    },
    [],
  );
  const registeredCommands = useSyncExternalStore(
    subscribeToHardwareKeyboardCommandRegistrations,
    getRegisteredHardwareKeyboardCommands,
    getRegisteredHardwareKeyboardCommands,
  );
  const serverConfigs = useAtomValue(environmentPresentations.serverConfigsAtom);
  const connectedEnvironmentIds = useAtomValue(connectedEnvironmentIdsAtom);
  const customOverrides = useMemo(() => {
    const keybindingsSource = selectPrimaryKeybindingsSource(
      [...serverConfigs.entries()].map(([environmentId, serverConfig]) => ({
        environmentId,
        connected: connectedEnvironmentIds.includes(environmentId),
        serverConfig,
      })),
    );
    const merged = mergeWithDefaultKeybindings(keybindingsSource?.serverConfig?.keybindings ?? []);
    const visibleThreads = filterSearchableThreads(readVisibleThreadShells());
    return buildMobileCustomShortcutOverrides(merged, {
      platform: Platform.OS === "ios" ? "MacIntel" : "Linux",
      resolveCaptainTitle: (threadId) => {
        const resolved = resolveCaptainShortcutTarget(visibleThreads, threadId);
        return resolved.kind === "captain"
          ? messages(msg`Open captain: ${{ captain: resolved.thread.title }}`)
          : undefined;
      },
    });
  }, [connectedEnvironmentIds, messages, serverConfigs]);
  const canFoldCaptain = useAtomValue(
    activeThreadRef ? foldableCaptainAtom(activeThreadRef) : NO_FOLDABLE_CAPTAIN_ATOM,
    (captain) => captain !== null,
  );
  const toggleCaptainFold = useToggleCaptainFold();
  const captainCommands = useMemo(
    () => extractMobileCaptainShortcutCommands(customOverrides),
    [customOverrides],
  );
  const customBindingsJson = useMemo(() => JSON.stringify(customOverrides), [customOverrides]);

  const enabledCommands = useMemo(() => {
    const commands = new Set<HardwareKeyboardCommand>(registeredCommands);
    if (paletteOpen || customSnoozeThread !== null || commands.has("paletteDismiss")) {
      commands.delete("exitFullscreenComposer");
    }
    commands.add("newTask");
    if (supportsMultipleWindows()) commands.add("newWindow");
    commands.add("commandPalette");
    if (!paletteOpen) {
      for (const captainCommand of captainCommands) {
        commands.add(captainCommand);
      }
    }
    if (pathname !== "/" && !pathname.startsWith("/threads/")) {
      for (const command of commands) {
        if (command.startsWith("thread.jump.")) commands.delete(command);
      }
    }
    if (pathname !== "/" || navigation.canGoBack()) commands.add("back");
    if (activeThreadRef !== null) {
      commands.add("files");
      commands.add("artifacts");
      commands.add("terminal");
      commands.add("review");
      if (pathname.split("/")[4] !== "terminal") {
        commands.add("copyThreadReference");
        if (canFoldCaptain) commands.add("toggleCaptainThreads");
      }
    }
    return [...commands];
  }, [
    activeThreadRef,
    canFoldCaptain,
    captainCommands,
    customSnoozeThread,
    paletteOpen,
    pathname,
    registeredCommands,
    navigation,
  ]);

  const onCommand = useCallback(
    (command: HardwareKeyboardCommand) => {
      if (command === "threadJumpHold" || command === "threadJumpRelease") {
        threadJumpHints.setModifierHeld(command === "threadJumpHold");
        return;
      }
      if (command === "commandPalette") {
        setPaletteOpen(true);
        return;
      }
      if (dispatchHardwareKeyboardCommand(command)) return;

      const captainThreadId = captainThreadIdFromCommand(command);
      if (captainThreadId !== null) {
        const visibleThreads = filterSearchableThreads(readVisibleThreadShells());
        const resolved = resolveCaptainShortcutTarget(visibleThreads, captainThreadId);
        if (resolved.kind !== "captain") {
          showCopyFeedback({
            phase: "error",
            label: messages(msg("Captain not found")),
            description:
              resolved.kind === "unpromoted"
                ? messages(msg`“${{ captain: resolved.thread.title }}” is no longer a captain.`)
                : messages(msg("This captain is archived, deleted, or on a disconnected machine.")),
          });
          return;
        }
        const target = resolved.thread;
        if (
          activeThreadRef !== null &&
          activeThreadRef.environmentId === target.environmentId &&
          activeThreadRef.threadId === target.id
        ) {
          return;
        }
        navigation.dispatch(
          selectWorkspaceDetail({
            name: "Thread",
            params: {
              environmentId: String(target.environmentId),
              threadId: String(target.id),
            },
          }),
        );
        return;
      }

      if (command === "toggleCaptainThreads") {
        if (activeThreadRef === null) return;
        const captain = appAtomRegistry.get(foldableCaptainAtom(activeThreadRef));
        if (captain !== null) toggleCaptainFold(captain.ref, captain.preview);
        return;
      }

      if (command === "copyThreadReference") {
        if (copyTarget === null) return;
        const requestId = ++copyRequestIdRef.current;
        void copyThreadReference(copyTarget).then((didCopy) => {
          if (requestId !== copyRequestIdRef.current) return;
          showCopyFeedback(
            didCopy
              ? {
                  phase: "success",
                  label: copyTarget.successTitle,
                  description: copyTarget.description,
                }
              : {
                  phase: "error",
                  label: copyTarget.failureTitle,
                  description: messages(msg("Try again.")),
                },
          );
        });
        return;
      }

      if (command === "newTask") {
        navigation.dispatch(selectWorkspaceDetail({ name: "Thread", params: { draft: {} } }));
        return;
      }
      if (command === "newWindow") {
        void openNewWindow();
        return;
      }
      if (command === "back") {
        // Beside a visible list, the first detail page has nothing to go back to.
        if (Platform.OS === "ios" && workspaceHasColumns() && firstWorkspaceDetailOpen(navigation))
          return;
        if (navigation.canGoBack()) {
          navigation.goBack();
        } else {
          navigation.dispatch(StackActions.replace("Home"));
        }
        return;
      }

      const thread = parseActiveThreadPath(pathname);
      if (!thread) return;
      if (command === "files" && !/\/files(?:\/|$)/.test(pathname)) {
        navigation.navigate("ThreadFiles", thread);
      }
      if (command === "artifacts") {
        navigation.navigate("ThreadArtifacts", {
          environmentId: String(thread.environmentId),
          threadId: String(thread.threadId),
        });
      }
      if (command === "terminal" && !/\/terminal(?:\/|$)/.test(pathname)) {
        navigation.navigate("ThreadTerminal", thread);
      }
      if (command === "review" && !/\/review(?:\/|$)/.test(pathname)) {
        navigation.navigate("ThreadReview", thread);
      }
    },
    [
      activeThreadRef,
      messages,
      copyTarget,
      navigation,
      pathname,
      showCopyFeedback,
      toggleCaptainFold,
    ],
  );

  const palette = useMemo(
    () => (
      <>
        {paletteOpen ? (
          <CommandPalette
            pathname={pathname}
            onClose={closePalette}
            onCommand={onCommand}
            onRequestCustomSnooze={setCustomSnoozeThread}
          />
        ) : null}
        {customSnoozeThread ? (
          <CustomSnoozeSheet
            onClose={() => setCustomSnoozeThread(null)}
            onSnooze={(snoozedUntil) => {
              const target = customSnoozeThread;
              setCustomSnoozeThread(null);
              void snoozeThread(target, snoozedUntil);
            }}
          />
        ) : null}
      </>
    ),
    [closePalette, customSnoozeThread, onCommand, paletteOpen, pathname, snoozeThread],
  );

  return (
    <CommandPaletteContext value={palette}>
      <T3KeyboardCommands
        enabledCommands={enabledCommands}
        customBindingsJson={customBindingsJson}
        onCommand={onCommand}
      >
        {children}
      </T3KeyboardCommands>
      <GitActionProgressOverlay progress={copyFeedback} onDismiss={dismissCopyFeedback} />
    </CommandPaletteContext>
  );
}
