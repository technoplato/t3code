let clientBuildOverride: boolean | undefined;

/** Test-only override to exercise the client "on" branch alongside server settings. */
export const withGoldStandardClientBuildEnabled = <T>(enabled: boolean, run: () => T): T => {
  const previous = clientBuildOverride;
  clientBuildOverride = enabled;
  try {
    return run();
  } finally {
    clientBuildOverride = previous;
  }
};

export const readGoldStandardClientBuildEnabled = (compiledDefault: boolean): boolean =>
  clientBuildOverride ?? compiledDefault;
