import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  captainThreadIdFromCommand,
  isCaptainOpenKeybindingCommand,
  resolveCaptainShortcutTarget,
} from "@t3tools/client-runtime/keybinding-rebind";
import { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AnyRouter } from "@tanstack/react-router";
import { msg, mSource, select, type M } from "gt-react";

import {
  dispatchCommandPalette,
  isCommandPaletteMounted,
  triggerCommandPaletteRebind,
  useCommandPaletteStore,
} from "../commandPaletteStore";
import { overlayModeForCommand } from "../components/CommandPalette.logic";
import { APPEARANCE_OPTIONS, notifyThemeSaveFailure } from "../components/CommandPaletteThemeItems";
import { toggleThemeEditorForTheme } from "../components/settings/themeEditorStore";
import { closeThreadHistoryMenu } from "../components/sidebar/threadHistoryMenuStore";
import { toastManager } from "../components/ui/toast";
import { getThemeSnapshot, setAppearanceMode } from "../hooks/useTheme";
import { openNewAppWindow } from "../lib/openThreadInNewWindow";
import { closeOpenModelPickers } from "../modelPickerVisibility";
import { markThreadSwitchIntent } from "../observability/perfTelemetry";
import { isRightPanelOpen, selectActiveRightPanel, useRightPanelStore } from "../rightPanelStore";
import { readVisibleThreadShells } from "../state/entities";
import { readPagePanelRef } from "../state/pagePanel";
import { type CommandHandler, type CommandScopeOptions, registerCommands } from "./dispatcher";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { recordThreadVisit } from "../threadNavigationHistory";
import { isThreadPoppedOut, revealThreadPopout } from "../threadPopoutStore";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../threadRoutes";

function consume(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

function isImeComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

function isCommandPaletteShortcutEvent(event: KeyboardEvent): boolean {
  return isCommandPaletteMounted() && !isImeComposing(event);
}

export function openCaptainByThreadId(
  router: AnyRouter,
  threadId: ThreadId,
  messages: M = mSource,
  readThreads: typeof readVisibleThreadShells = readVisibleThreadShells,
): boolean {
  const searchable = filterSearchableThreads(readThreads());
  const resolved = resolveCaptainShortcutTarget(searchable, threadId);
  if (resolved.kind !== "captain") {
    toastManager.add({
      id: `captain-shortcut-unavailable:${threadId}`,
      title: messages(msg("Captain not found")),
      description:
        resolved.kind === "unpromoted"
          ? messages(msg`“${{ captain: resolved.thread.title }}” is no longer a captain.`)
          : messages(msg("This captain is archived, deleted, or on a disconnected machine.")),
      timeout: 3000,
    });
    return false;
  }
  const thread = resolved.thread;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  if (isThreadPoppedOut(threadRef)) {
    revealThreadPopout(threadRef);
    return true;
  }
  markThreadSwitchIntent("shortcut", scopedThreadKey(threadRef));
  recordThreadVisit(
    {
      environmentId: thread.environmentId,
      threadId: thread.id,
      projectId: thread.projectId,
      title: thread.title,
    },
    { refreshTimestamp: true },
  );
  void router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(threadRef),
  });
  return true;
}

const toggleOverlay =
  (command: Parameters<typeof overlayModeForCommand>[0]): CommandHandler =>
  (event) => {
    const mode = overlayModeForCommand(command);
    if (mode === null) return false;
    consume(event);
    if (event.repeat) return;
    if (mode === "command") {
      const current = useCommandPaletteStore.getState();
      if (current.open && current.mode === "command") {
        // Pressing Cmd+K inside the open Command Palette starts rebinding instead of closing it.
        triggerCommandPaletteRebind();
        return;
      }
    }
    dispatchCommandPalette({ _tag: "ToggleMode", mode });
  };

/**
 * Palette, theme and usage shortcuts. They read the route, panels and theme
 * when the key is pressed, and are live only while the palette is mounted.
 */
export function installCommandPaletteCommands(
  router: AnyRouter,
  options: Pick<CommandScopeOptions, "keybindings"> & {
    messages?: M;
    readThreads?: typeof readVisibleThreadShells;
  } = {},
): () => void {
  const m = options.messages ?? mSource;
  const readThreads = options.readThreads ?? readVisibleThreadShells;
  const readRouteTarget = () => resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});

  // A child search (files, contents) goes back to the palette on Escape before
  // its own widgets or the dialog can treat the key as a close.
  const disposeEscape = registerCommands(
    {},
    {
      capture: true,
      when: isCommandPaletteShortcutEvent,
      onKeyDown: (event) => {
        if (event.key !== "Escape") return false;
        const { open, mode } = useCommandPaletteStore.getState();
        if (!open || mode === "command") return false;
        consume(event);
        if (event.repeat) return;
        dispatchCommandPalette({ _tag: "BackToCommand" });
      },
    },
  );

  const disposeCommands = registerCommands(
    {
      "appearance.cycle": (event) => {
        consume(event);
        if (event.repeat) return;
        const { appearanceMode } = getThemeSnapshot();
        const index = APPEARANCE_OPTIONS.findIndex((option) => option.mode === appearanceMode);
        const nextMode = APPEARANCE_OPTIONS[(index + 1) % APPEARANCE_OPTIONS.length]!.mode;
        if (!setAppearanceMode(nextMode)) {
          notifyThemeSaveFailure(m);
          return;
        }
        toastManager.add({
          id: "appearance-cycle",
          title: m(
            msg`${select(
              { mode: nextMode },
              {
                system: "Appearance: System",
                light: "Appearance: Light",
                other: "Appearance: Dark",
              },
            )}`,
          ),
          timeout: 1500,
        });
      },
      "theme.select": (event) => {
        consume(event);
        if (event.repeat) return;
        dispatchCommandPalette({ _tag: "OpenChangeTheme" });
      },
      "themeEditor.toggle": (event) => {
        consume(event);
        if (event.repeat) return;
        const { theme, themeHalves, resolvedTheme } = getThemeSnapshot();
        toggleThemeEditorForTheme({ theme, themeHalves, initialAppearance: resolvedTheme });
      },
      "usage.open": (event) => {
        consume(event);
        if (event.repeat) return;
        dispatchCommandPalette({ _tag: "SetOpen", open: false });
        closeThreadHistoryMenu();
        closeOpenModelPickers();
        void router.navigate({ to: "/usage" });
      },
      "window.new": (event) => {
        consume(event);
        if (event.repeat) return;
        void openNewAppWindow();
      },
      "commandPalette.toggle": toggleOverlay("commandPalette.toggle"),
      "filePicker.toggle": toggleOverlay("filePicker.toggle"),
      "projectSearch.toggle": toggleOverlay("projectSearch.toggle"),
    },
    {
      ...options,
      when: isCommandPaletteShortcutEvent,
      dynamicCommand: {
        match: isCaptainOpenKeybindingCommand,
        handle: (command, event) => {
          const threadId = captainThreadIdFromCommand(command);
          if (threadId === null) return false;
          consume(event);
          if (event.repeat) return;
          dispatchCommandPalette({ _tag: "SetOpen", open: false });
          closeThreadHistoryMenu();
          closeOpenModelPickers();
          openCaptainByThreadId(router, threadId, m, readThreads);
        },
      },
      context: () => {
        const target = readRouteTarget();
        const threadRef = target?.kind === "server" ? target.threadRef : null;
        return {
          terminalOpen: threadRef
            ? selectThreadTerminalUiState(
                useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
                threadRef,
              ).terminalOpen
            : false,
          rightPanelOpen: isRightPanelOpen(
            threadRef ?? readPagePanelRef(router.state.location.pathname),
          ),
          previewOpen: threadRef
            ? selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, threadRef) ===
              "preview"
            : false,
          usagePageOpen: router.state.location.pathname === "/usage",
          draftThreadRoute: target?.kind === "draft",
        };
      },
    },
  );

  return () => {
    disposeEscape();
    disposeCommands();
  };
}
