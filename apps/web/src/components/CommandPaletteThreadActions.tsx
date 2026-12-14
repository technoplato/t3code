import { scopeThreadRef } from "@t3tools/client-runtime/environment";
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
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { msg, useMessages } from "gt-react";
import {
  AlarmClockIcon,
  ArchiveIcon,
  BrainIcon,
  CheckIcon,
  CircleCheckIcon,
  ClockIcon,
  FileTextIcon,
  MailOpenIcon,
  PinIcon,
  PinOffIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  WrenchIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { useClientSettings } from "../hooks/useSettings";
import { useThreadActions } from "../hooks/useThreadActions";
import { m } from "../i18n/messages";
import {
  handleThreadWorkLogMenuAction,
  readThreadWorkLogMenuState,
} from "../lib/threadWorkLogMenu";
import { readLocalApi } from "../localApi";
import { readEnvironmentServerConfigLoaded } from "../state/entities";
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
import { requestCustomSnooze } from "./CustomSnoozeDialog";
import { pickSnoozePreset, resolveSnoozePresets } from "./Sidebar.snooze";
import { titleRegenerationToast } from "./threadTitleRegenerationToast";
import { stackedThreadToast, toastManager } from "./ui/toast";

const CURRENT_THREAD_SUBMENU_GROUP_PREFIXES = [
  "thread-snooze",
  "thread-thinking",
  "thread-tool-calls",
  "thread-inline-assets",
] as const;

function failureToast(title: string, error: unknown) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
    }),
  );
}

function renderPaletteIcon(icon: CurrentThreadPaletteIcon, className: string): ReactNode {
  switch (icon) {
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
    case "pin":
      return <PinIcon className={className} />;
    case "unpin":
      return <PinOffIcon className={className} />;
    case "mark-unread":
      return <MailOpenIcon className={className} />;
    case "regenerate-title":
      return <RefreshCwIcon className={className} />;
    case "archive":
      return <ArchiveIcon className={className} />;
  }
}

function isCurrentThreadSubmenuGroup(groupValue: string | undefined): boolean {
  if (groupValue === undefined) return false;
  return CURRENT_THREAD_SUBMENU_GROUP_PREFIXES.some((prefix) => groupValue.startsWith(prefix));
}

export function useCommandPaletteCurrentThreadItems(activeThread: SidebarThreadSummary | null): {
  readonly items: ReadonlyArray<CommandPaletteActionItem | CommandPaletteSubmenuItem>;
  readonly resolveSubmenuGroups: (
    firstGroupValue: string | undefined,
  ) => ReadonlyArray<CommandPaletteGroup> | null;
} {
  const messages = useMessages();
  const [openedAt] = useState(() => new Date());
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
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
    archiveThread,
    markThreadUnread,
  } = useThreadActions();
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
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
  const snoozePresets = resolveSnoozePresets(now, timestampFormat, activeThread.environmentId);
  const workLogMenu = readThreadWorkLogMenuState(threadRef);
  const isRegeneratingTitle = activeThread.titleRegeneration != null;

  const descriptors = buildCurrentThreadPaletteActions(
    {
      canOperate,
      isPinned: activeThread.pinnedAt != null,
      isSettled: configLoaded && activeThread.settledOverride === "settled",
      isSnoozed: configLoaded && effectiveSnoozed(activeThread, { now: nowIso }),
      canSnoozeNow: canSnooze(activeThread, { now: nowIso }),
      isRegeneratingTitle,
      isRunning: !threadRuntimeCanArchive(activeThread.runtime),
      supports: {
        settlement: configLoaded,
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
      case "settle":
        await reportFailure(m(msg("Failed to settle thread")), () => settleThread(threadRef));
        return;
      case "unsettle":
        await reportFailure(m(msg("Failed to un-settle thread")), () => unsettleThread(threadRef));
        return;
      case "unsnooze":
        await reportFailure(m(msg("Failed to wake thread")), () => unsnoozeThread(threadRef));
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
      case "regenerate-title": {
        if (isRegeneratingTitle) return;
        const toast = titleRegenerationToast([
          await regenerateThreadTitle({
            environmentId: threadRef.environmentId,
            input: { threadId: threadRef.threadId },
          }),
        ]);
        if (toast) toastManager.add(toast);
        return;
      }
      case "archive": {
        if (confirmThreadArchive) {
          const api = readLocalApi();
          if (api) {
            const confirmed = await settlePromise(() =>
              api.dialogs.confirm(
                m(msg('Archive thread "{title}"?', { title: activeThread.title })),
              ),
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
    }
  };

  const mapAction = (
    descriptor: CurrentThreadPaletteActionDescriptor,
  ): CommandPaletteActionItem => ({
    kind: "action",
    value: `action:current-thread:${descriptor.id}`,
    title: descriptor.title,
    ...(descriptor.nestedTitle ? { nestedTitle: descriptor.nestedTitle } : {}),
    ...(descriptor.detail ? { description: descriptor.detail } : {}),
    searchTerms: descriptor.searchTerms,
    icon: renderPaletteIcon(descriptor.icon, ITEM_ICON_CLASS),
    ...(descriptor.disabled ? { disabled: true } : {}),
    ...(descriptor.checked !== undefined ? { checked: descriptor.checked } : {}),
    ...(descriptor.checked
      ? {
          titleTrailingContent: (
            <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
          ),
        }
      : {}),
    run: () => executeAction(descriptor.id),
  });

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
