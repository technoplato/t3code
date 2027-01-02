import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  CAPTAIN_OPEN_COMMAND_PREFIX,
  MAX_CAPTAIN_THREAD_ID_LENGTH,
  type CaptainOpenKeybindingCommand,
  type KeybindingCommand,
  type KeybindingShortcut,
  type KeybindingWhenNode,
  type ResolvedKeybindingRule,
  type ResolvedKeybindingsConfig,
  THREAD_JUMP_KEYBINDING_COMMANDS,
} from "@t3tools/contracts/keybindings";
import type { CaptainKind } from "@t3tools/contracts/orchestrationV2";
import type {
  ServerConfig,
  ServerRemoveKeybindingInput,
  ServerUpsertKeybindingInput,
} from "@t3tools/contracts/server";
import {
  DEFAULT_RESOLVED_KEYBINDINGS,
  isMacPlatform,
  parseKeybindingShortcut,
  parseKeybindingWhenExpression,
} from "@t3tools/shared/keybindings";
import { threadRecentUse, type ThreadSearchSubject } from "@t3tools/shared/paletteSearch";

export const DEFAULT_CAPTAIN_KEYBINDING_WHEN = "!terminalFocus" as const;
export const DEFAULT_UNMODIFIED_CAPTAIN_KEYBINDING_WHEN =
  "!terminalFocus && !editableFocus" as const;

const CAPTAIN_THREAD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:_-]*$/;

export function captainOpenCommandForThreadId(
  threadId: string,
): CaptainOpenKeybindingCommand | null {
  if (
    threadId.length === 0 ||
    threadId.length > MAX_CAPTAIN_THREAD_ID_LENGTH ||
    !CAPTAIN_THREAD_ID_PATTERN.test(threadId)
  ) {
    return null;
  }
  return `${CAPTAIN_OPEN_COMMAND_PREFIX}${threadId}` as CaptainOpenKeybindingCommand;
}

export function captainThreadIdFromCommand(command: string): ThreadId | null {
  if (!command.startsWith(CAPTAIN_OPEN_COMMAND_PREFIX)) return null;
  const suffix = command.slice(CAPTAIN_OPEN_COMMAND_PREFIX.length);
  if (
    suffix.length === 0 ||
    suffix.length > MAX_CAPTAIN_THREAD_ID_LENGTH ||
    !CAPTAIN_THREAD_ID_PATTERN.test(suffix)
  ) {
    return null;
  }
  return ThreadId.make(suffix);
}

export function isCaptainOpenKeybindingCommand(
  command: string,
): command is CaptainOpenKeybindingCommand {
  return captainThreadIdFromCommand(command) !== null;
}

export function isDefaultCaptainKeybindingWhen(when: string): boolean {
  const trimmed = when.trim();
  return (
    trimmed === DEFAULT_CAPTAIN_KEYBINDING_WHEN ||
    trimmed === DEFAULT_UNMODIFIED_CAPTAIN_KEYBINDING_WHEN
  );
}

export function defaultCaptainWhenForKey(key: string): string {
  const shortcut = parseKeybindingShortcut(key);
  if (shortcut && !shortcut.modKey && !shortcut.metaKey && !shortcut.ctrlKey && !shortcut.altKey) {
    return DEFAULT_UNMODIFIED_CAPTAIN_KEYBINDING_WHEN;
  }
  return DEFAULT_CAPTAIN_KEYBINDING_WHEN;
}

export interface KeybindingsSourceEntry {
  readonly environmentId: EnvironmentId;
  readonly connected?: boolean | undefined;
  readonly serverConfig:
    | Pick<ServerConfig, "keybindings" | "captainKeybindings">
    | null
    | undefined;
}

/**
 * Selects the active server supplying keybindings (preferring `preferredEnvironmentId`, then the
 * first connected server with a loaded config, then any loaded config). Keeps Command Palette
 * badges, rebind capability checks, and native hardware keyboard overrides aligned.
 */
export function selectPrimaryKeybindingsSource<T extends KeybindingsSourceEntry>(
  entries: Iterable<T>,
  preferredEnvironmentId?: EnvironmentId | null,
): T | null {
  let fallbackWithConfig: T | null = null;
  let connectedWithConfig: T | null = null;
  for (const entry of entries) {
    if (entry.serverConfig == null) continue;
    if (preferredEnvironmentId != null && entry.environmentId === preferredEnvironmentId) {
      return entry;
    }
    if (fallbackWithConfig === null) {
      fallbackWithConfig = entry;
    }
    if (entry.connected === true && connectedWithConfig === null) {
      connectedWithConfig = entry;
    }
  }
  return connectedWithConfig ?? fallbackWithConfig;
}

export function keybindingOpsIncludeCaptainCommand(
  ops: ReadonlyArray<KeybindingMutationOp>,
): boolean {
  return ops.some((op) => isCaptainOpenKeybindingCommand(op.input.command));
}

export interface PaletteCaptainSortable {
  readonly captainKind?: CaptainKind | undefined;
  readonly title?: string | undefined;
  readonly threadSearch?: Pick<ThreadSearchSubject, "activityAt" | "opens" | "settled"> | undefined;
}

/** Empty-query captain order shared by web and mobile: chief, active, recency, title. */
export function compareCaptainsForPalette(
  left: PaletteCaptainSortable,
  right: PaletteCaptainSortable,
): number {
  const chiefDelta = Number(right.captainKind === "chief") - Number(left.captainKind === "chief");
  if (chiefDelta !== 0) return chiefDelta;
  const settledDelta =
    Number(left.threadSearch?.settled === true) - Number(right.threadSearch?.settled === true);
  if (settledDelta !== 0) return settledDelta;
  const recencyDelta =
    (right.threadSearch ? threadRecentUse(right.threadSearch) : 0) -
    (left.threadSearch ? threadRecentUse(left.threadSearch) : 0);
  if (recencyDelta !== 0) return recencyDelta;
  return (left.title ?? "").localeCompare(right.title ?? "");
}

export type CaptainShortcutTarget<T> =
  | { readonly kind: "captain"; readonly thread: T }
  | { readonly kind: "unpromoted"; readonly thread: T }
  | { readonly kind: "unavailable" };

/** Resolves a `captain.open.<threadId>` target across all connected visible thread shells. */
export function resolveCaptainShortcutTarget<
  T extends { readonly id: string; readonly captain?: unknown | null },
>(threads: ReadonlyArray<T>, threadId: ThreadId): CaptainShortcutTarget<T> {
  const activeCaptain = threads.find((thread) => thread.id === threadId && thread.captain != null);
  if (activeCaptain) {
    return { kind: "captain", thread: activeCaptain };
  }
  const existingThread = threads.find((thread) => thread.id === threadId);
  if (existingThread) {
    return { kind: "unpromoted", thread: existingThread };
  }
  return { kind: "unavailable" };
}

export type KeybindingMutationOp =
  | { readonly kind: "upsert"; readonly input: ServerUpsertKeybindingInput }
  | { readonly kind: "remove"; readonly input: ServerRemoveKeybindingInput };

export interface KeybindingConflict {
  readonly command: KeybindingCommand;
  readonly rule: ResolvedKeybindingRule;
  readonly key: string;
  readonly when: string;
}

export interface KeybindingRebindTarget {
  readonly command: KeybindingCommand;
  readonly title: string;
  readonly currentRule: ResolvedKeybindingRule | null;
  readonly when?: string | undefined;
  readonly displaced?: {
    readonly index: number;
    readonly total: number;
  };
}

export type KeybindingRebindState =
  | { readonly phase: "idle" }
  | {
      readonly phase: "capturing";
      readonly target: KeybindingRebindTarget;
      readonly queue: ReadonlyArray<KeybindingRebindTarget>;
    }
  | {
      readonly phase: "resolvingConflict";
      readonly target: KeybindingRebindTarget;
      readonly proposedKey: string;
      readonly proposedShortcut: KeybindingShortcut;
      readonly conflicts: ReadonlyArray<KeybindingConflict>;
      readonly queue: ReadonlyArray<KeybindingRebindTarget>;
    };

export const IDLE_KEYBINDING_REBIND_STATE: KeybindingRebindState = { phase: "idle" };

export function shortcutToKeybindingInputString(shortcut: KeybindingShortcut): string {
  const parts: string[] = [];
  if (shortcut.modKey) parts.push("mod");
  if (shortcut.metaKey) parts.push("meta");
  if (shortcut.ctrlKey) parts.push("ctrl");
  if (shortcut.altKey) parts.push("alt");
  if (shortcut.shiftKey) parts.push("shift");
  parts.push(shortcut.key === " " ? "space" : shortcut.key === "escape" ? "esc" : shortcut.key);
  return parts.join("+");
}

function wrapWhenNode(node: KeybindingWhenNode): string {
  if (node.type === "identifier" || node.type === "not") return whenNodeToExpressionString(node);
  return `(${whenNodeToExpressionString(node)})`;
}

export function whenNodeToExpressionString(node: KeybindingWhenNode | undefined): string {
  if (!node) return "";
  switch (node.type) {
    case "identifier":
      return node.name;
    case "not":
      return `!${wrapWhenNode(node.node)}`;
    case "and":
      return `${wrapWhenNode(node.left)} && ${wrapWhenNode(node.right)}`;
    case "or":
      return `${wrapWhenNode(node.left)} || ${wrapWhenNode(node.right)}`;
  }
}

export function isTombstoneKeybindingRule(rule: ResolvedKeybindingRule): boolean {
  return whenNodeToExpressionString(rule.whenAst) === "false";
}

export function canonicalShortcutKey(shortcut: KeybindingShortcut, platform: string): string {
  const useMetaForMod = isMacPlatform(platform);
  const metaKey = shortcut.metaKey || (shortcut.modKey && useMetaForMod);
  const ctrlKey = shortcut.ctrlKey || (shortcut.modKey && !useMetaForMod);
  return [
    shortcut.key,
    metaKey ? "meta" : "",
    ctrlKey ? "ctrl" : "",
    shortcut.shiftKey ? "shift" : "",
    shortcut.altKey ? "alt" : "",
  ].join("|");
}

function collectWhenIdentifiers(
  node: KeybindingWhenNode | undefined,
  identifiers: Set<string>,
): void {
  if (!node) return;
  switch (node.type) {
    case "identifier":
      if (node.name !== "true" && node.name !== "false") {
        identifiers.add(node.name);
      }
      return;
    case "not":
      collectWhenIdentifiers(node.node, identifiers);
      return;
    case "and":
    case "or":
      collectWhenIdentifiers(node.left, identifiers);
      collectWhenIdentifiers(node.right, identifiers);
      return;
  }
}

function evalWhenNode(
  node: KeybindingWhenNode | undefined,
  assignment: ReadonlyMap<string, boolean>,
): boolean {
  if (!node) return true;
  switch (node.type) {
    case "identifier":
      if (node.name === "true") return true;
      if (node.name === "false") return false;
      return assignment.get(node.name) ?? false;
    case "not":
      return !evalWhenNode(node.node, assignment);
    case "and":
      return evalWhenNode(node.left, assignment) && evalWhenNode(node.right, assignment);
    case "or":
      return evalWhenNode(node.left, assignment) || evalWhenNode(node.right, assignment);
  }
}

/**
 * Exact overlap check between two `when` clauses.
 * Evaluates joint satisfiability when the clauses reference at most 8 distinct variables,
 * eliminating false conflicts between mutually exclusive contexts such as `terminalFocus` vs
 * `!terminalFocus` while catching partial overlaps like `!terminalFocus` vs `!terminalFocus && !previewFocus`.
 */
export function whenClausesOverlap(
  leftWhen: string,
  rightWhen: string,
  platform?: string,
): boolean {
  const leftTrimmed = leftWhen.trim();
  const rightTrimmed = rightWhen.trim();
  if (leftTrimmed === "false" || rightTrimmed === "false") return false;

  const leftAst = leftTrimmed.length > 0 ? parseKeybindingWhenExpression(leftTrimmed) : undefined;
  const rightAst =
    rightTrimmed.length > 0 ? parseKeybindingWhenExpression(rightTrimmed) : undefined;
  if (leftTrimmed.length > 0 && leftAst === null) {
    return leftTrimmed === rightTrimmed || rightTrimmed.length === 0 || rightTrimmed === "true";
  }
  if (rightTrimmed.length > 0 && rightAst === null) {
    return leftTrimmed === rightTrimmed || leftTrimmed.length === 0 || leftTrimmed === "true";
  }

  const identifiers = new Set<string>();
  collectWhenIdentifiers(leftAst ?? undefined, identifiers);
  collectWhenIdentifiers(rightAst ?? undefined, identifiers);

  const fixed = new Map<string, boolean>();
  if (platform !== undefined) {
    fixed.set("isMac", isMacPlatform(platform));
    identifiers.delete("isMac");
  }

  const free = [...identifiers];
  if (free.length > 8) {
    const always = (when: string) => when.length === 0 || when === "true";
    return always(leftTrimmed) || always(rightTrimmed) || leftTrimmed === rightTrimmed;
  }

  const limit = 1 << free.length;
  const assignment = new Map<string, boolean>(fixed);
  for (let mask = 0; mask < limit; mask += 1) {
    for (let bit = 0; bit < free.length; bit += 1) {
      assignment.set(free[bit]!, (mask & (1 << bit)) !== 0);
    }
    if (
      evalWhenNode(leftAst ?? undefined, assignment) &&
      evalWhenNode(rightAst ?? undefined, assignment)
    ) {
      return true;
    }
  }
  return false;
}

function sameResolvedRule(left: ResolvedKeybindingRule, right: ResolvedKeybindingRule): boolean {
  return (
    left.command === right.command &&
    shortcutToKeybindingInputString(left.shortcut) ===
      shortcutToKeybindingInputString(right.shortcut) &&
    whenNodeToExpressionString(left.whenAst) === whenNodeToExpressionString(right.whenAst)
  );
}

export function ruleToRemoveInput(rule: ResolvedKeybindingRule): ServerRemoveKeybindingInput {
  const key = shortcutToKeybindingInputString(rule.shortcut);
  const when = whenNodeToExpressionString(rule.whenAst);
  return when.length > 0 ? { command: rule.command, key, when } : { command: rule.command, key };
}

export function defaultRulesForCommand(
  command: KeybindingCommand,
): ReadonlyArray<ResolvedKeybindingRule> {
  return DEFAULT_RESOLVED_KEYBINDINGS.filter((rule) => rule.command === command);
}

export function primaryRuleForCommand(
  keybindings: ResolvedKeybindingsConfig,
  command: KeybindingCommand,
): ResolvedKeybindingRule | null {
  for (let index = keybindings.length - 1; index >= 0; index -= 1) {
    const rule = keybindings[index];
    if (rule && rule.command === command && !isTombstoneKeybindingRule(rule)) {
      return rule;
    }
  }
  return null;
}

export function tombstoneRuleForCommand(
  keybindings: ResolvedKeybindingsConfig,
  command: KeybindingCommand,
): ResolvedKeybindingRule | null {
  for (let index = keybindings.length - 1; index >= 0; index -= 1) {
    const rule = keybindings[index];
    if (rule && rule.command === command && isTombstoneKeybindingRule(rule)) {
      return rule;
    }
  }
  return null;
}

export function isCommandCustomized(
  keybindings: ResolvedKeybindingsConfig,
  command: KeybindingCommand,
): boolean {
  const current = keybindings.filter((rule) => rule.command === command);
  const defaults = defaultRulesForCommand(command);
  if (current.length !== defaults.length) return true;
  return current.some((rule, index) => !sameResolvedRule(rule, defaults[index]!));
}

function defaultKeyForRule(
  command: KeybindingCommand,
  target: ResolvedKeybindingRule,
): ResolvedKeybindingRule | null {
  const defaults = defaultRulesForCommand(command);
  if (defaults.length === 0) return null;
  const targetKey = shortcutToKeybindingInputString(target.shortcut);
  return (
    defaults.find((rule) => sameResolvedRule(rule, target)) ??
    defaults.find((rule) => shortcutToKeybindingInputString(rule.shortcut) === targetKey) ??
    defaults[0] ??
    null
  );
}

/**
 * Plans the mutation needed to cleanly unbind `target` without allowing
 * `mergeWithDefaultKeybindings` to resurrect a stock default binding.
 */
export function planUnbindKeybinding(
  keybindings: ResolvedKeybindingsConfig,
  target: ResolvedKeybindingRule,
): KeybindingMutationOp {
  const defaults = defaultRulesForCommand(target.command);
  const removeTarget = ruleToRemoveInput(target);

  if (defaults.length === 0) {
    return { kind: "remove", input: removeTarget };
  }

  const isExactDefault = defaults.some((rule) => sameResolvedRule(rule, target));
  const otherActiveRules = keybindings.filter(
    (rule) =>
      rule.command === target.command &&
      !isTombstoneKeybindingRule(rule) &&
      !sameResolvedRule(rule, target),
  );

  // An inherited default may not exist in keybindings.json, and removing the last active rule for
  // a command with defaults would let mergeWithDefaultKeybindings resurrect all defaults.
  if (isExactDefault || otherActiveRules.length === 0) {
    const matchedDefault = defaultKeyForRule(target.command, target) ?? defaults[0]!;
    const defaultKey = shortcutToKeybindingInputString(matchedDefault.shortcut);
    return {
      kind: "upsert",
      input: {
        command: target.command,
        key: defaultKey,
        when: "false",
        replace: removeTarget,
      },
    };
  }

  return { kind: "remove", input: removeTarget };
}

function resolveEffectiveWhenForAssign(
  keybindings: ResolvedKeybindingsConfig,
  input: {
    readonly command: KeybindingCommand;
    readonly key?: string | undefined;
    readonly when?: string | undefined;
    readonly replace?: ResolvedKeybindingRule | null | undefined;
  },
): string | undefined {
  const isCaptain = isCaptainOpenKeybindingCommand(input.command);
  if (input.when !== undefined) {
    const trimmed = input.when.trim();
    if (isCaptain && isDefaultCaptainKeybindingWhen(trimmed) && input.key !== undefined) {
      return defaultCaptainWhenForKey(input.key);
    }
    return trimmed.length > 0 ? trimmed : undefined;
  }
  const replaceRule =
    input.replace !== undefined
      ? input.replace
      : (primaryRuleForCommand(keybindings, input.command) ??
        tombstoneRuleForCommand(keybindings, input.command));
  if (replaceRule && !isTombstoneKeybindingRule(replaceRule)) {
    const existingWhen = whenNodeToExpressionString(replaceRule.whenAst);
    if (isCaptain && isDefaultCaptainKeybindingWhen(existingWhen) && input.key !== undefined) {
      return defaultCaptainWhenForKey(input.key);
    }
    return existingWhen.length > 0 ? existingWhen : undefined;
  }
  const defaultRule =
    (replaceRule ? defaultKeyForRule(input.command, replaceRule) : null) ??
    defaultRulesForCommand(input.command)[0] ??
    null;
  if (!defaultRule) {
    if (isCaptain) {
      return input.key !== undefined
        ? defaultCaptainWhenForKey(input.key)
        : DEFAULT_CAPTAIN_KEYBINDING_WHEN;
    }
    return undefined;
  }
  const defaultWhen = whenNodeToExpressionString(defaultRule.whenAst);
  return defaultWhen.length > 0 ? defaultWhen : undefined;
}

export function planAssignKeybinding(
  keybindings: ResolvedKeybindingsConfig,
  input: {
    readonly command: KeybindingCommand;
    readonly key: string;
    readonly when?: string | undefined;
    readonly replace?: ResolvedKeybindingRule | null | undefined;
  },
): KeybindingMutationOp {
  const replaceRule =
    input.replace !== undefined
      ? input.replace
      : (primaryRuleForCommand(keybindings, input.command) ??
        tombstoneRuleForCommand(keybindings, input.command));
  const resolvedWhen = resolveEffectiveWhenForAssign(keybindings, {
    command: input.command,
    key: input.key,
    when: input.when,
    replace: replaceRule,
  });
  return {
    kind: "upsert",
    input: {
      command: input.command,
      key: input.key.trim(),
      ...(resolvedWhen !== undefined ? { when: resolvedWhen } : {}),
      ...(replaceRule ? { replace: ruleToRemoveInput(replaceRule) } : {}),
    },
  };
}

export function planResetKeybindingToDefault(
  keybindings: ResolvedKeybindingsConfig,
  command: KeybindingCommand,
  target?: ResolvedKeybindingRule | null,
): KeybindingMutationOp | null {
  const currentRule =
    target !== undefined
      ? target
      : (primaryRuleForCommand(keybindings, command) ??
        tombstoneRuleForCommand(keybindings, command));
  const matchedDefault =
    (currentRule ? defaultKeyForRule(command, currentRule) : null) ??
    defaultRulesForCommand(command)[0] ??
    null;
  if (!matchedDefault) return null;

  const defaultKey = shortcutToKeybindingInputString(matchedDefault.shortcut);
  const defaultWhen = whenNodeToExpressionString(matchedDefault.whenAst);
  return {
    kind: "upsert",
    input: {
      command,
      key: defaultKey,
      ...(defaultWhen.length > 0 ? { when: defaultWhen } : {}),
      ...(currentRule ? { replace: ruleToRemoveInput(currentRule) } : {}),
    },
  };
}

export function findConflictingBindings(
  keybindings: ResolvedKeybindingsConfig,
  input: {
    readonly command: KeybindingCommand;
    readonly key: string;
    readonly when?: string | undefined;
    readonly replace?: ResolvedKeybindingRule | null | undefined;
    readonly platform: string;
  },
): ReadonlyArray<KeybindingConflict> {
  const proposedShortcut = parseKeybindingShortcut(input.key);
  if (!proposedShortcut) return [];
  const proposedCanonical = canonicalShortcutKey(proposedShortcut, input.platform);
  const effectiveWhen =
    resolveEffectiveWhenForAssign(keybindings, {
      command: input.command,
      key: input.key,
      when: input.when,
      replace: input.replace,
    }) ?? "";
  if (effectiveWhen === "false") return [];

  const conflicts: KeybindingConflict[] = [];
  const seen = new Set<string>();
  for (const rule of keybindings) {
    if (rule.command === input.command) continue;
    if (isTombstoneKeybindingRule(rule)) continue;
    if (canonicalShortcutKey(rule.shortcut, input.platform) !== proposedCanonical) continue;
    const ruleWhen = whenNodeToExpressionString(rule.whenAst);
    if (!whenClausesOverlap(ruleWhen, effectiveWhen, input.platform)) continue;
    const key = shortcutToKeybindingInputString(rule.shortcut);
    const dedupeKey = `${rule.command}\u0000${key}\u0000${ruleWhen}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    conflicts.push({
      command: rule.command,
      rule,
      key,
      when: ruleWhen,
    });
  }
  return conflicts;
}

function applyUnbindLocally(
  keybindings: ResolvedKeybindingsConfig,
  target: ResolvedKeybindingRule,
  op: KeybindingMutationOp,
): ResolvedKeybindingsConfig {
  const remaining = keybindings.filter((rule) => !sameResolvedRule(rule, target));
  if (op.kind === "remove") return remaining;
  const shortcut = parseKeybindingShortcut(op.input.key) ?? target.shortcut;
  const whenAst = op.input.when
    ? (parseKeybindingWhenExpression(op.input.when) ?? undefined)
    : undefined;
  return [
    ...remaining,
    {
      command: op.input.command,
      shortcut,
      ...(whenAst ? { whenAst } : {}),
    },
  ];
}

export function planResolveConflictsRemove(
  keybindings: ResolvedKeybindingsConfig,
  input: {
    readonly targetCommand: KeybindingCommand;
    readonly proposedKey: string;
    readonly targetWhen?: string | undefined;
    readonly replace?: ResolvedKeybindingRule | null | undefined;
    readonly conflicts: ReadonlyArray<KeybindingConflict>;
  },
): ReadonlyArray<KeybindingMutationOp> {
  const ops: KeybindingMutationOp[] = [];
  let simulated = keybindings;
  for (const conflict of input.conflicts) {
    const unbindOp = planUnbindKeybinding(simulated, conflict.rule);
    ops.push(unbindOp);
    simulated = applyUnbindLocally(simulated, conflict.rule, unbindOp);
  }
  ops.push(
    planAssignKeybinding(simulated, {
      command: input.targetCommand,
      key: input.proposedKey,
      when: input.targetWhen,
      replace: input.replace,
    }),
  );
  return ops;
}

export function planResolveConflictsRebind(
  keybindings: ResolvedKeybindingsConfig,
  input: {
    readonly targetCommand: KeybindingCommand;
    readonly proposedKey: string;
    readonly targetWhen?: string | undefined;
    readonly replace?: ResolvedKeybindingRule | null | undefined;
    readonly conflicts: ReadonlyArray<KeybindingConflict>;
    readonly resolveTitle: (command: KeybindingCommand) => string;
  },
): {
  readonly ops: ReadonlyArray<KeybindingMutationOp>;
  readonly displacedTargets: ReadonlyArray<KeybindingRebindTarget>;
} {
  const ops: KeybindingMutationOp[] = [];
  const displacedTargets: KeybindingRebindTarget[] = [];
  const total = input.conflicts.length;
  let simulated = keybindings;
  for (const [index, conflict] of input.conflicts.entries()) {
    const unbindOp = planUnbindKeybinding(simulated, conflict.rule);
    ops.push(unbindOp);
    simulated = applyUnbindLocally(simulated, conflict.rule, unbindOp);
    let currentRule: ResolvedKeybindingRule | null = null;
    if (unbindOp.kind === "upsert") {
      const shortcut = parseKeybindingShortcut(unbindOp.input.key) ?? conflict.rule.shortcut;
      const whenAst = unbindOp.input.when
        ? (parseKeybindingWhenExpression(unbindOp.input.when) ?? undefined)
        : undefined;
      currentRule = {
        command: unbindOp.input.command,
        shortcut,
        ...(whenAst ? { whenAst } : {}),
      };
    }
    const preserveDisplacedWhen =
      conflict.when.length > 0 &&
      !(
        isCaptainOpenKeybindingCommand(conflict.command) &&
        isDefaultCaptainKeybindingWhen(conflict.when)
      );
    displacedTargets.push({
      command: conflict.command,
      title: input.resolveTitle(conflict.command),
      currentRule,
      when: preserveDisplacedWhen ? conflict.when : undefined,
      displaced: { index, total },
    });
  }
  ops.push(
    planAssignKeybinding(simulated, {
      command: input.targetCommand,
      key: input.proposedKey,
      when: input.targetWhen,
      replace: input.replace,
    }),
  );
  return { ops, displacedTargets };
}

function advanceQueue(queue: ReadonlyArray<KeybindingRebindTarget>): KeybindingRebindState {
  const next = queue[0];
  if (!next) return IDLE_KEYBINDING_REBIND_STATE;
  return {
    phase: "capturing",
    target: next,
    queue: queue.slice(1),
  };
}

export function startKeybindingCapture(
  keybindings: ResolvedKeybindingsConfig,
  input: {
    readonly command: KeybindingCommand;
    readonly title: string;
    readonly when?: string | undefined;
  },
): Extract<KeybindingRebindState, { phase: "capturing" }> {
  const currentRule =
    primaryRuleForCommand(keybindings, input.command) ??
    tombstoneRuleForCommand(keybindings, input.command);
  return {
    phase: "capturing",
    target: {
      command: input.command,
      title: input.title,
      currentRule,
      when: input.when,
    },
    queue: [],
  };
}

export function receiveCapturedShortcut(
  state: KeybindingRebindState,
  keybindings: ResolvedKeybindingsConfig,
  input: {
    readonly key: string;
    readonly platform: string;
  },
): {
  readonly state: KeybindingRebindState;
  readonly ops: ReadonlyArray<KeybindingMutationOp>;
} {
  if (state.phase !== "capturing") {
    return { state, ops: [] };
  }
  const proposedShortcut = parseKeybindingShortcut(input.key);
  if (!proposedShortcut) {
    return { state, ops: [] };
  }
  const normalizedKey = shortcutToKeybindingInputString(proposedShortcut);
  const currentActive =
    state.target.currentRule && !isTombstoneKeybindingRule(state.target.currentRule)
      ? state.target.currentRule
      : null;

  // Self-rebinding to the exact same canonical shortcut is a no-op.
  if (
    currentActive &&
    canonicalShortcutKey(currentActive.shortcut, input.platform) ===
      canonicalShortcutKey(proposedShortcut, input.platform)
  ) {
    return { state: advanceQueue(state.queue), ops: [] };
  }

  const conflicts = findConflictingBindings(keybindings, {
    command: state.target.command,
    key: normalizedKey,
    when: state.target.when,
    replace: state.target.currentRule,
    platform: input.platform,
  });

  if (conflicts.length > 0) {
    return {
      state: {
        phase: "resolvingConflict",
        target: state.target,
        proposedKey: normalizedKey,
        proposedShortcut,
        conflicts,
        queue: state.queue,
      },
      ops: [],
    };
  }

  const assignOp = planAssignKeybinding(keybindings, {
    command: state.target.command,
    key: normalizedKey,
    when: state.target.when,
    replace: state.target.currentRule,
  });
  return {
    state: advanceQueue(state.queue),
    ops: [assignOp],
  };
}

export function resolveConflictWithRemove(
  state: KeybindingRebindState,
  keybindings: ResolvedKeybindingsConfig,
): {
  readonly state: KeybindingRebindState;
  readonly ops: ReadonlyArray<KeybindingMutationOp>;
} {
  if (state.phase !== "resolvingConflict") {
    return { state, ops: [] };
  }
  const ops = planResolveConflictsRemove(keybindings, {
    targetCommand: state.target.command,
    proposedKey: state.proposedKey,
    targetWhen: state.target.when,
    replace: state.target.currentRule,
    conflicts: state.conflicts,
  });
  return {
    state: advanceQueue(state.queue),
    ops,
  };
}

export function resolveConflictWithRebind(
  state: KeybindingRebindState,
  keybindings: ResolvedKeybindingsConfig,
  resolveTitle: (command: KeybindingCommand) => string,
): {
  readonly state: KeybindingRebindState;
  readonly ops: ReadonlyArray<KeybindingMutationOp>;
} {
  if (state.phase !== "resolvingConflict") {
    return { state, ops: [] };
  }
  const { ops, displacedTargets } = planResolveConflictsRebind(keybindings, {
    targetCommand: state.target.command,
    proposedKey: state.proposedKey,
    targetWhen: state.target.when,
    replace: state.target.currentRule,
    conflicts: state.conflicts,
    resolveTitle,
  });
  return {
    state: advanceQueue([...displacedTargets, ...state.queue]),
    ops,
  };
}

export function unbindCurrentRebindTarget(
  state: KeybindingRebindState,
  keybindings: ResolvedKeybindingsConfig,
): {
  readonly state: KeybindingRebindState;
  readonly ops: ReadonlyArray<KeybindingMutationOp>;
} {
  if (state.phase !== "capturing") {
    return { state, ops: [] };
  }
  const activeRule =
    state.target.currentRule && !isTombstoneKeybindingRule(state.target.currentRule)
      ? state.target.currentRule
      : primaryRuleForCommand(keybindings, state.target.command);
  if (!activeRule) {
    return { state: advanceQueue(state.queue), ops: [] };
  }
  return {
    state: advanceQueue(state.queue),
    ops: [planUnbindKeybinding(keybindings, activeRule)],
  };
}

export function resetCurrentRebindTarget(
  state: KeybindingRebindState,
  keybindings: ResolvedKeybindingsConfig,
): {
  readonly state: KeybindingRebindState;
  readonly ops: ReadonlyArray<KeybindingMutationOp>;
} {
  if (state.phase !== "capturing") {
    return { state, ops: [] };
  }
  const op = planResetKeybindingToDefault(
    keybindings,
    state.target.command,
    state.target.currentRule,
  );
  return {
    state: advanceQueue(state.queue),
    ops: op ? [op] : [],
  };
}

export function cancelKeybindingRebind(state: KeybindingRebindState): KeybindingRebindState {
  if (state.phase === "idle") return state;
  if (state.phase === "resolvingConflict" && state.target.displaced !== undefined) {
    return {
      phase: "capturing",
      target: state.target,
      queue: state.queue,
    };
  }
  if (state.phase === "capturing" && state.target.displaced !== undefined) {
    return advanceQueue(state.queue);
  }
  return IDLE_KEYBINDING_REBIND_STATE;
}

export const MOBILE_PALETTE_KEYBINDING_MAP = {
  commandPalette: "commandPalette.toggle",
  newTask: "chat.new",
  newThread: "chat.newLocal",
  newWindow: "window.new",
  focusSearch: "chat.find",
  back: "navigation.back",
  files: "filePicker.toggle",
  terminal: "terminal.toggle",
  review: "diff.toggle",
  copyThreadReference: "thread.copyReference",
  toggleSidebar: "sidebar.toggle",
  toggleInspector: "rightPanel.toggle",
  toggleFullscreenComposer: "composer.toggleFullscreen",
  toggleCaptainThreads: "captain.toggleThreads",
  toggleTandemListen: "composer.tandemListen",
  cycleHost: "composer.cycleHost",
  previousMessage: "chat.previousMessage",
  nextMessage: "chat.nextMessage",
  jumpToLastRead: "chat.jumpToLastRead",
  returnToOrigin: "chat.returnToOrigin",
  scrollToEnd: "chat.scrollToEnd",
  usage: "usage.open",
  appearance: "theme.select",
} as const satisfies Readonly<Record<string, KeybindingCommand>>;

export type MobileMappedCommandKey = keyof typeof MOBILE_PALETTE_KEYBINDING_MAP;

export function mobilePaletteKeyToKeybindingCommand(key: string): KeybindingCommand | null {
  if (key in MOBILE_PALETTE_KEYBINDING_MAP) {
    return MOBILE_PALETTE_KEYBINDING_MAP[key as MobileMappedCommandKey];
  }
  if ((THREAD_JUMP_KEYBINDING_COMMANDS as ReadonlyArray<string>).includes(key)) {
    return key as KeybindingCommand;
  }
  if (isCaptainOpenKeybindingCommand(key)) {
    return key;
  }
  return null;
}

export interface MobileNativeShortcutBinding {
  readonly command: string;
  readonly key: string;
  readonly meta: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly mod: boolean;
  readonly title?: string;
}

const MOBILE_HARDWARE_TO_CANONICAL: ReadonlyArray<
  readonly [hardwareCommand: string, canonical: KeybindingCommand]
> = [
  ["commandPalette", "commandPalette.toggle"],
  ["newTask", "chat.new"],
  ["newWindow", "window.new"],
  ["focusSearch", "chat.find"],
  ["back", "navigation.back"],
  ["files", "filePicker.toggle"],
  ["terminal", "terminal.toggle"],
  ["review", "diff.toggle"],
  ["copyThreadReference", "thread.copyReference"],
  ["toggleSidebar", "sidebar.toggle"],
  ["toggleInspector", "rightPanel.toggle"],
  ["toggleFullscreenComposer", "composer.toggleFullscreen"],
  ["toggleCaptainThreads", "captain.toggleThreads"],
  ["toggleTandemListen", "composer.tandemListen"],
  ["cycleHost", "composer.cycleHost"],
  ["previousMessage", "chat.previousMessage"],
  ["nextMessage", "chat.nextMessage"],
  ["jumpToLastRead", "chat.jumpToLastRead"],
  ["returnToOrigin", "chat.returnToOrigin"],
  ["scrollToEnd", "chat.scrollToEnd"],
  ...THREAD_JUMP_KEYBINDING_COMMANDS.map((cmd) => [cmd, cmd] as const),
];

const MOBILE_COMPATIBLE_WHEN = "!isDesktop && !isWeb && !terminalFocus && !previewFocus";

/**
 * Produces custom native shortcut overrides for iOS/Android hardware keyboard modules.
 * Only commands customized away from defaults (or explicitly unassigned via tombstone) are
 * emitted as overrides (`key: ""` means disabled), preserving mobile's native defaults otherwise.
 * Also emits active mobile-compatible `captain.open.*` dynamic bindings.
 */
export function buildMobileCustomShortcutOverrides(
  keybindings: ResolvedKeybindingsConfig,
  options?: {
    readonly resolveCaptainTitle?: (threadId: ThreadId) => string | undefined;
    readonly platform?: string | undefined;
  },
): ReadonlyArray<MobileNativeShortcutBinding> {
  const overrides: MobileNativeShortcutBinding[] = [];
  for (const [hardwareCommand, canonical] of MOBILE_HARDWARE_TO_CANONICAL) {
    if (!isCommandCustomized(keybindings, canonical)) continue;
    const active = primaryRuleForCommand(keybindings, canonical);
    if (!active) {
      overrides.push({
        command: hardwareCommand,
        key: "",
        meta: false,
        ctrl: false,
        alt: false,
        shift: false,
        mod: false,
      });
      continue;
    }
    overrides.push({
      command: hardwareCommand,
      key: active.shortcut.key,
      meta: active.shortcut.metaKey,
      ctrl: active.shortcut.ctrlKey,
      alt: active.shortcut.altKey,
      shift: active.shortcut.shiftKey,
      mod: active.shortcut.modKey,
    });
  }
  const captainOverrides: MobileNativeShortcutBinding[] = [];
  const seenCaptainCommands = new Set<CaptainOpenKeybindingCommand>();
  for (let index = keybindings.length - 1; index >= 0; index -= 1) {
    const rule = keybindings[index];
    if (!rule || isTombstoneKeybindingRule(rule)) continue;
    const threadId = captainThreadIdFromCommand(rule.command);
    if (threadId === null) continue;
    const captainCommand = rule.command as CaptainOpenKeybindingCommand;
    if (seenCaptainCommands.has(captainCommand)) continue;
    const whenExpr = whenNodeToExpressionString(rule.whenAst);
    if (
      whenExpr.length > 0 &&
      !whenClausesOverlap(whenExpr, MOBILE_COMPATIBLE_WHEN, options?.platform)
    ) {
      continue;
    }
    seenCaptainCommands.add(captainCommand);
    const title = options?.resolveCaptainTitle?.(threadId);
    captainOverrides.push({
      command: captainCommand,
      key: rule.shortcut.key,
      meta: rule.shortcut.metaKey,
      ctrl: rule.shortcut.ctrlKey,
      alt: rule.shortcut.altKey,
      shift: rule.shortcut.shiftKey,
      mod: rule.shortcut.modKey,
      ...(title ? { title } : {}),
    });
  }
  captainOverrides.sort((left, right) => left.command.localeCompare(right.command));
  overrides.push(...captainOverrides);
  return overrides;
}

export function extractMobileCaptainShortcutCommands(
  overrides: ReadonlyArray<MobileNativeShortcutBinding>,
): ReadonlyArray<CaptainOpenKeybindingCommand> {
  return overrides.flatMap((entry) =>
    entry.key.length > 0 && isCaptainOpenKeybindingCommand(entry.command) ? [entry.command] : [],
  );
}

const MOBILE_NATIVE_DEFAULT_SHORTCUTS: Readonly<Record<string, string>> = {
  commandPalette: "mod+k",
  newTask: "mod+n",
  newWindow: "mod+shift+n",
  focusSearch: "mod+f",
  back: "mod+[",
  files: "mod+shift+f",
  terminal: "mod+shift+t",
  review: "mod+shift+r",
  copyThreadReference: "mod+shift+c",
  toggleSidebar: "mod+\\",
  toggleInspector: "mod+alt+i",
  toggleFullscreenComposer: "mod+alt+x",
  toggleCaptainThreads: "mod+alt+f",
  toggleTandemListen: "mod+alt+l",
  cycleHost: "mod+shift+h",
  previousMessage: "mod+arrowup",
  nextMessage: "mod+arrowdown",
  jumpToLastRead: "mod+shift+u",
  returnToOrigin: "mod+alt+arrowup",
  scrollToEnd: "mod+alt+arrowdown",
};

export function formatShortcutForDisplay(shortcut: KeybindingShortcut, isApple: boolean): string {
  const parts: string[] = [];
  const showCtrl = shortcut.ctrlKey || (shortcut.modKey && !isApple);
  const showAlt = shortcut.altKey;
  const showShift = shortcut.shiftKey;
  const showMeta = shortcut.metaKey || (shortcut.modKey && isApple);
  if (showCtrl) parts.push(isApple ? "\u2303" : "Ctrl");
  if (showAlt) parts.push(isApple ? "\u2325" : "Alt");
  if (showShift) parts.push(isApple ? "\u21e7" : "Shift");
  if (showMeta) parts.push(isApple ? "\u2318" : "Meta");
  const key = shortcut.key;
  const keyLabel =
    key === " "
      ? "Space"
      : key === "escape"
        ? "Esc"
        : key === "arrowup"
          ? "\u2191"
          : key === "arrowdown"
            ? "\u2193"
            : key === "arrowleft"
              ? "\u2190"
              : key === "arrowright"
                ? "\u2192"
                : key.length === 1
                  ? key.toUpperCase()
                  : key.slice(0, 1).toUpperCase() + key.slice(1);
  parts.push(keyLabel);
  return isApple ? parts.join("") : parts.join("+");
}

export function mobileShortcutLabelForPaletteItem(
  itemKey: string,
  keybindings: ResolvedKeybindingsConfig,
  isApple: boolean,
): string | null {
  const canonical = mobilePaletteKeyToKeybindingCommand(itemKey);
  if (!canonical) return null;
  if (isCommandCustomized(keybindings, canonical)) {
    const active = primaryRuleForCommand(keybindings, canonical);
    return active ? formatShortcutForDisplay(active.shortcut, isApple) : null;
  }
  const mobileDefault = MOBILE_NATIVE_DEFAULT_SHORTCUTS[itemKey];
  if (mobileDefault) {
    const parsed = parseKeybindingShortcut(mobileDefault);
    return parsed ? formatShortcutForDisplay(parsed, isApple) : null;
  }
  const active = primaryRuleForCommand(keybindings, canonical);
  return active ? formatShortcutForDisplay(active.shortcut, isApple) : null;
}
