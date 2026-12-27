import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  UnreadNotificationItem,
  UnreadNotificationKind,
} from "@t3tools/client-runtime/state/unread-notifications";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { threadEnvironment } from "../../state/threads.ts";
import { useUnreadNotifications } from "../../state/unreadNotifications.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { useTextRoles } from "../../ui/typography.ts";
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

function kindLabel(kind: UnreadNotificationKind, resolve: MessageResolver): string {
  switch (kind) {
    case "approval":
      return resolve(msg("Approval needed"));
    case "input":
      return resolve(msg("Input needed"));
    case "plan":
      return resolve(msg("Plan ready"));
    case "failure":
      return resolve(msg("Thread failed"));
    case "completion":
      return resolve(msg("Thread completed"));
  }
}

function visitedTimestampFor(itemTimestampMs: number): string {
  return new Date(Math.max(Date.now(), itemTimestampMs)).toISOString();
}

export function UnreadNotificationsScreen() {
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();
  const nowMs = useNowMinuteMs();
  const unread = useUnreadNotifications();
  const [markingAllRead, setMarkingAllRead] = useState(false);

  const distinctEnvironments = new Set(unread.map((item) => item.environmentId)).size;
  const showEnvironmentLabel = distinctEnvironments > 1;
  const attentionItems = unread.filter((item) => !item.canMarkRead);
  const completedItems = unread.filter((item) => item.canMarkRead);

  const iconColor = (kind: UnreadNotificationKind) => {
    switch (kind) {
      case "approval":
      case "plan":
        return theme.warning;
      case "input":
        return theme.input;
      case "failure":
        return theme.danger;
      case "completion":
        return theme.done;
    }
  };

  const handleOpen = (item: UnreadNotificationItem) => {
    openAppLink({
      kind: "thread",
      environmentId: item.environmentId,
      threadId: item.threadId,
    });
  };

  const handleMarkAllRead = async () => {
    if (markingAllRead || completedItems.length === 0) return;
    setMarkingAllRead(true);
    try {
      await Promise.allSettled(
        completedItems.map((item) =>
          runAtomCommand(
            appAtomRegistry,
            threadEnvironment.visit,
            {
              environmentId: item.environmentId,
              input: {
                threadId: item.threadId,
                visitedAt: visitedTimestampFor(item.timestampMs),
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

  const renderRow = (item: UnreadNotificationItem) => {
    const title = item.title.length > 0 ? item.title : m(msg("Untitled thread"));
    const metadataParts = [
      kindLabel(item.kind, m),
      ...(item.projectTitle ? [item.projectTitle] : []),
      ...(showEnvironmentLabel && item.environmentLabel ? [item.environmentLabel] : []),
    ];
    const subtitleParts = [...(item.preview ? [item.preview] : []), metadataParts.join(" · ")];
    return (
      <GroupedRow
        key={item.deepLink}
        icon={kindIcon(item.kind)}
        iconColor={iconColor(item.kind)}
        title={title}
        subtitle={subtitleParts.join("\n")}
        subtitleLines={3}
        detail={formatCompactRelativeTime(new Date(item.timestampMs).toISOString(), m, nowMs)}
        chevron
        onPress={() => handleOpen(item)}
      />
    );
  };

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
      {attentionItems.length > 0 ? (
        <GroupedSection title={m(msg("Needs attention"))}>
          {attentionItems.map(renderRow)}
        </GroupedSection>
      ) : null}

      {completedItems.length > 0 ? (
        <GroupedSection title={m(msg("Completed & failed"))}>
          {completedItems.map(renderRow)}
        </GroupedSection>
      ) : null}

      {completedItems.length > 0 ? (
        <GroupedSection>
          <ActionRow
            icon="checkmark.circle"
            title={m(msg("Mark all read"))}
            busy={markingAllRead}
            onPress={() => void handleMarkAllRead()}
          />
        </GroupedSection>
      ) : null}
    </SettingsPage>
  );
}
