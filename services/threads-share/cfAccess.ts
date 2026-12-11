import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import type * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { ThreadsShareInstantConfig } from "./config.ts";

interface JwkKey {
  readonly kid?: string;
  readonly kty?: string;
  readonly alg?: string;
  readonly n?: string;
  readonly e?: string;
  readonly crv?: string;
  readonly x?: string;
  readonly y?: string;
}

interface JwksPayload {
  readonly keys?: ReadonlyArray<JwkKey>;
  readonly public_certs?: ReadonlyArray<{ readonly kid?: string; readonly cert?: string }>;
}

export interface VerifiedCfIdentity {
  readonly email: string;
  readonly sub: string;
  readonly exp: number;
}

export interface ViewerSession {
  readonly email: string;
  readonly isOwner: boolean;
  readonly instantToken: string;
  readonly exp: number;
}

const SESSION_COOKIE_NAME = "t3_share_session";
const SESSION_TTL_SEC = 12 * 60 * 60;

let cachedJwks: { readonly keys: ReadonlyArray<JwkKey>; readonly loadedAt: number } | null = null;

function jwksCachePath(teamDomain: string): string {
  return NodePath.join(NodeOS.homedir(), ".cloudflared", `${teamDomain}-jwks`);
}

async function loadJwksKeys(
  teamDomain: string,
  forceRefresh = false,
): Promise<ReadonlyArray<JwkKey>> {
  const now = Date.now();
  if (!forceRefresh && cachedJwks && now - cachedJwks.loadedAt < 10 * 60 * 1000) {
    return cachedJwks.keys;
  }

  const diskPath = jwksCachePath(teamDomain);
  if (!forceRefresh && NodeFS.existsSync(diskPath)) {
    try {
      const parsed = JSON.parse(NodeFS.readFileSync(diskPath, "utf8")) as JwksPayload;
      if (parsed.keys && parsed.keys.length > 0) {
        cachedJwks = { keys: parsed.keys, loadedAt: now };
        return parsed.keys;
      }
    } catch {
      // Fall through to remote fetch
    }
  }

  try {
    const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const parsed = (await res.json()) as JwksPayload;
      if (parsed.keys && parsed.keys.length > 0) {
        cachedJwks = { keys: parsed.keys, loadedAt: now };
        return parsed.keys;
      }
    }
  } catch {
    // Use disk cache if present
  }

  return cachedJwks?.keys ?? [];
}

function decodeBase64UrlJson<T>(segment: string): T | null {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

/**
 * Cryptographically verifies a Cloudflare Access JWT (`Cf-Access-Jwt-Assertion` header or
 * `CF_Authorization` cookie) against `teamDomain`'s JWKS. NEVER trusts raw email headers alone.
 */
export async function verifyCloudflareAccessRequest(
  req: NodeHttp.IncomingMessage,
  cfg: ThreadsShareInstantConfig,
): Promise<VerifiedCfIdentity | null> {
  const headerToken = req.headers["cf-access-jwt-assertion"];
  const cookies = parseCookies(req.headers.cookie);
  const rawJwt =
    (Array.isArray(headerToken) ? headerToken[0] : headerToken)?.trim() ||
    cookies["CF_Authorization"]?.trim();
  if (!rawJwt) return null;

  const segments = rawJwt.split(".");
  if (segments.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = segments as [string, string, string];
  const header = decodeBase64UrlJson<{ kid?: string; alg?: string }>(headerB64);
  const payload = decodeBase64UrlJson<{
    email?: string;
    sub?: string;
    iss?: string;
    aud?: string | ReadonlyArray<string>;
    exp?: number;
    nbf?: number;
  }>(payloadB64);

  if (!header || !payload || header.alg !== "RS256" || !payload.email) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= nowSec - 30) return null;
  if (typeof payload.nbf === "number" && payload.nbf > nowSec + 30) return null;

  const expectedIss = `https://${cfg.cfTeamDomain}`;
  if (payload.iss !== expectedIss) return null;

  if (cfg.cfAccessAud) {
    const auds = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
    if (!auds.includes(cfg.cfAccessAud)) return null;
  }

  let keys = await loadJwksKeys(cfg.cfTeamDomain, false);
  let matching = header.kid ? keys.filter((k) => k.kid === header.kid) : keys;
  if (matching.length === 0) {
    keys = await loadJwksKeys(cfg.cfTeamDomain, true);
    matching = header.kid ? keys.filter((k) => k.kid === header.kid) : keys;
  }

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
  const signature = Buffer.from(sigB64, "base64url");

  for (const jwk of matching) {
    try {
      const publicKey = NodeCrypto.createPublicKey({
        key: jwk as NodeCrypto.JsonWebKey,
        format: "jwk",
      });
      if (NodeCrypto.verify("RSA-SHA256", signingInput, publicKey, signature)) {
        return {
          email: payload.email.trim().toLowerCase(),
          sub: String(payload.sub || payload.email),
          exp: payload.exp,
        };
      }
    } catch {
      // Try next key
    }
  }

  return null;
}

export function createSessionCookieHeader(
  session: ViewerSession,
  cfg: ThreadsShareInstantConfig,
  isHttps: boolean,
): string {
  const payload = Buffer.from(JSON.stringify(session), "utf8").toString("base64url");
  const sig = NodeCrypto.createHmac("sha256", cfg.sessionSecret)
    .update(payload, "utf8")
    .digest("base64url");
  const value = `${payload}.${sig}`;
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_TTL_SEC}`,
  ];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

export function clearSessionCookieHeader(isHttps: boolean): string {
  const attrs = [`${SESSION_COOKIE_NAME}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

export function readSessionCookie(
  req: NodeHttp.IncomingMessage,
  cfg: ThreadsShareInstantConfig,
): ViewerSession | null {
  const cookies = parseCookies(req.headers.cookie);
  const raw = cookies[SESSION_COOKIE_NAME];
  if (!raw) return null;
  const dot = raw.indexOf(".");
  if (dot <= 0) return null;
  const payload = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expected = NodeCrypto.createHmac("sha256", cfg.sessionSecret)
    .update(payload, "utf8")
    .digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !NodeCrypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  const parsed = decodeBase64UrlJson<ViewerSession>(payload);
  if (!parsed || !parsed.email || typeof parsed.exp !== "number") return null;
  if (parsed.exp <= Math.floor(Date.now() / 1000)) return null;
  return {
    email: parsed.email.toLowerCase(),
    isOwner: parsed.email.toLowerCase() === cfg.ownerEmail,
    instantToken: parsed.instantToken,
    exp: parsed.exp,
  };
}
