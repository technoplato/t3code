import { msg, T, useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import {
  resolveGlobalThinkingVisibility,
  resolveToolCallDisplay,
} from "@t3tools/client-runtime/work-log/thinking-visibility";
import type {
  ThinkingVisibility,
  ToolCallVisibility,
  WorkLogScrollHeight,
} from "@t3tools/contracts/settings";
import { AsyncResult } from "effect/reactivity";
import { View } from "react-native";

import { AppText as Text } from "../../../../components/ui/AppText";
import { ListChoiceRow } from "../../../../components/ui/ListChoiceRow";
import {
  EXPAND_INLINE_ASSETS_BY_DEFAULT,
  EXPAND_THINKING_BY_DEFAULT,
} from "../../../../persistence/mobile-preferences";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../../state/preferences";
import { markMobileGlobalInlineAssetsChange } from "../../../../state/thread-inline-assets";
import { markMobileGlobalThinkingChange } from "../../../../state/thread-thinking";
import { markMobileGlobalToolCallsChange } from "../../../../state/thread-tool-calls";
import { useAtomCommand } from "../../../../state/use-atom-command";
import { SettingsSection } from "../../components/SettingsSection";
import { SettingsSwitchRow } from "../../components/SettingsSwitchRow";

const TOOL_CALL_VISIBILITY_OPTIONS: ReadonlyArray<{
  readonly value: ToolCallVisibility;
  readonly label: string;
}> = [
  { value: "showAll", label: msg("Show all") },
  { value: "hideSuccessful", label: msg("Hide successful") },
  { value: "hideAll", label: msg("Hide all") },
  { value: "zen", label: msg("Zen", { $context: "tool call visibility: only final answers" }) },
];

const THINKING_VISIBILITY_OPTIONS: ReadonlyArray<{
  readonly value: ThinkingVisibility;
  readonly label: string;
}> = [
  { value: "expanded", label: msg("Expanded", { $context: "thinking visibility state" }) },
  { value: "collapsed", label: msg("Collapsed", { $context: "thinking visibility state" }) },
  { value: "hidden", label: msg("Hidden", { $context: "thinking visibility state" }) },
];

const WORK_LOG_SCROLL_HEIGHT_OPTIONS: ReadonlyArray<{
  readonly value: WorkLogScrollHeight;
  readonly label: string;
}> = [
  { value: "default", label: msg("Default") },
  { value: "tall", label: msg("Tall") },
  { value: "full", label: msg("Full (no scroll box)") },
];

export function ToolCallsAppearanceSection() {
  const gt = useGT();
  const m = useMessages();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const loaded = AsyncResult.isSuccess(preferences);
  const selected = loaded ? (preferences.value.toolCallVisibility ?? "showAll") : null;
  const thinkingVisibility = loaded
    ? resolveGlobalThinkingVisibility({
        thinkingVisibility: preferences.value.thinkingVisibility,
        toolCallVisibility: preferences.value.toolCallVisibility,
        expandThinkingByDefault: preferences.value.expandThinkingByDefault,
        defaultExpanded: EXPAND_THINKING_BY_DEFAULT,
      })
    : null;
  const expandToolCallsByDefault = loaded
    ? (preferences.value.expandToolCallsByDefault ?? false)
    : false;
  const expandInlineAssetsByDefault = loaded
    ? (preferences.value.expandInlineAssetsByDefault ?? EXPAND_INLINE_ASSETS_BY_DEFAULT)
    : EXPAND_INLINE_ASSETS_BY_DEFAULT;
  const toolCallDisplay = resolveToolCallDisplay(selected ?? "showAll", expandToolCallsByDefault);
  const toolCallsHidden = loaded && toolCallDisplay._tag !== "visible";
  const workLogScrollHeight = loaded ? (preferences.value.workLogScrollHeight ?? "default") : null;

  return (
    <View className="gap-4">
      <View className="gap-2">
        <SettingsSection title={gt("Tool calls in chat")}>
          {TOOL_CALL_VISIBILITY_OPTIONS.map((option, index) => (
            <ListChoiceRow
              key={option.value}
              label={m(option.label)}
              selected={selected === option.value}
              separated={index > 0}
              disabled={selected === null}
              onPress={() => {
                void savePreferences({ toolCallVisibility: option.value });
              }}
            />
          ))}
        </SettingsSection>
        <Text className="px-2 text-sm text-foreground-muted">
          <T>
            Hide the commands, edits, and searches agents run. Hide successful keeps failures. Zen
            shows only final answers. Approvals, questions, and errors always show.
          </T>
        </Text>
      </View>

      <View className="gap-2">
        <SettingsSection title={gt("Thinking in chat")}>
          {THINKING_VISIBILITY_OPTIONS.map((option, index) => (
            <ListChoiceRow
              key={option.value}
              label={m(option.label)}
              selected={thinkingVisibility === option.value}
              separated={index > 0}
              disabled={thinkingVisibility === null}
              onPress={() => {
                markMobileGlobalThinkingChange();
                void savePreferences({
                  thinkingVisibility: option.value,
                  expandThinkingByDefault: option.value === "expanded",
                });
              }}
            />
          ))}
        </SettingsSection>
        <Text className="px-2 text-sm text-foreground-muted">
          <T>
            Hide thinking traces, show collapsed one-line previews, or open them automatically. Can
            also be overridden per thread from the title menu.
          </T>
        </Text>
      </View>

      <View className="gap-2">
        <SettingsSection title={gt("Default expansion")}>
          <SettingsSwitchRow
            label={gt("Expand tool calls by default")}
            subtitle={
              toolCallsHidden
                ? gt("Tool calls are currently hidden by Tool calls in chat")
                : gt(
                    "Open tool call groups, each tool call and subagent group, and completed turn summaries automatically",
                  )
            }
            value={toolCallDisplay._tag === "visible" && toolCallDisplay.expandByDefault}
            disabled={!loaded || toolCallsHidden}
            onValueChange={(value) => {
              markMobileGlobalToolCallsChange();
              void savePreferences({ expandToolCallsByDefault: value });
            }}
          />
          <SettingsSwitchRow
            label={gt("Show inline preview thumbnails by default")}
            subtitle={gt(
              "Show compact thumbnail previews for linked images, GIFs, PDF first pages, and Markdown documents beneath messages",
            )}
            value={expandInlineAssetsByDefault}
            disabled={!loaded}
            onValueChange={(value) => {
              markMobileGlobalInlineAssetsChange();
              void savePreferences({ expandInlineAssetsByDefault: value });
            }}
          />
        </SettingsSection>
      </View>

      <View className="gap-2">
        <SettingsSection title={gt("Activity scroll box height")}>
          {WORK_LOG_SCROLL_HEIGHT_OPTIONS.map((option, index) => (
            <ListChoiceRow
              key={option.value}
              label={m(option.label)}
              selected={workLogScrollHeight === option.value}
              separated={index > 0}
              disabled={workLogScrollHeight === null}
              onPress={() => {
                void savePreferences({ workLogScrollHeight: option.value });
              }}
            />
          ))}
        </SettingsSection>
        <Text className="px-2 text-sm text-foreground-muted">
          <T>
            Control how tall expanded thinking and tool call scroll boxes grow. Choose Full to read
            thinking and tool activity inline without an inner scroll box.
          </T>
        </Text>
      </View>
    </View>
  );
}
