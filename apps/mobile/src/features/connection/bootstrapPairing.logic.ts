import { pairingOriginForDisplay } from "@t3tools/client-runtime/connection";

export interface BootstrapPairingOutcome {
  readonly ok: boolean;
  readonly error: string | null;
}

export interface BootstrapPairingFailure {
  /** Redacted origin (never includes `#token=…`, query params, or userinfo). */
  readonly url: string;
  readonly error: string;
}

export function redactBootstrapPairingUrl(rawUrl: string): string {
  return pairingOriginForDisplay(rawUrl) || "<invalid-url>";
}

export function parseBootstrapPairingUrls(raw: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const entry of raw) {
    const trimmed = entry.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      seen.add(trimmed);
      valid.push(trimmed);
    } catch {
      continue;
    }
  }
  return valid;
}

export interface BootstrapPairingDeps {
  readonly consumeUrls: () => ReadonlyArray<string>;
  readonly pair: (pairingUrl: string) => Promise<BootstrapPairingOutcome>;
  readonly onPaired: () => void;
  readonly onFailure?: (failure: BootstrapPairingFailure) => void;
}

export async function runBootstrapPairing(deps: BootstrapPairingDeps): Promise<{
  readonly attempted: number;
  readonly paired: number;
  readonly failures: ReadonlyArray<BootstrapPairingFailure>;
}> {
  const urls = parseBootstrapPairingUrls(deps.consumeUrls());
  if (urls.length === 0) {
    return { attempted: 0, paired: 0, failures: [] };
  }

  let paired = 0;
  const failures: BootstrapPairingFailure[] = [];
  for (const url of urls) {
    try {
      const outcome = await deps.pair(url);
      if (outcome.ok) {
        paired += 1;
      } else {
        const failure: BootstrapPairingFailure = {
          url: redactBootstrapPairingUrl(url),
          // oxlint-disable-next-line t3code/no-untranslated-copy -- console diagnostic fallback
          error: outcome.error ?? "Pairing failed.",
        };
        failures.push(failure);
        deps.onFailure?.(failure);
      }
    } catch (cause) {
      const failure: BootstrapPairingFailure = {
        url: redactBootstrapPairingUrl(url),
        error: cause instanceof Error ? cause.message : String(cause),
      };
      failures.push(failure);
      deps.onFailure?.(failure);
    }
  }

  if (paired > 0) {
    deps.onPaired();
  }
  return { attempted: urls.length, paired, failures };
}
