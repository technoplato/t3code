import type * as NodeOS from "node:os";

export interface ParsedPairCliOutput {
  readonly pairingUrl: string;
  readonly token: string;
  readonly expiresAt: string | null;
}

export interface AuthSessionRow {
  readonly session_id: string;
  readonly subject?: string | null;
  readonly method?: string | null;
  readonly client_label?: string | null;
  readonly client_ip_address?: string | null;
  readonly client_device_type?: string | null;
  readonly client_os?: string | null;
  readonly issued_at?: string | null;
  readonly expires_at?: string | null;
  readonly last_connected_at?: string | null;
  readonly revoked_at?: string | null;
}

export function parsePairCliOutput(stdout: string): ParsedPairCliOutput;
export function buildDevicePairingUrl(input: {
  readonly baseUrl?: string | null;
  readonly token?: string | null;
  readonly fallbackPairingUrl?: string | null;
}): string;
export function redactPairingUrl(pairingUrl: string): string;
export function pickPreferredLanIpv4(
  interfaces?: NodeJS.Dict<NodeOS.NetworkInterfaceInfo[]>,
): string | null;
export function isCoreDeviceLockedError(output: string): boolean;
export function parseAuthSessionsJson(stdout: string): ReadonlyArray<AuthSessionRow>;
export function findNewPairedSession(
  sessions: ReadonlyArray<AuthSessionRow>,
  options: { readonly issuedAfterIso: string; readonly expectedLabel?: string },
): AuthSessionRow | null;
