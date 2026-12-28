import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  deriveUnreadNotificationView,
  resolveUnreadNotificationDetail,
  toggleUnreadNotificationStatusFilter,
  unreadNotificationStatusFilterLabel,
  unreadNotificationVisitedTimestamp,
  type UnreadNotificationItem,
  type UnreadNotificationKind,
  type UnreadNotificationStatusFilter,
} from "@t3tools/client-runtime/state/unread-notifications";
import type { OrchestrationV2ThreadHistoryPreview } from "@t3tools/contracts/orchestrationV2";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView as HorizontalScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { useProjects } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { clearAppleThreadNotifications } from "../agent-awareness/applePushNative";
import {
  useUnreadNotificationPreviews,
  useUnreadNotifications,
} from "../agent-awareness/unreadNotifications";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

function kindIcon(kind: UnreadNotificationKind): AppSymbolName {
  switch (kind) {
    case "approval":
      return "exclamationmark.shield";
    case "input":
      return "questionmark.bubble";
    case "plan":
      return "doc.text";
    case "failure":
      return "exclamationmark.circle";
    case "completion":
      return "checkmark.circle";
  }
}

function kindTintClassName(kind: UnreadNotificationKind): string {
  switch (kind) {
    case "approval":
    case "plan":
      return "accent-warning";
    case "input":
      return "accent-info";
    case "failure":
      return "accent-danger";
    case "completion":
      return "accent-success";
  }
}

function UnreadNotificationRow(props: {
  readonly item: UnreadNotificationItem;
  readonly preview: OrchestrationV2ThreadHistoryPreview | undefined;
  readonly showEnvironmentLabel: boolean;
  readonly onOpen: (item: UnreadNotificationItem) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { item } = props;
  const title = item.title.length > 0 ? item.title : gt`Untitled thread`;
  const detail = resolveUnreadNotificationDetail(
    item,
    props.preview,
    { showEnvironmentLabel: props.showEnvironmentLabel },
    messages,
  );

  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={[title, detail.summaryText, detail.metadataLine]
        .filter(Boolean)
        .join(", ")}
      onPress={() => props.onOpen(item)}
      className="px-4 py-3.5"
    >
      <View className="flex-row items-start gap-3">
        <View className="pt-0.5">
          <SymbolView
            name={kindIcon(item.kind)}
            size={18}
            tintColorClassName={kindTintClassName(item.kind)}
          />
        </View>
        <View className="min-w-0 flex-1 gap-1">
          <View className="flex-row items-baseline justify-between gap-2">
            <Text
              numberOfLines={1}
              className="flex-1 text-base font-medium leading-[21px] text-foreground"
            >
              {title}
            </Text>
            <Text className="shrink-0 text-xs text-foreground-muted">
              <RelativeTime timestamp={new Date(item.timestampMs).toISOString()} />
            </Text>
          </View>
          {detail.summaryText !== null ? (
            <Text
              numberOfLines={2}
              className={cn(
                "text-sm leading-[19px]",
                detail.summaryRole === "error"
                  ? "text-danger-foreground"
                  : "text-foreground-secondary",
              )}
            >
              {detail.summaryText}
            </Text>
          ) : null}
          <Text numberOfLines={1} className="text-xs text-foreground-muted">
            {detail.metadataLine}
          </Text>
        </View>
        <View className="self-center pl-1">
          <SymbolView name="chevron.right" size={13} tintColorClassName="accent-chevron" />
        </View>
      </View>
    </RowPressable>
  );
}

export function SettingsUnreadNotificationsRouteScreen() {
  const gt = useGT();
  const messages = useMessages();
  const insets = useSafeAreaInsets();
  const projects = useProjects();
  const unread = useUnreadNotifications();
  const previewsByKey = useUnreadNotificationPreviews(unread);
  const selectDetail = useSelectWorkspaceDetail();
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const [selectedStatuses, setSelectedStatuses] = useState<
    ReadonlyArray<UnreadNotificationStatusFilter>
  >([]);
  const [selectedProjectKey, setSelectedProjectKey] = useState<string | null>(null);
  const [markingAllRead, setMarkingAllRead] = useState(false);

  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );

  const view = deriveUnreadNotificationView(unread, {
    statuses: selectedStatuses,
    projectKey: selectedProjectKey,
  });

  const handleOpenItem = (item: UnreadNotificationItem) => {
    void clearAppleThreadNotifications(item.environmentId, item.threadId);
    selectDetail({
      name: "Thread",
      params: {
        environmentId: item.environmentId,
        threadId: item.threadId,
      },
    });
  };

  const handleResetFilters = () => {
    setSelectedStatuses([]);
    setSelectedProjectKey(null);
  };

  const handleMarkAllRead = async () => {
    if (markingAllRead || view.completedItems.length === 0) return;
    setMarkingAllRead(true);
    await Promise.allSettled(
      view.completedItems.map(async (item) => {
        void clearAppleThreadNotifications(item.environmentId, item.threadId);
        await visitThread({
          environmentId: item.environmentId,
          input: {
            threadId: item.threadId,
            visitedAt: unreadNotificationVisitedTimestamp(item.timestampMs),
          },
        });
      }),
    );
    setMarkingAllRead(false);
  };

  const renderRow = (item: UnreadNotificationItem) => (
    <UnreadNotificationRow
      key={item.deepLink}
      item={item}
      preview={previewsByKey.get(
        threadKey({ environmentId: item.environmentId, threadId: item.threadId }),
      )}
      showEnvironmentLabel={view.showEnvironmentLabel}
      onOpen={handleOpenItem}
    />
  );

  return (
    <SettingsScreen title={gt`Unread notifications`}>
      {unread.length === 0 ? (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: "center",
            paddingHorizontal: 24,
            paddingBottom: Math.max(insets.bottom, 18) + 18,
          }}
        >
          <EmptyState
            title={gt`All caught up`}
            detail={gt`Threads that finish, fail, or need your input appear here until you read them.`}
          />
        </ScrollView>
      ) : (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="gap-5 px-5 pt-4"
          contentContainerStyle={{
            paddingBottom: Math.max(insets.bottom, 18) + 18,
          }}
        >
          <View className="gap-2">
            <HorizontalScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="flex-row items-center gap-2"
            >
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: selectedStatuses.length === 0 }}
                onPress={() => setSelectedStatuses([])}
                className={cn(
                  "min-h-[30px] flex-row items-center gap-1.5 rounded-full border px-2.5 py-1",
                  selectedStatuses.length === 0
                    ? "border-primary bg-primary"
                    : "border-border bg-card active:opacity-80",
                )}
              >
                <Text
                  className={cn(
                    "text-xs",
                    selectedStatuses.length === 0
                      ? "font-t3-semibold text-primary-foreground"
                      : "font-t3-medium text-foreground",
                  )}
                >
                  {gt({ context: "unread notifications status filter" })`All`}
                </Text>
                <Text
                  className={cn(
                    "text-2xs tabular-nums",
                    selectedStatuses.length === 0
                      ? "text-primary-foreground/80"
                      : "text-foreground-muted",
                  )}
                >
                  {view.allStatusCount}
                </Text>
              </Pressable>

              {view.statusChips.map((chip) => (
                <Pressable
                  key={chip.key}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: chip.active }}
                  onPress={() =>
                    setSelectedStatuses((previous) =>
                      toggleUnreadNotificationStatusFilter(previous, chip.key),
                    )
                  }
                  className={cn(
                    "min-h-[30px] flex-row items-center gap-1.5 rounded-full border px-2.5 py-1",
                    chip.active
                      ? "border-primary bg-primary"
                      : "border-border bg-card active:opacity-80",
                  )}
                >
                  <Text
                    className={cn(
                      "text-xs",
                      chip.active
                        ? "font-t3-semibold text-primary-foreground"
                        : "font-t3-medium text-foreground",
                    )}
                  >
                    {unreadNotificationStatusFilterLabel(chip.key, messages)}
                  </Text>
                  <Text
                    className={cn(
                      "text-2xs tabular-nums",
                      chip.active ? "text-primary-foreground/80" : "text-foreground-muted",
                    )}
                  >
                    {chip.count}
                  </Text>
                </Pressable>
              ))}

              {view.hasActiveFilter ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={handleResetFilters}
                  className="min-h-[30px] flex-row items-center rounded-full border border-border bg-subtle px-2.5 py-1 active:opacity-80"
                >
                  <Text className="text-xs font-t3-medium text-foreground-secondary">
                    {gt({ context: "verb, clear active filters" })`Reset`}
                  </Text>
                </Pressable>
              ) : null}
            </HorizontalScrollView>

            {view.hasProjectFilter ? (
              <HorizontalScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerClassName="flex-row items-center gap-2"
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: view.activeProjectKey === null }}
                  onPress={() => setSelectedProjectKey(null)}
                  className={cn(
                    "min-h-[28px] flex-row items-center gap-1.5 rounded-full border px-2.5 py-0.5",
                    view.activeProjectKey === null
                      ? "border-primary bg-primary"
                      : "border-border bg-card active:opacity-80",
                  )}
                >
                  <Text
                    className={cn(
                      "text-xs",
                      view.activeProjectKey === null
                        ? "font-t3-semibold text-primary-foreground"
                        : "font-t3-medium text-foreground",
                    )}
                  >
                    {gt({ context: "project filter option showing all projects" })`All projects`}
                  </Text>
                </Pressable>

                {view.projectChips.map((projectChip) => {
                  const sampleProject = projectByKey.get(
                    `${projectChip.sampleEnvironmentId}:${projectChip.sampleProjectId}`,
                  );
                  return (
                    <Pressable
                      key={projectChip.key}
                      accessibilityRole="button"
                      accessibilityState={{ selected: projectChip.active }}
                      onPress={() =>
                        setSelectedProjectKey((previous) =>
                          previous === projectChip.key ? null : projectChip.key,
                        )
                      }
                      className={cn(
                        "min-h-[28px] max-w-[190px] flex-row items-center gap-1.5 rounded-full border px-2.5 py-0.5",
                        projectChip.active
                          ? "border-primary bg-primary"
                          : "border-border bg-card active:opacity-80",
                      )}
                    >
                      {sampleProject ? (
                        <ProjectFavicon
                          environmentId={sampleProject.environmentId}
                          size={13}
                          projectTitle={sampleProject.title}
                          workspaceRoot={sampleProject.workspaceRoot}
                          faviconPath={sampleProject.faviconPath}
                          projectIcon={sampleProject.projectIcon}
                        />
                      ) : null}
                      <Text
                        numberOfLines={1}
                        className={cn(
                          "shrink text-xs",
                          projectChip.active
                            ? "font-t3-semibold text-primary-foreground"
                            : "font-t3-medium text-foreground",
                        )}
                      >
                        {projectChip.title}
                      </Text>
                      <Text
                        className={cn(
                          "text-2xs tabular-nums",
                          projectChip.active
                            ? "text-primary-foreground/80"
                            : "text-foreground-muted",
                        )}
                      >
                        {projectChip.count}
                      </Text>
                    </Pressable>
                  );
                })}
              </HorizontalScrollView>
            ) : null}
          </View>

          {view.filteredItems.length === 0 ? (
            <View className="py-6">
              <EmptyState
                title={gt`No notifications match these filters`}
                detail={gt`Clear a status or project filter to see other unread threads.`}
                actionLabel={gt`Reset filters`}
                onAction={handleResetFilters}
              />
            </View>
          ) : null}

          {view.attentionItems.length > 0 ? (
            <SettingsSection title={gt`Needs attention`}>
              {view.attentionItems.map(renderRow)}
            </SettingsSection>
          ) : null}

          {view.completedItems.length > 0 ? (
            <SettingsSection title={gt`Completed & failed`}>
              {view.completedItems.map(renderRow)}
            </SettingsSection>
          ) : null}

          {view.completedItems.length > 0 ? (
            <Button
              tone="secondary"
              fullWidth
              label={
                view.hasActiveFilter
                  ? gt`Mark ${{ count: view.completedItems.length }} shown read`
                  : gt`Mark all read`
              }
              loading={markingAllRead}
              disabled={markingAllRead}
              onPress={() => void handleMarkAllRead()}
            />
          ) : null}
        </ScrollView>
      )}
    </SettingsScreen>
  );
}
