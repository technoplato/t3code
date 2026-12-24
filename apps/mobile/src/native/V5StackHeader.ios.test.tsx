import type { NativeStackHeaderItem } from "@react-navigation/native-stack";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { StackHeaderConfigProps } from "react-native-screens";
import { expect, it, vi } from "vite-plus/test";

const bridge = vi.hoisted(() => ({
  ios: undefined as StackHeaderConfigProps["ios"],
  title: undefined as string | undefined,
  subtitle: undefined as string | undefined,
  nativeTitleMenuSupported: true,
  lastTitleMenuPreferredWidth: undefined as number | undefined,
}));

vi.mock("react-native", () => ({ StyleSheet: { flatten: (style: unknown) => style } }));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardController: { dismiss: vi.fn() },
  useKeyboardState: () => false,
}));
vi.mock("../lib/useMobileNavigationTheme", () => ({
  useMobileNavigationTheme: () => ({ colors: { card: "white" } }),
}));
vi.mock("./native-layout-metrics", () => ({
  useDeviceType: () => "phone",
  useNativeLayoutMetrics: () => null,
}));
vi.mock("./NativeHeaderTitleMenu", () => ({
  isNativeHeaderTitleMenuSupported: () => bridge.nativeTitleMenuSupported,
  NativeHeaderTitleMenu: (props: { readonly preferredWidth?: number }) => {
    bridge.lastTitleMenuPreferredWidth = props.preferredWidth;
    return null;
  },
}));
vi.mock("react-native-screens", () => ({
  Stack: {
    HeaderConfig: ({ ios, title, subtitle }: StackHeaderConfigProps) => {
      bridge.ios = ios;
      bridge.title = title;
      bridge.subtitle = subtitle;
      return null;
    },
  },
}));

import { V5StackHeader } from "./V5StackHeader.ios";

it.each(["leadingItems", "trailingItems", "toolbarItems"] as const)(
  "updates native enabled state after permissions change in %s",
  (placement) => {
    bridge.ios = undefined;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = createRoot(document.createElement("div"));
    const onPress = () => {};
    try {
      for (const disabled of [true, false, undefined, true]) {
        const items: NativeStackHeaderItem[] = [
          { type: "button", label: "Files", disabled, onPress },
          {
            type: "menu",
            label: "Terminal",
            disabled,
            menu: { items: [{ type: "action", label: "Open terminal", onPress }] },
          },
        ];
        act(() =>
          root.render(
            <V5StackHeader
              canGoBack={false}
              options={{
                unstable_headerLeftItems: () => (placement === "leadingItems" ? items : []),
                unstable_headerRightItems: () => (placement === "trailingItems" ? items : []),
                unstable_headerToolbarItems: () => (placement === "toolbarItems" ? items : []),
              }}
            />,
          ),
        );
        const nativeItems = (bridge.ios as StackHeaderConfigProps["ios"])?.[placement];
        expect(nativeItems).toHaveLength(2);
        for (const item of nativeItems ?? []) {
          if (item.type !== "item" || "render" in item)
            throw new Error("Expected a native bar item");
          // RNSHeaderContentFactory sets UIBarButtonItem.enabled to !item.disabled.
          expect(!item.disabled).toBe(!disabled);
        }
      }
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);

it("forwards both onPress and menu on leading menu items so iOS fires tap back and long-press menu", () => {
  bridge.ios = undefined;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const onBack = vi.fn();
  const onSelect = vi.fn();
  try {
    const items = [
      {
        type: "menu" as const,
        label: "Back",
        icon: { type: "sfSymbol" as const, name: "chevron.left" as never },
        onPress: onBack,
        menu: {
          title: "History",
          items: [{ type: "action" as const, label: "Previous thread", onPress: onSelect }],
        },
      },
    ];
    act(() =>
      root.render(
        <V5StackHeader
          canGoBack
          options={{
            headerBackVisible: false,
            unstable_headerLeftItems: () => items as NativeStackHeaderItem[],
          }}
        />,
      ),
    );
    const leading = (bridge.ios as StackHeaderConfigProps["ios"])?.leadingItems;
    expect(leading).toHaveLength(1);
    const item = leading?.[0];
    if (!item || item.type !== "item" || "render" in item) {
      throw new Error("Expected a native leading bar button item");
    }
    expect(item.onPress).toBe(onBack);
    expect(item.menu?.title).toBe("History");
    expect(item.menu?.children).toHaveLength(1);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("renders titleMenu via custom titleItem instead of native titleMenuProvider so iOS 27 preserves trailing items", () => {
  bridge.ios = undefined;
  bridge.title = undefined;
  bridge.subtitle = undefined;
  bridge.nativeTitleMenuSupported = true;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const onPress = vi.fn();
  try {
    act(() =>
      root.render(
        <V5StackHeader
          canGoBack
          options={{
            title: "pull down effectui as a reference submodule, let's check everything",
            unstable_headerSubtitle: "t3code · M5",
            unstable_navigationItemStyle: "editor",
            unstable_headerTitleMenu: {
              id: "title-menu",
              type: "menu",
              title: "Thread",
              children: [
                {
                  id: "title-menu:rename:0",
                  type: "menuItem",
                  itemType: "action",
                  title: "Rename",
                  onPress,
                },
              ],
            },
            unstable_headerRightItems: () => [
              {
                type: "button",
                identifier: "thread-history",
                label: "History",
                visibilityPriority: "high",
                onPress,
              },
              {
                type: "button",
                identifier: "thread-files",
                label: "Open files",
                onPress,
              },
              {
                type: "menu",
                identifier: "thread-git",
                label: "Git controls",
                menu: { items: [{ type: "action", label: "Review", onPress }] },
              },
              {
                type: "menu",
                identifier: "thread-terminal",
                label: "Terminal",
                menu: { items: [{ type: "action", label: "New terminal", onPress }] },
              },
            ],
          }}
        />,
      ),
    );
    expect(bridge.title).toBe(
      "pull down effectui as a reference submodule, let's check everything",
    );
    expect(bridge.subtitle).toBeUndefined();
    const ios = bridge.ios as StackHeaderConfigProps["ios"];
    expect(ios?.titleMenu).toBeUndefined();
    expect(ios?.titleItem?.id).toBe("title-menu-view");
    expect(ios?.trailingItems?.map((item) => item.id)).toEqual([
      "thread-history",
      "thread-files",
      "thread-git",
      "thread-terminal",
    ]);
    // Render titleItem to verify it receives a bounded preferredWidth that fits beside bar items.
    bridge.lastTitleMenuPreferredWidth = undefined;
    const titleNode = ios?.titleItem && "render" in ios.titleItem ? ios.titleItem.render() : null;
    act(() => root.render(titleNode));
    expect(bridge.lastTitleMenuPreferredWidth).toBe(140);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("preserves submenu icons inside native overflow menus", () => {
  bridge.ios = undefined;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const onPress = vi.fn();
  try {
    act(() =>
      root.render(
        <V5StackHeader
          canGoBack
          options={{
            unstable_headerRightItems: () => [
              {
                type: "menu",
                identifier: "app-bar-more-actions",
                label: "More actions",
                icon: { type: "sfSymbol", name: "ellipsis" as never },
                menu: {
                  title: "More actions",
                  items: [
                    {
                      type: "submenu",
                      label: "Terminal",
                      icon: { type: "sfSymbol", name: "terminal" as never },
                      items: [{ type: "action", label: "Open new terminal", onPress }],
                    },
                  ],
                },
              },
            ],
          }}
        />,
      ),
    );
    const trailing = (bridge.ios as StackHeaderConfigProps["ios"])?.trailingItems;
    const overflow = trailing?.[0];
    if (!overflow || overflow.type !== "item" || "render" in overflow) {
      throw new Error("Expected native overflow menu item");
    }
    const submenu = overflow.menu?.children?.[0];
    expect(submenu?.type).toBe("menu");
    if (submenu?.type === "menu") {
      expect(submenu.icon).toEqual({ type: "sfSymbol", name: "terminal" });
    }
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
