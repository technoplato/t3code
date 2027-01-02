import type { KeybindingCommand, ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";

import { resolveShortcutCommand, type ShortcutMatchContext } from "../keybindings";
import { isEditableFocused } from "../lib/editableFocus";
import { eventDocument } from "../lib/ownerWindow";
import { isPreviewFocused } from "../lib/previewFocus";
import { isTerminalFocused } from "../lib/terminalFocus";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryServerKeybindingsAtom } from "../state/server";

/** Return `false` to let the next scope handle the event. */
export type CommandHandler = (event: KeyboardEvent) => boolean | void;

export type CommandHandlers = Partial<Record<KeybindingCommand, CommandHandler>>;

export interface CommandScopeOptions {
  /**
   * The window whose keys the scope hears, this page's by default. A thread pop-out's chat is
   * drawn in another window, which gets its own keys.
   */
  readonly view?: Window;
  /** Read at event time; a scope whose guard fails is skipped. */
  readonly when?: (event: KeyboardEvent) => boolean;
  /** When-clause context the dispatcher cannot know (terminalOpen, previewOpen), read at event time. */
  readonly context?: () => Partial<ShortcutMatchContext>;
  readonly keybindings?: () => ResolvedKeybindingsConfig;
  /** For shortcuts that are not keybinding commands (Escape, "/"); runs before command lookup. */
  readonly onKeyDown?: CommandHandler;
  /** Matches dynamic keybinding families (e.g. `captain.open.*`) without enumerating every ID. */
  readonly dynamicCommand?: {
    readonly match: (command: KeybindingCommand) => boolean;
    readonly handle: (command: KeybindingCommand, event: KeyboardEvent) => boolean | void;
  };
  /**
   * Run in the capture phase, ahead of focused widgets that consume the key
   * themselves (the terminal encodes Ctrl+Shift+T and stops propagation).
   */
  readonly capture?: boolean;
  /**
   * Hear every bubbling keydown after the scopes ran, with whether one of them
   * (or the page) consumed it. Observers never consume. For listeners that react to keys other
   * scopes may also handle, such as scroll keys.
   */
  readonly observe?: (event: KeyboardEvent, consumed: boolean) => void;
}

interface CommandScope {
  readonly commands: CommandHandlers;
  readonly options: CommandScopeOptions;
}

// Within each list the newest scope wins.
const globalScopes: CommandScope[] = [];
const captureScopes: CommandScope[] = [];
const observerScopes: CommandScope[] = [];

function readFocusContext(event: KeyboardEvent): Partial<ShortcutMatchContext> {
  const doc = eventDocument(event);
  return {
    terminalFocus: isTerminalFocused(doc),
    previewFocus: isPreviewFocused(doc),
    editableFocus: isEditableFocused(event.target),
    modelPickerOpen: isModelPickerOpen(doc),
  };
}

export function blockConfirmationShortcut(event: KeyboardEvent): boolean {
  const { target } = event;
  if (!(target instanceof Element) || !target.closest('[role="alertdialog"]')) return false;
  const activatesButton =
    target instanceof HTMLButtonElement &&
    !(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) &&
    (event.key === "Enter" || event.key === " ");
  if (!activatesButton) event.preventDefault();
  return true;
}

export function isInsideKeybindingCapture(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-keybinding-capture]") !== null;
}

function scopeCommandHandler(scope: CommandScope, event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return undefined;
  const { commands, options } = scope;
  const command = resolveShortcutCommand(
    event,
    options.keybindings?.() ?? appAtomRegistry.get(primaryServerKeybindingsAtom),
    {
      matchCommand: (candidate) =>
        commands[candidate] !== undefined || options.dynamicCommand?.match(candidate) === true,
      readContext: () => ({ ...readFocusContext(event), ...options.context?.() }),
    },
  );
  if (command === null) return undefined;
  const direct = commands[command];
  if (direct !== undefined) return direct;
  const dynamic = options.dynamicCommand;
  return dynamic?.match(command) ? (ev: KeyboardEvent) => dynamic.handle(command, ev) : undefined;
}

function runScope(scope: CommandScope, event: KeyboardEvent): boolean {
  const { options } = scope;
  if (options.when && !options.when(event)) return false;
  if (options.onKeyDown && options.onKeyDown(event) !== false) return true;
  const handler = scopeCommandHandler(scope, event);
  if (handler === undefined) return false;
  if (blockConfirmationShortcut(event)) return true;
  return handler(event) !== false;
}

/**
 * Whether a bubble-phase command is bound to this keydown, for widgets that would otherwise
 * consume it. Capture scopes have already run (and declined) by the time a widget sees it.
 */
export function hasCommandForKeyDown(event: KeyboardEvent): boolean {
  const view = event.view ?? window;
  return globalScopes.some(
    (scope) =>
      (scope.options.view ?? window) === view &&
      (!scope.options.when || scope.options.when(event)) &&
      scopeCommandHandler(scope, event) !== undefined,
  );
}

const hears = (scope: CommandScope, view: Window) => (scope.options.view ?? window) === view;

function runScopes(scopes: readonly CommandScope[], event: KeyboardEvent, view: Window): boolean {
  for (let index = scopes.length - 1; index >= 0; index -= 1) {
    if (event.defaultPrevented) return true;
    const scope = scopes[index];
    if (scope && hears(scope, view) && runScope(scope, event)) return true;
  }
  return false;
}

function dispatchCaptureKeyDown(event: KeyboardEvent, view: Window): void {
  if (isInsideKeybindingCapture(event.target)) return;
  runScopes(captureScopes, event, view);
}

function dispatchKeyDown(event: KeyboardEvent, view: Window): void {
  if (isInsideKeybindingCapture(event.target)) return;
  const consumed = runScopes(globalScopes, event, view) || event.defaultPrevented;
  for (const scope of observerScopes.slice()) {
    if (hears(scope, view)) scope.options.observe?.(event, consumed);
  }
}

const keydownWindows = new WeakSet<Window>();
function ensureKeydownListener(view: Window | undefined) {
  if (typeof window === "undefined") return;
  const target = view ?? window;
  if (keydownWindows.has(target)) return;
  keydownWindows.add(target);
  target.addEventListener("keydown", (event) => dispatchCaptureKeyDown(event, target), true);
  target.addEventListener("keydown", (event) => dispatchKeyDown(event, target));
}

function pushScope(list: CommandScope[], scope: CommandScope): () => void {
  ensureKeydownListener(scope.options.view);
  list.push(scope);
  return () => {
    const index = list.lastIndexOf(scope);
    if (index !== -1) list.splice(index, 1);
  };
}

/** App-global commands, registered once at module level or bootstrap. */
export function registerCommands(
  commands: CommandHandlers,
  options: CommandScopeOptions = {},
): () => void {
  const scopes = options.observe ? observerScopes : options.capture ? captureScopes : globalScopes;
  return pushScope(scopes, { commands, options });
}

/**
 * Runs this page's handler for an app-wide command whose key was pressed in a thread pop-out.
 * The caller names the command, so a key never reaches a command of the main window's own thread.
 */
export function runMainWindowCommand(command: KeybindingCommand, event: KeyboardEvent): boolean {
  for (let index = globalScopes.length - 1; index >= 0; index -= 1) {
    const scope = globalScopes[index];
    if (!scope || scope.options.view !== undefined) continue;
    const handler =
      scope.commands[command] ??
      (scope.options.dynamicCommand?.match(command)
        ? (ev: KeyboardEvent) => scope.options.dynamicCommand!.handle(command, ev)
        : undefined);
    if (!handler || (scope.options.when && !scope.options.when(event))) continue;
    if (handler(event) !== false) return true;
  }
  return false;
}

type MenuActionHandler = () => void;
const menuActionHandlers = new Map<string, MenuActionHandler[]>();
const pendingMenuActions = new Map<string, number>();
const PENDING_MENU_ACTION_TTL_MS = 15_000;
let menuActionInstalled = false;

export function dispatchMenuAction(action: string): void {
  const handler = menuActionHandlers.get(action)?.at(-1);
  if (handler !== undefined) {
    pendingMenuActions.delete(action);
    handler();
    return;
  }
  pendingMenuActions.set(action, Date.now());
}

function ensureMenuActionListener() {
  if (menuActionInstalled || typeof window === "undefined") return;
  const bridge = window.desktopBridge;
  if (typeof bridge?.onMenuAction !== "function") return;
  menuActionInstalled = true;
  bridge.onMenuAction(dispatchMenuAction);
}

/** Desktop menu actions; the newest handler for an action wins and drains queued cold-start actions. */
export function registerMenuAction(action: string, handler: MenuActionHandler): () => void {
  ensureMenuActionListener();
  const handlers = menuActionHandlers.get(action) ?? [];
  const wasEmpty = handlers.length === 0;
  handlers.push(handler);
  menuActionHandlers.set(action, handlers);
  if (wasEmpty) {
    const queuedAt = pendingMenuActions.get(action);
    if (queuedAt !== undefined) {
      pendingMenuActions.delete(action);
      if (Date.now() - queuedAt <= PENDING_MENU_ACTION_TTL_MS) {
        handler();
      }
    }
  }
  return () => {
    const index = handlers.lastIndexOf(handler);
    if (index !== -1) handlers.splice(index, 1);
  };
}
