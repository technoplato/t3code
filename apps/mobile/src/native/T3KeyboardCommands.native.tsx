import { requireNativeView } from "expo";
import type { PropsWithChildren } from "react";
import type { NativeSyntheticEvent, ViewProps } from "react-native";

import type { HardwareKeyboardCommand } from "../features/keyboard/hardwareKeyboardCommands";

interface NativeKeyboardCommandsProps extends ViewProps {
  readonly enabledCommands: ReadonlyArray<HardwareKeyboardCommand>;
  readonly customBindingsJson?: string;
  readonly captureNextKey?: boolean;
  readonly onCommand: (
    event: NativeSyntheticEvent<{ readonly command: HardwareKeyboardCommand }>,
  ) => void;
  readonly onCapturedShortcut?: (
    event: NativeSyntheticEvent<{ readonly shortcut: string }>,
  ) => void;
}

const NativeKeyboardCommands = requireNativeView<NativeKeyboardCommandsProps>("T3KeyboardCommands");

export function T3KeyboardCommands(
  props: PropsWithChildren<{
    readonly enabledCommands: ReadonlyArray<HardwareKeyboardCommand>;
    readonly customBindingsJson?: string;
    readonly captureNextKey?: boolean;
    readonly onCommand: (command: HardwareKeyboardCommand) => void;
    readonly onCapturedShortcut?: (shortcut: string) => void;
  }>,
) {
  return (
    <NativeKeyboardCommands
      onCommand={(event) => props.onCommand(event.nativeEvent.command)}
      onCapturedShortcut={(event) => props.onCapturedShortcut?.(event.nativeEvent.shortcut)}
      enabledCommands={props.enabledCommands}
      customBindingsJson={props.customBindingsJson ?? "[]"}
      captureNextKey={props.captureNextKey ?? false}
      style={{ flex: 1 }}
    >
      {props.children}
    </NativeKeyboardCommands>
  );
}
