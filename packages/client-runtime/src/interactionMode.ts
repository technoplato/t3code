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
  if (parsed === null) {
    return {
      kind: "send",
      text: input.text,
      interactionMode: input.currentMode,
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
