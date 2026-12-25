import type * as SecureStore from "expo-secure-store";

const CONNECTION_CATALOG_KEY = "t3code.connection-catalog.v1";
const LEGACY_CONNECTIONS_KEY = "t3code.connections";
const DPOP_PROOF_KEY_STORAGE_KEY = "t3code.cloud.dpop-proof-key";
const DPOP_PROOF_KEY_LEGACY_BACKUP_KEY = "t3code.cloud.dpop-proof-key.legacy-backup";
const MANAGED_RELAY_TOKEN_CACHE_KEY = "t3code.cloud.relay-access-tokens";
const PERMISSION_UPDATE_KEY = "t3code.permission-update.v1";
const VOICE_GRANT_KEY = "t3code.voice.audio-grant.v1";

export interface IosKeychainAccessGroups {
  readonly primaryAccessGroup: string;
  readonly legacyAccessGroup: string | null;
}

export interface KeychainMigrationStore {
  readonly getItemAsync: (
    key: string,
    options?: SecureStore.SecureStoreOptions,
  ) => Promise<string | null>;
  readonly setItemAsync: (
    key: string,
    value: string,
    options?: SecureStore.SecureStoreOptions,
  ) => Promise<void>;
  readonly deleteItemAsync: (
    key: string,
    options?: SecureStore.SecureStoreOptions,
  ) => Promise<void>;
}

interface LooseCatalogDocument {
  readonly version?: unknown;
  readonly targets?: ReadonlyArray<Record<string, unknown>>;
  readonly profiles?: ReadonlyArray<Record<string, unknown>>;
  readonly remoteDpopTokens?: ReadonlyArray<Record<string, unknown>>;
  readonly pinnedEnvironmentIds?: ReadonlyArray<unknown>;
  readonly lastConnectedRoutes?: ReadonlyArray<Record<string, unknown>>;
  readonly [key: string]: unknown;
}

let configuredGroups: IosKeychainAccessGroups | null = null;
let configuredStore: KeychainMigrationStore | null = null;
let configuredWhenUnlockedAccessible: SecureStore.KeychainAccessibilityConstant | undefined;
let migrationPromise: Promise<void> | null = null;

function trimNonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function resolveIosKeychainAccessGroups(
  extra: unknown,
  platformOs: string,
): IosKeychainAccessGroups | null {
  if (platformOs !== "ios") return null;
  if (!extra || typeof extra !== "object") return null;
  const section = (extra as { readonly iosKeychain?: unknown }).iosKeychain;
  if (!section || typeof section !== "object") return null;
  const record = section as {
    readonly primaryAccessGroup?: unknown;
    readonly legacyAccessGroup?: unknown;
  };
  const primaryAccessGroup = trimNonEmpty(record.primaryAccessGroup);
  if (!primaryAccessGroup) return null;
  const legacyCandidate = trimNonEmpty(record.legacyAccessGroup);
  const legacyAccessGroup =
    legacyCandidate && legacyCandidate !== primaryAccessGroup ? legacyCandidate : null;
  return { primaryAccessGroup, legacyAccessGroup };
}

/**
 * Configures the iOS Keychain access groups from Expo manifest `extra.iosKeychain`.
 * Called once synchronously during app startup before any SecureStore reads.
 */
export function configureIosKeychainAccessGroups(
  extra: unknown,
  platformOs: string,
  store?: KeychainMigrationStore & {
    readonly WHEN_UNLOCKED_THIS_DEVICE_ONLY?: SecureStore.KeychainAccessibilityConstant;
  },
): void {
  configuredGroups = resolveIosKeychainAccessGroups(extra, platformOs);
  configuredStore = store ?? null;
  configuredWhenUnlockedAccessible = store?.WHEN_UNLOCKED_THIS_DEVICE_ONLY;
  migrationPromise = null;
}

export function iosPrimaryKeychainOptions(): SecureStore.SecureStoreOptions | undefined {
  return configuredGroups ? { accessGroup: configuredGroups.primaryAccessGroup } : undefined;
}

function parseCatalogObject(raw: string | null): LooseCatalogDocument | null {
  if (!raw || raw.trim().length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as LooseCatalogDocument)
      : null;
  } catch {
    return null;
  }
}

function catalogTargetKey(target: Record<string, unknown>): string {
  return JSON.stringify([
    target.environmentId ?? "",
    target._tag ?? "",
    target.connectionId ?? "",
    target.httpBaseUrl ?? "",
    target.wsBaseUrl ?? "",
  ]);
}

function mergeByKey(
  primaryItems: ReadonlyArray<Record<string, unknown>>,
  legacyItems: ReadonlyArray<Record<string, unknown>>,
  keyOf: (item: Record<string, unknown>) => string,
): ReadonlyArray<Record<string, unknown>> {
  const seen = new Set(primaryItems.map(keyOf));
  const merged = [...primaryItems];
  for (const item of legacyItems) {
    const key = keyOf(item);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

/**
 * Merges a legacy Keychain catalog JSON into the primary catalog JSON without dropping targets
 * from either group. Returns `tookLegacyAsBase: true` when the primary catalog was missing or had
 * zero targets so DPoP key migration can keep the matching legacy signing key.
 */
export function mergeConnectionCatalogJson(
  primaryRaw: string | null,
  legacyRaw: string,
): { readonly mergedJson: string; readonly tookLegacyAsBase: boolean } {
  const primary = parseCatalogObject(primaryRaw);
  const legacy = parseCatalogObject(legacyRaw);
  if (!legacy) {
    return { mergedJson: primaryRaw ?? legacyRaw, tookLegacyAsBase: false };
  }
  const primaryTargets = Array.isArray(primary?.targets) ? primary.targets : [];
  const legacyTargets = Array.isArray(legacy.targets) ? legacy.targets : [];

  if (!primary || (primaryTargets.length === 0 && legacyTargets.length > 0)) {
    return { mergedJson: legacyRaw, tookLegacyAsBase: true };
  }
  if (legacyTargets.length === 0) {
    return { mergedJson: primaryRaw!, tookLegacyAsBase: false };
  }

  const mergedTargets = mergeByKey(primaryTargets, legacyTargets, catalogTargetKey);
  const mergedProfiles = mergeByKey(
    Array.isArray(primary.profiles) ? primary.profiles : [],
    Array.isArray(legacy.profiles) ? legacy.profiles : [],
    (item) => String(item.connectionId ?? JSON.stringify(item)),
  );
  const primaryCredentials = Array.isArray(primary.credentials) ? primary.credentials : [];
  const legacyCredentials = Array.isArray(legacy.credentials) ? legacy.credentials : [];
  const mergedCredentials = mergeByKey(primaryCredentials, legacyCredentials, (item) =>
    String(item.connectionId ?? item.environmentId ?? JSON.stringify(item)),
  );
  const primaryTokens = Array.isArray(primary.remoteDpopTokens) ? primary.remoteDpopTokens : [];
  const legacyTokens = Array.isArray(legacy.remoteDpopTokens) ? legacy.remoteDpopTokens : [];
  const mergedTokens = mergeByKey(primaryTokens, legacyTokens, (item) =>
    String(item.connectionId ?? item.environmentId ?? JSON.stringify(item)),
  );
  const primaryPinned = Array.isArray(primary.pinnedEnvironmentIds)
    ? primary.pinnedEnvironmentIds
    : [];
  const legacyPinned = Array.isArray(legacy.pinnedEnvironmentIds)
    ? legacy.pinnedEnvironmentIds
    : [];
  const mergedPinned = [...new Set([...primaryPinned, ...legacyPinned])];
  const mergedDisabled = [
    ...new Set([
      ...(Array.isArray(primary.disabledEnvironmentIds) ? primary.disabledEnvironmentIds : []),
      ...(Array.isArray(legacy.disabledEnvironmentIds) ? legacy.disabledEnvironmentIds : []),
    ]),
  ];
  const mergedRemoved =
    Array.isArray(primary.removedEnvironmentIds) || Array.isArray(legacy.removedEnvironmentIds)
      ? [
          ...new Set([
            ...(Array.isArray(primary.removedEnvironmentIds) ? primary.removedEnvironmentIds : []),
            ...(Array.isArray(legacy.removedEnvironmentIds) ? legacy.removedEnvironmentIds : []),
          ]),
        ]
      : undefined;
  const mergedGithubRouting =
    Array.isArray(primary.githubRoutingPermissions) ||
    Array.isArray(legacy.githubRoutingPermissions)
      ? mergeByKey(
          Array.isArray(primary.githubRoutingPermissions) ? primary.githubRoutingPermissions : [],
          Array.isArray(legacy.githubRoutingPermissions) ? legacy.githubRoutingPermissions : [],
          (item) => String(item.environmentId ?? JSON.stringify(item)),
        )
      : undefined;

  const mergedLastRoutes =
    Array.isArray(primary.lastConnectedRoutes) || Array.isArray(legacy.lastConnectedRoutes)
      ? mergeByKey(
          Array.isArray(primary.lastConnectedRoutes) ? primary.lastConnectedRoutes : [],
          Array.isArray(legacy.lastConnectedRoutes) ? legacy.lastConnectedRoutes : [],
          (item) => String(item.environmentId ?? JSON.stringify(item)),
        )
      : undefined;

  const merged: LooseCatalogDocument = {
    ...legacy,
    ...primary,
    targets: mergedTargets,
    profiles: mergedProfiles,
    credentials: mergedCredentials,
    remoteDpopTokens: mergedTokens,
    disabledEnvironmentIds: mergedDisabled,
    pinnedEnvironmentIds: mergedPinned,
    ...(mergedRemoved !== undefined ? { removedEnvironmentIds: mergedRemoved } : {}),
    ...(mergedGithubRouting !== undefined ? { githubRoutingPermissions: mergedGithubRouting } : {}),
    ...(mergedLastRoutes !== undefined ? { lastConnectedRoutes: mergedLastRoutes } : {}),
  };

  // If primary had no DPoP tokens of its own (e.g. an unauthenticated target added before migration)
  // while legacy supplied live DPoP tokens, keep the legacy DPoP signing key so those tokens work.
  const tookLegacyAsBase = primaryTokens.length === 0 && legacyTokens.length > 0;
  return { mergedJson: JSON.stringify(merged), tookLegacyAsBase };
}

export interface KeychainMigrationReport {
  readonly migratedKeys: ReadonlyArray<string>;
  readonly cleanedLegacyKeys: ReadonlyArray<string>;
}

/**
 * Moves any legacy Keychain items stored in the variant access group
 * (`<team>.com.t3tools.t3code`) into the app's own bundle ID access group
 * (`<team>.xyz.pisspoursoftware.harness.t3`) and removes the legacy copies only after the primary
 * write succeeds, preventing duplicate cross-group Keychain entries.
 */
export async function migrateLegacyIosKeychainItems(
  store: KeychainMigrationStore,
  groups: IosKeychainAccessGroups,
): Promise<KeychainMigrationReport> {
  if (!groups.legacyAccessGroup || groups.legacyAccessGroup === groups.primaryAccessGroup) {
    return { migratedKeys: [], cleanedLegacyKeys: [] };
  }

  const primaryOpts: SecureStore.SecureStoreOptions = { accessGroup: groups.primaryAccessGroup };
  const legacyOpts: SecureStore.SecureStoreOptions = { accessGroup: groups.legacyAccessGroup };
  const migratedKeys: Array<string> = [];
  const cleanedLegacyKeys: Array<string> = [];

  let tookLegacyCatalogAsBase = false;

  // 1. Migrate connection catalog first so we know whether DPoP credentials came from legacy.
  const legacyCatalog = await store.getItemAsync(CONNECTION_CATALOG_KEY, legacyOpts);
  if (legacyCatalog !== null && legacyCatalog.trim().length > 0) {
    const primaryCatalog = await store.getItemAsync(CONNECTION_CATALOG_KEY, primaryOpts);
    const { mergedJson, tookLegacyAsBase } = mergeConnectionCatalogJson(
      primaryCatalog,
      legacyCatalog,
    );
    tookLegacyCatalogAsBase = tookLegacyAsBase;
    if (mergedJson !== primaryCatalog) {
      await store.setItemAsync(CONNECTION_CATALOG_KEY, mergedJson, primaryOpts);
      migratedKeys.push(CONNECTION_CATALOG_KEY);
    }
    await store.deleteItemAsync(CONNECTION_CATALOG_KEY, legacyOpts);
    cleanedLegacyKeys.push(CONNECTION_CATALOG_KEY);
  }

  // 2. Migrate DPoP proof key: when legacy supplied the connection catalog, keep its matching key
  //    so existing server auth_sessions keep authenticating without re-pairing.
  const legacyDpop = await store.getItemAsync(DPOP_PROOF_KEY_STORAGE_KEY, legacyOpts);
  if (legacyDpop !== null && legacyDpop.trim().length > 0) {
    const primaryDpop = await store.getItemAsync(DPOP_PROOF_KEY_STORAGE_KEY, primaryOpts);
    if (primaryDpop === null || primaryDpop.trim().length === 0 || tookLegacyCatalogAsBase) {
      if (legacyDpop !== primaryDpop) {
        await store.setItemAsync(DPOP_PROOF_KEY_STORAGE_KEY, legacyDpop, primaryOpts);
        migratedKeys.push(DPOP_PROOF_KEY_STORAGE_KEY);
      }
    } else if (legacyDpop !== primaryDpop) {
      await store.setItemAsync(DPOP_PROOF_KEY_LEGACY_BACKUP_KEY, legacyDpop, primaryOpts);
    }
    await store.deleteItemAsync(DPOP_PROOF_KEY_STORAGE_KEY, legacyOpts);
    cleanedLegacyKeys.push(DPOP_PROOF_KEY_STORAGE_KEY);
  }

  // 3. Migrate remaining simple keys (copy only if absent in primary).
  const remainingKeys: ReadonlyArray<{
    readonly key: string;
    readonly extraOptions?: SecureStore.SecureStoreOptions;
  }> = [
    { key: LEGACY_CONNECTIONS_KEY },
    { key: MANAGED_RELAY_TOKEN_CACHE_KEY },
    { key: PERMISSION_UPDATE_KEY },
    {
      key: VOICE_GRANT_KEY,
      extraOptions:
        configuredWhenUnlockedAccessible !== undefined
          ? { keychainAccessible: configuredWhenUnlockedAccessible }
          : undefined,
    },
  ];

  for (const entry of remainingKeys) {
    const entryLegacyOpts: SecureStore.SecureStoreOptions = {
      ...entry.extraOptions,
      ...legacyOpts,
    };
    const entryPrimaryOpts: SecureStore.SecureStoreOptions = {
      ...entry.extraOptions,
      ...primaryOpts,
    };
    const legacyValue = await store.getItemAsync(entry.key, entryLegacyOpts);
    if (legacyValue === null) continue;
    const primaryValue = await store.getItemAsync(entry.key, entryPrimaryOpts);
    if (primaryValue === null || primaryValue.trim().length === 0) {
      await store.setItemAsync(entry.key, legacyValue, entryPrimaryOpts);
      migratedKeys.push(entry.key);
    }
    await store.deleteItemAsync(entry.key, entryLegacyOpts);
    cleanedLegacyKeys.push(entry.key);
  }

  return { migratedKeys, cleanedLegacyKeys };
}

/**
 * Ensures one-shot legacy iOS Keychain migration has completed before any SecureStore read/write.
 * If the iOS Keychain is locked at launch, the promise resets so the next call retries once unlocked.
 */
export function ensureLegacyIosKeychainMigrated(): Promise<void> {
  const groups = configuredGroups;
  const store = configuredStore;
  if (!groups?.legacyAccessGroup || !store) {
    return Promise.resolve();
  }
  migrationPromise ??= migrateLegacyIosKeychainItems(store, groups)
    .then(() => undefined)
    .catch(() => {
      migrationPromise = null;
    });
  return migrationPromise;
}
