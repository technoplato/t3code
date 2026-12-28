/**
 * Shipping client build-gate reader: unconditionally returns the compiled constant.
 * No test override hook exists in shipping web, desktop, mobile, or mobile-nitro bundles.
 */
export const readGoldStandardClientBuildEnabled = (compiledDefault: boolean): boolean =>
  compiledDefault;
