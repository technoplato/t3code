export interface BootstrapPairingOutcome {
  readonly ok: boolean;
  readonly error: string | null;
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
}

export async function runBootstrapPairing(
  deps: BootstrapPairingDeps,
): Promise<{ readonly attempted: number; readonly paired: number }> {
  const urls = parseBootstrapPairingUrls(deps.consumeUrls());
  if (urls.length === 0) {
    return { attempted: 0, paired: 0 };
  }

  let paired = 0;
  for (const url of urls) {
    try {
      const outcome = await deps.pair(url);
      if (outcome.ok) {
        paired += 1;
      }
    } catch {
      // Continue attempting remaining bootstrap URLs.
    }
  }

  if (paired > 0) {
    deps.onPaired();
  }
  return { attempted: urls.length, paired };
}
