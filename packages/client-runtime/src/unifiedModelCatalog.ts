import {
  ANTIGRAVITY_DEFAULT_MODEL,
  DEFAULT_MODEL_ROUTING_SETTINGS,
  isManagedDriverAllowed,
  isProviderDriverKind,
  ProviderDriverKind,
  resolveProjectProviderInstanceEnabled,
  type ManagedPolicySummary,
  type ModelCapabilities,
  type ModelRoutingSettings,
  type ProjectId,
  type ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  evaluateRoutingQuota,
  isInstanceExcludedFromRouting,
  isProviderInstanceUsableForRouting,
  mergePooledModelCapabilities,
  POOLED_ROUTING_DRIVERS,
  resolveSotaModelFamilies,
  selectRoutedInstance,
  unifiedGroupLabelForDriver,
} from "@t3tools/shared/modelRouting";
import { resolveModelShortName } from "./providerClients.ts";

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
  readonly nextResetAtMs: number | null;
  readonly allExhausted: boolean;
}

export interface UnifiedModelGroup {
  readonly groupKey: string;
  readonly groupLabel: string;
  readonly driverKind: ProviderDriverKind;
  readonly pooled: boolean;
  readonly models: ReadonlyArray<UnifiedModelEntry>;
}

export interface UnifiedModelCatalog {
  readonly enabled: boolean;
  readonly groups: ReadonlyArray<UnifiedModelGroup>;
  readonly models: ReadonlyArray<UnifiedModelEntry>;
  readonly pooledInstanceIds: ReadonlySet<ProviderInstanceId>;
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
    let creditLaneCount = 0;
    let nextUsableResetMs: number | null = null;
    let nextAnyResetMs: number | null = null;
    for (const provider of matching) {
      const tier = input.settings.providerInstances[provider.instanceId]?.routingTier;
      if (tier === "credits") {
        creditLaneCount += 1;
        if (routing.preferApiCreditsFirst) {
          availableAccountCount += 1;
        }
        continue;
      }
      const quota = evaluateRoutingQuota(provider, slug, input.nowMs);
      if (quota.allotmentResetAtMs !== null) {
        if (nextAnyResetMs === null || quota.allotmentResetAtMs < nextAnyResetMs) {
          nextAnyResetMs = quota.allotmentResetAtMs;
        }
      }
      if (quota.status !== "exhausted") {
        availableAccountCount += 1;
        if (
          quota.allotmentResetAtMs !== null &&
          (nextUsableResetMs === null || quota.allotmentResetAtMs < nextUsableResetMs)
        ) {
          nextUsableResetMs = quota.allotmentResetAtMs;
        }
      }
    }
    const routed = selectRoutedInstance({
      model: slug,
      driverKind: driver,
      providers: matching,
      providerInstances: input.settings.providerInstances,
      routingSettings: routing,
      nowMs: input.nowMs,
    });
    return {
      instanceId: routed?.instanceId ?? matching[0]!.instanceId,
      availableAccountCount,
      totalAccountCount: matching.length,
      creditLaneCount,
      nextResetAtMs: nextUsableResetMs ?? nextAnyResetMs,
      allExhausted: matching.length > 0 && availableAccountCount === 0,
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
        nextResetAtMs: summary.nextResetAtMs,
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
          nextResetAtMs: summary.nextResetAtMs,
          allExhausted: summary.allExhausted,
        };
        groupModels.push(item);
        allModels.push(item);
      }
    }

    if (groupModels.length > 0) {
      groups.push({
        groupKey,
        groupLabel,
        driverKind: driver,
        pooled: true,
        models: groupModels,
      });
    }
  }

  // Also show any other authenticated non-pooled providers (Codex, Cursor, custom endpoints, etc.).
  for (const provider of standaloneProviders) {
    if (input.lockedProvider && input.lockedProvider !== provider.driver) continue;
    const preferences = input.settings.providerModelPreferences?.[provider.instanceId];
    const hidden = new Set(preferences?.hiddenModels ?? []);
    const groupLabel = provider.displayName?.trim() || unifiedGroupLabelForDriver(provider.driver);
    const groupKey = `standalone:${provider.instanceId}`;
    const groupModels: Array<UnifiedModelEntry> = [];
    for (const model of provider.models) {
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
        nextResetAtMs: quota.allotmentResetAtMs,
        allExhausted: quota.status === "exhausted",
      };
      groupModels.push(item);
      allModels.push(item);
    }
    if (groupModels.length > 0) {
      groups.push({
        groupKey,
        groupLabel,
        driverKind: provider.driver,
        pooled: false,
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
