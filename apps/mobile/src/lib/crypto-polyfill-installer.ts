export interface MobileCryptoPolyfillSource {
  readonly getRandomValues: <T extends ArrayBufferView>(typedArray: T) => T;
  readonly randomUUID?: (() => string) | undefined;
}

function fillRandomValues<T extends ArrayBufferView | null>(
  source: MobileCryptoPolyfillSource,
  array: T,
): T {
  if (array === null) return array;
  if (array instanceof DataView) {
    source.getRandomValues(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
    return array;
  }
  source.getRandomValues(array);
  return array;
}

export function installMobileCryptoPolyfill(
  target: { crypto?: unknown },
  source: MobileCryptoPolyfillSource,
): void {
  const existing = target.crypto as
    | { getRandomValues?: unknown; randomUUID?: unknown }
    | null
    | undefined;
  if (typeof existing?.getRandomValues === "function") {
    return;
  }

  const getRandomValues = <T extends ArrayBufferView | null>(array: T): T =>
    fillRandomValues(source, array);

  if (existing !== undefined && existing !== null && typeof existing === "object") {
    existing.getRandomValues = getRandomValues;
    if (typeof existing.randomUUID !== "function" && typeof source.randomUUID === "function") {
      existing.randomUUID = () => source.randomUUID!();
    }
    return;
  }

  // Hermes can declare `crypto` as a non-configurable global holding `undefined`, so assign it.
  target.crypto = {
    getRandomValues,
    ...(typeof source.randomUUID === "function" ? { randomUUID: () => source.randomUUID!() } : {}),
  };
  if (
    typeof (target.crypto as { readonly getRandomValues?: unknown } | undefined)
      ?.getRandomValues !== "function"
  ) {
    throw new Error("Could not install globalThis.crypto.getRandomValues");
  }
}
