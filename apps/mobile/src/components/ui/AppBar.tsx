import { useGT, useLocale, useMessages } from "gt-react-native";
import { iosThreadMenuTitle } from "@t3tools/client-runtime/mobile-thread-title";

import { Toolbar } from "./Toolbar";
import { AppActivityIndicator } from "./AppActivityIndicator";
import type {
  HeaderBarButtonMailSearchToolbarItem,
  SearchBarCommands,
  StackHeaderMenuElementIOS,
  StackHeaderMenuIOS,
} from "react-native-screens";
import { NavigationContext, NavigationRouteContext } from "@react-navigation/native";
import { use, useId, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { StatusBar, useWindowDimensions, View } from "react-native";
import { createNativeHeaderBackMenuButton, createNativeHeaderMenu } from "./nativeHeaderMenu.ios";
import { ScreenHeaderButton } from "./ScreenHeaderButton";
import { NativeStackScreenOptions, useScreenOptionsWriter } from "../../native/StackHeader";
import { useNativeWorkspaceColumnsSupported } from "../../native/NativeWorkspaceColumns";
import { useDeviceType, useNativeLayoutMetrics } from "../../native/native-layout-metrics";
import { TitleMenuTapArea } from "../../native/TitleMenuTapArea.ios";
import { isNativeHeaderTitleMenuSupported } from "../../native/NativeHeaderTitleMenu";
import { isDuoDevice } from "../../lib/device-type";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../../features/layout/AdaptiveWorkspaceLayout";
import { useSidebarToggle } from "../../features/layout/useSidebarToggle";
import { InspectorCloseContext } from "../../features/layout/inspector-bar-store";
import {
  createNativeMailSearchToolbarItem,
  NATIVE_MAIL_SEARCH_TOOLBAR_SUPPORTED,
} from "../../features/layout/native-mail-search-toolbar";
import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import type { AppBarMenuItem, AppBarProps, AppBarTitleMenu } from "./AppBar.types";
import { resolveIosAppBarTrailing, resolveIosBarWidth } from "./appBarTrailing.ios";
import type { AppSymbolName } from "./AppSymbol";
import { useNativeMailSearchToolbar } from "../../native/use-native-mail-search-toolbar";
import { useControlTheme } from "./useControlTheme";

export const listSearchMode = "inline";

function iosIcon(icon: AppSymbolName) {
  return typeof icon === "string" ? icon : icon.ios;
}

type MailMenu = NonNullable<HeaderBarButtonMailSearchToolbarItem["filterMenu"]>;
function mailMenuItems(items: ReadonlyArray<AppBarMenuItem>): MailMenu["items"] {
  return items.map((item) =>
    "items" in item
      ? { type: "submenu", title: item.title ?? "", items: mailMenuItems(item.items) }
      : {
          type: "action",
          title: item.title,
          state: item.selected ? "on" : "off",
          disabled: item.disabled,
          onPress: item.onPress,
        },
  );
}

function iosTitleMenuElements(
  items: ReadonlyArray<AppBarMenuItem>,
  prefix: string,
): StackHeaderMenuElementIOS[] {
  return items.map((item, index): StackHeaderMenuElementIOS => {
    const id = `${prefix}:${item.id}:${index}`;
    if ("items" in item) {
      return {
        id,
        type: "menu",
        title: item.title,
        icon: item.icon ? { type: "sfSymbol", name: item.icon } : undefined,
        displayInline: item.inline,
        children: iosTitleMenuElements(item.items, id),
      };
    }
    return {
      id,
      type: "menuItem",
      itemType: "action",
      title: item.title,
      subtitle: item.subtitle,
      icon: item.icon ? { type: "sfSymbol", name: item.icon } : undefined,
      disabled: item.disabled,
      destructive: item.destructive,
      state: item.selected ? "on" : "off",
      onPress: item.disabled ? undefined : item.onPress,
    };
  });
}

function iosTitleMenu(menu: AppBarTitleMenu | undefined): StackHeaderMenuIOS | undefined {
  if (!menu || menu.items.length === 0) return undefined;
  return {
    id: "title-menu",
    type: "menu",
    title: menu.title,
    children: iosTitleMenuElements(menu.items, "title-menu"),
  };
}

export function AppBar(props: AppBarProps) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const usesNativeWorkspaceColumns = useNativeWorkspaceColumnsSupported();
  const deviceType = useDeviceType();
  const nativeMetrics = useNativeLayoutMetrics();
  const windowDimensions = useWindowDimensions();
  const headerId = useId();
  const { layout, nativeInspectorWidth } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const sidebarToggle = useSidebarToggle();
  const closeInspector = use(InspectorCloseContext);
  const setOptions = useScreenOptionsWriter();
  const ownsInspectorBar = closeInspector !== null && !props.embedded && !props.sheet;
  const barHidden = props.hidden === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an inspector pane that stops drawing its bar must not leave it in the out-of-tree inspector bar
  useLayoutEffect(() => {
    if (!ownsInspectorBar || !setOptions) return;
    setOptions({ headerShown: !barHidden });
    return () => setOptions({ headerShown: false });
  }, [barHidden, ownsInspectorBar, setOptions]);
  const splitBackPress = props.backInSplitView?.onPress ?? props.onBack;
  const splitBack =
    layout.usesSplitView && props.backInSplitView && splitBackPress
      ? { ...props.backInSplitView, onPress: splitBackPress }
      : null;
  const navigation = use(NavigationContext);
  const route = use(NavigationRouteContext);
  // A thread opened from another thread sits on it, not beside the list, so it keeps Back.
  const threadBelow = useSyncExternalStore(
    (onChange) => navigation?.addListener("state", onChange) ?? (() => {}),
    () => {
      const routes = navigation?.getState()?.routes;
      const index = routes?.findIndex((candidate) => candidate.key === route?.key) ?? -1;
      return route?.name === "Thread" && index > 0 && routes?.[index - 1]?.name === "Thread";
    },
  );
  const listBeside = layout.usesSplitView && props.onBackToList !== undefined && !threadBelow;
  const rootBack =
    !layout.usesSplitView && props.onBackToList && navigation?.canGoBack() === false
      ? props.onBackToList
      : props.guardBack && props.onBack
        ? props.onBack
        : null;
  // Keep UIKit's native system back button whenever the stack can pop so edge and iOS 26
  // full-content swipe-back gestures stay intact on collapsed split and card stacks.
  const customBack = rootBack;
  const { themeVariables } = useAppearancePreferences();
  const { colors } = useControlTheme();
  const usesNativeMailSearchToolbar = useNativeMailSearchToolbar();
  const { menus } = props;
  const search = props.search ?? undefined;
  const menu = menus?.[0];
  const searchBarRef = useRef<SearchBarCommands>(null);
  const nativeSearchText = useRef(search?.value ?? "");
  const searchValue = search?.value;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native search bar keeps its own text; a value the caller changes (a reset) has to be pushed into it
  useLayoutEffect(() => {
    if (searchValue === undefined || searchValue === nativeSearchText.current) return;
    nativeSearchText.current = searchValue;
    searchBarRef.current?.setText(searchValue);
  }, [searchValue]);
  const reportSearchText = (text: string) => {
    nativeSearchText.current = text;
    search?.onChangeText(text);
  };
  const compactSearch =
    search !== undefined &&
    (search.compactToolbar ?? !layout.usesSplitView) &&
    usesNativeMailSearchToolbar;
  const trailingMenus = compactSearch ? (menus?.slice(1) ?? []) : (menus ?? []);
  const headerBackVisible =
    props.onClose === undefined &&
    splitBack === null &&
    customBack === null &&
    !listBeside &&
    !(props.guardBack && props.onBack);
  const leadingCount = props.onClose
    ? 1
    : (customBack ? 1 : 0) +
      (splitBack ? 1 : 0) +
      (sidebarToggle ? 1 : 0) +
      (headerBackVisible && navigation?.canGoBack() ? 1 : 0);
  const reservedTrailingCount =
    (props.trailing ? 1 : 0) + (props.confirm ? 1 : 0) + (closeInspector ? 1 : 0);
  const barWidth = resolveIosBarWidth({
    windowWidth: nativeMetrics?.width ?? windowDimensions.width,
    horizontalSafeArea: (nativeMetrics?.safeArea.left ?? 0) + (nativeMetrics?.safeArea.right ?? 0),
    usesSplitView: layout.usesSplitView,
    contentPaneWidth: panes.contentPaneWidth,
    auxiliaryPaneVisible: panes.auxiliaryPaneVisible,
    inspectorWidth: nativeInspectorWidth || (panes.auxiliaryPaneWidth ?? 0),
    ownsInspectorBar,
  });
  // The Duo's vertical bar never overflows: items that don't fit slide under the workspace tabs,
  // and a Live Activity pushes them down further. Elsewhere, preserve room for the title (and
  // title menu) by keeping high-priority items (like History) pinned and overflowing the rest.
  const forceOverflowAll =
    usesNativeWorkspaceColumns &&
    isDuoDevice(deviceType) &&
    props.onClose === undefined &&
    (props.actions?.length ?? 0) + trailingMenus.length > 1;
  const { visibleActions: actions, visibleMenus } = resolveIosAppBarTrailing({
    actions: props.actions ?? [],
    menus: trailingMenus,
    barWidth,
    leadingCount,
    reservedTrailingCount,
    hasTitle: Boolean(props.title) || props.titleMenu !== undefined,
    forceOverflowAll,
    fontScale: windowDimensions.fontScale,
    moreActionsTitle: gt`More actions`,
    resolveIcon: iosIcon,
  });
  // Where the mail toolbar isn't used, the Duo keeps search at the bottom of the pane like its
  // workspace lists; elsewhere inline search is a button in the bar.
  const duoBottomSearch =
    search !== undefined &&
    !compactSearch &&
    NATIVE_MAIL_SEARCH_TOOLBAR_SUPPORTED &&
    isDuoDevice(deviceType);
  const nativeTitleMenu = iosTitleMenu(props.titleMenu);
  if (props.embedded || props.sheet) return null;
  // When NativeHeaderTitleMenu (T3HeaderTitleMenuView) handles the title inside titleView, UIKit
  // truncates cleanly to the real allocated width; skip JS pre-truncation to avoid double-cutting.
  const { title, subtitle } =
    props.titleMenu?.items.length && !forceOverflowAll && !isNativeHeaderTitleMenuSupported()
      ? iosThreadMenuTitle(
          props.title,
          props.subtitle ?? "",
          props.titleMenu.paneWidth ?? barWidth,
          actions.length + visibleMenus.length,
        )
      : props;
  return (
    <>
      <NativeStackScreenOptions
        optionsVersion={[props.optionsVersion, barHidden, compactSearch ? menu : undefined, locale]}
        options={{
          headerShown: !barHidden,
          headerBackVisible,
          ...(props.guardBack !== undefined ? { gestureEnabled: !props.guardBack } : undefined),
          title,
          unstable_headerSubtitle: subtitle || undefined,
          headerSubtitleStyle: props.subtitleAccent
            ? { color: colors["--color-primary-text"], fontSize: 13 }
            : undefined,
          unstable_headerTitleMenu: nativeTitleMenu,
          ...(props.matchSearchSurface
            ? { contentStyle: { backgroundColor: themeVariables["--color-sheet-solid"] } }
            : undefined),
          ...(search
            ? {
                unstable_headerToolbarItems: compactSearch
                  ? () => [
                      createNativeMailSearchToolbarItem(
                        {
                          showsSearchDismissButton: true,
                          placeholder: search.compactPlaceholder ?? search.placeholder,
                          onSearchTextChange: search.onChangeText,
                          searchTextChangeId: `${headerId}-search-text`,
                          ...(menu
                            ? {
                                filterButtonId: `${headerId}-filter`,
                                filterSystemImageName: iosIcon(menu.icon),
                                filterMenu: { title: menu.title, items: mailMenuItems(menu.items) },
                              }
                            : undefined),
                        },
                        m,
                      ),
                    ]
                  : () => [],
                headerSearchBarOptions: compactSearch
                  ? undefined
                  : {
                      allowToolbarIntegration: true,
                      ...(duoBottomSearch
                        ? { placement: "integrated" as const }
                        : NATIVE_MAIL_SEARCH_TOOLBAR_SUPPORTED && search.mode === "inline"
                          ? { placement: "integratedButton" as const }
                          : undefined),
                      autoCapitalize: "none",
                      hideNavigationBar: false,
                      ...(search.mode === "inline" || duoBottomSearch
                        ? { obscureBackground: false }
                        : undefined),
                      placeholder: search.placeholder,
                      ref: searchBarRef,
                      onChangeText: (event) => reportSearchText(event.nativeEvent.text),
                      onCancelButtonPress: () => reportSearchText(""),
                      onSearchButtonPress: search.onSubmit,
                    },
              }
            : props.search === null
              ? { unstable_headerToolbarItems: () => [], headerSearchBarOptions: undefined }
              : undefined),
        }}
      />
      {props.hideStatusBar ? <StatusBar hidden animated /> : null}
      {props.titleMenu?.items.length ? <TitleMenuTapArea /> : null}
      {props.onClose ? (
        <Toolbar placement="left">
          <Toolbar.Button
            icon="xmark"
            accessibilityLabel={props.closeAccessibilityLabel ?? gt`Close`}
            onPress={props.onClose}
          />
        </Toolbar>
      ) : customBack || splitBack || sidebarToggle ? (
        <Toolbar placement="left">
          {customBack ? (
            props.backMenu ? (
              createNativeHeaderBackMenuButton({
                accessibilityLabel: gt`Back`,
                icon: "chevron.left",
                onPress: customBack,
                menu: props.backMenu,
                separateBackground: true,
                identifier: "thread-back-history",
              })
            ) : (
              <ScreenHeaderButton
                accessibilityLabel={gt`Back`}
                icon="chevron.left"
                onPress={customBack}
                separateBackground
              />
            )
          ) : null}
          {splitBack ? (
            props.backMenu ? (
              createNativeHeaderBackMenuButton({
                accessibilityLabel: splitBack.accessibilityLabel,
                icon: splitBack.icon,
                onPress: splitBack.onPress,
                menu: props.backMenu,
                separateBackground: splitBack.separateBackground ?? true,
                identifier: "thread-split-back-history",
              })
            ) : (
              <ScreenHeaderButton {...splitBack} />
            )
          ) : null}
          {sidebarToggle ? (
            <ScreenHeaderButton
              axisBehavior={usesNativeWorkspaceColumns ? "horizontalOnly" : undefined}
              accessibilityLabel={sidebarToggle.accessibilityLabel}
              icon={sidebarToggle.icon}
              onPress={sidebarToggle.onPress}
              separateBackground={splitBack ? splitBack.separateBackground : true}
            />
          ) : null}
        </Toolbar>
      ) : null}
      {actions.length ||
      visibleMenus.length ||
      props.trailing ||
      props.confirm ||
      closeInspector ? (
        <Toolbar placement="right">
          {actions.map(({ loading, ...action }) =>
            loading ? (
              <Toolbar.Custom key={action.identifier ?? action.accessibilityLabel}>
                <View
                  accessibilityLabel={action.accessibilityLabel}
                  className="size-9 items-center justify-center"
                >
                  <AppActivityIndicator color={action.tintColor} />
                </View>
              </Toolbar.Custom>
            ) : (
              <ScreenHeaderButton
                key={action.identifier ?? action.accessibilityLabel}
                {...action}
                icon={iosIcon(action.icon)}
                separateBackground={action.separateBackground ?? true}
              />
            ),
          )}
          {visibleMenus.map(createNativeHeaderMenu)}
          {props.trailing}
          {props.confirm?.loading ? (
            <Toolbar.Custom>
              <View
                className="size-11 items-center justify-center"
                accessible
                accessibilityLabel={props.confirm.label}
                accessibilityState={{ busy: true }}
              >
                <AppActivityIndicator colorClassName="accent-prominent-action" />
              </View>
            </Toolbar.Custom>
          ) : props.confirm ? (
            <Toolbar.Button
              icon={props.confirm.forward ? "arrow.right" : "checkmark"}
              variant="prominent"
              visibilityPriority="high"
              tintColor={colors["--color-prominent-action"]}
              accessibilityLabel={props.confirm.label}
              disabled={props.confirm.disabled}
              onPress={props.confirm.onPress}
            />
          ) : null}
          {closeInspector ? (
            <ScreenHeaderButton
              accessibilityLabel={gt`Close inspector`}
              icon="xmark"
              onPress={closeInspector}
              separateBackground
            />
          ) : null}
        </Toolbar>
      ) : null}
      {duoBottomSearch ? (
        <Toolbar placement="bottom">
          <Toolbar.SearchBarSlot />
        </Toolbar>
      ) : null}
    </>
  );
}

export type {
  AppBarAction,
  AppBarConfirm,
  AppBarMenu,
  AppBarMenuItem,
  AppBarProps,
  AppBarSearch,
  AppBarTitleMenu,
} from "./AppBar.types";
