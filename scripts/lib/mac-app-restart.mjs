import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  ANTIGRAVITY_CA_BUNDLE_CANDIDATES,
  ANTIGRAVITY_REMOVED_ENV_KEYS,
  ANTIGRAVITY_STRIPPED_ENV_PREFIXES,
} from "../../packages/shared/src/antigravityEnv.mjs";
import { sendControlRequest } from "../t3-control.mjs";
import { checkDeviceDictationGate } from "./dictation-gate.mjs";
import { withoutBusyFields, withoutPendingFields } from "./fleet-config.mjs";

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 25_000;
const DEFAULT_STALL_QUIT_WAIT_MS = 5_000;
const DEFAULT_LAUNCH_TIMEOUT_MS = 30_000;
const DEFAULT_READY_TIMEOUT_MS = 60_000;
const DEFAULT_RESUME_OBSERVE_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 250;
const DEFAULT_DETACHED_DELAY_MS = 3_000;

const CHILD_COMMAND_MARKERS = [
  " --type=",
  " --bootstrap-fd",
  " acp-mcp-bridge",
  "compileCache.cjs",
  ".asar/",
];

const STRIPPED_LAUNCH_ENV_EXACT_KEYS = [
  ...ANTIGRAVITY_REMOVED_ENV_KEYS,
  "ELECTRON_NO_ASAR",
  "ELECTRON_ENABLE_LOGGING",
  "NODE_OPTIONS",
  "NODE_CHANNEL_FD",
  "NODE_CHANNEL_SERIALIZATION_MODE",
  "__CFBundleIdentifier",
  "SSH_CONNECTION",
  "SSH_CLIENT",
  "SSH_TTY",
  "CLAUDECODE",
];

const STRIPPED_LAUNCH_ENV_KEYS_UPPER = new Set(
  STRIPPED_LAUNCH_ENV_EXACT_KEYS.map((key) => key.toUpperCase()),
);

const STRIPPED_LAUNCH_ENV_PREFIXES = [
  "T3CODE_",
  "T3_ACP_MCP_",
  // A Claude agent's shell carries its own login folder (CLAUDE_CONFIG_DIR) and session identity.
  "CLAUDE_",
  ...ANTIGRAVITY_STRIPPED_ENV_PREFIXES,
];

/**
 * Strip Electron-as-Node, agent-harness, and T3-session variables so `/usr/bin/open -a`
 * launches the GUI desktop app cleanly instead of inheriting `ELECTRON_RUN_AS_NODE=1`
 * or harness state from Antigravity (`AGY_*`, `SSH_CONNECTION`, etc.) and Claude (`CLAUDE_*`).
 */
export function sanitizeMacLaunchEnv(sourceEnv = process.env) {
  const hasAgyEnvMarker = Object.keys(sourceEnv).some((key) => {
    const upper = key.toUpperCase();
    return (
      upper === "GEMINI_HOME" ||
      upper === "AGY_ACP_FORCE_FILE_STORAGE" ||
      upper === "AGY_CLI_FORCE_FILE_TOKEN_STORAGE"
    );
  });
  const nixSslCertFile = sourceEnv.NIX_SSL_CERT_FILE;
  const sanitized = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (STRIPPED_LAUNCH_ENV_KEYS_UPPER.has(upper)) continue;
    if (STRIPPED_LAUNCH_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) continue;
    if (
      upper === "SSL_CERT_FILE" &&
      (ANTIGRAVITY_CA_BUNDLE_CANDIDATES.includes(value) ||
        (nixSslCertFile !== undefined && value === nixSslCertFile) ||
        hasAgyEnvMarker)
    ) {
      continue;
    }
    if (
      upper === "TMPDIR" &&
      (value.includes("antigravity-tmp") || value.includes("/providers/"))
    ) {
      continue;
    }
    sanitized[key] = value;
  }
  return sanitized;
}

/**
 * Parse `ps -axo pid=,ppid=,lstart=,command=` output and return ONLY main Electron app processes
 * matching `<installedAppPath>/Contents/MacOS/<productName>`.
 */
export function parseMacAppProcesses(psOutput, installedAppPath, productName) {
  const executablePath = NodePath.join(installedAppPath, "Contents", "MacOS", productName);
  const results = [];

  for (const rawLine of psOutput.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) continue;

    // Format: `<pid> <ppid> <Dow> <Mon> <DD> <HH:MM:SS> <YYYY> <command...>`
    const match = line.match(
      /^(\d+)\s+(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/,
    );
    if (!match) continue;

    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const startedAtRaw = match[3];
    const command = match[4];

    if (command !== executablePath && !command.startsWith(`${executablePath} `)) {
      continue;
    }

    // Exclude Electron helper/renderer/server/ACP-bridge subprocesses that share the binary path.
    const restArgs = command.slice(executablePath.length);
    if (CHILD_COMMAND_MARKERS.some((marker) => restArgs.includes(marker))) {
      continue;
    }

    const startedAtMs = Date.parse(startedAtRaw);
    results.push({
      pid,
      ppid,
      startedAtRaw,
      startedAtMs: Number.isFinite(startedAtMs) ? startedAtMs : null,
      command,
    });
  }

  return results;
}

/**
 * Parse `ps -axo pid=,ppid=` output into a pid -> ppid map.
 */
export function parseParentPidTable(psOutput) {
  const table = new Map();
  for (const rawLine of psOutput.split("\n")) {
    const match = rawLine.trim().match(/^(\d+)\s+(\d+)$/);
    if (!match) continue;
    table.set(Number(match[1]), Number(match[2]));
  }
  return table;
}

/**
 * Return true if any PID in `targetPids` is an ancestor of `currentPid` (or equals `currentPid`).
 */
export function isAncestorOfPid(targetPids, currentPid, ppidTable) {
  const targets = new Set(targetPids);
  if (targets.size === 0) return false;
  const visited = new Set();
  let cursor = currentPid;
  while (Number.isInteger(cursor) && cursor > 1 && !visited.has(cursor)) {
    if (targets.has(cursor)) return true;
    visited.add(cursor);
    const parent = ppidTable.get(cursor);
    if (parent === undefined || parent === cursor) break;
    cursor = parent;
  }
  return targets.has(cursor);
}

/**
 * Decide whether the installed Mac app needs a restart (or an in-place staged swap).
 */
export function evaluateRestartNeed({
  runningProcesses,
  bundleMtimeMs,
  force = false,
  hasPendingSwap = false,
}) {
  const pids = runningProcesses.map((entry) => entry.pid);
  if (runningProcesses.length === 0) {
    if (hasPendingSwap) {
      return { needed: true, reason: "pending-swap-not-running", pids };
    }
    return { needed: false, reason: "not-running", pids };
  }
  if (hasPendingSwap) {
    return { needed: true, reason: "pending-swap", pids };
  }
  if (force) {
    return { needed: true, reason: "updated-bundle", pids };
  }
  if (typeof bundleMtimeMs === "number" && Number.isFinite(bundleMtimeMs)) {
    // lstart has 1-second resolution; subtract 1s tolerance to avoid false positives right after launch.
    const stale = runningProcesses.some(
      (entry) => entry.startedAtMs === null || entry.startedAtMs + 1_000 < bundleMtimeMs,
    );
    if (stale) {
      return { needed: true, reason: "stale-process", pids };
    }
    return { needed: false, reason: "already-current", pids };
  }
  return { needed: true, reason: "unknown-bundle-mtime", pids };
}

/**
 * Read `<stateDir>/settings.json` strictly read-only to confirm automatic restart continuation
 * (`continueThreadsAfterServerUpdate`, default true) is active and parseable.
 */
export function readAutoResumeReadiness(stateDir) {
  const settingsPath = NodePath.join(stateDir, "settings.json");
  if (!NodeFS.existsSync(settingsPath)) {
    return {
      enabled: true,
      parseOk: true,
      settingsPath,
      disabledProjectIds: [],
      reason: "default-enabled",
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(NodeFS.readFileSync(settingsPath, "utf8"));
  } catch (error) {
    return {
      enabled: false,
      parseOk: false,
      settingsPath,
      disabledProjectIds: [],
      reason: `invalid-settings-json: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      enabled: false,
      parseOk: false,
      settingsPath,
      disabledProjectIds: [],
      reason: "invalid-settings-json: root value must be an object",
    };
  }
  const explicitGlobal = parsed.continueThreadsAfterServerUpdate;
  if (explicitGlobal !== undefined && typeof explicitGlobal !== "boolean") {
    return {
      enabled: false,
      parseOk: false,
      settingsPath,
      disabledProjectIds: [],
      reason: "invalid-settings-json: continueThreadsAfterServerUpdate must be boolean",
    };
  }
  const disabledProjectIds = [];
  if (
    typeof parsed.projectSettingsOverrides === "object" &&
    parsed.projectSettingsOverrides !== null
  ) {
    for (const [projectId, overrides] of Object.entries(parsed.projectSettingsOverrides)) {
      if (
        typeof overrides === "object" &&
        overrides !== null &&
        overrides.continueThreadsAfterServerUpdate === false
      ) {
        disabledProjectIds.push(projectId);
      }
    }
  }
  const enabled = explicitGlobal !== false;
  return {
    enabled,
    parseOk: true,
    settingsPath,
    disabledProjectIds,
    reason: enabled ? "enabled" : "disabled-in-settings",
  };
}

const PS_MAX_BUFFER_BYTES = 64 * 1024 * 1024;
const DEFAULT_BUNDLE_DRAIN_TIMEOUT_MS = 15_000;

export class MacProcessScanError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "MacProcessScanError";
  }
}

export class MacBundleContinuityError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "MacBundleContinuityError";
  }
}

/**
 * Extract `package.json` metadata (`name`, `version`, `t3codeCommitHash`) from an Electron
 * `app.asar` archive without external dependencies.
 */
export function readAsarPackageJson(asarPath) {
  if (!asarPath || !NodeFS.existsSync(asarPath)) {
    return null;
  }
  const fd = NodeFS.openSync(asarPath, "r");
  try {
    const preamble = Buffer.alloc(16);
    if (NodeFS.readSync(fd, preamble, 0, 16, 0) < 16) {
      return null;
    }
    const sizePickle = preamble.readUInt32LE(4);
    const headerStringLen = preamble.readUInt32LE(12);
    if (headerStringLen <= 0 || headerStringLen > 64 * 1024 * 1024) {
      return null;
    }
    const headerBuf = Buffer.alloc(headerStringLen);
    if (NodeFS.readSync(fd, headerBuf, 0, headerStringLen, 16) < headerStringLen) {
      return null;
    }
    const header = JSON.parse(headerBuf.toString("utf8"));
    const pkgEntry = header?.files?.["package.json"];
    if (!pkgEntry || typeof pkgEntry.size !== "number" || pkgEntry.offset === undefined) {
      return null;
    }
    const dataOffset = 8 + sizePickle + Number(pkgEntry.offset);
    const dataBuf = Buffer.alloc(pkgEntry.size);
    if (NodeFS.readSync(fd, dataBuf, 0, pkgEntry.size, dataOffset) < pkgEntry.size) {
      return null;
    }
    const parsed = JSON.parse(dataBuf.toString("utf8"));
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    return {
      name: typeof parsed.name === "string" ? parsed.name : null,
      version: typeof parsed.version === "string" ? parsed.version : null,
      t3codeCommitHash:
        typeof parsed.t3codeCommitHash === "string" ? parsed.t3codeCommitHash : null,
    };
  } catch {
    return null;
  } finally {
    NodeFS.closeSync(fd);
  }
}

/**
 * Parse `codesign -dvvv` stderr output into structured signing metadata.
 */
export function parseCodesignInfo(output) {
  let identifier = null;
  let teamId = null;
  let isAdhoc = false;
  const authorities = [];

  for (const rawLine of String(output || "").split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("Identifier=")) {
      identifier = line.slice("Identifier=".length).trim() || null;
    } else if (line.startsWith("TeamIdentifier=")) {
      const value = line.slice("TeamIdentifier=".length).trim();
      teamId = value && value !== "not set" ? value : null;
    } else if (line.startsWith("Authority=")) {
      const value = line.slice("Authority=".length).trim();
      if (value) authorities.push(value);
    } else if (
      line.startsWith("Signature=adhoc") ||
      /\bflags=0x[0-9a-f]+\([^)]*adhoc/i.test(line)
    ) {
      isAdhoc = true;
    }
  }

  if (authorities.length === 0 && !teamId) {
    isAdhoc = true;
  }

  return { identifier, teamId, authorities, isAdhoc };
}

/**
 * Parse `codesign -d -r -` output and return the non-commented `designated => ...` requirement.
 */
export function parseDesignatedRequirement(output) {
  for (const rawLine of String(output || "").split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("#")) continue;
    const match = line.match(/^designated\s*=>\s*(.+)$/);
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  return null;
}

function readInfoPlistJson(bundlePath, spawnSync) {
  const plistPath = NodePath.join(bundlePath, "Contents", "Info.plist");
  if (!NodeFS.existsSync(plistPath)) {
    return null;
  }
  const result = spawnSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", plistPath], {
    encoding: "utf8",
  });
  if (result.error || result.status !== 0 || !result.stdout) {
    return null;
  }
  try {
    const parsed = JSON.parse(result.stdout);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Inspect a macOS `.app` bundle's signing identity, Info.plist TCC keys, nested helper signing,
 * and `app.asar` `package.json` name (which governs Electron `safeStorage` Keychain isolation).
 */
export function readMacBundleIdentity(bundlePath, options = {}) {
  const spawnSync = options.spawnSync ?? NodeChildProcess.spawnSync;
  const plist = readInfoPlistJson(bundlePath, spawnSync);
  const usageDescriptionKeys = plist
    ? Object.keys(plist)
        .filter((key) => key.startsWith("NS") && key.endsWith("UsageDescription"))
        .sort()
    : [];

  const asarPkg = readAsarPackageJson(
    NodePath.join(bundlePath, "Contents", "Resources", "app.asar"),
  );

  const infoResult = spawnSync("/usr/bin/codesign", ["-dvvv", bundlePath], {
    encoding: "utf8",
  });
  const codesignInfo = parseCodesignInfo(`${infoResult.stdout ?? ""}\n${infoResult.stderr ?? ""}`);

  const reqResult = spawnSync("/usr/bin/codesign", ["-d", "-r", "-", bundlePath], {
    encoding: "utf8",
  });
  const designatedRequirement = parseDesignatedRequirement(
    `${reqResult.stdout ?? ""}\n${reqResult.stderr ?? ""}`,
  );

  const helpers = [];
  const frameworksDir = NodePath.join(bundlePath, "Contents", "Frameworks");
  if (NodeFS.existsSync(frameworksDir)) {
    for (const entry of NodeFS.readdirSync(frameworksDir).sort()) {
      if (!entry.endsWith(".app") && entry !== "Electron Framework.framework") {
        continue;
      }
      const helperPath = NodePath.join(frameworksDir, entry);
      const helperRes = spawnSync("/usr/bin/codesign", ["-dvvv", helperPath], {
        encoding: "utf8",
      });
      const helperInfo = parseCodesignInfo(`${helperRes.stdout ?? ""}\n${helperRes.stderr ?? ""}`);
      helpers.push({
        name: entry,
        ...helperInfo,
      });
    }
  }

  return {
    bundlePath,
    bundleId: typeof plist?.CFBundleIdentifier === "string" ? plist.CFBundleIdentifier : null,
    bundleName: typeof plist?.CFBundleName === "string" ? plist.CFBundleName : null,
    displayName: typeof plist?.CFBundleDisplayName === "string" ? plist.CFBundleDisplayName : null,
    executableName: typeof plist?.CFBundleExecutable === "string" ? plist.CFBundleExecutable : null,
    usageDescriptionKeys,
    asarPackageName: asarPkg?.name ?? null,
    asarCommitHash: asarPkg?.t3codeCommitHash ?? null,
    ...codesignInfo,
    designatedRequirement,
    helpers,
  };
}

/**
 * Verify that `stagedAppPath` preserves the signing identity, designated requirement,
 * bundle identifier, `app.asar` package name (`safeStorage` namespace), helper TeamID, and
 * TCC usage descriptions of `installedAppPath` so reinstalling never pops macOS Keychain or
 * TCC dialogs and never breaks Electron safeStorage / provider auth.
 */
export function assertMacBundleContinuity({ installedAppPath, stagedAppPath, deps = {} }) {
  const exists = deps.existsSync ?? NodeFS.existsSync;
  if (!installedAppPath || !exists(installedAppPath)) {
    return { checked: false, reason: "no-installed-bundle", installed: null, staged: null };
  }

  const readIdentity = deps.readBundleIdentity ?? readMacBundleIdentity;
  const spawnSync = deps.spawnSync ?? NodeChildProcess.spawnSync;
  const verifyRequirement =
    deps.verifyRequirement ??
    ((bundlePath, requirement) => {
      const res = spawnSync(
        "/usr/bin/codesign",
        ["--verify", "--deep", "--strict", "-R", `=${requirement}`, bundlePath],
        { encoding: "utf8" },
      );
      if (res.error) throw res.error;
      if (res.status !== 0) {
        const detail = `${res.stderr ?? ""} ${res.stdout ?? ""}`.trim();
        throw new MacBundleContinuityError(
          `Staged bundle ${bundlePath} does not satisfy installed designated requirement (${requirement}): ${detail}`,
        );
      }
    });

  const installed = readIdentity(installedAppPath);
  const staged = readIdentity(stagedAppPath);
  const errors = [];

  if (installed.bundleId && staged.bundleId !== installed.bundleId) {
    errors.push(
      `CFBundleIdentifier mismatch: installed=${installed.bundleId}, staged=${String(staged.bundleId)}`,
    );
  }
  if (installed.asarPackageName && staged.asarPackageName !== installed.asarPackageName) {
    errors.push(
      `app.asar package.json name mismatch (would reset Electron safeStorage Keychain item): installed=${installed.asarPackageName}, staged=${String(staged.asarPackageName)}`,
    );
  }
  if (installed.teamId && !installed.isAdhoc) {
    if (staged.isAdhoc || staged.teamId !== installed.teamId) {
      errors.push(
        `TeamIdentifier/signing regression: installed=${installed.teamId}, staged=${staged.isAdhoc ? "ad-hoc" : String(staged.teamId)}`,
      );
    }
    const installedLeaf = installed.authorities[0] ?? null;
    const stagedLeaf = staged.authorities[0] ?? null;
    if (installedLeaf && stagedLeaf !== installedLeaf) {
      errors.push(
        `Signing Authority mismatch (would trigger Keychain/TCC re-prompts): installed="${installedLeaf}", staged="${String(stagedLeaf)}"`,
      );
    }
    for (const helper of staged.helpers) {
      if (helper.isAdhoc || helper.teamId !== installed.teamId) {
        errors.push(
          `Nested helper "${helper.name}" signing mismatch: expected team ${installed.teamId}, got ${helper.isAdhoc ? "ad-hoc" : String(helper.teamId)}`,
        );
      }
    }
  }

  const stagedUsageKeys = new Set(staged.usageDescriptionKeys);
  const missingUsageKeys = installed.usageDescriptionKeys.filter(
    (key) => !stagedUsageKeys.has(key),
  );
  if (missingUsageKeys.length > 0) {
    errors.push(`Missing Info.plist TCC usage description key(s): ${missingUsageKeys.join(", ")}`);
  }

  if (errors.length > 0) {
    throw new MacBundleContinuityError(
      `Refusing to swap ${stagedAppPath} over ${installedAppPath} due to identity continuity regression:\n- ${errors.join("\n- ")}`,
    );
  }

  if (installed.designatedRequirement && !/\bcdhash\b/i.test(installed.designatedRequirement)) {
    verifyRequirement(stagedAppPath, installed.designatedRequirement);
  }

  return { checked: true, reason: "matched", installed, staged };
}

// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone macOS install/restart helper has no Effect runtime.
const IS_DARWIN = process.platform === "darwin";

function getPsBinary() {
  return IS_DARWIN ? "/bin/ps" : "ps";
}

function runPs(args, options = {}) {
  const spawnSync = options.spawnSync ?? NodeChildProcess.spawnSync;
  const selfPid = options.selfPid ?? process.pid;
  const psBin = options.psBin ?? getPsBinary();
  const result = spawnSync(psBin, args, {
    encoding: "utf8",
    maxBuffer: PS_MAX_BUFFER_BYTES,
    env: { ...process.env, LC_ALL: "C" },
  });
  if (result.error) {
    throw new MacProcessScanError(
      `Process scan (${psBin} ${args.join(" ")}) failed: ${result.error.message}`,
      { cause: result.error },
    );
  }
  if (result.status !== 0) {
    const stderr = (result.stderr || "").trim();
    throw new MacProcessScanError(
      `Process scan (${psBin} ${args.join(" ")}) exited with status ${result.status}${stderr ? `: ${stderr}` : ""}.`,
    );
  }
  if (typeof result.stdout !== "string" || result.stdout.trim().length === 0) {
    throw new MacProcessScanError(
      `Process scan (${psBin} ${args.join(" ")}) returned empty output.`,
    );
  }
  if (selfPid !== null) {
    const selfPattern = new RegExp(`^\\s*${selfPid}\\b`, "m");
    if (!selfPattern.test(result.stdout)) {
      throw new MacProcessScanError(
        `Process scan (${psBin} ${args.join(" ")}) output is incomplete (missing current pid ${selfPid}).`,
      );
    }
  }
  return result.stdout;
}

export function resolveInstalledBundleMtimeMs(installedAppPath) {
  const candidates = [
    NodePath.join(installedAppPath, "Contents", "Resources", "app.asar"),
    installedAppPath,
  ];
  let newest = null;
  for (const candidate of candidates) {
    try {
      const mtimeMs = NodeFS.statSync(candidate).mtimeMs;
      if (newest === null || mtimeMs > newest) {
        newest = mtimeMs;
      }
    } catch {
      // try next candidate
    }
  }
  return newest;
}

export function parseBundlePids(psOutput, installedAppPath) {
  const normalizedApp = installedAppPath.replace(/\/+$/, "");
  const bundlePrefix = `${normalizedApp}/Contents/`;
  const pids = [];
  for (const rawLine of psOutput.split("\n")) {
    const match = rawLine.match(/^\s*(\d+)\s+(.+?)\s*$/);
    if (!match) continue;
    const pid = Number.parseInt(match[1], 10);
    const comm = match[2];
    if (!Number.isFinite(pid) || pid <= 0) continue;
    if (comm.startsWith(bundlePrefix)) {
      pids.push(pid);
    }
  }
  return pids;
}

export function listBundlePids(installedAppPath, options = {}) {
  const stdout = runPs(["-axo", "pid=,comm="], options);
  return parseBundlePids(stdout, installedAppPath);
}

export function assertNoBundlePids(installedAppPath, options = {}) {
  const listPids = options.listBundlePids ?? ((appPath) => listBundlePids(appPath, options));
  const pids = listPids(installedAppPath);
  if (pids.length > 0) {
    throw new Error(
      `Refusing to swap ${installedAppPath} while process(es) are still running from it (pid ${pids.join(", ")}).`,
    );
  }
}

export function listRunningMacAppProcesses(installedAppPath, productName, options = {}) {
  const stdout = runPs(["-axo", "pid=,ppid=,lstart=,command="], options);
  return parseMacAppProcesses(stdout, installedAppPath, productName);
}

export function isRunningInsideMacApp(runningProcesses, currentPid = process.pid, options = {}) {
  if (runningProcesses.length === 0) return false;
  const stdout = runPs(["-axo", "pid=,ppid="], options);
  const table = parseParentPidTable(stdout);
  return isAncestorOfPid(
    runningProcesses.map((entry) => entry.pid),
    currentPid,
    table,
  );
}

function defaultIsPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultLaunchMacApp(installedAppPath) {
  const result = NodeChildProcess.spawnSync("/usr/bin/open", ["-a", installedAppPath], {
    encoding: "utf8",
    env: sanitizeMacLaunchEnv(process.env),
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `open -a "${installedAppPath}" failed (exit ${result.status}): ${(result.stderr || "").trim()}`,
    );
  }
}

async function queryWorkingStatus(stateDir, queryControl) {
  try {
    const response = await queryControl(
      "status",
      {},
      {
        stateDir,
        focusWindow: false,
        timeoutMs: 3_000,
      },
    );
    if (!response?.ok) return null;
    const workingCount = Number(response.data?.counts?.working ?? 0);
    const activeThread = response.data?.activeThread ?? null;
    return {
      ok: true,
      workingCount: Number.isFinite(workingCount) ? workingCount : 0,
      summary: response.summary ?? "",
      activeThreadId: activeThread?.threadId ?? null,
      activeThreadTitle: activeThread?.title ?? null,
    };
  } catch {
    return null;
  }
}

function writeStatusReceipt(statusPath, receipt) {
  if (!statusPath) return;
  try {
    NodeFS.mkdirSync(NodePath.dirname(statusPath), { recursive: true });
    NodeFS.writeFileSync(statusPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  } catch {
    // Non-fatal diagnostic receipt
  }
}

// Standalone macOS install/restart helper helper functions below.

export function cleanupBundlePath(targetPath, deps = {}) {
  const existsSync = deps.existsSync ?? NodeFS.existsSync;
  const rmSync = deps.rmSync ?? NodeFS.rmSync;
  const spawnSync = deps.spawnSync ?? NodeChildProcess.spawnSync;
  if (!existsSync(targetPath)) {
    return;
  }
  try {
    rmSync(targetPath, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  } catch (error) {
    if (error && (error.code === "ENOTEMPTY" || error.code === "EBUSY")) {
      const fallback = spawnSync("/bin/rm", ["-rf", targetPath], { encoding: "utf8" });
      if (fallback.status === 0 && !existsSync(targetPath)) {
        return;
      }
    }
    throw error;
  }
}

function writeJsonFileAtomic(filePath, value) {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp.${process.pid}`;
  NodeFS.writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  NodeFS.renameSync(tempPath, filePath);
}

/**
 * Atomically replace `installedAppPath` with a verified copy of `stagedAppPath`.
 * Must only be invoked after any server launched from `installedAppPath` has exited so macOS
 * `SecCodeCopyGuestWithAttributes` checks on the running server's bundle never hit ENOENT.
 */
export function swapStagedMacAppIntoApplications({
  stagedAppPath,
  installedAppPath,
  preserveSource = true,
  skipCodesignVerify = false,
  skipLaunchServices = false,
  deps = {},
  log = (message) => console.log(message),
}) {
  if (!stagedAppPath || !NodeFS.existsSync(stagedAppPath)) {
    throw new Error(`Staged app bundle not found at ${String(stagedAppPath)}.`);
  }

  const parentDir = NodePath.dirname(installedAppPath);
  const appName = NodePath.basename(installedAppPath);
  const tempStagingPath = NodePath.join(parentDir, `.${appName}.staging.${process.pid}`);
  const backupAppPath = NodePath.join(parentDir, `.${appName}.backup.${process.pid}`);

  NodeFS.mkdirSync(parentDir, { recursive: true });
  cleanupBundlePath(tempStagingPath);
  cleanupBundlePath(backupAppPath);

  const copyBundle =
    deps.copyBundle ??
    ((src, dest) => {
      if (IS_DARWIN && !skipLaunchServices) {
        const res = NodeChildProcess.spawnSync("ditto", [src, dest], { encoding: "utf8" });
        if (res.error) throw res.error;
        if (res.status !== 0) {
          throw new Error(
            `ditto "${src}" "${dest}" failed (exit ${res.status}): ${(res.stderr || "").trim()}`,
          );
        }
        return;
      }
      NodeFS.cpSync(src, dest, { recursive: true, verbatimSymlinks: true });
    });

  const verifySignature =
    deps.verifySignature ??
    ((bundlePath) => {
      if (!IS_DARWIN) return;
      const res = NodeChildProcess.spawnSync(
        "codesign",
        ["--verify", "--deep", "--strict", bundlePath],
        { encoding: "utf8" },
      );
      if (res.error) throw res.error;
      if (res.status !== 0) {
        throw new Error(
          `codesign verification failed for ${bundlePath} (exit ${res.status}): ${(res.stderr || "").trim()}`,
        );
      }
    });

  let hadExisting = false;
  try {
    copyBundle(stagedAppPath, tempStagingPath);
    if (!skipLaunchServices && IS_DARWIN) {
      NodeChildProcess.spawnSync("xattr", ["-dr", "com.apple.quarantine", tempStagingPath], {
        stdio: "ignore",
      });
    }
    if (!skipCodesignVerify) {
      verifySignature(tempStagingPath);
      if (deps.verifyContinuity) {
        deps.verifyContinuity({ installedAppPath, stagedAppPath: tempStagingPath });
      } else if (!deps.verifySignature && IS_DARWIN && NodeFS.existsSync(installedAppPath)) {
        assertMacBundleContinuity({ installedAppPath, stagedAppPath: tempStagingPath });
      }
    }

    const checkBundleIdle = () => assertNoBundlePids(installedAppPath, deps);
    checkBundleIdle();

    hadExisting = NodeFS.existsSync(installedAppPath);
    if (hadExisting) {
      NodeFS.renameSync(installedAppPath, backupAppPath);
    }
    try {
      checkBundleIdle();
      NodeFS.renameSync(tempStagingPath, installedAppPath);
    } catch (error) {
      if (hadExisting && NodeFS.existsSync(backupAppPath) && !NodeFS.existsSync(installedAppPath)) {
        NodeFS.renameSync(backupAppPath, installedAppPath);
      }
      throw error;
    }
    cleanupBundlePath(backupAppPath);
  } catch (error) {
    cleanupBundlePath(tempStagingPath);
    throw error;
  }

  if (!skipLaunchServices && IS_DARWIN) {
    NodeChildProcess.spawnSync("touch", [installedAppPath], { stdio: "ignore" });
    NodeChildProcess.spawnSync(
      "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
      ["-f", installedAppPath],
      { stdio: "ignore" },
    );
    NodeChildProcess.spawnSync("mdimport", [installedAppPath], { stdio: "ignore" });
  }

  if (!preserveSource) {
    cleanupBundlePath(stagedAppPath);
  }

  log(`[restart:mac] Swapped staged build into ${installedAppPath}.`);
  return { swapped: true, stagedAppPath, installedAppPath, hadExisting };
}

/**
 * Atomically update `devices.m5` in `~/.t3-custom/fleet/state.json` after swapping the staged bundle.
 */
export function recordM5InstalledInFleetState(
  fleetStatePath,
  { buildId = null, detail = "swapped & restarted", now = () => Date.now() } = {},
) {
  if (!fleetStatePath || !NodeFS.existsSync(fleetStatePath)) {
    return false;
  }
  try {
    const state = JSON.parse(NodeFS.readFileSync(fleetStatePath, "utf8"));
    if (!state || typeof state !== "object") return false;
    state.devices = state.devices ?? {};
    const prev = state.devices.m5 ?? {};
    const resolvedBuildId =
      buildId ?? prev.pendingBuildId ?? state.desiredBuildId ?? prev.installedBuildId ?? null;
    const nextM5 = {
      ...withoutPendingFields(prev),
      status: "installed",
      installedBuildId: resolvedBuildId,
      updatedAt: new Date(now()).toISOString(),
      detail,
    };
    delete nextM5.stagedAppPath;
    delete nextM5.restartHelperPid;
    state.devices.m5 = nextM5;
    state.updatedAt = new Date(now()).toISOString();
    writeJsonFileAtomic(fleetStatePath, state);
    return true;
  } catch {
    return false;
  }
}

function recordM5DeferredBusyInFleetState(
  fleetStatePath,
  { buildId = null, stagedAppPath = null, gate, now = () => Date.now() },
) {
  if (!fleetStatePath || !NodeFS.existsSync(fleetStatePath)) {
    return false;
  }
  try {
    const state = JSON.parse(NodeFS.readFileSync(fleetStatePath, "utf8"));
    if (!state || typeof state !== "object") return false;
    state.devices = state.devices ?? {};
    const prev = state.devices.m5 ?? {};
    const nowIso = new Date(now()).toISOString();
    const nextM5 = {
      ...prev,
      status: "pending-busy",
      pendingBuildId: buildId ?? prev.pendingBuildId ?? state.desiredBuildId ?? null,
      stagedAppPath: stagedAppPath ?? prev.stagedAppPath ?? state.artifacts?.macos?.path ?? null,
      busySignal: gate?.signal ?? null,
      busyPhase: gate?.phase ?? null,
      lastAttemptAt: nowIso,
      updatedAt: nowIso,
      detail: `deferred (${gate?.reason ?? "active dictation"}); staged build awaits --sync --swap-m5`,
    };
    delete nextM5.restartHelperPid;
    state.devices.m5 = nextM5;
    state.updatedAt = nowIso;
    writeJsonFileAtomic(fleetStatePath, state);
    return true;
  } catch {
    return false;
  }
}

function recordM5SwapFailureInFleetState(
  fleetStatePath,
  { buildId = null, stagedAppPath = null, errorMessage, now = () => Date.now() },
) {
  if (!fleetStatePath || !NodeFS.existsSync(fleetStatePath)) {
    return false;
  }
  try {
    const state = JSON.parse(NodeFS.readFileSync(fleetStatePath, "utf8"));
    if (!state || typeof state !== "object") return false;
    state.devices = state.devices ?? {};
    const prev = state.devices.m5 ?? {};
    const nowIso = new Date(now()).toISOString();
    const nextM5 = {
      ...withoutBusyFields(prev),
      status: "pending-swap",
      pendingBuildId: buildId ?? prev.pendingBuildId ?? state.desiredBuildId ?? null,
      stagedAppPath: stagedAppPath ?? prev.stagedAppPath ?? state.artifacts?.macos?.path ?? null,
      lastAttemptAt: nowIso,
      updatedAt: nowIso,
      detail: `swap failed (${String(errorMessage).slice(0, 200)}); previous bundle relaunched — queued for --sync`,
    };
    delete nextM5.restartHelperPid;
    state.devices.m5 = nextM5;
    state.updatedAt = nowIso;
    writeJsonFileAtomic(fleetStatePath, state);
    return true;
  } catch {
    return false;
  }
}

/**
 * Gracefully quit any running instances of `<installedAppPath>`, optionally swap a verified
 * staged `.app` into `<installedAppPath>` strictly after the old process exits, relaunch via
 * LaunchServices, and verify the new app comes up and picks work back up.
 */
export async function restartInstalledMacApp(options) {
  const {
    installedAppPath,
    stagedAppPath = null,
    fleetStatePath = null,
    buildId = null,
    productName,
    stateDir,
    force = false,
    forceWhileDictating = false,
    delayMs = 0,
    shutdownTimeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
    stallQuitWaitMs = DEFAULT_STALL_QUIT_WAIT_MS,
    launchTimeoutMs = DEFAULT_LAUNCH_TIMEOUT_MS,
    readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS,
    resumeObserveTimeoutMs = DEFAULT_RESUME_OBSERVE_TIMEOUT_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    skipCodesignVerify = false,
    skipLaunchServices = false,
    statusPath = stateDir ? NodePath.join(stateDir, "logs", "install-restart-status.json") : null,
    log = (message) => console.log(message),
    deps = {},
  } = options;

  const listProcesses =
    deps.listProcesses ?? (() => listRunningMacAppProcesses(installedAppPath, productName));
  const listBundleProcesses =
    deps.listBundlePids ?? (deps.listProcesses ? () => [] : () => listBundlePids(installedAppPath));
  const bundleDrainTimeoutMs = options.bundleDrainTimeoutMs ?? DEFAULT_BUNDLE_DRAIN_TIMEOUT_MS;
  const resolveBundleMtime =
    deps.resolveBundleMtime ?? (() => resolveInstalledBundleMtimeMs(installedAppPath));
  const readAutoResume = deps.readAutoResume ?? (() => readAutoResumeReadiness(stateDir));
  const isPidAlive = deps.isPidAlive ?? defaultIsPidAlive;
  const sendSignal = deps.sendSignal ?? ((pid, sig) => process.kill(pid, sig));
  const launchApp = deps.launchApp ?? (() => defaultLaunchMacApp(installedAppPath));
  const queryControl = deps.queryControl ?? sendControlRequest;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? (() => Date.now());
  const performSwap = () => {
    if (!stagedAppPath) return false;
    if (deps.swapStagedApp) {
      deps.swapStagedApp({ stagedAppPath, installedAppPath });
      return true;
    }
    swapStagedMacAppIntoApplications({
      stagedAppPath,
      installedAppPath,
      preserveSource: true,
      skipCodesignVerify,
      skipLaunchServices,
      log,
    });
    return true;
  };
  const recordFleetState = (detail) => {
    if (deps.recordFleetState) {
      deps.recordFleetState({ buildId, detail });
      return;
    }
    if (fleetStatePath) {
      recordM5InstalledInFleetState(fleetStatePath, { buildId, detail, now });
    }
  };
  const recordSwapFailure = (errorMessage) => {
    if (fleetStatePath) {
      recordM5SwapFailureInFleetState(fleetStatePath, {
        buildId,
        stagedAppPath,
        errorMessage,
        now,
      });
    }
  };
  const runDictationGate = async () => {
    if (forceWhileDictating) {
      return {
        busy: false,
        bypassed: true,
        signal: null,
        source: null,
        phase: null,
        clientId: null,
        reason: "bypassed (--force-while-dictating)",
      };
    }
    if (typeof deps.checkDictationGate === "function") {
      return deps.checkDictationGate();
    }
    if (!stateDir && deps.listProcesses) {
      return {
        busy: false,
        bypassed: false,
        signal: null,
        source: null,
        phase: null,
        clientId: null,
        reason: "clear",
      };
    }
    return checkDeviceDictationGate({
      device: {
        id: "m5",
        label: "This M5",
        role: "macos-local",
        platform: "macos",
        productName,
      },
      stateDir,
      forceWhileDictating,
      nowMs: now(),
      skipHostProcessProbes: Boolean(deps.listProcesses),
      deps: {
        queryControl,
        checkPidAlive: isPidAlive,
        ...(deps.listProcesses ? { fetchFn: null } : {}),
      },
    });
  };

  if (delayMs > 0) {
    log(`[restart:mac] Waiting ${delayMs}ms before graceful restart...`);
    await sleep(delayMs);
  }

  const runningBefore = listProcesses();
  const bundleMtimeMs = resolveBundleMtime();
  const hasPendingSwap = Boolean(stagedAppPath);
  const decision = evaluateRestartNeed({
    runningProcesses: runningBefore,
    bundleMtimeMs,
    force,
    hasPendingSwap,
  });
  const autoResume = stateDir
    ? readAutoResume()
    : {
        enabled: true,
        parseOk: true,
        settingsPath: null,
        disabledProjectIds: [],
        reason: "no-state-dir",
      };

  if (!decision.needed) {
    const receipt = {
      status: "skipped",
      reason: decision.reason,
      installedAppPath,
      swapped: false,
      oldPids: decision.pids,
      newPid: decision.pids[0] ?? null,
      autoResume,
      completedAt: new Date(now()).toISOString(),
    };
    writeStatusReceipt(statusPath, receipt);
    if (decision.reason === "not-running") {
      log(`[restart:mac] ${productName} is not running; no restart needed.`);
    } else {
      log(
        `[restart:mac] ${productName} (pid ${decision.pids.join(", ")}) is already running the installed build; no restart needed.`,
      );
    }
    return receipt;
  }

  const dictationGate = await runDictationGate();
  if (dictationGate?.busy) {
    if (fleetStatePath) {
      recordM5DeferredBusyInFleetState(fleetStatePath, {
        buildId,
        stagedAppPath,
        gate: dictationGate,
        now,
      });
    }
    const receipt = {
      status: "deferred-busy",
      reason: dictationGate.reason,
      dictationGate,
      installedAppPath,
      ...(stagedAppPath ? { stagedAppPath } : {}),
      swapped: false,
      oldPids: decision.pids,
      newPid: decision.pids[0] ?? null,
      autoResume,
      completedAt: new Date(now()).toISOString(),
    };
    writeStatusReceipt(statusPath, receipt);
    log(
      `[restart:mac] Deferred ${productName} swap/restart: ${dictationGate.reason} (signal=${dictationGate.signal}, phase=${dictationGate.phase}).`,
    );
    return receipt;
  }

  if (decision.reason === "pending-swap-not-running") {
    try {
      performSwap();
    } catch (error) {
      const swapError = error instanceof Error ? error : new Error(String(error));
      recordSwapFailure(swapError.message);
      const receipt = {
        status: "failed",
        reason: "swap-failed-not-running",
        installedAppPath,
        stagedAppPath,
        swapped: false,
        swapError: swapError.message,
        oldPids: [],
        newPid: null,
        autoResume,
        completedAt: new Date(now()).toISOString(),
      };
      writeStatusReceipt(statusPath, receipt);
      throw swapError;
    }
    recordFleetState("swapped staged build (app not running)");
    const receipt = {
      status: "swapped",
      reason: decision.reason,
      installedAppPath,
      stagedAppPath,
      swapped: true,
      oldPids: [],
      newPid: null,
      autoResume,
      completedAt: new Date(now()).toISOString(),
    };
    writeStatusReceipt(statusPath, receipt);
    log(
      `[restart:mac] ${productName} is not running; swapped staged build into ${installedAppPath}.`,
    );
    return receipt;
  }

  if (!autoResume.enabled) {
    log(
      `[restart:mac] WARNING: Automatic thread resume after restart is disabled (${autoResume.reason}) in ${autoResume.settingsPath ?? "settings.json"}.`,
    );
  } else if (autoResume.disabledProjectIds.length > 0) {
    log(
      `[restart:mac] Note: Auto-resume is enabled globally, but disabled for ${autoResume.disabledProjectIds.length} project override(s).`,
    );
  }

  const preStatus = stateDir ? await queryWorkingStatus(stateDir, queryControl) : null;
  const oldPids = decision.pids;
  const oldPidSet = new Set(oldPids);
  log(
    `[restart:mac] Gracefully restarting ${productName} (pid ${oldPids.join(", ")}, reason: ${decision.reason}${preStatus ? `, pre-restart: ${preStatus.summary}` : ""})...`,
  );

  // Step 1: Send SIGTERM directly to the exact main Electron PID(s).
  // DesktopLifecycle's SIGTERM handler runs prepareForShutdown (persisting continuations with
  // processLossCount: 0) before quitting, without macOS Automation prompts or LaunchServices
  // routing AppleEvents to the newly swapped bundle.
  const waitForExit = async (pids, timeoutMs) => {
    const deadline = now() + timeoutMs;
    while (now() < deadline) {
      const alive = pids.filter((pid) => isPidAlive(pid));
      if (alive.length === 0) return [];
      await sleep(pollIntervalMs);
    }
    return pids.filter((pid) => isPidAlive(pid));
  };

  for (const pid of oldPids) {
    try {
      sendSignal(pid, "SIGTERM");
    } catch {
      // already exited
    }
  }
  let remaining = await waitForExit(oldPids, shutdownTimeoutMs);

  // If DesktopLifecycle's shutdown stalled past its 10s threshold, a second SIGTERM triggers
  // its clean exit path (`exitIfShutdownStalled`).
  if (remaining.length > 0) {
    log(
      `[restart:mac] Shutdown still waiting on pid ${remaining.join(", ")}; sending second SIGTERM...`,
    );
    for (const pid of remaining) {
      try {
        sendSignal(pid, "SIGTERM");
      } catch {
        // already exited
      }
    }
    remaining = await waitForExit(remaining, stallQuitWaitMs);
  }

  if (remaining.length > 0) {
    log(
      `[restart:mac] WARNING: pid ${remaining.join(", ")} did not exit gracefully; sending SIGKILL.`,
    );
    for (const pid of remaining) {
      try {
        sendSignal(pid, "SIGKILL");
      } catch {
        // already exited
      }
    }
    remaining = await waitForExit(remaining, 2_000);
  }

  // Drain any remaining bundle processes (helpers, backend server, etc.) before swapping so
  // we never unlink a bundle while any process is still executing from it.
  let survivingBundlePids = [...remaining];
  if (stagedAppPath && survivingBundlePids.length === 0) {
    const drainDeadline = now() + bundleDrainTimeoutMs;
    let bundlePids = listBundleProcesses();
    while (bundlePids.length > 0 && now() < drainDeadline) {
      await sleep(pollIntervalMs);
      bundlePids = listBundleProcesses();
    }
    if (bundlePids.length > 0) {
      log(
        `[restart:mac] Stopping remaining bundle process(es) (pid ${bundlePids.join(", ")}) before swap...`,
      );
      for (const pid of bundlePids) {
        try {
          sendSignal(pid, "SIGTERM");
        } catch {
          // already exited
        }
      }
      bundlePids = await waitForExit(bundlePids, Math.min(3_000, bundleDrainTimeoutMs));
      if (bundlePids.length > 0) {
        log(
          `[restart:mac] WARNING: bundle process(es) pid ${bundlePids.join(", ")} did not exit; sending SIGKILL.`,
        );
        for (const pid of bundlePids) {
          try {
            sendSignal(pid, "SIGKILL");
          } catch {
            // already exited
          }
        }
        bundlePids = await waitForExit(bundlePids, 2_000);
      }
    }
    survivingBundlePids = bundlePids;
  }

  // Brief settle for home-owner lock file release.
  await sleep(Math.min(500, pollIntervalMs * 2));

  // Step 1.5: Swap the staged bundle strictly after the old app has exited, before relaunch.
  // If any bundle process survived or the swap fails, keep the previous bundle intact and still
  // relaunch it below so the M5 server is never left down.
  let swapped = false;
  let swapError = null;
  if (stagedAppPath) {
    if (survivingBundlePids.length > 0) {
      swapError = new Error(
        `Skipped swap because process(es) survived shutdown (pid ${survivingBundlePids.join(", ")}).`,
      );
      log(
        `[restart:mac] ERROR: ${swapError.message} Leaving ${installedAppPath} untouched and relaunching existing bundle.`,
      );
      recordSwapFailure(swapError.message);
    } else {
      try {
        swapped = performSwap();
        recordFleetState("swapped staged build (relaunching)");
      } catch (error) {
        swapError = error instanceof Error ? error : new Error(String(error));
        log(
          `[restart:mac] ERROR: Swap of staged build failed after app quit (${swapError.message}); relaunching existing bundle ${installedAppPath}.`,
        );
        recordSwapFailure(swapError.message);
      }
    }
  }

  // Step 2: Relaunch the installed bundle (new if swap succeeded, previous if swap failed).
  launchApp();

  // Step 3: Wait for a new main process PID.
  let newProcess = null;
  const launchDeadline = now() + launchTimeoutMs;
  while (now() < launchDeadline) {
    try {
      const runningNow = listProcesses();
      newProcess = runningNow.find((entry) => !oldPidSet.has(entry.pid)) ?? null;
      if (newProcess) break;
    } catch {
      // Transient ps scan failure while relaunching; retry until deadline.
    }
    await sleep(pollIntervalMs);
  }

  if (!newProcess) {
    const receipt = {
      status: "failed",
      reason: "relaunch-timeout",
      installedAppPath,
      oldPids,
      newPid: null,
      autoResume,
      preWorkingCount: preStatus?.workingCount ?? null,
      postWorkingCount: null,
      completedAt: new Date(now()).toISOString(),
    };
    writeStatusReceipt(statusPath, receipt);
    throw new Error(`Timed out waiting for ${productName} to relaunch from ${installedAppPath}.`);
  }

  // Step 4: Verify the relaunched process stays alive, wait for control socket readiness
  // (confirms backend + renderer are live), and observe automatic continuation pickup.
  let livePid = newProcess.pid;
  const resolveAlivePid = () => {
    if (isPidAlive(livePid)) return livePid;
    try {
      const replacement = listProcesses().find((entry) => !oldPidSet.has(entry.pid));
      if (replacement && isPidAlive(replacement.pid)) {
        livePid = replacement.pid;
        return livePid;
      }
    } catch {
      // Transient ps scan failure; keep polling.
    }
    return null;
  };

  let postStatus = null;
  if (stateDir) {
    const readyDeadline = now() + readyTimeoutMs;
    while (now() < readyDeadline) {
      if (resolveAlivePid() === null) {
        const receipt = {
          status: "failed",
          reason: "relaunched-process-exited",
          installedAppPath,
          oldPids,
          newPid: livePid,
          autoResume,
          preWorkingCount: preStatus?.workingCount ?? null,
          postWorkingCount: null,
          postSummary: null,
          controlSocketReady: false,
          completedAt: new Date(now()).toISOString(),
        };
        writeStatusReceipt(statusPath, receipt);
        throw new Error(
          `Relaunched ${productName} (pid ${livePid}) exited before its control socket became ready.`,
        );
      }
      postStatus = await queryWorkingStatus(stateDir, queryControl);
      if (postStatus?.ok) break;
      await sleep(pollIntervalMs * 2);
    }

    if (!postStatus?.ok) {
      const aliveAfterTimeout = resolveAlivePid() !== null;
      const reason = aliveAfterTimeout ? "control-socket-timeout" : "relaunched-process-exited";
      const receipt = {
        status: "failed",
        reason,
        installedAppPath,
        oldPids,
        newPid: livePid,
        autoResume,
        preWorkingCount: preStatus?.workingCount ?? null,
        postWorkingCount: null,
        postSummary: null,
        controlSocketReady: false,
        completedAt: new Date(now()).toISOString(),
      };
      writeStatusReceipt(statusPath, receipt);
      throw new Error(
        aliveAfterTimeout
          ? `Timed out waiting for ${productName} (pid ${livePid}) control socket to become ready.`
          : `Relaunched ${productName} (pid ${livePid}) exited before its control socket became ready.`,
      );
    }

    if ((preStatus?.workingCount ?? 0) > 0 && autoResume.enabled && postStatus.workingCount === 0) {
      const resumeDeadline = now() + resumeObserveTimeoutMs;
      while (now() < resumeDeadline) {
        await sleep(pollIntervalMs * 2);
        const latest = await queryWorkingStatus(stateDir, queryControl);
        if (latest?.ok) {
          postStatus = latest;
          if (latest.workingCount > 0) break;
        }
      }
    }
  } else {
    await sleep(Math.min(1_000, pollIntervalMs * 4));
    if (resolveAlivePid() === null) {
      const receipt = {
        status: "failed",
        reason: "relaunched-process-exited",
        installedAppPath,
        oldPids,
        newPid: livePid,
        autoResume,
        preWorkingCount: null,
        postWorkingCount: null,
        postSummary: null,
        controlSocketReady: false,
        completedAt: new Date(now()).toISOString(),
      };
      writeStatusReceipt(statusPath, receipt);
      throw new Error(
        `Relaunched ${productName} (pid ${livePid}) exited immediately after launch.`,
      );
    }
  }

  if (swapError !== null) {
    const receipt = {
      status: "failed",
      reason: "swap-failed-relaunched-previous",
      installedAppPath,
      ...(stagedAppPath ? { stagedAppPath } : {}),
      swapped: false,
      swapError: swapError.message,
      oldPids,
      newPid: livePid,
      autoResume,
      preWorkingCount: preStatus?.workingCount ?? null,
      postWorkingCount: postStatus?.workingCount ?? null,
      postSummary: postStatus?.summary ?? null,
      controlSocketReady: postStatus?.ok === true,
      completedAt: new Date(now()).toISOString(),
    };
    writeStatusReceipt(statusPath, receipt);
    log(
      `[restart:mac] Relaunched previous ${productName} (pid ${livePid}) after swap failure; staged build remains pending-swap for --sync.`,
    );
    throw swapError;
  }

  if (swapped) {
    recordFleetState(`swapped & restarted (pid ${livePid})`);
  }

  const receipt = {
    status: "restarted",
    reason: decision.reason,
    installedAppPath,
    ...(stagedAppPath ? { stagedAppPath } : {}),
    swapped,
    oldPids,
    newPid: livePid,
    autoResume,
    preWorkingCount: preStatus?.workingCount ?? null,
    postWorkingCount: postStatus?.workingCount ?? null,
    postSummary: postStatus?.summary ?? null,
    controlSocketReady: postStatus?.ok === true,
    completedAt: new Date(now()).toISOString(),
  };
  writeStatusReceipt(statusPath, receipt);

  log(
    `[restart:mac] Restarted ${productName}: pid ${oldPids.join(", ")} -> ${livePid}${postStatus?.ok ? ` (${postStatus.summary})` : ""}.`,
  );
  return receipt;
}

/**
 * Recover an M5 `pending-swap` recorded in `fleetStatePath` (e.g. after an interrupted deploy or
 * `--no-m5-restart`). Skips cleanly if a live detached restart helper is already active.
 */
export async function recoverPendingM5Swap({
  fleetStatePath,
  installedAppPath,
  productName,
  stateDir,
  forceWhileDictating = false,
  delayMs = DEFAULT_DETACHED_DELAY_MS,
  skipCodesignVerify = false,
  skipLaunchServices = false,
  log = (message) => console.log(message),
  deps = {},
}) {
  if (!fleetStatePath || !NodeFS.existsSync(fleetStatePath)) {
    return { status: "not-pending" };
  }
  const state = JSON.parse(NodeFS.readFileSync(fleetStatePath, "utf8"));
  const m5Record = state?.devices?.m5;
  if (!m5Record || (m5Record.status !== "pending-swap" && m5Record.status !== "pending-busy")) {
    return { status: "not-pending" };
  }

  const isPidAlive = deps.isPidAlive ?? defaultIsPidAlive;
  if (
    typeof m5Record.restartHelperPid === "number" &&
    Number.isInteger(m5Record.restartHelperPid) &&
    isPidAlive(m5Record.restartHelperPid)
  ) {
    return { status: "deferred-helper-alive", helperPid: m5Record.restartHelperPid };
  }

  const stagedAppPath = m5Record.stagedAppPath ?? state?.artifacts?.macos?.path ?? null;
  if (!stagedAppPath || !NodeFS.existsSync(stagedAppPath)) {
    return { status: "missing-staged-artifact", stagedAppPath };
  }

  const targetBuildId =
    m5Record.pendingBuildId ?? state?.artifacts?.macos?.buildId ?? state?.desiredBuildId ?? null;
  const listProcesses =
    deps.listProcesses ?? (() => listRunningMacAppProcesses(installedAppPath, productName));
  const isInsideMacApp =
    deps.isRunningInsideMacApp ?? ((running) => isRunningInsideMacApp(running));
  const scheduleDetached = deps.scheduleDetached ?? scheduleDetachedMacAppRestart;
  const now = deps.now ?? (() => Date.now());

  if (!forceWhileDictating) {
    const gate =
      typeof deps.checkDictationGate === "function"
        ? await deps.checkDictationGate()
        : stateDir || !deps.listProcesses
          ? await checkDeviceDictationGate({
              device: {
                id: "m5",
                label: "This M5",
                role: "macos-local",
                platform: "macos",
                productName,
              },
              stateDir,
              forceWhileDictating,
              nowMs: now(),
              skipHostProcessProbes: Boolean(deps.listProcesses),
              deps: {
                checkPidAlive: isPidAlive,
                ...(deps.listProcesses ? { fetchFn: null } : {}),
              },
            })
          : null;
    if (gate?.busy) {
      recordM5DeferredBusyInFleetState(fleetStatePath, {
        buildId: targetBuildId,
        stagedAppPath,
        gate,
        now,
      });
      log(
        `[restart:mac] Deferred pending M5 swap: ${gate.reason} (signal=${gate.signal}, phase=${gate.phase}).`,
      );
      return {
        status: "deferred-busy",
        reason: gate.reason,
        signal: gate.signal,
        phase: gate.phase,
        stagedAppPath,
      };
    }
  }

  const running = listProcesses();
  if (running.length > 0 && isInsideMacApp(running)) {
    const scheduled = scheduleDetached({
      installedAppPath,
      stagedAppPath,
      fleetStatePath,
      buildId: targetBuildId,
      productName,
      stateDir,
      force: true,
      forceWhileDictating,
      delayMs,
    });
    state.devices.m5 = {
      ...withoutBusyFields(m5Record),
      status: "pending-swap",
      restartHelperPid: scheduled.pid,
      updatedAt: new Date(now()).toISOString(),
      detail: `swap & restart scheduled (helper pid ${scheduled.pid})`,
    };
    state.updatedAt = new Date(now()).toISOString();
    writeJsonFileAtomic(fleetStatePath, state);
    return {
      status: "scheduled-detached",
      helperPid: scheduled.pid,
      logPath: scheduled.logPath,
    };
  }

  return restartInstalledMacApp({
    installedAppPath,
    stagedAppPath,
    fleetStatePath,
    buildId: targetBuildId,
    productName,
    stateDir,
    force: true,
    forceWhileDictating,
    skipCodesignVerify,
    skipLaunchServices,
    log,
    deps,
  });
}

/**
 * Spawn `scripts/restart-local-mac.mjs` in a detached session (`setsid`) so it survives
 * quitting the T3 Code process that launched `install:mac`.
 */
export function scheduleDetachedMacAppRestart({
  installedAppPath,
  stagedAppPath = null,
  fleetStatePath = null,
  buildId = null,
  productName,
  stateDir,
  force = true,
  forceWhileDictating = false,
  delayMs = DEFAULT_DETACHED_DELAY_MS,
  logPath = stateDir
    ? NodePath.join(stateDir, "logs", "install-restart.log")
    : NodePath.join(NodeOS.tmpdir(), "t3code-install-restart.log"),
  deps = {},
}) {
  const spawn = deps.spawn ?? NodeChildProcess.spawn;
  const scriptPath = NodePath.resolve(
    NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
    "..",
    "restart-local-mac.mjs",
  );
  NodeFS.mkdirSync(NodePath.dirname(logPath), { recursive: true });
  const logFd = NodeFS.openSync(logPath, "a");
  const args = [
    scriptPath,
    "--sync",
    "--app-path",
    installedAppPath,
    "--product-name",
    productName,
    "--delay-ms",
    String(delayMs),
    ...(stagedAppPath ? ["--staged-app-path", stagedAppPath] : []),
    ...(fleetStatePath ? ["--fleet-state-path", fleetStatePath] : []),
    ...(buildId ? ["--build-id", buildId] : []),
    ...(stateDir ? ["--state-dir", stateDir] : []),
    ...(force ? ["--force"] : []),
    ...(forceWhileDictating ? ["--force-while-dictating"] : []),
  ];
  try {
    const childEnv = {
      ...sanitizeMacLaunchEnv(process.env),
      // Explicit opt-out so agentScope.reapMacJobs / Claude descendant reaping never kills the
      // detached swap/restart helper when the calling agent session closes or goes idle.
      // defaultLaunchMacApp() runs sanitizeMacLaunchEnv() again before `open -a`, so the
      // relaunched desktop app never inherits T3CODE_DETACHED_JOB=1.
      T3CODE_DETACHED_JOB: "1",
    };
    let helperExecPath = process.execPath;
    if (helperExecPath.includes(".app/Contents/MacOS/")) {
      const externalCandidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node"];
      const whichNode = NodeChildProcess.spawnSync("/usr/bin/which", ["node"], {
        encoding: "utf8",
      });
      if (whichNode.status === 0 && whichNode.stdout?.trim()) {
        externalCandidates.unshift(whichNode.stdout.trim());
      }
      const externalNode = externalCandidates.find(
        (candidate) =>
          candidate && !candidate.includes(".app/Contents/") && NodeFS.existsSync(candidate),
      );
      if (externalNode) {
        helperExecPath = externalNode;
      } else {
        childEnv.ELECTRON_RUN_AS_NODE = "1";
      }
    }
    const child = spawn(helperExecPath, args, {
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env: childEnv,
    });
    child.unref();
    return { pid: child.pid ?? null, logPath };
  } finally {
    NodeFS.closeSync(logFd);
  }
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

/**
 * Build a POSIX shell script that installs a `ditto -c -k --keepParent` archive of
 * `<productName>.app` from stdin and gracefully restarts the app if it runs. A caller that must
 * look again after the transfer runs it in phases: `stage` reads and verifies the archive without
 * touching the installed app, then `swap` installs it or `discard` deletes it.
 */
export function buildRemoteMacInstallAndRestartScript({
  productName,
  defaultHomeDirName = ".t3-custom",
  restart = true,
  phase = "all",
  stageToken = null,
}) {
  if (phase !== "all" && !/^[\w-]+$/.test(stageToken ?? "")) {
    throw new Error(`Remote install phase "${phase}" needs a stage token.`);
  }
  const appName = `${productName}.app`;
  const installedAppPath = `/Applications/${appName}`;
  const execPath = `${installedAppPath}/Contents/MacOS/${productName}`;
  const homeDirRel = defaultHomeDirName || ".t3";

  const remoteUnsetKeys = STRIPPED_LAUNCH_ENV_EXACT_KEYS.join(" ");
  const remotePrefixPattern = `^(${STRIPPED_LAUNCH_ENV_PREFIXES.join("|")})`;

  return `set -eu
APP_NAME=${shellQuote(appName)}
PRODUCT_NAME=${shellQuote(productName)}
INSTALLED_APP=${shellQuote(installedAppPath)}
EXEC_PATH=${shellQuote(execPath)}
HOME_DIR_REL=${shellQuote(homeDirRel)}
STAGING_DIR="/Applications/.$APP_NAME.staging.${phase === "all" ? "$$" : `gate-${stageToken}`}"
STAGING_APP="$STAGING_DIR/$APP_NAME"
BACKUP_APP="/Applications/.$APP_NAME.backup.$$"

cleanup() {
  rm -rf "$STAGING_DIR"
}
trap cleanup EXIT
${
  phase === "discard"
    ? "exit 0"
    : phase === "swap"
      ? `if [ ! -d "$STAGING_APP" ]; then
  echo "[install:mac][remote] Staged app not found at $STAGING_APP" >&2
  exit 1
fi`
      : `
${phase === "stage" ? `rm -rf "/Applications/.$APP_NAME.staging.gate-"*` : `rm -rf "$STAGING_DIR" "$BACKUP_APP"`}
mkdir -p "$STAGING_DIR"
/usr/bin/ditto -x -k - "$STAGING_DIR"
if [ ! -d "$STAGING_APP" ]; then
  echo "[install:mac][remote] Extracted app not found at $STAGING_APP" >&2
  exit 1
fi

/usr/bin/xattr -dr com.apple.quarantine "$STAGING_APP" 2>/dev/null || true
/usr/bin/codesign --verify --deep --strict "$STAGING_APP"${
          phase === "stage"
            ? `
trap - EXIT
echo "[install:mac][remote] Staged $STAGING_APP; $INSTALLED_APP is untouched."
exit 0`
            : ""
        }`
}

find_main_pids() {
  _ps_out="$(LC_ALL=C /bin/ps -axo pid=,command=)" || {
    echo "[install:mac][remote] ERROR: ps failed; refusing to guess running state." >&2
    exit 1
  }
  printf '%s\n' "$_ps_out" | /usr/bin/awk -v self="$$" 'BEGIN { found = 0 } $1 == self { found = 1 } END { exit(found ? 0 : 1) }' || {
    echo "[install:mac][remote] ERROR: ps output incomplete (missing pid $$)." >&2
    exit 1
  }
  printf '%s\n' "$_ps_out" | /usr/bin/awk -v exe="$EXEC_PATH" '
    {
      pid = $1
      sub(/^[[:space:]]*[0-9]+[[:space:]]+/, "", $0)
      cmd = $0
      if (cmd != exe && index(cmd, exe " ") != 1) next
      rest = substr(cmd, length(exe) + 1)
      if (index(rest, " --type=") > 0) next
      if (index(rest, " --bootstrap-fd") > 0) next
      if (index(rest, " acp-mcp-bridge") > 0) next
      if (index(rest, "compileCache.cjs") > 0) next
      if (index(rest, ".asar/") > 0) next
      print pid
    }
  '
}

find_bundle_pids() {
  _ps_comm="$(LC_ALL=C /bin/ps -axo pid=,comm=)" || {
    echo "[install:mac][remote] ERROR: ps failed; refusing to swap." >&2
    exit 1
  }
  printf '%s\n' "$_ps_comm" | /usr/bin/awk -v self="$$" 'BEGIN { found = 0 } $1 == self { found = 1 } END { exit(found ? 0 : 1) }' || {
    echo "[install:mac][remote] ERROR: ps output incomplete (missing pid $$)." >&2
    exit 1
  }
  printf '%s\n' "$_ps_comm" | /usr/bin/awk -v prefix="$INSTALLED_APP/Contents/" '
    {
      pid = $1
      sub(/^[[:space:]]*[0-9]+[[:space:]]+/, "", $0)
      if (index($0, prefix) == 1) print pid
    }
  '
}

OLD_PIDS="$(find_main_pids | /usr/bin/tr '\\n' ' ' | /usr/bin/awk '{$1=$1; print}')"
${
  restart
    ? `
SETTINGS_PATH="$HOME/$HOME_DIR_REL/userdata/settings.json"
if [ -f "$SETTINGS_PATH" ] && /usr/bin/grep -Eq '"continueThreadsAfterServerUpdate"[[:space:]]*:[[:space:]]*false' "$SETTINGS_PATH"; then
  echo "[install:mac][remote] WARNING: continueThreadsAfterServerUpdate is false in $SETTINGS_PATH; active threads will not auto-resume." >&2
fi

wait_exited() {
  max_ticks="$1"
  tick=0
  while [ "$tick" -lt "$max_ticks" ]; do
    still_alive=""
    for p in $OLD_PIDS; do
      if /bin/kill -0 "$p" 2>/dev/null; then
        still_alive="$still_alive $p"
      fi
    done
    if [ -z "$still_alive" ]; then
      return 0
    fi
    /bin/sleep 0.25
    tick=$((tick + 1))
  done
  return 1
}

if [ -n "$OLD_PIDS" ]; then
  echo "[install:mac][remote] Gracefully stopping $PRODUCT_NAME (pid $OLD_PIDS) before swapping bundle..."
  for p in $OLD_PIDS; do
    /bin/kill -TERM "$p" 2>/dev/null || true
  done
  if ! wait_exited 100; then
    echo "[install:mac][remote] Shutdown still waiting on pid $OLD_PIDS; sending second SIGTERM..."
    for p in $OLD_PIDS; do
      /bin/kill -TERM "$p" 2>/dev/null || true
    done
    if ! wait_exited 20; then
      echo "[install:mac][remote] WARNING: pid $OLD_PIDS did not exit gracefully; sending SIGKILL." >&2
      for p in $OLD_PIDS; do
        /bin/kill -KILL "$p" 2>/dev/null || true
      done
      if ! wait_exited 8; then
        echo "[install:mac][remote] ERROR: pid $OLD_PIDS survived SIGKILL; refusing to swap bundle." >&2
        exit 1
      fi
    fi
  fi
  /bin/sleep 0.5
fi

STILL_RUNNING="$(find_bundle_pids | /usr/bin/tr '\n' ' ' | /usr/bin/awk '{$1=$1; print}')"
if [ -n "$STILL_RUNNING" ]; then
  echo "[install:mac][remote] ERROR: bundle process(es) still running (pid $STILL_RUNNING); refusing to swap." >&2
  exit 1
fi

relaunch_remote_app() {
  (
    unset ${remoteUnsetKeys}
    for _k in $(/usr/bin/env | /usr/bin/awk -F= '/${remotePrefixPattern}/ { print $1 }'); do
      unset "$_k"
    done
    /usr/bin/open -a "$INSTALLED_APP"
  )
}

SWAP_FAILED=0
HAD_EXISTING=0
if [ -e "$INSTALLED_APP" ]; then
  HAD_EXISTING=1
  if ! mv "$INSTALLED_APP" "$BACKUP_APP"; then
    SWAP_FAILED=1
  fi
fi
if [ "$SWAP_FAILED" -eq 0 ]; then
  if ! mv "$STAGING_APP" "$INSTALLED_APP"; then
    SWAP_FAILED=1
    if [ "$HAD_EXISTING" -eq 1 ] && [ -e "$BACKUP_APP" ] && [ ! -e "$INSTALLED_APP" ]; then
      mv "$BACKUP_APP" "$INSTALLED_APP" || true
    fi
  fi
fi
if [ "$SWAP_FAILED" -ne 0 ]; then
  echo "[install:mac][remote] ERROR: Swap into $INSTALLED_APP failed; relaunching previous bundle..." >&2
  if [ -n "$OLD_PIDS" ] && [ -d "$INSTALLED_APP" ]; then
    relaunch_remote_app || true
  fi
  exit 1
fi
rm -rf "$BACKUP_APP" "$STAGING_DIR"

/usr/bin/touch "$INSTALLED_APP" || true
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$INSTALLED_APP" || true
/usr/bin/mdimport "$INSTALLED_APP" || true
echo "[install:mac][remote] Installed $INSTALLED_APP."

if [ -z "$OLD_PIDS" ]; then
  echo "[install:mac][remote] $PRODUCT_NAME is not running; no restart needed."
  exit 0
fi

relaunch_remote_app

NEW_PID=""
tick=0
while [ "$tick" -lt 120 ]; do
  for p in $(find_main_pids); do
    case " $OLD_PIDS " in
      *" $p "*) ;;
      *) NEW_PID="$p"; break ;;
    esac
  done
  if [ -n "$NEW_PID" ]; then
    break
  fi
  /bin/sleep 0.25
  tick=$((tick + 1))
done

if [ -z "$NEW_PID" ]; then
  echo "[install:mac][remote] Timed out waiting for $PRODUCT_NAME to relaunch." >&2
  exit 1
fi
/bin/sleep 1.5
if ! /bin/kill -0 "$NEW_PID" 2>/dev/null; then
  echo "[install:mac][remote] Relaunched $PRODUCT_NAME (pid $NEW_PID) exited immediately." >&2
  exit 1
fi
echo "[install:mac][remote] Restarted $PRODUCT_NAME: pid $OLD_PIDS -> $NEW_PID."
`
    : `
BUNDLE_PIDS="$(find_bundle_pids | /usr/bin/tr '\\n' ' ' | /usr/bin/awk '{$1=$1; print}')"
if [ -n "$OLD_PIDS" ] || [ -n "$BUNDLE_PIDS" ]; then
  echo "[install:mac][remote] Refusing to swap $INSTALLED_APP while running (pid \${OLD_PIDS:-$BUNDLE_PIDS}) with --no-restart (pending-swap)." >&2
  exit 1
fi

HAD_EXISTING=0
if [ -e "$INSTALLED_APP" ]; then
  HAD_EXISTING=1
  mv "$INSTALLED_APP" "$BACKUP_APP"
fi
if ! mv "$STAGING_APP" "$INSTALLED_APP"; then
  if [ "$HAD_EXISTING" -eq 1 ] && [ -e "$BACKUP_APP" ] && [ ! -e "$INSTALLED_APP" ]; then
    mv "$BACKUP_APP" "$INSTALLED_APP"
  fi
  exit 1
fi
rm -rf "$BACKUP_APP" "$STAGING_DIR"

/usr/bin/touch "$INSTALLED_APP" || true
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$INSTALLED_APP" || true
/usr/bin/mdimport "$INSTALLED_APP" || true
echo "[install:mac][remote] Installed $INSTALLED_APP."
echo "[install:mac][remote] Skipping remote restart (--no-restart)."
`
}`;
}
