import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

/**
 * Compiled build-time gate for Gold Standard mode.
 * Stays false until Gold Standard passes independent review and a reviewed rollout.
 */
export const GOLD_STANDARD_BUILD_ENABLED = false;

export class GoldStandardBuildGate extends Context.Service<
  GoldStandardBuildGate,
  { readonly enabled: boolean }
>()("t3/goldStandard/GoldStandardGate/GoldStandardBuildGate") {
  /** Test-only layer to exercise the "on" branch alongside settings.goldStandardEnabled. */
  static readonly layerTest = (enabled: boolean) =>
    Layer.succeed(GoldStandardBuildGate, { enabled });
}

/** Reads the compiled build gate (overridable only via GoldStandardBuildGate.layerTest). */
export const isGoldStandardBuildEnabled: Effect.Effect<boolean> = Effect.map(
  Effect.serviceOption(GoldStandardBuildGate),
  (gate) => (Option.isSome(gate) ? gate.value.enabled : GOLD_STANDARD_BUILD_ENABLED),
);

/** Module-private two-key check so callers outside this file cannot pass a buildEnabled override. */
function isGoldStandardEnabledForSettings(
  settings: Pick<ServerSettings, "goldStandardEnabled"> | null | undefined,
  buildEnabled: boolean,
): boolean {
  return buildEnabled === true && settings?.goldStandardEnabled === true;
}

/**
 * Builds a settings clamper bound to the compiled build gate (no caller-supplied boolean).
 * While the build gate is false, clamps `goldStandardEnabled` to false unconditionally.
 */
export const makeGoldStandardSettingsClamper: Effect.Effect<
  <T extends Pick<ServerSettings, "goldStandardEnabled">>(settings: T) => T
> = Effect.map(
  isGoldStandardBuildEnabled,
  (buildEnabled) =>
    <T extends Pick<ServerSettings, "goldStandardEnabled">>(settings: T): T => ({
      ...settings,
      goldStandardEnabled: isGoldStandardEnabledForSettings(settings, buildEnabled),
    }),
);

/** Clamps a single settings value against the compiled build gate (no caller-supplied boolean). */
export const clampGoldStandardSettings = <T extends Pick<ServerSettings, "goldStandardEnabled">>(
  settings: T,
): Effect.Effect<T> =>
  Effect.map(isGoldStandardBuildEnabled, (buildEnabled) => ({
    ...settings,
    goldStandardEnabled: isGoldStandardEnabledForSettings(settings, buildEnabled),
  }));

/**
 * Single server-side two-key gate bound inside a service or layer constructor.
 * While the compiled build gate is false, returns false unconditionally and ignores settings.
 */
export const makeGoldStandardGate = <E>(
  settingsService: Option.Option<{
    readonly getSettings: Effect.Effect<Pick<ServerSettings, "goldStandardEnabled">, E>;
  }>,
): Effect.Effect<Effect.Effect<boolean>> =>
  Effect.map(isGoldStandardBuildEnabled, (buildEnabled) => {
    if (!buildEnabled) return Effect.succeed(false);
    if (Option.isNone(settingsService)) return Effect.succeed(false);
    return settingsService.value.getSettings.pipe(
      Effect.map((settings) => isGoldStandardEnabledForSettings(settings, buildEnabled)),
      Effect.orElseSucceed(() => false),
    );
  });

// Thread events that copy `OrchestrationV2AppThread` without being mode-setting or creation
// gates (those stay explicitly gated so their own tests catch regressions directly).
const NON_MODE_THREAD_COPY_EVENT_TYPES = new Set<string>([
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
  "thread.settled",
  "thread.unsettled",
  "thread.snoozed",
  "thread.unsnoozed",
  "thread.pinned",
  "thread.auto-settle-set",
  "thread.unpinned",
  "thread.pin-reordered",
  "thread.active-reordered",
  "thread.tags-updated",
  "thread.tool-overrides-updated",
  "thread.visited",
  "thread.marked-unread",
  "thread.metadata-updated",
  "thread.pull-request-synced",
  "thread.issue-synced",
  "thread.runtime-mode-updated",
  "thread.model-selection-updated",
  "thread.provider-switched",
  "thread.guest-share-updated",
]);

/**
 * Ensures non-mode thread mutations, legacy metadata repairs, and native-history imports
 * never rewrite a preexisting `"gold-standard"` interactionMode back to storage while off.
 */
export function sanitizeNonModeThreadEventForGoldStandard<E extends OrchestrationV2DomainEvent>(
  event: E,
  goldStandardEnabled: boolean,
): E {
  if (goldStandardEnabled || !NON_MODE_THREAD_COPY_EVENT_TYPES.has(event.type)) {
    return event;
  }
  const payload = event.payload as { readonly interactionMode?: unknown };
  if (payload.interactionMode !== "gold-standard") {
    return event;
  }
  return {
    ...event,
    payload: {
      ...payload,
      interactionMode: "default" as const,
    },
  } as E;
}
