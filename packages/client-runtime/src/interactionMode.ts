import {
  GOLD_STANDARD_DISABLED_NOTICE,
  type GoldStandardPhase,
  type GoldStandardRunSummary,
  type GoldStandardThreadRunStatus,
} from "@t3tools/contracts/goldStandard";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import type { ServerSettings } from "@t3tools/contracts/settings";

export const GOLD_STANDARD_INTERACTION_MODE: ProviderInteractionMode = "gold-standard";
export const GOLD_STANDARD_SLASH_COMMAND = "/gold";

/** Single client-side derivation from the server-only `goldStandardEnabled` setting (default on). */
export function isGoldStandardFeatureEnabled(
  settings: Pick<ServerSettings, "goldStandardEnabled"> | null | undefined,
): boolean {
  return settings?.goldStandardEnabled !== false;
}

export function isGoldStandardInteractionMode(
  mode: ProviderInteractionMode | null | undefined,
): boolean {
  return mode === GOLD_STANDARD_INTERACTION_MODE;
}

/**
 * Plain notice line when a thread previously saved with `interactionMode: "gold-standard"`
 * is opened while the server-side `goldStandardEnabled` switch is off.
 * Never renders for default/plan threads or when Gold Standard is enabled.
 */
export function goldStandardDisabledFallbackNotice(input: {
  readonly storedInteractionMode: ProviderInteractionMode | null | undefined;
  readonly goldStandardEnabled?: boolean | undefined;
}): string | null {
  if (input.goldStandardEnabled !== false) return null;
  return input.storedInteractionMode === GOLD_STANDARD_INTERACTION_MODE
    ? GOLD_STANDARD_DISABLED_NOTICE
    : null;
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
  goldStandardEnabled = true,
): ProviderInteractionMode {
  return goldStandardEnabled && mode === GOLD_STANDARD_INTERACTION_MODE
    ? GOLD_STANDARD_INTERACTION_MODE
    : "default";
}

export function toggleGoldStandardInteractionMode(
  mode: ProviderInteractionMode | null | undefined,
  goldStandardEnabled = true,
): ProviderInteractionMode {
  if (!goldStandardEnabled) return "default";
  return mode === "gold-standard" ? "default" : "gold-standard";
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
  const enabled = input.goldStandardEnabled !== false;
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

/**
 * True when a Gold Standard turn finished responding without reaching `verified`
 * (or without creating a Gold Standard run at all), so clients never show an
 * unverified Gold Standard reply as complete (A3, F13a). Always false when the server switch is off.
 */
export function isGoldStandardTurnUnproved(input: {
  readonly interactionMode: ProviderInteractionMode | null | undefined;
  readonly isRunning: boolean;
  readonly hasAssistantReply: boolean;
  readonly runPhase: GoldStandardPhase | null | undefined;
  readonly runVerified?: boolean | undefined;
  readonly goldStandardEnabled?: boolean | undefined;
}): boolean {
  if (input.goldStandardEnabled === false) return false;
  const hasRun = input.runPhase !== null && input.runPhase !== undefined;
  const isVerified =
    input.runVerified !== undefined ? input.runVerified : input.runPhase === "verified";
  if (input.isRunning) return false;
  if (hasRun && !isVerified) return true;
  if (input.interactionMode !== GOLD_STANDARD_INTERACTION_MODE) return false;
  if (!input.hasAssistantReply) return false;
  return !isVerified;
}

export interface GoldStandardStatusBadgeModel {
  readonly visible: boolean;
  readonly invisible: boolean;
  readonly unproved: boolean;
  readonly verified: boolean;
  readonly phase: GoldStandardPhase | null;
  readonly verifiedSummary: string | null;
  readonly rootClaim: string | null;
  readonly cellsLabel: string | null;
  readonly ideasLabel: string | null;
  readonly questionsCount: number;
  readonly violationsCount: number;
  readonly blockingNodeReason: string | null;
}

const HIDDEN_GOLD_STANDARD_BADGE: GoldStandardStatusBadgeModel = {
  visible: false,
  invisible: false,
  unproved: false,
  verified: false,
  phase: null,
  verifiedSummary: null,
  rootClaim: null,
  cellsLabel: null,
  ideasLabel: null,
  questionsCount: 0,
  violationsCount: 0,
  blockingNodeReason: null,
};

/**
 * Shared cross-client presenter for Web, Desktop, Mobile, and Mobile-Nitro.
 * Stays hidden — never rendering verified or unproved — whenever the server switch is off,
 * even for runs already on disk. In invisible mode, passing or active evaluations
 * stay hidden (`visible: false`) and surface only on block, unproved, violations, or open questions.
 */
export function buildGoldStandardStatusBadge(input: {
  readonly interactionMode: ProviderInteractionMode | null | undefined;
  readonly isRunning: boolean;
  readonly hasAssistantReply: boolean;
  readonly run: GoldStandardRunSummary | null | undefined;
  readonly runStatus?: GoldStandardThreadRunStatus | undefined;
  readonly goldStandardEnabled?: boolean | undefined;
}): GoldStandardStatusBadgeModel {
  if (input.goldStandardEnabled === false || input.runStatus === "off") {
    return HIDDEN_GOLD_STANDARD_BADGE;
  }
  const isGold = input.interactionMode === GOLD_STANDARD_INTERACTION_MODE;
  const run = input.run ?? null;
  const invisible = run?.invisible === true || run?.visibility === "invisible";
  const phase = run?.phase ?? null;
  const blockingNodeReason = run?.blockingNodeReason?.trim() || null;
  const hasBlockingNode =
    blockingNodeReason !== null ||
    (run?.blockedNodeCount ?? 0) > 0 ||
    (run?.unprovedNodeCount ?? 0) > 0;
  const verified = run?.verified === true && !hasBlockingNode;
  const baseUnproved = isGoldStandardTurnUnproved({
    interactionMode: input.interactionMode,
    isRunning: input.isRunning,
    hasAssistantReply: input.hasAssistantReply,
    runPhase: phase,
    runVerified: run !== null ? verified : undefined,
    goldStandardEnabled: true,
  });
  const unproved = baseUnproved || hasBlockingNode;
  const questionsCount = run?.consensusQuestions.length ?? 0;
  const violationsCount = run?.violations.length ?? 0;
  const visible = invisible
    ? unproved || hasBlockingNode || questionsCount > 0 || violationsCount > 0
    : isGold || run !== null;
  const trimmedSummary = run?.rootSummary.trim() ?? "";
  const trimmedClaim = run?.rootClaim.trim() ?? "";
  return {
    visible,
    invisible,
    unproved,
    verified,
    phase,
    verifiedSummary: verified && trimmedSummary.length > 0 ? trimmedSummary : null,
    rootClaim: trimmedClaim.length > 0 ? trimmedClaim : null,
    cellsLabel: run ? `${run.verifiedCells}/${run.totalCells}` : null,
    ideasLabel: run && run.ideasTotal > 0 ? `${run.ideasHandled}/${run.ideasTotal}` : null,
    questionsCount,
    violationsCount,
    blockingNodeReason,
  };
}
