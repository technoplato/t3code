import type {
  ProviderQuota,
  ProviderQuotaLine,
  ProviderQuotaModelGroup,
  ProviderQuotaWindow,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  antigravityWindowLimitsModel,
  normalizeUsageWindowAt,
  wholePercentLeft,
} from "@t3tools/shared/usageLimits";

export type { ProviderQuota, ProviderQuotaLine } from "@t3tools/contracts/providerUsageLimits";

/** Providers refresh limits every 5 minutes by default; three missed refreshes mark a reading stale. */
export const QUOTA_STALE_AFTER_MS = 15 * 60_000;

export type QuotaProvider = Pick<ServerProvider, "driver" | "usageLimits"> & {
  readonly auth: Pick<ServerProvider["auth"], "endpoint">;
  /** Scoped windows are resolved to the models the login offers. */
  readonly models: ReadonlyArray<Pick<ServerProvider["models"][number], "slug">>;
};

const CLAUDE_SCOPED_WINDOW_PREFIX = "seven_day_";
const scopeToken = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_");

/** Whether a provider's usage window meters the given model. */
function usageWindowMetersModel(
  provider: QuotaProvider,
  window: ServerProviderUsageWindow,
  model: string,
): boolean {
  if (window.modelIds !== undefined && !window.modelIds.includes(model)) return false;
  if (window.providerIds !== undefined && !window.providerIds.includes(model.split("/")[0] ?? "")) {
    return false;
  }
  switch (provider.driver) {
    case "claudeAgent":
      // A model-scoped weekly allowance, such as "seven_day_fable", meters only its own model.
      return (
        !window.id.startsWith(CLAUDE_SCOPED_WINDOW_PREFIX) ||
        scopeToken(model).includes(window.id.slice(CLAUDE_SCOPED_WINDOW_PREFIX.length))
      );
    case "antigravity":
      return antigravityWindowLimitsModel(window, model, provider.usageLimits?.windows);
    case "opencode":
      return !window.id.startsWith("go_") || model.startsWith("opencode-go/");
    default:
      return true;
  }
}

/** A monthly money cap: paid usage past a plan, or the only meter of a credit-billed login. */
const isCreditWindow = (provider: QuotaProvider, id: string) =>
  (provider.driver === "claudeAgent" && id === "monthly_spend") ||
  (provider.driver === "codex" && id === "individual");

function quotaWindow(window: ServerProviderUsageWindow, measuredAt: string): ProviderQuotaWindow {
  return {
    id: window.id,
    kind: window.kind,
    label: window.label,
    usedFraction: Math.max(0, Math.min(100, window.usedPercent)) / 100,
    resetsAt: window.resetsAt ?? null,
    measuredAt,
  };
}

const isNonEmpty = <A>(items: ReadonlyArray<A>): items is readonly [A, ...A[]] => items.length > 0;

/** Sorts a login's usage reading into the shape its provider meters by. */
export function providerQuota(provider: QuotaProvider | undefined, now?: number): ProviderQuota {
  const limits = provider?.usageLimits;
  if (!provider || !limits) return { _tag: "Unavailable", reason: "notReported", message: null };
  if (limits.unavailable) {
    return {
      _tag: "Unavailable",
      reason: limits.unavailable.reason,
      message: limits.unavailable.message ?? null,
    };
  }
  if (provider.auth.endpoint !== undefined) {
    return { _tag: "Unavailable", reason: "customEndpoint", message: null };
  }
  const models = provider.models.map((model) => model.slug);
  const shared: Array<ProviderQuotaWindow> = [];
  const modelScoped = new Map<string, ProviderQuotaModelGroup>();
  let overage: ProviderQuotaWindow | null = null;
  for (const rawUsage of limits.windows) {
    const usage = now === undefined ? rawUsage : normalizeUsageWindowAt(rawUsage, now);
    const window = quotaWindow(usage, limits.checkedAt);
    if (isCreditWindow(provider, usage.id)) {
      overage = window;
      continue;
    }
    // An empty id finds the windows that name their models, whatever the login lists.
    const metersEvery =
      usageWindowMetersModel(provider, usage, "") &&
      models.every((model) => usageWindowMetersModel(provider, usage, model));
    if (metersEvery) {
      shared.push(window);
      continue;
    }
    const metered = models.filter((model) => usageWindowMetersModel(provider, usage, model));
    // A window for models the login does not offer says nothing about what can be picked.
    if (!isNonEmpty(metered)) continue;
    const key = metered.join("\n");
    const group = modelScoped.get(key);
    modelScoped.set(key, {
      models: metered,
      windows: group ? [...group.windows, window] : [window],
    });
  }
  const groups = [...modelScoped.values()];
  if (isNonEmpty(shared)) return { _tag: "Plan", shared, modelScoped: groups, overage };
  if (isNonEmpty(groups)) return { _tag: "ModelGroups", groups };
  if (overage) return { _tag: "CreditCap", cap: overage };
  return { _tag: "Unavailable", reason: "notReported", message: null };
}

const resetMillis = (window: ProviderQuotaWindow) => {
  if (window.resetsAt === null) return null;
  const at = Date.parse(window.resetsAt);
  return Number.isFinite(at) ? at : null;
};

function earliestFutureResetWindow(
  windows: ReadonlyArray<ProviderQuotaWindow>,
  now: number,
): ProviderQuotaWindow | null {
  let best: ProviderQuotaWindow | null = null;
  let bestAt = Number.POSITIVE_INFINITY;
  for (const window of windows) {
    const at = resetMillis(window);
    if (at === null || at <= now) continue;
    if (at < bestAt) {
      best = window;
      bestAt = at;
    }
  }
  return best;
}

/**
 * The login's soonest upcoming weekly reset window, or its soonest upcoming reset when
 * no weekly window reports one. Prefers shared plan-wide weekly windows over model-scoped ones.
 */
export function weeklyResetWindow(quota: ProviderQuota, now: number): ProviderQuotaWindow | null {
  switch (quota._tag) {
    case "Unavailable":
      return null;
    case "CreditCap":
      return earliestFutureResetWindow([quota.cap], now);
    case "Plan": {
      const sharedWeekly = earliestFutureResetWindow(
        quota.shared.filter((window) => window.kind === "weekly"),
        now,
      );
      if (sharedWeekly !== null) return sharedWeekly;
      const scopedWindows = quota.modelScoped.flatMap((group) => group.windows);
      const scopedWeekly = earliestFutureResetWindow(
        scopedWindows.filter((window) => window.kind === "weekly"),
        now,
      );
      if (scopedWeekly !== null) return scopedWeekly;
      return earliestFutureResetWindow([...quota.shared, ...scopedWindows], now);
    }
    case "ModelGroups": {
      const allWindows = quota.groups.flatMap((group) => group.windows);
      const weekly = earliestFutureResetWindow(
        allWindows.filter((window) => window.kind === "weekly"),
        now,
      );
      return weekly ?? earliestFutureResetWindow(allWindows, now);
    }
  }
}

/** Epoch ms of the login's soonest upcoming weekly reset, or null if none is known. */
export function weeklyResetMillis(quota: ProviderQuota, now: number): number | null {
  const window = weeklyResetWindow(quota, now);
  return window === null ? null : resetMillis(window);
}

/** Equally spent windows keep the later reset: the login stays this low until then. */
const laterReset = (left: ProviderQuotaWindow, right: ProviderQuotaWindow) =>
  (resetMillis(left) ?? Number.POSITIVE_INFINITY) >=
  (resetMillis(right) ?? Number.POSITIVE_INFINITY)
    ? left
    : right;

type NonEmpty<A> = readonly [A, ...A[]];
type MeteredLine = Exclude<ProviderQuotaLine, { _tag: "Unknown" }>;

/** The line for a set of windows that all bind: the tightest, or spent if any one is. */
function tightestLine(windows: NonEmpty<ProviderQuotaWindow>, now: number): MeteredLine {
  const readings = windows.map((read) => {
    // A window whose reset has passed is full again, whatever the last reading said.
    const normalized = normalizeUsageWindowAt(
      {
        usedPercent: read.usedFraction * 100,
        ...(read.resetsAt === null ? {} : { resetsAt: read.resetsAt }),
      },
      now,
    );
    const window =
      normalized.resetsAt === undefined && read.resetsAt !== null
        ? { ...read, usedFraction: 0, resetsAt: null }
        : read;
    return { window, remainingPercent: wholePercentLeft(100 - window.usedFraction * 100) };
  });
  const stale = (window: ProviderQuotaWindow) =>
    now - Date.parse(window.measuredAt) > QUOTA_STALE_AFTER_MS;
  const spent = readings.filter((reading) => reading.remainingPercent <= 0);
  if (isNonEmpty(spent)) {
    const window = spent.map((reading) => reading.window).reduce(laterReset);
    return { _tag: "Exhausted", window, stale: stale(window) };
  }
  const tightest = readings.reduce((best, reading) =>
    reading.remainingPercent < best.remainingPercent ||
    (reading.remainingPercent === best.remainingPercent &&
      laterReset(reading.window, best.window) === reading.window)
      ? reading
      : best,
  );
  return { _tag: "Remaining", ...tightest, stale: stale(tightest.window) };
}

const unknownLine = (
  quota: Extract<ProviderQuota, { _tag: "Unavailable" }>,
): ProviderQuotaLine => ({
  _tag: "Unknown",
  reason: quota.reason,
  message: quota.message,
});

const metering = (groups: ReadonlyArray<ProviderQuotaModelGroup>, model: string) =>
  groups.filter((group) => group.models.includes(model)).flatMap((group) => group.windows);

/**
 * What a picker shows for a login (`model` null) or for one of its models: the tightest window
 * that meters it. A login whose groups each meter some models is spent only when every group is;
 * otherwise it shows its tightest group that still has quota.
 */
export function quotaLineFor(
  quota: ProviderQuota,
  model: string | null,
  now: number,
): ProviderQuotaLine {
  switch (quota._tag) {
    case "Unavailable":
      return unknownLine(quota);
    case "CreditCap":
      return tightestLine([quota.cap], now);
    case "Plan":
      return tightestLine(
        model === null ? quota.shared : [...quota.shared, ...metering(quota.modelScoped, model)],
        now,
      );
    case "ModelGroups": {
      if (model !== null) {
        const windows = metering(quota.groups, model);
        if (isNonEmpty(windows)) return tightestLine(windows, now);
        return { _tag: "Unknown", reason: "notReported", message: null };
      }
      const open = quota.groups
        .map((group) => tightestLine(group.windows, now))
        .filter(
          (line): line is Extract<MeteredLine, { _tag: "Remaining" }> => line._tag === "Remaining",
        );
      if (isNonEmpty(open)) {
        return open.reduce((tightest, line) =>
          line.remainingPercent < tightest.remainingPercent ? line : tightest,
        );
      }
      const [first, ...rest] = quota.groups;
      return tightestLine([...first.windows, ...rest.flatMap((group) => group.windows)], now);
    }
  }
}

/**
 * The line a model row shows: only for a model its login meters apart from the rest, such as
 * Fable's own week or each Antigravity model family. Null when the login's line already says it.
 */
export function modelQuotaLine(
  quota: ProviderQuota,
  model: string,
  now: number,
): ProviderQuotaLine | null {
  switch (quota._tag) {
    case "Plan":
      return metering(quota.modelScoped, model).length > 0 ? quotaLineFor(quota, model, now) : null;
    case "ModelGroups":
      return metering(quota.groups, model).length > 0 ? quotaLineFor(quota, model, now) : null;
    default:
      return null;
  }
}

export type QuotaTone = "remaining" | "low" | "exhausted" | "unknown";

/** How loud a picker shows a line: 10% or less left reads as low. */
export const quotaTone = (line: ProviderQuotaLine): QuotaTone =>
  line._tag === "Unknown"
    ? "unknown"
    : line._tag === "Exhausted"
      ? "exhausted"
      : line.remainingPercent <= 10
        ? "low"
        : "remaining";

/** A login's remaining quota for a model is the tightest window that meters it. */
export function providerQuotaForModel(
  provider: QuotaProvider | undefined,
  model: string,
  now: number,
): ProviderQuotaLine {
  return quotaLineFor(providerQuota(provider, now), model, now);
}

const QUOTA_RANK: Record<ProviderQuotaLine["_tag"], number> = {
  Remaining: 0,
  Unknown: 1,
  Exhausted: 2,
};

const resetOrder = (line: MeteredLine) => resetMillis(line.window) ?? Number.POSITIVE_INFINITY;

/**
 * Orders most remaining first, then the earlier reset. Logins without usage
 * data follow the ones with quota left, and spent logins come last.
 */
function compareProviderQuota(left: ProviderQuotaLine, right: ProviderQuotaLine): number {
  const rank = QUOTA_RANK[left._tag] - QUOTA_RANK[right._tag];
  if (rank !== 0) return rank;
  if (left._tag === "Remaining" && right._tag === "Remaining") {
    return right.remainingPercent - left.remainingPercent || resetOrder(left) - resetOrder(right);
  }
  if (left._tag === "Exhausted" && right._tag === "Exhausted") {
    return resetOrder(left) - resetOrder(right);
  }
  return 0;
}

/** Least remaining first, then the earlier reset. Unread logins follow, and spent ones come last. */
function compareRunningOut(left: ProviderQuotaLine, right: ProviderQuotaLine): number {
  if (left._tag === "Remaining" && right._tag === "Remaining") {
    return left.remainingPercent - right.remainingPercent || resetOrder(left) - resetOrder(right);
  }
  return compareProviderQuota(left, right);
}

/**
 * Soonest weekly reset first among usable logins so the user can exhaust soonest-replenishing
 * accounts before their weekly allowance rolls over. Unread logins follow, spent logins last.
 */
function compareSoonestWeeklyReset(
  left: { readonly quota: ProviderQuotaLine; readonly weeklyResetAt: number | null },
  right: { readonly quota: ProviderQuotaLine; readonly weeklyResetAt: number | null },
): number {
  const rank = QUOTA_RANK[left.quota._tag] - QUOTA_RANK[right.quota._tag];
  if (rank !== 0) return rank;
  const leftReset =
    left.weeklyResetAt ??
    (left.quota._tag === "Unknown" ? Number.POSITIVE_INFINITY : resetOrder(left.quota));
  const rightReset =
    right.weeklyResetAt ??
    (right.quota._tag === "Unknown" ? Number.POSITIVE_INFINITY : resetOrder(right.quota));
  if (leftReset !== rightReset) return leftReset - rightReset;
  if (left.quota._tag === "Remaining" && right.quota._tag === "Remaining") {
    return left.quota.remainingPercent - right.quota.remainingPercent;
  }
  return 0;
}

export type PickerLoginSort = "runningOut" | "soonestWeeklyReset";

/**
 * The order a picker lists logins in: providers as the user arranged them on Usage (the rest keep
 * their place after those), and each provider's logins by the chosen within-provider sort. Stable for ties.
 */
export function orderLoginsForPicker<T>(
  items: ReadonlyArray<T>,
  input: {
    readonly driverOf: (item: T) => string;
    readonly quotaOf: (item: T) => ProviderQuotaLine;
    readonly providerOrder: ReadonlyArray<string> | undefined;
    readonly sort?: PickerLoginSort;
    readonly weeklyResetOf?: (item: T) => number | null;
  },
): ReadonlyArray<T> {
  const placed = new Map((input.providerOrder ?? []).map((driver, index) => [driver, index]));
  const seen = new Map<string, number>();
  for (const item of items) {
    const driver = input.driverOf(item);
    if (!seen.has(driver)) seen.set(driver, seen.size);
  }
  const sortMode = input.sort ?? "runningOut";
  return items
    .map((item, index) => {
      const driver = input.driverOf(item);
      return {
        item,
        index,
        driver,
        quota: input.quotaOf(item),
        weeklyResetAt: input.weeklyResetOf ? input.weeklyResetOf(item) : null,
      };
    })
    .sort((left, right) => {
      if (left.driver !== right.driver) {
        const [a, b] = [placed.get(left.driver), placed.get(right.driver)];
        if (a !== undefined && b !== undefined) return a - b;
        if (a !== undefined || b !== undefined) return a === undefined ? 1 : -1;
        return seen.get(left.driver)! - seen.get(right.driver)!;
      }
      const order =
        sortMode === "soonestWeeklyReset"
          ? compareSoonestWeeklyReset(left, right)
          : compareRunningOut(left.quota, right.quota);
      return order || left.index - right.index;
    })
    .map((entry) => entry.item);
}

/** Stable: logins that compare equal keep the order they came in. */
export function sortByMostRemaining<T>(
  items: ReadonlyArray<T>,
  quotaOf: (item: T) => ProviderQuotaLine,
): ReadonlyArray<T> {
  return items
    .map((item, index) => ({ item, index, quota: quotaOf(item) }))
    .sort(
      (left, right) => compareProviderQuota(left.quota, right.quota) || left.index - right.index,
    )
    .map((entry) => entry.item);
}

/**
 * The login to switch to: the one with the most known quota left. Null when
 * none is known to have any, or when the current login is already as good.
 */
export function mostRemainingChoice<T>(
  items: ReadonlyArray<T>,
  quotaOf: (item: T) => ProviderQuotaLine,
  isCurrent: (item: T) => boolean,
): T | null {
  const best = sortByMostRemaining(items, quotaOf)[0];
  if (best === undefined || quotaOf(best)._tag !== "Remaining" || isCurrent(best)) return null;
  const current = items.find(isCurrent);
  if (current !== undefined && compareProviderQuota(quotaOf(current), quotaOf(best)) === 0) {
    return null;
  }
  return best;
}
