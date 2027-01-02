#!/usr/bin/env node
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { checkDeviceDictationGate } from "./lib/dictation-gate.mjs";
import { createFleetDevices } from "./lib/fleet-config.mjs";
import { refuseHeldApp } from "./lib/held-changes.mjs";
import {
  evaluateRestartNeed,
  isRunningInsideMacApp,
  listRunningMacAppProcesses,
  readAutoResumeReadiness,
  resolveInstalledBundleMtimeMs,
  restartInstalledMacApp,
  scheduleDetachedMacAppRestart,
} from "./lib/mac-app-restart.mjs";

function parseArgs(argv) {
  let productName = process.env.T3CODE_DESKTOP_PRODUCT_NAME?.trim() || "T3 Code (Custom)";
  let appPath = "";
  let stagedAppPath = "";
  let fleetStatePath = "";
  let buildId = "";
  let sharedHome = process.env.T3CODE_DESKTOP_SHARED_HOME === "1";
  let stateDir = "";
  let force = false;
  let forceWhileDictating = false;
  let checkOnly = false;
  let mode = "auto"; // "auto" | "sync" | "detached"
  let delayMs = 3_000;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--force") force = true;
    else if (arg === "--force-while-dictating") forceWhileDictating = true;
    else if (arg === "--check") checkOnly = true;
    else if (arg === "--sync") mode = "sync";
    else if (arg === "--detached") mode = "detached";
    else if (arg === "--shared-home") sharedHome = true;
    else if (arg === "--product-name" && argv[i + 1]) {
      productName = argv[i + 1];
      i += 1;
    } else if (arg === "--app-path" && argv[i + 1]) {
      appPath = argv[i + 1];
      i += 1;
    } else if (arg === "--staged-app-path" && argv[i + 1]) {
      stagedAppPath = argv[i + 1];
      i += 1;
    } else if (arg === "--fleet-state-path" && argv[i + 1]) {
      fleetStatePath = argv[i + 1];
      i += 1;
    } else if (arg === "--build-id" && argv[i + 1]) {
      buildId = argv[i + 1];
      i += 1;
    } else if (arg === "--state-dir" && argv[i + 1]) {
      stateDir = argv[i + 1];
      i += 1;
    } else if (arg === "--delay-ms" && argv[i + 1]) {
      delayMs = Math.max(0, Number(argv[i + 1]) || 0);
      i += 1;
    } else if (arg === "-h" || arg === "--help") {
      return { help: true };
    }
  }

  const installedAppPath = appPath || NodePath.join("/Applications", `${productName}.app`);
  const defaultHomeDirName = sharedHome
    ? ".t3"
    : process.env.T3CODE_DESKTOP_DEFAULT_HOME_DIR_NAME?.trim() || ".t3-custom";
  const resolvedStateDir =
    stateDir || NodePath.join(NodeOS.homedir(), defaultHomeDirName, "userdata");

  return {
    help: false,
    productName,
    installedAppPath,
    stagedAppPath: stagedAppPath || null,
    fleetStatePath: fleetStatePath || null,
    buildId: buildId || null,
    stateDir: resolvedStateDir,
    force,
    forceWhileDictating,
    checkOnly,
    mode,
    delayMs,
  };
}

function reportDeferred(productName, reason) {
  console.warn(
    `[restart:mac] ${productName} was not restarted: ${reason} (exit 2). Run this again once dictation ends, or pass --force-while-dictating.`,
  );
  process.exitCode = 2;
}

function printHelp() {
  console.log(`restart-local-mac — gracefully restart installed T3 Code (Custom) when needed

Usage:
  node scripts/restart-local-mac.mjs [options]

Exits 2 when dictation puts the restart off.

Options:
  --check                     Check whether restart is needed (exit 2 if needed, 0 otherwise)
  --force                     Restart even if running process appears newer than app.asar
  --force-while-dictating     Manual-only escape hatch: restart even if dictation is active
  --sync                      Wait synchronously for quit, swap, relaunch, and readiness
  --detached                  Schedule restart in a detached helper process
  --delay-ms <ms>             Delay before quitting (default: 3000 when detached, 0 when sync)
  --app-path <path>           Override installed .app bundle path
  --staged-app-path <path>    Swap this verified staged .app into --app-path after quit and before relaunch
  --fleet-state-path <path>   Update devices.m5 in fleet state.json once swapped
  --build-id <id>             Build ID to record in fleet state.json when swapped
  --product-name <name>       Override product name (default: "T3 Code (Custom)")
  --state-dir <path>          Override userdata dir (default: ~/.t3-custom/userdata)
  --shared-home               Target ~/.t3/userdata instead of ~/.t3-custom/userdata
`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.stagedAppPath && !opts.checkOnly) refuseHeldApp(opts.stagedAppPath);

  const running = listRunningMacAppProcesses(opts.installedAppPath, opts.productName);
  const bundleMtimeMs = resolveInstalledBundleMtimeMs(opts.installedAppPath);
  const decision = evaluateRestartNeed({
    runningProcesses: running,
    bundleMtimeMs,
    force: opts.force,
    hasPendingSwap: Boolean(opts.stagedAppPath),
  });
  const autoResume = readAutoResumeReadiness(opts.stateDir);

  if (opts.checkOnly) {
    console.log(
      JSON.stringify(
        {
          installedAppPath: opts.installedAppPath,
          stagedAppPath: opts.stagedAppPath,
          bundleMtimeIso: bundleMtimeMs ? new Date(bundleMtimeMs).toISOString() : null,
          runningProcesses: running.map((p) => ({
            pid: p.pid,
            startedAt: p.startedAtRaw,
          })),
          restartNeeded: decision.needed,
          reason: decision.reason,
          autoResume,
        },
        null,
        2,
      ),
    );
    if (decision.needed) process.exitCode = 2;
    return;
  }

  if (!decision.needed) {
    if (decision.reason === "not-running") {
      console.log(`[restart:mac] ${opts.productName} is not running; no restart needed.`);
    } else {
      console.log(
        `[restart:mac] ${opts.productName} (pid ${decision.pids.join(", ")}) is already running the installed build; no restart needed.`,
      );
    }
    return;
  }

  const useDetached =
    decision.reason !== "pending-swap-not-running" &&
    (opts.mode === "detached" || (opts.mode === "auto" && isRunningInsideMacApp(running)));

  if (useDetached) {
    // The detached helper checks again, but nobody reads its exit code.
    const gate = await checkDeviceDictationGate({
      device: {
        ...createFleetDevices().find((device) => device.role === "macos-local"),
        productName: opts.productName,
      },
      stateDir: opts.stateDir,
      forceWhileDictating: opts.forceWhileDictating,
    });
    if (gate.busy) {
      reportDeferred(opts.productName, gate.reason);
      return;
    }
    const scheduled = scheduleDetachedMacAppRestart({
      installedAppPath: opts.installedAppPath,
      stagedAppPath: opts.stagedAppPath,
      fleetStatePath: opts.fleetStatePath,
      buildId: opts.buildId,
      productName: opts.productName,
      stateDir: opts.stateDir,
      force: opts.force,
      forceWhileDictating: opts.forceWhileDictating,
      delayMs: opts.delayMs,
    });
    console.log(
      `[restart:mac] Scheduled detached graceful restart for ${opts.productName} (old pid ${decision.pids.join(", ")}, helper pid ${scheduled.pid}, auto-resume: ${autoResume.enabled ? "enabled" : `WARNING: ${autoResume.reason}`}).`,
    );
    console.log(`[restart:mac] Log: ${scheduled.logPath}`);
    return;
  }

  const receipt = await restartInstalledMacApp({
    installedAppPath: opts.installedAppPath,
    stagedAppPath: opts.stagedAppPath,
    fleetStatePath: opts.fleetStatePath,
    buildId: opts.buildId,
    productName: opts.productName,
    stateDir: opts.stateDir,
    force: opts.force,
    forceWhileDictating: opts.forceWhileDictating,
    delayMs: opts.mode === "sync" && process.argv.includes("--delay-ms") ? opts.delayMs : 0,
  });
  if (receipt.status === "deferred-busy") reportDeferred(opts.productName, receipt.reason);
}

main().catch((error) => {
  console.error(`[restart:mac] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
