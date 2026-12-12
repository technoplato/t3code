import { requireNativeView } from "expo";
import { useLayoutEffect, useMemo, useRef } from "react";
import type { ColorValue, NativeSyntheticEvent, ViewProps } from "react-native";
import type { StackHeaderMenuElementIOS, StackHeaderMenuIOS } from "react-native-screens";

interface MenuItemPressEvent {
  readonly menuItemId: string;
}

interface NativeHeaderTitleMenuViewProps extends ViewProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly menuJson: string;
  readonly alignment?: "leading" | "center";
  readonly titleColor?: ColorValue;
  readonly subtitleColor?: ColorValue;
  readonly onMenuItemPress?: (event: NativeSyntheticEvent<MenuItemPressEvent>) => void;
}

function resolveNativeHeaderTitleMenuView() {
  try {
    return requireNativeView<NativeHeaderTitleMenuViewProps>("T3NativeControls", "HeaderTitleMenu");
  } catch {
    return null;
  }
}

const NativeHeaderTitleMenuView = resolveNativeHeaderTitleMenuView();

export function isNativeHeaderTitleMenuSupported(): boolean {
  return NativeHeaderTitleMenuView !== null;
}

interface SerializedMenuItem {
  readonly id: string;
  readonly type: "menuItem";
  readonly title?: string;
  readonly subtitle?: string;
  readonly icon?: string;
  readonly disabled?: boolean;
  readonly destructive?: boolean;
  readonly keepsMenuPresented?: boolean;
  readonly state?: "on" | "off" | "mixed";
}

interface SerializedMenu {
  readonly id: string;
  readonly type: "menu";
  readonly title?: string;
  readonly icon?: string;
  readonly displayInline?: boolean;
  readonly children: ReadonlyArray<SerializedMenu | SerializedMenuItem>;
}

function sfSymbolName(icon: StackHeaderMenuIOS["icon"]): string | undefined {
  if (!icon || typeof icon !== "object") return undefined;
  return icon.type === "sfSymbol" ? icon.name : undefined;
}

function serializeMenuElement(
  element: StackHeaderMenuElementIOS,
  handlers: Map<string, () => void>,
): SerializedMenu | SerializedMenuItem {
  if (element.type === "menu") {
    return {
      id: element.id,
      type: "menu",
      ...(element.title !== undefined ? { title: element.title } : undefined),
      ...(sfSymbolName(element.icon) !== undefined
        ? { icon: sfSymbolName(element.icon) }
        : undefined),
      ...(element.displayInline ? { displayInline: true } : undefined),
      children: element.children.map((child) => serializeMenuElement(child, handlers)),
    };
  }
  if (typeof element.onPress === "function" && !element.disabled) {
    handlers.set(element.id, element.onPress);
  }
  return {
    id: element.id,
    type: "menuItem",
    ...(element.title !== undefined ? { title: element.title } : undefined),
    ...(element.subtitle !== undefined ? { subtitle: element.subtitle } : undefined),
    ...(sfSymbolName(element.icon) !== undefined
      ? { icon: sfSymbolName(element.icon) }
      : undefined),
    ...(element.disabled ? { disabled: true } : undefined),
    ...(element.destructive ? { destructive: true } : undefined),
    ...(element.keepsMenuPresented ? { keepsMenuPresented: true } : undefined),
    ...(element.state !== undefined ? { state: element.state } : undefined),
  };
}

function serializeMenu(menu: StackHeaderMenuIOS): {
  readonly menuJson: string;
  readonly handlers: Map<string, () => void>;
} {
  const handlers = new Map<string, () => void>();
  const serialized = serializeMenuElement(menu, handlers);
  return { menuJson: JSON.stringify(serialized), handlers };
}

export interface NativeHeaderTitleMenuProps {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly menu: StackHeaderMenuIOS;
  readonly alignment?: "leading" | "center";
  readonly preferredWidth: number;
  readonly titleColor?: ColorValue | undefined;
  readonly subtitleColor?: ColorValue | undefined;
}

export function NativeHeaderTitleMenu(props: NativeHeaderTitleMenuProps) {
  const handlersRef = useRef<Map<string, () => void>>(new Map());
  const { menuJson, handlers } = useMemo(() => serializeMenu(props.menu), [props.menu]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes committed menu item handlers so native UIMenu presses always invoke the latest closures
  useLayoutEffect(() => {
    handlersRef.current = handlers;
  }, [handlers]);

  if (!NativeHeaderTitleMenuView) return null;

  return (
    <NativeHeaderTitleMenuView
      title={props.title}
      subtitle={props.subtitle ?? ""}
      menuJson={menuJson}
      alignment={props.alignment ?? "leading"}
      titleColor={props.titleColor}
      subtitleColor={props.subtitleColor}
      style={{ width: props.preferredWidth, height: 38 }}
      onMenuItemPress={(event) => {
        handlersRef.current.get(event.nativeEvent.menuItemId)?.();
      }}
    />
  );
}
