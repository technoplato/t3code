import type { GoldStandardPhase, GoldStandardRunSummary } from "@t3tools/contracts/goldStandard";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";

export const GOLD_STANDARD_INTERACTION_MODE: ProviderInteractionMode = "gold-standard";
export const GOLD_STANDARD_SLASH_COMMAND = "/gold";

export function isGoldStandardInteractionMode(
  mode: ProviderInteractionMode | null | undefined,
): boolean {
  return mode === GOLD_STANDARD_INTERACTION_MODE;
}

export function parseProviderInteractionMode(value: unknown): ProviderInteractionMode | null {
  return value === "default" || value === "plan" || value === "gold-standard" ? value : null;
}

/**
 * Normalizes a thread's interaction mode for user-initiated turns: Plan mode is
 * read-only for agent children, so a user reply returns a Plan thread to default
 * execution while Gold Standard stays active until explicitly toggled off (B12).
 */
export function resolveUserSendInteractionMode(
  mode: ProviderInteractionMode | null | undefined,
): ProviderInteractionMode {
  return mode === GOLD_STANDARD_INTERACTION_MODE ? GOLD_STANDARD_INTERACTION_MODE : "default";
}

export function toggleGoldStandardInteractionMode(
  mode: ProviderInteractionMode | null | undefined,
): ProviderInteractionMode {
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
 * `/gold` toggles cleanly and `/gold <prompt>` strips the command prefix before send.
 */
export function resolveGoldStandardPromptSubmission(input: {
  readonly text: string;
  readonly currentMode: ProviderInteractionMode;
  readonly hasAttachmentsOrContext: boolean;
}): GoldStandardPromptSubmission {
  const parsed = parseGoldStandardSlashCommand(input.text);
  const sendMode = resolveUserSendInteractionMode(input.currentMode);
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
      nextMode: toggleGoldStandardInteractionMode(input.currentMode),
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
 * unverified Gold Standard reply as complete (A3).
 */
export function isGoldStandardTurnUnproved(input: {
  readonly interactionMode: ProviderInteractionMode | null | undefined;
  readonly isRunning: boolean;
  readonly hasAssistantReply: boolean;
  readonly runPhase: GoldStandardPhase | null | undefined;
}): boolean {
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

/** Shared cross-client presenter for Web, Desktop, Mobile, and Mobile-Nitro (A3, B15). */
export function buildGoldStandardStatusBadge(input: {
  readonly interactionMode: ProviderInteractionMode | null | undefined;
  readonly isRunning: boolean;
  readonly hasAssistantReply: boolean;
  readonly run: GoldStandardRunSummary | null | undefined;
}): GoldStandardStatusBadgeModel {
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
