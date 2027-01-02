import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelCapabilities } from "@t3tools/contracts/model";
import {
  DEFAULT_MODEL_ROUTING_SETTINGS,
  type ModelRoutingSettings,
} from "@t3tools/contracts/modelRouting";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ProviderRoutingTier,
} from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import {
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import {
  antigravityWindowLimitsModel,
  normalizeUsageWindowAt,
  remainingPercent,
  resolveAntigravityModelQuotaFamily,
  wholePercentLeft,
} from "./usageLimits.ts";

export interface KnownModelFamily {
  readonly familyId: string;
  readonly driver: ProviderDriverKind;
  readonly groupLabel: string;
  readonly label: string;
  readonly aliases: ReadonlyArray<string>;
}

export const POOLED_ROUTING_DRIVERS: ReadonlySet<string> = new Set(["antigravity", "claudeAgent"]);

export const KNOWN_MODEL_FAMILIES: ReadonlyArray<KnownModelFamily> = [
  {
    familyId: "gemini-neon",
    driver: ProviderDriverKind.make("antigravity"),
    groupLabel: "Google",
    label: "Neon",
    aliases: ["neon", "gemini-neon"],
  },
  {
    familyId: "gemini-carbon",
    driver: ProviderDriverKind.make("antigravity"),
    groupLabel: "Google",
    label: "Carbon",
    aliases: ["carbon", "gemini-carbon"],
  },
  {
    familyId: "gemini-helium",
    driver: ProviderDriverKind.make("antigravity"),
    groupLabel: "Google",
    label: "Helium",
    aliases: ["helium", "gemini-helium"],
  },
  {
    familyId: "gemini-hydrogen",
    driver: ProviderDriverKind.make("antigravity"),
    groupLabel: "Google",
    label: "Hydrogen",
    aliases: ["hydrogen", "gemini-hydrogen"],
  },
  {
    familyId: "gemini-argon",
    driver: ProviderDriverKind.make("antigravity"),
    groupLabel: "Google",
    label: "Argon",
    aliases: ["argon", "gemini-argon"],
  },
  {
    familyId: "gemini-flash",
    driver: ProviderDriverKind.make("antigravity"),
    groupLabel: "Google",
    label: "Flash",
    aliases: ["flash", "gemini-flash"],
  },
  {
    familyId: "claude-opus",
    driver: ProviderDriverKind.make("claudeAgent"),
    groupLabel: "Anthropic",
    label: "Opus",
    aliases: ["opus", "claude-opus"],
  },
  {
    familyId: "claude-fable",
    driver: ProviderDriverKind.make("claudeAgent"),
    groupLabel: "Anthropic",
    label: "Fable",
    aliases: ["fable", "claude-fable"],
  },
  {
    familyId: "claude-haiku",
    driver: ProviderDriverKind.make("claudeAgent"),
    groupLabel: "Anthropic",
    label: "Haiku",
    aliases: ["haiku", "claude-haiku"],
  },
  {
    familyId: "claude-sonnet",
    driver: ProviderDriverKind.make("claudeAgent"),
    groupLabel: "Anthropic",
    label: "Sonnet",
    aliases: ["sonnet", "claude-sonnet"],
  },
];

export function unifiedGroupLabelForDriver(driver: string): string {
  switch (driver) {
    case "antigravity":
      return "Google";
    case "claudeAgent":
      return "Anthropic";
    case "codex":
      return "OpenAI";
    default:
      return driver;
  }
}

export interface ParsedModelFamily {
  readonly familyId: string;
  readonly driver: ProviderDriverKind;
  readonly version: ReadonlyArray<number>;
  readonly variantPenalty: number;
}

function parseVersionSegments(raw: string): ReadonlyArray<number> {
  const parts = raw
    .split(/[.-]+/)
    .map((segment) => Number.parseInt(segment, 10))
    .filter((value) => Number.isFinite(value) && value >= 0);
  if (parts.length === 0) return [0, 0];
  if (parts.length === 1) return [parts[0]!, 0];
  return parts;
}

function compareVersionTuples(left: ReadonlyArray<number>, right: ReadonlyArray<number>): number {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    if (a !== b) return a - b;
  }
  return 0;
}

const CLAUDE_FAMILY_SLUG =
  /^claude-(opus|fable|sonnet|haiku)-(\d+(?:[.-]\d+)*)(?:-(20\d{6}))?(?:\[[^\]]+\])?$/i;
const GEMINI_ELEMENT_SLUG = /^gemini-(?:(\d+(?:[.-]\d+)*)-)?(neon|carbon|helium|hydrogen|argon)$/i;
const GEMINI_FLASH_SLUG = /^gemini-(\d+(?:[.-]\d+)*)-flash(?:-(low|medium|high))?$/i;

/**
 * Classifies a provider model slug into its SOTA family and comparable version tuple.
 * Keeps Google models under `antigravity` and Anthropic models under `claudeAgent` so
 * third-party Claude slugs on Antigravity never collide with native Claude Code models.
 */
export function parseModelFamily(driver: string, slug: string): ParsedModelFamily | null {
  const normalized = slug.trim().toLowerCase();
  if (!normalized || normalized.includes("orchestrator")) return null;

  if (driver === "claudeAgent") {
    const match = CLAUDE_FAMILY_SLUG.exec(normalized);
    if (!match) return null;
    const tier = match[1]!;
    const version = parseVersionSegments(match[2]!);
    const hasDateSuffix = match[3] !== undefined;
    return {
      familyId: `claude-${tier}`,
      driver: ProviderDriverKind.make("claudeAgent"),
      version,
      variantPenalty: hasDateSuffix ? 1 : 0,
    };
  }

  if (driver === "antigravity") {
    const elementMatch = GEMINI_ELEMENT_SLUG.exec(normalized);
    if (elementMatch) {
      return {
        familyId: `gemini-${elementMatch[2]!}`,
        driver: ProviderDriverKind.make("antigravity"),
        // Generation-less element slugs (e.g. `gemini-helium`, which replaced `gemini-4-hydrogen`)
        // sort above generation-4 numbered slugs in the same family if both ever coexist.
        version: elementMatch[1] ? parseVersionSegments(elementMatch[1]) : [5, 0],
        variantPenalty: 0,
      };
    }
    const flashMatch = GEMINI_FLASH_SLUG.exec(normalized);
    if (flashMatch) {
      const suffix = flashMatch[2];
      return {
        familyId: "gemini-flash",
        driver: ProviderDriverKind.make("antigravity"),
        version: parseVersionSegments(flashMatch[1]!),
        variantPenalty: suffix === undefined ? 0 : suffix === "high" ? 1 : 2,
      };
    }
  }

  return null;
}

/** Resolves shorthand user/agent names like "fable", "neon", "opus" to their family id. */
function resolveFamilyIdFromAlias(input: string): KnownModelFamily | null {
  const normalized = input.trim().toLowerCase().replace(/\s+/g, "-");
  if (!normalized) return null;
  for (const family of KNOWN_MODEL_FAMILIES) {
    if (family.familyId === normalized || family.aliases.some((alias) => alias === normalized)) {
      return family;
    }
  }
  return null;
}

function tokenizeForExclusion(value: string): ReadonlyArray<string> {
  return value
    .trim()
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

/**
 * Matches an exclusion pattern on token boundaries (e.g. `ie` matches `claude-ie`, `claude_ie`,
 * `~/.claude-ie`, `Claude IE`, `keychain://claude-ie/api-key`, never unrelated substrings).
 */
export function matchesExcludedRoutingPattern(
  candidateText: string | undefined | null,
  pattern: string,
): boolean {
  if (!candidateText) return false;
  const patternTokens = tokenizeForExclusion(pattern);
  if (patternTokens.length === 0) return false;
  const candidateTokens = tokenizeForExclusion(candidateText);
  if (candidateTokens.length < patternTokens.length) return false;
  for (let start = 0; start <= candidateTokens.length - patternTokens.length; start += 1) {
    let allMatch = true;
    for (let offset = 0; offset < patternTokens.length; offset += 1) {
      if (candidateTokens[start + offset] !== patternTokens[offset]) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) return true;
  }
  return false;
}

function readConfigHomePath(config: unknown): string | undefined {
  if (config === null || typeof config !== "object" || Array.isArray(config)) return undefined;
  const homePath = (config as { readonly homePath?: unknown }).homePath;
  return typeof homePath === "string" && homePath.trim().length > 0 ? homePath.trim() : undefined;
}

function hasCustomNonFirstPartyBaseUrl(instance: ProviderInstanceConfig | undefined): boolean {
  if (!instance?.environment) return false;
  for (const variable of instance.environment) {
    if (variable.name !== "ANTHROPIC_BASE_URL") continue;
    if (typeof variable.value !== "string") return true;
    const trimmed = variable.value.trim();
    if (!trimmed) continue;
    try {
      const host = new URL(trimmed).hostname.toLowerCase();
      if (host !== "api.anthropic.com") return true;
    } catch {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if an instance points to a custom / remote hosted endpoint (such as Google Colab,
 * Modal, or a local OpenAI/Anthropic-compatible server) rather than a first-party vendor API.
 */
export function isCustomHostedProviderInstance(
  instanceConfig: ProviderInstanceConfig | undefined,
  provider: Pick<ServerProvider, "auth"> | undefined,
): boolean {
  if (provider?.auth?.endpoint !== undefined) return true;
  return hasCustomNonFirstPartyBaseUrl(instanceConfig);
}

/**
 * Returns true if an instance matches a user/default routing exclusion pattern (e.g. Claude IE).
 */
export function matchesExcludedInstancePatterns(
  instanceId: ProviderInstanceId | string,
  instanceConfig: ProviderInstanceConfig | undefined,
  provider: Pick<ServerProvider, "displayName"> | undefined,
  routingSettings: Pick<
    ModelRoutingSettings,
    "excludedInstancePatterns"
  > = DEFAULT_MODEL_ROUTING_SETTINGS,
): boolean {
  const patterns = routingSettings.excludedInstancePatterns;
  const candidates: Array<string | undefined> = [
    String(instanceId),
    instanceConfig?.displayName,
    provider?.displayName,
    readConfigHomePath(instanceConfig?.config),
    ...(instanceConfig?.environment ?? []).flatMap((variable) =>
      typeof variable.value === "string" ? [] : [variable.value.provider, variable.value.reference],
    ),
  ];
  for (const pattern of patterns) {
    if (candidates.some((candidate) => matchesExcludedRoutingPattern(candidate, pattern))) {
      return true;
    }
  }
  return false;
}

export function resolveInstanceRoutingTier(
  instanceId: ProviderInstanceId,
  instanceConfig: ProviderInstanceConfig | undefined,
  provider: Pick<ServerProvider, "driver" | "displayName" | "auth"> | undefined,
  routingSettings: Pick<
    ModelRoutingSettings,
    "excludedInstancePatterns"
  > = DEFAULT_MODEL_ROUTING_SETTINGS,
): ProviderRoutingTier {
  if (instanceConfig?.routingTier === "excluded") return "excluded";
  if (isInstanceExcludedFromRouting(instanceId, instanceConfig, provider, routingSettings)) {
    return "excluded";
  }
  return instanceConfig?.routingTier ?? "subscription";
}

/**
 * Returns true if an instance must never participate in automatic pooled routing
 * (explicit `excluded` tier, Claude IE / excluded patterns, or custom non-first-party endpoints).
 */
export function isInstanceExcludedFromRouting(
  instanceId: ProviderInstanceId | string,
  instanceConfig: ProviderInstanceConfig | undefined,
  provider: Pick<ServerProvider, "driver" | "displayName" | "auth"> | undefined,
  routingSettings: Pick<
    ModelRoutingSettings,
    "excludedInstancePatterns"
  > = DEFAULT_MODEL_ROUTING_SETTINGS,
): boolean {
  if (instanceConfig?.routingTier === "excluded") return true;
  if (isCustomHostedProviderInstance(instanceConfig, provider)) return true;
  return matchesExcludedInstancePatterns(instanceId, instanceConfig, provider, routingSettings);
}

/**
 * Parses a comma- or newline-separated `excludedInstancePatterns` input into unique trimmed tokens.
 */
export function parseExcludedRoutingPatternsInput(raw: string): ReadonlyArray<string> {
  const seen = new Set<string>();
  const out: Array<string> = [];
  for (const part of raw.split(/[\n,]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/**
 * Returns true when `projectId` explicitly opts into `instanceId` via per-project provider
 * enablement (`providerInstances[instanceId].enabled === true`) or an explicit per-project
 * model override (`defaultModelSelection` or optional text-generation overrides).
 */
export function isProjectOptedIntoProviderInstance(input: {
  readonly settings: Pick<ServerSettings, "projectSettingsOverrides">;
  readonly projectId: ProjectId | null | undefined;
  readonly instanceId: ProviderInstanceId;
  readonly includeTextGenerationSelections?: boolean;
}): boolean {
  if (!input.projectId) return false;
  const overrides = input.settings.projectSettingsOverrides?.[input.projectId];
  if (!overrides) return false;
  if (overrides.providerInstances?.[input.instanceId]?.enabled === true) {
    return true;
  }
  if (overrides.defaultModelSelection?.instanceId === input.instanceId) {
    return true;
  }
  if (input.includeTextGenerationSelections === true) {
    if (
      overrides.textGenerationModelSelection?.instanceId === input.instanceId ||
      overrides.sourceControlWriterModelSelection?.instanceId === input.instanceId ||
      overrides.reviewGuideModelSelection?.instanceId === input.instanceId
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true when a sticky, carried, or inherited model selection on `instanceId` may carry
 * into `projectId`: the instance must be enabled on `projectId`, and any routing-excluded
 * non-custom-hosted account (such as a work login) requires an explicit opt-in on `projectId`.
 */
export function isInstanceAllowedForProjectCarry(input: {
  readonly instanceId: ProviderInstanceId;
  readonly provider?: Pick<ServerProvider, "driver" | "displayName" | "auth"> | undefined;
  readonly settings: Pick<
    ServerSettings,
    "providerInstances" | "projectSettingsOverrides" | "modelRouting"
  >;
  readonly projectId: ProjectId | null;
}): boolean {
  const normalizedSettings =
    input.settings.providerInstances && input.settings.projectSettingsOverrides
      ? input.settings
      : {
          ...input.settings,
          providerInstances: input.settings.providerInstances ?? {},
          projectSettingsOverrides: input.settings.projectSettingsOverrides ?? {},
        };
  if (
    !resolveProjectProviderInstanceEnabled(normalizedSettings, input.projectId, input.instanceId)
  ) {
    return false;
  }
  const instanceConfig = normalizedSettings.providerInstances[input.instanceId];
  const routing = normalizedSettings.modelRouting ?? DEFAULT_MODEL_ROUTING_SETTINGS;
  const isAllowedCustomHosted =
    isCustomHostedProviderInstance(instanceConfig, input.provider) &&
    !matchesExcludedInstancePatterns(input.instanceId, instanceConfig, input.provider, routing);
  if (isAllowedCustomHosted) {
    return true;
  }
  if (isInstanceExcludedFromRouting(input.instanceId, instanceConfig, input.provider, routing)) {
    return isProjectOptedIntoProviderInstance({
      settings: normalizedSettings,
      projectId: input.projectId,
      instanceId: input.instanceId,
    });
  }
  return true;
}

/**
 * Returns true when unified model routing is enabled and both instances belong to the same
 * non-excluded routing pool (same pooled driver such as `claudeAgent` or `antigravity`).
 */
export function arePooledRoutingInstances(input: {
  readonly leftInstanceId: ProviderInstanceId;
  readonly rightInstanceId: ProviderInstanceId;
  readonly providers?: ReadonlyArray<
    Pick<ServerProvider, "instanceId" | "driver" | "displayName" | "auth">
  >;
  readonly providerInstances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly routingSettings: ModelRoutingSettings | undefined;
}): boolean {
  const routing = input.routingSettings;
  if (!routing?.enabled) return false;
  const resolvePoolDriver = (instanceId: ProviderInstanceId): string | null => {
    const provider = input.providers?.find((candidate) => candidate.instanceId === instanceId);
    const config = input.providerInstances[instanceId];
    const driver = provider?.driver ?? config?.driver;
    if (!driver || !POOLED_ROUTING_DRIVERS.has(driver)) return null;
    if (isInstanceExcludedFromRouting(instanceId, config, provider, routing)) return null;
    return driver;
  };
  const leftDriver = resolvePoolDriver(input.leftInstanceId);
  if (leftDriver === null) return false;
  return leftDriver === resolvePoolDriver(input.rightInstanceId);
}

const CLAUDE_SCOPED_WINDOW_PREFIX = "seven_day_";
const scopeToken = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_");

function windowMetersModel(
  driver: string,
  window: ServerProviderUsageWindow,
  model: string,
  allWindows?: ReadonlyArray<ServerProviderUsageWindow>,
): boolean {
  if (window.modelIds !== undefined && !window.modelIds.includes(model)) return false;
  if (window.providerIds !== undefined && !window.providerIds.includes(model.split("/")[0] ?? "")) {
    return false;
  }
  switch (driver) {
    case "claudeAgent":
      return (
        !window.id.startsWith(CLAUDE_SCOPED_WINDOW_PREFIX) ||
        (model !== "" &&
          scopeToken(model).includes(window.id.slice(CLAUDE_SCOPED_WINDOW_PREFIX.length)))
      );
    case "antigravity":
      return antigravityWindowLimitsModel(window, model, allWindows);
    case "opencode":
      return !window.id.startsWith("go_") || model.startsWith("opencode-go/");
    default:
      return true;
  }
}

function isOverageWindow(driver: string, id: string): boolean {
  return (
    (driver === "claudeAgent" && id === "monthly_spend") ||
    (driver === "codex" && id === "individual")
  );
}

function parseResetMs(iso: string | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export interface RoutingQuotaReading {
  readonly status: "remaining" | "unknown" | "exhausted";
  readonly remainingPercent: number | null;
  /** Soonest upcoming reset (preferring weekly allotment reset, else session/other reset). */
  readonly allotmentResetAtMs: number | null;
  readonly weeklyResetAtMs: number | null;
  /** False for a login read only through its session, such as before its first full usage probe. */
  readonly hasWeeklyWindow: boolean;
  /** When an exhausted login serves the model again: the last of its spent windows to reset. */
  readonly availableAtMs: number | null;
}

function hasReadableUsageLimits(
  provider: Pick<ServerProvider, "auth" | "usageLimits">,
): provider is Pick<ServerProvider, "auth"> & {
  readonly usageLimits: NonNullable<ServerProvider["usageLimits"]>;
} {
  const limits = provider.usageLimits;
  if (!limits || limits.needsUsageAccess === true || provider.auth.endpoint !== undefined) {
    return false;
  }
  if (limits.unavailable === undefined) return true;
  // Live streamed rate-limit windows remain usable even if a separate probe failed.
  return limits.unavailable.reason === "probeFailed" && limits.windows.length > 0;
}

/**
 * Matches an Antigravity `usage_limit` cooldown model/bucket key against a target model slug,
 * respecting Antigravity's shared quota families (`gemini`, `carbon`, `argon`, `3p`).
 */
export function antigravityCooldownMatchesModel(
  recordedModelOrFamily: string,
  targetModel: string,
  allWindows?: ReadonlyArray<ServerProviderUsageWindow>,
): boolean {
  const left = recordedModelOrFamily.trim().toLowerCase();
  const right = targetModel.trim().toLowerCase();
  if (!left || !right) return false;
  if (left === right) return true;
  const leftFamily = resolveAntigravityModelQuotaFamily(left, allWindows);
  const rightFamily = resolveAntigravityModelQuotaFamily(right, allWindows);
  return leftFamily !== null && leftFamily === rightFamily;
}

/** The quota windows a refusal of `model` can come from; a null model means the whole login. */
function refusingWindows(
  provider: Pick<ServerProvider, "driver"> & {
    readonly usageLimits: NonNullable<ServerProvider["usageLimits"]>;
  },
  model: string | null,
): ReadonlyArray<ServerProviderUsageWindow> {
  const { windows } = provider.usageLimits;
  return windows.filter((window) => {
    if (isOverageWindow(provider.driver, window.id)) return false;
    if (model === null || model === "") {
      return (
        provider.driver !== "claudeAgent" || !window.id.startsWith(CLAUDE_SCOPED_WINDOW_PREFIX)
      );
    }
    return windowMetersModel(provider.driver, window, model, windows);
  });
}

/** The window of `model` with the least left, and when it resets. Null without a reading. */
export function tightestQuotaWindow(
  provider: Pick<ServerProvider, "driver" | "auth" | "usageLimits"> | undefined,
  model: string | null,
  nowMs: number,
): { readonly remainingPercent: number; readonly resetsAtMs: number | null } | null {
  if (!provider || !hasReadableUsageLimits(provider)) return null;
  if (provider.usageLimits.unavailable !== undefined) return null;
  let tightest: { remainingPercent: number; resetsAtMs: number | null } | null = null;
  for (const rawWindow of refusingWindows(provider, model)) {
    const window = normalizeUsageWindowAt(rawWindow, nowMs);
    const remaining = remainingPercent(window, nowMs);
    if (tightest === null || remaining < tightest.remainingPercent) {
      tightest = { remainingPercent: remaining, resetsAtMs: parseResetMs(window.resetsAt) };
    }
  }
  return tightest;
}

/** A login this low may refuse its next turn, so it serves only when no fuller login can. */
export const NEARLY_SPENT_PERCENT = 1;
/** Google can refuse while its meter still shows a sliver, so a sliver lifts only an older refusal. */
const NEARLY_SPENT_RETRY_MS = 60 * 60_000;

/**
 * True when a `usageLimits` reading taken after a `usage_limit` refusal shows every window of the
 * model has quota left. An undated refusal accepts any reading with more than a sliver.
 */
export function isUsageLimitCooldownSuperseded(
  provider: Pick<ServerProvider, "driver" | "auth" | "usageLimits"> | undefined,
  model: string | null,
  cooldown: RuntimeCooldown,
  nowMs: number,
): boolean {
  if (cooldown.reason !== "usage_limit" || cooldown.held) return false;
  if (!provider || !hasReadableUsageLimits(provider)) return false;
  const limits = provider.usageLimits;
  if (limits.unavailable !== undefined) return false;
  const checkedAtMs = parseResetMs(limits.checkedAt);
  if (checkedAtMs === null) return false;
  if (cooldown.recordedAtMs !== undefined) {
    if (checkedAtMs <= cooldown.recordedAtMs) return false;
  } else if (checkedAtMs > nowMs) {
    return false;
  }
  const meteringWindows = refusingWindows(provider, model);
  if (meteringWindows.length === 0) return false;
  const sliverCounts =
    cooldown.recordedAtMs !== undefined &&
    checkedAtMs - cooldown.recordedAtMs >= NEARLY_SPENT_RETRY_MS;
  return meteringWindows.every(
    (window) => remainingPercent(window, nowMs) > (sliverCounts ? 0 : NEARLY_SPENT_PERCENT),
  );
}

export function providerRoutingCooldown(
  provider: Pick<ServerProvider, "routingState"> &
    Partial<Pick<ServerProvider, "driver" | "auth" | "usageLimits">>,
  model: string | null,
  nowMs: number,
): RuntimeCooldown | null {
  const state = provider.routingState;
  if (!state) return null;
  const fullProvider =
    provider.driver !== undefined && provider.auth !== undefined
      ? (provider as Pick<ServerProvider, "driver" | "auth" | "usageLimits">)
      : undefined;
  const instanceUntil = parseResetMs(state.cooldownUntil);
  const instanceRecordedAtMs = parseResetMs(state.cooldownRecordedAt) ?? undefined;
  const candidateInstance: RuntimeCooldown | null =
    instanceUntil !== null &&
    instanceUntil > nowMs &&
    state.cooldownReason !== undefined &&
    !(provider.driver === "antigravity" && state.cooldownReason === "usage_limit")
      ? {
          untilMs: instanceUntil,
          reason: state.cooldownReason,
          ...(instanceRecordedAtMs !== undefined ? { recordedAtMs: instanceRecordedAtMs } : {}),
        }
      : null;
  const activeInstance =
    candidateInstance !== null &&
    !isUsageLimitCooldownSuperseded(fullProvider, model, candidateInstance, nowMs)
      ? candidateInstance
      : null;

  let activeModel: RuntimeCooldown | null = null;
  if (model && state.modelCooldowns) {
    for (const [recordedModel, entry] of Object.entries(state.modelCooldowns)) {
      const exactMatch = recordedModel === model;
      const familyMatch =
        !exactMatch &&
        provider.driver === "antigravity" &&
        entry.reason === "usage_limit" &&
        antigravityCooldownMatchesModel(recordedModel, model, provider.usageLimits?.windows);
      if (!exactMatch && !familyMatch) continue;
      const modelUntil = parseResetMs(entry.until);
      if (modelUntil === null || modelUntil <= nowMs) continue;
      const recordedAtMs = parseResetMs(entry.recordedAt) ?? undefined;
      const candidate: RuntimeCooldown = {
        untilMs: modelUntil,
        reason: entry.reason,
        ...(recordedAtMs !== undefined ? { recordedAtMs } : {}),
      };
      if (isUsageLimitCooldownSuperseded(fullProvider, model, candidate, nowMs)) {
        continue;
      }
      if (activeModel === null || candidate.untilMs > activeModel.untilMs) {
        activeModel = candidate;
      }
    }
  }

  if (activeInstance && activeModel) {
    return activeInstance.untilMs >= activeModel.untilMs ? activeInstance : activeModel;
  }
  return activeInstance ?? activeModel;
}

export function isCreditLaneReady(
  provider: Pick<ServerProvider, "instanceId" | "routingState">,
  nowMs: number,
  cooldowns?: ReadonlyMap<string, RuntimeCooldown> | undefined,
): boolean {
  const creditStatus = provider.routingState?.creditStatus;
  if (creditStatus === "exhausted" || creditStatus === "unavailable") {
    return false;
  }
  if (providerRoutingCooldown(provider, null, nowMs) !== null) {
    return false;
  }
  if (activeCooldownFor(cooldowns, provider.instanceId, "", nowMs) !== null) {
    return false;
  }
  return true;
}

/**
 * Evaluates a provider instance's remaining quota and soonest expiring allotment window
 * for a specific model (respecting model-scoped windows such as `seven_day_fable` and
 * Antigravity's separate Gemini vs 3P buckets).
 */
export function evaluateRoutingQuota(
  provider: Pick<ServerProvider, "driver" | "auth" | "usageLimits" | "routingState">,
  model: string | null,
  nowMs: number,
): RoutingQuotaReading {
  const activeCooldown = providerRoutingCooldown(provider, model, nowMs);
  const cooldownBlocked = activeCooldown?.reason === "usage_limit";
  if (!hasReadableUsageLimits(provider)) {
    if (cooldownBlocked) {
      return {
        status: "exhausted",
        remainingPercent: 0,
        allotmentResetAtMs: activeCooldown.untilMs,
        weeklyResetAtMs: null,
        hasWeeklyWindow: false,
        availableAtMs: activeCooldown.untilMs,
      };
    }
    return {
      status: "unknown",
      remainingPercent: null,
      allotmentResetAtMs: null,
      weeklyResetAtMs: null,
      hasWeeklyWindow: false,
      availableAtMs: null,
    };
  }
  const limits = provider.usageLimits;

  const activeWindows = limits.windows
    .filter((window) => !isOverageWindow(provider.driver, window.id))
    .filter((window) =>
      model === null ? true : windowMetersModel(provider.driver, window, model, limits.windows),
    )
    .map((rawWindow) => {
      const window = normalizeUsageWindowAt(rawWindow, nowMs);
      const resetMs = parseResetMs(window.resetsAt);
      return {
        window,
        remainingPercent: remainingPercent(window, nowMs),
        futureResetMs: resetMs,
      };
    });

  if (activeWindows.length === 0) {
    if (cooldownBlocked) {
      return {
        status: "exhausted",
        remainingPercent: 0,
        allotmentResetAtMs: activeCooldown.untilMs,
        weeklyResetAtMs: null,
        hasWeeklyWindow: false,
        availableAtMs: activeCooldown.untilMs,
      };
    }
    return {
      status: "unknown",
      remainingPercent: null,
      allotmentResetAtMs: null,
      weeklyResetAtMs: null,
      hasWeeklyWindow: false,
      availableAtMs: null,
    };
  }

  let exhausted = cooldownBlocked;
  let minRemaining = cooldownBlocked ? 0 : Number.POSITIVE_INFINITY;
  let soonestWeeklyResetMs: number | null = null;
  let soonestAnyResetMs: number | null = cooldownBlocked ? activeCooldown.untilMs : null;
  let availableAtMs: number | null = cooldownBlocked ? activeCooldown.untilMs : null;

  for (const entry of activeWindows) {
    if (entry.remainingPercent <= 0) {
      exhausted = true;
      if (entry.futureResetMs !== null) {
        availableAtMs = Math.max(availableAtMs ?? 0, entry.futureResetMs);
      }
    }
    if (entry.remainingPercent < minRemaining) {
      minRemaining = entry.remainingPercent;
    }
    if (entry.futureResetMs !== null) {
      if (soonestAnyResetMs === null || entry.futureResetMs < soonestAnyResetMs) {
        soonestAnyResetMs = entry.futureResetMs;
      }
      if (
        entry.window.kind === "weekly" &&
        (soonestWeeklyResetMs === null || entry.futureResetMs < soonestWeeklyResetMs)
      ) {
        soonestWeeklyResetMs = entry.futureResetMs;
      }
    }
  }

  return {
    status: exhausted ? "exhausted" : "remaining",
    remainingPercent: Number.isFinite(minRemaining) ? minRemaining : null,
    allotmentResetAtMs: soonestWeeklyResetMs ?? soonestAnyResetMs,
    weeklyResetAtMs: soonestWeeklyResetMs,
    hasWeeklyWindow: activeWindows.some((entry) => entry.window.kind === "weekly"),
    availableAtMs,
  };
}

export interface PooledModelQuotaSummary {
  /** The window `remainingPercentSum` sums, such as the weekly pool of a group header. */
  readonly windowKind: ServerProviderUsageWindow["kind"] | null;
  /** Summed remaining % across reporting subscription accounts on the single-account scale (e.g. 95, 187, 51, 270). */
  readonly remainingPercentSum: number | null;
  readonly capacityPercent: number | null;
  readonly nextResetAtMs: number | null;
  readonly nextResetRestoresPercent: number | null;
  readonly reportingAccountCount: number;
}

function windowAppliesToGroupHeader(
  driver: string,
  window: ServerProviderUsageWindow,
  allWindows: ReadonlyArray<ServerProviderUsageWindow>,
): boolean {
  if (isOverageWindow(driver, window.id)) return false;
  if (driver === "claudeAgent") {
    return !window.id.startsWith(CLAUDE_SCOPED_WINDOW_PREFIX);
  }
  if (driver === "antigravity") {
    return antigravityWindowLimitsModel(window, "gemini-4-neon", allWindows);
  }
  return true;
}

/** Whether the windows a group header sums also meter `model`, so the two can be compared. */
export function groupHeaderMeasuresModel(
  provider: Pick<ServerProvider, "driver" | "usageLimits">,
  model: string,
): boolean {
  const windows = provider.usageLimits?.windows ?? [];
  return windows.some(
    (window) =>
      windowAppliesToGroupHeader(provider.driver, window, windows) &&
      windowMetersModel(provider.driver, window, model, windows),
  );
}

/**
 * Sums remaining quota across subscription accounts on the single-account scale (same math
 * as Usage -> Limits) and picks the tightest pooled window for a model or provider group.
 */
export function summarizePooledQuotaForModel(input: {
  readonly providers: ReadonlyArray<
    Pick<ServerProvider, "instanceId" | "driver" | "auth" | "usageLimits" | "routingState">
  >;
  readonly providerInstances?: Readonly<Record<string, ProviderInstanceConfig>> | undefined;
  readonly model: string | null;
  readonly nowMs: number;
}): PooledModelQuotaSummary {
  const byWindowKey = new Map<
    string,
    Array<{
      readonly kind: ServerProviderUsageWindow["kind"];
      readonly usedPercent: number;
      readonly remainingPercent: number;
      readonly refillPercent: number;
      readonly futureResetMs: number | null;
    }>
  >();
  const reportingInstanceIds = new Set<ProviderInstanceId>();

  for (const provider of input.providers) {
    const tier = input.providerInstances?.[provider.instanceId]?.routingTier;
    if (tier === "credits" || tier === "excluded") continue;
    const cooldownModel =
      input.model === null && provider.driver === "antigravity" ? "gemini-4-neon" : input.model;
    const activeCooldown = providerRoutingCooldown(provider, cooldownModel, input.nowMs);
    const cooldownLimited = activeCooldown?.reason === "usage_limit";
    const readableLimits = hasReadableUsageLimits(provider) ? provider.usageLimits : null;
    if (!readableLimits) {
      continue;
    }

    const normalizedAllWindows = readableLimits.windows.map((window) =>
      normalizeUsageWindowAt(window, input.nowMs),
    );
    const windows = normalizedAllWindows.filter((window) =>
      input.model === null
        ? windowAppliesToGroupHeader(provider.driver, window, normalizedAllWindows)
        : !isOverageWindow(provider.driver, window.id) &&
          windowMetersModel(provider.driver, window, input.model, normalizedAllWindows),
    );
    if (windows.length === 0) continue;
    reportingInstanceIds.add(provider.instanceId);
    const hasSessionWindow = windows.some((window) => window.kind === "session");

    // Claude's overall weekly cap blocks/caps model-scoped sub-caps (like Fable) and sessions;
    // Codex and Antigravity weekly caps likewise suppress or cap their matching session windows.
    const claudeSharedWeeklyWindow =
      provider.driver === "claudeAgent"
        ? normalizedAllWindows.find((window) => window.id === "seven_day")
        : undefined;
    const codexSharedWeeklyWindow =
      provider.driver === "codex"
        ? normalizedAllWindows.find(
            (window) => window.kind === "weekly" && window.id !== "individual",
          )
        : undefined;

    for (const window of windows) {
      const resetMs = parseResetMs(window.resetsAt);
      const antigravityMatchingWeekly =
        provider.driver === "antigravity" && window.kind === "session"
          ? normalizedAllWindows.find(
              (candidate) =>
                candidate.kind === "weekly" &&
                antigravityCooldownMatchesModel(
                  candidate.familyId ?? candidate.id,
                  window.familyId ?? window.id,
                  normalizedAllWindows,
                ),
            )
          : undefined;
      const matchingWeekly =
        claudeSharedWeeklyWindow !== undefined &&
        (window.kind === "session" || window.id.startsWith(CLAUDE_SCOPED_WINDOW_PREFIX))
          ? claudeSharedWeeklyWindow
          : codexSharedWeeklyWindow !== undefined && window.kind === "session"
            ? codexSharedWeeklyWindow
            : antigravityMatchingWeekly;
      const clampedWindowUsed = Math.max(0, Math.min(100, window.usedPercent));
      const clampedMatchingWeeklyUsed =
        matchingWeekly !== undefined
          ? Math.max(0, Math.min(100, matchingWeekly.usedPercent))
          : null;
      const suppressingWeekly =
        matchingWeekly !== undefined &&
        matchingWeekly !== window &&
        clampedMatchingWeeklyUsed !== null &&
        clampedMatchingWeeklyUsed >= 100
          ? matchingWeekly
          : undefined;
      // A short 5h session cooldown (`activeCooldown.untilMs << weeklyResetMs`) must not clobber
      // the weekly allotment to 100% used when a session window meters the 5h cooldown (or on the
      // `model === null` weekly group header).
      const isShortSessionCooldownOnWeekly =
        cooldownLimited &&
        window.kind === "weekly" &&
        (input.model === null || hasSessionWindow) &&
        resetMs !== null &&
        activeCooldown.untilMs < resetMs - 60_000;
      const windowCooldownLimited = cooldownLimited && !isShortSessionCooldownOnWeekly;

      // A model cannot draw on a week whose short session window is spent until that one resets.
      const spentSessionResetMs =
        input.model !== null && window.kind === "weekly" && clampedWindowUsed < 100
          ? windows.reduce<number | null>((latest, candidate) => {
              const until = parseResetMs(candidate.resetsAt);
              return candidate.kind === "session" && candidate.usedPercent >= 100 && until !== null
                ? Math.max(latest ?? 0, until)
                : latest;
            }, null)
          : null;

      let suppressedResetMs: number | null = null;
      let suppressedRefillPercent = 0;
      if (suppressingWeekly !== undefined) {
        const weeklyResetMs = parseResetMs(suppressingWeekly.resetsAt);
        if (weeklyResetMs !== null) {
          if (resetMs === null && clampedWindowUsed <= 0) {
            suppressedResetMs = weeklyResetMs;
            suppressedRefillPercent = 100;
          } else if (resetMs !== null) {
            if (resetMs <= weeklyResetMs) {
              suppressedResetMs = weeklyResetMs;
              suppressedRefillPercent = 100;
            } else if (clampedWindowUsed >= 100) {
              suppressedResetMs = resetMs;
              suppressedRefillPercent = 100;
            } else {
              suppressedResetMs = weeklyResetMs;
              suppressedRefillPercent = 100 - clampedWindowUsed;
            }
          } else {
            suppressedResetMs = weeklyResetMs;
            suppressedRefillPercent = 100 - clampedWindowUsed;
          }
        } else {
          suppressedResetMs = resetMs;
        }
      }

      const usedPercent =
        windowCooldownLimited || suppressingWeekly !== undefined || spentSessionResetMs !== null
          ? 100
          : clampedWindowUsed;
      const remaining = 100 - usedPercent;
      const futureResetMs =
        suppressingWeekly !== undefined
          ? windowCooldownLimited
            ? Math.max(activeCooldown.untilMs, suppressedResetMs ?? 0) || null
            : suppressedResetMs
          : windowCooldownLimited
            ? activeCooldown.untilMs
            : (spentSessionResetMs ?? resetMs);

      let refillPercent =
        suppressingWeekly !== undefined
          ? suppressedRefillPercent
          : windowCooldownLimited &&
              window.kind === "weekly" &&
              resetMs !== null &&
              activeCooldown.untilMs < resetMs - 60_000
            ? 100 - clampedWindowUsed
            : spentSessionResetMs !== null
              ? 100 - clampedWindowUsed
              : usedPercent;
      if (
        suppressingWeekly === undefined &&
        matchingWeekly !== undefined &&
        matchingWeekly !== window &&
        clampedMatchingWeeklyUsed !== null
      ) {
        const weeklyResetMs = parseResetMs(matchingWeekly.resetsAt);
        if (!(weeklyResetMs !== null && futureResetMs !== null && weeklyResetMs <= futureResetMs)) {
          const weeklyRemaining = Math.max(0, 100 - clampedMatchingWeeklyUsed);
          refillPercent = Math.min(refillPercent, weeklyRemaining);
        }
      }

      const key = provider.driver === "codex" ? window.kind : `${window.kind}:${window.id}`;
      const list = byWindowKey.get(key);
      const entry = {
        kind: window.kind,
        usedPercent,
        remainingPercent: remaining,
        refillPercent,
        futureResetMs,
      };
      if (list) list.push(entry);
      else byWindowKey.set(key, [entry]);
    }
  }

  if (byWindowKey.size === 0) {
    return {
      windowKind: null,
      remainingPercentSum: null,
      capacityPercent: null,
      nextResetAtMs: null,
      nextResetRestoresPercent: null,
      reportingAccountCount: reportingInstanceIds.size,
    };
  }

  const summaries = [...byWindowKey.values()].map((members) => {
    const remainingSum = wholePercentLeft(
      members.reduce((sum, member) => sum + member.remainingPercent, 0),
    );
    const capacityPercent = members.length * 100;
    const upcomingResets = members
      .filter((member) => member.futureResetMs !== null && Math.round(member.refillPercent) > 0)
      .sort((left, right) => left.futureResetMs! - right.futureResetMs!);
    const nextReset = upcomingResets[0];
    return {
      kind: members[0]!.kind,
      remainingPercentSum: remainingSum,
      capacityPercent,
      nextResetAtMs: nextReset?.futureResetMs ?? null,
      nextResetRestoresPercent: nextReset ? Math.round(nextReset.refillPercent) : null,
    };
  });

  // For a group header, prefer the primary weekly pool when available (matching Usage -> Limits).
  const preferredPool =
    input.model === null ? summaries.filter((entry) => entry.kind === "weekly") : summaries;
  const candidates = preferredPool.length > 0 ? preferredPool : summaries;
  candidates.sort((left, right) => {
    if (left.remainingPercentSum !== right.remainingPercentSum) {
      return left.remainingPercentSum - right.remainingPercentSum;
    }
    return (
      (left.nextResetAtMs ?? Number.POSITIVE_INFINITY) -
      (right.nextResetAtMs ?? Number.POSITIVE_INFINITY)
    );
  });
  const tightest = candidates[0]!;
  return {
    windowKind: tightest.kind,
    remainingPercentSum: tightest.remainingPercentSum,
    capacityPercent: tightest.capacityPercent,
    nextResetAtMs: tightest.nextResetAtMs,
    nextResetRestoresPercent: tightest.nextResetRestoresPercent,
    reportingAccountCount: reportingInstanceIds.size,
  };
}

export interface RuntimeCooldown {
  readonly untilMs: number;
  readonly reason: "usage_limit" | "credit_exhausted" | "model_unsupported";
  readonly recordedAtMs?: number | undefined;
  /** Keeps server restarts off the login after a refusal; no reading lifts it early. */
  readonly held?: true | undefined;
}

export function cooldownLookupKey(instanceId: ProviderInstanceId, model?: string | null): string {
  return model ? `${instanceId}\0${model}` : String(instanceId);
}

export function activeCooldownFor(
  cooldowns: ReadonlyMap<string, RuntimeCooldown> | undefined,
  instanceId: ProviderInstanceId,
  model: string,
  nowMs: number,
  provider?: Pick<ServerProvider, "driver" | "auth" | "usageLimits"> | undefined,
): RuntimeCooldown | null {
  if (!cooldowns || cooldowns.size === 0) return null;
  const instanceHit = cooldowns.get(cooldownLookupKey(instanceId));
  const activeInstance =
    instanceHit &&
    instanceHit.untilMs > nowMs &&
    !(provider?.driver === "antigravity" && instanceHit.reason === "usage_limit") &&
    !isUsageLimitCooldownSuperseded(provider, model || null, instanceHit, nowMs)
      ? instanceHit
      : null;

  let activeModel: RuntimeCooldown | null = null;
  if (model) {
    const prefix = `${instanceId}\0`;
    for (const [key, entry] of cooldowns.entries()) {
      if (entry.untilMs <= nowMs || !key.startsWith(prefix)) continue;
      const recordedModel = key.slice(prefix.length);
      if (!recordedModel) continue;
      const exactMatch = recordedModel === model;
      const familyMatch =
        !exactMatch &&
        provider?.driver === "antigravity" &&
        entry.reason === "usage_limit" &&
        antigravityCooldownMatchesModel(recordedModel, model, provider.usageLimits?.windows);
      if (!exactMatch && !familyMatch) continue;
      if (isUsageLimitCooldownSuperseded(provider, model, entry, nowMs)) continue;
      if (activeModel === null || entry.untilMs > activeModel.untilMs) {
        activeModel = entry;
      }
    }
  }

  if (activeInstance && activeModel) {
    return activeInstance.untilMs >= activeModel.untilMs ? activeInstance : activeModel;
  }
  return activeInstance ?? activeModel;
}

function providerModelBySlugOrAlias(
  provider: Pick<ServerProvider, "models">,
  model: string,
): ServerProviderModel | undefined {
  const trimmed = model.trim();
  if (!trimmed) return undefined;
  const lowered = trimmed.toLowerCase();
  return (
    provider.models.find((candidate) => candidate.slug === trimmed) ??
    provider.models.find((candidate) => candidate.slug.toLowerCase() === lowered) ??
    provider.models.find((candidate) =>
      candidate.aliases?.some((alias) => alias.toLowerCase() === lowered),
    )
  );
}

function hasColdStartAntigravityAuth(provider: ServerProvider): boolean {
  if (provider.driver !== "antigravity" || provider.models.length > 0) return false;
  if (provider.auth.status === "authenticated") return true;
  if (
    provider.usageLimits !== undefined &&
    provider.usageLimits.unavailable === undefined &&
    provider.usageLimits.windows.length > 0
  ) {
    return true;
  }
  return Boolean(provider.auth.email?.trim());
}

export function isProviderInstanceUsableForRouting(
  provider: ServerProvider,
  instanceConfig: ProviderInstanceConfig | undefined,
  routingSettings: Pick<ModelRoutingSettings, "excludedInstancePatterns">,
): boolean {
  if (!provider.enabled || !provider.installed) return false;
  if (provider.auth.status === "unauthenticated") return false;
  if (provider.availability === "unavailable") return false;
  if (
    isInstanceExcludedFromRouting(provider.instanceId, instanceConfig, provider, routingSettings)
  ) {
    return false;
  }
  return true;
}

export interface ResolvedSotaFamily {
  readonly family: KnownModelFamily;
  readonly model: ServerProviderModel | null;
  readonly capabilities: ModelCapabilities | null;
  readonly enabled: boolean;
  readonly matchingProviders: ReadonlyArray<ServerProvider>;
  readonly creditLaneCount: number;
}

/**
 * Merges capabilities across pooled instances for the same canonical model so
 * thinking/effort options stay identical across accounts.
 */
export function mergePooledModelCapabilities(
  models: ReadonlyArray<ServerProviderModel>,
): ModelCapabilities | null {
  let richest: ModelCapabilities | null = null;
  let richestCount = -1;
  for (const model of models) {
    const count = model.capabilities?.optionDescriptors?.length ?? 0;
    if (count > richestCount && model.capabilities) {
      richest = model.capabilities;
      richestCount = count;
    }
  }
  return richest;
}

/**
 * Resolves each known Google & Anthropic model family to the newest state-of-the-art
 * model currently advertised by enabled, authenticated, non-excluded providers.
 */
export function resolveSotaModelFamilies(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly providerInstances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly routingSettings: ModelRoutingSettings;
}): ReadonlyArray<ResolvedSotaFamily> {
  const enabledFamilySet = new Set(input.routingSettings.enabledModelFamilies);
  const usableProviders = input.providers.filter((provider) =>
    isProviderInstanceUsableForRouting(
      provider,
      input.providerInstances[provider.instanceId],
      input.routingSettings,
    ),
  );

  return KNOWN_MODEL_FAMILIES.map((family) => {
    const driverProviders = usableProviders.filter((provider) => provider.driver === family.driver);
    const candidates = new Map<
      string,
      {
        readonly parsed: ParsedModelFamily;
        readonly models: Array<ServerProviderModel>;
        readonly providers: Array<ServerProvider>;
      }
    >();

    for (const provider of driverProviders) {
      for (const model of provider.models) {
        if (model.isCustom) continue;
        const parsed = parseModelFamily(provider.driver, model.slug);
        if (!parsed || parsed.familyId !== family.familyId) continue;
        const existing = candidates.get(model.slug);
        if (existing) {
          existing.models.push(model);
          existing.providers.push(provider);
        } else {
          candidates.set(model.slug, {
            parsed,
            models: [model],
            providers: [provider],
          });
        }
      }
    }

    const sorted = [...candidates.values()].sort((left, right) => {
      const leftLegacy = left.models.every((m) => m.isLegacy === true) ? 1 : 0;
      const rightLegacy = right.models.every((m) => m.isLegacy === true) ? 1 : 0;
      if (leftLegacy !== rightLegacy) return leftLegacy - rightLegacy;
      const versionDiff = compareVersionTuples(right.parsed.version, left.parsed.version);
      if (versionDiff !== 0) return versionDiff;
      if (left.parsed.variantPenalty !== right.parsed.variantPenalty) {
        return left.parsed.variantPenalty - right.parsed.variantPenalty;
      }
      return left.models[0]!.slug.localeCompare(right.models[0]!.slug);
    });

    const winner = sorted[0];
    const capabilities = winner ? mergePooledModelCapabilities(winner.models) : null;
    const representative = winner
      ? {
          ...winner.models[0]!,
          capabilities,
        }
      : null;
    const coldStartAntigravitySiblings =
      family.driver === "antigravity" && winner
        ? driverProviders.filter(
            (provider) =>
              hasColdStartAntigravityAuth(provider) &&
              !winner.providers.some((existing) => existing.instanceId === provider.instanceId),
          )
        : [];
    const matchingProviders = winner ? [...winner.providers, ...coldStartAntigravitySiblings] : [];
    const creditLaneCount = matchingProviders.filter(
      (provider) => input.providerInstances[provider.instanceId]?.routingTier === "credits",
    ).length;

    return {
      family,
      model: representative,
      capabilities,
      enabled: enabledFamilySet.has(family.familyId),
      matchingProviders,
      creditLaneCount,
    };
  });
}

/**
 * Resolves a model slug or family shorthand (like `"fable"`, `"neon"`, `"claude-fable-5-2"`)
 * into the target driver + concrete model slug for pooled routing.
 */
export function resolveTargetModelSlug(input: {
  readonly model: string;
  readonly driverKind?: ProviderDriverKind | string | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly providerInstances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly routingSettings: ModelRoutingSettings;
}): { readonly model: string; readonly driver: ProviderDriverKind | null } {
  const trimmed = input.model.trim();
  const aliasFamily = resolveFamilyIdFromAlias(trimmed);
  if (aliasFamily && (!input.driverKind || input.driverKind === aliasFamily.driver)) {
    const resolved = resolveSotaModelFamilies(input).find(
      (entry) => entry.family.familyId === aliasFamily.familyId,
    );
    if (resolved?.model) {
      return { model: resolved.model.slug, driver: aliasFamily.driver };
    }
    return { model: trimmed, driver: aliasFamily.driver };
  }

  if (input.driverKind) {
    return { model: trimmed, driver: ProviderDriverKind.make(String(input.driverKind)) };
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith("claude-")) {
    return { model: trimmed, driver: ProviderDriverKind.make("claudeAgent") };
  }
  if (lower.startsWith("gemini-")) {
    return { model: trimmed, driver: ProviderDriverKind.make("antigravity") };
  }
  if (lower.startsWith("gpt-")) {
    return { model: trimmed, driver: ProviderDriverKind.make("codex") };
  }
  return { model: trimmed, driver: null };
}

export interface RankedRoutingCandidate {
  readonly provider: ServerProvider;
  readonly model: ServerProviderModel;
  readonly tier: ProviderRoutingTier;
  readonly quota: RoutingQuotaReading;
  readonly cooldown: RuntimeCooldown | null;
}

export interface RoutedInstanceChoice {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly model: string;
  readonly tier: ProviderRoutingTier;
  readonly reason: "sticky" | "credits" | "earliest_reset" | "most_remaining" | "fallback";
  readonly candidates: ReadonlyArray<RankedRoutingCandidate>;
}

function quotaRank(quota: RoutingQuotaReading): number {
  switch (quota.status) {
    case "remaining":
      return (quota.remainingPercent ?? 100) <= NEARLY_SPENT_PERCENT ? 2 : 0;
    case "unknown":
      return 1;
    case "exhausted":
      return 3;
  }
}

/** When a blocked login can serve again; a login with no known reset sorts last. */
const blockedUntilMs = (candidate: RankedRoutingCandidate): number =>
  Math.max(candidate.quota.availableAtMs ?? 0, candidate.cooldown?.untilMs ?? 0) ||
  Number.POSITIVE_INFINITY;

/** Soonest weekly reset first. A session's clock is no week's, so logins without a week go last. */
function compareDrainOrder(left: RoutingQuotaReading, right: RoutingQuotaReading): number {
  if (left.hasWeeklyWindow !== right.hasWeeklyWindow) return left.hasWeeklyWindow ? -1 : 1;
  const lostAtMs = (quota: RoutingQuotaReading) =>
    (quota.hasWeeklyWindow ? quota.weeklyResetAtMs : quota.allotmentResetAtMs) ??
    Number.POSITIVE_INFINITY;
  const [leftLostAt, rightLostAt] = [lostAtMs(left), lostAtMs(right)];
  return leftLostAt === rightLostAt ? 0 : leftLostAt - rightLostAt;
}

function compareSubscriptionCandidates(
  left: RankedRoutingCandidate,
  right: RankedRoutingCandidate,
  strategy: ModelRoutingSettings["strategy"],
): number {
  const rankDiff = quotaRank(left.quota) - quotaRank(right.quota);
  if (rankDiff !== 0) return rankDiff;

  if (strategy === "most_remaining") {
    const leftRemaining = left.quota.remainingPercent ?? -1;
    const rightRemaining = right.quota.remainingPercent ?? -1;
    if (leftRemaining !== rightRemaining) return rightRemaining - leftRemaining;
    const drainDiff = compareDrainOrder(left.quota, right.quota);
    if (drainDiff !== 0) return drainDiff;
    return left.provider.instanceId.localeCompare(right.provider.instanceId);
  }

  // Earliest reset first (EDF): drain allotments expiring soonest before touching accounts that reset later.
  const drainDiff = compareDrainOrder(left.quota, right.quota);
  if (drainDiff !== 0) return drainDiff;
  const leftRemaining = left.quota.remainingPercent ?? Number.POSITIVE_INFINITY;
  const rightRemaining = right.quota.remainingPercent ?? Number.POSITIVE_INFINITY;
  if (leftRemaining !== rightRemaining) return leftRemaining - rightRemaining;
  return left.provider.instanceId.localeCompare(right.provider.instanceId);
}

/** Providers report one reset with small differences between readings; those move no thread. */
const SAME_RESET_TOLERANCE_MS = 5 * 60_000;

/** Less room than this is gone in a turn or two, which is not worth handing a thread over for. */
const DRAIN_MOVE_MIN_ROOM_PERCENT = 5;

/**
 * The subscription a thread leaves its own for: any with real room once its own is nearly spent,
 * and, when draining the earliest reset first, one whose week ends sooner. Only weeks are compared:
 * a login whose week or whole reading is missing neither takes nor loses threads over it.
 */
function subscriptionToLeaveFor(
  current: RankedRoutingCandidate,
  targets: ReadonlyArray<RankedRoutingCandidate>,
  strategy: ModelRoutingSettings["strategy"],
): RankedRoutingCandidate | undefined {
  const roomy = targets.filter((candidate) => quotaRank(candidate.quota) === 0);
  if (quotaRank(current.quota) === 2) return roomy[0];
  if (strategy !== "earliest_reset_first" || !current.quota.hasWeeklyWindow) return undefined;
  const currentWeekEndsAtMs = current.quota.weeklyResetAtMs ?? Number.POSITIVE_INFINITY;
  return roomy.find(
    ({ quota }) =>
      quota.weeklyResetAtMs !== null &&
      currentWeekEndsAtMs - quota.weeklyResetAtMs > SAME_RESET_TOLERANCE_MS &&
      (quota.remainingPercent ?? 100) >= DRAIN_MOVE_MIN_ROOM_PERCENT,
  );
}

/**
 * Picks the best pooled instance: the thread's own login unless another should be drained first,
 * else priority API credits, else subscription ordered by strategy (soonest weekly reset first by
 * default), never excluded logins.
 */
export function selectRoutedInstance(input: {
  readonly model: string;
  readonly driverKind?: ProviderDriverKind | string | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly providerInstances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly routingSettings: ModelRoutingSettings;
  readonly nowMs: number;
  readonly cooldowns?: ReadonlyMap<string, RuntimeCooldown> | undefined;
  /**
   * Logins that refused the model with no real change since. No thread leaves its own login for
   * one, though a message may still go to one. Clients leave it out and read the snapshots.
   */
  readonly holds?: ReadonlyMap<string, RuntimeCooldown> | undefined;
  readonly preferStickyInstanceId?: ProviderInstanceId | null | undefined;
  readonly excludeInstanceIds?: ReadonlySet<ProviderInstanceId> | undefined;
}): RoutedInstanceChoice | null {
  const target = resolveTargetModelSlug(input);
  const matching: Array<RankedRoutingCandidate> = [];

  const siblingModelByDriver = new Map<string, ServerProviderModel>();
  for (const provider of input.providers) {
    if (target.driver !== null && provider.driver !== target.driver) continue;
    if (siblingModelByDriver.has(provider.driver)) continue;
    const found = providerModelBySlugOrAlias(provider, target.model);
    if (found) siblingModelByDriver.set(provider.driver, found);
  }

  for (const provider of input.providers) {
    if (target.driver !== null && provider.driver !== target.driver) continue;
    if (input.excludeInstanceIds?.has(provider.instanceId)) continue;
    const instanceConfig = input.providerInstances[provider.instanceId];
    if (!isProviderInstanceUsableForRouting(provider, instanceConfig, input.routingSettings)) {
      continue;
    }
    const model =
      providerModelBySlugOrAlias(provider, target.model) ??
      (hasColdStartAntigravityAuth(provider)
        ? siblingModelByDriver.get(provider.driver)
        : undefined);
    if (!model) continue;

    const tier = resolveInstanceRoutingTier(
      provider.instanceId,
      instanceConfig,
      provider,
      input.routingSettings,
    );
    if (tier === "excluded") continue;

    const externalCooldown = activeCooldownFor(
      input.cooldowns,
      provider.instanceId,
      model.slug,
      input.nowMs,
      provider,
    );
    const embeddedCooldown = providerRoutingCooldown(provider, model.slug, input.nowMs);
    const cooldown =
      externalCooldown && embeddedCooldown
        ? externalCooldown.untilMs >= embeddedCooldown.untilMs
          ? externalCooldown
          : embeddedCooldown
        : (externalCooldown ?? embeddedCooldown);
    const creditBlocked =
      tier === "credits" &&
      (provider.routingState?.creditStatus === "exhausted" ||
        provider.routingState?.creditStatus === "unavailable");
    const quota =
      tier === "credits"
        ? {
            status: creditBlocked ? ("exhausted" as const) : ("remaining" as const),
            remainingPercent: null,
            allotmentResetAtMs: null,
            weeklyResetAtMs: null,
            hasWeeklyWindow: false,
            availableAtMs: null,
          }
        : evaluateRoutingQuota(provider, model.slug, input.nowMs);
    matching.push({ provider, model, tier, quota, cooldown });
  }

  if (matching.length === 0) return null;

  const ready = matching.filter((candidate) => candidate.cooldown === null);
  const creditLanes = input.routingSettings.preferApiCreditsFirst
    ? ready.filter(
        (candidate) => candidate.tier === "credits" && candidate.quota.status !== "exhausted",
      )
    : [];
  const exhaustedCreditLanes = ready.filter(
    (candidate) => candidate.tier === "credits" && candidate.quota.status === "exhausted",
  );
  const subscriptionLanes = ready
    .filter(
      (candidate) => candidate.tier === "subscription" && candidate.quota.status !== "exhausted",
    )
    .sort((left, right) =>
      compareSubscriptionCandidates(left, right, input.routingSettings.strategy),
    );
  const blockedSubscriptions = matching
    .filter(
      (candidate) =>
        candidate.tier === "subscription" &&
        (candidate.cooldown !== null || candidate.quota.status === "exhausted"),
    )
    .sort((left, right) => {
      const [leftUntil, rightUntil] = [blockedUntilMs(left), blockedUntilMs(right)];
      return leftUntil === rightUntil ? 0 : leftUntil - rightUntil;
    });
  const coolingCreditLanes = matching
    .filter((candidate) => candidate.tier === "credits" && candidate.cooldown !== null)
    .sort((left, right) => (left.cooldown?.untilMs ?? 0) - (right.cooldown?.untilMs ?? 0));

  const ranked = [
    ...creditLanes,
    ...subscriptionLanes,
    ...blockedSubscriptions,
    ...coolingCreditLanes,
    ...exhaustedCreditLanes,
  ];

  // A thread keeps its login while that is the one to drain. Michael, 2027-01-02:
  // "we should drain the session for the soonest resetting thing. Um, first."
  // It moves only within the subscriptions: neither reason to leave is one to start paying.
  if (input.preferStickyInstanceId) {
    const current = ready.find(
      (candidate) =>
        candidate.provider.instanceId === input.preferStickyInstanceId &&
        candidate.quota.status !== "exhausted" &&
        (candidate.tier !== "credits" || input.routingSettings.preferApiCreditsFirst),
    );
    const holds = input.holds ?? heldLoginsFrom(input.providers);
    const isHeld = ({ provider, model }: RankedRoutingCandidate) =>
      activeCooldownFor(holds, provider.instanceId, model.slug, input.nowMs, provider) !== null;
    const next =
      current?.tier === "subscription"
        ? subscriptionToLeaveFor(
            current,
            subscriptionLanes.filter((candidate) => !isHeld(candidate)),
            input.routingSettings.strategy,
          )
        : undefined;
    if (next) {
      return {
        instanceId: next.provider.instanceId,
        driver: next.provider.driver,
        model: next.model.slug,
        tier: next.tier,
        reason:
          input.routingSettings.strategy === "most_remaining" ? "most_remaining" : "earliest_reset",
        candidates: ranked,
      };
    }
    if (current) {
      return {
        instanceId: current.provider.instanceId,
        driver: current.provider.driver,
        model: current.model.slug,
        tier: current.tier,
        reason: "sticky",
        candidates: ranked,
      };
    }
  }

  if (creditLanes.length > 0) {
    const chosen = creditLanes[0]!;
    return {
      instanceId: chosen.provider.instanceId,
      driver: chosen.provider.driver,
      model: chosen.model.slug,
      tier: chosen.tier,
      reason: "credits",
      candidates: ranked,
    };
  }

  const usableSubscription = subscriptionLanes[0];
  if (usableSubscription) {
    return {
      instanceId: usableSubscription.provider.instanceId,
      driver: usableSubscription.provider.driver,
      model: usableSubscription.model.slug,
      tier: usableSubscription.tier,
      reason:
        input.routingSettings.strategy === "most_remaining" ? "most_remaining" : "earliest_reset",
      candidates: ranked,
    };
  }

  const fallback = ranked[0]!;
  return {
    instanceId: fallback.provider.instanceId,
    driver: fallback.provider.driver,
    model: fallback.model.slug,
    tier: fallback.tier,
    reason: "fallback",
    candidates: ranked,
  };
}

export interface PooledLoginAvailability {
  /** The login that can take the model now, or the one that is back first. */
  readonly instanceId: ProviderInstanceId;
  readonly ready: boolean;
  /** When it can: the time of the reading if it is ready, null when unknown. */
  readonly availableAtMs: number | null;
  /** Until when the thread's own login takes no server restart, after refusing the model. */
  readonly ownHeldUntilMs: number | null;
}

/** Cooldowns for work the server continues by itself, which a refusal also holds back. */
export function cooldownsWithHolds(
  cooldowns: ReadonlyMap<string, RuntimeCooldown> | undefined,
  holds: ReadonlyMap<string, RuntimeCooldown>,
): ReadonlyMap<string, RuntimeCooldown> {
  const merged = new Map(cooldowns);
  for (const [key, hold] of holds) {
    if ((merged.get(key)?.untilMs ?? 0) < hold.untilMs) merged.set(key, hold);
  }
  return merged;
}

const heldLoginsFrom = (
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyMap<string, RuntimeCooldown> =>
  new Map(
    providers.flatMap((provider) =>
      (provider.routingState?.resumeHolds ?? []).flatMap((hold) => {
        const untilMs = parseResetMs(hold.until);
        return untilMs === null
          ? []
          : [
              [
                cooldownLookupKey(provider.instanceId, hold.model),
                { untilMs, reason: "usage_limit" as const, held: true as const },
              ] as const,
            ];
      }),
    ),
  );

/**
 * When the pool of a limited thread can serve its model again, on any login. Null when the router
 * would not move the thread, so only its own login's reset counts.
 */
export function pooledLoginAvailability(input: {
  readonly modelSelection: Pick<ModelSelection, "instanceId" | "model">;
  readonly projectId: ProjectId | null;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: Pick<
    ServerSettings,
    "modelRouting" | "providerInstances" | "projectSettingsOverrides"
  >;
  /** The server's own; clients leave both out and read them from the provider snapshots. */
  readonly cooldowns?: ReadonlyMap<string, RuntimeCooldown> | undefined;
  readonly holds?: ReadonlyMap<string, RuntimeCooldown> | undefined;
  readonly nowMs: number;
}): PooledLoginAvailability | null {
  const { settings, modelSelection, nowMs } = input;
  const { instanceId } = modelSelection;
  const pooled = arePooledRoutingInstances({
    leftInstanceId: instanceId,
    rightInstanceId: instanceId,
    providers: input.providers,
    providerInstances: settings.providerInstances,
    routingSettings: settings.modelRouting,
  });
  if (!pooled || !settings.modelRouting.autoFailoverOnLimit) return null;
  const own = input.providers.find((provider) => provider.instanceId === instanceId);
  const holds = input.holds ?? heldLoginsFrom(input.providers);
  const choice = selectRoutedInstance({
    model: modelSelection.model,
    driverKind: own?.driver ?? settings.providerInstances[instanceId]?.driver,
    providers: input.providers.filter((provider) =>
      resolveProjectProviderInstanceEnabled(settings, input.projectId, provider.instanceId),
    ),
    providerInstances: settings.providerInstances,
    routingSettings: settings.modelRouting,
    nowMs,
    cooldowns: cooldownsWithHolds(input.cooldowns, holds),
    holds,
    preferStickyInstanceId: instanceId,
  });
  // API credits are a paid lane: a paused thread waits for a subscription.
  const subscriptions =
    choice?.candidates.filter((candidate) => candidate.tier === "subscription") ?? [];
  const first =
    subscriptions.find((candidate) => candidate.provider.instanceId === choice?.instanceId) ??
    subscriptions[0];
  if (first === undefined) return null;
  const ready = first.cooldown === null && first.quota.status !== "exhausted";
  const blockedUntil = blockedUntilMs(first);
  const ownHold = activeCooldownFor(holds, instanceId, modelSelection.model, nowMs, own);
  return {
    instanceId: first.provider.instanceId,
    ready,
    availableAtMs: ready ? nowMs : Number.isFinite(blockedUntil) ? blockedUntil : null,
    ownHeldUntilMs: ownHold?.untilMs ?? null,
  };
}

/**
 * When the server continues a thread limited until `resetMs`: as soon as its pool can serve it.
 * A `retry` of a refused continuation has its own delay, which a ready login does not shorten.
 */
export function limitedThreadResumeAtMs(
  resetMs: number,
  pool: PooledLoginAvailability | null,
  retry: boolean,
): number {
  if (pool === null) return resetMs;
  const resumeMs = Math.min(
    pool.availableAtMs ?? Number.POSITIVE_INFINITY,
    Math.max(resetMs, pool.ownHeldUntilMs ?? 0),
  );
  return retry ? Math.max(resetMs, resumeMs) : resumeMs;
}

/**
 * If a saved selection points to an older version in an enabled SOTA family (e.g. `claude-fable-5-1`
 * when `claude-fable-5-2` is live), returns the upgraded selection with the newest SOTA slug.
 */
export function upgradeModelSelectionToSota(input: {
  readonly selection: ModelSelection;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly providerInstances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly routingSettings: ModelRoutingSettings;
}): ModelSelection | null {
  if (!input.routingSettings.autoIncrementSotaOnBoot) return null;
  const provider = input.providers.find(
    (candidate) => candidate.instanceId === input.selection.instanceId,
  );
  const instanceConfig = input.providerInstances[input.selection.instanceId];
  const driver = provider?.driver ?? instanceConfig?.driver ?? null;
  if (!driver || !POOLED_ROUTING_DRIVERS.has(driver)) return null;

  const parsedCurrent = parseModelFamily(driver, input.selection.model);
  if (!parsedCurrent) return null;

  // Never rewrite an excluded instance onto a personal pooled login; only upgrade within
  // that exact excluded instance if its own snapshot advertises a newer model in the family.
  if (
    isInstanceExcludedFromRouting(
      input.selection.instanceId,
      instanceConfig,
      provider,
      input.routingSettings,
    )
  ) {
    if (!input.routingSettings.enabledModelFamilies.includes(parsedCurrent.familyId)) {
      return null;
    }
    if (!provider) return null;
    let bestSlug: string | null = null;
    let bestVersion = parsedCurrent.version;
    for (const candidateModel of provider.models) {
      const parsedCandidate = parseModelFamily(driver, candidateModel.slug);
      if (!parsedCandidate || parsedCandidate.familyId !== parsedCurrent.familyId) continue;
      if (compareVersionTuples(parsedCandidate.version, bestVersion) > 0) {
        bestVersion = parsedCandidate.version;
        bestSlug = candidateModel.slug;
      }
    }
    if (!bestSlug) return null;
    return {
      ...input.selection,
      instanceId: input.selection.instanceId,
      model: bestSlug,
    };
  }

  const families = resolveSotaModelFamilies({
    providers: input.providers,
    providerInstances: input.providerInstances,
    routingSettings: input.routingSettings,
  });
  const family = families.find((entry) => entry.family.familyId === parsedCurrent.familyId);
  if (!family?.enabled || !family.model) return null;

  const parsedLatest = parseModelFamily(driver, family.model.slug);
  if (!parsedLatest) return null;
  if (compareVersionTuples(parsedLatest.version, parsedCurrent.version) <= 0) return null;

  const upgradedInstanceId = family.matchingProviders.some(
    (entry) => entry.instanceId === input.selection.instanceId,
  )
    ? input.selection.instanceId
    : (family.matchingProviders[0]?.instanceId ?? input.selection.instanceId);

  return {
    ...input.selection,
    instanceId: upgradedInstanceId,
    model: family.model.slug,
  };
}
