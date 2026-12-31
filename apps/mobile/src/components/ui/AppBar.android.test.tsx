import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

const mockedWindowDimensions = vi.hoisted(() => ({ width: 360, height: 800, fontScale: 1 }));
const capturedHeaderProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));

vi.mock("react-native", () => ({
  View: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
  Keyboard: { dismiss: () => {} },
  BackHandler: { addEventListener: () => ({ remove: () => {} }) },
  useWindowDimensions: () => mockedWindowDimensions,
}));
const useIsFocusedMock = vi.fn<() => boolean>(() => {
  throw new Error("Couldn't find a navigation object.");
});
// React Navigation throws this outside a navigator, as for the Arrange threads sheet.
vi.mock("@react-navigation/native", () => ({
  useIsFocused: () => useIsFocusedMock(),
}));
vi.mock("./AndroidScreenHeader.android", () => ({
  AndroidScreenHeader: (props: Record<string, unknown> & { readonly title: string }) => {
    capturedHeaderProps.current = props;
    return <h1>{props.title}</h1>;
  },
}));
vi.mock("./WorkspaceAppBar.android", () => ({
  useHasWorkspaceAppBar: () => false,
  WorkspaceAppBar: () => null,
}));
vi.mock("./AndroidAnchoredMenu.android", () => ({
  AndroidAnchoredMenu: (props: {
    readonly children?: ReactNode | ((open: () => void) => ReactNode);
  }) => (typeof props.children === "function" ? props.children(() => {}) : props.children),
}));
vi.mock("./ScreenHeaderButton.android", () => ({
  ScreenHeaderButton: (props: {
    readonly accessibilityLabel: string;
    readonly disabled?: boolean;
  }) => <button aria-label={props.accessibilityLabel} disabled={props.disabled} />,
}));
vi.mock("./SearchField", () => ({ SearchField: () => null }));
vi.mock("./AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("./Button", () => ({ Button: () => null }));
vi.mock("../../features/layout/adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { usesSplitView: false } }),
}));
vi.mock("./useToolbarLayout", () => ({
  useToolbarLayout: () => ({ height: 48, paddingTop: 0, paddingBottom: 0 }),
}));
vi.mock("../../native/StackHeader", () => ({ NativeStackScreenOptions: () => null }));
vi.mock("../../features/layout/useSidebarToggle", () => ({ useSidebarToggle: () => null }));
vi.mock("../../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeVariables: {} }),
}));

import type { AppBarAction, AppBarMenu } from "./AppBar.types";
import { AppBar } from "./AppBar.android";
import { BottomSheetContext } from "./BottomSheetContext";
import { resolveAndroidHeaderTrailing } from "./headerMenu.android";

const roots: Root[] = [];

function render(node: ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(node));
  return container;
}

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = "";
  capturedHeaderProps.current = null;
  mockedWindowDimensions.width = 360;
  mockedWindowDimensions.fontScale = 1;
});

it("renders a sheet bar without search outside a navigation container", () => {
  const container = render(<AppBar sheet title="Arrange threads" />);

  expect(container.textContent).toBe("Arrange threads");
});

it("keeps the refresh button while searching in a bottom sheet", () => {
  useIsFocusedMock.mockReturnValueOnce(true);
  const container = render(
    <BottomSheetContext value>
      <AppBar
        sheet
        title="Branches"
        search={{ mode: "inline", placeholder: "Search", value: "", onChangeText: () => {} }}
        refresh={{ accessibilityLabel: "Refresh branches", disabled: true, onPress: () => {} }}
      />
    </BottomSheetContext>,
  );

  const refresh = container.querySelector<HTMLButtonElement>('[aria-label="Refresh branches"]');
  expect(refresh?.disabled).toBe(true);
});

it("passes Git and Terminal menus into AndroidScreenHeader overflow instead of unconditionally rendering them in trailing", () => {
  const noop = vi.fn();
  const menus: AppBarMenu[] = [
    {
      identifier: "thread-git",
      title: "Git controls",
      icon: "point.topleft.down.curvedto.point.bottomright.up",
      items: [{ id: "git-review", title: "Review changes", onPress: noop }],
    },
    {
      identifier: "thread-terminal",
      title: "Terminal",
      icon: "terminal",
      items: [{ id: "terminal-new", title: "New terminal", onPress: noop }],
    },
  ];
  render(<AppBar title="captain of captains" subtitle="mobile" menus={menus} />);

  expect(capturedHeaderProps.current?.menus).toEqual(menus);
  expect(capturedHeaderProps.current?.trailing).toBeUndefined();
});

it("folds Artifacts, Files, Git, and Terminal into More actions on 360dp phone and folds History too at large text scale", () => {
  const noop = vi.fn();
  const actions: AppBarAction[] = [
    {
      identifier: "thread-history",
      accessibilityLabel: "History",
      icon: "clock.arrow.circlepath",
      visibilityPriority: "high",
      onPress: noop,
    },
    {
      identifier: "thread-artifacts",
      accessibilityLabel: "Artifacts & Media",
      icon: "photo.on.rectangle.angled",
      onPress: noop,
    },
    {
      identifier: "thread-files",
      accessibilityLabel: "Open files",
      icon: "folder",
      onPress: noop,
    },
  ];
  const menus: AppBarMenu[] = [
    {
      identifier: "thread-git",
      title: "Git controls",
      icon: "point.topleft.down.curvedto.point.bottomright.up",
      items: [{ id: "git-review", title: "Review changes", onPress: noop }],
    },
    {
      identifier: "thread-terminal",
      title: "Terminal",
      icon: "terminal",
      items: [{ id: "terminal-new", title: "New terminal", onPress: noop }],
    },
  ];

  // 360dp phone at 1.0x: only History + More actions (reclaims 96dp vs previous 4-button bar).
  const phone = resolveAndroidHeaderTrailing({
    actions,
    menus,
    barWidth: 360,
    leadingCount: 1,
    reservedTrailingCount: 0,
    hasTitle: true,
    fontScale: 1,
  });
  expect(phone.visibleActions.map((item) => item.identifier)).toEqual(["thread-history"]);
  expect(phone.visibleMenus).toEqual([]);
  expect(phone.showOverflowButton).toBe(true);
  expect(phone.overflowActions.map((item) => item.identifier)).toEqual([
    "thread-artifacts",
    "thread-files",
  ]);
  expect(phone.overflowMenus.map((item) => item.identifier)).toEqual([
    "thread-git",
    "thread-terminal",
  ]);

  // 360dp phone at xxxLarge (1.35x) & accessibility-large (2.14x): folds History too -> 1 button.
  for (const fontScale of [1.35, 2.14]) {
    const scaled = resolveAndroidHeaderTrailing({
      actions,
      menus,
      barWidth: 360,
      leadingCount: 1,
      reservedTrailingCount: 0,
      hasTitle: true,
      fontScale,
    });
    expect(scaled.visibleActions).toEqual([]);
    expect(scaled.visibleMenus).toEqual([]);
    expect(scaled.showOverflowButton).toBe(true);
    expect(scaled.overflowActions[0]?.identifier).toBe("thread-history");
  }

  // 640dp tablet: unpacks all 5 controls directly with no overflow menu.
  const tablet = resolveAndroidHeaderTrailing({
    actions,
    menus,
    barWidth: 640,
    leadingCount: 1,
    reservedTrailingCount: 0,
    hasTitle: true,
    fontScale: 1,
  });
  expect(tablet.showOverflowButton).toBe(false);
  expect(tablet.visibleActions).toHaveLength(3);
  expect(tablet.visibleMenus).toHaveLength(2);
});
