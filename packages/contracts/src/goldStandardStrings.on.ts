export const GOLD_STANDARD_WIRE_MODE = "gold-standard";
export const GOLD_STANDARD_TOOL_NAME = "t3_gold_standard";
export const GOLD_STANDARD_SETTING_KEY = "goldStandardEnabled";
export const GOLD_STANDARD_SLASH_COMMAND = "/gold";
export const GOLD_STANDARD_CODEX_CONTEXT_KEY = "t3_code_gold_standard";

export const GOLD_STANDARD_RPC_METHODS = {
  getForThread: "goldStandard.getForThread",
  subscribeForThread: "goldStandard.subscribeForThread",
} as const;

export const GOLD_STANDARD_SIGNALS = {
  disabled: "gold-standard-disabled",
} as const;

export const GOLD_STANDARD_NOTICES = {
  disabledTitle: "Gold Standard mode is off",
  disabledMessage: "Gold Standard mode is off on this server; running this turn in default mode.",
} as const;

export const GOLD_STANDARD_MODE_INSTRUCTIONS = `## T3 Code interaction mode: Gold Standard

Gold Standard Mode ensures that what the user asked for is what they get out, with independent verification at every step.

1. **Pin source & fast understanding first:** Call \`t3_gold_standard\` (\`action: "init"\`) to pin the user's thread messages (and any Scribe recording slices) as ground truth. Immediately run \`t3_gold_standard\` (\`action: "understand"\`) so T3 spawns fast light scouts from \`orchestrator_capabilities\` and distills concise consensus clarifying questions; present any genuine open questions to the user right away. Run a second reading if new context arrives.
2. **T3-driven 3-route blind verification:** When a deliverable or summary is ready, call \`t3_gold_standard\` (\`action: "evaluate"\`) with a concise, lossless summary and evidence paths. T3 seals the candidate digest and runs 3 cross-family judge routes independently: Pass 1 evaluates composite predicate P blind, Pass 2 evaluates constituents A and B separately, and every route must pass calibration and satisfy P == (A and B) unanimously.
3. **Recursive mitosis & bottom-up recomposition:** Whenever any route disagrees, fails calibration, or finds A or B false, decompose the cell (\`action: "decompose"\`) into smaller cells (preserving all parent ideas) until every leaf is verified, then synthesize upward (\`action: "recompose"\`) through the same 3-route blind gate at every parent.
4. **Audit of auditing & clear presentation:** Finalize with \`t3_gold_standard\` (\`action: "audit"\`) so T3 inspects real child-thread isolation, verifies server-stamped receipts and handled ideas, and runs an independent blind meta-auditor. Present the final synthesis, verification phase, and any open violations clearly to the user. Treat this mode as active until T3 Code supplies a different interaction-mode instruction.`;

export const GOLD_STANDARD_NO_MCP_INSTRUCTIONS = `## T3 Code interaction mode: Gold Standard

Gold Standard Mode is active, though T3 MCP tools are unavailable in this session. Follow the same discipline manually:
1. Pin every requirement from the user's exact words and ask only the shortest, sharpest clarifying questions for genuine ambiguities before executing.
2. Verify each deliverable against both conciseness (A) and zero missing requirements (B), and re-check the composite question (P = A and B) independently; decompose any failing part before synthesizing upward.
3. Keep raw user requirements isolated from draft claims when auditing, verify real outputs on disk, and present the final synthesis plus any unverified gaps honestly. Treat this mode as active until T3 Code supplies a different interaction-mode instruction.`;

export const GOLD_STANDARD_UI_IDS = {
  bannerId: "gold-standard-status",
  paletteActionId: "action:toggle-gold-standard",
  activeDataAttr: "data-gold-standard-active",
  enabledAtomLabel: "environment-data:server:gold-standard-enabled",
  runAtomLabel: "environment-data:server:gold-standard:thread-run",
  runGatedAtomLabel: "environment-data:server:gold-standard:thread-run:gated",
  emptyWebAtomLabel: "web-gold-standard-run:empty",
} as const;

export const GOLD_STANDARD_UI_LABELS = {
  modeTitle: "Gold Standard",
  modeFullName: "Gold Standard Mode",
  toolTitle: "Gold Standard verification engine",
  toolDescriptionPrefix: "Gold Standard Mode engine:",
  modeEnabledToast: "Gold Standard mode enabled",
  modeDisabledToast: "Gold Standard mode turned off",
  chipAriaLabel: "Gold Standard mode enabled. Click to turn off.",
  chipTooltip:
    "Gold Standard mode: fast clarifying questions, blind multi-model verification, and 3-route recursive decomposition. Click to turn off.",
  permissionsSummary: "Fast clarifying questions + 3-route blind verification.",
  bannerUnprovedTitle: "Gold Standard run not yet verified",
  bannerUnprovedBody:
    "This turn finished without a Gold Standard run. Continue or run t3_gold_standard to verify before trusting the result.",
  bannerVerifiedTitle: "Gold Standard verified",
  bannerActiveTitle: "Gold Standard verification active",
  slashCommandDescription: "Toggle Gold Standard verification mode for this thread",
  paletteToggleTitle: "Toggle Gold Standard mode",
  mobileUnprovedTitle: "Gold Standard · Unproved",
  mobileVerifiedTitle: "Gold Standard · Verified",
  mobileActiveTitle: "Gold Standard · Active",
  mobileUnprovedDetail: "Turn ended without a verified Gold Standard run",
} as const;

export type GoldStandardStringKind =
  | "wire_value"
  | "tool_name"
  | "setting_key"
  | "rpc_method"
  | "signal_name"
  | "slash_command"
  | "context_key"
  | "notice"
  | "instruction_line"
  | "ui_id"
  | "ui_label";

export interface GoldStandardScanEntry {
  readonly kind: GoldStandardStringKind;
  readonly text: string;
}

const instructionLines = [
  ...GOLD_STANDARD_MODE_INSTRUCTIONS.split("\n"),
  ...GOLD_STANDARD_NO_MCP_INSTRUCTIONS.split("\n"),
]
  .map((line) => line.trim())
  .filter((line) => line.length > 0);

const uniqueScanEntries = (
  raw: ReadonlyArray<GoldStandardScanEntry>,
): ReadonlyArray<GoldStandardScanEntry> => {
  const seen = new Set<string>();
  const out: Array<GoldStandardScanEntry> = [];
  for (const entry of raw) {
    if (seen.has(entry.text)) continue;
    seen.add(entry.text);
    out.push(entry);
  }
  return out;
};

/** Single source of truth for every string of Gold Standard mode; P2 imports this directly. */
export const GOLD_STANDARD_SCAN_ENTRIES: ReadonlyArray<GoldStandardScanEntry> = uniqueScanEntries([
  { kind: "wire_value", text: GOLD_STANDARD_WIRE_MODE },
  { kind: "tool_name", text: GOLD_STANDARD_TOOL_NAME },
  { kind: "setting_key", text: GOLD_STANDARD_SETTING_KEY },
  ...Object.values(GOLD_STANDARD_RPC_METHODS).map((text) => ({
    kind: "rpc_method" as const,
    text,
  })),
  ...Object.values(GOLD_STANDARD_SIGNALS).map((text) => ({
    kind: "signal_name" as const,
    text,
  })),
  { kind: "slash_command", text: GOLD_STANDARD_SLASH_COMMAND },
  { kind: "context_key", text: GOLD_STANDARD_CODEX_CONTEXT_KEY },
  ...Object.values(GOLD_STANDARD_NOTICES).map((text) => ({
    kind: "notice" as const,
    text,
  })),
  ...instructionLines.map((text) => ({
    kind: "instruction_line" as const,
    text,
  })),
  ...Object.values(GOLD_STANDARD_UI_IDS).map((text) => ({
    kind: "ui_id" as const,
    text,
  })),
  ...Object.values(GOLD_STANDARD_UI_LABELS).map((text) => ({
    kind: "ui_label" as const,
    text,
  })),
]);
