let clientBuildOverride: boolean | undefined;

/** Test-only override to exercise the client "on" branch alongside server settings. */
export const withGoldStandardClientBuildEnabled = <T>(enabled: boolean, run: () => T): T => {
  const previous = clientBuildOverride;
  clientBuildOverride = enabled;
  let result: T;
  try {
    result = run();
  } catch (error) {
    clientBuildOverride = previous;
    throw error;
  }
  if (
    result instanceof Promise ||
    (typeof result === "object" &&
      result !== null &&
      "then" in result &&
      typeof (result as PromiseLike<unknown>).then === "function")
  ) {
    return Promise.resolve(result).finally(() => {
      clientBuildOverride = previous;
    }) as T;
  }
  clientBuildOverride = previous;
  return result;
};

export const readGoldStandardClientBuildEnabled = (compiledDefault: boolean): boolean =>
  clientBuildOverride ?? compiledDefault;
