#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { APPLE_SIGNING_CONFIG, createFleetDevices } from "./lib/fleet-config.mjs";
import {
  buildDevicePairingUrl,
  findNewPairedSession,
  isCoreDeviceLockedError,
  isCoreDeviceOfflineError,
  parseAuthSessionsJson,
  parsePairCliOutput,
  pickPreferredLanIpv4,
  redactPairingUrl,
} from "./lib/pair-apple-device.mjs";

function parseArgs(argv) {
  let deviceArg = "vision-pro";
  let hostOverride = "";
  let tailscale = false;
  let ttl = "5m";
  let label = "";
  let waitSeconds = 30;
  let checkOnly = false;
  let sim = false;
  let queueIfLocked = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--device" && argv[i + 1]) {
      deviceArg = argv[i + 1];
      i += 1;
    } else if (arg === "--host" && argv[i + 1]) {
      hostOverride = argv[i + 1];
      i += 1;
    } else if (arg === "--tailscale") {
      tailscale = true;
    } else if (arg === "--ttl" && argv[i + 1]) {
      ttl = argv[i + 1];
      i += 1;
    } else if (arg === "--label" && argv[i + 1]) {
      label = argv[i + 1];
      i += 1;
    } else if (arg === "--wait-seconds" && argv[i + 1]) {
      waitSeconds = Math.max(5, Number.parseInt(argv[i + 1], 10) || 30);
      i += 1;
    } else if (arg === "--check") {
      checkOnly = true;
    } else if (arg === "--sim") {
      sim = true;
    } else if (arg === "--queue-if-locked") {
      queueIfLocked = true;
    } else if (arg === "-h" || arg === "--help") {
      return { help: true };
    }
  }

  return {
    help: false,
    deviceArg,
    hostOverride,
    tailscale,
    ttl,
    label,
    waitSeconds,
    checkOnly,
    sim,
    queueIfLocked,
  };
}

function printHelp() {
  console.log(`pair-apple-device — programmatically pair a physical Apple device (Vision Pro / iPad / iPhone) with this Mac M5 T3 Code server

Usage:
  node scripts/pair-apple-device.mjs [options]

Options:
  --device <vision-pro|ipad|iphone|udid>  Target Apple device (default: vision-pro)
  --host <http(s)://host:port>            Explicit M5 server URL (default: M5 LAN IPv4:3773)
  --tailscale                             Pair over Tailscale Serve HTTPS instead of LAN
  --ttl <duration>                        One-time token TTL (default: 5m)
  --label <name>                          Session label (default: device label)
  --wait-seconds <n>                      Seconds to wait for live DPoP session (default: 30)
  --check                                 Check device readiness & existing M5 sessions without launching
  --sim                                   Target a booted Xcode Simulator UDID via simctl instead of devicectl`);
}

function readServerRuntime(customHome) {
  const runtimePath = NodePath.join(customHome, "userdata", "server-runtime.json");
  if (!NodeFS.existsSync(runtimePath)) {
    throw new Error(
      `T3 Code server runtime state not found at ${runtimePath}. Is T3 Code (Custom) running?`,
    );
  }
  return JSON.parse(NodeFS.readFileSync(runtimePath, "utf8"));
}

function queryActiveAuthSessions(customHome) {
  const dbPath = NodePath.join(customHome, "userdata", "statev2.sqlite");
  const result = NodeChildProcess.spawnSync(
    "sqlite3",
    [
      "-json",
      `file:${dbPath}?mode=ro`,
      "SELECT session_id, subject, method, client_label, client_ip_address, client_device_type, client_os, issued_at, expires_at, last_connected_at, revoked_at FROM auth_sessions WHERE revoked_at IS NULL ORDER BY issued_at DESC LIMIT 30;",
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(`Failed to read M5 auth_sessions: ${result.stderr || result.stdout}`);
  }
  return parseAuthSessionsJson(result.stdout);
}

function resolveTargetDevice(deviceArg, sim) {
  const devices = createFleetDevices();
  const matched = devices.find(
    (entry) =>
      entry.udid &&
      (entry.id === deviceArg ||
        entry.udid.toLowerCase() === deviceArg.toLowerCase() ||
        entry.label.toLowerCase() === deviceArg.toLowerCase()),
  );
  if (matched) {
    return {
      id: matched.id,
      label: matched.id === "vision-pro" ? "Apple Vision Pro" : matched.label,
      udid: matched.udid,
      bundleId: matched.bundleId || APPLE_SIGNING_CONFIG.bundleId,
    };
  }
  return {
    id: deviceArg,
    label: sim ? "Vision Pro Simulator" : deviceArg,
    udid: deviceArg,
    bundleId: APPLE_SIGNING_CONFIG.bundleId,
  };
}

function probePhysicalDevice(udid) {
  const probe = NodeChildProcess.spawnSync(
    "xcrun",
    ["devicectl", "device", "info", "details", "--device", udid],
    { encoding: "utf8" },
  );
  const combined = `${probe.stdout ?? ""}\n${probe.stderr ?? ""}`;
  if (probe.status !== 0) {
    return {
      ok: false,
      locked: isCoreDeviceLockedError(combined),
      detail: combined.trim(),
    };
  }
  if (isCoreDeviceLockedError(combined)) {
    return { ok: false, locked: true, detail: combined.trim() };
  }
  return { ok: true, locked: false, detail: combined.trim() };
}

function resolveTailscaleServeBaseUrl(port) {
  const candidates = ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"];
  for (const bin of candidates) {
    const res = NodeChildProcess.spawnSync(bin, ["serve", "status"], { encoding: "utf8" });
    if (res.status !== 0) continue;
    const lines = String(res.stdout ?? "").split(/\r?\n/);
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

function mintPairingToken({ customHome, label, ttl, tailscale }) {
  const t3Bin = NodePath.join(customHome, "bin", "t3");
  if (!NodeFS.existsSync(t3Bin)) {
    throw new Error(`t3 CLI wrapper not found at ${t3Bin}`);
  }
  const args = ["pair", "--base-dir", customHome, "--ttl", ttl, "--label", label];
  if (tailscale) {
    args.push("--tailscale");
  }
  const result = NodeChildProcess.spawnSync(t3Bin, args, {
    encoding: "utf8",
    env: { ...process.env, T3CODE_HOME: customHome },
  });
  if (result.status !== 0) {
    throw new Error(`t3 pair failed (exit ${result.status}): ${result.stderr || result.stdout}`);
  }
  return parsePairCliOutput(result.stdout);
}

function queuePendingPair(customHome, deviceId, entry) {
  const statePath = NodePath.join(customHome, "fleet", "state.json");
  let state = { devices: {}, artifacts: {} };
  try {
    if (NodeFS.existsSync(statePath)) {
      state = JSON.parse(NodeFS.readFileSync(statePath, "utf8"));
    }
  } catch {
    state = { devices: {}, artifacts: {} };
  }
  state.pendingPairs = {
    ...state.pendingPairs,
    [deviceId]: {
      ...entry,
      queuedAt: new Date().toISOString(),
    },
  };
  state.updatedAt = new Date().toISOString();
  NodeFS.mkdirSync(NodePath.dirname(statePath), { recursive: true });
  const tmpPath = `${statePath}.tmp.${process.pid}`;
  NodeFS.writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  NodeFS.renameSync(tmpPath, statePath);
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const customHome = NodePath.join(NodeOS.homedir(), ".t3-custom");
  const target = resolveTargetDevice(options.deviceArg, options.sim);
  const sessionLabel = options.label.trim() || target.label;
  const runtime = readServerRuntime(customHome);

  console.log(
    `[pair] Target: ${target.label} (${target.udid}) -> M5 server port ${runtime.port} (pid ${runtime.pid})`,
  );

  if (options.checkOnly) {
    if (!options.sim) {
      const probe = probePhysicalDevice(target.udid);
      console.log(
        `[pair] Device probe: ${probe.ok ? "unlocked & ready" : probe.locked ? "LOCKED (unlock device to pair)" : "UNAVAILABLE"}`,
      );
      if (!probe.ok) {
        console.log(probe.detail);
      }
    }
    const sessions = queryActiveAuthSessions(customHome);
    const matching = sessions.filter(
      (s) =>
        String(s.client_label ?? "")
          .toLowerCase()
          .includes(sessionLabel.toLowerCase()) ||
        (target.id === "vision-pro" &&
          String(s.client_os ?? "")
            .toLowerCase()
            .includes("vision")),
    );
    console.log(`[pair] Active matching M5 sessions: ${matching.length}`);
    for (const s of matching) {
      console.log(
        `  - ${s.session_id} | label=${s.client_label} | os=${s.client_os} | ip=${s.client_ip_address} | last=${s.last_connected_at}`,
      );
    }
    return;
  }

  if (!options.sim) {
    const probe = probePhysicalDevice(target.udid);
    if (!probe.ok) {
      if (probe.locked) {
        if (options.queueIfLocked) {
          const resolvedTailscaleUrl =
            options.hostOverride.trim() ||
            (options.tailscale ? resolveTailscaleServeBaseUrl(runtime.port) : null);
          queuePendingPair(customHome, target.id, {
            label: sessionLabel,
            tailscale: options.tailscale,
            ...(resolvedTailscaleUrl ? { host: resolvedTailscaleUrl } : {}),
          });
          console.log(
            `[pair] ${target.label} is currently locked. Queued auto-pair in ~/.t3-custom/fleet/state.json — com.t3code.fleet-watch will automatically install & pair it within 60s of unlock (or run \`vp run pair:vision-pro\` once unlocked).`,
          );
          return;
        }
        console.error(
          `[pair] ${target.label} is currently locked. Put on / unlock ${target.label} and re-run \`vp run pair:vision-pro\`.`,
        );
        process.exit(2);
      }
      if (options.queueIfLocked) {
        const resolvedTailscaleUrl =
          options.hostOverride.trim() ||
          (options.tailscale ? resolveTailscaleServeBaseUrl(runtime.port) : null);
        queuePendingPair(customHome, target.id, {
          label: sessionLabel,
          tailscale: options.tailscale,
          ...(resolvedTailscaleUrl ? { host: resolvedTailscaleUrl } : {}),
        });
        console.log(
          `[pair] ${target.label} is currently offline/unreachable. Queued auto-pair in ~/.t3-custom/fleet/state.json — com.t3code.fleet-watch will automatically install & pair it when it wakes.`,
        );
        return;
      }
      console.error(`[pair] ${target.label} is not reachable via devicectl:\n${probe.detail}`);
      process.exit(1);
    }
  }

  const startedAtIso = new Date().toISOString();
  let baseUrl = options.hostOverride.trim();
  if (!baseUrl && options.tailscale) {
    baseUrl = resolveTailscaleServeBaseUrl(runtime.port) ?? "";
  }
  const minted = mintPairingToken({
    customHome,
    label: sessionLabel,
    ttl: options.ttl,
    tailscale: options.tailscale && !baseUrl,
  });
  if (!baseUrl && !options.tailscale) {
    const lanIp = pickPreferredLanIpv4();
    if (lanIp) {
      baseUrl = `http://${lanIp}:${runtime.port}`;
    }
  }
  const pairingUrl = buildDevicePairingUrl({
    baseUrl: baseUrl || null,
    token: minted.token,
    fallbackPairingUrl: minted.pairingUrl,
  });

  console.log(`[pair] Minted one-time pairing token (expires ${minted.expiresAt ?? "soon"})`);
  console.log(
    `[pair] Launching ${target.bundleId} with bootstrap URL: ${redactPairingUrl(pairingUrl)}`,
  );

  if (options.sim) {
    const simLaunch = NodeChildProcess.spawnSync(
      "xcrun",
      ["simctl", "launch", "--terminate-running-process", target.udid, target.bundleId],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          SIMCTL_CHILD_T3CODE_BOOTSTRAP_PAIRING_URL: pairingUrl,
        },
      },
    );
    if (simLaunch.status !== 0) {
      console.error(`[pair] simctl launch failed:\n${simLaunch.stderr || simLaunch.stdout}`);
      process.exit(1);
    }
  } else {
    const envPayload = JSON.stringify({ T3CODE_BOOTSTRAP_PAIRING_URL: pairingUrl });
    const launch = NodeChildProcess.spawnSync(
      "xcrun",
      [
        "devicectl",
        "device",
        "process",
        "launch",
        "--device",
        target.udid,
        "--terminate-existing",
        "-e",
        envPayload,
        target.bundleId,
      ],
      { encoding: "utf8" },
    );
    if (launch.status !== 0) {
      const combined = `${launch.stdout ?? ""}\n${launch.stderr ?? ""}`;
      const lockedOrOffline =
        isCoreDeviceLockedError(combined) || isCoreDeviceOfflineError(combined);
      if (lockedOrOffline && options.queueIfLocked) {
        queuePendingPair(customHome, target.id, {
          label: sessionLabel,
          tailscale: options.tailscale,
          ...(baseUrl ? { host: baseUrl } : {}),
        });
        console.log(
          `[pair] ${target.label} is currently ${isCoreDeviceLockedError(combined) ? "locked" : "offline"}. Queued auto-pair in ~/.t3-custom/fleet/state.json — com.t3code.fleet-watch will automatically pair it within 60s of unlock.`,
        );
        return;
      }
      if (isCoreDeviceLockedError(combined)) {
        console.error(
          `[pair] ${target.label} locked before launch. Unlock it and re-run \`vp run pair:device -- --device ${target.id} --tailscale\`.`,
        );
        process.exit(2);
      }
      console.error(`[pair] devicectl launch failed:\n${combined.trim()}`);
      process.exit(1);
    }
  }

  console.log(
    `[pair] Waiting up to ${options.waitSeconds}s for ${target.label} DPoP session on M5...`,
  );
  const deadlineMs = Date.now() + options.waitSeconds * 1_000;
  while (Date.now() < deadlineMs) {
    const sessions = queryActiveAuthSessions(customHome);
    const matched =
      findNewPairedSession(sessions, {
        issuedAfterIso: startedAtIso,
        expectedLabel: sessionLabel,
      }) ??
      findNewPairedSession(sessions, {
        issuedAfterIso: startedAtIso,
        expectedLabel: "",
      });
    if (matched) {
      console.log("[pair] Verified live paired session on M5:");
      console.log(
        `  session_id=${matched.session_id} method=${matched.method} label=${matched.client_label} os=${matched.client_os} ip=${matched.client_ip_address} last_connected_at=${matched.last_connected_at} expires_at=${matched.expires_at}`,
      );
      return;
    }
    await sleep(1_000);
  }

  console.error(
    `[pair] Timed out after ${options.waitSeconds}s waiting for ${target.label} to complete DPoP exchange with M5. Check that ${target.label} is on the same Wi-Fi network as M5 (${redactPairingUrl(pairingUrl)}).`,
  );
  process.exit(1);
}

main().catch((error) => {
  console.error(`[pair] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
