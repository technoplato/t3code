import { useAtomValue } from "@effect/atom-react";
import {
  latestLimitAccountsView,
  stampLimitAccountsView,
} from "@t3tools/client-runtime/state/usage-limit-accounts";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { LimitAccountsView, SyncedLimitAccountsView } from "@t3tools/contracts/settings";
import * as Atom from "effect/reactivity/Atom";

import { environmentSummaries } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import type { UsagePagePreferences } from "./usagePagePreferences";

const serverLimitAccountsViewsAtom = Atom.make((get) =>
  get(environmentSummaries.connectedEnvironmentIdsAtom).map((environmentId) => ({
    environmentId,
    synced: get(serverEnvironment.settingsValueAtom(environmentId))?.usageLimitAccounts ?? null,
  })),
).pipe(Atom.withLabel("usage-limit-accounts-server-views"));

export function localLimitAccountsView(
  preferences: UsagePagePreferences,
): SyncedLimitAccountsView | null {
  return preferences.limitAccounts
    ? { view: preferences.limitAccounts, updatedAt: preferences.limitAccountsUpdatedAt ?? 0 }
    : null;
}

/** The Limits arrangement to show: the newest of this browser's and the connected servers'. */
export function useLatestLimitAccountsView(
  local: SyncedLimitAccountsView | null,
): SyncedLimitAccountsView | null {
  const servers = useAtomValue(serverLimitAccountsViewsAtom);
  return latestLimitAccountsView([local, ...servers.map((server) => server.synced)]);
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
