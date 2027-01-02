import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { DEFAULT_MODEL_BY_PROVIDER } from "./model.ts";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  defaultInstanceIdForDriver,
} from "./providerInstance.ts";

export const AGENT_SETUP_SCHEMA_VERSION = 1 as const;
export const AGENT_SETUP_ARCHETYPE = "coding" as const;
export const AGENT_SETUP_HANDOFF_MAX_BYTES = 64 * 1024;
export const AGENT_SETUP_MAX_AGENTS = 64;

const AGENT_SETUP_IDENTIFIER_MAX_LENGTH = 128;
const AGENT_SETUP_MODEL_MAX_LENGTH = 256;
const AGENT_SETUP_PATH_MAX_LENGTH = 4_096;

export const CODING_AGENT_PROVIDERS = [
  "claudeAgent",
  "codex",
  "antigravity",
  "cursor",
  "opencode",
  "pi",
  "githubCopilot",
  "kiro",
  "fx",
  "muse",
] as const;

export const CodingAgentProvider = Schema.Literals(CODING_AGENT_PROVIDERS);
export type CodingAgentProvider = typeof CodingAgentProvider.Type;

export const CodingAgentReadinessStatus = Schema.Literals([
  "ready",
  "needsAuth",
  "installed",
  "missing",
]);
export type CodingAgentReadinessStatus = typeof CodingAgentReadinessStatus.Type;

export const AgentSetupProviderAction = Schema.Literals([
  "enabled",
  "updated",
  "disabled",
  "unchanged",
]);
export type AgentSetupProviderAction = typeof AgentSetupProviderAction.Type;

export interface CodingAgentDescriptor {
  readonly provider: CodingAgentProvider;
  readonly label: string;
  readonly runtime: "cli" | "sdk";
  readonly defaultBinary: string | null;
  readonly binaryCandidates: ReadonlyArray<string>;
  readonly aliases: ReadonlyArray<string>;
  readonly defaultModel: string;
  readonly supportsHomePath: boolean;
}

const defaultModelFor = (provider: CodingAgentProvider, fallback: string): string =>
  DEFAULT_MODEL_BY_PROVIDER[ProviderDriverKind.make(provider)] ?? fallback;

/**
 * Built-in coding-agent catalog. Vendor identifiers stay strictly inside each entry's
 * `provider` mapping while the surrounding contract uses the generic `"coding"` archetype.
 */
export const CODING_AGENT_CATALOG: ReadonlyArray<CodingAgentDescriptor> = [
  {
    provider: "claudeAgent",
    label: "Claude Code",
    runtime: "cli",
    defaultBinary: "claude",
    binaryCandidates: ["claude"],
    aliases: ["claude", "claude-code", "claudecode", "claudeagent", "claude_agent", "anthropic"],
    defaultModel: defaultModelFor("claudeAgent", "claude-opus-5-6"),
    supportsHomePath: true,
  },
  {
    provider: "codex",
    label: "Codex",
    runtime: "cli",
    defaultBinary: "codex",
    binaryCandidates: ["codex"],
    aliases: ["codex", "openai-codex", "openai"],
    defaultModel: defaultModelFor("codex", "gpt-6.3-astra"),
    supportsHomePath: true,
  },
  {
    provider: "antigravity",
    label: "Antigravity",
    runtime: "cli",
    defaultBinary: "agy",
    binaryCandidates: ["agy"],
    aliases: ["antigravity", "agy", "gemini", "gemini-cli"],
    defaultModel: defaultModelFor("antigravity", "antigravity-default"),
    supportsHomePath: false,
  },
  {
    provider: "cursor",
    label: "Grok Build (Cursor)",
    // Grok Build uses the bundled `@cursor/sdk` directly rather than an external CLI binary.
    runtime: "sdk",
    defaultBinary: null,
    binaryCandidates: [],
    // The legacy `grok` ACP driver is retired; Grok Build runs on the active `cursor` driver.
    aliases: ["cursor", "cursor-agent", "cursoragent", "grok", "grok-build", "grokbuild"],
    defaultModel: defaultModelFor("cursor", "auto"),
    supportsHomePath: false,
  },
  {
    provider: "opencode",
    label: "OpenCode",
    runtime: "cli",
    defaultBinary: "opencode",
    binaryCandidates: ["opencode"],
    aliases: ["opencode", "open-code"],
    defaultModel: defaultModelFor("opencode", "openai/gpt-5"),
    supportsHomePath: false,
  },
  {
    provider: "pi",
    label: "Pi",
    runtime: "cli",
    defaultBinary: "pi",
    binaryCandidates: ["pi"],
    aliases: ["pi", "pi-coding-agent"],
    defaultModel: defaultModelFor("pi", "default"),
    supportsHomePath: true,
  },
  {
    provider: "githubCopilot",
    label: "GitHub Copilot",
    runtime: "cli",
    defaultBinary: "copilot",
    binaryCandidates: ["copilot"],
    aliases: ["copilot", "github-copilot", "githubcopilot", "github_copilot", "gh-copilot"],
    defaultModel: defaultModelFor("githubCopilot", "auto"),
    supportsHomePath: false,
  },
  {
    provider: "kiro",
    label: "Kiro",
    runtime: "cli",
    defaultBinary: "kiro-cli",
    binaryCandidates: ["kiro-cli"],
    aliases: ["kiro", "kiro-cli", "kirocli"],
    defaultModel: defaultModelFor("kiro", "default"),
    supportsHomePath: false,
  },
  {
    provider: "fx",
    label: "fx",
    runtime: "cli",
    defaultBinary: "fx",
    binaryCandidates: ["fx"],
    aliases: ["fx"],
    defaultModel: defaultModelFor("fx", "default"),
    supportsHomePath: false,
  },
  {
    provider: "muse",
    label: "Muse Code",
    runtime: "cli",
    defaultBinary: "muse",
    binaryCandidates: ["muse"],
    aliases: ["muse", "muse-code", "musecode"],
    defaultModel: defaultModelFor("muse", "default"),
    supportsHomePath: false,
  },
];

const CODING_AGENT_BY_PROVIDER = new Map<CodingAgentProvider, CodingAgentDescriptor>(
  CODING_AGENT_CATALOG.map((descriptor) => [descriptor.provider, descriptor]),
);

const CODING_AGENT_BY_ALIAS = new Map<string, CodingAgentProvider>(
  CODING_AGENT_CATALOG.flatMap((descriptor) => [
    [descriptor.provider.toLowerCase(), descriptor.provider] as const,
    ...descriptor.aliases.map((alias) => [alias.toLowerCase(), descriptor.provider] as const),
  ]),
);

export function getCodingAgentDescriptor(provider: CodingAgentProvider): CodingAgentDescriptor {
  return CODING_AGENT_BY_PROVIDER.get(provider)!;
}

export function resolveCodingAgentProvider(input: string): CodingAgentProvider | undefined {
  const normalized = input.trim().toLowerCase();
  if (normalized.length === 0) return undefined;
  return CODING_AGENT_BY_ALIAS.get(normalized);
}

export function formatSupportedCodingAgents(): string {
  return CODING_AGENT_CATALOG.map((descriptor) => {
    const primaryAlias = descriptor.aliases[0];
    return primaryAlias && primaryAlias !== descriptor.provider
      ? `${descriptor.provider} (${primaryAlias})`
      : descriptor.provider;
  }).join(", ");
}

export class UnknownCodingAgentError extends Schema.TaggedError<UnknownCodingAgentError>()(
  "UnknownCodingAgentError",
  {
    unknownAgents: Schema.Array(Schema.String),
    supportedProviders: Schema.Array(CodingAgentProvider),
  },
) {
  override get message(): string {
    const names = this.unknownAgents.map((name) => `"${name}"`).join(", ");
    const noun = this.unknownAgents.length === 1 ? "coding agent" : "coding agents";
    return `Unknown ${noun}: ${names}. Supported providers: ${formatSupportedCodingAgents()}.`;
  }
}

export class EmptyAgentSetupError extends Schema.TaggedError<EmptyAgentSetupError>()(
  "EmptyAgentSetupError",
  {},
) {
  override get message(): string {
    return "Setup handoff must include at least one coding agent.";
  }
}

export class ContradictoryDefaultCodingAgentError extends Schema.TaggedError<ContradictoryDefaultCodingAgentError>()(
  "ContradictoryDefaultCodingAgentError",
  {
    provider: CodingAgentProvider,
  },
) {
  override get message(): string {
    return `Default provider "${this.provider}" cannot also be disabled in the same setup handoff.`;
  }
}

export class NoEnabledCodingAgentsError extends Schema.TaggedError<NoEnabledCodingAgentsError>()(
  "NoEnabledCodingAgentsError",
  {},
) {
  override get message(): string {
    return "Setup handoff with disableUnselected must enable at least one coding agent.";
  }
}

export type AgentSetupHandoffValidationError =
  | UnknownCodingAgentError
  | EmptyAgentSetupError
  | ContradictoryDefaultCodingAgentError
  | NoEnabledCodingAgentsError;

const AgentSetupIdentifier = TrimmedNonEmptyString.check(
  Schema.isMaxLength(AGENT_SETUP_IDENTIFIER_MAX_LENGTH),
);

const AgentSetupPathString = TrimmedNonEmptyString.check(
  Schema.isMaxLength(AGENT_SETUP_PATH_MAX_LENGTH),
);

const AgentSetupModelString = TrimmedNonEmptyString.check(
  Schema.isMaxLength(AGENT_SETUP_MODEL_MAX_LENGTH),
);

export const AgentSetupHandoffObjectEntry = Schema.Struct({
  provider: AgentSetupIdentifier,
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(AgentSetupPathString),
  homePath: Schema.optionalKey(AgentSetupPathString),
  defaultModel: Schema.optionalKey(AgentSetupModelString),
});
export type AgentSetupHandoffObjectEntry = typeof AgentSetupHandoffObjectEntry.Type;

export const AgentSetupHandoffEntry = Schema.Union([
  AgentSetupIdentifier,
  AgentSetupHandoffObjectEntry,
]);
export type AgentSetupHandoffEntry = typeof AgentSetupHandoffEntry.Type;

/**
 * Versioned setup handoff payload emitted by external wizards (such as `tandem setup`)
 * and consumed by `t3 setup --from <path|->`.
 */
export const AgentSetupHandoff = Schema.Struct({
  schemaVersion: Schema.Literal(AGENT_SETUP_SCHEMA_VERSION),
  archetype: Schema.Literal(AGENT_SETUP_ARCHETYPE),
  source: Schema.optionalKey(AgentSetupIdentifier),
  agents: Schema.Array(AgentSetupHandoffEntry).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(AGENT_SETUP_MAX_AGENTS),
  ),
  defaultProvider: Schema.optionalKey(AgentSetupIdentifier),
  disableUnselected: Schema.optionalKey(Schema.Boolean),
});
export type AgentSetupHandoff = typeof AgentSetupHandoff.Type;

export const AgentSetupHandoffJson = Schema.fromJsonString(AgentSetupHandoff);

export interface NormalizedAgentSelection {
  readonly provider: CodingAgentProvider;
  readonly instanceId: ProviderInstanceId;
  readonly enabled: boolean;
  readonly binaryPath?: string | undefined;
  readonly homePath?: string | undefined;
  readonly defaultModel?: string | undefined;
}

export interface NormalizedAgentSetupHandoff {
  readonly schemaVersion: typeof AGENT_SETUP_SCHEMA_VERSION;
  readonly archetype: typeof AGENT_SETUP_ARCHETYPE;
  readonly source?: string | undefined;
  readonly selections: ReadonlyArray<NormalizedAgentSelection>;
  readonly defaultProvider?: CodingAgentProvider | undefined;
  readonly disableUnselected: boolean;
}

export const normalizeAgentSetupHandoff = Effect.fn("normalizeAgentSetupHandoff")(function* (
  handoff: AgentSetupHandoff,
): Effect.fn.Return<NormalizedAgentSetupHandoff, AgentSetupHandoffValidationError> {
  if (handoff.agents.length === 0) {
    return yield* new EmptyAgentSetupError({});
  }

  const unknown: Array<string> = [];
  const orderedProviders: Array<CodingAgentProvider> = [];
  const byProvider = new Map<CodingAgentProvider, NormalizedAgentSelection>();

  for (const entry of handoff.agents) {
    const rawName = typeof entry === "string" ? entry : entry.provider;
    const provider = resolveCodingAgentProvider(rawName);
    if (provider === undefined) {
      if (!unknown.includes(rawName)) unknown.push(rawName);
      continue;
    }
    const existing = byProvider.get(provider);
    const next: NormalizedAgentSelection =
      typeof entry === "string"
        ? existing === undefined
          ? {
              provider,
              instanceId: defaultInstanceIdForDriver(ProviderDriverKind.make(provider)),
              enabled: true,
            }
          : { ...existing, enabled: true }
        : {
            provider,
            instanceId: defaultInstanceIdForDriver(ProviderDriverKind.make(provider)),
            enabled: entry.enabled ?? existing?.enabled ?? true,
            ...(entry.binaryPath !== undefined
              ? { binaryPath: entry.binaryPath }
              : existing?.binaryPath !== undefined
                ? { binaryPath: existing.binaryPath }
                : {}),
            ...(entry.homePath !== undefined
              ? { homePath: entry.homePath }
              : existing?.homePath !== undefined
                ? { homePath: existing.homePath }
                : {}),
            ...(entry.defaultModel !== undefined
              ? { defaultModel: entry.defaultModel }
              : existing?.defaultModel !== undefined
                ? { defaultModel: existing.defaultModel }
                : {}),
          };
    if (existing === undefined) {
      orderedProviders.push(provider);
    }
    byProvider.set(provider, next);
  }

  let resolvedDefaultProvider: CodingAgentProvider | undefined;
  if (handoff.defaultProvider !== undefined) {
    const provider = resolveCodingAgentProvider(handoff.defaultProvider);
    if (provider === undefined) {
      if (!unknown.includes(handoff.defaultProvider)) {
        unknown.push(handoff.defaultProvider);
      }
    } else {
      resolvedDefaultProvider = provider;
    }
  }

  if (unknown.length > 0) {
    return yield* new UnknownCodingAgentError({
      unknownAgents: unknown,
      supportedProviders: [...CODING_AGENT_PROVIDERS],
    });
  }

  if (resolvedDefaultProvider !== undefined) {
    const existingDefault = byProvider.get(resolvedDefaultProvider);
    if (existingDefault !== undefined && !existingDefault.enabled) {
      return yield* new ContradictoryDefaultCodingAgentError({ provider: resolvedDefaultProvider });
    }
    if (existingDefault === undefined) {
      orderedProviders.push(resolvedDefaultProvider);
      byProvider.set(resolvedDefaultProvider, {
        provider: resolvedDefaultProvider,
        instanceId: defaultInstanceIdForDriver(ProviderDriverKind.make(resolvedDefaultProvider)),
        enabled: true,
      });
    }
  }

  const selections = orderedProviders.map((provider) => byProvider.get(provider)!);
  const disableUnselected = handoff.disableUnselected ?? false;
  if (disableUnselected && !selections.some((selection) => selection.enabled)) {
    return yield* new NoEnabledCodingAgentsError({});
  }

  return {
    schemaVersion: AGENT_SETUP_SCHEMA_VERSION,
    archetype: AGENT_SETUP_ARCHETYPE,
    ...(handoff.source === undefined ? {} : { source: handoff.source }),
    selections,
    ...(resolvedDefaultProvider === undefined ? {} : { defaultProvider: resolvedDefaultProvider }),
    disableUnselected,
  };
});

export const CodingAgentDetectionEntry = Schema.Struct({
  provider: CodingAgentProvider,
  instanceId: ProviderInstanceId,
  label: Schema.String,
  status: CodingAgentReadinessStatus,
  installed: Schema.Boolean,
  binaryPath: Schema.NullOr(Schema.String),
  authenticated: Schema.NullOr(Schema.Boolean),
  ready: Schema.Boolean,
  enabled: Schema.Boolean,
  nextAction: Schema.NullOr(Schema.String),
});
export type CodingAgentDetectionEntry = typeof CodingAgentDetectionEntry.Type;

export const AgentSetupDetectResult = Schema.Struct({
  schemaVersion: Schema.Literal(AGENT_SETUP_SCHEMA_VERSION),
  archetype: Schema.Literal(AGENT_SETUP_ARCHETYPE),
  settingsPath: Schema.String,
  agents: Schema.Array(CodingAgentDetectionEntry),
  detectedProviders: Schema.Array(CodingAgentProvider),
  readyProviders: Schema.Array(CodingAgentProvider),
});
export type AgentSetupDetectResult = typeof AgentSetupDetectResult.Type;

export const AgentSetupProviderChange = Schema.Struct({
  provider: CodingAgentProvider,
  instanceId: ProviderInstanceId,
  label: Schema.String,
  action: AgentSetupProviderAction,
  status: CodingAgentReadinessStatus,
  installed: Schema.Boolean,
  binaryPath: Schema.NullOr(Schema.String),
  authenticated: Schema.NullOr(Schema.Boolean),
  ready: Schema.Boolean,
  nextAction: Schema.NullOr(Schema.String),
});
export type AgentSetupProviderChange = typeof AgentSetupProviderChange.Type;

export const AgentSetupDefaultSelection = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
});
export type AgentSetupDefaultSelection = typeof AgentSetupDefaultSelection.Type;

export const AgentSetupApplyResult = Schema.Struct({
  schemaVersion: Schema.Literal(AGENT_SETUP_SCHEMA_VERSION),
  archetype: Schema.Literal(AGENT_SETUP_ARCHETYPE),
  dryRun: Schema.Boolean,
  changed: Schema.Boolean,
  settingsPath: Schema.String,
  selectedProviders: Schema.Array(CodingAgentProvider),
  defaultModelSelection: Schema.NullOr(AgentSetupDefaultSelection),
  defaultModelSelectionUpdated: Schema.Boolean,
  preservedCustomInstanceIds: Schema.Array(ProviderInstanceId),
  changes: Schema.Array(AgentSetupProviderChange),
  agents: Schema.Array(CodingAgentDetectionEntry),
});
export type AgentSetupApplyResult = typeof AgentSetupApplyResult.Type;
