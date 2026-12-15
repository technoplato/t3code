import { perfProbe } from "../../features/development/perf-probe-hooks";
import { Toolbar } from "./Toolbar";

import type { AppBarMenu, AppBarMenuItem } from "./AppBar.types";

function renderMenuItems(items: ReadonlyArray<AppBarMenuItem>) {
  const probe = perfProbe;
  return items.map((item) =>
    "items" in item ? (
      <Toolbar.Menu key={item.id} title={item.title} icon={item.icon} inline={item.inline}>
        {renderMenuItems(item.items)}
      </Toolbar.Menu>
    ) : (
      <Toolbar.MenuAction
        key={item.id}
        icon={item.icon}
        subtitle={item.subtitle}
        disabled={item.disabled}
        destructive={item.destructive}
        isOn={item.selected}
        onPress={
          probe
            ? () => {
                probe.menuAction();
                item.onPress();
              }
            : item.onPress
        }
      >
        {item.title}
      </Toolbar.MenuAction>
    ),
  );
}

export function createNativeHeaderMenu(menu: AppBarMenu) {
  return (
    <Toolbar.Menu
      key={menu.identifier ?? menu.title}
      identifier={menu.identifier}
      title={menu.title}
      accessibilityLabel={menu.title}
      icon={typeof menu.icon === "string" ? menu.icon : menu.icon.ios}
      separateBackground={menu.separateBackground ?? true}
    >
      {menu.status ? <Toolbar.Label>{menu.status}</Toolbar.Label> : null}
      {renderMenuItems(menu.items)}
    </Toolbar.Menu>
  );
}

/**
 * Native iOS bar button with both a primary tap action and a long-press UIMenu
 * (used for the thread back button so tapping goes back and long-pressing opens thread history).
 */
export function createNativeHeaderBackMenuButton(props: {
  readonly accessibilityLabel: string;
  readonly icon: string;
  readonly onPress: () => void;
  readonly menu: AppBarMenu;
  readonly separateBackground?: boolean;
  readonly identifier?: string;
}) {
  return (
    <Toolbar.Menu
      key={props.identifier ?? "back-menu"}
      identifier={props.identifier}
      label={props.accessibilityLabel}
      accessibilityLabel={props.accessibilityLabel}
      title={props.menu.title}
      icon={props.icon}
      onPress={props.onPress}
      separateBackground={props.separateBackground ?? true}
    >
      {props.menu.status ? <Toolbar.Label>{props.menu.status}</Toolbar.Label> : null}
      {renderMenuItems(props.menu.items)}
    </Toolbar.Menu>
  );
}
