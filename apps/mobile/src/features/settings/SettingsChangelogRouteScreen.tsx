import { CUSTOM_CHANGELOG, type ChangelogChangeKind } from "@t3tools/shared/customChangelog";
import { type Msg, msg, useGT, useMessages } from "gt-react-native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

const CHANGE_KIND_LABELS: Record<ChangelogChangeKind, string | Msg> = {
  added: msg({ context: "changelog badge" })`Added`,
  improved: msg({ context: "changelog badge" })`Improved`,
  fixed: msg({ context: "changelog badge" })`Fixed`,
};

const CHANGE_KIND_BADGE_CLASSES: Record<ChangelogChangeKind, string> = {
  added: "bg-success/15",
  improved: "bg-primary/15",
  fixed: "bg-warning/15",
};

const CHANGE_KIND_TEXT_CLASSES: Record<ChangelogChangeKind, string> = {
  added: "text-success",
  improved: "text-primary-text",
  fixed: "text-warning",
};

export function SettingsChangelogRouteScreen() {
  const gt = useGT();
  const messages = useMessages();
  const insets = useSafeAreaInsets();

  return (
    <SettingsScreen title={gt`Changelog`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {CUSTOM_CHANGELOG.map((release) => (
          <SettingsSection key={release.id} title={`${release.date} · ${release.title}`}>
            <View className="gap-3 p-4">
              {release.changes.map((change) => (
                <View
                  key={`${release.id}:${change.kind}:${change.summary}`}
                  className="flex-row items-start gap-2.5"
                >
                  <View
                    className={cn(
                      "mt-0.5 rounded-md px-1.5 py-0.5",
                      CHANGE_KIND_BADGE_CLASSES[change.kind],
                    )}
                  >
                    <Text
                      className={cn(
                        "font-t3-semibold text-xs",
                        CHANGE_KIND_TEXT_CLASSES[change.kind],
                      )}
                    >
                      {messages(CHANGE_KIND_LABELS[change.kind])}
                    </Text>
                  </View>
                  <Text className="flex-1 text-base leading-snug text-foreground">
                    {change.summary}
                  </Text>
                </View>
              ))}
            </View>
          </SettingsSection>
        ))}
      </ScrollView>
    </SettingsScreen>
  );
}
