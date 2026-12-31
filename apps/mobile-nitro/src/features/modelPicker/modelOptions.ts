import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import {
  createProviderInstanceBadgeResolver,
  type ProviderInstanceBadge,
  resolveProviderInstanceDisplayName,
} from "@t3tools/client-runtime/state/provider-instance-display";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { isManagedDriverAllowed } from "@t3tools/contracts/managedPolicy";
import type { ModelCapabilities, ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { isProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  resolveProjectProviderInstanceEnabled,
  resolveReportedProviderEnabled,
} from "@t3tools/contracts/settings";
import {
  buildUnifiedModelCatalog,
  isPooledRoutingInstance,
  type UnifiedGroupLimit,
} from "@t3tools/client-runtime/unified-model-catalog";
import { getProviderOptionDescriptors } from "@t3tools/shared/model";
import { isInstanceAllowedForProjectCarry } from "@t3tools/shared/modelRouting";

export type ModelOption = {
  readonly key: string;
  readonly label: string;
  readonly shortName: string;
  readonly providerKey: string;
  readonly providerLabel: string;
  readonly providerIconUrl: string | null;
  readonly providerBadge: ProviderInstanceBadge | undefined;
  /** Its group's limit while no pooled account can serve; formatted where the clock is live. */
  readonly groupLimit?: UnifiedGroupLimit;
  readonly driver: string;
  readonly isDefault: boolean;
  readonly isLegacy: boolean;
  readonly notice?: string;
  readonly supportsAudioInput?: boolean;
  readonly capabilities: ModelCapabilities | null;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
  readonly selection: ModelSelection;
};

export type ProviderGroup = {
  readonly providerKey: string;
  readonly providerLabel: string;
  readonly providerIconUrl: string | null;
  readonly providerBadge: ProviderInstanceBadge | undefined;
  readonly limit: UnifiedGroupLimit | null;
  readonly driver: string;
  readonly models: ReadonlyArray<ModelOption>;
};

type Provider = ServerConfig["providers"][number];

/** A saved selection can name a model by an alias, such as Antigravity's default. */
function findSelectedModel(provider: Provider | undefined, model: string) {
  return (
    provider?.models.find((candidate) => candidate.slug === model) ??
    provider?.models.find((candidate) => candidate.aliases?.includes(model))
  );
}

/**
 * The row `selection` sits on. A saved alias sits on the catalog row of its own instance. The
 * row keeps its catalog slug, so compare with this and not with the row's selection.
 */
export function findModelOption(
  config: ServerConfig | null,
  options: ReadonlyArray<ModelOption>,
  selection: ModelSelection | null,
): ModelOption | null {
  if (!selection) return null;
  const provider = config?.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  const slug = findSelectedModel(provider, selection.model)?.slug ?? selection.model;
  const driver =
    provider?.driver ?? config?.settings?.providerInstances[selection.instanceId]?.driver;
  return (
    options.find(
      (option) =>
        option.selection.instanceId === selection.instanceId && option.selection.model === slug,
    ) ??
    (config?.settings?.modelRouting?.enabled &&
    driver &&
    isPooledRoutingInstance({
      instanceId: selection.instanceId,
      provider,
      settings: config.settings,
    })
      ? (options.find(
          (option) =>
            option.providerKey.startsWith("unified:") &&
            option.driver === driver &&
            option.selection.model === slug,
        ) ?? null)
      : null)
  );
}

/**
 * The models a thread may switch to, as apps/mobile's buildModelOptions lists them: providers the
 * policy allows, enabled for the project, installed and signed in; hidden models left out unless
 * selected; each provider's saved order. The current selection is always listed.
 */
export function buildModelOptions(
  config: ServerConfig | null,
  current: ModelSelection | null,
  projectId: ProjectId | null,
): ReadonlyArray<ModelOption> {
  if (config === null) return computeModelOptions(config, current, projectId);
  let byArguments = modelOptionsCache.get(config);
  if (!byArguments) {
    byArguments = new Map();
    modelOptionsCache.set(config, byArguments);
  }
  const key = JSON.stringify([
    hiddenSelection(config, current),
    current?.instanceId ?? null,
    projectId,
  ]);
  const nowMs = Date.now();
  const cached = byArguments.get(key);
  if (cached && nowMs < cached.staleAtMs) return cached.options;
  const options = computeModelOptions(config, current, projectId);
  const staleAtMs = options.reduce((earliest, option) => {
    const resetMs = option.groupLimit?.nextAvailableAtMs ?? null;
    return resetMs !== null && resetMs > nowMs ? Math.min(earliest, resetMs) : earliest;
  }, Number.POSITIVE_INFINITY);
  byArguments.set(key, { options, staleAtMs });
  return options;
}

// A config is replaced, never changed, when the server pushes one, but a spent group's limit ends
// with the clock alone. The composer, its menus and
// the picker each rebuild options on every render for every model offered, hundreds with some
// providers.
const modelOptionsCache = new WeakMap<
  ServerConfig,
  Map<string, { readonly options: ReadonlyArray<ModelOption>; readonly staleAtMs: number }>
>();

/** The selection changes the list only when it keeps a hidden model listed. */
function hiddenSelection(config: ServerConfig, current: ModelSelection | null) {
  const hidden = current
    ? config.settings?.providerModelPreferences?.[current.instanceId]?.hiddenModels
    : undefined;
  if (!current || !hidden?.length) return null;
  const provider = config.providers.find(
    (candidate) => candidate.instanceId === current.instanceId,
  );
  const model = findSelectedModel(provider, current.model);
  return model && !model.isCustom && hidden.includes(model.slug)
    ? [current.instanceId, model.slug]
    : null;
}

function computeModelOptions(
  config: ServerConfig | null,
  current: ModelSelection | null,
  projectId: ProjectId | null,
): ReadonlyArray<ModelOption> {
  const providerBadgeFor = createProviderInstanceBadgeResolver(config);
  if (config?.settings?.modelRouting?.enabled) {
    const unified = buildUnifiedModelCatalog({
      providers: config.providers,
      settings: config.settings,
      managedPolicy: config.managedPolicy,
      projectId,
      nowMs: Date.now(),
      preferStickyInstanceId: current?.instanceId,
    });
    if (unified.enabled && unified.models.length > 0) {
      const groupByKey = new Map(unified.groups.map((group) => [group.groupKey, group] as const));
      const providerById = new Map(
        config.providers.map((provider) => [provider.instanceId, provider] as const),
      );
      return unified.models.map((entry) => {
        const group = groupByKey.get(entry.groupKey);
        const provider = providerById.get(entry.instanceId);
        const model = provider?.models.find((candidate) => candidate.slug === entry.slug);
        const headerParts = [
          entry.groupLabel,
          group?.planSummary,
          group &&
          !group.limit &&
          group.remainingPercentSum !== null &&
          group.remainingPercentSum > 0
            ? `${group.remainingPercentSum}%`
            : null,
        ].filter(Boolean);
        const rawBadge = providerBadgeFor(entry.instanceId);
        const providerBadge =
          rawBadge === undefined
            ? undefined
            : group?.pooled
              ? { ...rawBadge, showBadge: false }
              : rawBadge;
        return {
          key: entry.key,
          label: entry.name,
          shortName: entry.shortName ?? entry.name,
          providerKey: entry.groupKey,
          providerLabel: group?.pooled ? headerParts.join(" · ") : entry.groupLabel,
          providerIconUrl: group?.pooled ? null : (provider?.iconUrl ?? null),
          providerBadge,
          ...(group?.pooled && group.limit ? { groupLimit: group.limit } : {}),
          driver: entry.driverKind,
          isDefault: false,
          isLegacy: entry.isLegacy,
          supportsAudioInput: model?.supportsAudioInput === true,
          capabilities: entry.capabilities,
          supportedRuntimeModes: entry.supportedRuntimeModes,
          selection: { instanceId: entry.instanceId, model: entry.slug },
        };
      });
    }
  }

  const options = new Map<string, ModelOption>();
  const usable = (provider: Provider) =>
    (!isProviderDriverKind(provider.driver) ||
      isManagedDriverAllowed(config?.managedPolicy, provider.driver)) &&
    (config?.settings
      ? resolveReportedProviderEnabled(config.settings, projectId, provider)
      : provider.enabled) &&
    provider.installed &&
    provider.auth.status !== "unauthenticated" &&
    !(provider.driver === "antigravity" && provider.availability === "unavailable");

  for (const provider of config?.providers ?? []) {
    if (!usable(provider)) continue;
    if (
      config?.settings &&
      !isInstanceAllowedForProjectCarry({
        instanceId: provider.instanceId,
        provider,
        settings: config.settings,
        projectId,
      })
    ) {
      continue;
    }
    const providerLabel = resolveProviderInstanceDisplayName({
      instanceId: provider.instanceId,
      driver: provider.driver,
      displayName: provider.displayName,
    });
    const providerBadge = providerBadgeFor(provider.instanceId);
    const preferences = config?.settings?.providerModelPreferences?.[provider.instanceId];
    const hidden = new Set(preferences?.hiddenModels ?? []);
    const order = new Map((preferences?.modelOrder ?? []).map((slug, index) => [slug, index]));
    const selectedSlug =
      current?.instanceId === provider.instanceId
        ? findSelectedModel(provider, current.model)?.slug
        : undefined;
    const models = provider.models.filter(
      (model) => model.isCustom || !hidden.has(model.slug) || model.slug === selectedSlug,
    );
    if (order.size > 0) {
      models.sort((a, b) => (order.get(a.slug) ?? Infinity) - (order.get(b.slug) ?? Infinity));
    }
    for (const model of models) {
      const key = `${provider.instanceId}:${model.slug}`;
      options.set(key, {
        key,
        label: model.name,
        shortName:
          resolveModelShortName(
            model,
            isProviderDriverKind(provider.driver) ? provider.driver : null,
          ) ?? model.name,
        providerKey: provider.instanceId,
        providerLabel,
        providerIconUrl: provider.iconUrl ?? null,
        providerBadge,
        driver: provider.driver,
        isDefault: model.isDefault === true,
        isLegacy: model.isLegacy === true,
        ...(model.notice ? { notice: model.notice } : {}),
        supportsAudioInput: model.supportsAudioInput === true,
        capabilities: model.capabilities,
        supportedRuntimeModes: provider.supportedRuntimeModes,
        selection: { instanceId: provider.instanceId, model: model.slug },
      });
    }
  }
  return [...options.values()];
}

export function groupByProvider(options: ReadonlyArray<ModelOption>): ReadonlyArray<ProviderGroup> {
  const groups = new Map<string, ProviderGroup & { models: ModelOption[] }>();
  for (const option of options) {
    const group = groups.get(option.providerKey);
    if (group) group.models.push(option);
    else
      groups.set(option.providerKey, {
        providerKey: option.providerKey,
        providerLabel: option.providerLabel,
        providerIconUrl: option.providerIconUrl,
        providerBadge: option.providerBadge,
        limit: option.groupLimit ?? null,
        driver: option.driver,
        models: [option],
      });
  }
  return [...groups.values()];
}

/** The model's option descriptors (effort, fast mode, ultracode…) with the selection's values. */
export function optionDescriptors(option: ModelOption | null, selection: ModelSelection | null) {
  return option?.capabilities
    ? getProviderOptionDescriptors({ caps: option.capabilities, selections: selection?.options })
    : [];
}

/** `selection` with option `id` set to `value`, replacing any earlier value. */
export function withOption(
  selection: ModelSelection,
  id: string,
  value: ProviderOptionSelection["value"],
): ModelSelection {
  return {
    ...selection,
    options: [...(selection.options ?? []).filter((option) => option.id !== id), { id, value }],
  };
}

/**
 * apps/mobile's isModelSelectionUnavailable: the selection's provider is off for the project,
 * barred by policy, or an Antigravity model it can no longer run.
 */
export function isModelSelectionUnavailable(
  config: ServerConfig | null,
  selection: ModelSelection | null,
  projectId: ProjectId | null,
): boolean {
  if (!config || !selection) return false;
  const provider = config.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  const projectOverride =
    projectId && config.settings
      ? config.settings.projectSettingsOverrides[projectId]?.providerInstances?.[
          selection.instanceId
        ]?.enabled
      : undefined;
  if (projectOverride === false) return true;
  if (
    provider !== undefined &&
    !(config.settings
      ? resolveReportedProviderEnabled(config.settings, projectId, provider)
      : provider.enabled)
  ) {
    return true;
  }
  if (
    config.settings &&
    !isInstanceAllowedForProjectCarry({
      instanceId: selection.instanceId,
      provider,
      settings: config.settings,
      projectId,
    })
  ) {
    return true;
  }
  if (
    provider === undefined &&
    config.settings &&
    Object.hasOwn(config.settings.providerInstances, selection.instanceId) &&
    !resolveProjectProviderInstanceEnabled(config.settings, projectId, selection.instanceId)
  ) {
    return true;
  }
  const driver =
    provider?.driver ?? config.settings?.providerInstances[selection.instanceId]?.driver;
  if (
    driver !== undefined &&
    isProviderDriverKind(driver) &&
    !isManagedDriverAllowed(config.managedPolicy, driver)
  ) {
    return true;
  }
  return (
    driver === "antigravity" &&
    (!provider ||
      !provider.installed ||
      provider.auth.status === "unauthenticated" ||
      provider.availability === "unavailable" ||
      !findSelectedModel(provider, selection.model))
  );
}
