import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import {
  addAppQuickActionSlot,
  MAX_MOBILE_QUICK_ACTIONS,
  moveAppQuickActionSlot,
  quickActionEntryKey,
  removeAppQuickActionSlot,
  resolveEditableQuickActions,
  type EditableQuickActionEntry,
} from "@t3tools/client-runtime/captain-quick-actions";
import { OPTIONAL_NAVIGATION_ENTRIES } from "@t3tools/client-runtime/navigation-entries";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { AppQuickActionBuiltinId, AppQuickActionSlot } from "@t3tools/contracts/settings";
import { stampAppQuickActionsUpdatedAt } from "@t3tools/shared/serverSettings";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useRef, useState } from "react";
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
  configuredAppQuickActionsStateAtom,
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

function quickActionSettingsIcon(entry: EditableQuickActionEntry): AppSymbolName {
  if (entry.kind === "unresolved-captain") return "square.stack.3d.up";
  const symbol = entry.kind === "builtin" ? entry.sfSymbol : entry.captain.sfSymbol;
  const known = QUICK_ACTION_SETTINGS_SYMBOLS[symbol];
  if (known !== undefined) return known;
  return entry.kind === "captain" && entry.captain.captainKind === "chief"
    ? "star"
    : "square.stack.3d.up";
}

function isHiddenBeyondMobileSlots(entry: EditableQuickActionEntry): boolean {
  return (
    entry.kind === "builtin" && (entry.id === "recents" || entry.id === "unread-notifications")
  );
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
  const configuredState = useAtomValue(configuredAppQuickActionsStateAtom);
  const configuredSlots = configuredState.slots;
  const connectedEnvironmentIds = useAtomValue(connectedEnvironmentIdsAtom);
  const persistServerSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save app quick actions",
    reportFailure: false,
  });
  const [quickActionsError, setQuickActionsError] = useState<string | null>(null);
  const quickActionsSaveGenerationRef = useRef(0);
  const writableEnvironmentIds = connectedEnvironmentIds.filter((environmentId) =>
    readEnvironmentScope(environmentId, AuthSettingsWriteScope),
  );
  const canEditQuickActions = writableEnvironmentIds.length > 0;
  const { isCustom, activeEntries, availableEntries } = resolveEditableQuickActions({
    captains,
    configuredSlots,
  });

  const saveQuickActions = (nextSlots: ReadonlyArray<AppQuickActionSlot>) => {
    setQuickActionsError(null);
    const generation = ++quickActionsSaveGenerationRef.current;
    const nextUpdatedAt = stampAppQuickActionsUpdatedAt(configuredState.updatedAt);
    const patch = {
      appQuickActions: [...nextSlots],
      appQuickActionsUpdatedAt: nextUpdatedAt,
    };
    void Promise.all(
      writableEnvironmentIds.map((environmentId) =>
        persistServerSettings({ environmentId, input: { patch } }).then(
          (result) => ({ environmentId, result }),
          (error: unknown) => ({ environmentId, error }),
        ),
      ),
    ).then((outcomes) => {
      if (generation !== quickActionsSaveGenerationRef.current) return;
      let firstFailure: string | null = null;
      let droppedByOlderServer = false;
      let savedAny = false;
      for (const outcome of outcomes) {
        if ("error" in outcome) {
          if (firstFailure === null) {
            firstFailure =
              outcome.error instanceof Error
                ? outcome.error.message
                : gt`Could not save quick actions.`;
          }
          continue;
        }
        const { result } = outcome;
        if (result._tag !== "Success") {
          const error = squashAtomCommandFailure(result);
          if (firstFailure === null) {
            firstFailure =
              error instanceof Error ? error.message : gt`Could not save quick actions.`;
          }
          continue;
        }
        if (result.value.appQuickActionsUpdatedAt < nextUpdatedAt) {
          droppedByOlderServer = true;
          continue;
        }
        savedAny = true;
      }
      if (firstFailure !== null) {
        setQuickActionsError(firstFailure);
      } else if (droppedByOlderServer && !savedAny) {
        setQuickActionsError(
          gt`Connected server does not support custom quick actions yet. Update the server and try again.`,
        );
      } else if (droppedByOlderServer) {
        setQuickActionsError(
          gt`Saved on updated servers. Older connected servers ignore custom quick actions until updated.`,
        );
      }
    });
  };

  const entryLabel = (entry: EditableQuickActionEntry) =>
    entry.kind === "builtin"
      ? m(BUILTIN_QUICK_ACTION_LABELS[entry.id])
      : entry.kind === "unresolved-captain"
        ? gt`Captain`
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
            const slotStatus =
              index === 0
                ? gt`Slot ${{ position: index + 1 }} · closest to icon`
                : index < MAX_MOBILE_QUICK_ACTIONS
                  ? gt`Slot ${{ position: index + 1 }}`
                  : isHiddenBeyondMobileSlots(entry)
                    ? gt`Not shown on mobile`
                    : gt`Desktop Dock only`;
            const subtitle =
              entry.kind === "unresolved-captain"
                ? gt`${{ status: gt`Offline or unavailable` }} · ${{ slot: slotStatus }}`
                : slotStatus;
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
                  disabled={!canEditQuickActions || activeEntries.length <= 1}
                  onPress={() =>
                    saveQuickActions(removeAppQuickActionSlot(configuredSlots, captains, index))
                  }
                />
              </View>
            );
          })}
        </SettingsSection>
        {quickActionsError !== null ? (
          <Text accessibilityRole="alert" className="px-2 text-sm text-danger-foreground">
            {quickActionsError}
          </Text>
        ) : null}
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
