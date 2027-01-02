#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { checkDeviceDictationGate } from "./lib/dictation-gate.mjs";
import {
  APPLE_SIGNING_CONFIG,
  buildFleetWatchLaunchAgentPlist,
  buildInstalledDevicesManifest,
  createFleetDevices,
  evaluateFleetSyncPlan,
  formatFleetSummaryTable,
  isPendingFleetStatus,
  isProfileCoveringDevices,
  parseDevicectlAppsJson,
  parseDevicectlDevicesJson,
  parseProvisioningProfilePlistXml,
  patchPbxprojSigningProfiles,
  reconcileEntitlementsAppGroups,
  resolveFleetPaths,
  selectFleetTargets,
  stampPlistBundleVersion,
} from "./lib/fleet-config.mjs";
import {
  DEFAULT_DEPLOY_LOCK_MAX_AGE_MS,
  deployMacAppToRemoteHost as streamMacAppToRemoteHost,
  isDeviceLockActive,
  withDeviceLock,
} from "./lib/fleet-deploy.mjs";
import {
  cleanupBundlePath,
  evaluateRestartNeed,
  isRunningInsideMacApp,
  listRunningMacAppProcesses,
  readAutoResumeReadiness,
  recoverPendingM5Swap,
  resolveInstalledBundleMtimeMs,
  restartInstalledMacApp,
  scheduleDetachedMacAppRestart,
} from "./lib/mac-app-restart.mjs";
import {
  findHeldChangesInApp,
  heldChangesMessage,
  refuseHeldApp,
  refuseHeldChanges,
} from "./lib/held-changes.mjs";
import { ensurePatchedPackages, isIosProjectStale } from "./lib/patched-packages.mjs";

const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const mobileRoot = NodePath.join(repoRoot, "apps", "mobile");
const mobileIosRoot = NodePath.join(mobileRoot, "ios");
const mobileDerivedData = NodePath.join(mobileIosRoot, "build", "custom-release");
const mobileBuiltAppPath = NodePath.join(
  mobileDerivedData,
  "Build",
  "Products",
  "Release-iphoneos",
  "T3Code.app",
);

function parseFlagValue(args, flag) {
  const index = args.indexOf(flag);
  if (index === -1) return "";
  const next = args[index + 1];
  if (next && !next.startsWith("-")) return next;
  return "";
}

function parseCliArgs(argv) {
  const only = parseFlagValue(argv, "--only");
  const rawRestartDelay = parseFlagValue(argv, "--restart-delay");
  const parsedDelay = rawRestartDelay ? Number(rawRestartDelay) : 3_000;
  return {
    help: argv.includes("-h") || argv.includes("--help"),
    status: argv.includes("--status"),
    sync: argv.includes("--sync"),
    json: argv.includes("--json"),
    checkProfiles: argv.includes("--check-profiles"),
    writeWatchPlist: argv.includes("--write-watch-plist"),
    loadWatch: argv.includes("--load-watch"),
    skipBuild: argv.includes("--skip-build"),
    skipMacBuild: argv.includes("--skip-mac-build"),
    skipMobileBuild: argv.includes("--skip-mobile-build"),
    skipMobileVerify: argv.includes("--skip-mobile-verify"),
    cleanPrebuild: argv.includes("--clean-prebuild"),
    noRestart: argv.includes("--no-restart") || process.env.T3CODE_DESKTOP_NO_RESTART === "1",
    noM5Restart: argv.includes("--no-m5-restart"),
    swapM5: argv.includes("--swap-m5"),
    forceWhileDictating: argv.includes("--force-while-dictating"),
    allowPending: argv.includes("--allow-pending"),
    noM5q: argv.includes("--no-m5q"),
    only,
    restartDelayMs: Number.isFinite(parsedDelay) ? Math.max(0, parsedDelay) : 3_000,
  };
}

function printHelp() {
  console.log(`install-fleet — build, sign, install, and verify T3 Code across all 7 devices

Targets (default: all 7):
  m5            This M5 Mac mini (/Applications/T3 Code (Custom).app, restarted strictly LAST)
  oldmini       Old Mac mini over SSH (oldmini / mini-ocr)
  laptop        Personal MacBook over SSH (laptop-self / laptop)
  work-macbook  Work MacBook over SSH (work / work-tunnel)
  iphone        Michael's iPhone (00008150-001915CC0178401C)
  ipad          Michael's iPad (00008103-001944E83E60801E)
  vision-pro    Michael's Apple Vision Pro (00008142-0009684021F1401C)

Usage:
  node scripts/install-fleet.mjs [options]

Modes:
  (default)             Build and deploy to all 7 devices (M5 restart strictly last)
  --status              Read-only live status audit across all 7 devices
  --sync                Install pinned latest build onto any pending/sleeping devices
  --check-profiles      Verify/refresh 3-device Apple provisioning profiles only
  --write-watch-plist   Write ~/Library/LaunchAgents/com.t3code.fleet-watch.plist
  --load-watch          Write and load/bootstrap com.t3code.fleet-watch via launchctl

Options:
  --only <csv>          Limit targets (escape hatch, e.g. iphone,ipad,vision-pro)
  --skip-build          Skip both Mac and mobile builds; re-install latest artifacts
  --skip-mac-build      Skip Mac desktop build
  --skip-mobile-build   Skip iOS/iPadOS/Vision Pro Xcode build
  --clean-prebuild      Run expo prebuild --clean + pod install before Xcode build
  --no-restart          Skip restarting remote Macs and M5
  --no-m5-restart       Restart remote Macs normally, skip restarting M5
  --swap-m5                 With --sync: also swap in the staged M5 build and restart T3 Code
  --force-while-dictating   Manual-only escape hatch: install/restart even if dictation is active
  --restart-delay <ms>      Detached M5 restart delay (default: 3000)
  --allow-pending           Exit 0 when sleeping/busy devices are recorded pending-offline/pending-busy
  --no-m5q              Do not wrap heavy builds with m5q
  --json                Output machine-readable JSON (with --status)
`);
}

function commandExists(name) {
  const check = NodeChildProcess.spawnSync("which", [name], { encoding: "utf8" });
  return check.status === 0 && Boolean(check.stdout?.trim());
}

function resolveCommandWithM5q(command, args, { useM5q, buildClass = "release" }) {
  if (useM5q && !process.env.M5Q_LEASE_ID && commandExists("m5q")) {
    return {
      command: "m5q",
      args: ["run", "--class", buildClass, "--", command, ...args],
    };
  }
  return { command, args };
}

function runSync(command, args, options = {}) {
  const result = NodeChildProcess.spawnSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
    ...options,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0 && !options.allowFailure) {
    const stderr = (result.stderr ?? "").trim();
    const stdout = (result.stdout ?? "").trim();
    const detail = stderr || stdout || `exit ${result.status}`;
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.status}): ${detail.slice(-800)}`,
    );
  }
  return result;
}

function readJsonFile(filePath, fallback = null) {
  try {
    return JSON.parse(NodeFS.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, value) {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp.${process.pid}`;
  NodeFS.writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  NodeFS.renameSync(tempPath, filePath);
}

function reportInstalledDevicesManifest(paths, allDevices, state) {
  if (!state || !paths?.installedDevicesPath) return null;
  const manifest = buildInstalledDevicesManifest(allDevices, state);
  writeJsonAtomic(paths.installedDevicesPath, manifest);
  return manifest;
}

function saveFleetState(paths, allDevices, state) {
  writeJsonAtomic(paths.statePath, state);
  return reportInstalledDevicesManifest(paths, allDevices, state);
}

function appendJournal(journalPath, row) {
  try {
    NodeFS.mkdirSync(NodePath.dirname(journalPath), { recursive: true });
    NodeFS.appendFileSync(
      journalPath,
      `${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`,
      "utf8",
    );
  } catch {
    // Non-fatal diagnostic log
  }
}

function hasRunningDevicectlInstall(udid) {
  const ps = NodeChildProcess.spawnSync("ps", ["-axo", "pid=,args="], { encoding: "utf8" });
  if (ps.status !== 0 || !ps.stdout) return false;
  const target = udid.toUpperCase();
  for (const line of ps.stdout.split("\n")) {
    if (!line.includes("devicectl") || !line.includes("device install app")) continue;
    if (line.toUpperCase().includes(target)) return true;
  }
  return false;
}

function resolveGitRevision() {
  const head = NodeChildProcess.spawnSync("git", ["rev-parse", "--short", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  const sha = head.status === 0 ? head.stdout.trim() : "unknown";
  const dirty = NodeChildProcess.spawnSync("git", ["status", "--porcelain"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  const isDirty = dirty.status === 0 && dirty.stdout.trim().length > 0;
  return isDirty ? `${sha}-dirty` : sha;
}

function nextMonotonicMobileBuildNumber(buildNumberPath, currentInstalledNumbers = []) {
  let stored = 1;
  try {
    const raw = NodeFS.readFileSync(buildNumberPath, "utf8").trim();
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      stored = parsed;
    }
  } catch {
    // First fleet build
  }
  const maxInstalled = currentInstalledNumbers.reduce((acc, value) => {
    const parsed = Number.parseInt(String(value ?? ""), 10);
    return Number.isFinite(parsed) && parsed > acc ? parsed : acc;
  }, 1);
  const next = Math.max(stored, maxInstalled) + 1;
  NodeFS.mkdirSync(NodePath.dirname(buildNumberPath), { recursive: true });
  NodeFS.writeFileSync(buildNumberPath, `${next}\n`, "utf8");
  return String(next);
}

function readBundlePlistField(appPath, field) {
  const plistPath = NodePath.join(appPath, "Info.plist");
  const macPlistPath = NodePath.join(appPath, "Contents", "Info.plist");
  const target = NodeFS.existsSync(plistPath)
    ? plistPath
    : NodeFS.existsSync(macPlistPath)
      ? macPlistPath
      : null;
  if (!target) return null;
  const result = NodeChildProcess.spawnSync(
    "plutil",
    ["-extract", field, "raw", "-o", "-", target],
    { encoding: "utf8" },
  );
  if (result.status !== 0) return null;
  return result.stdout.trim() || null;
}

function decodeProvisioningProfileFile(filePath) {
  const decoded = NodeChildProcess.spawnSync("security", ["cms", "-D", "-i", filePath], {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  if (decoded.status !== 0 || !decoded.stdout) {
    return null;
  }
  return parseProvisioningProfilePlistXml(decoded.stdout);
}

function findMatchingLocalProfile(
  profileDirs,
  { teamId, appId, requiredUdids, preferManual = true },
) {
  const candidates = [];
  const seen = new Set();
  for (const dir of profileDirs) {
    if (!NodeFS.existsSync(dir)) continue;
    for (const file of NodeFS.readdirSync(dir)) {
      if (!file.endsWith(".mobileprovision")) continue;
      const fullPath = NodePath.join(dir, file);
      if (seen.has(file)) continue;
      seen.add(file);
      const profile = decodeProvisioningProfileFile(fullPath);
      if (!profile) continue;
      const check = isProfileCoveringDevices(profile, { teamId, appId, requiredUdids });
      if (!check.ok) continue;
      candidates.push({
        filePath: fullPath,
        profile,
        check,
        isManual: profile.IsXcodeManaged !== true,
        creationMs: Date.parse(String(profile.CreationDate ?? "")) || 0,
      });
    }
  }
  candidates.sort((a, b) => {
    if (preferManual && a.isManual !== b.isManual) return a.isManual ? -1 : 1;
    return b.creationMs - a.creationMs;
  });
  return candidates[0] ?? null;
}

function ensureThreeDeviceProfiles(devices, paths) {
  const appleDevices = devices.filter((d) => d.udid && d.ascDeviceId);
  const requiredUdids = appleDevices.map((d) => d.udid);
  const ascDeviceIds = appleDevices.map((d) => d.ascDeviceId).join(",");
  const resolved = {};

  for (const spec of APPLE_SIGNING_CONFIG.profiles) {
    const localMatch = findMatchingLocalProfile(paths.profileDirs, {
      teamId: APPLE_SIGNING_CONFIG.teamId,
      appId: spec.bundleId,
      requiredUdids,
      preferManual: true,
    });
    if (localMatch && localMatch.isManual) {
      resolved[spec.bundleId] = {
        role: spec.role,
        name: localMatch.check.name,
        uuid: localMatch.check.uuid,
        expiresAtIso: localMatch.check.expiresAtIso,
        applicationGroups:
          localMatch.profile.Entitlements?.["com.apple.security.application-groups"] ?? [],
        source: "local-verified",
      };
      continue;
    }

    if (!commandExists("asc")) {
      throw new Error(
        `No valid 3-device provisioning profile found locally for ${spec.bundleId} (required UDIDs: ${requiredUdids.join(", ")}) and asc CLI is not available.`,
      );
    }

    const today = new Date().toISOString().slice(0, 10);
    const suffix = NodeCrypto.randomBytes(2).toString("hex");
    const profileName = `${spec.namePrefix} ${today}-${suffix}`;
    console.log(`[fleet] Creating 3-device provisioning profile "${profileName}" via asc...`);
    const createdOut = runSync("asc", [
      "profiles",
      "create",
      "--name",
      profileName,
      "--profile-type",
      "IOS_APP_DEVELOPMENT",
      "--bundle",
      spec.ascBundleId,
      "--certificate",
      APPLE_SIGNING_CONFIG.ascCertId,
      "--device",
      ascDeviceIds,
      "--output",
      "json",
    ]);
    const ascProfileId = JSON.parse(createdOut.stdout)?.data?.id;
    if (!ascProfileId) {
      throw new Error(`asc profiles create returned no profile ID for ${spec.bundleId}`);
    }

    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-fleet-profile-"));
    try {
      const tmpFile = NodePath.join(tmpDir, `${spec.role}.mobileprovision`);
      runSync("asc", ["profiles", "download", "--id", ascProfileId, "--output", tmpFile]);
      const decoded = decodeProvisioningProfileFile(tmpFile);
      const verified = isProfileCoveringDevices(decoded, {
        teamId: APPLE_SIGNING_CONFIG.teamId,
        appId: spec.bundleId,
        requiredUdids,
      });
      if (!verified.ok) {
        throw new Error(
          `Downloaded profile ${profileName} failed coverage check (${verified.reason}).`,
        );
      }
      for (const dir of paths.profileDirs) {
        NodeFS.mkdirSync(dir, { recursive: true });
        NodeFS.copyFileSync(tmpFile, NodePath.join(dir, `${verified.uuid}.mobileprovision`));
      }
      resolved[spec.bundleId] = {
        role: spec.role,
        name: verified.name,
        uuid: verified.uuid,
        expiresAtIso: verified.expiresAtIso,
        applicationGroups: decoded?.Entitlements?.["com.apple.security.application-groups"] ?? [],
        source: "asc-created",
      };
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  return resolved;
}

function listPhysicalDevicesViaDevicectl() {
  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-fleet-devices-"));
  try {
    const outFile = NodePath.join(tmpDir, "devices.json");
    runSync("xcrun", ["devicectl", "list", "devices", "--json-output", outFile], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    return parseDevicectlDevicesJson(NodeFS.readFileSync(outFile, "utf8"));
  } finally {
    NodeFS.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function readInstalledAppOnDevice(udid, bundleId) {
  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-fleet-apps-"));
  try {
    const outFile = NodePath.join(tmpDir, "apps.json");
    const result = runSync(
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
        outFile,
      ],
      {
        stdio: ["ignore", "pipe", "pipe"],
        allowFailure: true,
        timeout: 30_000,
      },
    );
    if (result.status !== 0 || !NodeFS.existsSync(outFile)) {
      return {
        ok: false,
        error: (result.stderr || result.stdout || "unread").trim().slice(0, 240),
      };
    }
    const app = parseDevicectlAppsJson(NodeFS.readFileSync(outFile, "utf8"), bundleId);
    return { ok: true, app };
  } finally {
    NodeFS.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function pinArtifactAtomically(sourceAppPath, destAppPath) {
  NodeFS.mkdirSync(NodePath.dirname(destAppPath), { recursive: true });
  const stagingPath = `${destAppPath}.staging.${process.pid}`;
  const backupPath = `${destAppPath}.backup.${process.pid}`;
  cleanupBundlePath(stagingPath);
  cleanupBundlePath(backupPath);
  try {
    runSync("ditto", [sourceAppPath, stagingPath], { stdio: "inherit" });
    if (NodeFS.existsSync(destAppPath)) {
      NodeFS.renameSync(destAppPath, backupPath);
    }
    NodeFS.renameSync(stagingPath, destAppPath);
    cleanupBundlePath(backupPath);
  } catch (error) {
    if (!NodeFS.existsSync(destAppPath) && NodeFS.existsSync(backupPath)) {
      NodeFS.renameSync(backupPath, destAppPath);
    }
    cleanupBundlePath(stagingPath);
    throw error;
  }
}

function resolveReachableSshHost(sshHosts) {
  for (const host of sshHosts) {
    const probe = NodeChildProcess.spawnSync(
      "ssh",
      ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", host, "hostname"],
      { encoding: "utf8", timeout: 10_000 },
    );
    if (probe.status === 0) {
      return { host, hostname: probe.stdout.trim() };
    }
  }
  return null;
}

function readRemoteMacAppInfo(host, productName) {
  const remotePath = `/Applications/${productName}.app`;
  const cmd = `if [ -d "${remotePath}" ]; then stat -f '%m' "${remotePath}/Contents/Resources/app.asar" 2>/dev/null || stat -f '%m' "${remotePath}"; codesign -dv "${remotePath}" 2>&1 | grep -E "Signed Time|TeamIdentifier" | tr '\\n' ';'; else echo "MISSING"; fi`;
  const result = NodeChildProcess.spawnSync(
    "ssh",
    ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", host, cmd],
    { encoding: "utf8", timeout: 10_000 },
  );
  if (result.status !== 0) return null;
  const lines = result.stdout.trim().split("\n");
  if (lines[0] === "MISSING") return { installed: false };
  return {
    installed: true,
    mtimeEpochSec: Number(lines[0]) || null,
    signatureSummary: lines.slice(1).join(" ").trim(),
  };
}

function ensureLocalAnalyticsCollectorConfig(paths) {
  const tokenPath = NodePath.join(paths.stateDir, "local-analytics-token");
  let token = "";
  try {
    token = NodeFS.readFileSync(tokenPath, "utf8").trim();
  } catch {
    // Created below
  }
  if (token.length < 32) {
    token = NodeCrypto.randomBytes(32).toString("hex");
    NodeFS.mkdirSync(paths.stateDir, { recursive: true, mode: 0o700 });
    NodeFS.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
  }
  const explicitUrl = process.env.T3CODE_LOCAL_ANALYTICS_COLLECTOR_URL?.trim();
  let collectorUrl = explicitUrl;
  if (!collectorUrl) {
    const runtimeState = readJsonFile(NodePath.join(paths.stateDir, "server-runtime.json"), null);
    const port =
      typeof runtimeState?.port === "number" && Number.isInteger(runtimeState.port)
        ? runtimeState.port
        : 3773;
    const tsProbe = NodeChildProcess.spawnSync("tailscale", ["ip", "-4"], {
      encoding: "utf8",
      timeout: 3_000,
    });
    const hostIp =
      tsProbe.status === 0 && tsProbe.stdout.trim()
        ? tsProbe.stdout.trim().split(/\s+/)[0]
        : "100.100.58.69";
    collectorUrl = `http://${hostIp}:${port}/api/local-analytics/ingest`;
  }
  return { collectorUrl, token };
}

function syncLocalAnalyticsConfigToRemoteMac({ host, paths }) {
  try {
    const config = ensureLocalAnalyticsCollectorConfig(paths);
    const encoded = Buffer.from(`${JSON.stringify(config, null, 2)}\n`, "utf8").toString("base64");
    const cmd = `mkdir -p "$HOME/.t3-custom/userdata" && umask 077 && printf '%s' '${encoded}' | /usr/bin/base64 -D > "$HOME/.t3-custom/userdata/local-analytics.json.tmp" && mv "$HOME/.t3-custom/userdata/local-analytics.json.tmp" "$HOME/.t3-custom/userdata/local-analytics.json"`;
    const result = NodeChildProcess.spawnSync(
      "ssh",
      ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", host, cmd],
      { encoding: "utf8", timeout: 15_000 },
    );
    if (result.status !== 0) {
      console.warn(
        `[fleet] Warning: failed to sync local-analytics.json to ${host}: ${(result.stderr || "").trim().slice(0, 160)}`,
      );
    }
  } catch (error) {
    console.warn(
      `[fleet] Warning: failed to sync local-analytics.json to ${host}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function deployMacAppToRemoteHost(options) {
  await streamMacAppToRemoteHost({
    syncAnalytics: syncLocalAnalyticsConfigToRemoteMac,
    ...options,
  });
}

async function installAppleAppOnDevice({ device, appPath, expectedBuildNumber }) {
  if (hasRunningDevicectlInstall(device.udid)) {
    return {
      status: "pending-offline",
      detail: "another devicectl install is already in progress on this device",
    };
  }

  let lastError = "";
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    console.log(
      `[fleet] Installing ${NodePath.basename(appPath)} onto ${device.label} (${device.udid}, attempt ${attempt}/2)...`,
    );
    const result = NodeChildProcess.spawnSync(
      "xcrun",
      [
        "devicectl",
        "device",
        "install",
        "app",
        "--device",
        device.udid,
        appPath,
        "--timeout",
        "180",
      ],
      { encoding: "utf8", timeout: 200_000 },
    );
    if (result.status === 0) {
      const readBack = readInstalledAppOnDevice(device.udid, device.bundleId);
      const observedVersion = readBack.ok ? (readBack.app?.bundleVersion ?? null) : null;
      const observedShort = readBack.ok ? (readBack.app?.version ?? null) : null;
      if (
        expectedBuildNumber &&
        observedVersion &&
        String(observedVersion) !== String(expectedBuildNumber)
      ) {
        return {
          status: "failed",
          observedVersion,
          detail: `installed ok but device read back CFBundleVersion=${observedVersion} (expected ${expectedBuildNumber})`,
        };
      }
      return {
        status: "installed",
        observedVersion: observedVersion ?? expectedBuildNumber ?? null,
        detail: `v${observedShort ?? "?"} (${observedVersion ?? expectedBuildNumber ?? "?"}) verified via devicectl`,
      };
    }

    lastError = ((result.stderr ?? "") + "\n" + (result.stdout ?? "")).trim();
    const looksLocked =
      /CoreDeviceError error 10003|RemotePairingError error 1016|device was still locked|has not been unlocked recently/i.test(
        lastError,
      );
    if (looksLocked) {
      return {
        status: "pending-offline",
        detail: "device locked (unlock device; fleet-watch will auto-install & pair)",
      };
    }
    const looksOffline =
      /CoreDeviceError error 4016|unavailable|not connected|timed out|Cannot connect|CoreDevice.*not available/i.test(
        lastError,
      );
    if (attempt === 1 && looksOffline) {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      continue;
    }
    if (looksOffline) {
      return {
        status: "pending-offline",
        detail: `device unavailable during install: ${lastError.slice(-200)}`,
      };
    }
    break;
  }

  return {
    status: "failed",
    detail: lastError.slice(-300) || "devicectl install failed",
  };
}

function verifyMobileBundleEmbeddedProfiles(appPath, allDevices) {
  const requiredUdids = allDevices.filter((d) => d.udid).map((d) => d.udid);
  const targetsToVerify = [
    {
      label: NodePath.basename(appPath),
      bundlePath: appPath,
      expectedAppId: APPLE_SIGNING_CONFIG.bundleId,
    },
  ];

  const pluginsDir = NodePath.join(appPath, "PlugIns");
  if (NodeFS.existsSync(pluginsDir)) {
    const appexEntries = NodeFS.readdirSync(pluginsDir)
      .filter((name) => name.endsWith(".appex"))
      .sort();
    for (const appexName of appexEntries) {
      const appexPath = NodePath.join(pluginsDir, appexName);
      const spec = APPLE_SIGNING_CONFIG.profiles.find(
        (profile) => `${profile.targetName}.appex` === appexName,
      );
      const expectedAppId =
        spec?.bundleId ?? readBundlePlistField(appexPath, "CFBundleIdentifier") ?? "";
      if (!expectedAppId) {
        throw new Error(
          `Could not determine CFBundleIdentifier for embedded extension ${appexPath}`,
        );
      }
      targetsToVerify.push({
        label: appexName,
        bundlePath: appexPath,
        expectedAppId,
      });
    }
  }

  for (const target of targetsToVerify) {
    const profilePath = NodePath.join(target.bundlePath, "embedded.mobileprovision");
    const profile = decodeProvisioningProfileFile(profilePath);
    const coverage = isProfileCoveringDevices(profile, {
      teamId: APPLE_SIGNING_CONFIG.teamId,
      appId: target.expectedAppId,
      requiredUdids,
    });
    if (!coverage.ok) {
      throw new Error(
        `Embedded provisioning profile for ${target.label} (${target.expectedAppId}) failed 3-device verification: ${coverage.reason}`,
      );
    }
  }

  runSync("codesign", ["--verify", "--deep", "--strict", appPath], {
    stdio: "inherit",
  });
}

function verifyMobileBundleKeychainGate(appPath, previousAppPath = null) {
  const scriptPath = NodePath.join(repoRoot, "scripts", "verify-mobile-post-install.mjs");
  const args = [scriptPath, "--bundle-only", "--app", appPath];
  if (previousAppPath && NodeFS.existsSync(previousAppPath) && previousAppPath !== appPath) {
    args.push("--previous-app", previousAppPath);
  }
  runSync(process.execPath, args, { stdio: "inherit" });
}

function runPostInstallMobileVerify({ appPath, skipDevices = false, waitServerMs = 30_000 }) {
  const scriptPath = NodePath.join(repoRoot, "scripts", "verify-mobile-post-install.mjs");
  const args = [scriptPath, "--wait-server-ms", String(waitServerMs)];
  if (appPath && NodeFS.existsSync(appPath)) {
    args.push("--app", appPath);
  }
  if (skipDevices) {
    args.push("--skip-devices");
  }
  console.log(
    "[fleet] Post-install check: verifying mobile bundle Keychain + live threads & providers...",
  );
  const res = NodeChildProcess.spawnSync(process.execPath, args, { stdio: "inherit" });
  return res.status === 0;
}

function buildMobileIosRelease({
  allDevices,
  paths,
  profilesByBundleId,
  mobileBuildNumber,
  cleanPrebuild,
  useM5q,
}) {
  const workspacePath = NodePath.join(mobileIosRoot, "T3Code.xcworkspace");
  const pbxprojPath = NodePath.join(mobileIosRoot, "T3Code.xcodeproj", "project.pbxproj");

  ensurePatchedPackages(repoRoot);
  if (
    cleanPrebuild ||
    !NodeFS.existsSync(workspacePath) ||
    isIosProjectStale(repoRoot, mobileIosRoot)
  ) {
    console.log("[fleet] Running Expo iOS prebuild + pod install...");
    const prebuildEnv = {
      ...process.env,
      APP_VARIANT: "production",
      EXPO_NO_GIT_STATUS: "1",
      T3CODE_IOS_TEAM_ID: APPLE_SIGNING_CONFIG.teamId,
      T3CODE_IOS_BUNDLE_ID: APPLE_SIGNING_CONFIG.bundleId,
    };
    const prebuildCmd = resolveCommandWithM5q(
      "vp",
      ["exec", "expo", "prebuild", "--clean", "--platform", "ios", "--no-install"],
      { useM5q, buildClass: "release" },
    );
    runSync(prebuildCmd.command, prebuildCmd.args, {
      cwd: mobileRoot,
      env: prebuildEnv,
      stdio: "inherit",
    });
    runSync("pod", ["install"], {
      cwd: mobileIosRoot,
      env: prebuildEnv,
      stdio: "inherit",
    });
  }

  if (!NodeFS.existsSync(pbxprojPath)) {
    throw new Error(`Missing Xcode project at ${pbxprojPath}`);
  }

  // Ensure all 3 targets point to verified 3-device manual provisioning profiles.
  const profileNameByBundleId = Object.fromEntries(
    Object.entries(profilesByBundleId).map(([bundleId, info]) => [bundleId, info.name]),
  );
  const originalPbxproj = NodeFS.readFileSync(pbxprojPath, "utf8");
  const patchedPbxproj = patchPbxprojSigningProfiles(originalPbxproj, profileNameByBundleId, {
    teamId: APPLE_SIGNING_CONFIG.teamId,
  });
  if (patchedPbxproj.updatedBlocks > 0) {
    NodeFS.writeFileSync(pbxprojPath, patchedPbxproj.text, "utf8");
    console.log(
      `[fleet] Patched ${patchedPbxproj.updatedBlocks} Xcode build configuration(s) in project.pbxproj with 3-device profiles.`,
    );
  }

  // Stamp monotonic CFBundleVersion onto app + extension Info.plists before compiling so devicectl
  // read-back can unambiguously prove every device received this exact build.
  const infoPlistCandidates = [
    NodePath.join(mobileIosRoot, "T3Code", "Info.plist"),
    NodePath.join(mobileIosRoot, "ExpoWidgetsTarget", "Info.plist"),
    NodePath.join(mobileIosRoot, "expo-sharing-extension", "Info.plist"),
  ];
  for (const plistPath of infoPlistCandidates) {
    if (!NodeFS.existsSync(plistPath)) continue;
    const raw = NodeFS.readFileSync(plistPath, "utf8");
    const stamped = stampPlistBundleVersion(raw, mobileBuildNumber);
    if (stamped.changed) {
      NodeFS.writeFileSync(plistPath, stamped.text, "utf8");
    }
  }

  // Reconcile generated .entitlements App Groups with the active 3-device profiles so
  // expo prebuild --clean succeeds even before App Group containers are bound in Developer Portal.
  for (const spec of APPLE_SIGNING_CONFIG.profiles) {
    const entitlementsPath = NodePath.join(
      mobileIosRoot,
      spec.targetName,
      `${spec.targetName}.entitlements`,
    );
    if (!NodeFS.existsSync(entitlementsPath)) continue;
    const allowedGroups = profilesByBundleId[spec.bundleId]?.applicationGroups ?? [];
    const raw = NodeFS.readFileSync(entitlementsPath, "utf8");
    const reconciled = reconcileEntitlementsAppGroups(raw, allowedGroups);
    if (reconciled.changed) {
      NodeFS.writeFileSync(entitlementsPath, reconciled.text, "utf8");
      console.log(
        `[fleet] Reconciled ${spec.targetName}.entitlements (removed unsupported App Group(s): ${reconciled.removed.join(", ") || "empty"} for profile "${profilesByBundleId[spec.bundleId]?.name ?? spec.bundleId}").`,
      );
    }
  }

  console.log(
    `[fleet] Building iOS/iPadOS/Vision Pro Release app (CFBundleVersion=${mobileBuildNumber})...`,
  );
  const xcodeJobs = Number.parseInt(process.env.T3CODE_XCODE_JOBS ?? "", 10);
  const xcodeArgs = [
    "-workspace",
    workspacePath,
    "-scheme",
    "T3Code",
    "-configuration",
    "Release",
    "-destination",
    "generic/platform=iOS",
    "-derivedDataPath",
    mobileDerivedData,
    ...(Number.isFinite(xcodeJobs) && xcodeJobs > 0 ? ["-jobs", String(xcodeJobs)] : []),
    `CURRENT_PROJECT_VERSION=${mobileBuildNumber}`,
    "build",
  ];
  const xcodeCmd = resolveCommandWithM5q("xcodebuild", xcodeArgs, {
    useM5q,
    buildClass: "release",
  });
  runSync(xcodeCmd.command, xcodeCmd.args, {
    cwd: mobileIosRoot,
    env: {
      ...process.env,
      APP_VARIANT: "production",
      T3CODE_IOS_TEAM_ID: APPLE_SIGNING_CONFIG.teamId,
      T3CODE_IOS_BUNDLE_ID: APPLE_SIGNING_CONFIG.bundleId,
    },
    stdio: "inherit",
  });

  if (!NodeFS.existsSync(mobileBuiltAppPath)) {
    throw new Error(`Expected built mobile app not found at ${mobileBuiltAppPath}`);
  }

  // Verify embedded provisioning profiles on T3Code.app + all PlugIns/*.appex cover all 3 Apple devices.
  verifyMobileBundleEmbeddedProfiles(mobileBuiltAppPath, allDevices);

  const pinnedIosApp = NodePath.join(paths.latestDir, "ios", "T3Code.app");
  // Fail closed before pinning if Keychain access groups regressed (e.g. dropped legacy group).
  verifyMobileBundleKeychainGate(
    mobileBuiltAppPath,
    NodeFS.existsSync(pinnedIosApp) ? pinnedIosApp : null,
  );
  pinArtifactAtomically(mobileBuiltAppPath, pinnedIosApp);
  console.log(`[fleet] Verified & pinned signed mobile build -> ${pinnedIosApp}`);
  return {
    appPath: pinnedIosApp,
    bundleVersion: readBundlePlistField(pinnedIosApp, "CFBundleVersion") ?? mobileBuildNumber,
    shortVersion: readBundlePlistField(pinnedIosApp, "CFBundleShortVersionString") ?? "2.3.0",
  };
}

function resolveStableNodePath() {
  const candidates = [
    "/opt/homebrew/bin/node",
    NodePath.join(
      NodeOS.homedir(),
      "Library",
      "Application Support",
      "fnm",
      "aliases",
      "default",
      "bin",
      "node",
    ),
    "/usr/local/bin/node",
  ];
  for (const candidate of candidates) {
    if (NodeFS.existsSync(candidate) && !candidate.includes("fnm_multishells")) {
      return candidate;
    }
  }
  if (!process.execPath.includes("fnm_multishells")) {
    return process.execPath;
  }
  throw new Error("Could not find a stable non-fnm_multishells node binary for LaunchAgent.");
}

function handleWriteWatchPlist(paths, { load }) {
  const nodePath = resolveStableNodePath();
  const scriptPath = NodePath.join(repoRoot, "scripts", "install-fleet.mjs");
  const plistXml = buildFleetWatchLaunchAgentPlist({
    label: paths.launchAgentLabel,
    nodePath,
    scriptPath,
    repoRoot,
    logPath: paths.watchLogPath,
    startIntervalSeconds: 60,
    homeDir: NodeOS.homedir(),
  });
  NodeFS.mkdirSync(NodePath.dirname(paths.launchAgentPath), { recursive: true });
  NodeFS.mkdirSync(paths.watchLogDir, { recursive: true });
  NodeFS.writeFileSync(paths.launchAgentPath, plistXml, "utf8");
  runSync("plutil", ["-lint", paths.launchAgentPath], { stdio: "inherit" });
  console.log(`[fleet] Wrote LaunchAgent plist -> ${paths.launchAgentPath} (node: ${nodePath})`);

  if (load) {
    const uid = typeof process.getuid === "function" ? process.getuid() : "";
    const domain = `gui/${uid}`;
    runSync("launchctl", ["bootout", `${domain}/${paths.launchAgentLabel}`], {
      allowFailure: true,
      stdio: "ignore",
    });
    runSync("launchctl", ["bootstrap", domain, paths.launchAgentPath], { stdio: "inherit" });
    console.log(`[fleet] Bootstrapped ${domain}/${paths.launchAgentLabel}.`);
  } else {
    console.log("[fleet] LaunchAgent written but NOT loaded (pass --load-watch to bootstrap).");
  }
}

async function runStatusMode(devices, paths, { asJson }) {
  const state = readJsonFile(paths.statePath, null);
  const physicalMap = listPhysicalDevicesViaDevicectl();
  const rows = [];

  for (const device of devices) {
    const saved = state?.devices?.[device.id] ?? null;
    if (device.role === "macos-local") {
      const appPath = `/Applications/${device.productName}.app`;
      const exists = NodeFS.existsSync(appPath);
      const mtimeMs = exists ? resolveInstalledBundleMtimeMs(appPath) : null;
      let running = null;
      let scanError = null;
      try {
        running = listRunningMacAppProcesses(appPath, device.productName);
      } catch (error) {
        scanError = error instanceof Error ? error.message : String(error);
      }
      const restartDecision = running
        ? evaluateRestartNeed({
            runningProcesses: running,
            bundleMtimeMs: mtimeMs,
          })
        : null;
      const runningLabel = running
        ? running.length > 0
          ? `pid ${running.map((p) => p.pid).join(",")}`
          : "no"
        : `unknown (${scanError})`;
      const isPendingSwap = saved?.status === "pending-swap";
      const isPendingBusy = saved?.status === "pending-busy";
      rows.push({
        id: device.id,
        label: device.label,
        target: appPath,
        status: isPendingBusy
          ? "pending-busy"
          : isPendingSwap
            ? "pending-swap"
            : exists
              ? saved?.installedBuildId === state?.desiredBuildId && state?.desiredBuildId
                ? "installed"
                : "present"
              : "missing",
        build:
          isPendingBusy || isPendingSwap
            ? (saved?.pendingBuildId ?? saved?.installedBuildId ?? "-")
            : (saved?.installedBuildId ??
              (mtimeMs ? new Date(mtimeMs).toISOString().slice(0, 16) : "-")),
        detail: isPendingBusy
          ? `${saved?.detail || "deferred while dictating"} (running=${runningLabel})`
          : isPendingSwap
            ? `${saved?.detail || "staged; awaiting swap"} (running=${runningLabel})`
            : exists
              ? `running=${runningLabel}${restartDecision ? ` (${restartDecision.reason})` : ""}`
              : "app missing",
      });
    } else if (device.role === "macos-remote") {
      const reachable = resolveReachableSshHost(device.sshHosts);
      const isPendingBusy =
        saved?.status === "pending-busy" &&
        (!state?.desiredBuildId || saved?.installedBuildId !== state.desiredBuildId);
      if (!reachable) {
        rows.push({
          id: device.id,
          label: device.label,
          target: device.sshHosts.join("/"),
          status:
            saved?.status === "pending-busy"
              ? "pending-busy"
              : saved?.status === "pending-offline"
                ? "pending-offline"
                : "offline",
          build: saved?.installedBuildId ?? "-",
          detail:
            saved?.status === "pending-busy"
              ? saved.detail || "deferred while dictating"
              : "SSH unreachable",
        });
      } else {
        const remoteInfo = readRemoteMacAppInfo(reachable.host, device.productName);
        rows.push({
          id: device.id,
          label: device.label,
          target: `${reachable.host} (${reachable.hostname})`,
          status: isPendingBusy
            ? "pending-busy"
            : saved?.installedBuildId === state?.desiredBuildId && state?.desiredBuildId
              ? "installed"
              : remoteInfo?.installed
                ? "online"
                : "missing",
          build:
            saved?.installedBuildId ??
            (remoteInfo?.mtimeEpochSec
              ? new Date(remoteInfo.mtimeEpochSec * 1000).toISOString().slice(0, 16)
              : "-"),
          detail: isPendingBusy
            ? saved?.detail || "deferred while dictating"
            : remoteInfo?.signatureSummary || "reachable",
        });
      }
    } else {
      const live = physicalMap.get(device.udid.toUpperCase());
      const isPendingBusy =
        saved?.status === "pending-busy" &&
        (!state?.desiredBuildId || saved?.installedBuildId !== state.desiredBuildId);
      if (!live) {
        rows.push({
          id: device.id,
          label: device.label,
          target: device.udid,
          status: "unpaired",
          build: "-",
          detail: "not listed by devicectl",
        });
      } else if (!live.reachable) {
        rows.push({
          id: device.id,
          label: device.label,
          target: device.udid,
          status:
            saved?.status === "pending-busy"
              ? "pending-busy"
              : saved?.status === "pending-offline"
                ? "pending-offline"
                : "offline",
          build: saved?.observedVersion ?? "-",
          detail: `tunnel=${live.tunnelState}, boot=${live.bootState}, lastSeen=${live.lastConnectionDate ?? "unknown"}`,
        });
      } else {
        const appInfo = readInstalledAppOnDevice(device.udid, device.bundleId);
        const app = appInfo.ok ? appInfo.app : null;
        rows.push({
          id: device.id,
          label: device.label,
          target: device.udid,
          status: isPendingBusy
            ? "pending-busy"
            : saved?.installedBuildId === state?.desiredBuildId && state?.desiredBuildId
              ? "installed"
              : app
                ? "online"
                : "not-installed",
          build: app ? `${app.version} (${app.bundleVersion})` : "-",
          detail: isPendingBusy
            ? saved?.detail || "deferred while dictating"
            : app
              ? `tunnel=${live.tunnelState}, slot=${device.artifactSlot}`
              : appInfo.ok
                ? `no ${device.bundleId} installed (tunnel=${live.tunnelState})`
                : `unread: ${appInfo.error}`,
        });
      }
    }
  }

  if (asJson) {
    console.log(
      JSON.stringify({ desiredBuildId: state?.desiredBuildId ?? null, state, rows }, null, 2),
    );
    return;
  }
  console.log(
    `[fleet] Desired build: ${state?.desiredBuildId ?? "(none yet)"} | Mobile CFBundleVersion: ${state?.mobileBuildNumber ?? "-"}`,
  );
  console.log(formatFleetSummaryTable(rows));
}

async function runSyncMode(allDevices, paths, { swapM5, forceWhileDictating = false }) {
  // Restarting M5 interrupts every agent running on it, so the unattended fleet-watch job
  // (plain --sync) must never do it; a staged M5 build waits for an explicit --swap-m5.
  const devices = swapM5 ? allDevices : allDevices.filter((d) => d.role !== "macos-local");
  // Never race with an active install-fleet deploy (whose Step 1 records M5 pending-swap early).
  const deployLock = readJsonFile(NodePath.join(paths.locksDir, "deploy.lock"), null);
  if (
    isDeviceLockActive(deployLock, {
      maxAgeMs: DEFAULT_DEPLOY_LOCK_MAX_AGE_MS,
    }).active
  ) {
    return;
  }

  const state = readJsonFile(paths.statePath, null);
  const plan = evaluateFleetSyncPlan(
    state,
    devices.map((d) => d.id),
  );
  const pendingPairIds = Object.keys(state?.pendingPairs ?? {}).filter((id) =>
    devices.some((d) => d.id === id && Boolean(d.udid)),
  );
  // Fast-path exit when every device already matches desiredBuildId and no auto-pair is queued.
  if (!plan.needsWork && pendingPairIds.length === 0) {
    return;
  }

  let changed = false;
  const heldBack = (device, appPath) => {
    const found = findHeldChangesInApp(appPath);
    if (found.length === 0) return false;
    const detail = heldChangesMessage(found);
    if (state.devices?.[device.id]?.detail !== detail) {
      state.devices[device.id] = { ...state.devices[device.id], detail };
      changed = true;
      appendJournal(paths.watchJournalPath, {
        event: "held-back",
        deviceId: device.id,
        buildId: state.desiredBuildId,
        detail,
      });
    }
    return true;
  };
  const pendingAppleDeviceIds = new Set([
    ...devices.filter((d) => plan.pendingIds.includes(d.id) && Boolean(d.udid)).map((d) => d.id),
    ...pendingPairIds,
  ]);
  const physicalMap =
    pendingAppleDeviceIds.size > 0 ? listPhysicalDevicesViaDevicectl() : new Map();

  try {
    for (const id of plan.pendingIds) {
      const device = devices.find((d) => d.id === id);
      if (!device) continue;

      if (device.role === "macos-remote") {
        const macMeta = state.artifacts?.macos;
        const macArtifact = macMeta?.path;
        if (!macArtifact || !NodeFS.existsSync(macArtifact)) continue;
        if (macMeta?.buildId && state.desiredBuildId && macMeta.buildId !== state.desiredBuildId) {
          continue;
        }
        const reachable = resolveReachableSshHost(device.sshHosts);
        if (!reachable || heldBack(device, macArtifact)) continue;

        try {
          const lockResult = await withDeviceLock(
            paths.locksDir,
            device.id,
            `fleet-watch syncing ${state.desiredBuildId}`,
            async () => {
              const gate = await checkDeviceDictationGate({
                device,
                stateDir: paths.stateDir,
                sshHost: reachable.host,
                forceWhileDictating,
              });
              if (gate.busy) {
                return { deferredBusy: true, gate };
              }
              await deployMacAppToRemoteHost({
                host: reachable.host,
                sourceAppPath: macArtifact,
                productName: device.productName,
                restart: true,
                paths,
              });
              return { deferredBusy: false };
            },
          );
          if (!lockResult.locked) continue;

          if (lockResult.value?.deferredBusy) {
            const { gate } = lockResult.value;
            console.log(
              `[fleet] Deferring ${device.label} (${device.id}): ${gate.reason} -> pending-busy.`,
            );
            state.devices[device.id] = {
              ...state.devices[device.id],
              status: "pending-busy",
              pendingBuildId: state.desiredBuildId,
              target: reachable.host,
              hostname: reachable.hostname,
              busySignal: gate.signal,
              busyPhase: gate.phase,
              lastAttemptAt: new Date().toISOString(),
              detail: gate.reason,
            };
            changed = true;
            appendJournal(paths.watchJournalPath, {
              event: "pending-busy",
              deviceId: device.id,
              buildId: state.desiredBuildId,
              host: reachable.host,
              signal: gate.signal,
              phase: gate.phase,
              detail: gate.reason,
            });
            continue;
          }

          state.devices[device.id] = {
            status: "installed",
            installedBuildId: state.desiredBuildId,
            target: reachable.host,
            hostname: reachable.hostname,
            updatedAt: new Date().toISOString(),
            detail: `synced via fleet-watch (${reachable.hostname})`,
          };
          changed = true;
          appendJournal(paths.watchJournalPath, {
            event: "synced",
            deviceId: device.id,
            buildId: state.desiredBuildId,
            host: reachable.host,
          });
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          state.devices[device.id] = {
            ...state.devices[device.id],
            status: "pending-offline",
            pendingBuildId: state.desiredBuildId,
            lastAttemptAt: new Date().toISOString(),
            detail: `sync error (${reachable.host}): ${detail.slice(0, 200)}`,
          };
          changed = true;
          appendJournal(paths.watchJournalPath, {
            event: "sync-error",
            deviceId: device.id,
            buildId: state.desiredBuildId,
            host: reachable.host,
            detail,
          });
        }
        continue;
      }

      if (device.udid) {
        const artifact = state.artifacts?.[device.artifactSlot];
        if (!artifact?.path || !NodeFS.existsSync(artifact.path)) continue;
        if (artifact.buildId && state.desiredBuildId && artifact.buildId !== state.desiredBuildId) {
          continue;
        }
        const live = physicalMap.get(device.udid.toUpperCase());
        if (!live?.reachable || heldBack(device, artifact.path)) continue;

        try {
          const lockResult = await withDeviceLock(
            paths.locksDir,
            device.id,
            `fleet-watch syncing ${state.desiredBuildId}`,
            async () => {
              const gate = await checkDeviceDictationGate({
                device,
                stateDir: paths.stateDir,
                forceWhileDictating,
              });
              if (gate.busy) {
                return {
                  status: "pending-busy",
                  gate,
                  detail: gate.reason,
                };
              }
              return installAppleAppOnDevice({
                device,
                appPath: artifact.path,
                expectedBuildNumber: artifact.bundleVersion ?? state.mobileBuildNumber,
              });
            },
          );
          if (!lockResult.locked) continue;

          const outcome = lockResult.value;
          if (outcome.status === "installed") {
            state.devices[device.id] = {
              status: "installed",
              installedBuildId: state.desiredBuildId,
              observedVersion: outcome.observedVersion,
              updatedAt: new Date().toISOString(),
              detail: outcome.detail,
            };
            changed = true;
          } else if (outcome.status === "pending-busy") {
            console.log(
              `[fleet] Deferring ${device.label} (${device.id}): ${outcome.detail} -> pending-busy.`,
            );
            state.devices[device.id] = {
              ...state.devices[device.id],
              status: "pending-busy",
              pendingBuildId: state.desiredBuildId,
              busySignal: outcome.gate?.signal ?? null,
              busyPhase: outcome.gate?.phase ?? null,
              lastAttemptAt: new Date().toISOString(),
              detail: outcome.detail,
            };
            changed = true;
          } else {
            state.devices[device.id] = {
              ...state.devices[device.id],
              status: outcome.status,
              lastAttemptAt: new Date().toISOString(),
              detail: outcome.detail,
            };
            changed = true;
          }
          appendJournal(paths.watchJournalPath, {
            event: outcome.status === "installed" ? "synced" : outcome.status,
            deviceId: device.id,
            buildId: state.desiredBuildId,
            ...(outcome.gate ? { signal: outcome.gate.signal, phase: outcome.gate.phase } : {}),
            detail: outcome.detail,
          });
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          state.devices[device.id] = {
            ...state.devices[device.id],
            status: "pending-offline",
            pendingBuildId: state.desiredBuildId,
            lastAttemptAt: new Date().toISOString(),
            detail: `sync error: ${detail.slice(0, 200)}`,
          };
          changed = true;
          appendJournal(paths.watchJournalPath, {
            event: "sync-error",
            deviceId: device.id,
            buildId: state.desiredBuildId,
            detail,
          });
        }
        continue;
      }

      if (device.role === "macos-local") {
        const stagedApp = state.devices?.m5?.stagedAppPath ?? state.artifacts?.macos?.path;
        if (stagedApp && NodeFS.existsSync(stagedApp) && heldBack(device, stagedApp)) continue;
        // Flush any prior remote/mobile sync state before swapping & restarting M5 strictly last.
        if (changed) {
          state.updatedAt = new Date().toISOString();
          saveFleetState(paths, devices, state);
          changed = false;
        }
        try {
          const lockResult = await withDeviceLock(
            paths.locksDir,
            device.id,
            `fleet-watch recovering pending-swap ${state.devices?.m5?.pendingBuildId ?? state.desiredBuildId}`,
            async () =>
              recoverPendingM5Swap({
                fleetStatePath: paths.statePath,
                installedAppPath: `/Applications/${device.productName}.app`,
                productName: device.productName,
                stateDir: paths.stateDir,
                forceWhileDictating,
              }),
          );
          if (!lockResult.locked) continue;

          const outcome = lockResult.value;
          const refreshed = readJsonFile(paths.statePath, null);
          if (refreshed?.devices?.m5) {
            state.devices.m5 = refreshed.devices.m5;
          }
          if (outcome.status === "deferred-busy") {
            appendJournal(paths.watchJournalPath, {
              event: "pending-busy",
              deviceId: device.id,
              buildId: state.devices?.m5?.pendingBuildId ?? state.desiredBuildId,
              signal: outcome.signal ?? null,
              phase: outcome.phase ?? null,
              detail: outcome.reason ?? "active dictation",
            });
          } else if (
            outcome.status === "swapped" ||
            outcome.status === "restarted" ||
            outcome.status === "scheduled-detached"
          ) {
            appendJournal(paths.watchJournalPath, {
              event: outcome.status === "scheduled-detached" ? "scheduled-swap" : "synced",
              deviceId: device.id,
              buildId: state.devices?.m5?.installedBuildId ?? state.desiredBuildId,
              status: outcome.status,
            });
          }
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          appendJournal(paths.watchJournalPath, {
            event: "sync-error",
            deviceId: device.id,
            buildId: state.devices?.m5?.pendingBuildId ?? state.desiredBuildId,
            detail,
          });
        }
      }
    }

    // Reconcile any queued auto-pair requests (e.g. Vision Pro queued while locked) once installed.
    for (const id of pendingPairIds) {
      const device = devices.find((d) => d.id === id);
      const pendingPair = state?.pendingPairs?.[id];
      if (!device?.udid || !pendingPair) continue;
      if (state.desiredBuildId && state.devices?.[id]?.installedBuildId !== state.desiredBuildId) {
        continue;
      }
      const live = physicalMap.get(device.udid.toUpperCase());
      if (!live?.reachable) continue;

      try {
        const lockResult = await withDeviceLock(
          paths.locksDir,
          device.id,
          `fleet-watch auto-pairing ${device.id}`,
          async () => {
            const pairScript = NodePath.join(repoRoot, "scripts", "pair-apple-device.mjs");
            const pairArgs = [pairScript, "--device", device.id];
            if (pendingPair.label) pairArgs.push("--label", String(pendingPair.label));
            if (pendingPair.host) pairArgs.push("--host", String(pendingPair.host));
            if (pendingPair.tailscale) pairArgs.push("--tailscale");
            return NodeChildProcess.spawnSync(process.execPath, pairArgs, {
              cwd: repoRoot,
              encoding: "utf8",
            });
          },
        );
        if (!lockResult.locked) continue;

        const pairResult = lockResult.value;
        if (pairResult.status === 0) {
          delete state.pendingPairs[id];
          changed = true;
          appendJournal(paths.watchJournalPath, {
            event: "auto-paired",
            deviceId: device.id,
            detail: (pairResult.stdout ?? "").trim().slice(-300),
          });
        } else if (pairResult.status !== 2) {
          appendJournal(paths.watchJournalPath, {
            event: "auto-pair-error",
            deviceId: device.id,
            detail: `${pairResult.stderr ?? ""} ${pairResult.stdout ?? ""}`.trim().slice(-300),
          });
        }
      } catch (error) {
        appendJournal(paths.watchJournalPath, {
          event: "auto-pair-error",
          deviceId: device.id,
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }
  } finally {
    if (changed) {
      state.updatedAt = new Date().toISOString();
      saveFleetState(paths, devices, state);
    }
  }
}

async function runDeployMode(allDevices, selectedDevices, paths, opts) {
  const deployLockResult = await withDeviceLock(
    paths.locksDir,
    "deploy",
    `install-fleet pid ${process.pid}`,
    async () => runDeployModeLocked(allDevices, selectedDevices, paths, opts),
  );
  if (!deployLockResult.locked) {
    throw new Error(
      `Another install-fleet deploy is already running (${deployLockResult.holder}).`,
    );
  }
}

/** The already built apps this deploy would install, checked before any device is touched. */
function reusedApps(selectedDevices, paths, opts) {
  const productFile = `${APPLE_SIGNING_CONFIG.macProductName}.app`;
  const firstExisting = (candidates) =>
    candidates.filter((path) => NodeFS.existsSync(path)).slice(0, 1);
  const mac =
    selectedDevices.some((d) => d.platform === "macos") && (opts.skipBuild || opts.skipMacBuild)
      ? firstExisting([
          NodePath.join(repoRoot, "release", "custom", "staged", productFile),
          NodePath.join(paths.latestDir, "macos", productFile),
          `/Applications/${productFile}`,
        ])
      : [];
  const mobile =
    selectedDevices.some((d) => Boolean(d.udid)) && (opts.skipBuild || opts.skipMobileBuild)
      ? firstExisting([NodePath.join(paths.latestDir, "ios", "T3Code.app"), mobileBuiltAppPath])
      : [];
  return [...mac, ...mobile];
}

async function runDeployModeLocked(allDevices, selectedDevices, paths, opts) {
  const existingState = readJsonFile(paths.statePath, { devices: {}, artifacts: {} });
  if (!opts.skipBuild) refuseHeldChanges(repoRoot);
  for (const app of reusedApps(selectedDevices, paths, opts)) refuseHeldApp(app);
  const revision = resolveGitRevision();
  const buildId = `${new Date().toISOString().replace(/[:.]/g, "-")}_${revision}`;
  const selectedIds = new Set(selectedDevices.map((d) => d.id));
  const useM5q = !opts.noM5q;

  const summaryRows = [];
  const nextState = {
    ...existingState,
    desiredBuildId:
      selectedDevices.length === allDevices.length
        ? buildId
        : (existingState.desiredBuildId ?? buildId),
    lastDeployBuildId: buildId,
    revision,
    updatedAt: new Date().toISOString(),
    artifacts: { ...existingState.artifacts },
    devices: { ...existingState.devices },
  };

  const m5InstalledAppPath = `/Applications/${APPLE_SIGNING_CONFIG.macProductName}.app`;
  const stagedMacAppPath = NodePath.join(
    repoRoot,
    "release",
    "custom",
    "staged",
    `${APPLE_SIGNING_CONFIG.macProductName}.app`,
  );
  const pinnedMacApp = NodePath.join(
    paths.latestDir,
    "macos",
    `${APPLE_SIGNING_CONFIG.macProductName}.app`,
  );
  let macNeedsSwapAndRestart = false;

  // Step 1: Build, sign, verify, and pin M5 Mac app into staging ONLY — never touch
  // /Applications/T3 Code (Custom).app until Step 5 quits the running server.
  const hasMacTarget = selectedDevices.some((d) => d.platform === "macos");
  if (hasMacTarget) {
    let sourceMacForPin = stagedMacAppPath;
    if (!opts.skipBuild && !opts.skipMacBuild) {
      console.log(
        "[fleet] Step 1/4: Building & staging T3 Code (Custom) for This M5 (installed bundle untouched until Step 5)...",
      );
      const macArgs = [
        "scripts/install-local-mac.mjs",
        "--mac-only",
        "--no-restart",
        "--staged-output",
        stagedMacAppPath,
      ];
      if (opts.noM5q) macArgs.push("--no-m5q");
      runSync(process.execPath, macArgs, { stdio: "inherit" });
      if (!NodeFS.existsSync(stagedMacAppPath)) {
        throw new Error(`Expected staged signed Mac app not found at ${stagedMacAppPath}.`);
      }
    } else if (NodeFS.existsSync(stagedMacAppPath)) {
      sourceMacForPin = stagedMacAppPath;
    } else if (NodeFS.existsSync(pinnedMacApp)) {
      sourceMacForPin = pinnedMacApp;
    } else if (NodeFS.existsSync(m5InstalledAppPath)) {
      sourceMacForPin = m5InstalledAppPath;
    } else {
      throw new Error(
        `--skip-build requested but no staged, pinned, or installed Mac app exists (${stagedMacAppPath}).`,
      );
    }

    if (sourceMacForPin !== pinnedMacApp) {
      pinArtifactAtomically(sourceMacForPin, pinnedMacApp);
    }
    const macBuildFinishedAt = new Date().toISOString();
    console.log(
      `[fleet] Step 1/4 finished at ${macBuildFinishedAt} (staged & pinned at ${pinnedMacApp}; ${m5InstalledAppPath} untouched).`,
    );

    nextState.artifacts.macos = {
      path: pinnedMacApp,
      buildId,
      updatedAt: macBuildFinishedAt,
    };
    if (selectedIds.has("m5")) {
      macNeedsSwapAndRestart = true;
      nextState.devices.m5 = {
        status: "pending-swap",
        installedBuildId: existingState.devices?.m5?.installedBuildId ?? null,
        pendingBuildId: buildId,
        stagedAppPath: pinnedMacApp,
        updatedAt: macBuildFinishedAt,
        detail:
          opts.noRestart || opts.noM5Restart
            ? "staged (M5 swap & restart skipped; waiting for --sync --swap-m5)"
            : "staged (M5 swap & restart scheduled strictly last)",
      };
      // Checkpoint pending-swap immediately so an interrupted deploy leaves M5 running intact
      // and recoverable via `install:fleet --sync --swap-m5`.
      saveFleetState(paths, allDevices, nextState);
      summaryRows.push({
        id: "m5",
        label: "This M5",
        target: m5InstalledAppPath,
        status: "pending-swap",
        build: revision,
        detail: nextState.devices.m5.detail,
      });
    }
  }

  // Step 2: Deploy & gracefully restart all remote Macs (Old Mac mini, personal MacBook,
  // Work MacBook) BEFORE any local M5 restart.
  const remoteMacTargets = selectedDevices.filter((d) => d.role === "macos-remote");
  if (remoteMacTargets.length > 0) {
    console.log(
      `[fleet] Step 2/4: Deploying signed T3 Code (Custom) to remote Macs (${remoteMacTargets.map((d) => d.label).join(", ")})...`,
    );
    const sourceMacApp = nextState.artifacts.macos?.path ?? m5InstalledAppPath;
    for (const remoteMac of remoteMacTargets) {
      const reachable = resolveReachableSshHost(remoteMac.sshHosts);
      if (!reachable) {
        nextState.devices[remoteMac.id] = {
          ...nextState.devices[remoteMac.id],
          status: "pending-offline",
          pendingBuildId: buildId,
          lastAttemptAt: new Date().toISOString(),
          detail: `SSH unreachable (${remoteMac.sshHosts.join(", ")})`,
        };
        summaryRows.push({
          id: remoteMac.id,
          label: remoteMac.label,
          target: remoteMac.sshHosts.join("/"),
          status: "pending-offline",
          build: revision,
          detail: "SSH unreachable; queued for fleet-watch --sync",
        });
        continue;
      }

      try {
        const lockResult = await withDeviceLock(
          paths.locksDir,
          remoteMac.id,
          `install-fleet ${buildId}`,
          async () => {
            const gate = await checkDeviceDictationGate({
              device: remoteMac,
              stateDir: paths.stateDir,
              sshHost: reachable.host,
              forceWhileDictating: opts.forceWhileDictating,
            });
            if (gate.busy) {
              return { deferredBusy: true, gate };
            }
            await deployMacAppToRemoteHost({
              host: reachable.host,
              sourceAppPath: sourceMacApp,
              productName: remoteMac.productName,
              restart: !opts.noRestart,
              paths,
            });
            return { deferredBusy: false };
          },
        );
        if (!lockResult.locked) {
          throw new Error(`${remoteMac.id} deploy lock busy (${lockResult.holder})`);
        }
        if (lockResult.value?.deferredBusy) {
          const { gate } = lockResult.value;
          console.log(
            `[fleet] Deferring ${remoteMac.label} (${remoteMac.id}): ${gate.reason} -> pending-busy.`,
          );
          nextState.devices[remoteMac.id] = {
            ...nextState.devices[remoteMac.id],
            status: "pending-busy",
            pendingBuildId: buildId,
            target: reachable.host,
            hostname: reachable.hostname,
            busySignal: gate.signal,
            busyPhase: gate.phase,
            lastAttemptAt: new Date().toISOString(),
            detail: gate.reason,
          };
          summaryRows.push({
            id: remoteMac.id,
            label: remoteMac.label,
            target: `${reachable.host} (${reachable.hostname})`,
            status: "pending-busy",
            build: revision,
            detail: `${gate.reason}; queued for fleet-watch --sync`,
          });
          continue;
        }
        nextState.devices[remoteMac.id] = {
          status: "installed",
          installedBuildId: buildId,
          target: reachable.host,
          hostname: reachable.hostname,
          updatedAt: new Date().toISOString(),
          detail: `deployed to ${reachable.hostname}${opts.noRestart ? " (no restart)" : " & restarted"}`,
        };
        summaryRows.push({
          id: remoteMac.id,
          label: remoteMac.label,
          target: `${reachable.host} (${reachable.hostname})`,
          status: "installed",
          build: revision,
          detail: nextState.devices[remoteMac.id].detail,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        nextState.devices[remoteMac.id] = {
          ...nextState.devices[remoteMac.id],
          status: "failed",
          lastAttemptAt: new Date().toISOString(),
          detail: message,
        };
        summaryRows.push({
          id: remoteMac.id,
          label: remoteMac.label,
          target: reachable.host,
          status: "failed",
          build: revision,
          detail: message.slice(0, 140),
        });
      }
    }
  }

  // Step 3: Verify 3-device Apple profiles & build shared iOS/iPadOS/Vision Pro Release app.
  const appleTargets = selectedDevices.filter((d) => Boolean(d.udid));
  let mobileArtifact = null;
  if (appleTargets.length > 0) {
    console.log(
      "[fleet] Step 3/4: Verifying 3-device Apple provisioning profiles & building mobile app...",
    );
    const profilesByBundleId = ensureThreeDeviceProfiles(allDevices, paths);
    const physicalMap = listPhysicalDevicesViaDevicectl();

    if (!opts.skipBuild && !opts.skipMobileBuild) {
      const currentVersions = [];
      for (const device of appleTargets) {
        const live = physicalMap.get(device.udid.toUpperCase());
        if (!live?.reachable) continue;
        const appRead = readInstalledAppOnDevice(device.udid, device.bundleId);
        if (appRead.ok && appRead.app?.bundleVersion) {
          currentVersions.push(appRead.app.bundleVersion);
        }
      }
      const mobileBuildNumber = nextMonotonicMobileBuildNumber(
        paths.buildNumberPath,
        currentVersions,
      );
      mobileArtifact = buildMobileIosRelease({
        allDevices,
        paths,
        profilesByBundleId,
        mobileBuildNumber,
        cleanPrebuild: opts.cleanPrebuild,
        useM5q,
      });
      nextState.mobileBuildNumber = mobileArtifact.bundleVersion;
      nextState.artifacts.ios = {
        path: mobileArtifact.appPath,
        buildId,
        bundleVersion: mobileArtifact.bundleVersion,
        shortVersion: mobileArtifact.shortVersion,
        updatedAt: new Date().toISOString(),
      };
    } else {
      const pinnedIos = NodePath.join(paths.latestDir, "ios", "T3Code.app");
      const candidatePath = NodeFS.existsSync(pinnedIos) ? pinnedIos : mobileBuiltAppPath;
      if (!NodeFS.existsSync(candidatePath)) {
        throw new Error(
          `--skip-build requested but no built mobile app exists at ${candidatePath}.`,
        );
      }
      verifyMobileBundleEmbeddedProfiles(candidatePath, allDevices);
      if (!opts.skipMobileVerify) {
        verifyMobileBundleKeychainGate(candidatePath);
      }
      const bundleVersion = readBundlePlistField(candidatePath, "CFBundleVersion") ?? "1";
      const shortVersion =
        readBundlePlistField(candidatePath, "CFBundleShortVersionString") ?? "2.3.0";
      mobileArtifact = { appPath: candidatePath, bundleVersion, shortVersion };
      nextState.mobileBuildNumber = bundleVersion;
      nextState.artifacts.ios = {
        path: candidatePath,
        buildId,
        bundleVersion,
        shortVersion,
        updatedAt: new Date().toISOString(),
      };
    }

    // Step 4: Install & verify on iPhone, iPad, and Apple Vision Pro.
    console.log("[fleet] Step 4/4: Installing & verifying mobile app on Apple devices...");
    for (const device of appleTargets) {
      const slotArtifact = nextState.artifacts[device.artifactSlot] ?? nextState.artifacts.ios;
      const live = physicalMap.get(device.udid.toUpperCase());
      if (!live?.reachable) {
        const reason = live
          ? `device offline (tunnel=${live.tunnelState}, lastSeen=${live.lastConnectionDate ?? "unknown"})`
          : "device not found in devicectl";
        nextState.devices[device.id] = {
          ...nextState.devices[device.id],
          status: "pending-offline",
          pendingBuildId: buildId,
          lastAttemptAt: new Date().toISOString(),
          detail: reason,
        };
        summaryRows.push({
          id: device.id,
          label: device.label,
          target: device.udid,
          status: "pending-offline",
          build: `${slotArtifact.shortVersion} (${slotArtifact.bundleVersion})`,
          detail: `${reason}; queued for fleet-watch --sync`,
        });
        continue;
      }

      const lockResult = await withDeviceLock(
        paths.locksDir,
        device.id,
        `install-fleet ${buildId}`,
        async () => {
          const gate = await checkDeviceDictationGate({
            device,
            stateDir: paths.stateDir,
            forceWhileDictating: opts.forceWhileDictating,
          });
          if (gate.busy) {
            return {
              status: "pending-busy",
              gate,
              detail: gate.reason,
            };
          }
          return installAppleAppOnDevice({
            device,
            appPath: slotArtifact.path,
            expectedBuildNumber: slotArtifact.bundleVersion,
          });
        },
      );
      if (!lockResult.locked) {
        nextState.devices[device.id] = {
          ...nextState.devices[device.id],
          status: "pending-offline",
          pendingBuildId: buildId,
          lastAttemptAt: new Date().toISOString(),
          detail: `lock busy (${lockResult.holder})`,
        };
        summaryRows.push({
          id: device.id,
          label: device.label,
          target: device.udid,
          status: "pending-offline",
          build: `${slotArtifact.shortVersion} (${slotArtifact.bundleVersion})`,
          detail: `lock busy (${lockResult.holder})`,
        });
        continue;
      }

      const outcome = lockResult.value;
      if (outcome.status === "pending-busy") {
        console.log(
          `[fleet] Deferring ${device.label} (${device.id}): ${outcome.detail} -> pending-busy.`,
        );
      }
      nextState.devices[device.id] = {
        ...nextState.devices[device.id],
        status: outcome.status,
        ...(outcome.status === "installed"
          ? { installedBuildId: buildId }
          : { pendingBuildId: buildId }),
        ...(outcome.status === "pending-busy"
          ? {
              busySignal: outcome.gate?.signal ?? null,
              busyPhase: outcome.gate?.phase ?? null,
              lastAttemptAt: new Date().toISOString(),
            }
          : {}),
        observedVersion:
          outcome.observedVersion ?? nextState.devices[device.id]?.observedVersion ?? null,
        updatedAt: new Date().toISOString(),
        detail: outcome.detail,
      };
      summaryRows.push({
        id: device.id,
        label: device.label,
        target: device.udid,
        status: outcome.status,
        build: `${slotArtifact.shortVersion} (${outcome.observedVersion ?? slotArtifact.bundleVersion})`,
        detail:
          outcome.status === "pending-busy"
            ? `${outcome.detail}; queued for fleet-watch --sync`
            : outcome.detail,
      });
    }
  }

  const installedManifest = saveFleetState(paths, allDevices, nextState);
  appendJournal(paths.watchJournalPath, {
    event: "deploy",
    buildId,
    revision,
    results: summaryRows.map(({ id, status, build }) => ({ id, status, build })),
  });

  console.log(`\n=== ${selectedDevices.length}-Device Fleet Deploy Summary ===`);
  console.log(formatFleetSummaryTable(summaryRows));
  console.log(`[fleet] Receipt saved: ${paths.statePath}`);
  if (installedManifest) {
    console.log(
      `[fleet] Reported ${installedManifest.devices.length} installed device(s): ${paths.installedDevicesPath}`,
    );
  }

  // Step 5 (STRICTLY LAST): Swap staged bundle & gracefully restart local M5 only after every
  // remote/mobile device finished. Quit + swap + relaunch happen together so the running server's
  // bundle is never replaced or deleted underneath it.
  let ranPostInstallMobileVerify = false;
  if (macNeedsSwapAndRestart) {
    if (opts.noRestart || opts.noM5Restart) {
      console.log(
        `[fleet] Skipping local M5 swap & restart (--no-restart / --no-m5-restart); ${m5InstalledAppPath} untouched; run --sync --swap-m5 to apply it.`,
      );
    } else {
      const productName = APPLE_SIGNING_CONFIG.macProductName;
      const stagedForSwap = nextState.artifacts.macos?.path ?? stagedMacAppPath;
      const m5Device = allDevices.find((d) => d.id === "m5") ?? {
        id: "m5",
        label: "This M5",
        role: "macos-local",
        platform: "macos",
        bundleId: APPLE_SIGNING_CONFIG.macBundleId,
        productName,
      };
      const markM5DeferredBusy = (gate) => {
        const reason = gate?.reason ?? "active dictation on M5";
        console.log(`[fleet] Deferring local M5 swap & restart: ${reason} -> pending-busy.`);
        nextState.devices.m5 = {
          ...nextState.devices.m5,
          status: "pending-busy",
          pendingBuildId: buildId,
          stagedAppPath: stagedForSwap,
          busySignal: gate?.signal ?? null,
          busyPhase: gate?.phase ?? null,
          lastAttemptAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          detail: `deferred (${reason}); staged build awaits --sync --swap-m5`,
        };
        delete nextState.devices.m5.restartHelperPid;
        const m5Row = summaryRows.find((row) => row.id === "m5");
        if (m5Row) {
          m5Row.status = "pending-busy";
          m5Row.detail = nextState.devices.m5.detail;
        }
        saveFleetState(paths, allDevices, nextState);
        appendJournal(paths.watchJournalPath, {
          event: "pending-busy",
          deviceId: "m5",
          buildId,
          signal: gate?.signal ?? null,
          phase: gate?.phase ?? null,
          detail: reason,
        });
      };

      const m5Gate = await checkDeviceDictationGate({
        device: m5Device,
        stateDir: paths.stateDir,
        forceWhileDictating: opts.forceWhileDictating,
      });
      if (m5Gate.busy) {
        markM5DeferredBusy(m5Gate);
      } else {
        const running = listRunningMacAppProcesses(m5InstalledAppPath, productName);
        const bundleMtimeMs = resolveInstalledBundleMtimeMs(m5InstalledAppPath);
        const decision = evaluateRestartNeed({
          runningProcesses: running,
          bundleMtimeMs,
          force: true,
          hasPendingSwap: true,
        });
        if (decision.reason === "pending-swap-not-running") {
          const receipt = await restartInstalledMacApp({
            installedAppPath: m5InstalledAppPath,
            stagedAppPath: stagedForSwap,
            fleetStatePath: paths.statePath,
            buildId,
            productName,
            stateDir: paths.stateDir,
            force: true,
            forceWhileDictating: opts.forceWhileDictating,
          });
          if (receipt.status === "deferred-busy") {
            markM5DeferredBusy(receipt.dictationGate ?? { reason: receipt.reason });
          }
        } else if (decision.needed) {
          const autoResume = readAutoResumeReadiness(paths.stateDir);
          if (!autoResume.enabled) {
            console.warn(
              `[fleet] WARNING: Auto-resume disabled (${autoResume.reason}) in ${autoResume.settingsPath}.`,
            );
          }
          if (isRunningInsideMacApp(running)) {
            if (!opts.skipMobileVerify && !summaryRows.some((r) => r.status === "failed")) {
              ranPostInstallMobileVerify = true;
              const pinnedIosPath =
                mobileArtifact?.appPath ?? NodePath.join(paths.latestDir, "ios", "T3Code.app");
              const ok = runPostInstallMobileVerify({
                appPath: pinnedIosPath,
                skipDevices: appleTargets.length === 0,
                waitServerMs: 10_000,
              });
              if (!ok) {
                summaryRows.push({
                  id: "mobile-verify",
                  label: "Post-install mobile verify",
                  target: "tailnet+local",
                  status: "failed",
                  build: mobileArtifact
                    ? `${mobileArtifact.shortVersion} (${mobileArtifact.bundleVersion})`
                    : "-",
                  detail: "verify-mobile-post-install failed before detached M5 restart",
                });
              }
            }
            const scheduled = scheduleDetachedMacAppRestart({
              installedAppPath: m5InstalledAppPath,
              stagedAppPath: stagedForSwap,
              fleetStatePath: paths.statePath,
              buildId,
              productName,
              stateDir: paths.stateDir,
              force: true,
              forceWhileDictating: opts.forceWhileDictating,
              delayMs: opts.restartDelayMs,
            });
            nextState.devices.m5 = {
              ...nextState.devices.m5,
              restartHelperPid: scheduled.pid,
              updatedAt: new Date().toISOString(),
              detail: `staged (swap & restart scheduled in ${opts.restartDelayMs}ms, helper pid ${scheduled.pid})`,
            };
            saveFleetState(paths, allDevices, nextState);
            console.log(
              `[fleet] Running inside ${productName}; scheduled detached graceful M5 swap & restart in ${opts.restartDelayMs}ms (helper pid ${scheduled.pid}).`,
            );
            console.log(`[fleet] Restart log: ${scheduled.logPath}`);
          } else {
            const receipt = await restartInstalledMacApp({
              installedAppPath: m5InstalledAppPath,
              stagedAppPath: stagedForSwap,
              fleetStatePath: paths.statePath,
              buildId,
              productName,
              stateDir: paths.stateDir,
              force: true,
              forceWhileDictating: opts.forceWhileDictating,
            });
            if (receipt.status === "deferred-busy") {
              markM5DeferredBusy(receipt.dictationGate ?? { reason: receipt.reason });
            }
          }
        }
      }
    }
  }

  const scheduledDetachedM5Restart =
    nextState.devices.m5?.restartHelperPid != null &&
    String(nextState.devices.m5?.detail ?? "").includes("restart scheduled");
  if (
    !opts.skipMobileVerify &&
    !ranPostInstallMobileVerify &&
    !scheduledDetachedM5Restart &&
    !summaryRows.some((r) => r.status === "failed")
  ) {
    const pinnedIosPath =
      mobileArtifact?.appPath ?? NodePath.join(paths.latestDir, "ios", "T3Code.app");
    if (NodeFS.existsSync(pinnedIosPath)) {
      const ok = runPostInstallMobileVerify({
        appPath: pinnedIosPath,
        skipDevices: appleTargets.length === 0,
        waitServerMs: 30_000,
      });
      if (!ok) {
        summaryRows.push({
          id: "mobile-verify",
          label: "Post-install mobile verify",
          target: "tailnet+local",
          status: "failed",
          build: mobileArtifact
            ? `${mobileArtifact.shortVersion} (${mobileArtifact.bundleVersion})`
            : "-",
          detail: "verify-mobile-post-install failed",
        });
      }
    }
  }

  const hasFailure = summaryRows.some((r) => r.status === "failed");
  const hasPending = summaryRows.some((r) => isPendingFleetStatus(r.status));
  if (hasFailure) {
    process.exitCode = 1;
  } else if (hasPending && !opts.allowPending) {
    console.warn(
      "[fleet] One or more devices are marked pending-offline or pending-busy (exit 2). Run `vp run install:fleet:sync` or enable com.t3code.fleet-watch to install when they are ready.",
    );
    process.exitCode = 2;
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const paths = resolveFleetPaths();
  const allDevices = createFleetDevices();

  if (opts.writeWatchPlist || opts.loadWatch) {
    handleWriteWatchPlist(paths, { load: opts.loadWatch });
    return;
  }

  if (opts.checkProfiles) {
    const verified = ensureThreeDeviceProfiles(allDevices, paths);
    console.log(JSON.stringify(verified, null, 2));
    return;
  }

  if (opts.status) {
    await runStatusMode(allDevices, paths, { asJson: opts.json });
    return;
  }

  if (opts.sync) {
    await runSyncMode(allDevices, paths, {
      swapM5: opts.swapM5,
      forceWhileDictating: opts.forceWhileDictating,
    });
    return;
  }

  const selectedDevices = selectFleetTargets(allDevices, opts.only);
  await runDeployMode(allDevices, selectedDevices, paths, opts);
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
    console.error(`[fleet] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
