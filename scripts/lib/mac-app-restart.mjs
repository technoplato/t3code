import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { sendControlRequest } from "../t3-control.mjs";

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

const STRIPPED_LAUNCH_ENV_KEYS = new Set([
  "ELECTRON_RUN_AS_NODE",
  "ELECTRON_NO_ASAR",
  "ELECTRON_ENABLE_LOGGING",
  "NODE_OPTIONS",
  "NODE_CHANNEL_FD",
  "NODE_CHANNEL_SERIALIZATION_MODE",
  "BROWSER",
  "GEMINI_HOME",
  "__CFBundleIdentifier",
]);

const STRIPPED_LAUNCH_ENV_PREFIXES = ["T3CODE_", "T3_ACP_MCP_", "ANTIGRAVITY_"];

/**
 * Strip Electron-as-Node, agent-harness, and T3-session variables so `/usr/bin/open -a`
 * launches the GUI desktop app cleanly instead of inheriting `ELECTRON_RUN_AS_NODE=1`.
 */
export function sanitizeMacLaunchEnv(sourceEnv = process.env) {
  const sanitized = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    if (STRIPPED_LAUNCH_ENV_KEYS.has(key)) continue;
    if (STRIPPED_LAUNCH_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    if (key === "TMPDIR" && (value.includes("antigravity-tmp") || value.includes("/providers/"))) {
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
 * Decide whether the installed Mac app needs a restart.
 */
export function evaluateRestartNeed({ runningProcesses, bundleMtimeMs, force = false }) {
  const pids = runningProcesses.map((entry) => entry.pid);
  if (runningProcesses.length === 0) {
    return { needed: false, reason: "not-running", pids };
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

export function resolveInstalledBundleMtimeMs(installedAppPath) {
  const candidates = [
    NodePath.join(installedAppPath, "Contents", "Resources", "app.asar"),
    installedAppPath,
  ];
  for (const candidate of candidates) {
    try {
      return NodeFS.statSync(candidate).mtimeMs;
    } catch {
      // try next candidate
    }
  }
  return null;
}

export function listRunningMacAppProcesses(installedAppPath, productName) {
  const result = NodeChildProcess.spawnSync("ps", ["-axo", "pid=,ppid=,lstart=,command="], {
    encoding: "utf8",
  });
  if (result.status !== 0 || !result.stdout) return [];
  return parseMacAppProcesses(result.stdout, installedAppPath, productName);
}

export function isRunningInsideMacApp(runningProcesses, currentPid = process.pid) {
  if (runningProcesses.length === 0) return false;
  const result = NodeChildProcess.spawnSync("ps", ["-axo", "pid=,ppid="], {
    encoding: "utf8",
  });
  if (result.status !== 0 || !result.stdout) return false;
  const table = parseParentPidTable(result.stdout);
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

/**
 * Gracefully quit any running instances of `<installedAppPath>`, wait for clean shutdown
 * (so `ProviderRuntimeRecoveryService.prepareForShutdown` persists restart continuations),
 * relaunch via LaunchServices, and verify the new app comes up and picks work back up.
 */
export async function restartInstalledMacApp(options) {
  const {
    installedAppPath,
    productName,
    stateDir,
    force = false,
    delayMs = 0,
    shutdownTimeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
    stallQuitWaitMs = DEFAULT_STALL_QUIT_WAIT_MS,
    launchTimeoutMs = DEFAULT_LAUNCH_TIMEOUT_MS,
    readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS,
    resumeObserveTimeoutMs = DEFAULT_RESUME_OBSERVE_TIMEOUT_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    statusPath = stateDir ? NodePath.join(stateDir, "logs", "install-restart-status.json") : null,
    log = (message) => console.log(message),
    deps = {},
  } = options;

  const listProcesses =
    deps.listProcesses ?? (() => listRunningMacAppProcesses(installedAppPath, productName));
  const resolveBundleMtime =
    deps.resolveBundleMtime ?? (() => resolveInstalledBundleMtimeMs(installedAppPath));
  const readAutoResume = deps.readAutoResume ?? (() => readAutoResumeReadiness(stateDir));
  const isPidAlive = deps.isPidAlive ?? defaultIsPidAlive;
  const sendSignal = deps.sendSignal ?? ((pid, sig) => process.kill(pid, sig));
  const launchApp = deps.launchApp ?? (() => defaultLaunchMacApp(installedAppPath));
  const queryControl = deps.queryControl ?? sendControlRequest;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? (() => Date.now());

  if (delayMs > 0) {
    log(`[restart:mac] Waiting ${delayMs}ms before graceful restart...`);
    await sleep(delayMs);
  }

  const runningBefore = listProcesses();
  const bundleMtimeMs = resolveBundleMtime();
  const decision = evaluateRestartNeed({
    runningProcesses: runningBefore,
    bundleMtimeMs,
    force,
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
    await waitForExit(remaining, 2_000);
  }

  // Brief settle for home-owner lock file release.
  await sleep(Math.min(500, pollIntervalMs * 2));

  // Step 2: Relaunch the freshly installed bundle via LaunchServices.
  launchApp();

  // Step 3: Wait for a new main process PID.
  let newProcess = null;
  const launchDeadline = now() + launchTimeoutMs;
  while (now() < launchDeadline) {
    const runningNow = listProcesses();
    newProcess = runningNow.find((entry) => !oldPidSet.has(entry.pid)) ?? null;
    if (newProcess) break;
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
    const replacement = listProcesses().find((entry) => !oldPidSet.has(entry.pid));
    if (replacement && isPidAlive(replacement.pid)) {
      livePid = replacement.pid;
      return livePid;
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

  const receipt = {
    status: "restarted",
    reason: decision.reason,
    installedAppPath,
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
 * Spawn `scripts/restart-local-mac.mjs` in a detached session (`setsid`) so it survives
 * quitting the T3 Code process that launched `install:mac`.
 */
export function scheduleDetachedMacAppRestart({
  installedAppPath,
  productName,
  stateDir,
  force = true,
  delayMs = DEFAULT_DETACHED_DELAY_MS,
  logPath = stateDir
    ? NodePath.join(stateDir, "logs", "install-restart.log")
    : NodePath.join(NodeOS.tmpdir(), "t3code-install-restart.log"),
}) {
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
    ...(stateDir ? ["--state-dir", stateDir] : []),
    ...(force ? ["--force"] : []),
  ];
  try {
    const childEnv = sanitizeMacLaunchEnv(process.env);
    if (process.execPath.includes(".app/Contents/MacOS/")) {
      childEnv.ELECTRON_RUN_AS_NODE = "1";
    }
    const child = NodeChildProcess.spawn(process.execPath, args, {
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
 * Build a POSIX shell script run via `ssh <host> sh -s` that receives a `ditto -c -k --keepParent`
 * archive of `<productName>.app` on stdin, stages + strips quarantine + verifies code signature +
 * atomically swaps `/Applications/<productName>.app`, and gracefully restarts it if running.
 */
export function buildRemoteMacInstallAndRestartScript({
  productName,
  defaultHomeDirName = ".t3-custom",
  restart = true,
}) {
  const appName = `${productName}.app`;
  const installedAppPath = `/Applications/${appName}`;
  const execPath = `${installedAppPath}/Contents/MacOS/${productName}`;
  const homeDirRel = defaultHomeDirName || ".t3";

  return `set -eu
APP_NAME=${shellQuote(appName)}
PRODUCT_NAME=${shellQuote(productName)}
INSTALLED_APP=${shellQuote(installedAppPath)}
EXEC_PATH=${shellQuote(execPath)}
HOME_DIR_REL=${shellQuote(homeDirRel)}
STAGING_DIR="/Applications/.$APP_NAME.staging.$$"
BACKUP_APP="/Applications/.$APP_NAME.backup.$$"

cleanup() {
  rm -rf "$STAGING_DIR"
}
trap cleanup EXIT

rm -rf "$STAGING_DIR" "$BACKUP_APP"
mkdir -p "$STAGING_DIR"
/usr/bin/ditto -x -k - "$STAGING_DIR"
STAGING_APP="$STAGING_DIR/$APP_NAME"
if [ ! -d "$STAGING_APP" ]; then
  echo "[install:mac][remote] Extracted app not found at $STAGING_APP" >&2
  exit 1
fi

/usr/bin/xattr -dr com.apple.quarantine "$STAGING_APP" 2>/dev/null || true
/usr/bin/codesign --verify --deep --strict "$STAGING_APP"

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
${
  restart
    ? `
SETTINGS_PATH="$HOME/$HOME_DIR_REL/userdata/settings.json"
if [ -f "$SETTINGS_PATH" ] && /usr/bin/grep -Eq '"continueThreadsAfterServerUpdate"[[:space:]]*:[[:space:]]*false' "$SETTINGS_PATH"; then
  echo "[install:mac][remote] WARNING: continueThreadsAfterServerUpdate is false in $SETTINGS_PATH; active threads will not auto-resume." >&2
fi

find_main_pids() {
  /bin/ps -axo pid=,command= | /usr/bin/awk -v exe="$EXEC_PATH" '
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

OLD_PIDS="$(find_main_pids | /usr/bin/tr '\\n' ' ' | /usr/bin/awk '{$1=$1; print}')"
if [ -z "$OLD_PIDS" ]; then
  echo "[install:mac][remote] $PRODUCT_NAME is not running; no restart needed."
  exit 0
fi

echo "[install:mac][remote] Gracefully restarting $PRODUCT_NAME (pid $OLD_PIDS)..."
for p in $OLD_PIDS; do
  /bin/kill -TERM "$p" 2>/dev/null || true
done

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
    wait_exited 8 || true
  fi
fi

/bin/sleep 0.5
/usr/bin/env -u ELECTRON_RUN_AS_NODE -u ELECTRON_NO_ASAR -u NODE_OPTIONS /usr/bin/open -a "$INSTALLED_APP"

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
    : `echo "[install:mac][remote] Skipping remote restart (--no-restart)."
`
}`;
}
