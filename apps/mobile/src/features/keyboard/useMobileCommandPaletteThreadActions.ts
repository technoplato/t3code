import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isReadAloudActive } from "@t3tools/client-runtime/read-aloud";
import { selectSpeakableReplies } from "@t3tools/client-runtime/read-aloud-replies";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  buildCurrentThreadPaletteActions,
  buildReadAloudPaletteActions,
  type CurrentThreadPaletteActionDescriptor,
  type CurrentThreadPaletteActionId,
  type CurrentThreadPaletteIcon,
  type CurrentThreadPaletteItemDescriptor,
} from "@t3tools/client-runtime/state/thread-command-palette-actions";
import { canSnooze, effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { resolveLatestThreadForkTarget } from "@t3tools/client-runtime/state/thread-workflows";
import {
  resolveGlobalThinkingVisibility,
  resolveThreadInlineAssetsExpansion,
  resolveThreadThinkingDisplay,
  resolveThreadToolCallExpansion,
  resolveToolCallDisplay,
  shouldExpandToolCallsByDefault,
} from "@t3tools/client-runtime/work-log/thinking-visibility";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThinkingVisibility } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Clipboard from "expo-clipboard";
import { useGT, useMessages } from "gt-react-native";
import { useSyncExternalStore } from "react";

import type { AppSymbolName } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import {
  EXPAND_INLINE_ASSETS_BY_DEFAULT,
  EXPAND_THINKING_BY_DEFAULT,
} from "../../persistence/mobile-preferences";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import {
  markMobileGlobalInlineAssetsChange,
  resetMobileThreadInlineAssetsExpanded,
  setMobileThreadInlineAssetsExpanded,
  useMobileThreadInlineAssetsPreference,
} from "../../state/thread-inline-assets";
import {
  markMobileGlobalThinkingChange,
  resetMobileThreadThinkingVisibility,
  setMobileThreadThinkingVisibility,
  useMobileThreadThinkingPreference,
} from "../../state/thread-thinking";
import {
  markMobileGlobalToolCallsChange,
  resetMobileThreadToolCallsExpanded,
  setMobileThreadToolCallsExpanded,
  useMobileThreadToolCallExpansionPreference,
} from "../../state/thread-tool-calls";
import { remoteOpenEnvironment, useRemoteOpenDevices } from "../../state/remoteOpen";
import { tandemListenEnvironment, useTandemListenState } from "../../state/tandemListen";
import { getCurrentMobileClientId } from "../../connection/background-activity";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { threadCanArchive } from "../home/threadArchive";
import { useThreadListActions } from "../home/useThreadListActions";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { readThreadShell, waitForThreadShell } from "../threads/threadForkNavigation";
import { readAloudController } from "../read-aloud/playback";
import { alertReadAloudError } from "../read-aloud/ReadAloudButton";
import {
  enableMobileReadAloud,
  toggleMobileReadAloud,
  useReadAloudSettings,
} from "../read-aloud/useReadAloudSettings";
import {
  resolveThreadListSnoozeMenuSelection,
  resolveThreadListSnoozePresets,
} from "../threads/threadList";
import type { CommandPaletteItem } from "./commandPaletteItems";

function isThinkingVisibility(value: string): value is ThinkingVisibility {
  return value === "expanded" || value === "collapsed" || value === "hidden";
}

function resolveSnoozeSelectionAtNow(
  event: string,
  displayedPresets: ReadonlyArray<ReturnType<typeof resolveThreadListSnoozePresets>[number]>,
  presets: Parameters<typeof resolveThreadListSnoozeMenuSelection>[0]["presets"],
  resolve: NonNullable<Parameters<typeof resolveThreadListSnoozeMenuSelection>[0]["resolve"]>,
) {
  return resolveThreadListSnoozeMenuSelection({
    event,
    displayedPresets,
    now: new Date(),
    presets,
    resolve,
  });
}

function mobileIconFor(icon: CurrentThreadPaletteIcon): AppSymbolName {
  switch (icon) {
    case "fork":
      return "arrow.triangle.branch";
    case "rename":
      return "pencil";
    case "settle":
      return "checkmark.circle";
    case "unsettle":
      return "arrow.uturn.backward";
    case "snooze":
      return "clock";
    case "wake":
      return "alarm";
    case "thinking":
      return "brain";
    case "tool-calls":
      return "wrench.and.screwdriver";
    case "inline-assets":
      return "doc.richtext";
    case "auto-settle":
      return "timer";
    case "pin":
      return "pin";
    case "unpin":
      return "pin.slash";
    case "mark-unread":
      return "envelope.badge";
    case "regenerate-title":
      return "arrow.clockwise";
    case "open-in-new-window":
      return "square.split.2x1";
    case "open-on-device":
      return "square.and.arrow.up";
    case "device-phone":
      return "iphone";
    case "device-tablet":
      return "ipad";
    case "device-laptop":
      return "laptopcomputer";
    case "device-desktop":
      return "desktopcomputer";
    case "device-vision":
      return "eye";
    case "device-web":
      return "globe";
    case "new-thread-on-branch":
      return "square.and.pencil";
    case "turn-into-project":
      return "folder.badge.plus";
    case "copy-path":
      return "folder";
    case "copy-branch":
      return "arrow.triangle.branch";
    case "copy-thread-id":
      return "doc.on.doc";
    case "read-aloud":
      return "speaker.wave.2";
    case "read-aloud-off":
      return "slash.circle";
    case "read-aloud-stop":
      return "stop.fill";
    case "tandem-listen":
      return "waveform";
    case "tandem-listen-stop":
      return "stop.fill";
    case "archive":
      return "archivebox";
    case "delete":
      return "trash";
  }
}

export function useMobileCommandPaletteGlobalReadAloudActions(
  enabled: boolean,
): ReadonlyArray<CommandPaletteItem> {
  const m = useMessages();
  const readAloudSettings = useReadAloudSettings();
  const readAloudState = useSyncExternalStore(
    readAloudController.subscribe,
    readAloudController.getSnapshot,
  );
  if (!enabled) return [];
  return buildReadAloudPaletteActions(
    {
      enabled: readAloudSettings.provider !== "off",
      isReading: isReadAloudActive(readAloudState),
      hasAssistantReply: false,
    },
    m,
  ).map((descriptor) => ({
    key: `global:${descriptor.id}`,
    kind: "action",
    icon: mobileIconFor(descriptor.icon),
    title: descriptor.title,
    ...(descriptor.detail ? { detail: descriptor.detail } : {}),
    searchTerms: descriptor.searchTerms,
    run: () => {
      if (descriptor.id === "read-aloud:toggle") toggleMobileReadAloud();
      else if (descriptor.id === "read-aloud:stop") readAloudController.stop();
    },
  }));
}

export function useMobileCommandPaletteThreadActions(input: {
  readonly activeThread: EnvironmentThreadShell | null | undefined;
  readonly serverConfig: EnvironmentServerConfig | undefined;
  readonly nowMs: number;
  readonly onRequestCustomSnooze?: (thread: EnvironmentThreadShell) => void;
}): ReadonlyArray<CommandPaletteItem> {
  const gt = useGT();
  const m = useMessages();
  const { activeThread, serverConfig, nowMs, onRequestCustomSnooze } = input;
  const {
    archiveThread,
    confirmDeleteThread,
    pinThread,
    regenerateThreadTitle,
    renameThread,
    setThreadAutoSettle,
    settleThread,
    snoozeThread,
    unpinThread,
    unsettleThread,
    unsnoozeThread,
  } = useThreadListActions();
  const markThreadUnread = useAtomCommand(threadEnvironment.markUnread);
  const forkFromRun = useAtomCommand(threadEnvironment.forkFromRun, "fork thread");
  const openThreadOnDevice = useAtomCommand(remoteOpenEnvironment.openThread);
  const remoteOpenDevices = useRemoteOpenDevices(activeThread?.environmentId ?? null);
  const startTandemListen = useAtomCommand(tandemListenEnvironment.start, {
    reportFailure: false,
  });
  const stopTandemListen = useAtomCommand(tandemListenEnvironment.stop, {
    reportFailure: false,
  });
  const cancelTandemListen = useAtomCommand(tandemListenEnvironment.cancel, {
    reportFailure: false,
  });
  const tandemListenPermitted = useAtomValue(
    tandemListenEnvironment.start.permissionAtom(activeThread?.environmentId ?? null),
  );
  const { state: tandemListenState, autoSend: tandemListenAutoSend } = useTandemListenState(
    activeThread?.environmentId ?? null,
    activeThread?.id ?? null,
  );
  const selectDetail = useSelectWorkspaceDetail();
  const selectedThreadProjection = useQuietThreadStructure(
    activeThread ? { environmentId: activeThread.environmentId, threadId: activeThread.id } : null,
  );
  const readAloudSettings = useReadAloudSettings();
  const readAloudState = useSyncExternalStore(
    readAloudController.subscribe,
    readAloudController.getSnapshot,
  );
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const threadKey = activeThread
    ? scopedThreadKey(activeThread.environmentId, activeThread.id)
    : null;
  const threadThinkingPreference = useMobileThreadThinkingPreference(threadKey);
  const threadToolCallPreference = useMobileThreadToolCallExpansionPreference(threadKey);
  const threadInlineAssetsPreference = useMobileThreadInlineAssetsPreference(threadKey);

  if (!activeThread || threadKey === null) {
    return [];
  }

  const nowIso = new Date(nowMs).toISOString();
  const configLoaded = serverConfig !== undefined;
  const isSnoozed = configLoaded && effectiveSnoozed(activeThread, { now: nowIso });
  const isSettled = configLoaded && activeThread.settledOverride === "settled";
  const canSnoozeNow =
    configLoaded && !isSnoozed && !isSettled && canSnooze(activeThread, { now: nowIso });
  const snoozePresets = canSnoozeNow
    ? resolveThreadListSnoozePresets(
        {
          secondary: "snooze",
          now: nowIso,
          presets: serverConfig.settings.snoozePresets,
        },
        m,
      )
    : [];

  const preferencesLoaded = AsyncResult.isSuccess(preferences);
  const globalThinking = preferencesLoaded
    ? resolveGlobalThinkingVisibility({
        thinkingVisibility: preferences.value.thinkingVisibility,
        toolCallVisibility: preferences.value.toolCallVisibility,
        expandThinkingByDefault: preferences.value.expandThinkingByDefault,
        defaultExpanded: EXPAND_THINKING_BY_DEFAULT,
      })
    : "collapsed";
  const resolvedThinking = resolveThreadThinkingDisplay(threadThinkingPreference, globalThinking);

  const toolCallVisibility = preferencesLoaded
    ? (preferences.value.toolCallVisibility ?? "showAll")
    : "showAll";
  const globalToolCallsExpanded = preferencesLoaded
    ? shouldExpandToolCallsByDefault(
        resolveToolCallDisplay(
          toolCallVisibility,
          preferences.value.expandToolCallsByDefault ?? false,
        ),
      )
    : false;
  const resolvedToolCalls = resolveThreadToolCallExpansion(
    threadToolCallPreference,
    globalToolCallsExpanded,
  );
  const toolCallsVisible = toolCallVisibility !== "hideAll";

  const globalInlineAssetsExpanded = preferencesLoaded
    ? (preferences.value.expandInlineAssetsByDefault ?? EXPAND_INLINE_ASSETS_BY_DEFAULT)
    : EXPAND_INLINE_ASSETS_BY_DEFAULT;
  const resolvedInlineAssets = resolveThreadInlineAssetsExpansion(
    threadInlineAssetsPreference,
    globalInlineAssetsExpanded,
  );

  const matchingProjection =
    selectedThreadProjection !== null &&
    selectedThreadProjection.environmentId === activeThread.environmentId &&
    selectedThreadProjection.projection.thread.id === activeThread.id
      ? selectedThreadProjection
      : null;
  const forkTarget =
    matchingProjection !== null
      ? resolveLatestThreadForkTarget(matchingProjection.projection)
      : activeThread.forkedFrom?.type === "run"
        ? {
            sourceThreadId: activeThread.forkedFrom.threadId,
            runId: activeThread.forkedFrom.runId,
          }
        : null;

  const latestReply = selectSpeakableReplies(matchingProjection?.projection ?? null).latest;

  const descriptors = buildCurrentThreadPaletteActions(
    {
      canOperate: true,
      canFork: forkTarget !== null,
      canRename: true,
      remoteOpenDevices,
      branch: activeThread.branch ?? null,
      hasWorkspacePath: Boolean(activeThread.worktreePath),
      isPinned: activeThread.pinnedAt != null,
      isSettled,
      autoSettleEnabled: activeThread.autoSettleDisabledAt == null,
      isSnoozed,
      canSnoozeNow,
      isRegeneratingTitle: activeThread.titleRegeneration != null,
      isRunning: !threadCanArchive(activeThread.runtime),
      supports: {
        settlement: configLoaded,
        autoSettleOptOut: serverConfig?.environment.capabilities.threadAutoSettleOptOut === true,
        snooze: configLoaded,
        pinning: configLoaded,
        titleRegeneration: configLoaded,
      },
      snoozePresets,
      ...(preferencesLoaded
        ? {
            thinking: {
              effective: resolvedThinking._tag,
              global: globalThinking,
              hasOverride: resolvedThinking.source === "thread",
            },
            ...(toolCallsVisible
              ? {
                  toolCalls: {
                    effectiveExpanded: resolvedToolCalls.expanded,
                    globalExpanded: globalToolCallsExpanded,
                    hasOverride: resolvedToolCalls.source === "thread",
                  },
                }
              : {}),
            inlineAssets: {
              effectiveExpanded: resolvedInlineAssets.expanded,
              globalExpanded: globalInlineAssetsExpanded,
              hasOverride: resolvedInlineAssets.source === "thread",
            },
          }
        : {}),
      readAloud: {
        enabled: readAloudSettings.provider !== "off",
        isReading: isReadAloudActive(readAloudState),
        hasAssistantReply: latestReply !== null,
      },
      tandemListen: {
        available: tandemListenPermitted && tandemListenState.visible,
        activeHere: tandemListenState.listeningHere,
        lineCount: tandemListenState.lineCount,
      },
    },
    m,
  );

  const runAction = (actionId: CurrentThreadPaletteActionId) => {
    if (actionId === "thinking:thread:reset") {
      resetMobileThreadThinkingVisibility(threadKey);
      return;
    }
    if (actionId.startsWith("thinking:thread:")) {
      const value = actionId.slice("thinking:thread:".length);
      if (isThinkingVisibility(value)) {
        setMobileThreadThinkingVisibility(threadKey, value, globalThinking);
      }
      return;
    }
    if (actionId.startsWith("thinking:global:")) {
      const value = actionId.slice("thinking:global:".length);
      if (isThinkingVisibility(value)) {
        markMobileGlobalThinkingChange(threadKey);
        void savePreferences({
          thinkingVisibility: value,
          expandThinkingByDefault: value === "expanded",
        });
      }
      return;
    }
    if (actionId === "tool-calls:thread:reset") {
      resetMobileThreadToolCallsExpanded(threadKey);
      return;
    }
    if (actionId === "tool-calls:thread:expanded" || actionId === "tool-calls:thread:collapsed") {
      setMobileThreadToolCallsExpanded(
        threadKey,
        actionId === "tool-calls:thread:expanded",
        globalToolCallsExpanded,
      );
      return;
    }
    if (actionId === "tool-calls:global:expanded" || actionId === "tool-calls:global:collapsed") {
      markMobileGlobalToolCallsChange(threadKey);
      void savePreferences({ expandToolCallsByDefault: actionId === "tool-calls:global:expanded" });
      return;
    }
    if (actionId === "inline-assets:thread:reset") {
      resetMobileThreadInlineAssetsExpanded(threadKey);
      return;
    }
    if (
      actionId === "inline-assets:thread:expanded" ||
      actionId === "inline-assets:thread:collapsed"
    ) {
      setMobileThreadInlineAssetsExpanded(
        threadKey,
        actionId === "inline-assets:thread:expanded",
        globalInlineAssetsExpanded,
      );
      return;
    }
    if (
      actionId === "inline-assets:global:expanded" ||
      actionId === "inline-assets:global:collapsed"
    ) {
      markMobileGlobalInlineAssetsChange(threadKey);
      void savePreferences({
        expandInlineAssetsByDefault: actionId === "inline-assets:global:expanded",
      });
      return;
    }
    if (actionId === "tandem-listen:toggle") {
      const clientId = getCurrentMobileClientId();
      if (tandemListenState.listeningHere) {
        void stopTandemListen({
          environmentId: activeThread.environmentId,
          input: {
            threadId: activeThread.id,
            ...(clientId ? { clientId } : {}),
            send: tandemListenState.autoSend,
          },
        }).then((result) => {
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            Dialog.alert(gt`Failed to stop Tandem Listen`, gt`Please try again.`);
          }
        });
      } else {
        void startTandemListen({
          environmentId: activeThread.environmentId,
          input: {
            threadId: activeThread.id,
            ...(clientId ? { clientId } : {}),
            autoSend: tandemListenAutoSend,
          },
        }).then((result) => {
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            Dialog.alert(gt`Failed to start Tandem Listen`, gt`Please try again.`);
          }
        });
      }
      return;
    }
    if (actionId === "tandem-listen:cancel") {
      void cancelTandemListen({
        environmentId: activeThread.environmentId,
        input: { threadId: activeThread.id },
      }).then((result) => {
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          Dialog.alert(gt`Failed to cancel Tandem Listen`, gt`Please try again.`);
        }
      });
      return;
    }
    if (actionId.startsWith("open-on-device:")) {
      const deviceId = actionId.slice("open-on-device:".length);
      void openThreadOnDevice({
        environmentId: activeThread.environmentId,
        input: {
          deviceId,
          threadId: activeThread.id,
          environmentId: activeThread.environmentId,
        },
      }).then((result) => {
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          Dialog.alert(
            gt`Could not open on device`,
            gt`Make sure the device is online and try again.`,
          );
        }
      });
      return;
    }
    if (actionId === "snooze:custom") {
      onRequestCustomSnooze?.(activeThread);
      return;
    }
    if (actionId.startsWith("snooze:")) {
      const selection = resolveSnoozeSelectionAtNow(
        actionId,
        snoozePresets,
        serverConfig?.settings.snoozePresets,
        m,
      );
      if (selection._tag === "selected") {
        void snoozeThread(activeThread, selection.preset.snoozedUntil);
      } else if (selection._tag === "expired") {
        Dialog.alert(
          gt`Could not snooze thread`,
          gt`That snooze time has passed. Choose another time.`,
        );
      }
      return;
    }

    switch (actionId) {
      case "fork": {
        if (forkTarget === null) return;
        const targetThreadId = ThreadId.make(uuidv4());
        const targetRef = scopeThreadRef(activeThread.environmentId, targetThreadId);
        void forkFromRun({
          environmentId: activeThread.environmentId,
          input: {
            sourceThreadId: forkTarget.sourceThreadId,
            targetThreadId,
            runId: forkTarget.runId,
            title: `${activeThread.title} fork`,
            creationSource: "mobile",
          },
        }).then(async (result) => {
          if (isAtomCommandInterrupted(result)) return;
          if (result._tag !== "Success") {
            Dialog.alert(
              gt`Could not confirm fork`,
              gt`Reconnect and check the thread list before trying again.`,
            );
            return;
          }
          const targetThreadReady = await waitForThreadShell(targetRef);
          if (!targetThreadReady) {
            Dialog.alert(
              gt`Fork created`,
              gt`Its thread data did not reach this client. Reconnect and try opening it from the thread list.`,
            );
            return;
          }
          selectDetail({
            name: "Thread",
            params: { environmentId: activeThread.environmentId, threadId: targetThreadId },
          });
          const forkedShell = readThreadShell(targetRef);
          if (forkedShell !== null) {
            renameThread(forkedShell);
          }
        });
        return;
      }
      case "rename":
        renameThread(activeThread);
        return;
      case "settle":
        void settleThread(activeThread);
        return;
      case "unsettle":
        void unsettleThread(activeThread);
        return;
      case "unsnooze":
        void unsnoozeThread(activeThread);
        return;
      case "auto-settle:enabled":
      case "auto-settle:disabled":
        void setThreadAutoSettle(activeThread, actionId === "auto-settle:enabled");
        return;
      case "pin":
        void pinThread(activeThread);
        return;
      case "unpin":
        void unpinThread(activeThread);
        return;
      case "mark-unread":
        void markThreadUnread({
          environmentId: activeThread.environmentId,
          input: { threadId: activeThread.id },
        });
        return;
      case "regenerate-title":
        void regenerateThreadTitle(activeThread);
        return;
      case "copy-path":
        if (activeThread.worktreePath) {
          void Clipboard.setStringAsync(activeThread.worktreePath);
        }
        return;
      case "copy-branch":
        if (activeThread.branch) {
          void Clipboard.setStringAsync(activeThread.branch);
        }
        return;
      case "copy-thread-id":
        void Clipboard.setStringAsync(String(activeThread.id));
        return;
      case "read-aloud:toggle":
        toggleMobileReadAloud();
        return;
      case "read-aloud:stop":
        readAloudController.stop();
        return;
      case "read-aloud:read-last": {
        if (latestReply === null) return;
        const activeSettings = enableMobileReadAloud();
        const id = `${activeThread.environmentId}:${activeThread.id}:${latestReply.id}`;
        void readAloudController
          .start(id, latestReply.text, activeSettings, undefined, false, undefined, {
            windowsDrivePaths: serverConfig?.environment.capabilities.windowsDrivePaths,
          })
          .then((hasWords) => {
            if (hasWords) alertReadAloudError(id, gt`Could not read aloud`);
            else Dialog.alert(gt`The last reply has no text to read`);
          });
        return;
      }
      case "archive":
        void archiveThread(activeThread);
        return;
      case "delete":
        confirmDeleteThread(activeThread);
        return;
      case "open-in-new-window":
      case "new-thread-on-branch":
      case "turn-into-project":
        return;
    }
  };

  const mapAction = (descriptor: CurrentThreadPaletteActionDescriptor): CommandPaletteItem => ({
    key: `current-thread:${descriptor.id}`,
    kind: "action",
    icon: mobileIconFor(descriptor.icon),
    title: descriptor.title,
    ...(descriptor.nestedTitle ? { nestedTitle: descriptor.nestedTitle } : {}),
    ...(descriptor.nestedSearchTerms ? { nestedSearchTerms: descriptor.nestedSearchTerms } : {}),
    ...(descriptor.detail ? { detail: descriptor.detail } : {}),
    searchTerms: descriptor.searchTerms,
    ...(descriptor.checked !== undefined ? { checked: descriptor.checked } : {}),
    ...(descriptor.disabled ? { disabled: true } : {}),
    run: () => runAction(descriptor.id),
  });

  const mapDescriptor = (descriptor: CurrentThreadPaletteItemDescriptor): CommandPaletteItem => {
    if (descriptor.kind === "action") {
      return mapAction(descriptor);
    }
    return {
      key: `current-thread:${descriptor.id}`,
      kind: "submenu",
      icon: mobileIconFor(descriptor.icon),
      title: descriptor.title,
      ...(descriptor.detail ? { detail: descriptor.detail } : {}),
      searchTerms: descriptor.searchTerms,
      submenuItems: descriptor.groups.flatMap((group) => group.items.map(mapAction)),
      run: () => {},
    };
  };

  return descriptors.map(mapDescriptor);
}
