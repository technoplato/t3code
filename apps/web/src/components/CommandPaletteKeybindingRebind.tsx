import {
  defaultRulesForCommand,
  isCommandCustomized,
  isTombstoneKeybindingRule,
  type KeybindingRebindState,
} from "@t3tools/client-runtime/keybinding-rebind";
import type {
  KeybindingCommand,
  KeybindingShortcut,
  ResolvedKeybindingsConfig,
} from "@t3tools/contracts/keybindings";
import { Plural, T, useGT, useMessages, Var } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, KeyboardIcon, TriangleAlertIcon } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import { effectiveShortcutsForCommand, formatShortcutKeyParts } from "../keybindings";
import { cn } from "../lib/utils";
import {
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
  isRebindableCommandPaletteItem,
} from "./CommandPalette.logic";
import type { createPaletteHighlight } from "./CommandPaletteResults";
import { commandLabel, keybindingFromKeyboardEvent } from "./settings/KeybindingsSettings.logic";
import { Button } from "./ui/button";
import { CommandFooter } from "./ui/command";
import { Kbd, KbdGroup } from "./ui/kbd";

type PaletteHighlight = ReturnType<typeof createPaletteHighlight>;

function ShortcutPills({ shortcut }: { readonly shortcut: KeybindingShortcut }) {
  const parts = formatShortcutKeyParts(shortcut);
  return (
    <KbdGroup>
      {parts.map((part, index) => (
        <Kbd key={index === parts.length - 1 ? "key" : part}>{part}</Kbd>
      ))}
    </KbdGroup>
  );
}

function isBareEscape(event: KeyboardEvent<HTMLElement>): boolean {
  return (
    event.key === "Escape" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
  );
}

function isBareTab(event: KeyboardEvent<HTMLElement>): boolean {
  return (
    event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
  );
}

export function CommandPaletteRebindFooterHint(props: {
  readonly highlight: PaletteHighlight;
  readonly findActiveItem: (
    value: string | null,
  ) => CommandPaletteActionItem | CommandPaletteSubmenuItem | null;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly enabled: boolean;
}) {
  const show = useStore(props.highlight, ({ value }) => {
    if (!props.enabled) return false;
    return isRebindableCommandPaletteItem(props.findActiveItem(value));
  });
  if (!show) return null;
  const toggleShortcut = effectiveShortcutsForCommand(
    props.keybindings,
    "commandPalette.toggle",
  )[0];
  const parts = toggleShortcut
    ? formatShortcutKeyParts(toggleShortcut)
    : formatShortcutKeyParts({
        key: "k",
        modKey: true,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
      });
  return (
    <KbdGroup>
      {parts.map((part, index) => (
        <Kbd key={index === parts.length - 1 ? "key" : part}>{part}</Kbd>
      ))}
      <span>
        <T>Rebind shortcut</T>
      </span>
    </KbdGroup>
  );
}

export function CommandPaletteKeybindingRebindPanel(props: {
  readonly state: Exclude<KeybindingRebindState, { phase: "idle" }>;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly isSaving: boolean;
  readonly notice?: string | null;
  readonly resolveCommandLabel?: (command: KeybindingCommand) => string;
  readonly onCaptureKey: (key: string) => void;
  readonly onRemoveShortcut: () => void;
  readonly onResetToDefault: () => void;
  readonly onResolveWithRebind: () => void;
  readonly onResolveWithRemove: () => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const captureRef = useRef<HTMLDivElement | null>(null);
  const conflictRef = useRef<HTMLDivElement | null>(null);
  const [conflictOptionIndex, setConflictOptionIndex] = useState(0);

  const isCapturing = props.state.phase === "capturing";
  const targetCommand = props.state.target.command;
  const conflictKey = props.state.phase === "resolvingConflict" ? props.state.proposedKey : "";
  const [lastConflictSession, setLastConflictSession] = useState(`${targetCommand}:${conflictKey}`);
  const currentConflictSession = `${targetCommand}:${conflictKey}`;
  if (currentConflictSession !== lastConflictSession) {
    setLastConflictSession(currentConflictSession);
    if (conflictOptionIndex !== 0) {
      setConflictOptionIndex(0);
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- suppresses native Electron menu accelerators only while keybinding capture is active and restores them on unmount or phase change
  useEffect(() => {
    if (!isCapturing) return;
    void window.desktopBridge?.setKeybindingCaptureActive?.(true);
    return () => {
      void window.desktopBridge?.setKeybindingCaptureActive?.(false);
    };
  }, [isCapturing]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves keyboard focus into the active rebind capture or conflict chooser surface when entering that phase
  useEffect(() => {
    const focusTarget = isCapturing ? captureRef.current : conflictRef.current;
    if (focusTarget && currentConflictSession.length > 0) {
      focusTarget.focus();
    }
  }, [isCapturing, currentConflictSession]);

  if (props.state.phase === "capturing") {
    const { target } = props.state;
    const activeRule =
      target.currentRule && !isTombstoneKeybindingRule(target.currentRule)
        ? target.currentRule
        : null;
    const hasDefault = defaultRulesForCommand(target.command).length > 0;
    const canReset = hasDefault && isCommandCustomized(props.keybindings, target.command);

    const handleCaptureKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (isBareEscape(event)) {
        event.preventDefault();
        event.stopPropagation();
        if (!props.isSaving) {
          props.onCancel();
        }
        return;
      }
      if (isBareTab(event)) return;
      if (
        event.target instanceof HTMLButtonElement &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        (event.key === "Enter" || event.key === " ")
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (props.isSaving) return;
      const recorded = keybindingFromKeyboardEvent(event.nativeEvent, navigator.platform, {
        layoutCharacter: true,
      });
      if (!recorded) return;
      props.onCaptureKey(recorded);
    };

    return (
      <div
        ref={captureRef}
        tabIndex={-1}
        data-keybinding-capture=""
        data-testid="command-palette-keybinding-capture"
        className="flex flex-col outline-none"
        onKeyDown={handleCaptureKeyDown}
      >
        <div className="space-y-4 px-4 py-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              {target.displaced ? (
                <div className="text-xs font-medium text-muted-foreground">
                  <T>
                    Rebind conflict <Var>{target.displaced.index + 1}</Var> of{" "}
                    <Var>{target.displaced.total}</Var>
                  </T>
                </div>
              ) : (
                <div className="text-xs font-medium text-muted-foreground">
                  <T>Change keyboard shortcut</T>
                </div>
              )}
              <div className="truncate text-sm font-semibold text-foreground">{target.title}</div>
            </div>
            <div className="shrink-0">
              {activeRule ? (
                <ShortcutPills shortcut={activeRule.shortcut} />
              ) : (
                <span className="text-xs text-muted-foreground">
                  <T context="keyboard shortcut with no key assigned">Unassigned</T>
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-muted/25 px-4 py-6 text-center">
            <KeyboardIcon aria-hidden className="size-5 text-muted-foreground" />
            <div className="text-sm font-medium text-foreground">
              {props.isSaving ? <T>Saving shortcut…</T> : <T>Press new shortcut…</T>}
            </div>
            <div className="text-xs text-muted-foreground">
              <T>Press the key combination you want to assign, or press Esc to cancel.</T>
            </div>
          </div>

          {props.notice ? (
            <div role="status" className="text-xs text-destructive">
              {props.notice}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2">
            {activeRule ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={props.isSaving}
                onClick={props.onRemoveShortcut}
              >
                <T>Remove shortcut</T>
              </Button>
            ) : null}
            {canReset ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={props.isSaving}
                onClick={props.onResetToDefault}
              >
                <T>Reset to default</T>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={props.isSaving}
              onClick={props.onCancel}
            >
              {target.displaced ? <T>Skip</T> : <T>Cancel</T>}
            </Button>
          </div>
        </div>

        <CommandFooter>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
            <KbdGroup>
              <Kbd>Esc</Kbd>
              <span>{target.displaced ? <T>Skip</T> : <T>Cancel</T>}</span>
            </KbdGroup>
          </div>
        </CommandFooter>
      </div>
    );
  }

  const { target, proposedShortcut, conflicts } = props.state;
  const conflictNames = conflicts.map((conflict) =>
    props.resolveCommandLabel
      ? props.resolveCommandLabel(conflict.command)
      : commandLabel(conflict.command, messages),
  );
  const conflictCount = conflicts.length;

  const options = [
    {
      id: "rebind",
      label:
        conflictCount === 1 ? gt`Change conflicting shortcut` : gt`Change conflicting shortcuts`,
      description:
        conflictCount === 1
          ? gt`Assign this shortcut to ${{ command: target.title }} and pick a new shortcut for ${{ conflict: conflictNames[0] ?? "" }}.`
          : gt`Assign this shortcut to ${{ command: target.title }} and pick new shortcuts for the conflicting commands.`,
      run: props.onResolveWithRebind,
    },
    {
      id: "remove",
      label:
        conflictCount === 1 ? gt`Remove conflicting shortcut` : gt`Remove conflicting shortcuts`,
      description:
        conflictCount === 1
          ? gt`Assign this shortcut to ${{ command: target.title }} and unassign ${{ conflict: conflictNames[0] ?? "" }}.`
          : gt`Assign this shortcut to ${{ command: target.title }} and unassign the conflicting commands.`,
      run: props.onResolveWithRemove,
    },
    {
      id: "cancel",
      label: gt`Cancel`,
      description: gt`Keep existing shortcuts unchanged.`,
      run: props.onCancel,
    },
  ] as const;

  const handleConflictKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (isBareEscape(event)) {
      event.preventDefault();
      event.stopPropagation();
      if (!props.isSaving) {
        props.onCancel();
      }
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      setConflictOptionIndex((index) => (index + 1) % options.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      setConflictOptionIndex((index) => (index + options.length - 1) % options.length);
      return;
    }
    if (
      event.key === "Enter" &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (!props.isSaving) {
        options[conflictOptionIndex]?.run();
      }
    }
  };

  return (
    <div
      ref={conflictRef}
      tabIndex={-1}
      data-testid="command-palette-keybinding-conflict"
      className="flex flex-col outline-none"
      onKeyDown={handleConflictKeyDown}
    >
      <div className="space-y-3 px-4 py-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <TriangleAlertIcon aria-hidden className="size-4 shrink-0 text-warning" />
            <div className="min-w-0">
              <div className="text-sm font-semibold text-foreground">
                <T>Shortcut already assigned</T>
              </div>
              <div className="text-xs text-muted-foreground">
                <T>
                  <Plural
                    n={conflictCount}
                    one={
                      <>
                        Already used by <Var>{conflictNames.join(", ")}</Var>.
                      </>
                    }
                  >
                    Already used by <Var>{conflictNames.join(", ")}</Var>.
                  </Plural>
                </T>
              </div>
            </div>
          </div>
          <div className="shrink-0">
            <ShortcutPills shortcut={proposedShortcut} />
          </div>
        </div>

        <div role="listbox" aria-label={gt`Resolve shortcut conflict`} className="space-y-1">
          {options.map((option, index) => {
            const active = index === conflictOptionIndex;
            return (
              <button
                key={option.id}
                type="button"
                role="option"
                aria-selected={active}
                disabled={props.isSaving}
                onMouseMove={() => setConflictOptionIndex(index)}
                onClick={option.run}
                className={cn(
                  "flex w-full cursor-pointer flex-col items-start rounded-md px-3 py-2 text-left transition-colors outline-none",
                  active
                    ? "bg-accent text-accent-foreground"
                    : "text-foreground hover:bg-accent/60",
                  props.isSaving && "opacity-60",
                )}
              >
                <span className="text-sm font-medium">{option.label}</span>
                <span className="text-xs text-muted-foreground">{option.description}</span>
              </button>
            );
          })}
        </div>

        {props.notice ? (
          <div role="status" className="text-xs text-destructive">
            {props.notice}
          </div>
        ) : null}
      </div>

      <CommandFooter>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
          <KbdGroup>
            <Kbd>
              <ArrowUpIcon />
            </Kbd>
            <Kbd>
              <ArrowDownIcon />
            </Kbd>
            <span>
              <T>Navigate</T>
            </span>
          </KbdGroup>
          <KbdGroup>
            <Kbd>Enter</Kbd>
            <span>
              <T>Select</T>
            </span>
          </KbdGroup>
          <KbdGroup>
            <Kbd>Esc</Kbd>
            <span>
              <T>Cancel</T>
            </span>
          </KbdGroup>
        </div>
      </CommandFooter>
    </div>
  );
}
