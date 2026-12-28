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

/** Single pure two-key check: requires BOTH compiled build gate AND server setting. */
export function isGoldStandardEnabledForSettings(
  settings: Pick<ServerSettings, "goldStandardEnabled"> | null | undefined,
  buildEnabled: boolean = GOLD_STANDARD_BUILD_ENABLED,
): boolean {
  return buildEnabled === true && settings?.goldStandardEnabled === true;
}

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
