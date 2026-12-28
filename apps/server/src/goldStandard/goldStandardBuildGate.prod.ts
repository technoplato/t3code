import * as Effect from "effect/Effect";

/**
 * Shipping build-gate reader: unconditionally returns the compiled build constant.
 * No test override layer, service tag, or escape hatch exists in shipping code.
 */
export const readGoldStandardBuildEnabled = (compiledDefault: boolean): Effect.Effect<boolean> =>
  Effect.succeed(compiledDefault);
