import { useAtomValue } from "@effect/atom-react";
import {
  buildMobileCustomShortcutOverrides,
  captainThreadIdFromCommand,
  extractMobileCaptainShortcutCommands,
  resolveCaptainShortcutTarget,
  selectPrimaryKeybindingsSource,
} from "@t3tools/client-runtime/keybinding-rebind";
import { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
import { resolveThreadReferenceCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { mergeWithDefaultKeybindings } from "@t3tools/shared/keybindings";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

import { recordNitroClientViewGesture } from "../../connection/backgroundActivity.ts";
import { useMessages } from "../../i18n/messages.ts";
import {
  activeNavigationRouteAtom,
  canGoBackInActiveStack,
  canToggleActiveInspector,
  canToggleActiveSidebar,
  goBackInActiveStack,
  openAppLink,
  openNewChatWithDraft,
  openTabDetail,
  toggleActiveInspector,
  toggleActiveSidebar,
} from "../../navigation/rootNavigation.ts";
import { subscribeTabSplitLayout } from "../../navigation/splitView.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { toggleOpenCaptain, useCanFoldCaptain } from "../../state/captainFold.ts";
import { beginNewChat } from "../../state/newChat.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import {
  copyText,
  hideToast,
  setHardwareKeyboardCommands,
  setHardwareKeyboardCustomBindings,
  showToast,
} from "../../ui/uikit.ts";
import {
  commandPaletteOpenAtom,
  handleCommandPaletteKey,
  openCommandPalette,
  PALETTE_HARDWARE_COMMANDS,
  registerCommandPaletteCommandRunner,
} from "./CommandPalette.tsx";
import {
  dispatchHardwareKeyboardCommand,
  getRegisteredHardwareKeyboardCommands,
  resolveHardwareEscapeCommandOverlap,
  subscribeToHardwareKeyboardCommandRegistrations,
  threadJumpHints,
  type HardwareKeyboardCommand,
} from "./hardwareKeyboardCommands.ts";

const NO_THREAD = Atom.make(null);

/**
 * Mirrors apps/mobile's HardwareKeyboardCommandProvider:
 * synchronizes enabled global hardware shortcuts with native iOS/Android key capture, opens the
 * Command Palette on Cmd+K / Ctrl+K, and dispatches global & screen-level keyboard shortcuts.
 */
export function HardwareKeyboardCommandProvider() {
  const m = useMessages();
  const paletteOpen = useAtomValue(commandPaletteOpenAtom);
  const activeRoute = useAtomValue(activeNavigationRouteAtom);
  const activeThreadRef = activeRoute.threadRef;
  const activeThread = useAtomValue(
    activeThreadRef ? environmentThreadShells.threadShellAtom(activeThreadRef) : NO_THREAD,
  );
  const registeredCommands = useSyncExternalStore(
    subscribeToHardwareKeyboardCommandRegistrations,
    getRegisteredHardwareKeyboardCommands,
    getRegisteredHardwareKeyboardCommands,
  );
  const canFoldCaptain = useCanFoldCaptain(activeThreadRef);
  const splitControlsKey = useSyncExternalStore(
    subscribeTabSplitLayout,
    () => `${canToggleActiveSidebar() ? 1 : 0}:${canToggleActiveInspector() ? 1 : 0}`,
    () => "0:0",
  );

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
            m,
          ),
    [activeThread, activeThreadRef, m],
  );

  const presentationById = useAtomValue(environmentPresentations.presentationsAtom);
  const customOverrides = useMemo(() => {
    const keybindingsSource = selectPrimaryKeybindingsSource(
      [...presentationById.values()].map((entry) => ({
        environmentId: entry.entry.target.environmentId,
        connected: entry.connection.phase === "connected",
        serverConfig: entry.serverConfig,
      })),
    );
    const merged = mergeWithDefaultKeybindings(keybindingsSource?.serverConfig?.keybindings ?? []);
    const visibleThreads = filterSearchableThreads(
      appAtomRegistry.get(environmentThreadShells.visibleThreadShellsAtom),
    );
    return buildMobileCustomShortcutOverrides(merged, {
      platform: Platform.OS === "ios" ? "MacIntel" : "Linux",
      resolveCaptainTitle: (threadId) => {
        const resolved = resolveCaptainShortcutTarget(visibleThreads, threadId);
        return resolved.kind === "captain"
          ? m(msg`Open captain: ${{ captain: resolved.thread.title }}`)
          : undefined;
      },
    });
  }, [m, presentationById]);
  const captainCommands = useMemo(
    () => extractMobileCaptainShortcutCommands(customOverrides),
    [customOverrides],
  );
  const customBindingsJson = useMemo(() => JSON.stringify(customOverrides), [customOverrides]);

  const enabledCommands = useMemo((): ReadonlyArray<HardwareKeyboardCommand> => {
    if (paletteOpen) return PALETTE_HARDWARE_COMMANDS;
    const commands = resolveHardwareEscapeCommandOverlap(registeredCommands);
    commands.add("commandPalette");
    commands.add("newTask");
    // Gated natively behind UIApplication.shared.supportsMultipleScenes in HardwareKeyboardManager.swift
    // (Info.plist currently sets UIApplicationSupportsMultipleScenes = false).
    commands.add("newWindow");
    for (const captainCommand of captainCommands) {
      commands.add(captainCommand);
    }
    if (
      activeRoute.name !== "Chats" &&
      activeRoute.name !== "OverflowChats" &&
      activeRoute.name !== "Thread"
    ) {
      for (const cmd of commands) {
        if (cmd.startsWith("thread.jump.")) commands.delete(cmd);
      }
    }
    if (canGoBackInActiveStack()) commands.add("back");
    const [canToggleSidebarFlag, canToggleInspectorFlag] = splitControlsKey.split(":");
    if (canToggleSidebarFlag === "1") commands.add("toggleSidebar");
    if (canToggleInspectorFlag === "1") commands.add("toggleInspector");
    if (activeThreadRef !== null) {
      commands.add("agents");
      commands.add("files");
      commands.add("terminal");
      commands.add("review");
      if (activeRoute.name !== "ThreadTerminal") {
        commands.add("copyThreadReference");
        if (canFoldCaptain) commands.add("toggleCaptainThreads");
      }
    }
    return [...commands];
  }, [
    activeRoute.name,
    activeThreadRef,
    canFoldCaptain,
    captainCommands,
    paletteOpen,
    registeredCommands,
    splitControlsKey,
  ]);

  const onCommand = useCallback(
    (command: HardwareKeyboardCommand) => {
      if (command !== "threadJumpRelease") {
        recordNitroClientViewGesture();
      }
      if (command === "threadJumpHold" || command === "threadJumpRelease") {
        threadJumpHints.setModifierHeld(command === "threadJumpHold");
        return;
      }
      if (handleCommandPaletteKey(command)) return;
      if (command === "commandPalette") {
        openCommandPalette();
        return;
      }
      if (dispatchHardwareKeyboardCommand(command)) return;

      const captainThreadId = captainThreadIdFromCommand(command);
      if (captainThreadId !== null) {
        const visibleThreads = filterSearchableThreads(
          appAtomRegistry.get(environmentThreadShells.visibleThreadShellsAtom),
        );
        const resolved = resolveCaptainShortcutTarget(visibleThreads, captainThreadId);
        if (resolved.kind !== "captain") {
          showToast({
            message:
              resolved.kind === "unpromoted"
                ? m(msg`“${{ captain: resolved.thread.title }}” is no longer a captain.`)
                : m(msg("This captain is archived, deleted, or on a disconnected machine.")),
            actionTitle: "",
            onAction: () => {},
            onDismiss: () => {},
          });
          setTimeout(() => hideToast(), 3_000);
          return;
        }
        openAppLink({
          kind: "thread",
          environmentId: resolved.thread.environmentId,
          threadId: resolved.thread.id,
        });
        return;
      }

      if (command === "copyThreadReference") {
        if (copyTarget === null) return;
        copyText(copyTarget.value);
        showToast({
          message: copyTarget.successTitle,
          actionTitle: "",
          onAction: () => {},
          onDismiss: () => {},
        });
        setTimeout(() => hideToast(), 2_500);
        return;
      }

      if (command === "newTask" || command === "newWindow") {
        beginNewChat();
        openNewChatWithDraft();
        return;
      }

      if (command === "back") {
        goBackInActiveStack();
        return;
      }

      if (command === "toggleSidebar") {
        toggleActiveSidebar();
        return;
      }

      if (command === "toggleInspector") {
        toggleActiveInspector();
        return;
      }

      if (activeThreadRef === null) return;
      if (command === "toggleCaptainThreads") {
        toggleOpenCaptain(activeThreadRef);
        return;
      }
      if (command === "agents" && activeRoute.name !== "ThreadAgents") {
        openTabDetail("Chats", "ThreadAgents", activeThreadRef);
      } else if (command === "files" && activeRoute.name !== "ThreadFiles") {
        openTabDetail("Chats", "ThreadFiles", activeThreadRef);
      } else if (command === "terminal" && activeRoute.name !== "ThreadTerminal") {
        openTabDetail("Chats", "ThreadTerminal", activeThreadRef);
      } else if (command === "review" && activeRoute.name !== "ThreadReview") {
        openTabDetail("Chats", "ThreadReview", activeThreadRef);
      }
    },
    [activeRoute.name, activeThreadRef, copyTarget, m],
  );

  useEffect(() => {
    registerCommandPaletteCommandRunner(onCommand);
    return () => registerCommandPaletteCommandRunner(null);
  }, [onCommand]);

  useEffect(() => {
    setHardwareKeyboardCustomBindings(customBindingsJson);
  }, [customBindingsJson]);

  useEffect(() => {
    setHardwareKeyboardCommands(enabledCommands, (raw) => {
      onCommand(raw as HardwareKeyboardCommand);
    });
  }, [enabledCommands, onCommand]);

  useEffect(() => () => setHardwareKeyboardCommands([], undefined), []);

  return null;
}
