import { describe, expect, it } from "vite-plus/test";

import {
  mergeConnectionCatalogJson,
  migrateLegacyIosKeychainItems,
  resolveIosKeychainAccessGroups,
  type KeychainMigrationStore,
} from "./keychain-migration";

function makeGroupedStore(initial: Record<string, Record<string, string>>) {
  const buckets = new Map<string, Map<string, string>>();
  for (const [group, entries] of Object.entries(initial)) {
    buckets.set(group, new Map(Object.entries(entries)));
  }
  const bucketFor = (group?: string) => {
    const key = group ?? "__default__";
    let map = buckets.get(key);
    if (!map) {
      map = new Map<string, string>();
      buckets.set(key, map);
    }
    return map;
  };
  const store: KeychainMigrationStore = {
    getItemAsync: async (key, options) => bucketFor(options?.accessGroup).get(key) ?? null,
    setItemAsync: async (key, value, options) => {
      bucketFor(options?.accessGroup).set(key, value);
    },
    deleteItemAsync: async (key, options) => {
      bucketFor(options?.accessGroup).delete(key);
    },
  };
  return { buckets, store };
}

describe("ios keychain access-group migration", () => {
  const groups = {
    primaryAccessGroup: "4EC72DECN9.xyz.pisspoursoftware.harness.t3",
    legacyAccessGroup: "4EC72DECN9.com.t3tools.t3code",
  } as const;

  it("resolves primary and legacy groups only on iOS when distinct", () => {
    expect(resolveIosKeychainAccessGroups({ iosKeychain: groups }, "ios")).toEqual(groups);
    expect(resolveIosKeychainAccessGroups({ iosKeychain: groups }, "android")).toBeNull();
    expect(
      resolveIosKeychainAccessGroups(
        {
          iosKeychain: {
            primaryAccessGroup: "4EC72DECN9.com.t3tools.t3code",
            legacyAccessGroup: "4EC72DECN9.com.t3tools.t3code",
          },
        },
        "ios",
      ),
    ).toEqual({
      primaryAccessGroup: "4EC72DECN9.com.t3tools.t3code",
      legacyAccessGroup: null,
    });
  });

  it("migrates legacy environments and matching DPoP key into primary group and deletes legacy copies", async () => {
    const legacyCatalog = JSON.stringify({
      version: 1,
      targets: [{ _tag: "Direct", environmentId: "env-m5", connectionId: "conn-1" }],
      profiles: [{ connectionId: "conn-1", label: "M5 Mini" }],
      remoteDpopTokens: [{ connectionId: "conn-1", accessToken: "tok-1" }],
      pinnedEnvironmentIds: ["env-m5"],
    });
    const { buckets, store } = makeGroupedStore({
      [groups.primaryAccessGroup]: {
        // Simulate Build 63 generating an orphaned DPoP key while catalog was empty.
        "t3code.cloud.dpop-proof-key": JSON.stringify({ d: "orphaned-build63-key" }),
      },
      [groups.legacyAccessGroup]: {
        "t3code.connection-catalog.v1": legacyCatalog,
        "t3code.cloud.dpop-proof-key": JSON.stringify({ d: "original-m5-paired-key" }),
        "t3code.permission-update.v1": '["env-m5"]',
      },
    });

    const report = await migrateLegacyIosKeychainItems(store, groups);
    expect(report.migratedKeys).toEqual([
      "t3code.connection-catalog.v1",
      "t3code.cloud.dpop-proof-key",
      "t3code.permission-update.v1",
    ]);
    expect(buckets.get(groups.primaryAccessGroup)?.get("t3code.connection-catalog.v1")).toBe(
      legacyCatalog,
    );
    // Because legacy supplied the catalog, the matching legacy DPoP key replaces the orphaned one.
    expect(buckets.get(groups.primaryAccessGroup)?.get("t3code.cloud.dpop-proof-key")).toBe(
      JSON.stringify({ d: "original-m5-paired-key" }),
    );
    expect(buckets.get(groups.legacyAccessGroup)?.size).toBe(0);
  });

  it("merges targets without dropping either environment when both groups contain saved environments", () => {
    const primary = JSON.stringify({
      version: 1,
      targets: [{ _tag: "Direct", environmentId: "env-new", connectionId: "conn-new" }],
      profiles: [{ connectionId: "conn-new", label: "New" }],
      remoteDpopTokens: [{ connectionId: "conn-new", accessToken: "tok-new" }],
      pinnedEnvironmentIds: ["env-new"],
    });
    const legacy = JSON.stringify({
      version: 1,
      targets: [{ _tag: "Direct", environmentId: "env-old", connectionId: "conn-old" }],
      profiles: [{ connectionId: "conn-old", label: "Old" }],
      remoteDpopTokens: [{ connectionId: "conn-old", accessToken: "tok-old" }],
      pinnedEnvironmentIds: ["env-old"],
    });

    const { mergedJson, tookLegacyAsBase } = mergeConnectionCatalogJson(primary, legacy);
    expect(tookLegacyAsBase).toBe(false);
    const parsed = JSON.parse(mergedJson);
    expect(parsed.targets).toHaveLength(2);
    expect(parsed.profiles).toHaveLength(2);
    expect(parsed.remoteDpopTokens).toHaveLength(2);
    expect(parsed.pinnedEnvironmentIds).toEqual(["env-new", "env-old"]);
  });

  it("preserves legacy credentials and prefers legacy DPoP key when primary has only an unauthenticated target", async () => {
    const primary = JSON.stringify({
      schemaVersion: 1,
      targets: [{ _tag: "Direct", environmentId: "env-partial", connectionId: "conn-partial" }],
      profiles: [],
      credentials: [],
      remoteDpopTokens: [],
      disabledEnvironmentIds: [],
      pinnedEnvironmentIds: [],
    });
    const legacy = JSON.stringify({
      schemaVersion: 1,
      targets: [{ _tag: "Direct", environmentId: "env-m5", connectionId: "conn-m5" }],
      profiles: [{ connectionId: "conn-m5", label: "M5 Mini" }],
      credentials: [{ connectionId: "conn-m5", kind: "dpop" }],
      remoteDpopTokens: [{ connectionId: "conn-m5", accessToken: "tok-m5" }],
      disabledEnvironmentIds: [],
      pinnedEnvironmentIds: ["env-m5"],
    });
    const { buckets, store } = makeGroupedStore({
      [groups.primaryAccessGroup]: {
        "t3code.connection-catalog.v1": primary,
        "t3code.cloud.dpop-proof-key": JSON.stringify({ d: "unpaired-build63-key" }),
      },
      [groups.legacyAccessGroup]: {
        "t3code.connection-catalog.v1": legacy,
        "t3code.cloud.dpop-proof-key": JSON.stringify({ d: "paired-m5-key" }),
      },
    });

    await migrateLegacyIosKeychainItems(store, groups);
    const merged = JSON.parse(
      buckets.get(groups.primaryAccessGroup)?.get("t3code.connection-catalog.v1") ?? "{}",
    );
    expect(merged.credentials).toEqual([{ connectionId: "conn-m5", kind: "dpop" }]);
    expect(merged.remoteDpopTokens).toEqual([{ connectionId: "conn-m5", accessToken: "tok-m5" }]);
    expect(buckets.get(groups.primaryAccessGroup)?.get("t3code.cloud.dpop-proof-key")).toBe(
      JSON.stringify({ d: "paired-m5-key" }),
    );
  });
});
