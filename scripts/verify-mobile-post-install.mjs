#!/usr/bin/env node
/** Post-install mobile verification: Keychain continuity, live Tailscale DPoP threads/providers read, and device auth check. */

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  APPLE_SIGNING_CONFIG,
  createFleetDevices,
  isPendingFleetStatus,
  isProfileCoveringDevices,
  parseDevicectlDevicesJson,
  parseProvisioningProfilePlistXml,
  resolveFleetPaths,
} from "./lib/fleet-config.mjs";
import { parseAuthSessionsJson, parsePairCliOutput } from "./lib/pair-apple-device.mjs";

function readServerRuntime(customHome) {
  const runtimePath = NodePath.join(customHome, "userdata", "server-runtime.json");
  if (!NodeFS.existsSync(runtimePath)) {
    throw new Error(`T3 Code server runtime file not found at ${runtimePath}. Is T3 Code running?`);
  }
  const parsed = JSON.parse(NodeFS.readFileSync(runtimePath, "utf8"));
  if (!parsed?.port) {
    throw new Error(`Invalid server-runtime.json at ${runtimePath}`);
  }
  return parsed;
}

async function waitForServerReady(customHome, waitServerMs) {
  const deadline = Date.now() + Math.max(0, waitServerMs);
  let lastErr = null;
  while (true) {
    try {
      const runtime = readServerRuntime(customHome);
      const res = await fetch(`http://127.0.0.1:${runtime.port}/api/auth/bootstrap`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (res.status < 500) {
        return runtime;
      }
      lastErr = new Error(`HTTP ${res.status} from /api/auth/bootstrap`);
    } catch (err) {
      lastErr = err;
    }
    if (Date.now() >= deadline) {
      throw lastErr instanceof Error
        ? lastErr
        : new Error(String(lastErr ?? "T3 server not ready"));
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

function queryActiveAuthSessions(customHome) {
  const dbPath = NodePath.join(customHome, "userdata", "statev2.sqlite");
  if (!NodeFS.existsSync(dbPath)) return [];
  const query =
    "SELECT session_id, method, client_label, client_os, client_device_type, client_ip_address, issued_at, expires_at, last_connected_at, revoked_at " +
    "FROM auth_sessions WHERE revoked_at IS NULL AND expires_at > datetime('now') ORDER BY COALESCE(last_connected_at, issued_at) DESC;";
  const res = NodeChildProcess.spawnSync("sqlite3", ["-readonly", "-json", dbPath, query], {
    encoding: "utf8",
  });
  return res.status === 0 ? parseAuthSessionsJson(res.stdout) : [];
}

const LEGACY_MOBILE_KEYCHAIN_BUNDLE_ID = "com.t3tools.t3code";
const REQUIRED_KEYCHAIN_GROUPS = [
  `${APPLE_SIGNING_CONFIG.teamId}.${APPLE_SIGNING_CONFIG.bundleId}`,
  `${APPLE_SIGNING_CONFIG.teamId}.${LEGACY_MOBILE_KEYCHAIN_BUNDLE_ID}`,
];
const ORCHESTRATION_PROTOCOL_VERSION = "2";
const CLIENT_CAPABILITIES = "settings-secret-references,http-usage-limit-sources";
const MOBILE_SERVER_CONFIG_OPTIONS = {
  omitKeybindings: true,
  sparseSettings: true,
  usageLimitSources: true,
  hostPressure: true,
  usageLimitsCommand: true,
  providerCatalogsOnDemand: true,
  providerCatalogDigests: true,
  providerStatusDeltas: true,
  modelCapabilityProfiles: true,
};

export function parseEntitlementsXml(xml) {
  const readString = (key) => {
    const m = xml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`));
    return m ? m[1].trim() : null;
  };
  const readStringArray = (key) => {
    const m = xml.match(new RegExp(`<key>${key}</key>\\s*<array>([\\s\\S]*?)</array>`));
    if (!m) return [];
    return Array.from(m[1].matchAll(/<string>([^<]*)<\/string>/g), (item) => item[1].trim()).filter(
      Boolean,
    );
  };
  return {
    applicationIdentifier: readString("application-identifier"),
    teamIdentifier: readString("com.apple.developer.team-identifier"),
    keychainAccessGroups: readStringArray("keychain-access-groups"),
    applicationGroups: readStringArray("com.apple.security.application-groups"),
  };
}

export function evaluateBundleKeychainContinuity({
  currentEntitlements,
  previousEntitlements = null,
  requiredGroups = REQUIRED_KEYCHAIN_GROUPS,
  expectedAppId = `${APPLE_SIGNING_CONFIG.teamId}.${APPLE_SIGNING_CONFIG.bundleId}`,
}) {
  const errors = [];
  if (currentEntitlements.applicationIdentifier !== expectedAppId) {
    errors.push(
      `application-identifier mismatch: got "${currentEntitlements.applicationIdentifier ?? "missing"}", expected "${expectedAppId}"`,
    );
  }
  const currentSet = new Set(currentEntitlements.keychainAccessGroups);
  if (currentEntitlements.keychainAccessGroups[0] !== expectedAppId) {
    errors.push(
      `primary keychain-access-groups[0] should be "${expectedAppId}", got "${currentEntitlements.keychainAccessGroups[0] ?? "missing"}"`,
    );
  }
  for (const required of requiredGroups) {
    if (!currentSet.has(required)) {
      errors.push(`missing required keychain-access-group "${required}"`);
    }
  }
  if (previousEntitlements) {
    for (const prevGroup of previousEntitlements.keychainAccessGroups) {
      if (!currentSet.has(prevGroup)) {
        errors.push(`dropped previously pinned keychain-access-group "${prevGroup}"`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

function readSignedBundleEntitlements(appPath) {
  const res = NodeChildProcess.spawnSync("codesign", ["-d", "--entitlements", ":-", appPath], {
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(
      `codesign entitlements read failed for ${appPath}: ${res.stderr || res.stdout}`,
    );
  }
  const xmlStart = res.stdout.indexOf("<?xml");
  const xml = xmlStart >= 0 ? res.stdout.slice(xmlStart) : res.stdout;
  return parseEntitlementsXml(xml);
}

function readPlistField(appPath, key) {
  const plist = NodePath.join(appPath, "Info.plist");
  if (!NodeFS.existsSync(plist)) return null;
  const res = NodeChildProcess.spawnSync(
    "/usr/libexec/PlistBuddy",
    ["-c", `Print :${key}`, plist],
    {
      encoding: "utf8",
    },
  );
  return res.status === 0 ? res.stdout.trim() : null;
}

function decodeEmbeddedProfile(bundlePath) {
  const profilePath = NodePath.join(bundlePath, "embedded.mobileprovision");
  if (!NodeFS.existsSync(profilePath)) return null;
  const res = NodeChildProcess.spawnSync("security", ["cms", "-D", "-i", profilePath], {
    encoding: "utf8",
  });
  return res.status === 0 ? parseProvisioningProfilePlistXml(res.stdout) : null;
}

function verifyBundleGate(appPath, previousAppPath, allDevices) {
  if (!NodeFS.existsSync(appPath)) {
    return {
      ok: false,
      detail: `iOS bundle not found at ${appPath}`,
    };
  }
  const sig = NodeChildProcess.spawnSync("codesign", ["--verify", "--deep", "--strict", appPath], {
    encoding: "utf8",
  });
  if (sig.status !== 0) {
    return {
      ok: false,
      detail: `codesign --verify failed: ${(sig.stderr || sig.stdout).trim()}`,
    };
  }
  const currentEntitlements = readSignedBundleEntitlements(appPath);
  const previousEntitlements =
    previousAppPath &&
    NodePath.resolve(previousAppPath) !== NodePath.resolve(appPath) &&
    NodeFS.existsSync(previousAppPath)
      ? readSignedBundleEntitlements(previousAppPath)
      : null;

  const continuity = evaluateBundleKeychainContinuity({
    currentEntitlements,
    previousEntitlements,
  });
  if (!continuity.ok) {
    return {
      ok: false,
      detail: `Keychain/identity regression: ${continuity.errors.join("; ")}`,
      entitlements: currentEntitlements,
    };
  }

  const requiredUdids = allDevices
    .filter((d) => d.role === "ios" || d.role === "ipad" || d.role === "visionos")
    .map((d) => d.udid);
  const profile = decodeEmbeddedProfile(appPath);
  const coverage = isProfileCoveringDevices(profile, {
    teamId: APPLE_SIGNING_CONFIG.teamId,
    appId: APPLE_SIGNING_CONFIG.bundleId,
    requiredUdids,
  });
  if (!coverage.ok) {
    return {
      ok: false,
      detail: `Embedded provisioning profile failed 3-device check: ${coverage.reason}`,
      entitlements: currentEntitlements,
    };
  }

  const shortVersion = readPlistField(appPath, "CFBundleShortVersionString") ?? "?";
  const bundleVersion = readPlistField(appPath, "CFBundleVersion") ?? "?";
  return {
    ok: true,
    shortVersion,
    bundleVersion,
    entitlements: currentEntitlements,
    detail: `v${shortVersion} (${bundleVersion}) signed (${currentEntitlements.applicationIdentifier}), keychain groups=[${currentEntitlements.keychainAccessGroups.join(", ")}], 3-device profile ok`,
  };
}

function base64Url(buf) {
  return Buffer.from(buf).toString("base64url");
}

function createDpopSigner() {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwkRaw = publicKey.export({ format: "jwk" });
  const jwk = { kty: jwkRaw.kty, crv: jwkRaw.crv, x: jwkRaw.x, y: jwkRaw.y };
  return {
    sign({ method, url, accessToken }) {
      const parsed = new URL(url);
      const htu = `${parsed.protocol === "wss:" ? "https:" : parsed.protocol === "ws:" ? "http:" : parsed.protocol}//${parsed.host}${parsed.pathname}`;
      const header = { typ: "dpop+jwt", alg: "ES256", jwk };
      const payload = {
        htm: method.toUpperCase(),
        htu,
        jti: NodeCrypto.randomUUID(),
        iat: Math.floor(Date.now() / 1000),
        ...(accessToken
          ? { ath: base64Url(NodeCrypto.createHash("sha256").update(accessToken).digest()) }
          : {}),
      };
      const signingInput = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(payload))}`;
      const sig = NodeCrypto.sign("sha256", Buffer.from(signingInput), {
        key: privateKey,
        dsaEncoding: "ieee-p1363",
      });
      return `${signingInput}.${base64Url(sig)}`;
    },
  };
}

function resolveTailscaleBaseUrl(port) {
  const candidates = ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"];
  for (const bin of candidates) {
    const res = NodeChildProcess.spawnSync(bin, ["serve", "status"], { encoding: "utf8" });
    if (res.status !== 0) continue;
    const lines = res.stdout.split(/\r?\n/);
    let currentHttps = null;
    for (const line of lines) {
      const urlMatch = line.match(/^(https:\/\/[^\s]+)/);
      if (urlMatch) {
        currentHttps = urlMatch[1];
      } else if (currentHttps && line.includes(`127.0.0.1:${port}`)) {
        return currentHttps.replace(/\/+$/, "");
      }
    }
  }
  return null;
}

function mintProbePairingToken(customHome) {
  const t3Bin = NodePath.join(customHome, "bin", "t3");
  const res = NodeChildProcess.spawnSync(
    t3Bin,
    ["pair", "--base-dir", customHome, "--ttl", "2m", "--label", "mobile-post-install-check"],
    { encoding: "utf8", env: { ...process.env, T3CODE_HOME: customHome } },
  );
  if (res.status !== 0) {
    throw new Error(`t3 pair failed (exit ${res.status}): ${res.stderr || res.stdout}`);
  }
  return parsePairCliOutput(res.stdout);
}

async function runLiveMobileWireProbe({
  baseUrl,
  customHome,
  maxConfigMs,
  maxThreadsMs,
  timeoutMs,
}) {
  const timings = {};
  const t0 = performance.now();

  // 1. Environment descriptor check
  const descStart = performance.now();
  const descRes = await fetch(`${baseUrl}/.well-known/t3/environment`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!descRes.ok) {
    throw new Error(`/.well-known/t3/environment returned HTTP ${descRes.status}`);
  }
  const descriptor = await descRes.json();
  timings.descriptorMs = Math.round(performance.now() - descStart);
  if (String(descriptor?.orchestrationProtocolVersion) !== ORCHESTRATION_PROTOCOL_VERSION) {
    throw new Error(
      `Unexpected orchestrationProtocolVersion=${descriptor?.orchestrationProtocolVersion}`,
    );
  }

  // 2. Mint real pairing token & exchange with RFC 9449 DPoP proof (exact mobile auth flow)
  const minted = mintProbePairingToken(customHome);
  const dpop = createDpopSigner();
  const tokenUrl = `${baseUrl}/oauth/token`;
  const exchangeStart = performance.now();
  const form = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
    subject_token: minted.token,
    subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
    requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
    client_label: "mobile-post-install-check",
    client_device_type: "mobile",
    client_os: "iOS",
  });
  const tokenRes = await fetch(tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      DPoP: dpop.sign({ method: "POST", url: tokenUrl }),
    },
    body: form.toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!tokenRes.ok) {
    throw new Error(
      `/oauth/token DPoP exchange failed (HTTP ${tokenRes.status}): ${await tokenRes.text()}`,
    );
  }
  const tokenBody = await tokenRes.json();
  timings.dpopExchangeMs = Math.round(performance.now() - exchangeStart);
  const accessToken = tokenBody.access_token;
  if (!accessToken || tokenBody.token_type !== "DPoP") {
    throw new Error(
      `Expected DPoP access_token from /oauth/token, got token_type=${tokenBody.token_type}`,
    );
  }

  let sessionId = null;
  try {
    // Check session state & capture sessionId so we can cleanly revoke on exit.
    const sessionUrl = `${baseUrl}/api/auth/session`;
    const sessionRes = await fetch(sessionUrl, {
      headers: {
        Authorization: `DPoP ${accessToken}`,
        DPoP: dpop.sign({ method: "GET", url: sessionUrl, accessToken }),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (sessionRes.ok) {
      const sessionJson = await sessionRes.json();
      sessionId = sessionJson.sessionId ?? null;
    }

    // 3. Issue WebSocket ticket for RPC
    const ticketUrl = `${baseUrl}/api/auth/websocket-ticket/rpc`;
    const ticketStart = performance.now();
    const ticketRes = await fetch(ticketUrl, {
      method: "POST",
      headers: {
        Authorization: `DPoP ${accessToken}`,
        DPoP: dpop.sign({ method: "POST", url: ticketUrl, accessToken }),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!ticketRes.ok) {
      throw new Error(
        `/api/auth/websocket-ticket/rpc failed (HTTP ${ticketRes.status}): ${await ticketRes.text()}`,
      );
    }
    const { ticket } = await ticketRes.json();
    timings.wsTicketMs = Math.round(performance.now() - ticketStart);

    // 4. Open mobile WebSocket & call server.getConfig (providers) + orchestration.subscribeShell (threads)
    const wsUrl = new URL("/ws", baseUrl);
    wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
    const wsDpopProof = dpop.sign({ method: "GET", url: wsUrl.toString(), accessToken: ticket });
    wsUrl.searchParams.set("orchestrationProtocol", ORCHESTRATION_PROTOCOL_VERSION);
    wsUrl.searchParams.set("clientCapabilities", CLIENT_CAPABILITIES);
    wsUrl.searchParams.set("wsTicket", ticket);
    wsUrl.searchParams.set("dpop", wsDpopProof);

    const wsResult = await new Promise((resolve, reject) => {
      const wsStart = performance.now();
      let configStart = 0;
      let shellStart = 0;
      let providersResult = null;
      let threadsResult = null;
      let settled = false;

      const ws = new WebSocket(wsUrl.toString());
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {}
        reject(
          new Error(
            `WebSocket mobile RPC timed out after ${timeoutMs}ms (providers=${Boolean(providersResult)}, threads=${Boolean(threadsResult)})`,
          ),
        );
      }, timeoutMs);

      const finish = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          ws.close();
        } catch {}
        if (err) reject(err);
        else resolve(val);
      };

      const maybeComplete = () => {
        if (providersResult && threadsResult) {
          finish(null, { providersResult, threadsResult });
        }
      };

      const handleMessageObj = (msg) => {
        if (!msg || typeof msg !== "object") return;
        if (msg._tag === "Ping") {
          ws.send(JSON.stringify({ _tag: "Pong" }));
          return;
        }
        const reqId = String(msg.requestId ?? "");
        if (reqId === "1" && msg._tag === "Exit") {
          if (msg.exit?._tag !== "Success") {
            finish(new Error(`server.getConfig RPC failed: ${JSON.stringify(msg.exit)}`));
            return;
          }
          const cfg = msg.exit.value ?? {};
          const providers = Array.isArray(cfg.providers) ? cfg.providers : [];
          const names = providers.map((p) => p.instanceId ?? p.provider ?? p.id ?? "unknown");
          const readyNames = providers
            .filter((p) => p.status === "ready")
            .map((p) => p.instanceId ?? p.provider ?? p.id ?? "unknown");
          const enabledCount = providers.filter((p) => p.enabled !== false).length;
          const modelCount = providers.reduce(
            (sum, p) => sum + (Array.isArray(p.models) ? p.models.length : 0),
            0,
          );
          providersResult = {
            ms: Math.round(performance.now() - configStart),
            count: providers.length,
            enabledCount,
            readyCount: readyNames.length,
            modelCount,
            names,
            readyNames,
          };
          maybeComplete();
        } else if (reqId === "2" && (msg._tag === "Chunk" || msg._tag === "Exit")) {
          if (msg._tag === "Exit" && msg.exit?._tag !== "Success") {
            finish(
              new Error(`orchestration.subscribeShell RPC failed: ${JSON.stringify(msg.exit)}`),
            );
            return;
          }
          const values = Array.isArray(msg.values) ? msg.values : [];
          for (const item of values) {
            if ((item?.kind === "snapshot" || item?.type === "snapshot") && item.snapshot) {
              const snap = item.snapshot;
              const threads = Array.isArray(snap.threads) ? snap.threads : [];
              const archivedThreads = Array.isArray(snap.archivedThreads)
                ? snap.archivedThreads
                : [];
              const projects = Array.isArray(snap.projects) ? snap.projects : [];
              threadsResult = {
                ms: Math.round(performance.now() - shellStart),
                threadCount: threads.length + archivedThreads.length,
                activeThreadCount: threads.length,
                projectCount: projects.length,
              };
              // Politely interrupt the subscription stream once initial snapshot lands.
              ws.send(JSON.stringify({ _tag: "Interrupt", requestId: "2" }));
              maybeComplete();
              break;
            }
          }
        }
      };

      ws.addEventListener("open", () => {
        timings.wsConnectMs = Math.round(performance.now() - wsStart);
        configStart = performance.now();
        shellStart = performance.now();
        ws.send(
          JSON.stringify({
            _tag: "Request",
            id: "1",
            tag: "server.getConfig",
            payload: MOBILE_SERVER_CONFIG_OPTIONS,
            headers: [],
          }),
        );
        ws.send(
          JSON.stringify({
            _tag: "Request",
            id: "2",
            tag: "orchestration.subscribeShell",
            payload: {},
            headers: [],
          }),
        );
      });

      ws.addEventListener("message", (event) => {
        try {
          const parsed = JSON.parse(String(event.data));
          if (Array.isArray(parsed)) {
            for (const item of parsed) handleMessageObj(item);
          } else {
            handleMessageObj(parsed);
          }
        } catch (err) {
          finish(new Error(`Failed to decode WS RPC message: ${String(err)}`));
        }
      });

      ws.addEventListener("error", (event) => {
        finish(
          new Error(
            `WebSocket error connecting to ${baseUrl}/ws: ${String(event.message ?? "transport error")}`,
          ),
        );
      });

      ws.addEventListener("close", (event) => {
        if (!settled) {
          finish(
            new Error(
              `WebSocket closed before RPC completed (code=${event.code} reason=${event.reason || "none"})`,
            ),
          );
        }
      });
    });

    timings.providersMs = wsResult.providersResult.ms;
    timings.threadsMs = wsResult.threadsResult.ms;
    timings.totalMs = Math.round(performance.now() - t0);

    const budgetFailures = [];
    if (wsResult.providersResult.count <= 0) {
      budgetFailures.push("0 providers returned by server.getConfig");
    }
    if (wsResult.threadsResult.threadCount <= 0) {
      budgetFailures.push("0 threads returned by orchestration.subscribeShell");
    }
    if (timings.providersMs > maxConfigMs) {
      budgetFailures.push(`providers read took ${timings.providersMs}ms > budget ${maxConfigMs}ms`);
    }
    if (timings.threadsMs > maxThreadsMs) {
      budgetFailures.push(`threads read took ${timings.threadsMs}ms > budget ${maxThreadsMs}ms`);
    }

    return {
      ok: budgetFailures.length === 0,
      baseUrl,
      environmentId: descriptor.environmentId,
      serverVersion: descriptor.serverVersion,
      providers: wsResult.providersResult,
      threads: wsResult.threadsResult,
      timings,
      detail:
        budgetFailures.length === 0
          ? `${baseUrl}: DPoP+WS ok — ${wsResult.threadsResult.threadCount} threads (${wsResult.threadsResult.projectCount} projects) in ${timings.threadsMs}ms, ${wsResult.providersResult.count} providers (${wsResult.providersResult.readyCount} ready: ${wsResult.providersResult.readyNames.slice(0, 6).join(",")}${wsResult.providersResult.readyNames.length > 6 ? ",..." : ""}; ${wsResult.providersResult.modelCount} models) in ${timings.providersMs}ms (total ${timings.totalMs}ms)`
          : `${baseUrl}: FAILED — ${budgetFailures.join("; ")}`,
    };
  } finally {
    // Always revoke our ephemeral probe session via t3 CLI so auth_sessions stays spotless
    // (the server intentionally forbids a session from revoking itself over HTTP).
    if (sessionId) {
      try {
        const t3Bin = NodePath.join(customHome, "bin", "t3");
        NodeChildProcess.spawnSync(
          t3Bin,
          ["auth", "session", "revoke", "--base-dir", customHome, sessionId],
          { encoding: "utf8", timeout: 30_000, env: { ...process.env, T3CODE_HOME: customHome } },
        );
      } catch {
        // best-effort cleanup
      }
    }
  }
}

function listPhysicalAppleDevices() {
  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-verify-dev-"));
  const outPath = NodePath.join(tmpDir, "devices.json");
  try {
    const res = NodeChildProcess.spawnSync(
      "xcrun",
      ["devicectl", "list", "devices", "--json-output", outPath],
      { encoding: "utf8", timeout: 15_000 },
    );
    if (res.status !== 0 || !NodeFS.existsSync(outPath)) return new Map();
    const parsed = parseDevicectlDevicesJson(NodeFS.readFileSync(outPath, "utf8"));
    return parsed instanceof Map ? parsed : new Map(parsed.map((d) => [d.udid.toUpperCase(), d]));
  } finally {
    NodeFS.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function readInstalledBundleVersion(udid, bundleId) {
  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-verify-app-"));
  const outPath = NodePath.join(tmpDir, "apps.json");
  try {
    const res = NodeChildProcess.spawnSync(
      "xcrun",
      [
        "devicectl",
        "device",
        "info",
        "apps",
        "--device",
        udid,
        "--bundle-id",
        bundleId,
        "--json-output",
        outPath,
      ],
      { encoding: "utf8", timeout: 15_000 },
    );
    if (res.status !== 0 || !NodeFS.existsSync(outPath)) return null;
    const raw = JSON.parse(NodeFS.readFileSync(outPath, "utf8"));
    const apps = raw?.result?.apps ?? [];
    const match = apps.find((a) => a?.bundleIdentifier === bundleId);
    return match ? { version: match.version, bundleVersion: match.bundleVersion } : null;
  } catch {
    return null;
  } finally {
    NodeFS.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Judges one reachable device. A device whose install was put off (`pending-busy`,
 * `pending-offline`) still runs its old build, which the deploy already reports as pending.
 */
export function evaluateInstalledDevice({
  device,
  installed,
  expectedBuildVersion,
  fleetStatus,
  activeSessionCount,
  lastConnectedAt = null,
}) {
  const deferred = isPendingFleetStatus(fleetStatus);
  const installedLabel = installed ? `v${installed.version} (${installed.bundleVersion})` : null;
  const versionOk =
    !expectedBuildVersion ||
    !installed ||
    String(installed.bundleVersion) === String(expectedBuildVersion);
  if (deferred && !(installed && versionOk)) {
    return {
      ok: true,
      detail: `${fleetStatus}: ${installed ? `still on ${installedLabel}` : "app not installed yet"}, build ${expectedBuildVersion ?? "?"} waits for fleet-watch`,
    };
  }
  if (!installed) return { ok: false, detail: `app ${device.bundleId} not installed` };
  if (!versionOk) {
    return {
      ok: false,
      detail: `installed build ${installed.bundleVersion} != expected ${expectedBuildVersion}`,
    };
  }
  if (activeSessionCount === 0) {
    return {
      ok: false,
      detail: `${installedLabel} installed, NO active auth session on M5 (run: vp run pair:device -- --device ${device.id} --tailscale)`,
    };
  }
  return {
    ok: true,
    detail: `${installedLabel}, ${activeSessionCount} active DPoP session(s), last=${lastConnectedAt}`,
  };
}

function readFleetDeviceStatuses(statePath) {
  try {
    const devices = JSON.parse(NodeFS.readFileSync(statePath, "utf8"))?.devices ?? {};
    return new Map(Object.entries(devices).map(([id, record]) => [id, record?.status ?? null]));
  } catch {
    return new Map();
  }
}

function verifyPhysicalDevicesGate({ allDevices, customHome, statePath, expectedBuildVersion }) {
  const fleetStatuses = readFleetDeviceStatuses(statePath);
  const physicalMap = listPhysicalAppleDevices();
  const sessions = queryActiveAuthSessions(customHome);
  const appleDevices = allDevices.filter(
    (d) => d.role === "ios" || d.role === "ipad" || d.role === "visionos",
  );
  const rows = [];
  let hasHardFailure = false;

  for (const device of appleDevices) {
    const live = physicalMap.get(device.udid.toUpperCase());
    const matchingSessions = sessions.filter((s) => {
      const label = String(s.client_label ?? "").toLowerCase();
      const os = String(s.client_os ?? "").toLowerCase();
      if (label.includes("mobile-post-install-check") || s.client_device_type === "bot") {
        return false;
      }
      if (device.id === "iphone")
        return (
          label.includes("iphone") || (s.client_device_type === "mobile" && os.includes("ios"))
        );
      if (device.id === "ipad")
        return label.includes("ipad") || (s.client_device_type === "tablet" && os.includes("ios"));
      if (device.id === "vision-pro") return label.includes("vision") || os.includes("vision");
      return label.includes(device.id);
    });
    const latestSession = matchingSessions[0] ?? null;

    if (!live?.reachable) {
      rows.push({
        id: device.id,
        ok: true,
        reachable: false,
        detail: `offline (active sessions=${matchingSessions.length}${latestSession ? `, last=${latestSession.last_connected_at}` : ""})`,
      });
      continue;
    }

    const installed = readInstalledBundleVersion(device.udid, device.bundleId);
    const verdict = evaluateInstalledDevice({
      device,
      installed,
      expectedBuildVersion,
      fleetStatus: fleetStatuses.get(device.id),
      activeSessionCount: matchingSessions.length,
      lastConnectedAt: latestSession?.last_connected_at ?? null,
    });
    if (!verdict.ok) hasHardFailure = true;

    rows.push({
      id: device.id,
      ok: verdict.ok,
      reachable: true,
      installed,
      activeSessions: matchingSessions.length,
      lastConnectedAt: latestSession?.last_connected_at ?? null,
      detail: verdict.detail,
    });
  }

  return {
    ok: !hasHardFailure,
    rows,
    detail: rows.map((r) => `${r.id}: ${r.detail}`).join(" | "),
  };
}

function parseArgs(argv) {
  let appPath = null;
  let previousAppPath = null;
  let url = null;
  let maxConfigMs = 3_000;
  let maxThreadsMs = 10_000;
  let timeoutMs = 20_000;
  let waitServerMs = 15_000;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--app" && argv[i + 1]) appPath = argv[++i];
    else if (a === "--previous-app" && argv[i + 1]) previousAppPath = argv[++i];
    else if (a === "--url" && argv[i + 1]) url = argv[++i];
    else if (a === "--max-config-ms" && argv[i + 1]) maxConfigMs = Number(argv[++i]);
    else if (a === "--max-threads-ms" && argv[i + 1]) maxThreadsMs = Number(argv[++i]);
    else if (a === "--timeout-ms" && argv[i + 1]) timeoutMs = Number(argv[++i]);
    else if (a === "--wait-server-ms" && argv[i + 1]) waitServerMs = Number(argv[++i]);
  }
  return {
    help: argv.includes("--help") || argv.includes("-h"),
    bundleOnly: argv.includes("--bundle-only"),
    skipDevices: argv.includes("--skip-devices"),
    json: argv.includes("--json"),
    appPath,
    previousAppPath,
    url,
    maxConfigMs,
    maxThreadsMs,
    timeoutMs,
    waitServerMs,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`verify-mobile-post-install — bundle Keychain continuity + live Tailscale mobile read check

Usage:
  node scripts/verify-mobile-post-install.mjs [options]

Options:
  --app <path>             Path to signed T3Code.app (default: ~/.t3-custom/fleet/latest/ios/T3Code.app)
  --previous-app <path>    Previously pinned T3Code.app to compare Keychain access groups against
  --url <baseUrl>          Explicit server URL to probe (default: Tailscale Serve HTTPS + localhost)
  --bundle-only            Run only Gate 1 (codesign, Keychain continuity, 3-device profiles)
  --skip-devices           Skip Gate 3 (physical devicectl + M5 auth_sessions check)
  --max-config-ms <ms>     Latency budget for providers/config read (default: 3000)
  --max-threads-ms <ms>    Latency budget for all threads read (default: 10000)
  --timeout-ms <ms>        Per-probe timeout (default: 20000)
  --wait-server-ms <ms>    Wait up to N ms for local T3 server readiness (default: 15000)
  --json                   Print JSON report`);
    return;
  }

  const paths = resolveFleetPaths();
  const allDevices = createFleetDevices();
  const pinnedAppPath = NodePath.join(paths.latestDir, "ios", "T3Code.app");
  const targetAppPath = opts.appPath ? NodePath.resolve(opts.appPath) : pinnedAppPath;
  const checks = [];

  // Gate 1: Bundle codesign + Keychain continuity + 3-device profiles
  const bundleGate = verifyBundleGate(targetAppPath, opts.previousAppPath, allDevices);
  checks.push({ name: "mobile-bundle-keychain-continuity", ...bundleGate });

  if (!opts.bundleOnly) {
    const runtime = await waitForServerReady(paths.customHome, opts.waitServerMs);
    const localUrl = `http://127.0.0.1:${runtime.port}`;
    const tailscaleUrl = opts.url
      ? opts.url.replace(/\/+$/, "")
      : resolveTailscaleBaseUrl(runtime.port);
    const urlsToProbe = opts.url
      ? [opts.url.replace(/\/+$/, "")]
      : tailscaleUrl
        ? [tailscaleUrl, localUrl]
        : [localUrl];

    for (const probeUrl of urlsToProbe) {
      const label = probeUrl.startsWith("https://")
        ? "mobile-live-tailnet-threads-providers"
        : "mobile-live-local-threads-providers";
      try {
        const probe = await runLiveMobileWireProbe({
          baseUrl: probeUrl,
          customHome: paths.customHome,
          maxConfigMs: opts.maxConfigMs,
          maxThreadsMs: opts.maxThreadsMs,
          timeoutMs: opts.timeoutMs,
        });
        checks.push({ name: label, ...probe });
      } catch (err) {
        checks.push({
          name: label,
          ok: false,
          baseUrl: probeUrl,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (!opts.skipDevices) {
      const devicesGate = verifyPhysicalDevicesGate({
        allDevices,
        customHome: paths.customHome,
        statePath: paths.statePath,
        expectedBuildVersion: bundleGate.bundleVersion ?? null,
      });
      checks.push({ name: "mobile-physical-devices-auth", ...devicesGate });
    }
  }

  const failed = checks.filter((c) => !c.ok);
  const report = { ok: failed.length === 0, checks };

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log("\n=== Mobile Post-Install Verification ===");
    for (const check of checks) {
      console.log(`  [${check.ok ? "PASS" : "FAIL"}] ${check.name}: ${check.detail}`);
    }
    console.log(
      failed.length === 0
        ? `\nAll ${checks.length}/${checks.length} mobile build, auth & performance checks PASSED.`
        : `\n${failed.length}/${checks.length} mobile check(s) FAILED.`,
    );
  }

  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return (
      NodeFS.realpathSync(process.argv[1]) ===
      NodeFS.realpathSync(NodeURL.fileURLToPath(import.meta.url))
    );
  } catch {
    return import.meta.url === `file://${process.argv[1]}`;
  }
}

if (isMainModule()) {
  main().catch((error) => {
    console.error(`[verify-mobile] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
