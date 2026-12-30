import type {
  ProviderConsumeResetCreditInput,
  ProviderQuotaLine,
  ProviderQuotaWindow,
  ServerProviderResetCredits,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import { mSource, msg, plural, part, type Msg } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  collectExternalUsageLinks as collectExternalUsageLinksWith,
  collectLimitNotices as collectLimitNoticesWith,
  cursorUsageWindowDetails as cursorUsageWindowDetailsBase,
  type LimitPool,
  type LimitPresentations,
  limitsNotice as limitsNoticeWith,
  type ResetCreditChoice,
  resetCountdown,
} from "./usageLimits.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const CURSOR_USAGE_WINDOW_COPY: Readonly<
  Record<string, { readonly label: string | Msg; readonly description: string }>
> = {
  totalPercentUsed: {
    label: msg({ context: "usage limit covering the whole plan" })`Overall`,
    description: msg("All usage on your plan this billing cycle."),
  },
  autoPercentUsed: {
    label: msg("Cursor Models"),
    description: msg("Grok, Composer, and Auto use this allowance."),
  },
  apiPercentUsed: {
    label: msg("Other Models"),
    description: msg("Usage allowance for third-party models such as Claude, GPT, and Gemini."),
  },
};

/** @public */
export function cursorUsageWindowDetails(id: string, pool: LimitPool, resolve: M = mSource) {
  const details = cursorUsageWindowDetailsBase(id, pool);
  const copy = CURSOR_USAGE_WINDOW_COPY[id];
  if (!details || !copy) return details;
  return {
    ...details,
    label: details.label === null ? null : resolve(copy.label),
    description: details.description === undefined ? undefined : resolve(copy.description),
  };
}

/** @public */
export function collectExternalUsageLinks(presentations: LimitPresentations, resolve: M = mSource) {
  return collectExternalUsageLinksWith(presentations, (provider, environment) =>
    resolve(msg`${{ provider }} on ${{ environment }}`),
  );
}

const limitNoticeCopy = (resolve: M) => ({
  needsUsageAccess: () => resolve(msg("Allow usage access to show this agent's limits.")),
  unsupported: () => resolve(msg("This account has no subscription limits.")),
  probeFailed: () => resolve(msg("Could not read limits.")),
  noLimitsReported: () => resolve(msg("No limits reported.")),
  unreadProviders: (source: string, providers: string) =>
    resolve(msg`${{ source }}: No Codex, Claude, or Grok accounts. Skipped ${{ providers }}.`),
  noAccountsReported: (source: string) => resolve(msg`${{ source }}: No accounts reported.`),
});

/** @public */
export function limitsNotice(
  limits: ServerProviderUsageLimits,
  resolve: M = mSource,
): string | null {
  return limitsNoticeWith(limits, limitNoticeCopy(resolve));
}

/** @public */
export function collectLimitNotices(
  presentations: LimitPresentations,
  resolve: M = mSource,
): readonly string[] {
  return collectLimitNoticesWith(presentations, limitNoticeCopy(resolve));
}

/** @public */
export function formatDuration(ms: number, resolve: M = mSource): string {
  const remaining = Math.max(0, ms);
  const days = Math.floor(remaining / DAY);
  const hours = Math.floor((remaining % DAY) / HOUR);
  const minutes = Math.floor((remaining % HOUR) / MINUTE);
  if (days > 0) return resolve(msg`${{ days }}d ${{ hours }}h`);
  if (hours > 0) return resolve(msg`${{ hours }}h ${{ minutes }}m`);
  // Time still left under a minute counts as a minute, so a countdown never reads "0m" early.
  return resolve(msg`${{ minutes: remaining > 0 ? Math.max(1, minutes) : 0 }}m`);
}

/** @public */
export function resetCreditChoices(
  credits: ServerProviderResetCredits,
  input: ProviderConsumeResetCreditInput,
  now: number,
  compact = false,
  resolve: M = mSource,
): ReadonlyArray<ResetCreditChoice> {
  const expiresIn = (at: string | undefined) =>
    at ? formatDuration(Date.parse(at) - now, resolve) : null;
  if (credits.options && "instanceId" in input) {
    return credits.options.map((option) => {
      const expires = expiresIn(option.expiresAt);
      const values = { label: option.label, count: option.availableCount };
      return {
        key: option.creditId,
        summary: expires
          ? resolve(
              msg`${{ label: values.label }} · ${{ count: values.count }} left · expires in ${{ expires }}`,
            )
          : resolve(msg`${{ label: values.label }} · ${{ count: values.count }} left`),
        actionLabel: resolve(msg({ context: "button that redeems a reset credit" })`Use`),
        confirmDescription: resolve(
          msg`${{ label: option.label }}: ${{ description: option.description }} This cannot be undone.`,
        ),
        availableCount: option.availableCount,
        input: { ...input, creditId: option.creditId },
      };
    });
  }
  const count = credits.availableCount;
  const expires = expiresIn(credits.nextExpiresAt);
  return [
    {
      key: "next",
      summary:
        count === 0
          ? resolve(msg("No reset credits banked"))
          : compact
            ? expires
              ? resolve(msg`${{ count }} banked · expires in ${{ expires }}`)
              : resolve(msg`${{ count }} banked`)
            : expires
              ? resolve(
                  msg`${plural(
                    { count },
                    {
                      one: part`${{ count }} reset credit banked · next expires in ${{ expires }}`,
                      other: part`${{ count }} reset credits banked · next expires in ${{ expires }}`,
                    },
                  )}`,
                )
              : resolve(
                  msg`${plural(
                    { count },
                    {
                      one: part`${{ count }} reset credit banked`,
                      other: part`${{ count }} reset credits banked`,
                    },
                  )}`,
                ),
      actionLabel: resolve(msg("Use reset")),
      confirmDescription: resolve(
        msg(
          "This redeems one credit on your account and clears the current rate-limit windows. It cannot be undone.",
        ),
      ),
      availableCount: count,
      input,
    },
  ];
}

/**
 * `full` reads "resets in 2h 5m", `in` reads "in 2h 5m", `refill` reads "↻ 2h 5m".
 * @public
 */
export function formatResetsIn(
  window: ServerProviderUsageWindow,
  now: number,
  resolve: M = mSource,
  style: "full" | "in" | "refill" = "full",
): string | null {
  const countdown = resetCountdown(window, now);
  if (countdown === null) return null;
  if (countdown.kind === "now") return resolve(msg("resets now"));
  if (countdown.kind === "momentarily") return resolve(msg("Resets momentarily"));
  const duration = formatDuration(countdown.ms, resolve);
  if (style === "in") {
    return resolve(msg({ context: "time until a usage window resets" })`in ${{ duration }}`);
  }
  if (style === "refill") return resolve(msg`↻ ${{ duration }}`);
  return resolve(msg`resets in ${{ duration }}`);
}

export interface QuotaLineCopy {
  /** Fits a picker row: "14% left", "Limit reached", or a dash when unknown. */
  readonly short: string;
  /** The whole line for a tooltip or a screen reader. */
  readonly full: string;
}

/** What a picker says for a login's or a model's quota line. */
export function formatQuotaLine(
  line: ProviderQuotaLine,
  now: number,
  resolve: M = mSource,
): QuotaLineCopy {
  if (line._tag === "Unknown") {
    const full =
      line.reason === "customEndpoint"
        ? resolve(msg("Turns go through a custom endpoint, so this login's quota does not apply."))
        : line.reason === "unsupported"
          ? resolve(msg("This login does not report usage limits."))
          : line.reason === "probeFailed"
            ? line.message
              ? resolve(msg`Usage limits could not be read: ${{ message: line.message }}`)
              : resolve(msg("Usage limits could not be read."))
            : resolve(msg("No usage limits reported yet."));
    return { short: "–", full };
  }
  const { window } = line;
  const resetsAt = window.resetsAt === null ? Number.NaN : Date.parse(window.resetsAt);
  const resets = Number.isFinite(resetsAt)
    ? resetsAt - now < MINUTE
      ? resolve(msg("resets now"))
      : resolve(msg`resets in ${{ duration: formatDuration(resetsAt - now, resolve) }}`)
    : null;
  const short =
    line._tag === "Remaining"
      ? resolve(msg`${{ remaining: line.remainingPercent }}% left`)
      : resolve(msg({ context: "a usage limit is fully spent" })`Limit reached`);
  const age = line.stale
    ? resolve(
        msg({ context: "how old a usage reading is" })`as of ${{
          age: formatDuration(now - Date.parse(window.measuredAt), resolve),
        }} ago`,
      )
    : null;
  return {
    short,
    full: [`${window.label}: ${short}`, resets, age].filter((part) => part !== null).join(" · "),
  };
}

/** One rounded unit, e.g. "59m", "3h" or "2d". */
export function formatCompactResetDelta(deltaMs: number): string | null {
  if (!Number.isFinite(deltaMs) || deltaMs <= 0) return null;
  const totalMinutes = Math.max(1, Math.round(deltaMs / MINUTE));
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const totalHours = Math.round(totalMinutes / 60);
  if (totalHours < 48) return `${totalHours}h`;
  return `${Math.round(totalHours / 24)}d`;
}

/** What a picker says for a model or a group no pooled account can serve right now. */
export function formatPoolLimit(
  limit: { readonly nextAvailableAtMs: number | null; readonly weeklyPercentLeft: number | null },
  now: number,
  resolve: M = mSource,
): QuotaLineCopy {
  const time =
    limit.nextAvailableAtMs === null
      ? null
      : formatCompactResetDelta(limit.nextAvailableAtMs - now);
  const full = time
    ? resolve(msg`All pooled accounts are exhausted. Next reset in ${{ time }}.`)
    : resolve(msg("All pooled accounts for this model are currently exhausted."));
  return {
    short: time ? resolve(msg`Reset ${{ time }}`) : resolve(msg("Spent")),
    full:
      limit.weeklyPercentLeft === null
        ? full
        : `${full} ${resolve(msg`${{ percent: limit.weeklyPercentLeft }}% of the weekly limit is left.`)}`,
  };
}

/** Compact reset countdown for model picker headers, e.g. "↻ 1d 4h" or "↻ now". */
export function formatQuotaResetShort(
  window: Pick<ProviderQuotaWindow, "resetsAt"> | null,
  now: number,
  resolve: M = mSource,
): string | null {
  if (!window?.resetsAt) return null;
  const resetsAt = Date.parse(window.resetsAt);
  if (!Number.isFinite(resetsAt)) return null;
  const remaining = resetsAt - now;
  if (remaining <= 0) return null;
  if (remaining < MINUTE) return resolve(msg`↻ now`);
  return resolve(msg`↻ ${{ duration: formatDuration(remaining, resolve) }}`);
}

/** Full reset copy for tooltips and screen readers, e.g. "weekly resets in 1d 4h". */
export function formatWeeklyResetFull(
  window: Pick<ProviderQuotaWindow, "resetsAt" | "kind"> | null,
  now: number,
  resolve: M = mSource,
): string | null {
  if (!window?.resetsAt) return null;
  const resetsAt = Date.parse(window.resetsAt);
  if (!Number.isFinite(resetsAt)) return null;
  const remaining = resetsAt - now;
  if (remaining <= 0) return null;
  if (window.kind === "weekly") {
    return remaining < MINUTE
      ? resolve(msg("weekly resets now"))
      : resolve(msg`weekly resets in ${{ duration: formatDuration(remaining, resolve) }}`);
  }
  return remaining < MINUTE
    ? resolve(msg("resets now"))
    : resolve(msg`resets in ${{ duration: formatDuration(remaining, resolve) }}`);
}
