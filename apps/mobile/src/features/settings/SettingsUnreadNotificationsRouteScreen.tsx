import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { clearAppleThreadNotifications } from "../agent-awareness/applePushNative";
import { useUnreadNotifications } from "../agent-awareness/unreadNotifications";
import type {
  UnreadNotificationItem,
  UnreadNotificationKind,
} from "../agent-awareness/unreadNotifications.logic";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

function currentVisitedTimestamp(): string {
  return new Date().toISOString();
}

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

function kindLabel(kind: UnreadNotificationKind, gt: ReturnType<typeof useGT>): string {
  switch (kind) {
    case "approval":
      return gt("Approval needed");
    case "input":
      return gt("Input needed");
    case "plan":
      return gt("Plan ready");
    case "failure":
      return gt("Thread failed");
    case "completion":
      return gt("Thread completed");
  }
}

function UnreadNotificationRow(props: {
  readonly item: UnreadNotificationItem;
  readonly showEnvironmentLabel: boolean;
  readonly onOpen: (item: UnreadNotificationItem) => void;
}) {
  const gt = useGT();
  const { item } = props;
  const title = item.title.length > 0 ? item.title : gt("Untitled thread");
  const statusText = kindLabel(item.kind, gt);
  const metadataParts = [
    statusText,
    ...(item.projectTitle ? [item.projectTitle] : []),
    ...(props.showEnvironmentLabel && item.environmentLabel ? [item.environmentLabel] : []),
  ];

  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={[title, ...metadataParts].join(", ")}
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
          {item.preview ? (
            <Text numberOfLines={2} className="text-sm leading-[19px] text-foreground-secondary">
              {item.preview}
            </Text>
          ) : null}
          <Text numberOfLines={1} className="text-xs text-foreground-muted">
            {metadataParts.join(" · ")}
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
  const _messages = useMessages();
  const insets = useSafeAreaInsets();
  const unread = useUnreadNotifications();
  const selectDetail = useSelectWorkspaceDetail();
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const [markingAllRead, setMarkingAllRead] = useState(false);

  const distinctEnvironments = new Set(unread.map((item) => item.environmentId)).size;
  const showEnvironmentLabel = distinctEnvironments > 1;
  const attentionItems = unread.filter((item) => !item.canMarkRead);
  const completedItems = unread.filter((item) => item.canMarkRead);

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

  const handleMarkAllRead = async () => {
    if (markingAllRead || completedItems.length === 0) return;
    setMarkingAllRead(true);
    const visitedAt = currentVisitedTimestamp();
    await Promise.allSettled(
      completedItems.map(async (item) => {
        void clearAppleThreadNotifications(item.environmentId, item.threadId);
        await visitThread({
          environmentId: item.environmentId,
          input: { threadId: item.threadId, visitedAt },
        });
      }),
    );
    setMarkingAllRead(false);
  };

  return (
    <SettingsScreen title={gt("Unread notifications")}>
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
            title={gt("All caught up")}
            detail={gt(
              "Threads that finish, fail, or need your input appear here until you read them.",
            )}
          />
        </ScrollView>
      ) : (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="gap-6 px-5 pt-4"
          contentContainerStyle={{
            paddingBottom: Math.max(insets.bottom, 18) + 18,
          }}
        >
          {attentionItems.length > 0 ? (
            <SettingsSection title={gt("Needs attention")}>
              {attentionItems.map((item) => (
                <UnreadNotificationRow
                  key={item.deepLink}
                  item={item}
                  showEnvironmentLabel={showEnvironmentLabel}
                  onOpen={handleOpenItem}
                />
              ))}
            </SettingsSection>
          ) : null}

          {completedItems.length > 0 ? (
            <SettingsSection title={gt("Completed & failed")}>
              {completedItems.map((item) => (
                <UnreadNotificationRow
                  key={item.deepLink}
                  item={item}
                  showEnvironmentLabel={showEnvironmentLabel}
                  onOpen={handleOpenItem}
                />
              ))}
            </SettingsSection>
          ) : null}

          {completedItems.length > 0 ? (
            <Button
              tone="secondary"
              fullWidth
              label={gt("Mark all read")}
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
