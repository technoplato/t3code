import * as NodeOS from "node:os";

export function parsePairCliOutput(stdout) {
  const pairingUrlMatch = stdout.match(/^Pairing URL:\s*(\S+)\s*$/m);
  const tokenMatch = stdout.match(/^Token:\s*(\S+)\s*$/m);
  const expiresMatch = stdout.match(/^Expires:\s*(\S+)\s*$/m);
  const pairingUrl = pairingUrlMatch?.[1]?.trim() ?? "";
  const token = tokenMatch?.[1]?.trim() ?? "";
  if (!pairingUrl && !token) {
    throw new Error("Could not parse Pairing URL or Token from `t3 pair` output.");
  }
  return {
    pairingUrl,
    token,
    expiresAt: expiresMatch?.[1]?.trim() ?? null,
  };
}

export function buildDevicePairingUrl({ baseUrl, token, fallbackPairingUrl }) {
  const normalizedBase = baseUrl?.trim();
  const normalizedToken = token?.trim();
  if (normalizedBase && normalizedToken) {
    const url = new URL(normalizedBase);
    url.hash = new URLSearchParams([["token", normalizedToken]]).toString();
    return url.toString();
  }
  if (fallbackPairingUrl?.trim()) {
    return fallbackPairingUrl.trim();
  }
  throw new Error("Cannot build device pairing URL without baseUrl+token or fallbackPairingUrl.");
}

export function redactPairingUrl(pairingUrl) {
  try {
    const url = new URL(pairingUrl);
    if (url.hash) {
      url.hash = "#token=<redacted>";
    }
    if (url.searchParams.has("token")) {
      url.searchParams.set("token", "<redacted>");
    }
    return url.toString();
  } catch {
    return "<redacted-pairing-url>";
  }
}

export function pickPreferredLanIpv4(interfaces = NodeOS.networkInterfaces()) {
  const candidates = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      // Skip link-local and Tailscale CGNAT (100.64.0.0/10) for LAN address selection.
      if (entry.address.startsWith("169.254.")) continue;
      const parts = entry.address.split(".").map((n) => Number.parseInt(n, 10));
      if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) continue;
      const priority =
        name === "en0"
          ? 0
          : name === "en1"
            ? 1
            : name.startsWith("en")
              ? 2
              : entry.address.startsWith("192.168.")
                ? 3
                : 4;
      candidates.push({ address: entry.address, priority });
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  return candidates[0]?.address ?? null;
}

export function isCoreDeviceLockedError(output) {
  return (
    /device was still locked/i.test(output) ||
    /device was not, or could not be, unlocked/i.test(output) ||
    /for reason:\s*Locked\b/i.test(output) ||
    /BSErrorCodeDescription\s*=\s*Locked\b/i.test(output) ||
    /FBSOpenApplicationErrorDomain error 7\b/i.test(output) ||
    /has not been unlocked recently/i.test(output) ||
    /CoreDeviceError error 10003/i.test(output) ||
    /RemotePairingError error 1016/i.test(output)
  );
}

export function isCoreDeviceOfflineError(output) {
  return (
    /CoreDeviceError error 4016\b/i.test(output) ||
    /remoteServiceDiscoveryTrustedConnectivityAvailable/i.test(output) ||
    /tunnel=unavailable/i.test(output)
  );
}

export function parseAuthSessionsJson(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed);
  return Array.isArray(parsed) ? parsed : [];
}

export function findNewPairedSession(sessions, { issuedAfterIso, expectedLabel = "" }) {
  const cutoffMs = Date.parse(issuedAfterIso);
  const labelNeedle = expectedLabel.trim().toLowerCase();
  for (const session of sessions) {
    if (!session || session.revoked_at) continue;
    if (session.method !== "dpop-access-token" && session.method !== "bearer-access-token")
      continue;
    const issuedMs = Date.parse(session.issued_at ?? "");
    if (Number.isFinite(cutoffMs) && Number.isFinite(issuedMs) && issuedMs < cutoffMs - 5_000) {
      continue;
    }
    if (labelNeedle) {
      const actualLabel = String(session.client_label ?? "").toLowerCase();
      const actualOs = String(session.client_os ?? "").toLowerCase();
      if (
        !actualLabel.includes(labelNeedle) &&
        !(labelNeedle.includes("vision") && actualOs.includes("vision"))
      ) {
        continue;
      }
    }
    return session;
  }
  return null;
}
