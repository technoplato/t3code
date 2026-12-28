import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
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
import { msg } from "gt-i18n";
import { useState } from "react";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { threadEnvironment } from "../../state/threads.ts";
import {
  useUnreadNotificationPreviews,
  useUnreadNotifications,
} from "../../state/unreadNotifications.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";
import { ActionRow, SettingsPage } from "./controls.tsx";

function kindIcon(kind: UnreadNotificationKind): string {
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

function FilterChip(props: {
  readonly label: string;
  readonly count?: number;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const size = useTextRoles();
  const text = props.count === undefined ? props.label : `${props.label} ${props.count}`;
  return (
    <Pressable
      onPress={props.onPress}
      layout={{
        height: 32,
        paddingLeft: 12,
        paddingRight: 12,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
      }}
      style={{
        background: props.selected ? theme.primary : theme.groupedCard,
        borderColor: props.selected ? theme.primary : theme.separator,
        cornerRadius: 16,
      }}
    >
      <Text
        fontSize={size("caption")}
        fontWeight="medium"
        color={props.selected ? theme.primaryForeground : theme.secondary}
        numberOfLines={1}
      >
        {text}
      </Text>
    </Pressable>
  );
}

function UnreadNotificationRow(props: {
  readonly item: UnreadNotificationItem;
  readonly preview: OrchestrationV2ThreadHistoryPreview | undefined;
  readonly showEnvironmentLabel: boolean;
  readonly nowMs: number;
  readonly onOpen: (item: UnreadNotificationItem) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();
  const { item } = props;
  const title = item.title.length > 0 ? item.title : m(msg("Untitled thread"));
  const detail = resolveUnreadNotificationDetail(
    item,
    props.preview,
    { showEnvironmentLabel: props.showEnvironmentLabel },
    m,
  );
  const iconColor =
    item.kind === "approval" || item.kind === "plan"
      ? theme.warning
      : item.kind === "input"
        ? theme.input
        : item.kind === "failure"
          ? theme.danger
          : theme.done;

  return (
    <Pressable
      onPress={() => props.onOpen(item)}
      layout={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: rem(0.75),
        paddingLeft: rem(1),
        paddingRight: rem(1),
        paddingTop: rem(0.75),
        paddingBottom: rem(0.75),
      }}
    >
      <View layout={{ paddingTop: 2 }}>
        <Icon name={kindIcon(item.kind)} size={20} color={iconColor} />
      </View>
      <View layout={{ flex: 1, gap: 4 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text
            fontSize={size("body")}
            fontWeight="medium"
            color={theme.foreground}
            numberOfLines={1}
            ellipsizeMode="tail"
            layout={{ flex: 1 }}
          >
            {title}
          </Text>
          <Text fontSize={size("caption")} color={theme.muted} numberOfLines={1}>
            {formatCompactRelativeTime(new Date(item.timestampMs).toISOString(), m, props.nowMs)}
          </Text>
        </View>
        {detail.summaryText !== null ? (
          <Text
            fontSize={size("footnote")}
            color={detail.summaryRole === "error" ? theme.danger : theme.secondary}
            numberOfLines={2}
            ellipsizeMode="tail"
          >
            {detail.summaryText}
          </Text>
        ) : null}
        <Text fontSize={size("caption")} color={theme.muted} numberOfLines={1} ellipsizeMode="tail">
          {detail.metadataLine}
        </Text>
      </View>
      <View layout={{ alignSelf: "center" }}>
        <Icon name="chevron.right" size={14} color={theme.chevron} />
      </View>
    </Pressable>
  );
}

export function UnreadNotificationsScreen() {
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();
  const nowMs = useNowMinuteMs();
  const unread = useUnreadNotifications();
  const previewsByKey = useUnreadNotificationPreviews(unread);
  const [selectedStatuses, setSelectedStatuses] = useState<
    ReadonlyArray<UnreadNotificationStatusFilter>
  >([]);
  const [selectedProjectKey, setSelectedProjectKey] = useState<string | null>(null);
  const [markingAllRead, setMarkingAllRead] = useState(false);

  const view = deriveUnreadNotificationView(unread, {
    statuses: selectedStatuses,
    projectKey: selectedProjectKey,
  });

  const handleOpen = (item: UnreadNotificationItem) => {
    openAppLink({
      kind: "thread",
      environmentId: item.environmentId,
      threadId: item.threadId,
    });
  };

  const handleResetFilters = () => {
    setSelectedStatuses([]);
    setSelectedProjectKey(null);
  };

  const handleMarkAllRead = async () => {
    if (markingAllRead || view.completedItems.length === 0) return;
    setMarkingAllRead(true);
    try {
      await Promise.allSettled(
        view.completedItems.map((item) =>
          runAtomCommand(
            appAtomRegistry,
            threadEnvironment.visit,
            {
              environmentId: item.environmentId,
              input: {
                threadId: item.threadId,
                visitedAt: unreadNotificationVisitedTimestamp(item.timestampMs),
              },
            },
            { reportFailure: false },
          ),
        ),
      );
    } finally {
      setMarkingAllRead(false);
    }
  };

  const renderRow = (item: UnreadNotificationItem) => (
    <UnreadNotificationRow
      key={item.deepLink}
      item={item}
      preview={previewsByKey.get(
        threadKey({ environmentId: item.environmentId, threadId: item.threadId }),
      )}
      showEnvironmentLabel={view.showEnvironmentLabel}
      nowMs={nowMs}
      onOpen={handleOpen}
    />
  );

  if (unread.length === 0) {
    return (
      <SettingsPage>
        <View
          layout={{
            alignItems: "center",
            gap: 8,
            paddingTop: 48,
            paddingLeft: 16,
            paddingRight: 16,
          }}
        >
          <Text fontSize={size("body")} fontWeight="semibold" color={theme.foreground}>
            {m(msg("All caught up"))}
          </Text>
          <Text
            fontSize={size("footnote")}
            color={theme.secondary}
            numberOfLines={0}
            textAlign="center"
          >
            {m(
              msg("Threads that finish, fail, or need your input appear here until you read them."),
            )}
          </Text>
        </View>
      </SettingsPage>
    );
  }

  return (
    <SettingsPage>
      <View layout={{ gap: 8 }}>
        <ScrollView layout={{ flex: undefined, flexDirection: "row", height: 34 }}>
          <ScrollViewContent layout={{ flexDirection: "row", gap: 8 }}>
            <FilterChip
              label={m(msg({ context: "unread notifications status filter" })`All`)}
              count={view.allStatusCount}
              selected={selectedStatuses.length === 0}
              onPress={() => setSelectedStatuses([])}
            />
            {view.statusChips.map((chip) => (
              <FilterChip
                key={chip.key}
                label={unreadNotificationStatusFilterLabel(chip.key, m)}
                count={chip.count}
                selected={chip.active}
                onPress={() =>
                  setSelectedStatuses((previous) =>
                    toggleUnreadNotificationStatusFilter(previous, chip.key),
                  )
                }
              />
            ))}
            {view.hasActiveFilter ? (
              <FilterChip
                label={m(msg({ context: "verb, clear active filters" })`Reset`)}
                selected={false}
                onPress={handleResetFilters}
              />
            ) : null}
          </ScrollViewContent>
        </ScrollView>

        {view.hasProjectFilter ? (
          <ScrollView layout={{ flex: undefined, flexDirection: "row", height: 34 }}>
            <ScrollViewContent layout={{ flexDirection: "row", gap: 8 }}>
              <FilterChip
                label={m(
                  msg({ context: "project filter option showing all projects" })`All projects`,
                )}
                selected={view.activeProjectKey === null}
                onPress={() => setSelectedProjectKey(null)}
              />
              {view.projectChips.map((project) => (
                <FilterChip
                  key={project.key}
                  label={project.title}
                  count={project.count}
                  selected={project.active}
                  onPress={() =>
                    setSelectedProjectKey((previous) =>
                      previous === project.key ? null : project.key,
                    )
                  }
                />
              ))}
            </ScrollViewContent>
          </ScrollView>
        ) : null}
      </View>

      {view.filteredItems.length === 0 ? (
        <View layout={{ gap: 16, paddingTop: 24 }}>
          <View layout={{ alignItems: "center", gap: 6, paddingLeft: 16, paddingRight: 16 }}>
            <Text fontSize={size("body")} fontWeight="semibold" color={theme.foreground}>
              {m(msg("No notifications match these filters"))}
            </Text>
          </View>
          <GroupedSection>
            <ActionRow
              icon="arrow.counterclockwise"
              title={m(msg("Reset filters"))}
              onPress={handleResetFilters}
            />
          </GroupedSection>
        </View>
      ) : null}

      {view.attentionItems.length > 0 ? (
        <GroupedSection title={m(msg("Needs attention"))} separated>
          {view.attentionItems.map(renderRow)}
        </GroupedSection>
      ) : null}

      {view.completedItems.length > 0 ? (
        <GroupedSection title={m(msg("Completed & failed"))} separated>
          {view.completedItems.map(renderRow)}
        </GroupedSection>
      ) : null}

      {view.completedItems.length > 0 ? (
        <GroupedSection>
          <ActionRow
            icon="checkmark.circle"
            title={
              view.hasActiveFilter
                ? m(msg`Mark ${{ count: view.completedItems.length }} shown read`)
                : m(msg("Mark all read"))
            }
            busy={markingAllRead}
            onPress={() => void handleMarkAllRead()}
          />
        </GroupedSection>
      ) : null}
    </SettingsPage>
  );
}
