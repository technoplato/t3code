import * as Haptics from "expo-haptics";
import { T, useGT } from "gt-react-native";
import { Pressable, View, type GestureResponderEvent } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { HoverEffect } from "../../components/ui/HoverEffect";
import { IS_RUNNING_ON_VISION } from "../../native/vision";

export interface ToolCallExpansionQuickActionsProps {
  readonly currentlyExpanded: boolean;
  readonly globalExpandToolCallsByDefault?: boolean | undefined;
  readonly onSetThreadToolCallsExpanded?: ((expanded: boolean) => void) | undefined;
  readonly onSetGlobalToolCallsExpanded?: ((expanded: boolean) => void) | undefined;
}

export function ToolCallExpansionQuickActions(props: ToolCallExpansionQuickActionsProps) {
  const gt = useGT();
  const {
    currentlyExpanded,
    globalExpandToolCallsByDefault,
    onSetThreadToolCallsExpanded,
    onSetGlobalToolCallsExpanded,
  } = props;

  if (!onSetThreadToolCallsExpanded || !onSetGlobalToolCallsExpanded) {
    return null;
  }

  const targetExpanded = !currentlyExpanded;
  const showGlobalAction = globalExpandToolCallsByDefault !== targetExpanded;
  const threadActionLabel = targetExpanded
    ? gt("Expand tool calls in this thread by default")
    : gt("Collapse tool calls in this thread by default");
  const globalActionLabel = targetExpanded
    ? gt("Expand tool calls globally by default")
    : gt("Collapse tool calls globally by default");
  const iconName = targetExpanded
    ? "arrow.up.left.and.arrow.down.right"
    : "arrow.down.right.and.arrow.up.left";

  const handleThreadPress = (event: GestureResponderEvent) => {
    event.stopPropagation();
    void Haptics.selectionAsync();
    onSetThreadToolCallsExpanded(targetExpanded);
  };

  const handleGlobalPress = (event: GestureResponderEvent) => {
    event.stopPropagation();
    void Haptics.selectionAsync();
    onSetGlobalToolCallsExpanded(targetExpanded);
  };

  return (
    <View className="shrink-0 flex-row items-center overflow-hidden rounded-md border border-border/70 bg-card/80">
      {showGlobalAction ? (
        <>
          <View
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            className="h-6 flex-row items-center gap-1 px-1.5"
          >
            <SymbolView
              name={iconName}
              size={10}
              tintColorClassName="accent-foreground-muted"
              type="monochrome"
            />
            <Text className="text-3xs font-t3-medium text-foreground-muted">
              {targetExpanded ? (
                <T context="tool call quick action prefix">Expand</T>
              ) : (
                <T context="tool call quick action prefix">Collapse</T>
              )}
            </Text>
          </View>
          <View className="h-3 w-px bg-border/70" />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={threadActionLabel}
            hitSlop={IS_RUNNING_ON_VISION ? 8 : 4}
            onPress={handleThreadPress}
            className={
              IS_RUNNING_ON_VISION
                ? "h-10 justify-center px-3 active:bg-subtle"
                : "h-6 justify-center px-1.5 active:bg-subtle"
            }
          >
            <HoverEffect shape="rect" cornerRadius={6} />
            <Text className="text-3xs font-t3-medium text-foreground-secondary">
              <T context="tool call quick action scope">Thread</T>
            </Text>
          </Pressable>
          <View className="h-3 w-px bg-border/70" />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={globalActionLabel}
            hitSlop={IS_RUNNING_ON_VISION ? 8 : 4}
            onPress={handleGlobalPress}
            className={
              IS_RUNNING_ON_VISION
                ? "h-10 justify-center px-3 active:bg-subtle"
                : "h-6 justify-center px-1.5 active:bg-subtle"
            }
          >
            <HoverEffect shape="rect" cornerRadius={6} />
            <Text className="text-3xs font-t3-medium text-foreground-secondary">
              <T context="tool call quick action scope">Global</T>
            </Text>
          </Pressable>
        </>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={threadActionLabel}
          hitSlop={IS_RUNNING_ON_VISION ? 8 : 4}
          onPress={handleThreadPress}
          className={
            IS_RUNNING_ON_VISION
              ? "h-10 flex-row items-center gap-1.5 px-3 active:bg-subtle"
              : "h-6 flex-row items-center gap-1 px-2 active:bg-subtle"
          }
        >
          <HoverEffect shape="rect" cornerRadius={6} />
          <SymbolView
            name={iconName}
            size={10}
            tintColorClassName="accent-foreground-muted"
            type="monochrome"
          />
          <Text className="text-3xs font-t3-medium text-foreground-secondary">
            {targetExpanded ? <T>Expand in thread</T> : <T>Collapse in thread</T>}
          </Text>
        </Pressable>
      )}
    </View>
  );
}
