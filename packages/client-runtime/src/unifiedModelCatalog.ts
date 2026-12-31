import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  isManagedDriverAllowed,
  type ManagedPolicySummary,
} from "@t3tools/contracts/managedPolicy";
import { ANTIGRAVITY_DEFAULT_MODEL, type ModelCapabilities } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  DEFAULT_MODEL_ROUTING_SETTINGS,
  type ModelRoutingSettings,
} from "@t3tools/contracts/modelRouting";
import {
  isProviderDriverKind,
  ProviderDriverKind,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import {
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import {
  evaluateRoutingQuota,
  groupHeaderMeasuresModel,
  isCreditLaneReady,
  isCustomHostedProviderInstance,
  isInstanceExcludedFromRouting,
  isProjectOptedIntoProviderInstance,
  isProviderInstanceUsableForRouting,
  matchesExcludedInstancePatterns,
  mergePooledModelCapabilities,
  POOLED_ROUTING_DRIVERS,
  type PooledModelQuotaSummary,
  providerRoutingCooldown,
  resolveSotaModelFamilies,
  selectRoutedInstance,
  summarizePooledQuotaForModel,
  unifiedGroupLabelForDriver,
} from "@t3tools/shared/modelRouting";
import {
  normalizeProviderAccentColor,
  resolveProviderInstanceDisplayName,
} from "./state/providerInstanceDisplay.ts";
import { resolveModelShortName } from "./providerClients.ts";

export interface UnifiedGroupAccount {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly email?: string;
  readonly accentColor?: string;
  readonly tier: "credits" | "subscription";
  readonly planTier: string | null;
  readonly creditExhausted?: boolean;
}

export interface UnifiedModelEntry {
  readonly key: string;
  readonly groupKey: string;
  readonly groupLabel: string;
  readonly driverKind: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly instanceDisplayName: string;
  readonly slug: string;
  readonly name: string;
  readonly shortName?: string;
  readonly subProvider?: string;
  readonly familyId: string | null;
  readonly pooled: boolean;
  readonly isLegacy: boolean;
  readonly capabilities: ModelCapabilities | null;
  readonly supportedRuntimeModes?: ReadonlyArray<RuntimeMode>;
  readonly pooledInstanceIds: ReadonlyArray<ProviderInstanceId>;
  readonly availableAccountCount: number;
  readonly totalAccountCount: number;
  readonly creditLaneCount: number;
  readonly remainingPercentSum: number | null;
  readonly capacityPercent: number | null;
  readonly nextResetAtMs: number | null;
  readonly nextResetRestoresPercent: number | null;
  readonly reportingAccountCount: number;
  readonly allExhausted: boolean;
}

/** Why no account of a group can serve any of its models, while its weekly pool may still have room. */
export interface UnifiedGroupLimit {
  readonly nextAvailableAtMs: number | null;
  readonly weeklyPercentLeft: number | null;
}

export interface UnifiedModelGroup {
  readonly groupKey: string;
  readonly groupLabel: string;
  readonly driverKind: ProviderDriverKind;
  readonly pooled: boolean;
  readonly accounts: ReadonlyArray<UnifiedGroupAccount>;
  readonly subscriptionAccountCount: number;
  readonly creditLaneCount: number;
  readonly planSummary: string | null;
  readonly remainingPercentSum: number | null;
  readonly capacityPercent: number | null;
  readonly nextResetAtMs: number | null;
  readonly nextResetRestoresPercent: number | null;
  /** Set only while every model of the group is out of accounts. */
  readonly limit: UnifiedGroupLimit | null;
  readonly models: ReadonlyArray<UnifiedModelEntry>;
}

export interface UnifiedModelCatalog {
  readonly enabled: boolean;
  readonly groups: ReadonlyArray<UnifiedModelGroup>;
  readonly models: ReadonlyArray<UnifiedModelEntry>;
  readonly pooledInstanceIds: ReadonlySet<ProviderInstanceId>;
}

const PLAN_TIER_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bultra\b/i, "Ultra"],
  [/\bmax\b/i, "Max"],
  [/\bpro\b/i, "Pro"],
  [/\bteam\b/i, "Team"],
  [/\benterprise\b/i, "Enterprise"],
];

function resolveAccountPlanTier(
  provider: ServerProvider,
  tier: "credits" | "subscription",
  poolHasAntigravityUltraModels: boolean,
): string | null {
  if (tier === "credits") {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- short routing tier badge shared across clients
    return "Credits";
  }
  const authText = `${provider.auth.label ?? ""} ${provider.auth.type ?? ""}`.trim();
  for (const [pattern, label] of PLAN_TIER_PATTERNS) {
    if (pattern.test(authText)) return label;
  }
  // Antigravity CLI reports generic "Google account" even on Google AI Ultra logins.
  if (
    provider.driver === "antigravity" &&
    provider.auth.type === "oauth-personal" &&
    poolHasAntigravityUltraModels
  ) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Google AI Ultra plan tier proper name
    return "Ultra";
  }
  return null;
}

function formatGroupPlanSummary(accounts: ReadonlyArray<UnifiedGroupAccount>): string | null {
  if (accounts.length === 0) return null;
  const subscriptionCounts = new Map<string, number>();
  let untieredSubscriptions = 0;
  let creditCount = 0;
  for (const account of accounts) {
    if (account.tier === "credits") {
      if (!account.creditExhausted) {
        creditCount += 1;
      }
      continue;
    }
    if (account.planTier) {
      subscriptionCounts.set(account.planTier, (subscriptionCounts.get(account.planTier) ?? 0) + 1);
    } else {
      untieredSubscriptions += 1;
    }
  }
  const tierOrder = ["Ultra", "Max", "Pro", "Team", "Enterprise"];
  const parts: Array<string> = [];
  const sortedTiers = [...subscriptionCounts.entries()].sort(([left], [right]) => {
    const leftRank = tierOrder.indexOf(left);
    const rightRank = tierOrder.indexOf(right);
    if (leftRank !== rightRank) {
      return (leftRank < 0 ? 99 : leftRank) - (rightRank < 0 ? 99 : rightRank);
    }
    return left.localeCompare(right);
  });
  for (const [tier, count] of sortedTiers) {
    parts.push(`${count} ${tier}`);
  }
  if (untieredSubscriptions > 0) {
    parts.push(untieredSubscriptions === 1 ? "1 account" : `${untieredSubscriptions} accounts`);
  }
  if (creditCount > 0) {
    parts.push(creditCount === 1 ? "1 Credit" : `${creditCount} Credits`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function isPooledRoutingInstance(input: {
  readonly instanceId: ProviderInstanceId;
  readonly provider: Pick<ServerProvider, "driver" | "displayName" | "auth"> | undefined;
  readonly settings: Pick<ServerSettings, "modelRouting" | "providerInstances"> | undefined;
}): boolean {
  const routing = input.settings?.modelRouting;
  if (!routing?.enabled) return false;
  const instanceConfig = input.settings?.providerInstances[input.instanceId];
  const driver = input.provider?.driver ?? instanceConfig?.driver;
  if (!driver || !POOLED_ROUTING_DRIVERS.has(driver)) return false;
  return !isInstanceExcludedFromRouting(input.instanceId, instanceConfig, input.provider, routing);
}

function groupLimit(
  models: ReadonlyArray<UnifiedModelEntry>,
  quota: PooledModelQuotaSummary,
  providers: ReadonlyArray<ServerProvider>,
): UnifiedGroupLimit | null {
  // The header's percentage leaves out models with quota of their own, such as GPT-OSS on Google.
  const measured = models.filter((entry) =>
    providers.some((provider) => groupHeaderMeasuresModel(provider, entry.slug)),
  );
  const judged = measured.length > 0 ? measured : models;
  if (!judged.every((entry) => entry.allExhausted)) return null;
  const resets = judged.flatMap((entry) => entry.nextResetAtMs ?? []);
  return {
    nextAvailableAtMs: resets.length > 0 ? Math.min(...resets) : null,
    weeklyPercentLeft:
      quota.windowKind === "weekly" && quota.remainingPercentSum ? quota.remainingPercentSum : null,
  };
}

/**
 * Builds the bundled Google / Anthropic (plus any other authenticated non-pooled provider)
 * model catalog shared across Web, Desktop, Mobile, and Mobile Nitro when unified routing is on.
 */
export function buildUnifiedModelCatalog(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: Pick<
    ServerSettings,
    "modelRouting" | "providerInstances" | "projectSettingsOverrides" | "providerModelPreferences"
  >;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
  readonly projectId: ProjectId | null;
  readonly nowMs: number;
  /** When searching, include non-curated models as well so users can still reach any model by query. */
  readonly includeAllModels?: boolean;
  readonly lockedProvider?: ProviderDriverKind | null;
  /** Keep an existing thread sticky on its current pooled account when selecting within the same pool. */
  readonly preferStickyInstanceId?: ProviderInstanceId | null | undefined;
}): UnifiedModelCatalog {
  const routing: ModelRoutingSettings =
    input.settings.modelRouting ?? DEFAULT_MODEL_ROUTING_SETTINGS;
  const pooledInstanceIds = new Set<ProviderInstanceId>();
  if (!routing.enabled) {
    return { enabled: false, groups: [], models: [], pooledInstanceIds };
  }

  const projectEnabledProviders = input.providers.filter((provider) => {
    if (
      input.managedPolicy &&
      isProviderDriverKind(provider.driver) &&
      !isManagedDriverAllowed(input.managedPolicy, provider.driver)
    ) {
      return false;
    }
    const projectOverride =
      input.projectId !== null
        ? input.settings.projectSettingsOverrides[input.projectId]?.providerInstances?.[
            provider.instanceId
          ]?.enabled
        : undefined;
    const isEnabled = Object.hasOwn(input.settings.providerInstances, provider.instanceId)
      ? resolveProjectProviderInstanceEnabled(input.settings, input.projectId, provider.instanceId)
      : projectOverride !== undefined
        ? projectOverride
        : provider.enabled;
    if (!isEnabled) {
      return false;
    }
    if (!provider.installed || provider.auth.status === "unauthenticated") return false;
    if (provider.driver === "antigravity" && provider.availability === "unavailable") return false;
    return true;
  });

  const pooledProviders: Array<ServerProvider> = [];
  const standaloneProviders: Array<ServerProvider> = [];
  for (const provider of projectEnabledProviders) {
    const instanceConfig = input.settings.providerInstances[provider.instanceId];
    if (
      POOLED_ROUTING_DRIVERS.has(provider.driver) &&
      isProviderInstanceUsableForRouting(provider, instanceConfig, routing)
    ) {
      pooledProviders.push(provider);
      pooledInstanceIds.add(provider.instanceId);
    } else if (
      isProjectOptedIntoProviderInstance({
        settings: input.settings,
        projectId: input.projectId,
        instanceId: provider.instanceId,
      }) ||
      (isCustomHostedProviderInstance(instanceConfig, provider) &&
        !matchesExcludedInstancePatterns(provider.instanceId, instanceConfig, provider, routing)) ||
      !isInstanceExcludedFromRouting(provider.instanceId, instanceConfig, provider, routing)
    ) {
      standaloneProviders.push(provider);
    }
  }

  const groups: Array<UnifiedModelGroup> = [];
  const allModels: Array<UnifiedModelEntry> = [];

  const summarizePoolForModel = (
    driver: ProviderDriverKind,
    slug: string,
    matching: ReadonlyArray<ServerProvider>,
  ) => {
    let availableAccountCount = 0;
    let subscriptionAccountCount = 0;
    let creditLaneCount = 0;
    let nextUsableResetMs: number | null = null;
    let nextAnyResetMs: number | null = null;
    let nextAvailableMs: number | null = null;
    for (const provider of matching) {
      const tier = input.settings.providerInstances[provider.instanceId]?.routingTier;
      if (tier === "credits") {
        if (isCreditLaneReady(provider, input.nowMs)) {
          creditLaneCount += 1;
          if (routing.preferApiCreditsFirst) {
            availableAccountCount += 1;
          }
        }
        continue;
      }
      subscriptionAccountCount += 1;
      const quota = evaluateRoutingQuota(provider, slug, input.nowMs);
      const cooldown = providerRoutingCooldown(provider, slug, input.nowMs);
      const effectiveResetMs = quota.allotmentResetAtMs ?? cooldown?.untilMs ?? null;
      if (effectiveResetMs !== null) {
        if (nextAnyResetMs === null || effectiveResetMs < nextAnyResetMs) {
          nextAnyResetMs = effectiveResetMs;
        }
      }
      if (quota.status !== "exhausted" && cooldown === null) {
        availableAccountCount += 1;
        if (
          effectiveResetMs !== null &&
          (nextUsableResetMs === null || effectiveResetMs < nextUsableResetMs)
        ) {
          nextUsableResetMs = effectiveResetMs;
        }
      } else {
        const backAtMs = Math.max(quota.availableAtMs ?? 0, cooldown?.untilMs ?? 0);
        if (backAtMs > 0) nextAvailableMs = Math.min(nextAvailableMs ?? backAtMs, backAtMs);
      }
    }
    const allExhausted = matching.length > 0 && availableAccountCount === 0;
    const totalAccountCount =
      subscriptionAccountCount + creditLaneCount > 0
        ? subscriptionAccountCount + creditLaneCount
        : matching.length;
    const routed = selectRoutedInstance({
      model: slug,
      driverKind: driver,
      providers: matching,
      providerInstances: input.settings.providerInstances,
      routingSettings: routing,
      nowMs: input.nowMs,
      preferStickyInstanceId: input.preferStickyInstanceId,
    });
    const pooledQuota = summarizePooledQuotaForModel({
      providers: matching,
      providerInstances: input.settings.providerInstances,
      model: slug,
      nowMs: input.nowMs,
    });
    return {
      instanceId: routed?.instanceId ?? matching[0]!.instanceId,
      availableAccountCount,
      totalAccountCount,
      creditLaneCount,
      remainingPercentSum: pooledQuota.remainingPercentSum,
      capacityPercent: pooledQuota.capacityPercent,
      nextResetAtMs:
        (allExhausted ? nextAvailableMs : null) ??
        pooledQuota.nextResetAtMs ??
        nextUsableResetMs ??
        nextAnyResetMs,
      nextResetRestoresPercent: pooledQuota.nextResetRestoresPercent,
      reportingAccountCount: pooledQuota.reportingAccountCount,
      allExhausted,
    };
  };

  const pooledDriverOrder: ReadonlyArray<ProviderDriverKind> = [
    ProviderDriverKind.make("antigravity"),
    ProviderDriverKind.make("claudeAgent"),
  ];
  const resolvedFamilies = resolveSotaModelFamilies({
    providers: pooledProviders,
    providerInstances: input.settings.providerInstances,
    routingSettings: routing,
  });

  for (const driver of pooledDriverOrder) {
    if (input.lockedProvider && input.lockedProvider !== driver) continue;
    const driverProviders = pooledProviders.filter((provider) => provider.driver === driver);
    if (driverProviders.length === 0) continue;

    const groupLabel = unifiedGroupLabelForDriver(driver);
    const groupKey = `unified:${driver}`;
    const groupModels: Array<UnifiedModelEntry> = [];
    const seenSlugs = new Set<string>();

    // Always place enabled SOTA families first in canonical order.
    const familyEntries = resolvedFamilies.filter(
      (entry) => entry.family.driver === driver && entry.enabled && entry.model !== null,
    );
    for (const entry of familyEntries) {
      const model = entry.model!;
      if (seenSlugs.has(model.slug)) continue;
      seenSlugs.add(model.slug);
      const summary = summarizePoolForModel(driver, model.slug, entry.matchingProviders);
      const shortName = resolveModelShortName(model, driver);
      const item: UnifiedModelEntry = {
        key: `${driver}:${model.slug}`,
        groupKey,
        groupLabel,
        driverKind: driver,
        instanceId: summary.instanceId,
        instanceDisplayName: groupLabel,
        slug: model.slug,
        name: model.name,
        ...(shortName ? { shortName } : {}),
        familyId: entry.family.familyId,
        pooled: true,
        isLegacy: model.isLegacy === true,
        capabilities: entry.capabilities,
        ...(driverProviders[0]?.supportedRuntimeModes
          ? { supportedRuntimeModes: driverProviders[0].supportedRuntimeModes }
          : {}),
        pooledInstanceIds: entry.matchingProviders.map((provider) => provider.instanceId),
        availableAccountCount: summary.availableAccountCount,
        totalAccountCount: summary.totalAccountCount,
        creditLaneCount: summary.creditLaneCount,
        remainingPercentSum: summary.remainingPercentSum,
        capacityPercent: summary.capacityPercent,
        nextResetAtMs: summary.nextResetAtMs,
        nextResetRestoresPercent: summary.nextResetRestoresPercent,
        reportingAccountCount: summary.reportingAccountCount,
        allExhausted: summary.allExhausted,
      };
      groupModels.push(item);
      allModels.push(item);
    }

    const includeDriverFallback = groupModels.length === 0;
    if (!routing.curatedModelsOnly || input.includeAllModels === true || includeDriverFallback) {
      const modelsBySlug = new Map<
        string,
        {
          readonly models: Array<ServerProvider["models"][number]>;
          readonly providers: Array<ServerProvider>;
        }
      >();
      for (const provider of driverProviders) {
        for (const model of provider.models) {
          if (seenSlugs.has(model.slug)) continue;
          if (driver === "antigravity" && model.slug === ANTIGRAVITY_DEFAULT_MODEL) continue;
          // Keep Claude models under Anthropic rather than duplicating Antigravity 3P Claude entries.
          if (driver === "antigravity" && model.slug.toLowerCase().startsWith("claude-")) continue;
          const bucket = modelsBySlug.get(model.slug);
          if (bucket) {
            bucket.models.push(model);
            bucket.providers.push(provider);
          } else {
            modelsBySlug.set(model.slug, { models: [model], providers: [provider] });
          }
        }
      }

      for (const [slug, bucket] of modelsBySlug) {
        const rep = bucket.models[0]!;
        const capabilities = mergePooledModelCapabilities(bucket.models);
        const summary = summarizePoolForModel(driver, slug, bucket.providers);
        const shortName = resolveModelShortName(rep, driver);
        const item: UnifiedModelEntry = {
          key: `${driver}:${slug}`,
          groupKey,
          groupLabel,
          driverKind: driver,
          instanceId: summary.instanceId,
          instanceDisplayName: groupLabel,
          slug,
          name: rep.name,
          ...(shortName ? { shortName } : {}),
          ...(rep.subProvider ? { subProvider: rep.subProvider } : {}),
          familyId: null,
          pooled: true,
          isLegacy: bucket.models.every((candidate) => candidate.isLegacy === true),
          capabilities,
          ...(bucket.providers[0]?.supportedRuntimeModes
            ? { supportedRuntimeModes: bucket.providers[0].supportedRuntimeModes }
            : {}),
          pooledInstanceIds: bucket.providers.map((provider) => provider.instanceId),
          availableAccountCount: summary.availableAccountCount,
          totalAccountCount: summary.totalAccountCount,
          creditLaneCount: summary.creditLaneCount,
          remainingPercentSum: summary.remainingPercentSum,
          capacityPercent: summary.capacityPercent,
          nextResetAtMs: summary.nextResetAtMs,
          nextResetRestoresPercent: summary.nextResetRestoresPercent,
          reportingAccountCount: summary.reportingAccountCount,
          allExhausted: summary.allExhausted,
        };
        groupModels.push(item);
        allModels.push(item);
      }
    }

    if (groupModels.length > 0) {
      const poolHasAntigravityUltraModels =
        driver === "antigravity" &&
        driverProviders.some((provider) =>
          provider.models.some((model) =>
            /^gemini-4-(?:neon|carbon)|^gemini-pro-orchestrator/i.test(model.slug),
          ),
        );
      const groupAccounts: Array<UnifiedGroupAccount> = driverProviders
        .map((provider): UnifiedGroupAccount => {
          const instanceConfig = input.settings.providerInstances[provider.instanceId];
          const tier: "credits" | "subscription" =
            instanceConfig?.routingTier === "credits" ? "credits" : "subscription";
          const accentColor = normalizeProviderAccentColor(
            provider.accentColor ?? instanceConfig?.accentColor,
          );
          const displayName = resolveProviderInstanceDisplayName({
            instanceId: provider.instanceId,
            driver: provider.driver,
            displayName: provider.displayName ?? instanceConfig?.displayName,
          });
          const creditExhausted = tier === "credits" && !isCreditLaneReady(provider, input.nowMs);
          return {
            instanceId: provider.instanceId,
            driverKind: provider.driver,
            displayName,
            ...(provider.auth.email ? { email: provider.auth.email } : {}),
            ...(accentColor ? { accentColor } : {}),
            tier,
            planTier: resolveAccountPlanTier(provider, tier, poolHasAntigravityUltraModels),
            ...(creditExhausted ? { creditExhausted: true } : {}),
          };
        })
        .sort((left, right) => {
          if (left.tier !== right.tier) {
            return left.tier === "subscription" ? -1 : 1;
          }
          return left.displayName.localeCompare(right.displayName);
        });
      const subscriptionAccountCount = groupAccounts.filter(
        (account) => account.tier === "subscription",
      ).length;
      const creditLaneCount = groupAccounts.filter(
        (account) => account.tier === "credits" && !account.creditExhausted,
      ).length;
      const groupQuota = summarizePooledQuotaForModel({
        providers: driverProviders,
        providerInstances: input.settings.providerInstances,
        model: null,
        nowMs: input.nowMs,
      });
      groups.push({
        groupKey,
        groupLabel,
        driverKind: driver,
        pooled: true,
        accounts: groupAccounts,
        subscriptionAccountCount,
        creditLaneCount,
        planSummary: formatGroupPlanSummary(groupAccounts),
        remainingPercentSum: groupQuota.remainingPercentSum,
        capacityPercent: groupQuota.capacityPercent,
        nextResetAtMs: groupQuota.nextResetAtMs,
        nextResetRestoresPercent: groupQuota.nextResetRestoresPercent,
        limit: groupLimit(groupModels, groupQuota, driverProviders),
        models: groupModels,
      });
    }
  }

  // Also show any other authenticated non-pooled providers (Codex, Cursor, custom endpoints, or project-opted-in work accounts).
  for (const provider of standaloneProviders) {
    if (input.lockedProvider && input.lockedProvider !== provider.driver) continue;
    const instanceConfig = input.settings.providerInstances[provider.instanceId];
    const preferences = input.settings.providerModelPreferences?.[provider.instanceId];
    const hidden = new Set(preferences?.hiddenModels ?? []);
    const groupLabel = resolveProviderInstanceDisplayName({
      instanceId: provider.instanceId,
      driver: provider.driver,
      displayName: provider.displayName ?? instanceConfig?.displayName,
    });
    const groupKey = `standalone:${provider.instanceId}`;
    const groupModels: Array<UnifiedModelEntry> = [];
    for (const model of provider.models) {
      if (provider.driver === "antigravity" && model.slug === ANTIGRAVITY_DEFAULT_MODEL) continue;
      if (!model.isCustom && hidden.has(model.slug)) continue;
      const quota = evaluateRoutingQuota(provider, model.slug, input.nowMs);
      const shortName = resolveModelShortName(
        model,
        isProviderDriverKind(provider.driver) ? provider.driver : null,
      );
      const item: UnifiedModelEntry = {
        key: `${provider.instanceId}:${model.slug}`,
        groupKey,
        groupLabel,
        driverKind: provider.driver,
        instanceId: provider.instanceId,
        instanceDisplayName: groupLabel,
        slug: model.slug,
        name: model.name,
        ...(shortName ? { shortName } : {}),
        ...(model.subProvider ? { subProvider: model.subProvider } : {}),
        familyId: null,
        pooled: false,
        isLegacy: model.isLegacy === true,
        capabilities: model.capabilities,
        ...(provider.supportedRuntimeModes
          ? { supportedRuntimeModes: provider.supportedRuntimeModes }
          : {}),
        pooledInstanceIds: [provider.instanceId],
        availableAccountCount: quota.status === "exhausted" ? 0 : 1,
        totalAccountCount: 1,
        creditLaneCount: 0,
        remainingPercentSum: quota.remainingPercent,
        capacityPercent: quota.remainingPercent !== null ? 100 : null,
        nextResetAtMs: quota.availableAtMs ?? quota.allotmentResetAtMs,
        nextResetRestoresPercent:
          quota.remainingPercent !== null && quota.remainingPercent < 100
            ? 100 - quota.remainingPercent
            : null,
        reportingAccountCount: quota.remainingPercent !== null ? 1 : 0,
        allExhausted: quota.status === "exhausted",
      };
      groupModels.push(item);
      allModels.push(item);
    }
    if (groupModels.length > 0) {
      const isCustomHosted = isCustomHostedProviderInstance(instanceConfig, provider);
      const accentColor = normalizeProviderAccentColor(
        provider.accentColor ?? instanceConfig?.accentColor,
      );
      const standaloneAccount: UnifiedGroupAccount = {
        instanceId: provider.instanceId,
        driverKind: provider.driver,
        displayName: groupLabel,
        ...(provider.auth.email ? { email: provider.auth.email } : {}),
        ...(accentColor ? { accentColor } : {}),
        tier: "subscription",
        planTier: isCustomHosted ? null : resolveAccountPlanTier(provider, "subscription", false),
      };
      const standaloneQuota = summarizePooledQuotaForModel({
        providers: [provider],
        providerInstances: input.settings.providerInstances,
        model: null,
        nowMs: input.nowMs,
      });
      groups.push({
        groupKey,
        groupLabel,
        driverKind: provider.driver,
        pooled: false,
        accounts: [standaloneAccount],
        subscriptionAccountCount: 1,
        creditLaneCount: 0,
        planSummary: standaloneAccount.planTier ? `1 ${standaloneAccount.planTier}` : null,
        remainingPercentSum: standaloneQuota.remainingPercentSum,
        capacityPercent: standaloneQuota.capacityPercent,
        nextResetAtMs: standaloneQuota.nextResetAtMs,
        nextResetRestoresPercent: standaloneQuota.nextResetRestoresPercent,
        limit: groupLimit(groupModels, standaloneQuota, [provider]),
        models: groupModels,
      });
    }
  }

  return {
    enabled: true,
    groups,
    models: allModels,
    pooledInstanceIds,
  };
}

/**
 * Formats a configured model selection (`defaultModelSelection`, etc.) as `<Provider> · <Model>`,
 * showing the unified pool group label for pooled instances and the individual instance display
 * name for standalone or excluded accounts.
 */
export function formatConfiguredModelSummary(
  config: Pick<ServerConfig, "providers" | "settings">,
  selection: ModelSelection,
): string {
  const provider = config.providers.find((entry) => entry.instanceId === selection.instanceId);
  const modelName =
    provider?.models.find(
      (entry) => entry.slug === selection.model || entry.aliases?.includes(selection.model),
    )?.name ?? selection.model;
  const instanceConfig = config.settings.providerInstances[selection.instanceId];
  const driver = provider?.driver ?? instanceConfig?.driver;
  const pooled = isPooledRoutingInstance({
    instanceId: selection.instanceId,
    provider,
    settings: config.settings,
  });
  const providerLabel =
    pooled && driver
      ? unifiedGroupLabelForDriver(driver)
      : provider
        ? resolveProviderInstanceDisplayName({
            instanceId: provider.instanceId,
            driver: provider.driver,
            displayName: provider.displayName ?? instanceConfig?.displayName,
          })
        : (instanceConfig?.displayName ?? selection.instanceId);
  return `${providerLabel} · ${modelName}`;
}
