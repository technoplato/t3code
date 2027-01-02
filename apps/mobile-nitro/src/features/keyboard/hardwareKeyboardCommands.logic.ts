import { createThreadJumpHints } from "@t3tools/client-runtime/thread-jump-hints";
import {
  THREAD_JUMP_KEYBINDING_COMMANDS,
  type CaptainOpenKeybindingCommand,
  type ThreadJumpKeybindingCommand,
} from "@t3tools/contracts/keybindings";

export type HardwareKeyboardCommand =
  | ThreadJumpKeybindingCommand
  | CaptainOpenKeybindingCommand
  | "commandPalette"
  | "paletteNext"
  | "palettePrevious"
  | "paletteSubmit"
  | "paletteDismiss"
  | "newTask"
  | "newWindow"
  | "focusSearch"
  | "back"
  | "agents"
  | "files"
  | "terminal"
  | "review"
  | "copyThreadReference"
  | "toggleSidebar"
  | "toggleInspector"
  | "toggleFullscreenComposer"
  | "toggleCaptainThreads"
  | "exitFullscreenComposer"
  | "toggleTandemListen"
  | "cycleHost"
  | "previousMessage"
  | "nextMessage"
  | "jumpToLastRead"
  | "returnToOrigin"
  | "scrollToEnd"
  | "previousImage"
  | "nextImage"
  // Native key capture reports the jump modifier held alone, and let go.
  | "threadJumpHold"
  | "threadJumpRelease";

export const threadJumpHints = createThreadJumpHints();

export type CommandHandler = (command: HardwareKeyboardCommand) => boolean | void;

const handlers = new Map<HardwareKeyboardCommand, Set<CommandHandler>>();
const registrationListeners = new Set<() => void>();
let registrationVersion = 0;
let registeredCommandsSnapshot: ReadonlySet<HardwareKeyboardCommand> = new Set();

function notifyRegistrationChange() {
  registrationVersion += 1;
  registeredCommandsSnapshot = new Set(handlers.keys());
  for (const listener of registrationListeners) listener();
}

export function registerHardwareKeyboardCommand(
  commands: ReadonlyArray<HardwareKeyboardCommand>,
  handler: CommandHandler,
): () => void {
  for (const cmd of commands) {
    const set = handlers.get(cmd) ?? new Set<CommandHandler>();
    set.add(handler);
    handlers.set(cmd, set);
  }
  notifyRegistrationChange();
  return () => {
    for (const cmd of commands) {
      const set = handlers.get(cmd);
      set?.delete(handler);
      if (set?.size === 0) handlers.delete(cmd);
    }
    notifyRegistrationChange();
  };
}

export function getRegisteredHardwareKeyboardCommands(): ReadonlySet<HardwareKeyboardCommand> {
  return registeredCommandsSnapshot;
}

export function getHardwareKeyboardCommandRegistrationVersion(): number {
  return registrationVersion;
}

export function subscribeToHardwareKeyboardCommandRegistrations(listener: () => void): () => void {
  registrationListeners.add(listener);
  return () => registrationListeners.delete(listener);
}

export function dispatchHardwareKeyboardCommand(command: HardwareKeyboardCommand): boolean {
  const commandHandlers = handlers.get(command);
  if (!commandHandlers) return false;
  const ordered = Array.from(commandHandlers);
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const handler = ordered[index];
    if (!handler) continue;
    if (handler(command) !== false) return true;
  }
  return false;
}

export function threadJumpIndex(command: HardwareKeyboardCommand): number {
  return THREAD_JUMP_KEYBINDING_COMMANDS.findIndex((candidate) => candidate === command);
}

export function nextEnvironmentId<T extends { readonly environmentId: string }>(
  environments: ReadonlyArray<T>,
  currentId: string | null,
): T["environmentId"] | null {
  if (environments.length < 2) return null;
  const index = environments.findIndex((environment) => environment.environmentId === currentId);
  return environments[(index + 1) % environments.length]?.environmentId ?? null;
}

/**
 * Resolves conflicts between Escape-bound hardware commands so iPad Split View never registers
 * duplicate `UIKeyCommand.inputEscape` entries when a sidebar multi-select bar (`paletteDismiss`)
 * and a full-screen composer (`exitFullscreenComposer`) are mounted at the same time.
 */
export function resolveHardwareEscapeCommandOverlap(
  commands: ReadonlySet<HardwareKeyboardCommand>,
): Set<HardwareKeyboardCommand> {
  const next = new Set(commands);
  if (next.has("paletteDismiss")) {
    next.delete("exitFullscreenComposer");
  }
  return next;
}
