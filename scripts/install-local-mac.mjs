import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  assertMacBundleContinuity,
  buildRemoteMacInstallAndRestartScript,
  evaluateRestartNeed,
  isRunningInsideMacApp,
  listRunningMacAppProcesses,
  readAutoResumeReadiness,
  resolveInstalledBundleMtimeMs,
  restartInstalledMacApp,
  scheduleDetachedMacAppRestart,
} from "./lib/mac-app-restart.mjs";
import { refuseHeldApp, refuseHeldChanges } from "./lib/held-changes.mjs";
import { ensurePatchedPackages } from "./lib/patched-packages.mjs";

const cliArgs = process.argv.slice(2);
const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const macOnly = cliArgs.includes("--mac-only") || process.env.T3CODE_INSTALL_MAC_ONLY === "1";

// Every T3 Code custom install must cover all 7 devices (M5, Old Mac mini, personal MacBook,
// Work MacBook, iPhone, iPad, Vision Pro) unless --mac-only is passed explicitly.
if (!macOnly) {
  console.log(
    "[install:mac] Delegating to 7-device fleet installer (M5, Old Mac mini, Mac laptop, Work MacBook, iPhone, iPad, Vision Pro). Pass --mac-only for Mac-only installs.",
  );
  const forwardedArgs = cliArgs.filter((arg) => arg !== "--mac-only");
  const delegated = NodeChildProcess.spawnSync(
    process.execPath,
    [NodePath.join(repoRoot, "scripts", "install-fleet.mjs"), ...forwardedArgs],
    {
      cwd: repoRoot,
      stdio: "inherit",
    },
  );
  if (delegated.error) {
    throw delegated.error;
  }
  process.exit(delegated.status ?? 1);
}

const noM5q = cliArgs.includes("--no-m5q");
const productName = process.env.T3CODE_DESKTOP_PRODUCT_NAME?.trim() || "T3 Code (Custom)";
const appBaseName = process.env.T3CODE_DESKTOP_APP_BASE_NAME?.trim() || "T3 Code Custom";
const appId = process.env.T3CODE_DESKTOP_APP_ID?.trim() || "com.technoplato.t3code";
// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone local install script has no Effect runtime.
const hostArch = NodeOS.arch();
const arch = process.env.T3CODE_DESKTOP_ARCH?.trim() || (hostArch === "arm64" ? "arm64" : "x64");
const skipBuild = cliArgs.includes("--skip-build");
const stageOnly = cliArgs.includes("--stage-only");
const noRestart =
  stageOnly || cliArgs.includes("--no-restart") || process.env.T3CODE_DESKTOP_NO_RESTART === "1";
const sharedHome =
  cliArgs.includes("--shared-home") || process.env.T3CODE_DESKTOP_SHARED_HOME === "1";
const defaultHomeDirName = sharedHome
  ? ""
  : process.env.T3CODE_DESKTOP_DEFAULT_HOME_DIR_NAME?.trim() || ".t3-custom";
const userDataDirName = sharedHome
  ? ""
  : process.env.T3CODE_DESKTOP_USER_DATA_DIR_NAME?.trim() || "t3code-custom";
const stagePackageName = sharedHome
  ? ""
  : process.env.T3CODE_DESKTOP_PACKAGE_NAME?.trim() || "t3code-custom";

function parseOptionalFlagValue(args, flag, defaultWhenBare) {
  const index = args.indexOf(flag);
  if (index === -1) return "";
  const next = args[index + 1];
  if (next && !next.startsWith("-")) return next;
  return defaultWhenBare;
}

const outputDir =
  parseOptionalFlagValue(cliArgs, "--output-dir", "") ||
  NodePath.join(repoRoot, "release", "custom");
const installedAppPath =
  parseOptionalFlagValue(cliArgs, "--app-path", "") ||
  NodePath.join("/Applications", `${productName}.app`);
const stagedOutputPath =
  parseOptionalFlagValue(cliArgs, "--staged-output", "") ||
  NodePath.join(outputDir, "staged", `${productName}.app`);
const stateDir =
  parseOptionalFlagValue(cliArgs, "--state-dir", "") ||
  NodePath.join(NodeOS.homedir(), defaultHomeDirName || ".t3", "userdata");

const laptopHost =
  parseOptionalFlagValue(cliArgs, "--laptop", "laptop-self") ||
  process.env.T3CODE_INSTALL_LAPTOP_HOST?.trim() ||
  "";
const rawRestartDelay = parseOptionalFlagValue(cliArgs, "--restart-delay", "3000");
const parsedRestartDelay = rawRestartDelay === "" ? 3_000 : Number(rawRestartDelay);
const restartDelayMs = Number.isFinite(parsedRestartDelay)
  ? Math.max(0, parsedRestartDelay)
  : 3_000;
const customMacIconPng = NodePath.join(repoRoot, "assets", "custom", "custom-macos-1024.png");
const macIconPng =
  process.env.T3CODE_DESKTOP_MAC_ICON_PNG?.trim() ||
  (NodeFS.existsSync(customMacIconPng) ? customMacIconPng : "");
const preferredSignTeamId = process.env.T3CODE_DESKTOP_SIGN_TEAM_ID?.trim() || "4EC72DECN9";

function resolveLocalSignIdentity() {
  const explicit = process.env.T3CODE_DESKTOP_SIGN_IDENTITY?.trim();
  if (explicit) {
    return explicit;
  }
  const allowAdhoc = process.env.T3CODE_DESKTOP_ALLOW_ADHOC === "1";

  const failOrFallback = (reason) => {
    if (allowAdhoc) {
      console.warn(
        `[install:mac] ${reason}; falling back to ad-hoc signing because T3CODE_DESKTOP_ALLOW_ADHOC=1 (TCC permissions will reset on rebuild).`,
      );
      return "-";
    }
    throw new Error(
      `[install:mac] ${reason}. Refusing to silently fall back to ad-hoc signing (which resets macOS TCC/Safari Automation permissions). Set T3CODE_DESKTOP_SIGN_IDENTITY or T3CODE_DESKTOP_ALLOW_ADHOC=1 to override.`,
    );
  };

  const found = NodeChildProcess.spawnSync(
    "security",
    ["find-identity", "-v", "-p", "codesigning"],
    {
      encoding: "utf8",
    },
  );
  if (found.status !== 0 || !found.stdout) {
    return failOrFallback("Failed to query codesigning identities from Keychain");
  }

  const candidates = [];
  for (const line of found.stdout.split("\n")) {
    const match = line.match(/^\s*\d+\)\s+([0-9A-F]{40})\s+"(Apple Development:[^"]+)"/);
    if (match) {
      candidates.push({ sha1: match[1], label: match[2] });
    }
  }

  const certDump = NodeChildProcess.spawnSync("security", ["find-certificate", "-a", "-Z", "-p"], {
    encoding: "utf8",
  });
  if (certDump.status !== 0 || !certDump.stdout) {
    return failOrFallback("Failed to inspect Keychain certificates");
  }
  const blocks = certDump.stdout.split(/(?=SHA-1 hash:)/);

  for (const candidate of candidates) {
    const matchingBlock = blocks.find((block) => block.includes(`SHA-1 hash: ${candidate.sha1}`));
    if (!matchingBlock) {
      continue;
    }
    const pemMatch = matchingBlock.match(
      /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/,
    );
    if (!pemMatch) {
      continue;
    }
    const subjectResult = NodeChildProcess.spawnSync("openssl", ["x509", "-noout", "-subject"], {
      input: pemMatch[0],
      encoding: "utf8",
    });
    if (subjectResult.status === 0 && subjectResult.stdout.includes(`OU=${preferredSignTeamId}`)) {
      console.log(`[install:mac] Signing with ${candidate.label} (team ${preferredSignTeamId}).`);
      return candidate.sha1;
    }
  }

  return failOrFallback(
    `No Apple Development signing identity found for team ${preferredSignTeamId}`,
  );
}

function run(command, args, options = {}) {
  const result = NodeChildProcess.spawnSync(command, args, {
    cwd: repoRoot,
    stdio: "inherit",
    ...options,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0 && !options.allowFailure) {
    process.exit(result.status ?? 1);
  }
  return result.status ?? 0;
}

const envPath = NodePath.join(repoRoot, ".env");
const envExamplePath = NodePath.join(repoRoot, ".env.example");
if (!NodeFS.existsSync(envPath) && NodeFS.existsSync(envExamplePath)) {
  NodeFS.copyFileSync(envExamplePath, envPath);
  console.log("[install:mac] Created .env from .env.example for T3 Connect sign-in and sync.");
}

if (!sharedHome) {
  const isolatedDb = NodePath.join(
    NodeOS.homedir(),
    defaultHomeDirName,
    "userdata",
    "statev2.sqlite",
  );
  if (!NodeFS.existsSync(isolatedDb)) {
    run(process.execPath, [
      "scripts/fork-userdata.mjs",
      "--dest",
      NodePath.join(NodeOS.homedir(), defaultHomeDirName),
    ]);
  }
}

function hasM5q() {
  if (noM5q || process.env.M5Q_LEASE_ID) return false;
  const check = NodeChildProcess.spawnSync("which", ["m5q"], { encoding: "utf8" });
  return check.status === 0 && Boolean(check.stdout?.trim());
}

if (!skipBuild) {
  refuseHeldChanges(repoRoot);
  ensurePatchedPackages(repoRoot);
  const desktopBuildArgs = [
    "scripts/build-desktop-artifact.ts",
    "--platform",
    "mac",
    "--target",
    "dir",
    "--arch",
    arch,
    "--output-dir",
    outputDir,
  ];
  const buildCommand = hasM5q() ? "m5q" : process.execPath;
  const buildArgs = hasM5q()
    ? ["run", "--class", "release", "--", process.execPath, ...desktopBuildArgs]
    : desktopBuildArgs;
  run(buildCommand, buildArgs, {
    env: {
      ...process.env,
      T3CODE_DESKTOP_SIGNED: "false",
      T3CODE_DESKTOP_APP_ID: appId,
      T3CODE_DESKTOP_PRODUCT_NAME: productName,
      T3CODE_DESKTOP_APP_BASE_NAME: appBaseName,
      T3CODE_DESKTOP_DEFAULT_HOME_DIR_NAME: defaultHomeDirName,
      T3CODE_DESKTOP_USER_DATA_DIR_NAME: userDataDirName,
      T3CODE_DESKTOP_PACKAGE_NAME: stagePackageName,
      T3CODE_DESKTOP_MAC_ICON_PNG: macIconPng,
      T3CODE_DESKTOP_DISABLE_UPDATES: "true",
    },
  });
}

const macDirName = arch === "arm64" ? "mac-arm64" : "mac";
const builtAppPath = NodePath.join(outputDir, macDirName, `${productName}.app`);
if (!NodeFS.existsSync(builtAppPath)) {
  console.error(`[install:mac] Built app not found at ${builtAppPath}`);
  process.exit(1);
}
refuseHeldApp(builtAppPath);

const stagedParentDir = NodePath.dirname(stagedOutputPath);
const stagedBasename = NodePath.basename(stagedOutputPath);
const stagingWorkPath = NodePath.join(stagedParentDir, `.${stagedBasename}.work.${process.pid}`);
const stagingBackupPath = NodePath.join(stagedParentDir, `.${stagedBasename}.prev.${process.pid}`);

const cleanupPath = (targetPath) => {
  if (NodeFS.existsSync(targetPath)) {
    NodeFS.rmSync(targetPath, { recursive: true, force: true });
  }
};

NodeFS.mkdirSync(stagedParentDir, { recursive: true });
cleanupPath(stagingWorkPath);
cleanupPath(stagingBackupPath);

try {
  // Stage, sign, and verify strictly inside the staging path so a running server's bundle at
  // /Applications/<productName>.app is never modified or deleted before the server exits.
  run("ditto", [builtAppPath, stagingWorkPath]);
  run("xattr", ["-dr", "com.apple.quarantine", stagingWorkPath], { allowFailure: true });
  const signIdentity = resolveLocalSignIdentity();
  run("codesign", ["--force", "--deep", "--sign", signIdentity, stagingWorkPath]);
  run("codesign", ["--verify", "--deep", "--strict", stagingWorkPath]);
  if (process.env.T3CODE_DESKTOP_ALLOW_ADHOC !== "1" && NodeFS.existsSync(installedAppPath)) {
    const continuity = assertMacBundleContinuity({
      installedAppPath,
      stagedAppPath: stagingWorkPath,
    });
    if (continuity.checked && continuity.staged) {
      console.log(
        `[install:mac] Identity continuity verified (bundleId=${continuity.staged.bundleId}, team=${continuity.staged.teamId}, asar=${continuity.staged.asarPackageName}, helpers=${continuity.staged.helpers.length}).`,
      );
    }
  }

  const hadExistingStaged = NodeFS.existsSync(stagedOutputPath);
  if (hadExistingStaged) {
    NodeFS.renameSync(stagedOutputPath, stagingBackupPath);
  }
  try {
    NodeFS.renameSync(stagingWorkPath, stagedOutputPath);
  } catch (error) {
    if (
      hadExistingStaged &&
      NodeFS.existsSync(stagingBackupPath) &&
      !NodeFS.existsSync(stagedOutputPath)
    ) {
      NodeFS.renameSync(stagingBackupPath, stagedOutputPath);
    }
    throw error;
  }
  cleanupPath(stagingBackupPath);
} catch (error) {
  cleanupPath(stagingWorkPath);
  throw error;
}

console.log(
  `[install:mac] Staged signed app at ${stagedOutputPath} (installed bundle ${installedAppPath} untouched; home: ~/${defaultHomeDirName || ".t3"}, profile: ${userDataDirName || "t3code-v2"}).`,
);

async function deployToRemoteMac(host) {
  const remoteScript = buildRemoteMacInstallAndRestartScript({
    productName,
    defaultHomeDirName: defaultHomeDirName || ".t3",
    restart: !noRestart,
  });
  const encodedScript = Buffer.from(remoteScript, "utf8").toString("base64");
  const sshCommand = `SCRIPT="$(printf '%s' '${encodedScript}' | /usr/bin/base64 -D)" && /bin/sh -c "$SCRIPT"`;

  console.log(`[install:mac] Deploying signed ${productName}.app to ${host}...`);
  await new Promise((resolve, reject) => {
    const ditto = NodeChildProcess.spawn(
      "ditto",
      ["-c", "-k", "--keepParent", stagedOutputPath, "-"],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const ssh = NodeChildProcess.spawn("ssh", ["-o", "BatchMode=yes", host, sshCommand], {
      stdio: ["pipe", "inherit", "inherit"],
    });

    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      ditto.kill("SIGTERM");
      ssh.kill("SIGTERM");
      reject(error);
    };

    ditto.on("error", fail);
    ssh.on("error", fail);
    ssh.stdin.on("error", (error) => {
      if (error?.code !== "EPIPE") fail(error);
    });
    ditto.stdout.pipe(ssh.stdin);

    let dittoCode = null;
    let sshCode = null;
    const maybeFinish = () => {
      if (settled || dittoCode === null || sshCode === null) return;
      settled = true;
      if (dittoCode !== 0) {
        reject(new Error(`ditto failed with exit code ${dittoCode} while streaming to ${host}`));
        return;
      }
      if (sshCode !== 0) {
        reject(new Error(`Remote install on ${host} failed with exit code ${sshCode}`));
        return;
      }
      resolve(undefined);
    };

    ditto.on("close", (code) => {
      dittoCode = code ?? 1;
      maybeFinish();
    });
    ssh.on("close", (code) => {
      sshCode = code ?? 1;
      maybeFinish();
    });
  });
}

// Deploy and restart any requested remote Mac BEFORE restarting the local app, so a local
// restart never interrupts remote deployment.
if (laptopHost) {
  await deployToRemoteMac(laptopHost);
}

if (noRestart) {
  console.log(
    `[install:mac] Skipping swap & automatic restart (${stageOnly ? "--stage-only" : "--no-restart"}); ${installedAppPath} left untouched.`,
  );
  console.log(
    `[install:mac] To swap & restart later: node scripts/restart-local-mac.mjs --staged-app-path "${stagedOutputPath}"`,
  );
} else {
  const running = listRunningMacAppProcesses(installedAppPath, productName);
  const bundleMtimeMs = resolveInstalledBundleMtimeMs(installedAppPath);
  const decision = evaluateRestartNeed({
    runningProcesses: running,
    bundleMtimeMs,
    force: !skipBuild,
    hasPendingSwap: true,
  });

  if (decision.reason === "pending-swap-not-running") {
    await restartInstalledMacApp({
      installedAppPath,
      stagedAppPath: stagedOutputPath,
      productName,
      stateDir,
      force: true,
    });
  } else if (decision.needed) {
    const autoResume = readAutoResumeReadiness(stateDir);
    if (!autoResume.enabled) {
      console.warn(
        `[install:mac] WARNING: Automatic thread resume after restart is disabled (${autoResume.reason}) in ${autoResume.settingsPath}.`,
      );
    } else if (autoResume.disabledProjectIds.length > 0) {
      console.log(
        `[install:mac] Auto-resume enabled globally (disabled for ${autoResume.disabledProjectIds.length} project override(s)).`,
      );
    } else {
      console.log(
        `[install:mac] Auto-resume verified (${autoResume.reason}); active threads will resume automatically after restart.`,
      );
    }

    if (isRunningInsideMacApp(running)) {
      const scheduled = scheduleDetachedMacAppRestart({
        installedAppPath,
        stagedAppPath: stagedOutputPath,
        productName,
        stateDir,
        force: true,
        delayMs: restartDelayMs,
      });
      console.log(
        `[install:mac] Running inside ${productName} (pid ${decision.pids.join(", ")}); scheduled detached graceful swap & restart in ${restartDelayMs}ms (helper pid ${scheduled.pid}).`,
      );
      console.log(`[install:mac] Restart log: ${scheduled.logPath}`);
    } else {
      await restartInstalledMacApp({
        installedAppPath,
        stagedAppPath: stagedOutputPath,
        productName,
        stateDir,
        force: true,
      });
    }
  }
}
