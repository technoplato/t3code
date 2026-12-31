import type { ServerProvider } from "@t3tools/contracts/server";

import { NEARLY_SPENT_PERCENT, tightestQuotaWindow } from "./modelRouting.ts";

/** What a login's last refusal of a model showed, so the server does not restart work into it. */
export interface RoutingRefusal {
  readonly atMs: number;
  /** Refusals in a row that followed something looking like a change. */
  readonly count: number;
  /** When the provider said the limit ends; absent when it gave no time. */
  readonly blockedUntilMs?: number | undefined;
  /** The least quota a reading has shown since, and when that window resets. */
  readonly remainingPercent?: number | undefined;
  readonly windowResetsAtMs?: number | undefined;
  /** The login finished a turn since the refusal. */
  readonly served?: boolean | undefined;
}

type QuotaProvider = Pick<ServerProvider, "driver" | "auth" | "usageLimits"> | undefined;

const MINUTE_MS = 60_000;
/** Waits between refusals in a row; the first three match a refused continuation's retries. */
const REFUSAL_BACKOFF_MS = [2, 5, 15, 60, 240].map((minutes) => minutes * MINUTE_MS);
/** After this many in a row the meter is not believed, only the reset. */
const MAX_REFUSALS_LIFTED_BY_READING = 3;
/** Less than this is the meter moving, not new quota. */
const CLEARLY_MORE_PERCENT = 5;
/** One failed run is reported by more than one service. */
const SAME_REFUSAL_MS = 5_000;
const FORGET_REFUSAL_MS = 24 * 60 * MINUTE_MS;

const backoffMs = (step: number) =>
  step < 0 ? 0 : REFUSAL_BACKOFF_MS[Math.min(step, REFUSAL_BACKOFF_MS.length - 1)]!;

/** Until when server restarts stay off the login for this model, or null when they may try it. */
export function refusalHeldUntilMs(
  refusal: RoutingRefusal,
  provider: QuotaProvider,
  model: string | null,
  nowMs: number,
): number | null {
  const dated = refusal.blockedUntilMs !== undefined;
  // The wait ends with the quota window. The provider's date can be wrong, so it only stands in.
  const quietUntilMs = Math.min(
    refusal.atMs + backoffMs(refusal.count - (dated ? 2 : 1)),
    refusal.windowResetsAtMs ?? refusal.blockedUntilMs ?? Number.POSITIVE_INFINITY,
  );
  const current = tightestQuotaWindow(provider, model, nowMs)?.remainingPercent;
  const meterCounts = refusal.count <= MAX_REFUSALS_LIFTED_BY_READING;
  const refilled =
    meterCounts &&
    refusal.remainingPercent !== undefined &&
    current !== undefined &&
    current > NEARLY_SPENT_PERCENT &&
    current >= refusal.remainingPercent + CLEARLY_MORE_PERCENT;
  const endsAtMs =
    refusal.served || refilled || refusal.blockedUntilMs === undefined
      ? refusal.atMs
      : Math.min(
          refusal.blockedUntilMs,
          (meterCounts ? refusal.windowResetsAtMs : undefined) ?? Number.POSITIVE_INFINITY,
        );
  const heldUntilMs = Math.max(endsAtMs, quietUntilMs);
  return heldUntilMs > nowMs ? heldUntilMs : null;
}

/** Keeps the lowest reading since the refusal: the one at the refusal may have been out of date. */
export function refusalWithReading(
  refusal: RoutingRefusal,
  provider: QuotaProvider,
  model: string | null,
  nowMs: number,
): RoutingRefusal {
  const tightest = tightestQuotaWindow(provider, model, nowMs);
  if (tightest === null) return refusal;
  if (
    refusal.remainingPercent !== undefined &&
    tightest.remainingPercent >= refusal.remainingPercent
  ) {
    return refusal;
  }
  const { windowResetsAtMs: _previous, ...rest } = refusal;
  return {
    ...rest,
    remainingPercent: tightest.remainingPercent,
    ...(tightest.resetsAtMs !== null && tightest.resetsAtMs > nowMs
      ? { windowResetsAtMs: tightest.resetsAtMs }
      : {}),
  };
}

export function nextRefusal(input: {
  readonly previous: RoutingRefusal | undefined;
  readonly provider: QuotaProvider;
  readonly model: string | null;
  readonly blockedUntilMs: number | undefined;
  readonly nowMs: number;
}): RoutingRefusal {
  const { previous, provider, model, blockedUntilMs, nowMs } = input;
  // Threads already running when the login refused one of them are part of that same refusal.
  const repeats =
    previous !== undefined &&
    nowMs - previous.atMs >= SAME_REFUSAL_MS &&
    refusalHeldUntilMs(previous, provider, model, nowMs) === null;
  return refusalWithReading(
    {
      atMs: nowMs,
      count: (previous?.count ?? 1) + (repeats ? 1 : 0),
      ...(blockedUntilMs === undefined ? {} : { blockedUntilMs }),
    },
    provider,
    model,
    nowMs,
  );
}

/** A finished turn lifts the block, but one soon after a refusal does not erase the history. */
export const refusalAfterServing = (
  refusal: RoutingRefusal,
  nowMs: number,
): RoutingRefusal | undefined =>
  nowMs - refusal.atMs >= backoffMs(refusal.count) ? undefined : { ...refusal, served: true };

export const isForgottenRefusal = (refusal: RoutingRefusal, nowMs: number): boolean =>
  nowMs - Math.max(refusal.atMs, refusal.blockedUntilMs ?? 0) >= FORGET_REFUSAL_MS;
