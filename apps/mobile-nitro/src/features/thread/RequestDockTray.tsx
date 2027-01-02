import { createContext, type ComponentType, type ReactNode, type Ref } from "react";
import { View, type SharedViewProps, type ViewRef } from "nitro-ui-renderer";

import { useTheme } from "../../ui/theme.ts";
import {
  getRequestDockStyles,
  renderRequestDockTray,
  type RequestDockTrayViewProps,
} from "./requestDockStyles.ts";

/**
 * Total vertical height occupied below docked request cards inside the active composer or subagent
 * dock (bottom padding + live measured chrome + inter-element gap). Zero means no live dock
 * measurement is active and callers fall back to static reserve.
 */
export const DockedComposerBelowChromeContext = createContext(0);

const NitroTrayView = View as ComponentType<
  RequestDockTrayViewProps<SharedViewProps["layout"], ViewRef>
>;

/**
 * Stable tray wrapper shared by Nitro's composer (normal + orb) and provider subagent dock.
 * Delegates to `renderRequestDockTray` so toggling the opaque backdrop or fullscreen mode never
 * changes the outer -> [border, inner] View tree or remounts the editor / pending request cards.
 */
export function RequestDockTray(props: {
  readonly opaque: boolean;
  readonly outerLayout: SharedViewProps["layout"];
  readonly innerLayout: SharedViewProps["layout"];
  readonly outerRef?: Ref<ViewRef>;
  readonly children: ReactNode;
}) {
  const dockStyles = getRequestDockStyles(useTheme());
  return renderRequestDockTray({
    ViewComponent: NitroTrayView,
    dockStyles,
    opaque: props.opaque,
    outerLayout: props.outerLayout,
    innerLayout: props.innerLayout,
    outerRef: props.outerRef,
    children: props.children,
  });
}
