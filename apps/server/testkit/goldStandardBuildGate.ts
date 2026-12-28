import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

const BUILD_GATE_BRAND = Symbol("GoldStandardBuildGate.brand");

export class GoldStandardBuildGate extends Context.Service<
  GoldStandardBuildGate,
  { readonly enabled: boolean; readonly [BUILD_GATE_BRAND]: true }
>()("t3/goldStandard/GoldStandardGate/GoldStandardBuildGate") {
  /** Test-only layer to exercise the "on" branch alongside settings.goldStandardEnabled. */
  static readonly layerTest = (enabled: boolean) =>
    Layer.succeed(GoldStandardBuildGate, { enabled, [BUILD_GATE_BRAND]: true });
}

export const readGoldStandardBuildEnabled = (compiledDefault: boolean): Effect.Effect<boolean> =>
  Effect.map(Effect.serviceOption(GoldStandardBuildGate), (gate) =>
    Option.isSome(gate) && gate.value[BUILD_GATE_BRAND] === true
      ? gate.value.enabled
      : compiledDefault,
  );
