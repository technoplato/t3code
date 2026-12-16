import type { MenuAction } from "@react-native-menu/menu";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import {
  countThreadHistoryFilterMatches,
  filterThreadHistoryItems,
  type ThreadHistoryFilterKey,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import {
  EnvironmentId,
  ThreadId,
  type ScopedThreadRef,
  type ServerConfig,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { msg, part, plural, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import { useThreadListActions } from "../home/useThreadListActions";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import {
  clearMobileThreadHistoryFilters,
  toggleMobileThreadHistoryFilter,
  useMobileThreadHistoryFilters,
} from "./threadHistoryFilterStore";
import type { MobileThreadHistoryRow, MobileThreadHistoryStatusKind } from "./threadHistoryMenu";
import { resolveThreadListSnoozeMenuSelection, resolveThreadListSnoozePresets } from "./threadList";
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
  readonly onSelect: (ref: ScopedThreadRef) => void;
  readonly onRename: (shell: EnvironmentThreadShell) => void;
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
  const { row, shell, serverConfig } = props;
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

  const menuActions: MenuAction[] = [];
  if (shell !== null) {
    menuActions.push({
      id: "rename",
      title: gt({ context: "verb, thread action" })`Rename`,
      image: "square.and.pencil",
    });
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
    const selection = resolveThreadListSnoozeMenuSelection(
      {
        event,
        displayedPresets: snoozePresets,
        now: new Date(),
        presets: serverConfig?.settings.snoozePresets,
      },
      m,
    );
    if (selection._tag === "selected") {
      props.onSnooze(shell, selection.preset.snoozedUntil);
    } else if (selection._tag === "expired") {
      Dialog.alert(
        gt`Could not snooze thread`,
        gt`That snooze time has passed. Choose another time.`,
      );
    }
  };

  const card = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[row.projectDisplayTitle, row.title, row.status?.label]
        .filter(Boolean)
        .join(", ")}
      onPress={() => {
        void Haptics.selectionAsync();
        props.onSelect({ environmentId: row.environmentId, threadId: row.threadId });
      }}
      className="gap-2 rounded-2xl border border-border bg-card px-3.5 py-3 active:opacity-75"
    >
      {/* Row 1: Project icon + project name (and env if multi-env) + activity time */}
      <View className="flex-row items-center gap-2">
        {row.project ? (
          <ProjectFavicon
            environmentId={row.environmentId}
            size={18}
            projectTitle={row.project.title}
            workspaceRoot={row.project.workspaceRoot}
            faviconPath={row.project.faviconPath}
            projectIcon={row.project.projectIcon}
          />
        ) : (
          <View className="size-[18px] items-center justify-center rounded-md bg-subtle">
            <SymbolView name="bubble.left" size={10} tintColorClassName="accent-foreground-muted" />
          </View>
        )}
        <Text
          numberOfLines={1}
          className="min-w-0 flex-1 text-xs font-t3-medium text-foreground-secondary"
        >
          {row.context ?? gt`No project`}
        </Text>
        {row.activityTimeLabel ? (
          <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">
            {row.activityTimeLabel}
          </Text>
        ) : null}
      </View>

      {/* Row 2: Unread dot + Thread title */}
      <View className="flex-row items-start gap-2">
        {isUnread ? <View className="mt-[7px] size-2 shrink-0 rounded-full bg-primary" /> : null}
        <Text
          numberOfLines={2}
          className={cn(
            "min-w-0 flex-1 text-[15px] leading-[20px] text-foreground",
            isUnread ? "font-t3-bold" : "font-t3-medium",
          )}
        >
          {row.title}
        </Text>
      </View>

      {/* Row 3: Semantic status pill + Unread/Read pill + Snoozed / Settled / Subtasks pills */}
      {row.status ||
      row.readState ||
      row.isSnoozed ||
      row.isSettled ||
      row.activeSubtaskCount > 0 ? (
        <View className="flex-row flex-wrap items-center gap-1.5">
          {row.status && statusStyle ? (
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
          ) : null}
          {row.readState === "unread" ? (
            <View className="rounded-full bg-update px-2 py-0.5">
              <Text className="text-2xs font-t3-bold text-update-foreground">
                {gt({ context: "thread history read status" })`Unread`}
              </Text>
            </View>
          ) : row.readState === "read" ? (
            <View className="rounded-full bg-subtle px-2 py-0.5">
              <Text className="text-2xs text-foreground-muted">
                {gt({ context: "thread history read status" })`Read`}
              </Text>
            </View>
          ) : null}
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
        </View>
      ) : null}

      {/* Row 4: Latest message preview */}
      {row.summary ? (
        <Text numberOfLines={3} className="text-[13px] leading-[18px] text-foreground-secondary">
          {row.summary.role === "user"
            ? gt({
                context: "prefix before user's latest prompt in history",
              })`You: ${{ text: row.summary.text }}`
            : row.summary.text}
        </Text>
      ) : null}

      {/* Row 5: Visited timestamp when distinct */}
      {row.visitedTimeLabel ? (
        <View className="flex-row items-center justify-end gap-1">
          <SymbolView name="clock" size={11} tintColorClassName="accent-foreground-muted" />
          <Text className="text-xs tabular-nums text-foreground-muted">{row.visitedTimeLabel}</Text>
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
  const barOverlap = useBarOverlap();
  const selectDetail = useSelectWorkspaceDetail();
  const [customSnoozeThread, setCustomSnoozeThread] = useState<EnvironmentThreadShell | null>(null);
  const [openedNowIso] = useState(() => new Date().toISOString());
  const {
    renameThread,
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    confirmCancelSubtasks,
  } = useThreadListActions();

  const params = route.params;
  const currentThread: ScopedThreadRef | null =
    params?.environmentId && params?.threadId
      ? {
          environmentId: EnvironmentId.make(params.environmentId),
          threadId: ThreadId.make(params.threadId),
        }
      : null;

  const { rows, shellsByKey, serverConfigs } = useThreadHistorySheetData(currentThread);
  const selectedFilters = useMobileThreadHistoryFilters();
  const counts = countThreadHistoryFilterMatches(rows, selectedFilters, mobileRowFilterSubject);
  const filteredRows = filterThreadHistoryItems(rows, selectedFilters, mobileRowFilterSubject);
  const isAllActive = selectedFilters.length === 0;

  const handleToggleFilter = (key: ThreadHistoryFilterKey) => {
    void Haptics.selectionAsync();
    toggleMobileThreadHistoryFilter(key);
  };

  const handleClearFilters = () => {
    void Haptics.selectionAsync();
    clearMobileThreadHistoryFilters();
  };

  const handleSelectThread = (ref: ScopedThreadRef) => {
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(ref.environmentId),
        threadId: String(ref.threadId),
      },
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

  return (
    <ScreenContent>
      <SheetHeader
        title={gt({ context: "button that lists recently opened threads" })`History`}
        onClose={() => navigation.goBack()}
      />
      <View className="flex-1 bg-sheet" style={{ paddingTop: barOverlap }}>
        {rows.length > 0 ? (
          <View className="border-b border-border pt-1 pb-2.5">
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="flex-row items-center gap-2 px-4"
            >
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: isAllActive }}
                onPress={handleClearFilters}
                className={cn(
                  "min-h-[34px] flex-row items-center gap-1.5 rounded-full border px-3 py-1.5",
                  isAllActive
                    ? "border-primary bg-primary"
                    : "border-border bg-card active:opacity-80",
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
                      "min-h-[34px] flex-row items-center gap-1.5 rounded-full border px-3 py-1.5",
                      active
                        ? "border-primary bg-primary"
                        : "border-border bg-card active:opacity-80",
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
            </ScrollView>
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
                onPress={handleClearFilters}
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
            showsVerticalScrollIndicator
            contentContainerClassName="gap-2.5 px-4 pt-3"
            contentContainerStyle={{
              paddingBottom: Math.max(insets.bottom, 20) + 16,
            }}
          >
            {filteredRows.map((row) => (
              <ThreadHistoryCard
                key={row.key}
                row={row}
                shell={shellsByKey.get(row.key) ?? null}
                serverConfig={serverConfigs.get(row.environmentId) ?? null}
                nowIso={openedNowIso}
                onSelect={handleSelectThread}
                onRename={renameThread}
                onSettle={(shell) => void settleThread(shell)}
                onUnsettle={(shell) => void unsettleThread(shell)}
                onSnooze={(shell, until) => void snoozeThread(shell, until)}
                onOpenCustomSnooze={setCustomSnoozeThread}
                onUnsnooze={(shell) => void unsnoozeThread(shell)}
                onCancelSubtasks={confirmCancelSubtasks}
                onEditProject={handleEditProject}
              />
            ))}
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
