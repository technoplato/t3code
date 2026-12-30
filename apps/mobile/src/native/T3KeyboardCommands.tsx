import type { PropsWithChildren } from "react";
import { View } from "react-native";

import type { HardwareKeyboardCommand } from "../features/keyboard/hardwareKeyboardCommands";

export function T3KeyboardCommands(
  props: PropsWithChildren<{
    readonly enabledCommands: ReadonlyArray<HardwareKeyboardCommand>;
    readonly customBindingsJson?: string;
    readonly captureNextKey?: boolean;
    readonly onCommand: (command: HardwareKeyboardCommand) => void;
    readonly onCapturedShortcut?: (shortcut: string) => void;
  }>,
) {
  return <View className="flex-1">{props.children}</View>;
}
