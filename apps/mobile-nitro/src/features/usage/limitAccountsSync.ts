import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  latestLimitAccountsView,
  stampLimitAccountsView,
} from "@t3tools/client-runtime/state/usage-limit-accounts";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { LimitAccountsView, SyncedLimitAccountsView } from "@t3tools/contracts/settings";
import * as Atom from "effect/reactivity/Atom";

import { environmentPresentations } from "../../state/environments.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { readEnvironmentScope, serverEnvironment } from "../../state/server.ts";

const serverLimitAccountsViewsAtom = Atom.make((get) =>
  [...get(environmentPresentations.presentationsAtom)]
    .filter(([, presentation]) => presentation.connection.phase === "connected")
    .map(([environmentId]) => ({
      environmentId,
      synced: get(serverEnvironment.settingsValueAtom(environmentId))?.usageLimitAccounts ?? null,
    })),
).pipe(Atom.withLabel("nitro:usage-limit-accounts-server-views"));

/** The Limits arrangement to show: the newest of this device's and the connected servers'. */
export function useLatestLimitAccountsView(
  unsaved: SyncedLimitAccountsView | null = null,
): SyncedLimitAccountsView | null {
  const preferences = useAtomValue(preferencesAtom);
  const servers = useAtomValue(serverLimitAccountsViewsAtom);
  return latestLimitAccountsView([
    unsaved,
    preferences.usageLimitAccounts
      ? {
          view: preferences.usageLimitAccounts,
          updatedAt: preferences.usageLimitAccountsUpdatedAt,
        }
      : null,
    ...servers.map((server) => server.synced),
  ]);
}

/** Stamps a change and saves it locally and on every connected server this client may update. */
export function useSaveLimitAccountsView(
  latest: SyncedLimitAccountsView | null,
): (view: LimitAccountsView) => SyncedLimitAccountsView {
  const servers = useAtomValue(serverLimitAccountsViewsAtom);
  return (view) => {
    const synced = stampLimitAccountsView(view, latest, Date.now());
    void savePreferences({
      usageLimitAccounts: view,
      usageLimitAccountsUpdatedAt: synced.updatedAt,
    });
    for (const { environmentId } of servers) {
      if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) continue;
      void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
        environmentId,
        input: { patch: { usageLimitAccounts: synced } },
      }).catch(() => undefined);
    }
    return synced;
  };
}
