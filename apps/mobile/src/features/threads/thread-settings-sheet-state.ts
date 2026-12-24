import { rankModelPickerSearch } from "@t3tools/client-runtime/model-search";
import {
  mostRemainingChoice,
  orderLoginsForPicker,
  providerQuota,
  providerQuotaForModel,
  quotaLineFor,
  sortByMostRemaining,
  weeklyResetMillis,
  type PickerLoginSort,
  type ProviderQuota,
  type ProviderQuotaLine,
  type QuotaProvider,
} from "@t3tools/client-runtime/provider-quota-remaining";
import type { ModelOption, ProviderGroup } from "../../lib/modelOptions";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";

export function modelFavoriteKey(provider: ProviderInstanceId, model: string): string {
  return `${provider}:${model}`;
}

export function isCatalogModelVisible(model: ModelOption): boolean {
  return !model.isRetired || model.isUnavailable === true;
}

export function searchCatalogModels(
  groups: ReadonlyArray<ProviderGroup>,
  query: string,
  favoriteKeys: ReadonlySet<string>,
) {
  return rankModelPickerSearch(
    groups.flatMap((group) => group.models),
    query,
    (option) => ({
      driverKind: option.providerDriver,
      providerDisplayName: option.providerLabel,
      name: option.label,
      slug: option.selection.model,
      shortName: option.shortName ?? "",
      subProvider: option.subtitle,
      isFavorite: favoriteKeys.has(option.key),
    }),
  ).filter(isCatalogModelVisible);
}

export function favoriteCatalogModels(
  providerGroups: ReadonlyArray<ProviderGroup>,
  favoriteKeys: ReadonlySet<string>,
): ReadonlyArray<ModelOption> {
  if (favoriteKeys.size === 0) {
    return [];
  }
  return providerGroups.flatMap((group) =>
    group.models.filter(
      (model) =>
        favoriteKeys.has(model.key) &&
        isCatalogModelVisible(model) &&
        !group.subProviders?.some(
          (subProvider) =>
            subProvider.name === model.subtitle && subProvider.unavailableReason !== undefined,
        ),
    ),
  );
}

export function pendingModelAfterPress(input: {
  readonly pressed: ModelOption;
  readonly pressedIsApplied: boolean;
  readonly restoreSelection?: (selection: ModelSelection) => ModelSelection;
}): ModelOption | null {
  if (input.pressedIsApplied) {
    return null;
  }
  return input.restoreSelection
    ? { ...input.pressed, selection: input.restoreSelection(input.pressed.selection) }
    : input.pressed;
}

export function canCommitPendingModel(
  pending: ModelOption,
  groups: ReadonlyArray<ProviderGroup>,
): boolean {
  return groups.some((group) =>
    group.models.some(
      (model) => model.key === pending.key && !model.isUnavailable && !model.isHidden,
    ),
  );
}

export function providerSectionIsCollapsed(input: {
  readonly defaultExpanded: boolean;
  readonly hasExpansionOverride: boolean;
}): boolean {
  return input.defaultExpanded ? input.hasExpansionOverride : !input.hasExpansionOverride;
}

const UNKNOWN_QUOTA: ProviderQuotaLine = { _tag: "Unknown", reason: "notReported", message: null };

/**
 * Orders the logins that offer the selected model (the same driver's instances
 * listing its id) by quota left; every other provider keeps its place after them.
 */
export function mostRemainingOrder(input: {
  readonly groups: ReadonlyArray<ProviderGroup>;
  readonly selected: ModelOption | null;
  readonly providers: ReadonlyArray<Pick<ServerProvider, "instanceId"> & QuotaProvider>;
  readonly now: number;
}): {
  readonly groups: ReadonlyArray<ProviderGroup>;
  readonly quotas: ReadonlyMap<string, ProviderQuotaLine>;
  /** The login with more quota left than the selected one, if any. */
  readonly choice: ModelOption | null;
} {
  const selected = input.selected;
  const logins = new Map<string, ModelOption>();
  const quotas = new Map<string, ProviderQuotaLine>();
  if (selected) {
    for (const group of input.groups) {
      const login = group.models.find(
        (model) =>
          model.providerDriver === selected.providerDriver &&
          model.selection.model === selected.selection.model &&
          !model.isUnavailable &&
          !model.isHidden,
      );
      if (!login) continue;
      logins.set(group.providerKey, login);
      quotas.set(
        group.providerKey,
        providerQuotaForModel(
          input.providers.find((provider) => provider.instanceId === login.selection.instanceId),
          login.selection.model,
          input.now,
        ),
      );
    }
  }
  const quotaOf = (providerKey: string): ProviderQuotaLine =>
    quotas.get(providerKey) ?? UNKNOWN_QUOTA;
  return {
    groups: [
      ...sortByMostRemaining(
        input.groups.filter((group) => logins.has(group.providerKey)),
        (group) => quotaOf(group.providerKey),
      ),
      ...input.groups.filter((group) => !logins.has(group.providerKey)),
    ],
    quotas,
    choice: mostRemainingChoice(
      [...logins.values()],
      (login) => quotaOf(login.providerKey),
      (login) => login.key === selected?.key,
    ),
  };
}

/** Each provider section's quota reading, keyed like the section; a section without a login has none. */
export function loginQuotas(input: {
  readonly groups: ReadonlyArray<ProviderGroup>;
  readonly providers: ReadonlyArray<Pick<ServerProvider, "instanceId"> & QuotaProvider>;
}): ReadonlyMap<string, ProviderQuota> {
  const quotas = new Map<string, ProviderQuota>();
  for (const group of input.groups) {
    const instanceId = group.models[0]?.selection.instanceId;
    if (instanceId === undefined) continue;
    quotas.set(
      group.providerKey,
      providerQuota(input.providers.find((provider) => provider.instanceId === instanceId)),
    );
  }
  return quotas;
}

/** The sheet's provider sections: the user's Usage provider order, ordered per-login within each provider. */
export function pickerGroupOrder(input: {
  readonly groups: ReadonlyArray<ProviderGroup>;
  readonly quotas: ReadonlyMap<string, ProviderQuota>;
  readonly providerOrder: ReadonlyArray<string> | undefined;
  readonly now: number;
  readonly sort?: PickerLoginSort;
}): ReadonlyArray<ProviderGroup> {
  return orderLoginsForPicker(input.groups, {
    driverOf: (group) => group.models[0]?.providerDriver ?? group.providerKey,
    quotaOf: (group) => {
      const quota = input.quotas.get(group.providerKey);
      return quota ? quotaLineFor(quota, null, input.now) : UNKNOWN_QUOTA;
    },
    weeklyResetOf: (group) => {
      const quota = input.quotas.get(group.providerKey);
      return quota ? weeklyResetMillis(quota, input.now) : null;
    },
    providerOrder: input.providerOrder,
    ...(input.sort ? { sort: input.sort } : {}),
  });
}

/** Moving to another login of the same model keeps the options already chosen for it. */
export function pendingModelForLogin(input: {
  readonly login: ModelOption;
  readonly current: ModelOption | null;
  readonly restoreSelection?: (selection: ModelSelection) => ModelSelection;
}): ModelOption {
  const options = input.current?.selection.options;
  if (options?.length) {
    return { ...input.login, selection: { ...input.login.selection, options } };
  }
  return input.restoreSelection
    ? { ...input.login, selection: input.restoreSelection(input.login.selection) }
    : input.login;
}
