import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import {
  LimitAccountSort,
  LimitAccountsView,
  type SyncedLimitAccountsView,
} from "@t3tools/contracts/settings";
import {
  displayLimitWindows,
  type LimitAccount,
  type LimitPool,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";

export { LimitAccountSort, LimitAccountsView };

export const LIMIT_ACCOUNT_SORTS = LimitAccountSort.literals;

export const DEFAULT_LIMIT_ACCOUNTS_VIEW: LimitAccountsView = {
  sort: "reset",
  hideEmptySessions: false,
  hideEmptyWeeks: false,
  order: [],
};

/** The newest arrangement among this device's saved one and the connected servers', or null when none has one. */
export function latestLimitAccountsView(
  candidates: ReadonlyArray<SyncedLimitAccountsView | null | undefined>,
): SyncedLimitAccountsView | null {
  let latest: SyncedLimitAccountsView | null = null;
  for (const candidate of candidates) {
    if (candidate && (latest === null || candidate.updatedAt > latest.updatedAt))
      latest = candidate;
  }
  return latest;
}

/** Stamps a change so it outranks `latest` even when this device's clock runs behind the one that saved it. */
export function stampLimitAccountsView(
  view: LimitAccountsView,
  latest: SyncedLimitAccountsView | null,
  now: number,
): SyncedLimitAccountsView {
  return { view, updatedAt: Math.max(now, (latest?.updatedAt ?? 0) + 1) };
}

export function limitPoolWindowKey(window: Pick<LimitPoolWindow, "kind" | "id">): string {
  return `${window.kind}:${window.id}`;
}

export function hasCustomLimitLayoutOrder(view: LimitAccountsView): boolean {
  if ((view.providerOrder?.length ?? 0) > 0) return true;
  if (!view.windowOrder) return false;
  return Object.values(view.windowOrder).some((keys) => keys.length > 0);
}

export function resetLimitLayoutOrder(view: LimitAccountsView): LimitAccountsView {
  return {
    sort: view.sort,
    hideEmptySessions: view.hideEmptySessions,
    hideEmptyWeeks: view.hideEmptyWeeks,
    order: view.order,
  };
}

export function isDefaultLimitAccountsView(view: LimitAccountsView): boolean {
  return (
    view.sort === "reset" &&
    !view.hideEmptySessions &&
    !view.hideEmptyWeeks &&
    !hasCustomLimitLayoutOrder(view)
  );
}

export interface ArrangedLimitPool extends LimitPool {
  /** Accounts the filters put away, in the view's order. Revealing appends them to `accounts`. */
  readonly hidden: readonly LimitAccount[];
  readonly hiddenEmptySessions: number;
  readonly hiddenEmptyWeeks: number;
}

type Kind = "session" | "weekly";

// Pool members carry the session a spent week blocks as spent, so they are read instead of reports.
function windowsOf(pool: LimitPool, account: LimitAccount, kind: Kind) {
  const windows = pool.windows
    .filter((window) => window.kind === kind)
    .flatMap((window) =>
      window.members.filter((member) => member.account.key === account.key).map((m) => m.window),
    );
  if (kind === "session" || account.driver !== "claudeAgent") return windows;
  // Claude's model-specific weeks sit under the account's own week, which gates all of them.
  const own = windows.filter((window) => window.id === "seven_day");
  return own.length > 0 ? own : windows;
}

function resetMillis(window: ServerProviderUsageWindow): number | null {
  if (window.resetsAt === undefined) return null;
  const at = Date.parse(window.resetsAt);
  return Number.isFinite(at) ? at : null;
}

// A reset that already passed means the read is stale, not that the window is still spent.
function isSpent(window: ServerProviderUsageWindow, now: number): boolean {
  const reset = resetMillis(window);
  return window.usedPercent >= 100 && (reset === null || reset > now);
}

/** An account with no window of that kind is not empty: it has nothing to run out of. */
function isEmpty(pool: LimitPool, account: LimitAccount, kind: Kind, now: number): boolean {
  const windows = windowsOf(pool, account, kind);
  return windows.length > 0 && windows.every((window) => isSpent(window, now));
}

const missingLast = (left: number | null, right: number | null, direction: 1 | -1) =>
  left === null || right === null
    ? Number(left === null) - Number(right === null)
    : (left - right) * direction;

function sortByKeyOrder<T>(
  items: readonly T[],
  order: readonly string[] | undefined,
  keyOf: (item: T) => string,
): readonly T[] {
  if (!order || order.length === 0) return items;
  const position = new Map(order.map((key, index) => [key, index]));
  return [...items].sort((left, right) =>
    missingLast(position.get(keyOf(left)) ?? null, position.get(keyOf(right)) ?? null, 1),
  );
}

function moveKeyInOrder(
  currentKeys: readonly string[],
  savedOrder: readonly string[] | undefined,
  activeKey: string,
  overKey: string,
): readonly string[] | null {
  const from = currentKeys.indexOf(activeKey);
  const to = currentKeys.indexOf(overKey);
  if (from === -1 || to === -1 || activeKey === overKey) return null;
  const next = [...currentKeys];
  next.splice(from, 1);
  next.splice(to, 0, activeKey);
  const placed = new Set(next);
  const preserved = (savedOrder ?? []).filter((key) => !placed.has(key));
  return [...preserved, ...next];
}

function comparator(pool: LimitPool, view: LimitAccountsView) {
  const { sort } = view;
  if (sort === "reset") return null;
  if (sort === "manual") {
    const position = new Map(view.order.map((key, index) => [key, index]));
    return (left: LimitAccount, right: LimitAccount) =>
      missingLast(position.get(left.key) ?? null, position.get(right.key) ?? null, 1);
  }
  const kind: Kind = sort.startsWith("session") ? "session" : "weekly";
  const usage = new Map(
    pool.accounts.map((account) => {
      const window = windowsOf(pool, account, kind)[0];
      return [
        account.key,
        {
          left: window ? 100 - window.usedPercent : null,
          reset: window ? resetMillis(window) : null,
        },
      ];
    }),
  );
  const direction = sort.endsWith("MostLeft") ? -1 : 1;
  return (left: LimitAccount, right: LimitAccount) => {
    const a = usage.get(left.key)!;
    const b = usage.get(right.key)!;
    return (
      (sort === "weekSoonest" ? 0 : missingLast(a.left, b.left, direction)) ||
      missingLast(a.reset, b.reset, 1)
    );
  };
}

// The sort is stable, so ties and accounts a manual order has not placed keep the pool's order.
function sortedAccounts(pool: LimitPool, view: LimitAccountsView): readonly LimitAccount[] {
  const compare = comparator(pool, view);
  return compare ? [...pool.accounts].sort(compare) : pool.accounts;
}

/**
 * Applies a client's provider order, account sort, and filters to pooled limits. Totals stay
 * those of the whole pool: a filter hides an account's column and rows, not its share of quota.
 */
export function arrangeLimitPools(
  pools: readonly LimitPool[],
  view: LimitAccountsView,
  now: number,
  revealHidden = false,
): readonly ArrangedLimitPool[] {
  const orderedPools = sortByKeyOrder(pools, view.providerOrder, (pool) => pool.driver);
  return orderedPools.map((pool) => {
    const sorted = sortedAccounts(pool, view);
    const emptySessions = new Set(
      view.hideEmptySessions
        ? sorted.filter((account) => isEmpty(pool, account, "session", now))
        : [],
    );
    const emptyWeeks = new Set(
      view.hideEmptyWeeks ? sorted.filter((account) => isEmpty(pool, account, "weekly", now)) : [],
    );
    const isHidden = (account: LimitAccount) =>
      emptySessions.has(account) || emptyWeeks.has(account);
    const hidden = sorted.filter(isHidden);
    const shown = sorted.filter((account) => !isHidden(account));
    const accounts = revealHidden ? [...shown, ...hidden] : shown;
    return {
      ...pool,
      accounts,
      windows: pool.windows
        .map((window) => {
          const columns = new Map(window.columns.map((column) => [column.account.key, column]));
          return { ...window, columns: accounts.map((account) => columns.get(account.key)!) };
        })
        .filter((window) => window.columns.some((column) => column.window !== null)),
      hidden,
      hiddenEmptySessions: emptySessions.size,
      hiddenEmptyWeeks: emptyWeeks.size,
    };
  });
}

/** Applies the provider's display window selection and the user's custom card order. */
export function arrangeLimitPoolWindows(
  pool: LimitPool,
  view: LimitAccountsView,
): readonly LimitPoolWindow[] {
  const displayed = displayLimitWindows(pool);
  return sortByKeyOrder(displayed, view.windowOrder?.[pool.driver], limitPoolWindowKey);
}

/**
 * Drops `activeKey` where `overKey` sits and switches to the manual order. Every pool's current
 * order is kept, so the move is the only thing that changes on screen.
 */
export function moveLimitAccount(
  pools: readonly LimitPool[],
  view: LimitAccountsView,
  activeKey: string,
  overKey: string,
): LimitAccountsView {
  const orders = pools.map((pool) => sortedAccounts(pool, view).map((account) => account.key));
  const keys = orders.find((order) => order.includes(activeKey));
  const to = keys?.indexOf(overKey) ?? -1;
  if (!keys || to === -1 || activeKey === overKey) return view;
  keys.splice(keys.indexOf(activeKey), 1);
  keys.splice(to, 0, activeKey);
  const placed = new Set(orders.flat());
  return {
    ...view,
    sort: "manual",
    order: [...view.order.filter((key) => !placed.has(key)), ...orders.flat()],
  };
}

/** Drops `activeDriver` where `overDriver` sits, keeping unpresent providers' saved order. */
export function moveLimitProvider(
  pools: readonly LimitPool[],
  view: LimitAccountsView,
  activeDriver: string,
  overDriver: string,
): LimitAccountsView {
  const current = sortByKeyOrder(pools, view.providerOrder, (pool) => pool.driver).map(
    (pool) => pool.driver,
  );
  const nextOrder = moveKeyInOrder(current, view.providerOrder, activeDriver, overDriver);
  if (!nextOrder) return view;
  return {
    ...view,
    providerOrder: nextOrder,
  };
}

/** Drops `activeWindowKey` where `overWindowKey` sits within `pool.driver`'s cards. */
export function moveLimitWindow(
  pool: LimitPool,
  view: LimitAccountsView,
  activeWindowKey: string,
  overWindowKey: string,
): LimitAccountsView {
  const current = arrangeLimitPoolWindows(pool, view).map(limitPoolWindowKey);
  const nextOrder = moveKeyInOrder(
    current,
    view.windowOrder?.[pool.driver],
    activeWindowKey,
    overWindowKey,
  );
  if (!nextOrder) return view;
  return {
    ...view,
    windowOrder: {
      ...view.windowOrder,
      [pool.driver]: nextOrder,
    },
  };
}
