import { AppActivityIndicator } from "./AppActivityIndicator";
import { Column, Text as NativeText, RNHostView } from "@expo/ui/jetpack-compose";
import { useGT } from "gt-react-native";
import { use, useState, type ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";

import type { AppBarMenu, AppBarMenuItem } from "./AppBar.types";
import type { AppSymbolName } from "./AppSymbol";
import { findAppBarMenuItem, menuActionsFromAppBarItems } from "./menuActionItems";
import { NativeAppBar } from "./NativeAppBar.android";
import { IconButton } from "./IconButton";
import { AndroidAnchoredMenu } from "./AndroidAnchoredMenu.android";
import { resolveAndroidHeaderTrailing } from "./headerMenu.android";
import { useScaledTextRole } from "../../features/settings/appearance/useScaledTextRole";
import { useToolbarLayout } from "./useToolbarLayout";
import { useControlTheme } from "./useControlTheme";
import { RoutedFormSheetContext } from "./RoutedFormSheetContext";

export interface AndroidHeaderAction {
  readonly identifier?: string;
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly selected?: boolean;
  readonly subtitle?: string;
  readonly destructive?: boolean;
  readonly iconScale?: number;
  readonly overflowOnly?: boolean;
  readonly visibilityPriority?: "high" | "default";
}

function selectMenuItem(items: ReadonlyArray<AppBarMenuItem>, id: string) {
  const action = findAppBarMenuItem(items, id);
  if (action && !action.disabled) action.onPress();
}

export function AndroidHeaderIconButton(props: {
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly onPress?: () => void;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly iconScale?: number;
}) {
  return <IconButton {...props} tintColorClassName="accent-header-foreground" />;
}

export function AndroidScreenHeader(props: {
  readonly title: string;
  readonly titleContent?: ReactNode;
  readonly subtitle?: string | null;
  readonly subtitleAccent?: boolean;
  readonly actions?: ReadonlyArray<AndroidHeaderAction>;
  readonly menus?: ReadonlyArray<AppBarMenu>;
  readonly leading?: ReactNode;
  readonly trailing?: ReactNode;
  readonly onBack?: () => void;
  readonly backMenu?: AppBarMenu | undefined;
  readonly embedded?: boolean;
  readonly hideBottomBorder?: boolean;
}) {
  const gt = useGT();
  const { colors } = useControlTheme();
  const titleTypography = useScaledTextRole("title");
  const subtitleTypography = useScaledTextRole("label");
  const inFormSheet = use(RoutedFormSheetContext);
  const { paddingTop, paddingBottom } = useToolbarLayout(props.embedded || inFormSheet);
  const windowDimensions = useWindowDimensions();
  const [headerWidth, setHeaderWidth] = useState(0);
  const effectiveBarWidth = headerWidth > 0 ? headerWidth : windowDimensions.width;
  const leadingCount = (props.onBack ? 1 : 0) + (props.leading ? 1 : 0);
  const reservedTrailingCount = props.trailing ? 1 : 0;
  const fontScale = windowDimensions.fontScale || 1;
  const { visibleActions, overflowActions, visibleMenus, overflowMenus, showOverflowButton } =
    resolveAndroidHeaderTrailing({
      actions: props.actions ?? [],
      menus: props.menus ?? [],
      barWidth: effectiveBarWidth,
      leadingCount,
      reservedTrailingCount,
      hasTitle: Boolean(props.title || props.titleContent),
      fontScale,
    });
  // At large accessibility text scales (>=1.6x), drop the secondary subtitle line so the title
  // keeps clean vertical breathing room inside the Material top bar.
  const shownSubtitle = fontScale >= 1.6 ? null : props.subtitle;

  const overflowMenuItems: AppBarMenuItem[] = [
    ...overflowActions.map((action, index) => ({
      id: `action:${action.identifier ?? action.accessibilityLabel}:${index}`,
      title: action.accessibilityLabel,
      subtitle: action.subtitle,
      selected: action.selected,
      disabled: Boolean(action.disabled || action.loading),
      destructive: action.destructive,
      onPress: action.onPress,
    })),
    ...overflowMenus.map((menu, index) => ({
      id: `menu:${menu.identifier ?? menu.title}:${index}`,
      title: menu.title,
      items: menu.items,
    })),
  ];

  return (
    <View
      onLayout={(event) => setHeaderWidth(event.nativeEvent.layout.width)}
      className="border-b border-header-border bg-header"
      style={{
        paddingTop,
        paddingBottom,
        borderBottomWidth: props.hideBottomBorder ? 0 : undefined,
      }}
    >
      {inFormSheet ? (
        <View
          pointerEvents="none"
          className="absolute top-1 h-1 w-8 self-center rounded-full bg-header-foreground/40"
        />
      ) : null}
      <NativeAppBar
        navigationIcon={
          props.onBack || props.leading ? (
            <View collapsable={false} className="flex-row items-center">
              {props.onBack ? (
                props.backMenu && props.backMenu.items.length > 0 ? (
                  <AndroidAnchoredMenu
                    title={props.backMenu.title}
                    actions={menuActionsFromAppBarItems(props.backMenu.items)}
                    onPressAction={({ nativeEvent }) =>
                      selectMenuItem(props.backMenu?.items ?? [], nativeEvent.event)
                    }
                  >
                    {(open) => (
                      <IconButton
                        accessibilityLabel={gt`Navigate up`}
                        icon="arrow.left"
                        tintColorClassName="accent-header-foreground"
                        onPress={props.onBack}
                        onLongPress={open}
                      />
                    )}
                  </AndroidAnchoredMenu>
                ) : (
                  <IconButton
                    accessibilityLabel={gt`Navigate up`}
                    icon="arrow.left"
                    tintColorClassName="accent-header-foreground"
                    onPress={props.onBack}
                  />
                )
              ) : null}

              {props.leading}
            </View>
          ) : undefined
        }
        title={
          props.titleContent ? (
            <RNHostView matchContents={{ vertical: true }}>
              <View collapsable={false}>{props.titleContent}</View>
            </RNHostView>
          ) : !shownSubtitle ? (
            <NativeText
              color={colors["--color-header-foreground"]}
              maxLines={1}
              overflow="ellipsis"
              style={titleTypography}
            >
              {props.title}
            </NativeText>
          ) : (
            <Column>
              <NativeText
                color={colors["--color-header-foreground"]}
                maxLines={1}
                overflow="ellipsis"
                style={titleTypography}
              >
                {props.title}
              </NativeText>
              <NativeText
                color={
                  props.subtitleAccent
                    ? colors["--color-primary-text"]
                    : colors["--color-foreground-muted"]
                }
                maxLines={1}
                overflow="ellipsis"
                style={subtitleTypography}
              >
                {shownSubtitle}
              </NativeText>
            </Column>
          )
        }
        actions={
          visibleActions.length > 0 ||
          visibleMenus.length > 0 ||
          showOverflowButton ||
          props.trailing ? (
            <View collapsable={false} className="flex-row items-center">
              {visibleActions.map((action) =>
                action.loading ? (
                  <View
                    key={action.identifier ?? action.accessibilityLabel}
                    accessibilityLabel={action.accessibilityLabel}
                    className="size-12 items-center justify-center"
                  >
                    <AppActivityIndicator colorClassName="accent-header-foreground" />
                  </View>
                ) : (
                  <AndroidHeaderIconButton
                    key={action.identifier ?? action.accessibilityLabel}
                    accessibilityLabel={action.accessibilityLabel}
                    disabled={action.disabled}
                    selected={action.selected}
                    icon={action.icon}
                    iconScale={action.iconScale}
                    onPress={action.onPress}
                  />
                ),
              )}
              {visibleMenus.map((menu) => (
                <AndroidAnchoredMenu
                  key={menu.identifier ?? menu.title}
                  actions={menuActionsFromAppBarItems(menu.items)}
                  title={menu.status ?? menu.title}
                  onPressAction={({ nativeEvent }) => selectMenuItem(menu.items, nativeEvent.event)}
                >
                  {(open) => (
                    <AndroidHeaderIconButton
                      accessibilityLabel={menu.title}
                      icon={menu.icon}
                      onPress={open}
                    />
                  )}
                </AndroidAnchoredMenu>
              ))}
              {showOverflowButton ? (
                <AndroidAnchoredMenu
                  actions={menuActionsFromAppBarItems(overflowMenuItems)}
                  onPressAction={({ nativeEvent }) =>
                    selectMenuItem(overflowMenuItems, nativeEvent.event)
                  }
                >
                  {(open) => (
                    <IconButton
                      accessibilityLabel={gt`More actions`}
                      icon="ellipsis"
                      tintColorClassName="accent-header-foreground"
                      onPress={open}
                    />
                  )}
                </AndroidAnchoredMenu>
              ) : null}
              {props.trailing}
            </View>
          ) : undefined
        }
      />
    </View>
  );
}
