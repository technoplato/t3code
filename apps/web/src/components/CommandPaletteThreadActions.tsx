import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  buildCurrentThreadPaletteActions,
  type CurrentThreadPaletteActionDescriptor,
  type CurrentThreadPaletteActionId,
  type CurrentThreadPaletteIcon,
  type CurrentThreadPaletteItemDescriptor,
} from "@t3tools/client-runtime/state/thread-command-palette-actions";
import { canSnooze, effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { msg, useMessages } from "gt-react";
import {
  AlarmClockIcon,
  ArchiveIcon,
  BrainIcon,
  CheckIcon,
  CircleCheckIcon,
  ClockIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderIcon,
  FolderPlusIcon,
  GitBranchIcon,
  GitForkIcon,
  HashIcon,
  MailOpenIcon,
  MessageSquarePlusIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  TimerIcon,
  Trash2Icon,
  WrenchIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useForkThread } from "../hooks/useForkThread";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useClientSettings } from "../hooks/useSettings";
import { canTurnThreadIntoProject, useThreadActions } from "../hooks/useThreadActions";
import { canOpenThreadInNewWindow, openThreadInNewWindow } from "../lib/openThreadInNewWindow";
import {
  handleThreadWorkLogMenuAction,
  readThreadWorkLogMenuState,
} from "../lib/threadWorkLogMenu";
import { readLocalApi } from "../localApi";
import {
  readEnvironmentServerConfigLoaded,
  readEnvironmentSupportsAutoSettleOptOut,
  readThreadShell,
} from "../state/entities";
import { useEnvironmentScope } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useThreadInlineAssetsStore } from "../threadInlineAssetsStore";
import { useThreadThinkingStore } from "../threadThinkingStore";
import { useThreadToolCallStore } from "../threadToolCallStore";
import type { SidebarThreadSummary } from "../types";
import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteSubmenuItem,
} from "./CommandPalette.logic";
import { THREAD_ACTION_SHORTCUTS } from "./threadActionMenu.logic";
import { requestCustomSnooze } from "./customSnoozeDialogStore";
import { pickSnoozePreset, resolveSnoozePresets } from "./Sidebar.snooze";
import { titleRegenerationToast } from "./threadTitleRegenerationToast";
import { stackedThreadToast, toastManager } from "./ui/toast";

const CURRENT_THREAD_SUBMENU_GROUP_PREFIXES = [
  "thread-snooze",
  "thread-thinking",
  "thread-tool-calls",
  "thread-inline-assets",
  "thread-auto-settle",
] as const;

const CURRENT_THREAD_PALETTE_SHORTCUTS: Partial<
  Record<CurrentThreadPaletteActionId, KeybindingCommand>
> = {
  ...THREAD_ACTION_SHORTCUTS,
  fork: "thread.fork",
};

function createFailureToast(resolve: ReturnType<typeof useMessages>) {
  return (title: string, error: unknown) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: thrownErrorMessage(error, resolve) ?? resolve(msg("An error occurred.")),
      }),
    );
  };
}

function renderPaletteIcon(icon: CurrentThreadPaletteIcon, className: string): ReactNode {
  switch (icon) {
    case "fork":
      return <GitForkIcon className={className} />;
    case "rename":
      return <PencilIcon className={className} />;
    case "settle":
      return <CircleCheckIcon className={className} />;
    case "unsettle":
      return <RotateCcwIcon className={className} />;
    case "snooze":
      return <ClockIcon className={className} />;
    case "wake":
      return <AlarmClockIcon className={className} />;
    case "thinking":
      return <BrainIcon className={className} />;
    case "tool-calls":
      return <WrenchIcon className={className} />;
    case "inline-assets":
      return <FileTextIcon className={className} />;
    case "auto-settle":
      return <TimerIcon className={className} />;
    case "pin":
      return <PinIcon className={className} />;
    case "unpin":
      return <PinOffIcon className={className} />;
    case "mark-unread":
      return <MailOpenIcon className={className} />;
    case "regenerate-title":
      return <RefreshCwIcon className={className} />;
    case "open-in-new-window":
      return <ExternalLinkIcon className={className} />;
    case "new-thread-on-branch":
      return <MessageSquarePlusIcon className={className} />;
    case "turn-into-project":
      return <FolderPlusIcon className={className} />;
    case "copy-path":
      return <FolderIcon className={className} />;
    case "copy-branch":
      return <GitBranchIcon className={className} />;
    case "copy-thread-id":
      return <HashIcon className={className} />;
    case "archive":
      return <ArchiveIcon className={className} />;
    case "delete":
      return <Trash2Icon className={className} />;
  }
}

function isCurrentThreadSubmenuGroup(groupValue: string | undefined): boolean {
  if (groupValue === undefined) return false;
  return CURRENT_THREAD_SUBMENU_GROUP_PREFIXES.some((prefix) => groupValue.startsWith(prefix));
}

export function useCommandPaletteCurrentThreadItems(
  activeThread: SidebarThreadSummary | null,
  options?: {
    readonly activeProjectCwd?: string | null;
    readonly onStartRenameThread?: (thread: SidebarThreadSummary) => void;
    readonly onClosePalette?: () => void;
  },
): {
  readonly items: ReadonlyArray<CommandPaletteActionItem | CommandPaletteSubmenuItem>;
  readonly resolveSubmenuGroups: (
    firstGroupValue: string | undefined,
  ) => ReadonlyArray<CommandPaletteGroup> | null;
} {
  const messages = useMessages();
  const m = messages;
  const failureToast = createFailureToast(m);
  const [openedAt] = useState(() => new Date());
  const { canFork, isForking, forkThread } = useForkThread(
    activeThread,
    options?.onClosePalette ? { onFailure: options.onClosePalette } : undefined,
  );
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  // Subscribe to per-thread and global work-log preference stores so checkmarks update live.
  useClientSettings((s) => s.thinkingVisibility);
  useClientSettings((s) => s.toolCallVisibility);
  useClientSettings((s) => s.expandThinkingByDefault);
  useClientSettings((s) => s.expandToolCallsByDefault);
  useClientSettings((s) => s.expandInlineAssetsByDefault);
  useThreadThinkingStore((s) => s.overrideByThreadKey);
  useThreadToolCallStore((s) => s.overrideByThreadKey);
  useThreadInlineAssetsStore((s) => s.overrideByThreadKey);

  const canOperate = useEnvironmentScope(
    activeThread?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    confirmAndUnpinThread,
    setThreadAutoSettle,
    archiveThread,
    deleteThread,
    markThreadUnread,
    turnThreadIntoProject,
  } = useThreadActions();
  const handleNewThread = useNewThreadHandler();
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onError: (error) => failureToast(m(msg("Failed to copy path")), error),
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: {
      target: "branch name",
      unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
      failureMessage: msg("Failed to copy branch name to the clipboard."),
    },
    onError: (error) => failureToast(m(msg("Failed to copy branch")), error),
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onError: (error) => failureToast(m(msg("Failed to copy thread ID")), error),
  });

  if (activeThread === null) {
    return {
      items: [],
      resolveSubmenuGroups: () => null,
    };
  }

  const threadRef: ScopedThreadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
  const now = openedAt;
  const nowIso = now.toISOString();
  const configLoaded = readEnvironmentServerConfigLoaded(activeThread.environmentId);
  const supportsAutoSettleOptOut = readEnvironmentSupportsAutoSettleOptOut(
    activeThread.environmentId,
  );
  const snoozePresets = resolveSnoozePresets(now, timestampFormat, activeThread.environmentId);
  const workLogMenu = readThreadWorkLogMenuState(threadRef);
  const isRegeneratingTitle = activeThread.titleRegeneration != null;
  const workspacePath = activeThread.worktreePath ?? options?.activeProjectCwd ?? null;

  const descriptors = buildCurrentThreadPaletteActions(
    {
      canOperate,
      canFork,
      canRename: options?.onStartRenameThread !== undefined,
      canOpenInNewWindow: canOpenThreadInNewWindow(),
      canTurnIntoProject: canTurnThreadIntoProject(threadRef),
      branch: activeThread.branch ?? null,
      hasWorkspacePath: Boolean(workspacePath),
      isPinned: activeThread.pinnedAt != null,
      isSettled: configLoaded && activeThread.settledOverride === "settled",
      autoSettleEnabled: activeThread.autoSettleDisabledAt == null,
      isSnoozed: configLoaded && effectiveSnoozed(activeThread, { now: nowIso }),
      canSnoozeNow: canSnooze(activeThread, { now: nowIso }),
      isRegeneratingTitle,
      isRunning: !threadRuntimeCanArchive(activeThread.runtime),
      supports: {
        settlement: configLoaded,
        autoSettleOptOut: supportsAutoSettleOptOut,
        snooze: configLoaded,
        pinning: configLoaded,
        titleRegeneration: configLoaded,
      },
      snoozePresets,
      ...(workLogMenu.thinkingMenu ? { thinking: workLogMenu.thinkingMenu } : {}),
      ...(workLogMenu.toolCallsMenu ? { toolCalls: workLogMenu.toolCallsMenu } : {}),
      ...(workLogMenu.inlineAssetsMenu ? { inlineAssets: workLogMenu.inlineAssetsMenu } : {}),
    },
    messages,
  );

  const reportFailure = async (
    title: string,
    run: () => Promise<AtomCommandResult<unknown, unknown>>,
  ) => {
    const result = await run();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      failureToast(title, squashAtomCommandFailure(result));
    }
  };

  const executeAction = async (actionId: CurrentThreadPaletteActionId) => {
    if (actionId === "fork") {
      await forkThread();
      return;
    }
    if (handleThreadWorkLogMenuAction(actionId, threadRef)) {
      return;
    }
    if (actionId.startsWith("snooze:")) {
      const preset =
        actionId === "snooze:custom"
          ? await requestCustomSnooze()
          : pickSnoozePreset(
              snoozePresets,
              actionId.slice("snooze:".length),
              timestampFormat,
              threadRef.environmentId,
            );
      if (!preset) return;
      await reportFailure(m(msg("Failed to snooze thread")), () =>
        snoozeThread(threadRef, preset.snoozedUntil),
      );
      return;
    }
    switch (actionId) {
      case "rename":
        options?.onStartRenameThread?.(activeThread);
        return;
      case "settle":
        await reportFailure(m(msg("Failed to settle thread")), () => settleThread(threadRef));
        return;
      case "unsettle":
        await reportFailure(m(msg("Failed to un-settle thread")), () => unsettleThread(threadRef));
        return;
      case "unsnooze":
        await reportFailure(m(msg("Failed to wake thread")), () => unsnoozeThread(threadRef));
        return;
      case "auto-settle:enabled":
      case "auto-settle:disabled":
        await reportFailure(m(msg("Failed to update auto-settle")), () =>
          setThreadAutoSettle(threadRef, actionId === "auto-settle:enabled"),
        );
        return;
      case "pin":
        await reportFailure(m(msg("Failed to pin thread")), () => pinThread(threadRef));
        return;
      case "unpin":
        await reportFailure(m(msg("Failed to unpin thread")), () =>
          confirmAndUnpinThread(threadRef),
        );
        return;
      case "mark-unread":
        markThreadUnread(threadRef);
        return;
      case "open-in-new-window": {
        const result = await settlePromise(() => openThreadInNewWindow(threadRef));
        if (result._tag === "Failure") {
          failureToast(m(msg("Failed to open window")), squashAtomCommandFailure(result));
        }
        return;
      }
      case "new-thread-on-branch": {
        const result = await settlePromise(() =>
          handleNewThread(scopeProjectRef(threadRef.environmentId, activeThread.projectId), {
            branch: activeThread.branch,
            worktreePath: activeThread.worktreePath,
            envMode: activeThread.worktreePath ? "worktree" : "local",
            startFromOrigin: false,
          }),
        );
        if (result._tag === "Failure") {
          failureToast(m(msg("Could not create thread")), squashAtomCommandFailure(result));
        }
        return;
      }
      case "turn-into-project": {
        const result = await turnThreadIntoProject(threadRef);
        if (result._tag === "Success") {
          toastManager.add({
            type: "success",
            title: m(msg("Project created")),
            description: activeThread.title,
          });
        } else if (!isAtomCommandInterrupted(result)) {
          failureToast(
            m(msg("Could not turn thread into a project")),
            squashAtomCommandFailure(result),
          );
        }
        return;
      }
      case "copy-path":
        if (workspacePath) {
          copyPathToClipboard(workspacePath, { path: workspacePath });
        }
        return;
      case "copy-branch":
        if (activeThread.branch) {
          copyBranchToClipboard(activeThread.branch, { branch: activeThread.branch });
        }
        return;
      case "copy-thread-id":
        copyThreadIdToClipboard(activeThread.id, { threadId: activeThread.id });
        return;
      case "regenerate-title": {
        if (isRegeneratingTitle) return;
        const toast = titleRegenerationToast(
          [
            await regenerateThreadTitle({
              environmentId: threadRef.environmentId,
              input: { threadId: threadRef.threadId },
            }),
          ],
          m,
        );
        if (toast) toastManager.add(toast);
        return;
      }
      case "archive": {
        if (confirmThreadArchive) {
          const api = readLocalApi();
          if (api) {
            const confirmed = await settlePromise(() =>
              api.dialogs.confirm(m(msg`Archive thread "${{ title: activeThread.title }}"?`)),
            );
            if (confirmed._tag === "Failure" || !confirmed.value) return;
          }
        }
        let didArchive = false;
        const result = await archiveThread(threadRef, {
          onArchived: () => {
            didArchive = true;
          },
        });
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast(
            didArchive
              ? m(msg("Thread archived, but navigation failed"))
              : m(msg("Failed to archive thread")),
            squashAtomCommandFailure(result),
          );
        }
        return;
      }
      case "delete": {
        if (confirmThreadDelete) {
          const api = readLocalApi();
          if (api) {
            const confirmed = await settlePromise(() =>
              api.dialogs.confirm(
                [
                  m(msg`Delete thread "${{ title: activeThread.title }}"?`),
                  m(msg("This permanently clears conversation history for this thread.")),
                ].join("\n"),
                { variant: "destructive" },
              ),
            );
            if (confirmed._tag === "Failure" || !confirmed.value) return;
          }
        }
        const deleted = await deleteThread(threadRef);
        if (
          deleted._tag === "Failure" &&
          !isAtomCommandInterrupted(deleted) &&
          readThreadShell(threadRef) !== null
        ) {
          failureToast(m(msg("Failed to delete thread")), squashAtomCommandFailure(deleted));
        }
        return;
      }
    }
  };

  const mapAction = (
    descriptor: CurrentThreadPaletteActionDescriptor,
  ): CommandPaletteActionItem => {
    const shortcutCommand = CURRENT_THREAD_PALETTE_SHORTCUTS[descriptor.id];
    return {
      kind: "action",
      value: `action:current-thread:${descriptor.id}`,
      title: descriptor.title,
      ...(descriptor.nestedTitle ? { nestedTitle: descriptor.nestedTitle } : {}),
      ...(descriptor.detail ? { description: descriptor.detail } : {}),
      searchTerms: descriptor.searchTerms,
      icon: renderPaletteIcon(descriptor.icon, ITEM_ICON_CLASS),
      ...(shortcutCommand ? { shortcutCommand } : {}),
      ...(descriptor.id === "rename" || descriptor.id === "fork" ? { keepOpen: true } : {}),
      ...(descriptor.disabled || (descriptor.id === "fork" && isForking) ? { disabled: true } : {}),
      ...(descriptor.checked !== undefined ? { checked: descriptor.checked } : {}),
      ...(descriptor.checked
        ? {
            titleTrailingContent: (
              <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
            ),
          }
        : {}),
      run: () => executeAction(descriptor.id),
    };
  };

  const mapDescriptor = (
    descriptor: CurrentThreadPaletteItemDescriptor,
  ): CommandPaletteActionItem | CommandPaletteSubmenuItem => {
    if (descriptor.kind === "action") {
      return mapAction(descriptor);
    }
    return {
      kind: "submenu",
      value: `action:current-thread:${descriptor.id}`,
      title: descriptor.title,
      ...(descriptor.detail ? { description: descriptor.detail } : {}),
      searchTerms: descriptor.searchTerms,
      icon: renderPaletteIcon(descriptor.icon, ITEM_ICON_CLASS),
      addonIcon: renderPaletteIcon(descriptor.icon, ADDON_ICON_CLASS),
      groups: descriptor.groups.map((group) => ({
        value: group.id,
        label: group.label,
        items: group.items.map(mapAction),
      })),
    };
  };

  const items = descriptors.map(mapDescriptor);

  const resolveSubmenuGroups = (
    firstGroupValue: string | undefined,
  ): ReadonlyArray<CommandPaletteGroup> | null => {
    if (!isCurrentThreadSubmenuGroup(firstGroupValue)) return null;
    const match = items.find(
      (item): item is CommandPaletteSubmenuItem =>
        item.kind === "submenu" && item.groups[0]?.value === firstGroupValue,
    );
    return match ? match.groups : null;
  };

  return { items, resolveSubmenuGroups };
}
