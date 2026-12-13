import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  countThreadHistoryFilterMatches,
  filterThreadHistoryItems,
  type ThreadHistoryFilterKey,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { msg, useGT, useMessages } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import {
  clearMobileThreadHistoryFilters,
  toggleMobileThreadHistoryFilter,
  useMobileThreadHistoryFilters,
} from "./threadHistoryFilterStore";
import type { MobileThreadHistoryRow, MobileThreadHistoryStatusKind } from "./threadHistoryMenu";
import { useThreadHistoryRows } from "./useThreadHistoryMenu";

const HISTORY_FILTER_OPTIONS = [
  {
    key: "done" as const,
    label: msg("Done", { $context: "thread status" }),
    icon: "checkmark.circle" as AppSymbolName,
    iconSize: 12,
  },
  {
    key: "unread" as const,
    label: msg("Unread", { $context: "thread history read status" }),
    icon: "circle.fill" as AppSymbolName,
    iconSize: 7,
  },
  {
    key: "working" as const,
    label: msg("Working", { $context: "thread status" }),
    icon: "clock" as AppSymbolName,
    iconSize: 12,
  },
  {
    key: "snoozed" as const,
    label: msg("Snoozed", { $context: "thread state" }),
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
  readonly onSelect: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const { row } = props;
  const isUnread = row.readState === "unread";
  const statusStyle = row.status ? statusBadgeStyle(row.status.kind, isUnread) : null;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[row.title, row.status?.label, row.context].filter(Boolean).join(", ")}
      onPress={() => {
        void Haptics.selectionAsync();
        props.onSelect({ environmentId: row.environmentId, threadId: row.threadId });
      }}
      className="gap-2 rounded-2xl border border-border bg-card px-3.5 py-3 active:opacity-75"
    >
      {/* Row 1: Project icon, unread dot, thread title, activity timestamp */}
      <View className="flex-row items-center gap-2.5">
        {row.project ? (
          <ProjectFavicon
            environmentId={row.environmentId}
            size={22}
            projectTitle={row.project.title}
            workspaceRoot={row.project.workspaceRoot}
            faviconPath={row.project.faviconPath}
            projectIcon={row.project.projectIcon}
          />
        ) : (
          <View className="size-[22px] items-center justify-center rounded-md bg-subtle">
            <SymbolView name="bubble.left" size={12} tintColorClassName="accent-foreground-muted" />
          </View>
        )}
        {isUnread ? <View className="size-2 shrink-0 rounded-full bg-primary" /> : null}
        <Text
          numberOfLines={2}
          className={cn(
            "min-w-0 flex-1 text-[15px] leading-[20px] text-foreground",
            isUnread ? "font-t3-bold" : "font-t3-medium",
          )}
        >
          {row.title}
        </Text>
        {row.activityTimeLabel ? (
          <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">
            {row.activityTimeLabel}
          </Text>
        ) : null}
      </View>

      {/* Row 2: Semantic status pill + Unread/Read pill + Snoozed pill */}
      {row.status || row.readState || row.isSnoozed ? (
        <View className="flex-row flex-wrap items-center gap-1.5 pl-[32px]">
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
                {gt("Unread", { $context: "thread history read status" })}
              </Text>
            </View>
          ) : row.readState === "read" ? (
            <View className="rounded-full bg-subtle px-2 py-0.5">
              <Text className="text-2xs text-foreground-muted">
                {gt("Read", { $context: "thread history read status" })}
              </Text>
            </View>
          ) : null}
          {row.isSnoozed ? (
            <View className="flex-row items-center gap-1 rounded-full bg-subtle px-2 py-0.5">
              <SymbolView name="alarm" size={11} tintColorClassName="accent-foreground-muted" />
              <Text className="text-2xs font-t3-medium text-foreground-secondary">
                {gt("Snoozed", { $context: "thread state" })}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Row 3: Latest message preview */}
      {row.summary ? (
        <Text
          numberOfLines={3}
          className="pl-[32px] text-[13px] leading-[18px] text-foreground-secondary"
        >
          {row.summary.role === "user"
            ? gt("You: {text}", {
                text: row.summary.text,
                $context: "prefix before user's latest prompt in history",
              })
            : row.summary.text}
        </Text>
      ) : null}

      {/* Row 4: Project · environment context & visited timestamp */}
      {row.context || row.visitedTimeLabel ? (
        <View className="flex-row items-center justify-between gap-2 pl-[32px]">
          <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
            {row.context ?? ""}
          </Text>
          {row.visitedTimeLabel ? (
            <View className="flex-row items-center gap-1 shrink-0">
              <SymbolView name="clock" size={11} tintColorClassName="accent-foreground-muted" />
              <Text className="text-xs tabular-nums text-foreground-muted">
                {row.visitedTimeLabel}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </Pressable>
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
  const params = route.params;
  const currentThread: ScopedThreadRef | null =
    params?.environmentId && params?.threadId
      ? {
          environmentId: EnvironmentId.make(params.environmentId),
          threadId: ThreadId.make(params.threadId),
        }
      : null;

  const rows = useThreadHistoryRows(currentThread);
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

  return (
    <ScreenContent>
      <SheetHeader
        title={gt("History", { $context: "button that lists recently opened threads" })}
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
                  {gt("All", { $context: "thread history filter" })}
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
              {rows.length === 0
                ? gt("No thread history yet")
                : gt("No threads match these filters")}
            </Text>
            {rows.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                onPress={handleClearFilters}
                className="rounded-full border border-border bg-card px-4 py-2 active:opacity-75"
              >
                <Text className="text-xs font-t3-medium text-foreground">{gt("Show all")}</Text>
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
              <ThreadHistoryCard key={row.key} row={row} onSelect={handleSelectThread} />
            ))}
          </ScrollView>
        )}
      </View>
    </ScreenContent>
  );
}
