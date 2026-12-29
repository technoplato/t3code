import { useAtomValue } from "@effect/atom-react";
import {
  latestLimitAccountsView,
  stampLimitAccountsView,
} from "@t3tools/client-runtime/state/usage-limit-accounts";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { LimitAccountsView, SyncedLimitAccountsView } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { mobilePreferencesAtom } from "../../state/preferences";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

const serverLimitAccountsViewsAtom = Atom.make((get) =>
  get(connectedEnvironmentIdsAtom).map((environmentId) => ({
    environmentId,
    synced: get(serverEnvironment.settingsValueAtom(environmentId))?.usageLimitAccounts ?? null,
  })),
).pipe(Atom.withLabel("usage-limit-accounts-server-views"));

/** The Limits arrangement to show: the newest of this device's and the connected servers'. */
export function useLatestLimitAccountsView(
  unsaved: SyncedLimitAccountsView | null = null,
): SyncedLimitAccountsView | null {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const servers = useAtomValue(serverLimitAccountsViewsAtom);
  const saved = AsyncResult.isSuccess(preferences) ? preferences.value : null;
  return latestLimitAccountsView([
    unsaved,
    saved?.usageLimitAccounts
      ? { view: saved.usageLimitAccounts, updatedAt: saved.usageLimitAccountsUpdatedAt ?? 0 }
      : null,
    ...servers.map((server) => server.synced),
  ]);
}

/** Stamps a change and saves it on every connected server this client may change settings on. */
export function useSaveLimitAccountsView(
  latest: SyncedLimitAccountsView | null,
): (view: LimitAccountsView) => SyncedLimitAccountsView {
  const servers = useAtomValue(serverLimitAccountsViewsAtom);
  const persist = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  return (view) => {
    const synced = stampLimitAccountsView(view, latest, Date.now());
    for (const { environmentId } of servers) {
      if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) continue;
      void persist({ environmentId, input: { patch: { usageLimitAccounts: synced } } });
    }
    return synced;
  };
}
