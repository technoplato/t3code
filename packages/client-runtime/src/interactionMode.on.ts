import type {
  GoldStandardPhase,
  GoldStandardRunSummary,
  GoldStandardThreadRunStatus,
} from "@t3tools/contracts/goldStandard.on";
import { GOLD_STANDARD_SLASH_COMMAND } from "@t3tools/contracts/goldStandardStrings.on";
import { GOLD_STANDARD_INTERACTION_MODE } from "@t3tools/contracts/interactionModes.on";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";

import type {
  InteractionModeClientSeam,
  InteractionModePromptSubmission,
} from "./interactionMode.surface.ts";

export { GOLD_STANDARD_INTERACTION_MODE, GOLD_STANDARD_SLASH_COMMAND };

export interface ParsedGoldStandardCommand {
  readonly prompt: string;
}

export function parseGoldStandardSlashCommand(text: string): ParsedGoldStandardCommand | null {
  const trimmed = text.trim();
  if (trimmed === GOLD_STANDARD_SLASH_COMMAND) {
    return { prompt: "" };
  }
  if (
    trimmed.startsWith(GOLD_STANDARD_SLASH_COMMAND) &&
    /^\s+/.test(trimmed.slice(GOLD_STANDARD_SLASH_COMMAND.length))
  ) {
    return { prompt: trimmed.slice(GOLD_STANDARD_SLASH_COMMAND.length).trim() };
  }
  return null;
}

export const interactionModeClient: InteractionModeClientSeam = {
  extraModes: [GOLD_STANDARD_INTERACTION_MODE],
  isExtraInteractionMode: (mode) => mode === GOLD_STANDARD_INTERACTION_MODE,
  effectiveThreadInteractionMode: (mode) =>
    mode === "plan" || mode === GOLD_STANDARD_INTERACTION_MODE ? mode : "default",
  resolveUserSendInteractionMode: (mode) =>
    mode === GOLD_STANDARD_INTERACTION_MODE ? GOLD_STANDARD_INTERACTION_MODE : "default",
  toggleExtraInteractionMode: (mode) =>
    mode === GOLD_STANDARD_INTERACTION_MODE ? "default" : GOLD_STANDARD_INTERACTION_MODE,
  resolvePromptSubmission: (input): InteractionModePromptSubmission => {
    const parsed = parseGoldStandardSlashCommand(input.text);
    if (parsed === null) {
      return {
        kind: "send",
        text: input.text,
        interactionMode:
          input.currentMode === GOLD_STANDARD_INTERACTION_MODE
            ? GOLD_STANDARD_INTERACTION_MODE
            : "default",
        modeChanged: false,
      };
    }
    if (parsed.prompt.length === 0 && !input.hasAttachmentsOrContext) {
      return {
        kind: "toggle-only",
        nextMode:
          input.currentMode === GOLD_STANDARD_INTERACTION_MODE
            ? "default"
            : GOLD_STANDARD_INTERACTION_MODE,
      };
    }
    return {
      kind: "send",
      text: parsed.prompt,
      interactionMode: GOLD_STANDARD_INTERACTION_MODE,
      modeChanged: input.currentMode !== GOLD_STANDARD_INTERACTION_MODE,
    };
  },
};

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

export function buildGoldStandardStatusBadgeForRun(input: {
  readonly interactionMode: ProviderInteractionMode | null | undefined;
  readonly isRunning: boolean;
  readonly hasAssistantReply: boolean;
  readonly run: GoldStandardRunSummary | null | undefined;
  readonly runStatus?: GoldStandardThreadRunStatus | undefined;
}): GoldStandardStatusBadgeModel {
  if (input.runStatus === "off") {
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
