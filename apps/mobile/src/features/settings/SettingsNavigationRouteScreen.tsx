import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import {
  addAppQuickActionSlot,
  MAX_MOBILE_QUICK_ACTIONS,
  moveAppQuickActionSlot,
  quickActionEntryKey,
  removeAppQuickActionSlot,
  resolveEditableQuickActions,
  type ResolvedMobileQuickActionEntry,
} from "@t3tools/client-runtime/captain-quick-actions";
import { OPTIONAL_NAVIGATION_ENTRIES } from "@t3tools/client-runtime/navigation-entries";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { AppQuickActionBuiltinId, AppQuickActionSlot } from "@t3tools/contracts/settings";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  moveNavigationTab,
  navigationCustomizationAvailable,
  toggleNavigationTabVisibility,
  resolveHiddenNavigationTabs,
} from "../layout/workspace/navigation-tab-order";
import { AppText as Text } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  NAVIGATION_TAB_ICONS,
  WORKSPACE_TAB_LABELS,
  useNavigationTabOrder,
  useEnabledNavigationTabs,
} from "../layout/workspace/navigation-tabs";
import {
  captainQuickActionsAtom,
  configuredAppQuickActionsAtom,
} from "../shortcuts/captainQuickActions";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { resolveWorkspaceTabOrder } from "../layout/workspace/workspace-tabs-state";

const BUILTIN_QUICK_ACTION_LABELS: Readonly<Record<AppQuickActionBuiltinId, string | Msg>> = {
  "new-task": msg("New chat"),
  usage: msg("Show quota"),
  recents: msg("Show recents"),
  "unread-notifications": msg("Unread notifications"),
};

const QUICK_ACTION_SETTINGS_SYMBOLS: Partial<Record<string, AppSymbolName>> = {
  "square.and.pencil": "square.and.pencil",
  "chart.bar.xaxis": "chart.bar.xaxis",
  "clock.arrow.circlepath": "clock.arrow.circlepath",
  "bell.badge": "bell.badge",
  terminal: "terminal",
  "bolt.circle": "bolt.circle",
  cube: "cube",
  "square.stack.3d.up": "square.stack.3d.up",
  folder: "folder",
  gearshape: "gearshape",
  globe: "globe",
  iphone: "iphone",
  mic: "mic",
  "doc.text": "doc.text",
  brain: "brain",
  cloud: "cloud",
  internaldrive: "internaldrive",
  "server.rack": "server.rack",
  "wrench.and.screwdriver": "wrench.and.screwdriver",
  paintbrush: "paintbrush",
  camera: "camera",
  headphones: "headphones",
  "person.2": "person.2",
  "envelope.badge": "envelope.badge",
  target: "target",
  star: "star",
};

function quickActionSettingsIcon(entry: ResolvedMobileQuickActionEntry): AppSymbolName {
  const symbol = entry.kind === "builtin" ? entry.sfSymbol : entry.captain.sfSymbol;
  const known = QUICK_ACTION_SETTINGS_SYMBOLS[symbol];
  if (known !== undefined) return known;
  return entry.kind === "captain" && entry.captain.captainKind === "chief"
    ? "star"
    : "square.stack.3d.up";
}

export function SettingsNavigationRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const order = useNavigationTabOrder();
  const { layout } = useAdaptiveWorkspaceLayout();
  const capacity = Platform.OS === "android" && layout.usesSplitView ? 5 : 4;
  const enabled = useEnabledNavigationTabs();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const hidden = resolveHiddenNavigationTabs(
    AsyncResult.isSuccess(preferences) ? preferences.value.hiddenNavigationTabs : undefined,
  );
  const customizable = navigationCustomizationAvailable();
  const ready = AsyncResult.isSuccess(preferences) && !preferences.waiting;
  const save = useAtomCommand(saveMobilePreferences);

  const captains = useAtomValue(captainQuickActionsAtom);
  const configuredSlots = useAtomValue(configuredAppQuickActionsAtom);
  const connectedEnvironmentIds = useAtomValue(connectedEnvironmentIdsAtom);
  const persistServerSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const writableEnvironmentIds = connectedEnvironmentIds.filter((environmentId) =>
    readEnvironmentScope(environmentId, AuthSettingsWriteScope),
  );
  const canEditQuickActions = writableEnvironmentIds.length > 0;
  const { isCustom, activeEntries, availableEntries } = resolveEditableQuickActions({
    captains,
    configuredSlots,
  });

  const saveQuickActions = (nextSlots: ReadonlyArray<AppQuickActionSlot>) => {
    const patch = { appQuickActions: [...nextSlots] };
    for (const environmentId of writableEnvironmentIds) {
      void persistServerSettings({ environmentId, input: { patch } });
    }
  };

  const entryLabel = (entry: ResolvedMobileQuickActionEntry) =>
    entry.kind === "builtin"
      ? m(BUILTIN_QUICK_ACTION_LABELS[entry.id])
      : entry.captain.title.trim() || gt`Captain`;

  return (
    <SettingsScreen title={gt`Navigation tabs`}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        <Text className="px-2 text-sm text-foreground-muted">
          {customizable
            ? gt`Phones show the first four enabled sections; Android tablet rails show all enabled sections. Remaining sections appear at the top of Settings. Hidden sections appear only here. Settings always stays last. Saved on this device.`
            : gt`Choose which links appear in navigation. Settings always stays visible. Saved on this device.`}
        </Text>
        <SettingsSection title={customizable ? gt`Tab order` : gt`Navigation entries`}>
          {order
            .filter(
              (tab) => customizable || OPTIONAL_NAVIGATION_ENTRIES.some((entry) => entry === tab),
            )
            .map((tab, index) => (
              <View key={tab} className="flex-row items-center gap-3 px-4 py-3">
                <SymbolView
                  name={NAVIGATION_TAB_ICONS[tab]}
                  size={22}
                  tintColorClassName="accent-icon"
                />
                <View className="flex-1">
                  <Text>{m(WORKSPACE_TAB_LABELS[tab])}</Text>
                  <Text className="text-xs text-foreground-muted">
                    {hidden.includes(tab)
                      ? gt({ context: "navigation tab visibility status" })`Hidden`
                      : !customizable
                        ? gt`Enabled`
                        : enabled.indexOf(tab) >= 0 && enabled.indexOf(tab) < capacity
                          ? gt`Tab ${{ position: enabled.indexOf(tab) + 1 }}`
                          : gt`In Settings`}
                  </Text>
                </View>
                <IconButton
                  icon={hidden.includes(tab) ? "eye.slash" : "eye"}
                  accessibilityLabel={
                    hidden.includes(tab)
                      ? gt`Show ${{ tab: m(WORKSPACE_TAB_LABELS[tab]) }}`
                      : gt`Hide ${{ tab: m(WORKSPACE_TAB_LABELS[tab]) }}`
                  }
                  disabled={!ready}
                  onPress={() => {
                    void save({
                      transform: (current) => ({
                        hiddenNavigationTabs: toggleNavigationTabVisibility(
                          current.hiddenNavigationTabs,
                          tab,
                        ),
                      }),
                    });
                  }}
                />
                {customizable ? (
                  <>
                    <IconButton
                      icon="arrow.up"
                      accessibilityLabel={gt`Move ${{ tab: m(WORKSPACE_TAB_LABELS[tab]) }} up`}
                      disabled={!ready || index === 0}
                      onPress={() => {
                        void save({
                          transform: (current) => ({
                            navigationTabOrder: moveNavigationTab(
                              resolveWorkspaceTabOrder(current.navigationTabOrder),
                              tab,
                              index - 1,
                            ),
                          }),
                        });
                      }}
                    />
                    <IconButton
                      icon="arrow.down"
                      accessibilityLabel={gt`Move ${{ tab: m(WORKSPACE_TAB_LABELS[tab]) }} down`}
                      disabled={!ready || index === order.length - 1}
                      onPress={() => {
                        void save({
                          transform: (current) => ({
                            navigationTabOrder: moveNavigationTab(
                              resolveWorkspaceTabOrder(current.navigationTabOrder),
                              tab,
                              index + 1,
                            ),
                          }),
                        });
                      }}
                    />
                  </>
                ) : null}
              </View>
            ))}
        </SettingsSection>
        <Button
          label={gt`Reset tabs`}
          tone="text"
          disabled={!ready}
          onPress={() => {
            void save({ navigationTabOrder: [], hiddenNavigationTabs: [] });
          }}
        />
        <Text className="px-2 pt-2 text-sm text-foreground-muted">
          {gt`Choose which captains and shortcuts appear when long-pressing the app icon. Mobile shows the first 4 slots, with slot 1 closest to the icon. Synced across connected devices.`}
        </Text>
        <SettingsSection title={gt`App icon quick actions`}>
          {activeEntries.map((entry, index) => {
            const label = entryLabel(entry);
            const subtitle =
              index === 0
                ? gt`Slot ${{ position: index + 1 }} · closest to icon`
                : index < MAX_MOBILE_QUICK_ACTIONS
                  ? gt`Slot ${{ position: index + 1 }}`
                  : gt`Desktop Dock only`;
            return (
              <View
                key={quickActionEntryKey(entry)}
                className="flex-row items-center gap-3 px-4 py-3"
              >
                <SymbolView
                  name={quickActionSettingsIcon(entry)}
                  size={20}
                  tintColorClassName="accent-icon"
                />
                <View className="flex-1">
                  <Text numberOfLines={1}>{label}</Text>
                  <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                    {subtitle}
                  </Text>
                </View>
                <IconButton
                  icon="arrow.up"
                  accessibilityLabel={gt`Move ${{ action: label }} up`}
                  disabled={!canEditQuickActions || index === 0}
                  onPress={() =>
                    saveQuickActions(moveAppQuickActionSlot(configuredSlots, captains, index, -1))
                  }
                />
                <IconButton
                  icon="arrow.down"
                  accessibilityLabel={gt`Move ${{ action: label }} down`}
                  disabled={!canEditQuickActions || index === activeEntries.length - 1}
                  onPress={() =>
                    saveQuickActions(moveAppQuickActionSlot(configuredSlots, captains, index, 1))
                  }
                />
                <IconButton
                  icon="minus"
                  accessibilityLabel={gt`Remove ${{ action: label }}`}
                  disabled={!canEditQuickActions}
                  onPress={() =>
                    saveQuickActions(removeAppQuickActionSlot(configuredSlots, captains, index))
                  }
                />
              </View>
            );
          })}
        </SettingsSection>
        {availableEntries.length > 0 ? (
          <SettingsSection title={gt`Available shortcuts`}>
            {availableEntries.map((entry) => {
              const label = entryLabel(entry);
              const detail =
                entry.kind === "captain" && entry.captain.subtitle
                  ? entry.captain.subtitle
                  : undefined;
              return (
                <View
                  key={quickActionEntryKey(entry)}
                  className="flex-row items-center gap-3 px-4 py-3"
                >
                  <SymbolView
                    name={quickActionSettingsIcon(entry)}
                    size={20}
                    tintColorClassName="accent-icon"
                  />
                  <View className="flex-1">
                    <Text numberOfLines={1}>{label}</Text>
                    {detail ? (
                      <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                        {detail}
                      </Text>
                    ) : null}
                  </View>
                  <IconButton
                    icon="plus"
                    accessibilityLabel={gt`Add ${{ action: label }}`}
                    disabled={!canEditQuickActions}
                    onPress={() =>
                      saveQuickActions(addAppQuickActionSlot(configuredSlots, captains, entry))
                    }
                  />
                </View>
              );
            })}
          </SettingsSection>
        ) : null}
        {isCustom ? (
          <Button
            label={gt`Reset quick actions`}
            tone="text"
            disabled={!canEditQuickActions}
            onPress={() => saveQuickActions([])}
          />
        ) : null}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
