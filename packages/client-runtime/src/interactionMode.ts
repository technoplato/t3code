import {
  type GoldStandardPhase,
  type GoldStandardRunSummary,
  type GoldStandardThreadRunStatus,
} from "@t3tools/contracts/goldStandard";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import type { ServerSettings } from "@t3tools/contracts/settings";

import { readGoldStandardClientBuildEnabled } from "./goldStandardClientBuildGate.prod.ts";

export const GOLD_STANDARD_INTERACTION_MODE: ProviderInteractionMode = "gold-standard";
export const GOLD_STANDARD_SLASH_COMMAND = "/gold";

/**
 * Compiled client build-time gate for Gold Standard mode (module-private: compiler-enforced).
 * Stays false across web, desktop, mobile, and mobile-nitro until reviewed rollout.
 */
const GOLD_STANDARD_CLIENT_BUILD_ENABLED = false;

function isClientBuildGoldStandardEnabled(): boolean {
  return readGoldStandardClientBuildEnabled(GOLD_STANDARD_CLIENT_BUILD_ENABLED) === true;
}

/**
 * Single inbound model-layer guard for all clients: while the client build gate is false,
 * any thread interactionMode reported as `"gold-standard"` by an older server is masked to `"default"`.
 */
export function maskInboundThreadInteractionMode(
  mode: ProviderInteractionMode | null | undefined,
): ProviderInteractionMode {
  return effectiveThreadInteractionMode(mode, isClientBuildGoldStandardEnabled());
}

function sanitizeRpcValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const sanitized = sanitizeRpcValue(item);
      if (sanitized !== item) changed = true;
      return sanitized;
    });
    return changed ? next : value;
  }
  if (value === null || typeof value !== "object") return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const record = value as Record<string, unknown>;
  let changed = false;
  let out: Record<string, unknown> | null = null;
  for (const [key, entry] of Object.entries(record)) {
    const sanitized =
      key === "interactionMode" && entry === GOLD_STANDARD_INTERACTION_MODE
        ? "default"
        : sanitizeRpcValue(entry);
    if (sanitized !== entry) {
      if (out === null) out = { ...record };
      out[key] = sanitized;
      changed = true;
    }
  }
  return changed && out !== null ? out : value;
}

/**
 * Single outbound RPC wire guard shared by web, desktop, mobile, and mobile-nitro:
 * while the client build gate is false, no RPC payload leaves the client with `interactionMode: "gold-standard"`.
 */
export function sanitizeGoldStandardRpcInput<T>(input: T): T {
  if (isClientBuildGoldStandardEnabled()) return input;
  return sanitizeRpcValue(input) as T;
}

/**
 * Single two-key client derivation across web, desktop, mobile, and mobile-nitro:
 * requires BOTH this client build's compiled constant AND the server setting.
 */
export function isGoldStandardFeatureEnabled(
  settings: Pick<ServerSettings, "goldStandardEnabled"> | null | undefined,
): boolean {
  return isClientBuildGoldStandardEnabled() && settings?.goldStandardEnabled === true;
}

export function isGoldStandardInteractionMode(
  mode: ProviderInteractionMode | null | undefined,
): boolean {
  return mode === GOLD_STANDARD_INTERACTION_MODE;
}

/** Downgrades a stale or requested `"gold-standard"` mode to `"default"` while off, preserving `"plan"`. */
export function effectiveThreadInteractionMode(
  mode: ProviderInteractionMode | null | undefined,
  goldStandardEnabled = false,
): ProviderInteractionMode {
  if (
    mode === GOLD_STANDARD_INTERACTION_MODE &&
    !(isClientBuildGoldStandardEnabled() && goldStandardEnabled === true)
  ) {
    return "default";
  }
  return mode ?? "default";
}

export function effectiveThreadInteractionModeForSettings(
  mode: ProviderInteractionMode | null | undefined,
  settings: Pick<ServerSettings, "goldStandardEnabled"> | null | undefined,
): ProviderInteractionMode {
  return effectiveThreadInteractionMode(mode, isGoldStandardFeatureEnabled(settings));
}

export function parseProviderInteractionMode(value: unknown): ProviderInteractionMode | null {
  return value === "default" || value === "plan" || value === "gold-standard" ? value : null;
}

/**
 * Normalizes a thread's interaction mode for user-initiated turns: Plan mode is
 * read-only for agent children, so a user reply returns a Plan thread to default
 * execution while Gold Standard stays active only while the server switch is on.
 */
export function resolveUserSendInteractionMode(
  mode: ProviderInteractionMode | null | undefined,
  goldStandardEnabled = false,
): ProviderInteractionMode {
  return isClientBuildGoldStandardEnabled() &&
    goldStandardEnabled === true &&
    mode === GOLD_STANDARD_INTERACTION_MODE
    ? GOLD_STANDARD_INTERACTION_MODE
    : "default";
}

export function resolveUserSendInteractionModeForSettings(
  mode: ProviderInteractionMode | null | undefined,
  settings: Pick<ServerSettings, "goldStandardEnabled"> | null | undefined,
): ProviderInteractionMode {
  return resolveUserSendInteractionMode(mode, isGoldStandardFeatureEnabled(settings));
}

export function toggleGoldStandardInteractionMode(
  mode: ProviderInteractionMode | null | undefined,
  goldStandardEnabled = false,
): ProviderInteractionMode {
  if (!(isClientBuildGoldStandardEnabled() && goldStandardEnabled === true)) return "default";
  return mode === "gold-standard" ? "default" : "gold-standard";
}

export function toggleGoldStandardInteractionModeForSettings(
  mode: ProviderInteractionMode | null | undefined,
  settings: Pick<ServerSettings, "goldStandardEnabled"> | null | undefined,
): ProviderInteractionMode {
  return toggleGoldStandardInteractionMode(mode, isGoldStandardFeatureEnabled(settings));
}

export interface ParsedGoldStandardCommand {
  readonly prompt: string;
}

/**
 * Parses `/gold` or `/gold <prompt>` at the start of a composer message so
 * web, desktop, mobile, and mobile-nitro share identical slash-command routing.
 */
export function parseGoldStandardSlashCommand(text: string): ParsedGoldStandardCommand | null {
  const trimmed = text.trim();
  if (trimmed === GOLD_STANDARD_SLASH_COMMAND) {
    return { prompt: "" };
  }
  if (/^\/gold\s+/.test(trimmed)) {
    return { prompt: trimmed.slice(GOLD_STANDARD_SLASH_COMMAND.length).trim() };
  }
  return null;
}

export type GoldStandardPromptSubmission =
  | {
      readonly kind: "toggle-only";
      readonly nextMode: ProviderInteractionMode;
    }
  | {
      readonly kind: "send";
      readonly text: string;
      readonly interactionMode: ProviderInteractionMode;
      readonly modeChanged: boolean;
    };

/**
 * Resolves a composer submission across web, desktop, mobile, and mobile-nitro so
 * `/gold` toggles cleanly when the server switch is on and is a plain send when off.
 */
export function resolveGoldStandardPromptSubmission(input: {
  readonly text: string;
  readonly currentMode: ProviderInteractionMode;
  readonly hasAttachmentsOrContext: boolean;
  readonly goldStandardEnabled?: boolean | undefined;
}): GoldStandardPromptSubmission {
  const enabled = isClientBuildGoldStandardEnabled() && input.goldStandardEnabled === true;
  const sendMode = resolveUserSendInteractionMode(input.currentMode, enabled);
  if (!enabled) {
    return {
      kind: "send",
      text: input.text,
      interactionMode: sendMode,
      modeChanged: false,
    };
  }
  const parsed = parseGoldStandardSlashCommand(input.text);
  if (parsed === null) {
    return {
      kind: "send",
      text: input.text,
      interactionMode: sendMode,
      modeChanged: false,
    };
  }
  if (parsed.prompt.length === 0 && !input.hasAttachmentsOrContext) {
    return {
      kind: "toggle-only",
      nextMode: toggleGoldStandardInteractionMode(input.currentMode, enabled),
    };
  }
  return {
    kind: "send",
    text: parsed.prompt,
    interactionMode: GOLD_STANDARD_INTERACTION_MODE,
    modeChanged: input.currentMode !== GOLD_STANDARD_INTERACTION_MODE,
  };
}

export function resolveGoldStandardPromptSubmissionForSettings(input: {
  readonly text: string;
  readonly currentMode: ProviderInteractionMode;
  readonly hasAttachmentsOrContext: boolean;
  readonly settings: Pick<ServerSettings, "goldStandardEnabled"> | null | undefined;
}): GoldStandardPromptSubmission {
  return resolveGoldStandardPromptSubmission({
    text: input.text,
    currentMode: input.currentMode,
    hasAttachmentsOrContext: input.hasAttachmentsOrContext,
    goldStandardEnabled: isGoldStandardFeatureEnabled(input.settings),
  });
}

/**
 * True when a Gold Standard turn finished responding without reaching `verified`
 * (or without creating a Gold Standard run at all), so clients never show an
 * unverified Gold Standard reply as complete (A3). Always false when the server switch is off.
 */
export function isGoldStandardTurnUnproved(input: {
  readonly interactionMode: ProviderInteractionMode | null | undefined;
  readonly isRunning: boolean;
  readonly hasAssistantReply: boolean;
  readonly runPhase: GoldStandardPhase | null | undefined;
  readonly goldStandardEnabled?: boolean | undefined;
}): boolean {
  if (!(isClientBuildGoldStandardEnabled() && input.goldStandardEnabled === true)) return false;
  const hasUnverifiedRun =
    input.runPhase !== null && input.runPhase !== undefined && input.runPhase !== "verified";
  if (input.isRunning) return false;
  if (hasUnverifiedRun) return true;
  if (input.interactionMode !== GOLD_STANDARD_INTERACTION_MODE) return false;
  if (!input.hasAssistantReply) return false;
  return input.runPhase !== "verified";
}

export interface GoldStandardStatusBadgeModel {
  readonly visible: boolean;
  readonly unproved: boolean;
  readonly verified: boolean;
  readonly phase: GoldStandardPhase | null;
  readonly cellsLabel: string | null;
  readonly ideasLabel: string | null;
  readonly questionsCount: number;
  readonly violationsCount: number;
}

const HIDDEN_GOLD_STANDARD_BADGE: GoldStandardStatusBadgeModel = {
  visible: false,
  unproved: false,
  verified: false,
  phase: null,
  cellsLabel: null,
  ideasLabel: null,
  questionsCount: 0,
  violationsCount: 0,
};

/**
 * Shared cross-client presenter for Web, Desktop, Mobile, and Mobile-Nitro.
 * Stays hidden — never rendering verified or unproved — whenever the server switch is off,
 * even for runs already on disk.
 */
export function buildGoldStandardStatusBadge(input: {
  readonly interactionMode: ProviderInteractionMode | null | undefined;
  readonly isRunning: boolean;
  readonly hasAssistantReply: boolean;
  readonly run: GoldStandardRunSummary | null | undefined;
  readonly runStatus?: GoldStandardThreadRunStatus | undefined;
  readonly goldStandardEnabled?: boolean | undefined;
}): GoldStandardStatusBadgeModel {
  if (
    !(isClientBuildGoldStandardEnabled() && input.goldStandardEnabled === true) ||
    input.runStatus === "off"
  ) {
    return HIDDEN_GOLD_STANDARD_BADGE;
  }
  const isGold = input.interactionMode === GOLD_STANDARD_INTERACTION_MODE;
  const run = input.run ?? null;
  const visible = isGold || run !== null;
  const phase = run?.phase ?? null;
  const verified = run?.verified === true;
  const unproved = isGoldStandardTurnUnproved({
    interactionMode: input.interactionMode,
    isRunning: input.isRunning,
    hasAssistantReply: input.hasAssistantReply,
    runPhase: phase,
    goldStandardEnabled: true,
  });
  return {
    visible,
    unproved,
    verified,
    phase,
    cellsLabel: run ? `${run.verifiedCells}/${run.totalCells}` : null,
    ideasLabel: run && run.ideasTotal > 0 ? `${run.ideasHandled}/${run.ideasTotal}` : null,
    questionsCount: run?.consensusQuestions.length ?? 0,
    violationsCount: run?.violations.length ?? 0,
  };
}

export function buildGoldStandardStatusBadgeForRun(input: {
  readonly interactionMode: ProviderInteractionMode | null | undefined;
  readonly isRunning: boolean;
  readonly hasAssistantReply: boolean;
  readonly run: GoldStandardRunSummary | null | undefined;
  readonly runStatus?: GoldStandardThreadRunStatus | undefined;
}): GoldStandardStatusBadgeModel {
  return buildGoldStandardStatusBadge({
    interactionMode: input.interactionMode,
    isRunning: input.isRunning,
    hasAssistantReply: input.hasAssistantReply,
    run: input.run,
    runStatus: input.runStatus,
    goldStandardEnabled: input.runStatus === "on",
  });
}

export function buildGoldStandardStatusBadgeForSettings(input: {
  readonly interactionMode: ProviderInteractionMode | null | undefined;
  readonly isRunning: boolean;
  readonly hasAssistantReply: boolean;
  readonly run: GoldStandardRunSummary | null | undefined;
  readonly runStatus?: GoldStandardThreadRunStatus | undefined;
  readonly settings: Pick<ServerSettings, "goldStandardEnabled"> | null | undefined;
}): GoldStandardStatusBadgeModel {
  return buildGoldStandardStatusBadge({
    interactionMode: input.interactionMode,
    isRunning: input.isRunning,
    hasAssistantReply: input.hasAssistantReply,
    run: input.run,
    runStatus: input.runStatus,
    goldStandardEnabled: isGoldStandardFeatureEnabled(input.settings),
  });
}

/** Single-source derivation of all chat-view Gold Standard controls from server settings. */
export function deriveGoldStandardChatSurface<
  TChange extends (mode: ProviderInteractionMode) => void,
  TToggle extends () => boolean,
>(input: {
  readonly settings: Pick<ServerSettings, "goldStandardEnabled"> | null | undefined;
  readonly interactionMode: ProviderInteractionMode;
  readonly onInteractionModeChange: TChange;
  readonly onDesktopToggle: TToggle;
}): {
  readonly enabled: boolean;
  readonly interactionMode: ProviderInteractionMode;
  readonly sendInteractionMode: ProviderInteractionMode;
  readonly onInteractionModeChange: TChange | undefined;
  readonly onInteractionModeChangeProp:
    | { readonly onInteractionModeChange: TChange }
    | Record<never, never>;
  readonly handleInteractionModeChangeProp:
    | { readonly handleInteractionModeChange: TChange }
    | Record<never, never>;
  readonly desktopToggleProp: { readonly toggleGoldStandard: TToggle } | Record<never, never>;
} {
  const enabled = isGoldStandardFeatureEnabled(input.settings);
  return {
    enabled,
    interactionMode: effectiveThreadInteractionMode(input.interactionMode, enabled),
    sendInteractionMode: resolveUserSendInteractionMode(input.interactionMode, enabled),
    onInteractionModeChange: enabled ? input.onInteractionModeChange : undefined,
    onInteractionModeChangeProp: enabled
      ? { onInteractionModeChange: input.onInteractionModeChange }
      : {},
    handleInteractionModeChangeProp: enabled
      ? { handleInteractionModeChange: input.onInteractionModeChange }
      : {},
    desktopToggleProp: enabled ? { toggleGoldStandard: input.onDesktopToggle } : {},
  };
}

/** Single-source derivation of model-picker / settings-sheet Gold Standard controls from server settings. */
export function deriveGoldStandardPickerControls<
  TUpdate extends (mode: ProviderInteractionMode) => void,
>(input: {
  readonly settings: Pick<ServerSettings, "goldStandardEnabled"> | null | undefined;
  readonly interactionMode: ProviderInteractionMode | null | undefined;
  readonly onUpdateInteractionMode?: TUpdate | undefined;
  readonly canUpdate?: boolean | undefined;
}): {
  readonly enabled: boolean;
  readonly interactionMode: ProviderInteractionMode;
  readonly showInteractionMode: boolean;
  readonly onUpdateInteractionModeProp:
    | { readonly onUpdateInteractionMode: TUpdate }
    | Record<never, never>;
} {
  const enabled = isGoldStandardFeatureEnabled(input.settings);
  const canUpdate = input.canUpdate ?? input.onUpdateInteractionMode !== undefined;
  return {
    enabled,
    interactionMode: enabled ? (input.interactionMode ?? "default") : "default",
    showInteractionMode: enabled && canUpdate,
    onUpdateInteractionModeProp:
      enabled && input.onUpdateInteractionMode !== undefined
        ? { onUpdateInteractionMode: input.onUpdateInteractionMode }
        : {},
  };
}

/** Single-source derivation of the optional `/gold` slash-menu entry from server settings. */
export function deriveGoldStandardSlashCommandItems<T>(input: {
  readonly settings: Pick<ServerSettings, "goldStandardEnabled"> | null | undefined;
  readonly item: T;
}): ReadonlyArray<T> {
  return isGoldStandardFeatureEnabled(input.settings) ? [input.item] : [];
}

/** Single-source derivation of the optional Command Palette Gold Standard toggle item. */
export function deriveGoldStandardCommandPaletteItems<T>(input: {
  readonly toggleGoldStandard: (() => boolean) | undefined;
  readonly item: T;
}): ReadonlyArray<T> {
  return isClientBuildGoldStandardEnabled() && input.toggleGoldStandard !== undefined
    ? [input.item]
    : [];
}

/** Single-source handler for selecting `/gold` from a composer menu without view-layer conditionals. */
export function applyGoldStandardMenuToggle(input: {
  readonly interactionMode: ProviderInteractionMode | null | undefined;
  readonly onChange: ((mode: ProviderInteractionMode) => void) | undefined;
}): boolean {
  if (!isClientBuildGoldStandardEnabled() || input.onChange === undefined) return false;
  input.onChange(toggleGoldStandardInteractionMode(input.interactionMode, true));
  return true;
}
