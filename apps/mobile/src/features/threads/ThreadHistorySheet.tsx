import type { MenuAction } from "@react-native-menu/menu";
import {
  useNavigation,
  useNavigationState,
  type StaticScreenProps,
} from "@react-navigation/native";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { canMarkThreadUnread } from "@t3tools/client-runtime/state/thread-selection";
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import {
  countThreadHistoryFilterMatches,
  filterThreadHistoryItems,
  isExcludedFromThreadHistoryShell,
  type ThreadHistoryFilterKey,
  type ThreadHistorySortOrder,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Haptics from "expo-haptics";
import { msg, part, plural, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { ProviderIcon } from "../../components/ProviderIcon";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import { useThreadListActions } from "../home/useThreadListActions";
import { workspaceRoutesOf } from "../layout/workspace-overlay-routes";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import {
  startOpeningDetail,
  useSelectWorkspaceDetail,
} from "../layout/workspace/useSelectWorkspaceDetail";
import { resolveIosHistoryThreadAction } from "../layout/workspace/workspace-detail-selection";
import { recordMobileThreadVisit } from "../../state/thread-navigation-history";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import {
  clearMobileThreadHistoryFilters,
  clearMobileThreadHistoryProject,
  resetMobileThreadHistorySortOrder,
  setMobileThreadHistorySortOrder,
  toggleMobileThreadHistoryFilter,
  toggleMobileThreadHistoryProject,
  useMobileThreadHistoryFilters,
  useMobileThreadHistoryProject,
  useMobileThreadHistorySortOrder,
} from "./threadHistoryFilterStore";
import type { MobileThreadHistoryRow, MobileThreadHistoryStatusKind } from "./threadHistoryMenu";
import { resolveThreadListSnoozeMenuSelection, resolveThreadListSnoozePresets } from "./threadList";
import { THREAD_LIST_ROW_LAYOUT } from "./threadListAnimations";
import { useThreadHistorySheetData } from "./useThreadHistoryMenu";

const HISTORY_FILTER_OPTIONS = [
  {
    key: "done" as const,
    label: msg({ context: "thread status" })`Done`,
    icon: "checkmark.circle" as AppSymbolName,
    iconSize: 12,
  },
  {
    key: "unread" as const,
    label: msg({ context: "thread history read status" })`Unread`,
    icon: "circle.fill" as AppSymbolName,
    iconSize: 7,
  },
  {
    key: "working" as const,
    label: msg({ context: "thread status" })`Working`,
    icon: "clock" as AppSymbolName,
    iconSize: 12,
  },
  {
    key: "snoozed" as const,
    label: msg({ context: "thread state" })`Snoozed`,
    icon: "alarm" as AppSymbolName,
    iconSize: 12,
  },
] as const;

function mobileRowFilterSubject(row: MobileThreadHistoryRow) {
  return {
    statusKind: row.status?.kind ?? null,
    readState: row.readState,
    isSnoozed: row.isSnoozed,
  };
}

function mobileRowProjectKey(row: MobileThreadHistoryRow): string | null {
  if (row.project === null) return null;
  const label = (row.projectDisplayTitle ?? row.project.title).trim().toLowerCase();
  return label.length > 0 ? label : `${row.project.environmentId}:${row.project.id}`;
}

function matchesMobileHistorySearch(row: MobileThreadHistoryRow, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return true;
  const tokens = normalized.split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length === 0) return true;
  const haystack = [
    row.title,
    row.projectDisplayTitle,
    row.project?.title,
    row.context,
    row.branch,
    ...row.agents.map((agent) => agent.displayName),
    row.status?.label,
    row.activeActivity,
    row.latestUserText,
    row.latestAssistantText,
    row.summary?.text,
  ]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .join(" ")
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export type ThreadHistorySheetParams = {
  readonly environmentId?: string;
  readonly threadId?: string;
};

function statusBadgeStyle(
  kind: MobileThreadHistoryStatusKind,
  isUnread: boolean,
): {
  readonly icon: AppSymbolName;
  readonly pillClassName: string;
  readonly textClassName: string;
  readonly tintColorClassName: string;
} {
  switch (kind) {
    case "working":
      return {
        icon: "clock",
        pillClassName: "bg-update",
        textClassName: "text-update-foreground",
        tintColorClassName: "accent-info",
      };
    case "action":
      return {
        icon: "person.crop.circle.badge.exclamationmark.fill",
        pillClassName: "bg-update",
        textClassName: "text-update-foreground",
        tintColorClassName: "accent-info",
      };
    case "input":
      return {
        icon: "questionmark.bubble",
        pillClassName: "bg-update",
        textClassName: "text-update-foreground",
        tintColorClassName: "accent-info",
      };
    case "request":
      return {
        icon: "person.crop.circle",
        pillClassName: "bg-update",
        textClassName: "text-update-foreground",
        tintColorClassName: "accent-info",
      };
    case "approval":
      return {
        icon: "exclamationmark.shield",
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
        tintColorClassName: "accent-warning",
      };
    case "limited":
      return {
        icon: "exclamationmark.circle",
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
        tintColorClassName: "accent-warning",
      };
    case "failed":
      return {
        icon: "exclamationmark.circle",
        pillClassName: "bg-danger",
        textClassName: "text-danger-foreground",
        tintColorClassName: "accent-danger",
      };
    case "done":
      return isUnread
        ? {
            icon: "checkmark.circle.fill",
            pillClassName: "bg-adaptive-emerald-500-a12-a16",
            textClassName: "text-adaptive-emerald-700-300",
            tintColorClassName: "accent-success",
          }
        : {
            icon: "checkmark.circle",
            pillClassName: "bg-subtle",
            textClassName: "text-foreground-secondary",
            tintColorClassName: "accent-foreground-muted",
          };
    case "waiting":
      return {
        icon: "clock",
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-secondary",
        tintColorClassName: "accent-foreground-muted",
      };
    case "stopped":
      return {
        icon: "stop.fill",
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-secondary",
        tintColorClassName: "accent-foreground-muted",
      };
  }
}

function ThreadHistoryCard(props: {
  readonly row: MobileThreadHistoryRow;
  readonly shell: EnvironmentThreadShell | null;
  readonly serverConfig: ServerConfig | null;
  readonly nowIso: string;
  readonly sortOrder: ThreadHistorySortOrder;
  readonly isWide: boolean;
  readonly expanded: boolean;
  readonly onToggleExpand: (key: string) => void;
  readonly onSelect: (ref: ScopedThreadRef) => void;
  readonly onRename: (shell: EnvironmentThreadShell) => void;
  readonly onMarkUnread: (shell: EnvironmentThreadShell) => void;
  readonly onSettle: (shell: EnvironmentThreadShell) => void;
  readonly onUnsettle: (shell: EnvironmentThreadShell) => void;
  readonly onSnooze: (shell: EnvironmentThreadShell, snoozedUntil: string) => void;
  readonly onOpenCustomSnooze: (shell: EnvironmentThreadShell) => void;
  readonly onUnsnooze: (shell: EnvironmentThreadShell) => void;
  readonly onCancelSubtasks: (shell: EnvironmentThreadShell) => void;
  readonly onEditProject: (project: {
    readonly environmentId: EnvironmentId;
    readonly projectId: string;
  }) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { row, shell, serverConfig, isWide, expanded } = props;
  const isCurrent = row.isCurrent;
  const isUnread = row.readState === "unread";
  const statusStyle = row.status ? statusBadgeStyle(row.status.kind, isUnread) : null;
  const configLoaded = serverConfig !== null;
  const snoozable =
    shell !== null &&
    configLoaded &&
    !row.isSnoozed &&
    !row.isSettled &&
    canSnooze(shell, { now: props.nowIso });
  const snoozePresets = snoozable
    ? resolveThreadListSnoozePresets(
        {
          secondary: "snooze",
          now: props.nowIso,
          presets: serverConfig.settings.snoozePresets,
        },
        m,
      )
    : [];
  const hasRunningWork =
    row.activeSubtaskCount > 0 || row.status?.kind === "working" || row.status?.kind === "waiting";
  const canEditProject = row.project !== null && row.project.isScratch !== true;
  const canMarkUnread = shell !== null && !isUnread && canMarkThreadUnread(shell);
  const promptText = row.latestUserText;
  const assistantText = row.latestAssistantText;
  const hasDistinctPromptAndReply =
    promptText !== null && assistantText !== null && promptText !== assistantText;
  const hasExpandableBody =
    promptText !== null ||
    assistantText !== null ||
    row.activeActivity !== null ||
    row.summary !== null;

  const menuActions: MenuAction[] = [];
  if (shell !== null) {
    menuActions.push({
      id: "rename",
      title: gt({ context: "verb, thread action" })`Rename`,
      image: "square.and.pencil",
    });
    if (canMarkUnread) {
      menuActions.push({
        id: "mark-unread",
        title: gt({ context: "verb, thread action" })`Mark unread`,
        image: "envelope.badge",
      });
    }
    if (row.isSnoozed) {
      menuActions.push({
        id: "unsnooze",
        title: gt({ context: "verb, wake a snoozed thread" })`Wake`,
        image: "alarm",
      });
    } else if (configLoaded) {
      menuActions.push(
        row.isSettled
          ? {
              id: "unsettle",
              title: gt({ context: "verb, return a settled thread to active" })`Un-settle`,
              image: "arrow.uturn.backward",
            }
          : {
              id: "settle",
              title: gt({ context: "verb, thread action" })`Settle`,
              image: "checkmark.circle",
            },
      );
    }
    if (snoozable) {
      menuActions.push({
        id: "snooze",
        title: gt({ context: "verb, thread action" })`Snooze`,
        image: "clock",
        subactions: [
          ...snoozePresets.map((preset) => ({
            id: `snooze:${preset.id}`,
            title: preset.label,
            subtitle: preset.whenLabel,
          })),
          {
            id: "snooze:custom",
            title: gt({ context: "custom snooze time" })`Custom…`,
          },
        ],
      });
    }
    menuActions.push({
      id: "cancel-subtasks",
      title:
        row.activeSubtaskCount > 0
          ? gt`Cancel all subtasks (${{ count: row.activeSubtaskCount }})`
          : gt`Cancel all subtasks`,
      image: "xmark.circle",
      attributes: {
        destructive: true,
        disabled: !hasRunningWork,
      },
    });
  }
  if (canEditProject && row.project !== null) {
    menuActions.push({
      id: "edit-project",
      title: gt`Edit project…`,
      subtitle: row.projectDisplayTitle ?? row.project.title,
      image: "folder",
    });
  }

  const handleMenuAction = ({
    nativeEvent,
  }: {
    readonly nativeEvent: { readonly event: string };
  }) => {
    const event = nativeEvent.event;
    if (event === "edit-project" && row.project !== null) {
      props.onEditProject({
        environmentId: row.project.environmentId,
        projectId: String(row.project.id),
      });
      return;
    }
    if (shell === null) return;
    if (event === "rename") {
      props.onRename(shell);
      return;
    }
    if (event === "mark-unread") {
      props.onMarkUnread(shell);
      return;
    }
    if (event === "settle") {
      props.onSettle(shell);
      return;
    }
    if (event === "unsettle") {
      props.onUnsettle(shell);
      return;
    }
    if (event === "unsnooze") {
      props.onUnsnooze(shell);
      return;
    }
    if (event === "cancel-subtasks") {
      props.onCancelSubtasks(shell);
      return;
    }
    if (event === "snooze:custom") {
      props.onOpenCustomSnooze(shell);
      return;
    }
    const selection = resolveThreadListSnoozeMenuSelection({
      event,
      displayedPresets: snoozePresets,
      now: new Date(),
      presets: serverConfig?.settings.snoozePresets,
      resolve: m,
    });
    if (selection._tag === "selected") {
      props.onSnooze(shell, selection.preset.snoozedUntil);
    } else if (selection._tag === "expired") {
      Dialog.alert(
        gt`Could not snooze thread`,
        gt`That snooze time has passed. Choose another time.`,
      );
    }
  };

  const currentPill = isCurrent ? (
    <View className="flex-row items-center gap-1 rounded-full bg-foreground/12 px-2 py-0.5">
      <SymbolView
        name="circle.inset.filled"
        size={10}
        tintColorClassName="accent-foreground-secondary"
      />
      <Text className="text-2xs font-t3-bold text-foreground">
        {gt({ context: "the thread you are on now" })`Current`}
      </Text>
    </View>
  ) : null;

  const statusPill =
    row.status && statusStyle ? (
      <View
        className={cn(
          "flex-row items-center gap-1 rounded-full px-2 py-0.5",
          statusStyle.pillClassName,
        )}
      >
        <SymbolView
          name={statusStyle.icon}
          size={11}
          tintColorClassName={statusStyle.tintColorClassName}
        />
        <Text className={cn("text-2xs font-t3-medium", statusStyle.textClassName)}>
          {row.status.label}
        </Text>
      </View>
    ) : null;

  const unreadPill = isUnread ? (
    <View className="rounded-full bg-update px-2 py-0.5">
      <Text className="text-2xs font-t3-bold text-update-foreground">
        {gt({ context: "thread history read status" })`Unread`}
      </Text>
    </View>
  ) : null;

  const markUnreadButton =
    canMarkUnread && shell !== null ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt({ context: "verb, thread action" })`Mark unread`}
        hitSlop={6}
        onPress={(event) => {
          event.stopPropagation();
          void Haptics.selectionAsync();
          props.onMarkUnread(shell);
        }}
        className="size-7 items-center justify-center rounded-full active:bg-subtle"
      >
        <SymbolView
          name="envelope.badge"
          size={13}
          tintColorClassName="accent-foreground-secondary"
        />
      </Pressable>
    ) : null;

  const secondaryBadges = (
    <>
      {row.isSnoozed ? (
        <View className="flex-row items-center gap-1 rounded-full bg-subtle px-2 py-0.5">
          <SymbolView name="alarm" size={11} tintColorClassName="accent-foreground-muted" />
          <Text className="text-2xs font-t3-medium text-foreground-secondary">
            {gt({ context: "thread state" })`Snoozed`}
          </Text>
        </View>
      ) : null}
      {row.isSettled && !row.isSnoozed ? (
        <View className="flex-row items-center gap-1 rounded-full bg-subtle px-2 py-0.5">
          <SymbolView
            name="checkmark.circle"
            size={11}
            tintColorClassName="accent-foreground-muted"
          />
          <Text className="text-2xs font-t3-medium text-foreground-muted">
            {gt({ context: "thread state" })`Settled`}
          </Text>
        </View>
      ) : null}
      {row.activeSubtaskCount > 0 ? (
        <View className="flex-row items-center gap-1 rounded-full bg-update px-2 py-0.5">
          <SymbolView name="bolt.circle" size={10} tintColorClassName="accent-info" />
          <Text className="text-2xs font-t3-medium text-update-foreground">
            {gt`${plural(
              { count: row.activeSubtaskCount },
              {
                one: part`${{ count: row.activeSubtaskCount }} subtask`,
                other: part`${{ count: row.activeSubtaskCount }} subtasks`,
              },
            )}`}
          </Text>
        </View>
      ) : null}
    </>
  );

  const hasSecondaryBadges =
    row.isSnoozed || (row.isSettled && !row.isSnoozed) || row.activeSubtaskCount > 0;

  const activityPill = row.activeActivity ? (
    <View className="flex-row items-center gap-1.5 self-start rounded-lg bg-update px-2.5 py-1">
      <SymbolView name="circle.dashed" size={11} tintColorClassName="accent-info" />
      <Text
        numberOfLines={expanded ? 3 : 1}
        className="min-w-0 shrink text-xs font-t3-medium text-update-foreground"
      >
        {gt({
          context: "prefix before active agent activity in thread history",
        })`Now: ${{ activity: row.activeActivity }}`}
      </Text>
    </View>
  ) : null;

  const actionsMenuButton =
    menuActions.length > 0 ? (
      <Menu actions={menuActions} onPressAction={handleMenuAction}>
        <View
          accessibilityRole="button"
          accessibilityLabel={gt`Thread actions`}
          className="size-7 items-center justify-center rounded-full"
        >
          <SymbolView name="ellipsis" size={14} tintColorClassName="accent-foreground-muted" />
        </View>
      </Menu>
    ) : null;

  const projectIcon = row.project ? (
    <ProjectFavicon
      environmentId={row.environmentId}
      size={isWide ? 18 : 16}
      projectTitle={row.project.title}
      workspaceRoot={row.project.workspaceRoot}
      faviconPath={row.project.faviconPath}
      projectIcon={row.project.projectIcon}
    />
  ) : (
    <View
      className={cn(
        "items-center justify-center rounded-md bg-subtle",
        isWide ? "size-[18px]" : "size-4",
      )}
    >
      <SymbolView name="bubble.left" size={10} tintColorClassName="accent-foreground-muted" />
    </View>
  );

  const footerTimestampText = (() => {
    if (isCurrent) return null;
    if (props.sortOrder === "last_user_message" && row.lastUserMessageTimeLabel) {
      return gt({
        context: "when the user last sent a message to a thread in history",
      })`Sent ${{ time: row.lastUserMessageTimeLabel }}`;
    }
    if (props.sortOrder === "created_at" && row.createdTimeLabel) {
      return gt({
        context: "when a thread was created in history",
      })`Created ${{ time: row.createdTimeLabel }}`;
    }
    if (row.visitedTimeLabel) {
      return gt({
        context: "when a thread was last visited in history",
      })`Visited ${{ time: row.visitedTimeLabel }}`;
    }
    return null;
  })();

  const showVisitedFooter = footerTimestampText !== null;

  const MAX_VISIBLE_AGENT_TAGS = 3;
  const visibleAgents =
    row.agents.length > MAX_VISIBLE_AGENT_TAGS
      ? row.agents.slice(-MAX_VISIBLE_AGENT_TAGS)
      : row.agents;
  const hiddenAgentCount = Math.max(0, row.agents.length - visibleAgents.length);
  const agentTags =
    visibleAgents.length > 0 ? (
      <>
        {visibleAgents.map((agent) => (
          <View
            key={agent.instanceId}
            className="max-w-[140px] flex-row items-center gap-1 rounded bg-subtle px-1.5 py-0.5"
          >
            <ProviderIcon
              provider={agent.driverKind ?? agent.instanceId}
              displayName={agent.displayName}
              instanceId={agent.instanceId}
              iconUrl={agent.iconUrl}
              size={11}
            />
            {agent.accentColor ? (
              <View
                style={{ backgroundColor: agent.accentColor }}
                className="size-1.5 shrink-0 rounded-full"
              />
            ) : null}
            <Text
              numberOfLines={1}
              className={cn(
                "shrink text-[11px]",
                agent.isCurrent
                  ? "font-t3-medium text-foreground-secondary"
                  : "text-foreground-muted",
              )}
            >
              {agent.displayName}
            </Text>
          </View>
        ))}
        {hiddenAgentCount > 0 ? (
          <View className="flex-row items-center rounded bg-subtle px-1.5 py-0.5">
            <Text className="text-[11px] tabular-nums text-foreground-muted">
              +{hiddenAgentCount}
            </Text>
          </View>
        ) : null}
      </>
    ) : null;

  const showWideFooter =
    row.agents.length > 0 ||
    Boolean(row.projectDisplayTitle) ||
    Boolean(row.branch) ||
    Boolean(row.environmentLabel) ||
    showVisitedFooter;

  const showCompactFooter = row.agents.length > 0 || Boolean(row.branch) || showVisitedFooter;

  const card = isWide ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        isCurrent ? gt({ context: "the thread you are on now" })`Current` : null,
        row.projectDisplayTitle,
        row.title,
        row.status?.label,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityState={isCurrent ? { disabled: true, selected: true } : undefined}
      disabled={isCurrent}
      onPress={
        isCurrent
          ? undefined
          : () => {
              void Haptics.selectionAsync();
              props.onSelect({ environmentId: row.environmentId, threadId: row.threadId });
            }
      }
      className={cn(
        "gap-1.5 rounded-xl border px-4 py-2.5",
        isCurrent ? "border-foreground/20 bg-subtle" : "border-border bg-card active:opacity-80",
      )}
    >
      {/* Row 1: Favicon + unread dot + title ... current + status pills + time + actions */}
      <View className="flex-row items-center gap-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-2">
          {projectIcon}
          {isUnread ? <View className="size-2 shrink-0 rounded-full bg-primary" /> : null}
          <Text
            numberOfLines={expanded ? undefined : 1}
            className={cn(
              "min-w-0 flex-1 text-[14.5px] leading-[20px]",
              isCurrent ? "text-foreground-secondary" : "text-foreground",
              isUnread ? "font-t3-bold" : "font-t3-semibold",
            )}
          >
            {row.title}
          </Text>
        </View>
        <View className="shrink-0 flex-row items-center gap-1.5">
          {currentPill}
          {statusPill}
          {unreadPill}
          {secondaryBadges}
          {row.activityTimeLabel ? (
            <Text className="pl-0.5 text-xs tabular-nums text-foreground-muted">
              {row.activityTimeLabel}
            </Text>
          ) : null}
          {markUnreadButton}
          {hasExpandableBody ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={expanded ? gt`Collapse preview` : gt`Expand preview`}
              hitSlop={6}
              onPress={(event) => {
                event.stopPropagation();
                void Haptics.selectionAsync();
                props.onToggleExpand(row.key);
              }}
              className="size-7 items-center justify-center rounded-full active:bg-subtle"
            >
              <SymbolView
                name={expanded ? "chevron.up" : "chevron.down"}
                size={12}
                tintColorClassName="accent-foreground-muted"
              />
            </Pressable>
          ) : null}
          {actionsMenuButton}
        </View>
      </View>

      {/* Body: Prompt + live activity + reply, indented cleanly beneath the title */}
      {hasExpandableBody ? (
        <View className="gap-1.5 pl-[26px]">
          {hasDistinctPromptAndReply ? (
            <>
              <Text
                numberOfLines={expanded ? 6 : 1}
                className="text-[12.5px] leading-[17.5px] text-foreground-muted"
              >
                {gt({
                  context: "prefix before user's latest prompt in history",
                })`You: ${{ text: promptText }}`}
              </Text>
              {activityPill}
              <Text
                numberOfLines={expanded ? 12 : 2}
                className={cn(
                  "text-[13px] leading-[18.5px]",
                  isCurrent ? "text-foreground-muted" : "text-foreground-secondary",
                )}
              >
                {assistantText}
              </Text>
            </>
          ) : (
            <>
              {activityPill}
              {assistantText ? (
                <Text
                  numberOfLines={expanded ? 12 : 2}
                  className={cn(
                    "text-[13px] leading-[18.5px]",
                    isCurrent ? "text-foreground-muted" : "text-foreground-secondary",
                  )}
                >
                  {assistantText}
                </Text>
              ) : promptText ? (
                <Text
                  numberOfLines={expanded ? 8 : 2}
                  className={cn(
                    "text-[13px] leading-[18.5px]",
                    isCurrent ? "text-foreground-muted" : "text-foreground-secondary",
                  )}
                >
                  {gt({
                    context: "prefix before user's latest prompt in history",
                  })`You: ${{ text: promptText }}`}
                </Text>
              ) : row.summary ? (
                <Text
                  numberOfLines={expanded ? 10 : 2}
                  className={cn(
                    "text-[13px] leading-[18.5px]",
                    isCurrent ? "text-foreground-muted" : "text-foreground-secondary",
                  )}
                >
                  {row.summary.role === "user"
                    ? gt({
                        context: "prefix before user's latest prompt in history",
                      })`You: ${{ text: row.summary.text }}`
                    : row.summary.text}
                </Text>
              ) : null}
            </>
          )}
        </View>
      ) : null}

      {/* Compact metadata footer: agents + project + branch + environment on left, Visited time on right */}
      {showWideFooter ? (
        <View className="mt-0.5 flex-row items-end justify-between gap-3 pl-[26px]">
          <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
            {agentTags}
            <Text
              numberOfLines={1}
              className="shrink text-[11.5px] font-t3-medium text-foreground-muted"
            >
              {row.projectDisplayTitle ?? gt`No project`}
            </Text>
            {row.branch ? (
              <View className="max-w-[220px] flex-row items-center gap-1 rounded bg-subtle px-1.5 py-0.5">
                <SymbolView
                  name="arrow.triangle.branch"
                  size={10}
                  tintColorClassName="accent-foreground-muted"
                />
                <Text numberOfLines={1} className="shrink text-[11px] text-foreground-muted">
                  {row.branch}
                </Text>
              </View>
            ) : null}
            {row.environmentLabel ? (
              <Text numberOfLines={1} className="shrink text-[11.5px] text-foreground-muted">
                {row.environmentLabel}
              </Text>
            ) : null}
          </View>
          {footerTimestampText ? (
            <View className="shrink-0 flex-row items-center gap-1">
              <SymbolView name="clock" size={11} tintColorClassName="accent-foreground-muted" />
              <Text className="text-[11.5px] tabular-nums text-foreground-muted">
                {footerTimestampText}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </Pressable>
  ) : (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        isCurrent ? gt({ context: "the thread you are on now" })`Current` : null,
        row.projectDisplayTitle,
        row.title,
        row.status?.label,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityState={isCurrent ? { disabled: true, selected: true } : undefined}
      disabled={isCurrent}
      onPress={
        isCurrent
          ? undefined
          : () => {
              void Haptics.selectionAsync();
              props.onSelect({ environmentId: row.environmentId, threadId: row.threadId });
            }
      }
      className={cn(
        "gap-1.5 rounded-2xl border px-3.5 py-2.5",
        isCurrent ? "border-foreground/20 bg-subtle" : "border-border bg-card active:opacity-80",
      )}
    >
      {currentPill ? <View className="flex-row items-center">{currentPill}</View> : null}

      {/* Row 1: Project + status + unread + time + actions */}
      <View className="flex-row items-center gap-1.5">
        {projectIcon}
        <Text
          numberOfLines={1}
          className="min-w-0 flex-1 text-xs font-t3-medium text-foreground-secondary"
        >
          {row.context ?? gt`No project`}
        </Text>
        {statusPill}
        {unreadPill}
        {row.activityTimeLabel ? (
          <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">
            {row.activityTimeLabel}
          </Text>
        ) : null}
        {markUnreadButton}
        {actionsMenuButton}
      </View>

      {/* Row 2: Unread dot + Thread title */}
      <View className="flex-row items-start gap-2">
        {isUnread ? <View className="mt-[7px] size-2 shrink-0 rounded-full bg-primary" /> : null}
        <Text
          numberOfLines={expanded ? undefined : 2}
          className={cn(
            "min-w-0 flex-1 text-[15px] leading-[20px]",
            isCurrent ? "text-foreground-secondary" : "text-foreground",
            isUnread ? "font-t3-bold" : "font-t3-medium",
          )}
        >
          {row.title}
        </Text>
      </View>

      {/* Optional secondary badges (only when snoozed, settled, or running subtasks) */}
      {hasSecondaryBadges ? (
        <View className="flex-row flex-wrap items-center gap-1.5">{secondaryBadges}</View>
      ) : null}

      {activityPill}

      {/* Latest message preview */}
      {expanded && hasDistinctPromptAndReply ? (
        <View className="gap-1">
          <Text numberOfLines={4} className="text-xs leading-[17px] text-foreground-muted">
            {gt({
              context: "prefix before user's latest prompt in history",
            })`You: ${{ text: promptText }}`}
          </Text>
          <Text
            numberOfLines={8}
            className={cn(
              "text-[13px] leading-[18px]",
              isCurrent ? "text-foreground-muted" : "text-foreground-secondary",
            )}
          >
            {assistantText}
          </Text>
        </View>
      ) : assistantText ? (
        <Text
          numberOfLines={expanded ? 8 : 2}
          className={cn(
            "text-[13px] leading-[18px]",
            isCurrent ? "text-foreground-muted" : "text-foreground-secondary",
          )}
        >
          {assistantText}
        </Text>
      ) : promptText ? (
        <Text
          numberOfLines={expanded ? 6 : 2}
          className={cn(
            "text-[13px] leading-[18px]",
            isCurrent ? "text-foreground-muted" : "text-foreground-secondary",
          )}
        >
          {gt({
            context: "prefix before user's latest prompt in history",
          })`You: ${{ text: promptText }}`}
        </Text>
      ) : row.summary ? (
        <Text
          numberOfLines={expanded ? 8 : 2}
          className={cn(
            "text-[13px] leading-[18px]",
            isCurrent ? "text-foreground-muted" : "text-foreground-secondary",
          )}
        >
          {row.summary.role === "user"
            ? gt({
                context: "prefix before user's latest prompt in history",
              })`You: ${{ text: row.summary.text }}`
            : row.summary.text}
        </Text>
      ) : null}

      {/* Compact metadata footer: aligned lower-left agent tags & branch, lower-right Visited time */}
      {showCompactFooter ? (
        <View className="flex-row items-end justify-between gap-2 pt-0.5">
          <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
            {agentTags}
            {row.branch ? (
              <View className="max-w-[180px] flex-row items-center gap-1 rounded bg-subtle px-1.5 py-0.5">
                <SymbolView
                  name="arrow.triangle.branch"
                  size={10}
                  tintColorClassName="accent-foreground-muted"
                />
                <Text numberOfLines={1} className="shrink text-[11px] text-foreground-muted">
                  {row.branch}
                </Text>
              </View>
            ) : null}
          </View>
          {footerTimestampText ? (
            <View className="shrink-0 flex-row items-center gap-1">
              <SymbolView name="clock" size={11} tintColorClassName="accent-foreground-muted" />
              <Text className="text-[11.5px] tabular-nums text-foreground-muted">
                {footerTimestampText}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </Pressable>
  );

  if (menuActions.length === 0) {
    return card;
  }

  return (
    <Menu actions={menuActions} onPressAction={handleMenuAction} shouldOpenOnLongPress>
      {card}
    </Menu>
  );
}

export function ThreadHistorySheet({
  route,
}: StaticScreenProps<ThreadHistorySheetParams | undefined>) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const [containerWidth, setContainerWidth] = useState(windowWidth);
  const barOverlap = useBarOverlap();
  const selectDetail = useSelectWorkspaceDetail();
  const [customSnoozeThread, setCustomSnoozeThread] = useState<EnvironmentThreadShell | null>(null);
  const [openedNowIso] = useState(() => new Date().toISOString());
  const [searchQuery, setSearchQuery] = useState("");
  const [expandAll, setExpandAll] = useState(false);
  const [toggledExpandKeys, setToggledExpandKeys] = useState<ReadonlySet<string>>(() => new Set());
  const {
    renameThread,
    markThreadsUnread,
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    confirmCancelSubtasks,
  } = useThreadListActions();

  const effectiveWidth = containerWidth > 0 ? containerWidth : windowWidth;
  const isWide = effectiveWidth >= 700;
  const isSingleRowControls = effectiveWidth >= 860;

  const workspaceCurrentThread = useNavigationState((state) => {
    const routes = state?.routes;
    if (!routes || routes.length === 0) return null;
    const { workspace } = workspaceRoutesOf(routes.slice(0, state.index + 1));
    const topRoute = workspace[workspace.length - 1];
    if (topRoute?.name !== "Thread") return null;
    const topParams = topRoute.params as
      | { readonly environmentId?: unknown; readonly threadId?: unknown }
      | undefined;
    const environmentId =
      typeof topParams?.environmentId === "string" ? topParams.environmentId : null;
    const threadId = typeof topParams?.threadId === "string" ? topParams.threadId : null;
    if (!environmentId || !threadId) return null;
    return `${environmentId}\0${threadId}`;
  });

  const params = route.params;
  const currentThread: ScopedThreadRef | null = (() => {
    if (params?.environmentId && params?.threadId) {
      return {
        environmentId: EnvironmentId.make(params.environmentId),
        threadId: ThreadId.make(params.threadId),
      };
    }
    if (!workspaceCurrentThread) return null;
    const [environmentId, threadId] = workspaceCurrentThread.split("\0");
    if (!environmentId || !threadId) return null;
    return {
      environmentId: EnvironmentId.make(environmentId),
      threadId: ThreadId.make(threadId),
    };
  })();

  const sortOrder = useMobileThreadHistorySortOrder();
  const { rows, shellsByKey, serverConfigs } = useThreadHistorySheetData(currentThread, sortOrder);
  const selectedFilters = useMobileThreadHistoryFilters();
  const selectedProjectKey = useMobileThreadHistoryProject();
  const searchFilteredRows =
    searchQuery.trim().length > 0
      ? rows.filter((row) => matchesMobileHistorySearch(row, searchQuery))
      : rows;
  const statusFilteredForProjects = filterThreadHistoryItems(
    searchFilteredRows,
    selectedFilters,
    mobileRowFilterSubject,
  );
  const projectCounts = new Map<string, number>();
  for (const row of statusFilteredForProjects) {
    const key = mobileRowProjectKey(row);
    if (key === null) continue;
    projectCounts.set(key, (projectCounts.get(key) ?? 0) + 1);
  }
  const projectFilterOptions: Array<{
    readonly key: string;
    readonly title: string;
    readonly project: NonNullable<MobileThreadHistoryRow["project"]>;
    readonly count: number;
  }> = [];
  const seenProjectKeys = new Set<string>();
  for (const row of rows) {
    const key = mobileRowProjectKey(row);
    if (key === null || row.project === null || seenProjectKeys.has(key)) continue;
    seenProjectKeys.add(key);
    projectFilterOptions.push({
      key,
      title: row.projectDisplayTitle ?? row.project.title,
      project: row.project,
      count: projectCounts.get(key) ?? 0,
    });
  }
  const activeProjectKey =
    selectedProjectKey !== null && seenProjectKeys.has(selectedProjectKey)
      ? selectedProjectKey
      : null;
  const projectFilteredRows =
    activeProjectKey !== null
      ? searchFilteredRows.filter((row) => mobileRowProjectKey(row) === activeProjectKey)
      : searchFilteredRows;
  const counts = countThreadHistoryFilterMatches(
    projectFilteredRows,
    selectedFilters,
    mobileRowFilterSubject,
  );
  const filteredRows = filterThreadHistoryItems(
    projectFilteredRows,
    selectedFilters,
    mobileRowFilterSubject,
  );
  const isAllActive = selectedFilters.length === 0;
  const hasActiveFilter =
    selectedFilters.length > 0 ||
    activeProjectKey !== null ||
    sortOrder !== "visited" ||
    searchQuery.trim().length > 0;

  const horizontalInsetLeft = Math.max(insets.left, isWide ? 24 : 16);
  const horizontalInsetRight = Math.max(insets.right, isWide ? 24 : 16);
  const laneStyle = isWide
    ? {
        width: "100%" as const,
        maxWidth: 1120,
        alignSelf: "center" as const,
        paddingLeft: horizontalInsetLeft,
        paddingRight: horizontalInsetRight,
      }
    : {
        width: "100%" as const,
        paddingLeft: horizontalInsetLeft,
        paddingRight: horizontalInsetRight,
      };

  const handleToggleFilter = (key: ThreadHistoryFilterKey) => {
    void Haptics.selectionAsync();
    toggleMobileThreadHistoryFilter(key);
  };

  const handleClearStatusFilters = () => {
    void Haptics.selectionAsync();
    clearMobileThreadHistoryFilters();
  };

  const handleToggleProject = (projectKey: string) => {
    void Haptics.selectionAsync();
    toggleMobileThreadHistoryProject(projectKey);
  };

  const handleClearProject = () => {
    void Haptics.selectionAsync();
    clearMobileThreadHistoryProject();
  };

  const handleResetAllFilters = () => {
    void Haptics.selectionAsync();
    clearMobileThreadHistoryFilters();
    clearMobileThreadHistoryProject();
    resetMobileThreadHistorySortOrder();
    setSearchQuery("");
  };

  const handleSelectSortOrder = (id: string) => {
    if (id === "visited" || id === "last_user_message" || id === "created_at") {
      void Haptics.selectionAsync();
      setMobileThreadHistorySortOrder(id);
    }
  };

  const handleToggleExpandAll = () => {
    void Haptics.selectionAsync();
    setExpandAll((previous) => !previous);
    setToggledExpandKeys(new Set());
  };

  const handleToggleCardExpand = (key: string) => {
    setToggledExpandKeys((previous) => {
      const next = new Set(previous);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const handleSelectThread = (ref: ScopedThreadRef) => {
    if (
      currentThread !== null &&
      ref.environmentId === currentThread.environmentId &&
      ref.threadId === currentThread.threadId
    ) {
      return;
    }
    const key = threadKey(ref);
    const selectedShell = shellsByKey.get(key);
    if (selectedShell && !isExcludedFromThreadHistoryShell(selectedShell)) {
      recordMobileThreadVisit(
        {
          environmentId: selectedShell.environmentId,
          threadId: selectedShell.id,
          projectId: selectedShell.projectId,
          title: selectedShell.title,
        },
        { refreshTimestamp: true },
      );
    } else if (!selectedShell) {
      const selectedRow = rows.find((candidate) => candidate.key === key);
      if (selectedRow) {
        recordMobileThreadVisit(
          {
            environmentId: selectedRow.environmentId,
            threadId: selectedRow.threadId,
            projectId: selectedRow.projectId,
            title: selectedRow.title,
          },
          { refreshTimestamp: true },
        );
      }
    }
    const targetParams = {
      environmentId: String(ref.environmentId),
      threadId: String(ref.threadId),
    };
    // Stack directly over the active thread on iOS so Back / swipe-back returns to the previous
    // chat, popping back to an existing instance instead of stacking duplicate copies.
    if (currentThread !== null && Platform.OS === "ios") {
      startOpeningDetail({ name: "Thread", params: targetParams });
      const action = resolveIosHistoryThreadAction(
        navigation.getState(),
        targetParams,
        "replaceModal",
      );
      if (action !== null) {
        navigation.dispatch(action);
      }
      return;
    }
    selectDetail({
      name: "Thread",
      params: targetParams,
    });
  };

  const handleEditProject = (project: {
    readonly environmentId: EnvironmentId;
    readonly projectId: string;
  }) => {
    navigation.navigate("EditProject", {
      environmentId: String(project.environmentId),
      projectId: project.projectId,
    });
  };

  const searchInputControl = (
    <View
      className={cn(
        "h-9 flex-row items-center gap-2 rounded-xl border border-border bg-card px-2.5",
        isSingleRowControls ? "min-w-[220px] max-w-[380px] flex-1" : "w-full",
      )}
    >
      <SymbolView
        name="magnifyingglass"
        size={13}
        tintColorClassName="accent-foreground-muted"
        type="monochrome"
      />
      <TextInput
        accessibilityLabel={gt`Search recent threads or projects`}
        autoCorrect={false}
        className="min-w-0 flex-1 py-0 text-[13.5px] text-foreground"
        clearButtonMode="never"
        cursorColorClassName="accent-focus"
        onChangeText={setSearchQuery}
        placeholder={
          isWide
            ? gt`Search titles, prompts, replies, projects, or branches…`
            : gt`Search threads or projects…`
        }
        placeholderTextColorClassName="accent-placeholder"
        returnKeyType="search"
        selectionColorClassName="accent-focus/32"
        value={searchQuery}
      />
      {searchQuery.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Clear search`}
          hitSlop={8}
          onPress={() => setSearchQuery("")}
          className="size-6 items-center justify-center rounded-full active:opacity-70"
        >
          <SymbolView
            name="xmark.circle.fill"
            size={15}
            tintColorClassName="accent-foreground-muted"
          />
        </Pressable>
      ) : null}
    </View>
  );

  const historySortLabel =
    sortOrder === "last_user_message"
      ? gt`My last message`
      : sortOrder === "created_at"
        ? gt`Created`
        : gt`Visited`;

  const statusFilterPills = (
    <>
      <ListFilterMenu
        label={historySortLabel}
        accessibilityLabel={gt`Sort thread history`}
        active={sortOrder !== "visited"}
        actions={[
          {
            id: "visited",
            title: gt`Recently visited`,
            state: sortOrder === "visited" ? "on" : "off",
          },
          {
            id: "last_user_message",
            title: gt`My last message`,
            state: sortOrder === "last_user_message" ? "on" : "off",
          },
          {
            id: "created_at",
            title: gt`Created`,
            state: sortOrder === "created_at" ? "on" : "off",
          },
        ]}
        onSelect={handleSelectSortOrder}
      />

      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: isAllActive }}
        onPress={handleClearStatusFilters}
        className={cn(
          "flex-row items-center gap-1.5 rounded-full border px-2.5",
          isWide ? "h-8" : "min-h-[30px] py-1",
          isAllActive ? "border-primary bg-primary" : "border-border bg-card active:opacity-80",
        )}
      >
        <Text
          className={cn(
            "text-xs",
            isAllActive
              ? "font-t3-semibold text-primary-foreground"
              : "font-t3-medium text-foreground",
          )}
        >
          {gt({ context: "thread history filter" })`All`}
        </Text>
        <Text
          className={cn(
            "text-2xs tabular-nums",
            isAllActive ? "text-primary-foreground/80" : "text-foreground-muted",
          )}
        >
          {counts.total}
        </Text>
      </Pressable>

      {HISTORY_FILTER_OPTIONS.map((option) => {
        const active = selectedFilters.includes(option.key);
        const count = counts[option.key];
        return (
          <Pressable
            key={option.key}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: active }}
            onPress={() => handleToggleFilter(option.key)}
            className={cn(
              "flex-row items-center gap-1.5 rounded-full border px-2.5",
              isWide ? "h-8" : "min-h-[30px] py-1",
              active ? "border-primary bg-primary" : "border-border bg-card active:opacity-80",
            )}
          >
            <SymbolView
              name={active ? "checkmark" : option.icon}
              size={active ? 11 : option.iconSize}
              tintColorClassName={
                active
                  ? "accent-primary-foreground"
                  : option.key === "unread" && count > 0
                    ? "accent-info"
                    : "accent-foreground-secondary"
              }
            />
            <Text
              className={cn(
                "text-xs",
                active
                  ? "font-t3-semibold text-primary-foreground"
                  : "font-t3-medium text-foreground",
              )}
            >
              {m(option.label)}
            </Text>
            <Text
              className={cn(
                "text-2xs tabular-nums",
                active ? "text-primary-foreground/80" : "text-foreground-muted",
              )}
            >
              {count}
            </Text>
          </Pressable>
        );
      })}

      {hasActiveFilter ? (
        <Pressable
          accessibilityRole="button"
          onPress={handleResetAllFilters}
          className={cn(
            "flex-row items-center rounded-full border border-border bg-subtle px-2.5 active:opacity-80",
            isWide ? "h-8" : "min-h-[30px] py-1",
          )}
        >
          <Text className="text-xs font-t3-medium text-foreground-secondary">
            {gt({ context: "verb, clear active filters" })`Reset`}
          </Text>
        </Pressable>
      ) : null}
    </>
  );

  const projectFilterPills = (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: activeProjectKey === null }}
        onPress={handleClearProject}
        className={cn(
          "flex-row items-center gap-1.5 rounded-full border px-2.5",
          isWide ? "h-7" : "min-h-[28px] py-0.5",
          activeProjectKey === null
            ? "border-primary bg-primary"
            : "border-border bg-card active:opacity-80",
        )}
      >
        <Text
          className={cn(
            "text-xs",
            activeProjectKey === null
              ? "font-t3-semibold text-primary-foreground"
              : "font-t3-medium text-foreground",
          )}
        >
          {gt({ context: "project filter option showing all projects" })`All projects`}
        </Text>
      </Pressable>
      {projectFilterOptions.map((option) => {
        const active = activeProjectKey === option.key;
        return (
          <Pressable
            key={option.key}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            onPress={() => handleToggleProject(option.key)}
            className={cn(
              "flex-row items-center gap-1.5 rounded-full border px-2.5",
              isWide ? "h-7 max-w-[220px]" : "min-h-[28px] max-w-[180px] py-0.5",
              active ? "border-primary bg-primary" : "border-border bg-card active:opacity-80",
            )}
          >
            <ProjectFavicon
              environmentId={option.project.environmentId}
              size={13}
              projectTitle={option.project.title}
              workspaceRoot={option.project.workspaceRoot}
              faviconPath={option.project.faviconPath}
              projectIcon={option.project.projectIcon}
            />
            <Text
              numberOfLines={1}
              className={cn(
                "shrink text-xs",
                active
                  ? "font-t3-semibold text-primary-foreground"
                  : "font-t3-medium text-foreground",
              )}
            >
              {option.title}
            </Text>
            <Text
              className={cn(
                "text-2xs tabular-nums",
                active ? "text-primary-foreground/80" : "text-foreground-muted",
              )}
            >
              {option.count}
            </Text>
          </Pressable>
        );
      })}
    </>
  );

  const hasProjectFilterRow = projectFilterOptions.length > 1 || activeProjectKey !== null;

  const headerSubtitle =
    rows.length > 0
      ? hasActiveFilter
        ? `${filteredRows.length} / ${rows.length}`
        : String(rows.length)
      : undefined;

  return (
    <ScreenContent>
      <SheetHeader
        title={gt({ context: "button that lists recently opened threads" })`History`}
        subtitle={headerSubtitle}
        actions={
          rows.length > 0
            ? [
                {
                  icon: expandAll
                    ? "arrow.down.right.and.arrow.up.left"
                    : "arrow.up.left.and.arrow.down.right",
                  accessibilityLabel: expandAll ? gt`Collapse previews` : gt`Expand previews`,
                  onPress: handleToggleExpandAll,
                },
              ]
            : undefined
        }
        onClose={() => navigation.goBack()}
      />
      <View
        className="flex-1 bg-sheet"
        style={{ paddingTop: barOverlap }}
        onLayout={(event) => {
          const nextWidth = Math.round(event.nativeEvent.layout.width);
          if (nextWidth > 0 && nextWidth !== containerWidth) {
            setContainerWidth(nextWidth);
          }
        }}
      >
        {rows.length > 0 ? (
          <View className="border-b border-border pt-1 pb-2">
            {isSingleRowControls ? (
              <View className="gap-1.5" style={laneStyle}>
                <View className="flex-row items-center gap-2.5">
                  {searchInputControl}
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    className="min-w-0 shrink grow-0"
                    contentContainerClassName="flex-row items-center gap-1.5"
                  >
                    {statusFilterPills}
                  </ScrollView>
                </View>

                {hasProjectFilterRow ? (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerClassName="flex-row items-center gap-1.5"
                  >
                    {projectFilterPills}
                  </ScrollView>
                ) : null}
              </View>
            ) : (
              <View className="gap-1.5">
                <View style={laneStyle}>{searchInputControl}</View>

                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingLeft: horizontalInsetLeft,
                    paddingRight: horizontalInsetRight,
                  }}
                >
                  {statusFilterPills}
                </ScrollView>

                {hasProjectFilterRow ? (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      paddingLeft: horizontalInsetLeft,
                      paddingRight: horizontalInsetRight,
                    }}
                  >
                    {projectFilterPills}
                  </ScrollView>
                ) : null}
              </View>
            )}
          </View>
        ) : null}

        {filteredRows.length === 0 ? (
          <ScrollView
            className="flex-1"
            contentInsetAdjustmentBehavior="never"
            contentContainerStyle={{
              flexGrow: 1,
              justifyContent: "center",
              alignItems: "center",
              gap: 12,
              paddingHorizontal: 24,
              paddingBottom: Math.max(insets.bottom, 18) + 18,
            }}
          >
            <Text className="text-center text-sm text-foreground-muted">
              {rows.length === 0 ? gt`No thread history yet` : gt`No threads match these filters`}
            </Text>
            {rows.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                onPress={handleResetAllFilters}
                className="rounded-full border border-border bg-card px-4 py-2 active:opacity-75"
              >
                <Text className="text-xs font-t3-medium text-foreground">{gt`Show all`}</Text>
              </Pressable>
            ) : null}
          </ScrollView>
        ) : (
          <ScrollView
            className="flex-1"
            contentInsetAdjustmentBehavior="never"
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator
            contentContainerStyle={{
              alignItems: "center",
              paddingTop: 10,
              paddingBottom: Math.max(insets.bottom, 20) + 16,
            }}
          >
            <View className={isWide ? "gap-2" : "gap-2.5"} style={laneStyle}>
              {filteredRows.map((row) => {
                const cardExpanded = expandAll
                  ? !toggledExpandKeys.has(row.key)
                  : toggledExpandKeys.has(row.key);
                return (
                  <Animated.View key={row.key} layout={THREAD_LIST_ROW_LAYOUT}>
                    <ThreadHistoryCard
                      row={row}
                      shell={shellsByKey.get(row.key) ?? null}
                      serverConfig={serverConfigs.get(row.environmentId) ?? null}
                      nowIso={openedNowIso}
                      sortOrder={sortOrder}
                      isWide={isWide}
                      expanded={cardExpanded}
                      onToggleExpand={handleToggleCardExpand}
                      onSelect={handleSelectThread}
                      onRename={renameThread}
                      onMarkUnread={(shell) => void markThreadsUnread([shell])}
                      onSettle={(shell) => void settleThread(shell)}
                      onUnsettle={(shell) => void unsettleThread(shell)}
                      onSnooze={(shell, until) => void snoozeThread(shell, until)}
                      onOpenCustomSnooze={setCustomSnoozeThread}
                      onUnsnooze={(shell) => void unsnoozeThread(shell)}
                      onCancelSubtasks={confirmCancelSubtasks}
                      onEditProject={handleEditProject}
                    />
                  </Animated.View>
                );
              })}
            </View>
          </ScrollView>
        )}
      </View>
      {customSnoozeThread ? (
        <CustomSnoozeSheet
          onClose={() => setCustomSnoozeThread(null)}
          onSnooze={(until) => {
            const target = customSnoozeThread;
            setCustomSnoozeThread(null);
            void snoozeThread(target, until);
          }}
        />
      ) : null}
    </ScreenContent>
  );
}
