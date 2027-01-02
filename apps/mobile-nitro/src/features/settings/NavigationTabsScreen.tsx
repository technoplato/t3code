import { useAtomValue } from "@effect/atom-react";
import {
  addAppQuickActionSlot,
  MAX_MOBILE_QUICK_ACTIONS,
  moveAppQuickActionSlot,
  quickActionEntryKey,
  removeAppQuickActionSlot,
  resolveEditableQuickActions,
  type ResolvedMobileQuickActionEntry,
} from "@t3tools/client-runtime/captain-quick-actions";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { AppQuickActionBuiltinId, AppQuickActionSlot } from "@t3tools/contracts/settings";
import { msg, type Msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import {
  DEFAULT_NAVIGATION_TAB_CAPACITY,
  enabledNavigationTabs,
  moveNavigationTab,
  NAVIGATION_TAB_ORDER,
  NAVIGATION_TAB_SETTINGS_LABELS,
  resolveHiddenNavigationTabs,
  resolveNavigationTabOrder,
  toggleNavigationTabVisibility,
  type NavigationTab,
} from "../../navigation/navigationTabs.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { readEnvironmentScope, serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import {
  captainQuickActionsAtom,
  configuredAppQuickActionsAtom,
} from "../shortcuts/captainQuickActions.ts";
import { Note, SettingsPage } from "./controls.tsx";

export const NAVIGATION_TAB_ICONS: Readonly<Record<NavigationTab, string>> = {
  threads: "text.bubble",
  pullRequests: "arrow.triangle.branch",
  usage: "chart.bar.xaxis",
  issues: "smallcircle.filled.circle",
};

const BUILTIN_QUICK_ACTION_LABELS: Readonly<Record<AppQuickActionBuiltinId, string | Msg>> = {
  "new-task": msg("New chat"),
  usage: msg("Show quota"),
  recents: msg("Show recents"),
  "unread-notifications": msg("Unread notifications"),
};

function IconActionButton(props: {
  readonly icon: string;
  readonly accessibilityTitle?: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const disabled = props.disabled === true;
  return (
    <Pressable
      onPress={props.onPress}
      disabled={disabled}
      {...(props.accessibilityTitle !== undefined
        ? { accessibilityTitle: props.accessibilityTitle }
        : {})}
      layout={{
        width: 34,
        height: 34,
        justifyContent: "center",
        alignItems: "center",
      }}
      style={{
        background: theme.screen,
        cornerRadius: 17,
        opacity: disabled ? 0.35 : 1,
      }}
    >
      <Icon name={props.icon} size={15} color={theme.foreground} />
    </Pressable>
  );
}

export function NavigationTabsScreen() {
  const m = useMessages();
  const theme = useTheme();
  const preferences = useAtomValue(preferencesAtom);
  const order = resolveNavigationTabOrder(preferences.navigationTabOrder);
  const hidden = resolveHiddenNavigationTabs(preferences.hiddenNavigationTabs);
  const enabled = enabledNavigationTabs(
    preferences.navigationTabOrder,
    preferences.hiddenNavigationTabs,
  );
  const capacity = DEFAULT_NAVIGATION_TAB_CAPACITY;
  const isDefault =
    hidden.length === 0 && order.every((tab, index) => tab === NAVIGATION_TAB_ORDER[index]);

  const captains = useAtomValue(captainQuickActionsAtom);
  const configuredSlots = useAtomValue(configuredAppQuickActionsAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const writableEnvironmentIds = [...presentations]
    .filter(
      ([environmentId, presentation]) =>
        presentation.connection.phase === "connected" &&
        readEnvironmentScope(environmentId, AuthSettingsWriteScope),
    )
    .map(([environmentId]) => environmentId);
  const canEditQuickActions = writableEnvironmentIds.length > 0;
  const { isCustom, activeEntries, availableEntries } = resolveEditableQuickActions({
    captains,
    configuredSlots,
  });

  const saveQuickActions = (nextSlots: ReadonlyArray<AppQuickActionSlot>) => {
    const patch = { appQuickActions: [...nextSlots] };
    for (const environmentId of writableEnvironmentIds) {
      void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
        environmentId,
        input: { patch },
      }).catch(() => undefined);
    }
  };

  const entryLabel = (entry: ResolvedMobileQuickActionEntry) =>
    entry.kind === "builtin"
      ? m(BUILTIN_QUICK_ACTION_LABELS[entry.id])
      : entry.captain.title.trim() || m(msg("Captain"));

  const entryIcon = (entry: ResolvedMobileQuickActionEntry) =>
    entry.kind === "builtin" ? entry.sfSymbol : entry.captain.sfSymbol;

  return (
    <SettingsPage>
      <Note>
        {m(
          msg(
            "The bottom bar shows the first three enabled sections alongside Settings. Remaining sections appear at the top of Settings. Hidden sections appear only here. Settings always stays last. Saved on this device.",
          ),
        )}
      </Note>
      <GroupedSection title={m(msg("Tab order"))}>
        {order.map((tab, index) => {
          const isHidden = hidden.includes(tab);
          const enabledIndex = enabled.indexOf(tab);
          const status = isHidden
            ? m(msg({ context: "navigation tab visibility status" })`Hidden`)
            : enabledIndex >= 0 && enabledIndex < capacity
              ? m(msg`Tab ${{ position: enabledIndex + 1 }}`)
              : m(msg("In Settings"));
          return (
            <View
              key={tab}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
                minHeight: 56,
                paddingLeft: 18,
                paddingRight: 14,
                paddingTop: 10,
                paddingBottom: 10,
              }}
            >
              <Icon
                name={NAVIGATION_TAB_ICONS[tab]}
                size={20}
                color={isHidden ? theme.tertiary : theme.icon}
              />
              <View layout={{ flex: 1, gap: 2 }}>
                <Text
                  fontSize={16}
                  color={isHidden ? theme.secondary : theme.foreground}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {m(NAVIGATION_TAB_SETTINGS_LABELS[tab])}
                </Text>
                <Text
                  fontSize={12}
                  color={theme.secondary}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {status}
                </Text>
              </View>
              <IconActionButton
                icon={isHidden ? "eye.slash" : "eye"}
                onPress={() => {
                  void savePreferences({
                    hiddenNavigationTabs: toggleNavigationTabVisibility(
                      preferences.hiddenNavigationTabs,
                      tab,
                    ),
                  });
                }}
              />
              <IconActionButton
                icon="arrow.up"
                disabled={index === 0}
                onPress={() => {
                  void savePreferences({
                    navigationTabOrder: moveNavigationTab(order, tab, index - 1),
                  });
                }}
              />
              <IconActionButton
                icon="arrow.down"
                disabled={index === order.length - 1}
                onPress={() => {
                  void savePreferences({
                    navigationTabOrder: moveNavigationTab(order, tab, index + 1),
                  });
                }}
              />
            </View>
          );
        })}
      </GroupedSection>
      <Button
        label={m(msg("Reset tabs"))}
        tone="secondary"
        disabled={isDefault}
        onPress={() => {
          void savePreferences({ navigationTabOrder: [], hiddenNavigationTabs: [] });
        }}
      />
      <Note>
        {m(
          msg(
            "Choose which captains and shortcuts appear when long-pressing the app icon. Mobile shows the first 4 slots, with slot 1 closest to the icon. Synced across connected devices.",
          ),
        )}
      </Note>
      <GroupedSection title={m(msg("App icon quick actions"))}>
        {activeEntries.map((entry, index) => {
          const label = entryLabel(entry);
          const status =
            index === 0
              ? m(msg`Slot ${{ position: index + 1 }} · closest to icon`)
              : index < MAX_MOBILE_QUICK_ACTIONS
                ? m(msg`Slot ${{ position: index + 1 }}`)
                : m(msg("Desktop Dock only"));
          return (
            <View
              key={quickActionEntryKey(entry)}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
                minHeight: 56,
                paddingLeft: 18,
                paddingRight: 14,
                paddingTop: 10,
                paddingBottom: 10,
              }}
            >
              <Icon name={entryIcon(entry)} size={20} color={theme.icon} />
              <View layout={{ flex: 1, gap: 2 }}>
                <Text
                  fontSize={16}
                  color={theme.foreground}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {label}
                </Text>
                <Text
                  fontSize={12}
                  color={theme.secondary}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {status}
                </Text>
              </View>
              <IconActionButton
                icon="arrow.up"
                accessibilityTitle={m(msg`Move ${{ action: label }} up`)}
                disabled={!canEditQuickActions || index === 0}
                onPress={() =>
                  saveQuickActions(moveAppQuickActionSlot(configuredSlots, captains, index, -1))
                }
              />
              <IconActionButton
                icon="arrow.down"
                accessibilityTitle={m(msg`Move ${{ action: label }} down`)}
                disabled={!canEditQuickActions || index === activeEntries.length - 1}
                onPress={() =>
                  saveQuickActions(moveAppQuickActionSlot(configuredSlots, captains, index, 1))
                }
              />
              <IconActionButton
                icon="minus"
                accessibilityTitle={m(msg`Remove ${{ action: label }}`)}
                disabled={!canEditQuickActions}
                onPress={() =>
                  saveQuickActions(removeAppQuickActionSlot(configuredSlots, captains, index))
                }
              />
            </View>
          );
        })}
      </GroupedSection>
      {availableEntries.length > 0 ? (
        <GroupedSection title={m(msg("Available shortcuts"))}>
          {availableEntries.map((entry) => {
            const label = entryLabel(entry);
            const detail =
              entry.kind === "captain" && entry.captain.subtitle
                ? entry.captain.subtitle
                : undefined;
            return (
              <View
                key={quickActionEntryKey(entry)}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                  minHeight: 56,
                  paddingLeft: 18,
                  paddingRight: 14,
                  paddingTop: 10,
                  paddingBottom: 10,
                }}
              >
                <Icon name={entryIcon(entry)} size={20} color={theme.icon} />
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text
                    fontSize={16}
                    color={theme.foreground}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    {label}
                  </Text>
                  {detail ? (
                    <Text
                      fontSize={12}
                      color={theme.secondary}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      {detail}
                    </Text>
                  ) : null}
                </View>
                <IconActionButton
                  icon="plus"
                  accessibilityTitle={m(msg`Add ${{ action: label }}`)}
                  disabled={!canEditQuickActions}
                  onPress={() =>
                    saveQuickActions(addAppQuickActionSlot(configuredSlots, captains, entry))
                  }
                />
              </View>
            );
          })}
        </GroupedSection>
      ) : null}
      {isCustom ? (
        <Button
          label={m(msg("Reset quick actions"))}
          tone="secondary"
          disabled={!canEditQuickActions}
          onPress={() => saveQuickActions([])}
        />
      ) : null}
    </SettingsPage>
  );
}
