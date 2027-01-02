/* oxlint-disable effecttsgo/node-builtin-import -- Tests standalone Node macOS install/restart utilities. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";

import { heldChanges } from "./held-changes.mjs";
import {
  MacBundleContinuityError,
  MacProcessScanError,
  assertMacBundleContinuity,
  assertNoBundlePids,
  buildRemoteMacInstallAndRestartScript,
  cleanupBundlePath,
  evaluateRestartNeed,
  isAncestorOfPid,
  isRunningInsideMacApp,
  listBundlePids,
  listRunningMacAppProcesses,
  parseBundlePids,
  parseCodesignInfo,
  parseDesignatedRequirement,
  parseMacAppProcesses,
  parseParentPidTable,
  readAutoResumeReadiness,
  recordM5InstalledInFleetState,
  recoverPendingM5Swap,
  resolveInstalledBundleMtimeMs,
  restartInstalledMacApp,
  sanitizeMacLaunchEnv,
  scheduleDetachedMacAppRestart,
  swapStagedMacAppIntoApplications,
} from "./mac-app-restart.mjs";

const APP_PATH = "/Applications/T3 Code (Custom).app";
const PRODUCT_NAME = "T3 Code (Custom)";

describe("parseMacAppProcesses", () => {
  it("matches only main Electron processes for the exact installed bundle and ignores helpers, servers, and Beta", () => {
    const sample = [
      `91168 1 Wed Dec  2 16:30:20 2026 /Applications/T3 Code (Custom).app/Contents/MacOS/T3 Code (Custom)`,
      `91172 91168 Wed Dec  2 16:30:21 2026 /Applications/T3 Code (Custom).app/Contents/Frameworks/T3 Code (Custom) Helper.app/Contents/MacOS/T3 Code (Custom) Helper --type=gpu-process`,
      `91187 91168 Wed Dec  2 16:30:21 2026 /Applications/T3 Code (Custom).app/Contents/Frameworks/T3 Code (Custom) Helper (Renderer).app/Contents/MacOS/T3 Code (Custom) Helper (Renderer) --type=renderer`,
      `91188 91168 Wed Dec  2 16:30:21 2026 /Applications/T3 Code (Custom).app/Contents/MacOS/T3 Code (Custom) --require /Applications/T3 Code (Custom).app/Contents/Resources/app.asar/apps/desktop/dist-electron/compileCache.cjs /Applications/T3 Code (Custom).app/Contents/Resources/app.asar/apps/server/dist/bin.mjs --bootstrap-fd 3`,
      `55717 91188 Thu Dec  3 09:00:04 2026 /Applications/T3 Code (Custom).app/Contents/MacOS/T3 Code (Custom) /Applications/T3 Code (Custom).app/Contents/Resources/app.asar/apps/server/dist/bin.mjs acp-mcp-bridge`,
      `77777 1 Wed Dec  2 12:00:00 2026 /Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta)`,
    ].join("\n");

    const parsed = parseMacAppProcesses(sample, APP_PATH, PRODUCT_NAME);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.pid).toBe(91168);
    expect(parsed[0]?.ppid).toBe(1);
    expect(parsed[0]?.startedAtMs).toBe(Date.parse("Wed Dec  2 16:30:20 2026"));
  });
});

describe("evaluateRestartNeed", () => {
  it("reports not-running, stale-process, already-current, and updated-bundle accurately", () => {
    const bundleMtimeMs = Date.parse("2026-12-02T16:59:36-05:00");
    const olderProc = {
      pid: 91168,
      ppid: 1,
      startedAtRaw: "Wed Dec  2 16:30:20 2026",
      startedAtMs: Date.parse("2026-12-02T16:30:20-05:00"),
      command: "",
    };
    const newerProc = {
      pid: 99001,
      ppid: 1,
      startedAtRaw: "Wed Dec  2 17:01:00 2026",
      startedAtMs: Date.parse("2026-12-02T17:01:00-05:00"),
      command: "",
    };

    expect(evaluateRestartNeed({ runningProcesses: [], bundleMtimeMs })).toEqual({
      needed: false,
      reason: "not-running",
      pids: [],
    });
    expect(evaluateRestartNeed({ runningProcesses: [olderProc], bundleMtimeMs })).toEqual({
      needed: true,
      reason: "stale-process",
      pids: [91168],
    });
    expect(evaluateRestartNeed({ runningProcesses: [newerProc], bundleMtimeMs })).toEqual({
      needed: false,
      reason: "already-current",
      pids: [99001],
    });
    expect(
      evaluateRestartNeed({ runningProcesses: [newerProc], bundleMtimeMs, force: true }),
    ).toEqual({
      needed: true,
      reason: "updated-bundle",
      pids: [99001],
    });
    expect(
      evaluateRestartNeed({ runningProcesses: [], bundleMtimeMs, hasPendingSwap: true }),
    ).toEqual({
      needed: true,
      reason: "pending-swap-not-running",
      pids: [],
    });
    expect(
      evaluateRestartNeed({ runningProcesses: [newerProc], bundleMtimeMs, hasPendingSwap: true }),
    ).toEqual({
      needed: true,
      reason: "pending-swap",
      pids: [99001],
    });
  });
});

describe("isAncestorOfPid", () => {
  it("detects when the current command runs inside the target Electron process tree", () => {
    const table = parseParentPidTable(
      ["91168 1", "91188 91168", "59756 91188", "80001 59756", "80002 80001", "50000 1"].join("\n"),
    );
    expect(isAncestorOfPid([91168], 80002, table)).toBe(true);
    expect(isAncestorOfPid([91168], 50000, table)).toBe(false);
    expect(isAncestorOfPid([91168], 91168, table)).toBe(true);
  });
});

describe("readAutoResumeReadiness", () => {
  it("defaults enabled when settings.json is absent and detects opt-outs or parse errors", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-auto-resume-test-"));
    try {
      expect(readAutoResumeReadiness(dir)).toMatchObject({
        enabled: true,
        parseOk: true,
        reason: "default-enabled",
      });

      NodeFS.writeFileSync(
        NodePath.join(dir, "settings.json"),
        JSON.stringify({
          projectSettingsOverrides: {
            "proj-a": { continueThreadsAfterServerUpdate: false },
          },
        }),
      );
      expect(readAutoResumeReadiness(dir)).toMatchObject({
        enabled: true,
        parseOk: true,
        disabledProjectIds: ["proj-a"],
      });

      NodeFS.writeFileSync(
        NodePath.join(dir, "settings.json"),
        JSON.stringify({ continueThreadsAfterServerUpdate: false }),
      );
      expect(readAutoResumeReadiness(dir)).toMatchObject({
        enabled: false,
        parseOk: true,
        reason: "disabled-in-settings",
      });

      NodeFS.writeFileSync(NodePath.join(dir, "settings.json"), "{ invalid json");
      expect(readAutoResumeReadiness(dir)).toMatchObject({
        enabled: false,
        parseOk: false,
      });
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("restartInstalledMacApp", () => {
  it("gracefully quits stale app, relaunches, verifies control socket and resumed work, and writes receipt", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-restart-flow-"));
    try {
      const statusPath = NodePath.join(dir, "logs", "install-restart-status.json");
      let currentTime = 1_000_000;
      let oldAlive = true;
      let relaunched = false;
      let postStatusPolls = 0;

      const sendSignal = vi.fn((pid: number, signal: string) => {
        if (pid === 91168 && signal === "SIGTERM") oldAlive = false;
      });
      const launchApp = vi.fn(() => {
        relaunched = true;
      });
      const queryControl = vi.fn(async () => {
        if (!relaunched) {
          return {
            ok: true,
            summary: "t3 asks (working) · 2 working, 0 waiting",
            data: { counts: { working: 2 }, activeThread: { threadId: "t1", title: "t3 asks" } },
          };
        }
        postStatusPolls += 1;
        return {
          ok: true,
          summary:
            postStatusPolls < 2
              ? "t3 asks (idle) · 0 working, 0 waiting"
              : "t3 asks (working) · 2 working, 0 waiting",
          data: {
            counts: { working: postStatusPolls < 2 ? 0 : 2 },
            activeThread: { threadId: "t1", title: "t3 asks" },
          },
        };
      });

      const receipt = await restartInstalledMacApp({
        installedAppPath: APP_PATH,
        productName: PRODUCT_NAME,
        stateDir: dir,
        statusPath,
        force: true,
        log: () => {},
        deps: {
          listProcesses: () => {
            if (relaunched) {
              return [
                {
                  pid: 99123,
                  ppid: 1,
                  startedAtRaw: "Thu Dec  3 09:15:00 2026",
                  startedAtMs: currentTime,
                  command: "",
                },
              ];
            }
            return oldAlive
              ? [
                  {
                    pid: 91168,
                    ppid: 1,
                    startedAtRaw: "Wed Dec  2 16:30:20 2026",
                    startedAtMs: 500_000,
                    command: "",
                  },
                ]
              : [];
          },
          resolveBundleMtime: () => 900_000,
          readAutoResume: () => ({
            enabled: true,
            parseOk: true,
            settingsPath: NodePath.join(dir, "settings.json"),
            disabledProjectIds: [],
            reason: "enabled",
          }),
          isPidAlive: (pid: number) =>
            pid === 91168 ? oldAlive : pid === 99123 ? relaunched : false,
          sendSignal,
          launchApp,
          queryControl,
          sleep: async (ms: number) => {
            currentTime += ms;
          },
          now: () => currentTime,
        },
      });

      expect(sendSignal).toHaveBeenCalledWith(91168, "SIGTERM");
      expect(launchApp).toHaveBeenCalledOnce();
      expect(receipt).toMatchObject({
        status: "restarted",
        oldPids: [91168],
        newPid: 99123,
        preWorkingCount: 2,
        postWorkingCount: 2,
        controlSocketReady: true,
      });
      const written = JSON.parse(NodeFS.readFileSync(statusPath, "utf8"));
      expect(written.newPid).toBe(99123);
      expect(written.postWorkingCount).toBe(2);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails loudly and records relaunched-process-exited if the newly launched PID dies before readiness", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-restart-dead-"));
    try {
      const statusPath = NodePath.join(dir, "logs", "install-restart-status.json");
      let currentTime = 1_000_000;
      let oldAlive = true;
      let relaunched = false;
      let newAlive = false;

      await expect(
        restartInstalledMacApp({
          installedAppPath: APP_PATH,
          productName: PRODUCT_NAME,
          stateDir: dir,
          statusPath,
          force: true,
          log: () => {},
          deps: {
            listProcesses: () => {
              if (relaunched && newAlive) {
                // Simulates an Electron process that inherited ELECTRON_RUN_AS_NODE=1 and exits right after spawn.
                newAlive = false;
                return [
                  {
                    pid: 60368,
                    ppid: 1,
                    startedAtRaw: "Thu Dec  3 09:24:20 2026",
                    startedAtMs: currentTime,
                    command: "",
                  },
                ];
              }
              return oldAlive
                ? [
                    {
                      pid: 91168,
                      ppid: 1,
                      startedAtRaw: "Wed Dec  2 16:30:20 2026",
                      startedAtMs: 500_000,
                      command: "",
                    },
                  ]
                : [];
            },
            resolveBundleMtime: () => 900_000,
            readAutoResume: () => ({
              enabled: true,
              parseOk: true,
              settingsPath: NodePath.join(dir, "settings.json"),
              disabledProjectIds: [],
              reason: "enabled",
            }),
            isPidAlive: (pid: number) => (pid === 91168 ? oldAlive : false),
            sendSignal: (pid: number, signal: string) => {
              if (pid === 91168 && signal === "SIGTERM") oldAlive = false;
            },
            launchApp: () => {
              relaunched = true;
              newAlive = true;
            },
            queryControl: async () => ({ ok: false }),
            sleep: async (ms: number) => {
              currentTime += ms;
            },
            now: () => currentTime,
          },
        }),
      ).rejects.toThrow(/exited before its control socket became ready/);

      const written = JSON.parse(NodeFS.readFileSync(statusPath, "utf8"));
      expect(written).toMatchObject({
        status: "failed",
        reason: "relaunched-process-exited",
        newPid: 60368,
        controlSocketReady: false,
      });
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps installed bundle untouched until the running app exits when swapping a staged build", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-staged-swap-"));
    try {
      const appsDir = NodePath.join(dir, "Applications");
      const installedAppPath = NodePath.join(appsDir, `${PRODUCT_NAME}.app`);
      const stagedAppPath = NodePath.join(dir, "staged", `${PRODUCT_NAME}.app`);
      const fleetStatePath = NodePath.join(dir, "fleet", "state.json");
      const statusPath = NodePath.join(dir, "userdata", "logs", "install-restart-status.json");

      NodeFS.mkdirSync(NodePath.join(installedAppPath, "Contents", "Resources"), {
        recursive: true,
      });
      NodeFS.writeFileSync(
        NodePath.join(installedAppPath, "Contents", "Resources", "version.txt"),
        "v1-running",
      );
      NodeFS.mkdirSync(NodePath.join(stagedAppPath, "Contents", "Resources"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(stagedAppPath, "Contents", "Resources", "version.txt"),
        "v2-staged",
      );
      NodeFS.mkdirSync(NodePath.dirname(fleetStatePath), { recursive: true });
      NodeFS.writeFileSync(
        fleetStatePath,
        JSON.stringify({
          desiredBuildId: "build-v2",
          devices: {
            m5: {
              status: "pending-swap",
              installedBuildId: "build-v1",
              pendingBuildId: "build-v2",
              stagedAppPath,
            },
          },
        }),
      );

      let currentTime = 1_000_000;
      let oldAlive = true;
      let relaunched = false;
      const versionAtSigterm: string[] = [];
      const versionAtLaunch: string[] = [];

      const receipt = await restartInstalledMacApp({
        installedAppPath,
        stagedAppPath,
        fleetStatePath,
        buildId: "build-v2",
        productName: PRODUCT_NAME,
        stateDir: NodePath.join(dir, "userdata"),
        statusPath,
        skipCodesignVerify: true,
        skipLaunchServices: true,
        log: () => {},
        deps: {
          listProcesses: () => {
            if (relaunched) {
              return [
                {
                  pid: 99200,
                  ppid: 1,
                  startedAtRaw: "Thu Dec 17 17:10:00 2026",
                  startedAtMs: currentTime,
                  command: "",
                },
              ];
            }
            return oldAlive
              ? [
                  {
                    pid: 91200,
                    ppid: 1,
                    startedAtRaw: "Thu Dec 17 16:00:00 2026",
                    startedAtMs: 500_000,
                    command: "",
                  },
                ]
              : [];
          },
          resolveBundleMtime: () => 400_000,
          readAutoResume: () => ({
            enabled: true,
            parseOk: true,
            settingsPath: NodePath.join(dir, "userdata", "settings.json"),
            disabledProjectIds: [],
            reason: "enabled",
          }),
          isPidAlive: (pid: number) =>
            pid === 91200 ? oldAlive : pid === 99200 ? relaunched : false,
          sendSignal: (pid: number, signal: string) => {
            versionAtSigterm.push(
              NodeFS.readFileSync(
                NodePath.join(installedAppPath, "Contents", "Resources", "version.txt"),
                "utf8",
              ),
            );
            if (pid === 91200 && signal === "SIGTERM") oldAlive = false;
          },
          launchApp: () => {
            versionAtLaunch.push(
              NodeFS.readFileSync(
                NodePath.join(installedAppPath, "Contents", "Resources", "version.txt"),
                "utf8",
              ),
            );
            relaunched = true;
          },
          queryControl: async () => ({
            ok: true,
            summary: "ok",
            data: { counts: { working: 0 }, activeThread: null },
          }),
          sleep: async (ms: number) => {
            currentTime += ms;
          },
          now: () => currentTime,
        },
      });

      expect(versionAtSigterm).toEqual(["v1-running"]);
      expect(versionAtLaunch).toEqual(["v2-staged"]);
      expect(
        NodeFS.readFileSync(
          NodePath.join(installedAppPath, "Contents", "Resources", "version.txt"),
          "utf8",
        ),
      ).toBe("v2-staged");
      // Staged source remains preserved for remote/sync deploys.
      expect(NodeFS.existsSync(stagedAppPath)).toBe(true);
      expect(receipt).toMatchObject({
        status: "restarted",
        reason: "pending-swap",
        swapped: true,
        oldPids: [91200],
        newPid: 99200,
      });

      const updatedFleet = JSON.parse(NodeFS.readFileSync(fleetStatePath, "utf8"));
      expect(updatedFleet.devices.m5).toMatchObject({
        status: "installed",
        installedBuildId: "build-v2",
      });
      expect(updatedFleet.devices.m5.pendingBuildId).toBeUndefined();
      expect(updatedFleet.devices.m5.stagedAppPath).toBeUndefined();
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone macOS CLI integration test requires darwin codesign/ditto.
  it.skipIf(process.platform !== "darwin")(
    "leaves the installed bundle untouched when install-local-mac runs with --no-restart",
    () => {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-install-no-restart-"));
      try {
        const outputDir = NodePath.join(dir, "release");
        const builtAppPath = NodePath.join(outputDir, "mac-arm64", `${PRODUCT_NAME}.app`);
        const installedAppPath = NodePath.join(dir, "Applications", `${PRODUCT_NAME}.app`);
        const stagedAppPath = NodePath.join(dir, "staged", `${PRODUCT_NAME}.app`);
        const stateDir = NodePath.join(dir, "userdata");

        NodeFS.mkdirSync(NodePath.join(installedAppPath, "Contents", "Resources"), {
          recursive: true,
        });
        const installedMarker = NodePath.join(
          installedAppPath,
          "Contents",
          "Resources",
          "marker.txt",
        );
        NodeFS.writeFileSync(installedMarker, "original-installed-v1");
        const beforeStat = NodeFS.statSync(installedMarker);

        // Minimal valid macOS app bundle structure so ad-hoc codesign + verify passes.
        NodeFS.mkdirSync(NodePath.join(builtAppPath, "Contents", "MacOS"), { recursive: true });
        NodeFS.mkdirSync(NodePath.join(builtAppPath, "Contents", "Resources"), { recursive: true });
        NodeFS.copyFileSync("/bin/echo", NodePath.join(builtAppPath, "Contents", "MacOS", "dummy"));
        NodeFS.chmodSync(NodePath.join(builtAppPath, "Contents", "MacOS", "dummy"), 0o755);
        NodeFS.writeFileSync(
          NodePath.join(builtAppPath, "Contents", "Info.plist"),
          `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>dummy</string>
  <key>CFBundleIdentifier</key><string>com.technoplato.t3code.test</string>
  <key>CFBundleName</key><string>${PRODUCT_NAME}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0.0</string>
  <key>CFBundleVersion</key><string>1</string>
</dict></plist>`,
        );
        NodeFS.writeFileSync(
          NodePath.join(builtAppPath, "Contents", "Resources", "marker.txt"),
          "newly-built-v2",
        );

        const appCodePath = NodePath.join(builtAppPath, "Contents", "Resources", "app.asar");
        NodeFS.writeFileSync(appCodePath, "ordinary code");

        const scriptPath = NodePath.resolve(import.meta.dirname, "..", "install-local-mac.mjs");
        const install = () =>
          NodeChildProcess.spawnSync(
            process.execPath,
            [
              scriptPath,
              "--mac-only",
              "--skip-build",
              "--no-restart",
              "--shared-home",
              "--output-dir",
              outputDir,
              "--app-path",
              installedAppPath,
              "--staged-output",
              stagedAppPath,
              "--state-dir",
              stateDir,
            ],
            {
              encoding: "utf8",
              env: {
                ...process.env,
                T3CODE_DESKTOP_ARCH: "arm64",
                T3CODE_DESKTOP_SIGN_IDENTITY: "-",
              },
            },
          );
        const run = install();
        expect(run.status, `stderr:\n${run.stderr}\nstdout:\n${run.stdout}`).toBe(0);

        // Installed bundle must be completely untouched (same content and same inode).
        expect(NodeFS.readFileSync(installedMarker, "utf8")).toBe("original-installed-v1");
        expect(NodeFS.statSync(installedMarker).ino).toBe(beforeStat.ino);

        // Signed build must exist at the staged output path instead.
        expect(
          NodeFS.readFileSync(
            NodePath.join(stagedAppPath, "Contents", "Resources", "marker.txt"),
            "utf8",
          ),
        ).toBe("newly-built-v2");

        for (const held of heldChanges) {
          NodeFS.writeFileSync(appCodePath, `x,${held.marker}:!0,`);
          const refused = install();
          expect(refused.status).not.toBe(0);
          expect(refused.stderr).toContain(held.name);
        }
      } finally {
        NodeFS.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("recovers a pending M5 swap when the app is not running and updates fleet state atomically", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-pending-swap-recover-"));
    try {
      const installedAppPath = NodePath.join(dir, "Applications", `${PRODUCT_NAME}.app`);
      const stagedAppPath = NodePath.join(dir, "fleet", "latest", "macos", `${PRODUCT_NAME}.app`);
      const fleetStatePath = NodePath.join(dir, "fleet", "state.json");

      NodeFS.mkdirSync(NodePath.join(installedAppPath, "Contents", "Resources"), {
        recursive: true,
      });
      NodeFS.writeFileSync(
        NodePath.join(installedAppPath, "Contents", "Resources", "version.txt"),
        "v1-old",
      );
      NodeFS.mkdirSync(NodePath.join(stagedAppPath, "Contents", "Resources"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(stagedAppPath, "Contents", "Resources", "version.txt"),
        "v2-recovered",
      );
      NodeFS.writeFileSync(
        fleetStatePath,
        JSON.stringify({
          desiredBuildId: "build-v2",
          artifacts: { macos: { path: stagedAppPath, buildId: "build-v2" } },
          devices: {
            m5: {
              status: "pending-swap",
              installedBuildId: "build-v1",
              pendingBuildId: "build-v2",
              stagedAppPath,
              restartHelperPid: 999_999,
            },
          },
        }),
      );

      // First verify recovery skips if a live restart helper is still running.
      const skipped = await recoverPendingM5Swap({
        fleetStatePath,
        installedAppPath,
        productName: PRODUCT_NAME,
        stateDir: NodePath.join(dir, "userdata"),
        skipCodesignVerify: true,
        skipLaunchServices: true,
        log: () => {},
        deps: {
          isPidAlive: (pid: number) => pid === 999_999,
          listProcesses: () => [],
        },
      });
      expect(skipped.status).toBe("deferred-helper-alive");
      expect(
        NodeFS.readFileSync(
          NodePath.join(installedAppPath, "Contents", "Resources", "version.txt"),
          "utf8",
        ),
      ).toBe("v1-old");

      // Once the helper PID is dead (or absent), recovery completes the swap and clears pending-swap.
      const launchApp = vi.fn();
      const recovered = await recoverPendingM5Swap({
        fleetStatePath,
        installedAppPath,
        productName: PRODUCT_NAME,
        stateDir: NodePath.join(dir, "userdata"),
        skipCodesignVerify: true,
        skipLaunchServices: true,
        log: () => {},
        deps: {
          isPidAlive: () => false,
          listProcesses: () => [],
          launchApp,
        },
      });
      expect(recovered.status).toBe("swapped");
      expect(launchApp).not.toHaveBeenCalled();
      expect(
        NodeFS.readFileSync(
          NodePath.join(installedAppPath, "Contents", "Resources", "version.txt"),
          "utf8",
        ),
      ).toBe("v2-recovered");

      const updatedState = JSON.parse(NodeFS.readFileSync(fleetStatePath, "utf8"));
      expect(updatedState.devices.m5).toMatchObject({
        status: "installed",
        installedBuildId: "build-v2",
      });
      expect(updatedState.devices.m5.pendingBuildId).toBeUndefined();
      expect(updatedState.devices.m5.stagedAppPath).toBeUndefined();
      expect(updatedState.devices.m5.restartHelperPid).toBeUndefined();
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rolls back installed bundle cleanly if swapStagedMacAppIntoApplications verification fails", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-swap-rollback-"));
    try {
      const installedAppPath = NodePath.join(dir, "Applications", `${PRODUCT_NAME}.app`);
      const stagedAppPath = NodePath.join(dir, "staged", `${PRODUCT_NAME}.app`);
      NodeFS.mkdirSync(NodePath.join(installedAppPath, "Contents"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(installedAppPath, "Contents", "v.txt"), "keep-v1");
      NodeFS.mkdirSync(NodePath.join(stagedAppPath, "Contents"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(stagedAppPath, "Contents", "v.txt"), "bad-v2");

      expect(() =>
        swapStagedMacAppIntoApplications({
          stagedAppPath,
          installedAppPath,
          skipLaunchServices: true,
          log: () => {},
          deps: {
            verifySignature: () => {
              throw new Error("codesign failed");
            },
          },
        }),
      ).toThrow(/codesign failed/);

      expect(
        NodeFS.readFileSync(NodePath.join(installedAppPath, "Contents", "v.txt"), "utf8"),
      ).toBe("keep-v1");
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("relaunches the untouched existing bundle, preserves pending-swap, and fails non-zero when swap throws after the old app exits", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-swap-fail-relaunch-"));
    try {
      const installedAppPath = NodePath.join(dir, "Applications", `${PRODUCT_NAME}.app`);
      const stagedAppPath = NodePath.join(dir, "staged", `${PRODUCT_NAME}.app`);
      const fleetStatePath = NodePath.join(dir, "fleet", "state.json");
      const statusPath = NodePath.join(dir, "userdata", "logs", "install-restart-status.json");

      NodeFS.mkdirSync(NodePath.join(installedAppPath, "Contents", "Resources"), {
        recursive: true,
      });
      NodeFS.writeFileSync(
        NodePath.join(installedAppPath, "Contents", "Resources", "version.txt"),
        "v1-running",
      );
      NodeFS.mkdirSync(NodePath.join(stagedAppPath, "Contents", "Resources"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(stagedAppPath, "Contents", "Resources", "version.txt"),
        "v2-broken",
      );
      NodeFS.mkdirSync(NodePath.dirname(fleetStatePath), { recursive: true });
      NodeFS.writeFileSync(
        fleetStatePath,
        JSON.stringify({
          desiredBuildId: "build-v2",
          devices: {
            m5: {
              status: "pending-swap",
              installedBuildId: "build-v1",
              pendingBuildId: "build-v2",
              stagedAppPath,
              restartHelperPid: 12345,
            },
          },
        }),
      );

      let currentTime = 1_000_000;
      let oldAlive = true;
      let relaunched = false;
      const sendSignal = vi.fn((pid: number, signal: string) => {
        if (pid === 91300 && signal === "SIGTERM") oldAlive = false;
      });
      const launchApp = vi.fn(() => {
        relaunched = true;
      });

      await expect(
        restartInstalledMacApp({
          installedAppPath,
          stagedAppPath,
          fleetStatePath,
          buildId: "build-v2",
          productName: PRODUCT_NAME,
          stateDir: NodePath.join(dir, "userdata"),
          statusPath,
          log: () => {},
          deps: {
            listProcesses: () => {
              if (relaunched) {
                return [
                  {
                    pid: 99300,
                    ppid: 1,
                    startedAtRaw: "Thu Dec 17 19:20:00 2026",
                    startedAtMs: currentTime,
                    command: "",
                  },
                ];
              }
              return oldAlive
                ? [
                    {
                      pid: 91300,
                      ppid: 1,
                      startedAtRaw: "Thu Dec 17 17:06:25 2026",
                      startedAtMs: 500_000,
                      command: "",
                    },
                  ]
                : [];
            },
            resolveBundleMtime: () => 400_000,
            readAutoResume: () => ({
              enabled: true,
              parseOk: true,
              settingsPath: NodePath.join(dir, "userdata", "settings.json"),
              disabledProjectIds: [],
              reason: "enabled",
            }),
            isPidAlive: (pid: number) =>
              pid === 91300 ? oldAlive : pid === 99300 ? relaunched : false,
            sendSignal,
            swapStagedApp: () => {
              throw new Error("codesign verify failed on staged bundle");
            },
            launchApp,
            queryControl: async () => ({
              ok: true,
              summary: "ok",
              data: { counts: { working: 1 }, activeThread: null },
            }),
            sleep: async (ms: number) => {
              currentTime += ms;
            },
            now: () => currentTime,
          },
        }),
      ).rejects.toThrow(/codesign verify failed on staged bundle/);

      expect(sendSignal).toHaveBeenCalledWith(91300, "SIGTERM");
      expect(launchApp).toHaveBeenCalledOnce();
      expect(
        NodeFS.readFileSync(
          NodePath.join(installedAppPath, "Contents", "Resources", "version.txt"),
          "utf8",
        ),
      ).toBe("v1-running");

      const receipt = JSON.parse(NodeFS.readFileSync(statusPath, "utf8"));
      expect(receipt).toMatchObject({
        status: "failed",
        reason: "swap-failed-relaunched-previous",
        swapped: false,
        oldPids: [91300],
        newPid: 99300,
        controlSocketReady: true,
      });

      const fleetState = JSON.parse(NodeFS.readFileSync(fleetStatePath, "utf8"));
      expect(fleetState.devices.m5).toMatchObject({
        status: "pending-swap",
        installedBuildId: "build-v1",
        pendingBuildId: "build-v2",
        stagedAppPath,
      });
      expect(fleetState.devices.m5.restartHelperPid).toBeUndefined();
      expect(fleetState.devices.m5.detail).toContain("codesign verify failed");
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sanitizeMacLaunchEnv", () => {
  it("strips ELECTRON_RUN_AS_NODE, agent harness, and T3 session vars while keeping standard macOS env", () => {
    const clean = sanitizeMacLaunchEnv({
      HOME: "/Users/blackflag",
      PATH: "/usr/bin:/bin",
      TMPDIR: "/Users/blackflag/.t3-custom/userdata/antigravity-tmp/abc/run-1",
      ELECTRON_RUN_AS_NODE: "1",
      ELECTRON_NO_ASAR: "1",
      NODE_OPTIONS: "--max-old-space-size=4096",
      BROWSER: "/Applications/T3 Code (Custom).app/Contents/MacOS/T3 Code (Custom) -e ...",
      __CFBundleIdentifier: "com.technoplato.t3code",
      T3CODE_DESKTOP_HOST_SCOPE: "scope-1",
      T3CODE_AGENT_SCOPE_UNIT: "t3code-acp-1.launch",
      T3CODE_DETACHED_JOB: "1",
      T3CODE_THREAD_ID: "thread-1",
      T3_ACP_MCP_ENDPOINT: "http://127.0.0.1:3773/mcp",
      ANTIGRAVITY_APP_DATA_DIR: "/tmp/agy",
      GEMINI_HOME: "/tmp/gemini",
      CLAUDECODE: "1",
      CLAUDE_CONFIG_DIR: "/Users/blackflag/.claude-other",
      CLAUDE_CODE_SESSION_ID: "session-1",
    });

    expect(clean).toEqual({
      HOME: "/Users/blackflag",
      PATH: "/usr/bin:/bin",
    });

    expect(
      sanitizeMacLaunchEnv({
        HOME: "/Users/blackflag",
        TMPDIR: "/var/folders/4c/abc/T/",
      }),
    ).toEqual({
      HOME: "/Users/blackflag",
      TMPDIR: "/var/folders/4c/abc/T/",
    });
  });

  it("strips every variable injected by antigravityEnvironment from an agy session while preserving SSH_AUTH_SOCK", () => {
    const agySessionEnv = {
      HOME: "/Users/blackflag",
      PATH: "/usr/bin:/bin",
      SSH_AUTH_SOCK: "/var/run/com.apple.launchd.abc/Listeners",
      SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
      SSH_CLIENT: "127.0.0.1 0 22",
      SSH_TTY: "/dev/ttys001",
      AGY_ACP_FORCE_FILE_STORAGE: "1",
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
      AGY_CUSTOM_FUTURE_FLAG: "1",
      PYTHONUNBUFFERED: "1",
      SSL_CERT_FILE: "/etc/ssl/cert.pem",
      GEMINI_HOME: "/Users/blackflag/.t3-custom/userdata/providers/antigravity/abc",
      GEMINI_API_KEY: "gemini-secret",
      GOOGLE_API_KEY: "google-secret",
      GOOGLE_APPLICATION_CREDENTIALS: "/creds.json",
      GOOGLE_CLOUD_PROJECT: "my-proj",
      GOOGLE_CLOUD_LOCATION: "us-central1",
      GOOGLE_CLOUD_QUOTA_PROJECT: "my-quota-proj",
      GOOGLE_GENAI_USE_VERTEXAI: "true",
      GCLOUD_PROJECT: "my-proj",
      CLOUDSDK_CORE_PROJECT: "my-proj",
      BROWSER: "'/Applications/T3 Code (Custom).app/Contents/MacOS/T3 Code (Custom)' -e '...'",
      ELECTRON_RUN_AS_NODE: "1",
      CHROME_CRASHPAD_PIPE_NAME: "/tmp/crashpad",
    };

    expect(sanitizeMacLaunchEnv(agySessionEnv)).toEqual({
      HOME: "/Users/blackflag",
      PATH: "/usr/bin:/bin",
      SSH_AUTH_SOCK: "/var/run/com.apple.launchd.abc/Listeners",
    });

    // User-configured SSL_CERT_FILE outside an agy session is preserved.
    expect(
      sanitizeMacLaunchEnv({
        HOME: "/Users/blackflag",
        SSL_CERT_FILE: "/Users/blackflag/certs/custom-corp.pem",
      }),
    ).toEqual({
      HOME: "/Users/blackflag",
      SSL_CERT_FILE: "/Users/blackflag/certs/custom-corp.pem",
    });
  });
});

describe("scheduleDetachedMacAppRestart", () => {
  it("spawns the detached restart helper with T3CODE_DETACHED_JOB=1 and without T3 agent scope markers", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-detached-restart-test-"));
    const previousUnit = process.env.T3CODE_AGENT_SCOPE_UNIT;
    process.env.T3CODE_AGENT_SCOPE_UNIT = "t3code-acp-test.launch";
    try {
      const unref = vi.fn();
      const spawn = vi.fn(
        (
          _command: string,
          _args: ReadonlyArray<string>,
          _options: {
            readonly detached: boolean;
            readonly stdio: ReadonlyArray<"ignore" | number>;
            readonly env: NodeJS.ProcessEnv;
          },
        ) => ({ pid: 43210, unref }),
      );
      const scheduled = scheduleDetachedMacAppRestart({
        installedAppPath: APP_PATH,
        productName: PRODUCT_NAME,
        stateDir: dir,
        deps: { spawn },
      });
      expect(scheduled.pid).toBe(43210);
      expect(unref).toHaveBeenCalledTimes(1);
      expect(spawn).toHaveBeenCalledTimes(1);
      const [, , spawnOptions] = spawn.mock.calls[0]!;
      expect(spawnOptions.detached).toBe(true);
      expect(spawnOptions.env.T3CODE_DETACHED_JOB).toBe("1");
      expect(spawnOptions.env.T3CODE_AGENT_SCOPE_UNIT).toBeUndefined();
    } finally {
      if (previousUnit === undefined) delete process.env.T3CODE_AGENT_SCOPE_UNIT;
      else process.env.T3CODE_AGENT_SCOPE_UNIT = previousUnit;
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("buildRemoteMacInstallAndRestartScript", () => {
  it("builds a valid POSIX script that verifies signatures, swaps atomically, and gracefully restarts only when enabled", () => {
    const withRestart = buildRemoteMacInstallAndRestartScript({
      productName: PRODUCT_NAME,
      defaultHomeDirName: ".t3-custom",
      restart: true,
    });
    expect(withRestart).toContain("codesign --verify --deep --strict");
    expect(withRestart).toContain("/bin/kill -TERM");
    expect(withRestart).toContain("/usr/bin/open -a");
    expect(withRestart).toContain("continueThreadsAfterServerUpdate");
    expect(withRestart).toContain("AGY_CLI_FORCE_FILE_TOKEN_STORAGE");
    expect(withRestart).toContain("PYTHONUNBUFFERED");
    expect(withRestart).toContain("SSH_CONNECTION");
    // Signature verification runs before quitting, and quit runs before swapping/deleting the old bundle.
    expect(withRestart.indexOf("codesign --verify --deep --strict")).toBeLessThan(
      withRestart.indexOf("/bin/kill -TERM"),
    );
    expect(withRestart.indexOf("/bin/kill -TERM")).toBeLessThan(
      withRestart.indexOf('mv "$INSTALLED_APP" "$BACKUP_APP"'),
    );
    // A failed swap after quit must relaunch the rolled-back bundle before exiting non-zero.
    expect(withRestart).toContain("relaunch_remote_app");
    expect(withRestart).toContain("Swap into $INSTALLED_APP failed; relaunching previous bundle");

    const withoutRestart = buildRemoteMacInstallAndRestartScript({
      productName: PRODUCT_NAME,
      defaultHomeDirName: ".t3-custom",
      restart: false,
    });
    expect(withoutRestart).toContain("Skipping remote restart");
    expect(withoutRestart).not.toContain("/bin/kill -TERM");
    // Without restart, refuse to swap while any process is still running from the bundle.
    expect(withoutRestart).toContain("Refusing to swap");
    expect(withoutRestart).toContain("pending-swap");
    expect(withRestart).toContain("survived SIGKILL; refusing to swap bundle");
    expect(withRestart).toContain("find_bundle_pids");

    const syntaxCheck = NodeChildProcess.spawnSync("/bin/sh", ["-n"], {
      input: withRestart,
      encoding: "utf8",
    });
    expect(syntaxCheck.status).toBe(0);
    const syntaxCheckNoRestart = NodeChildProcess.spawnSync("/bin/sh", ["-n"], {
      input: withoutRestart,
      encoding: "utf8",
    });
    expect(syntaxCheckNoRestart.status).toBe(0);
  });

  it("stages without touching the app, then swaps or discards what it staged", () => {
    const script = (phase: "stage" | "swap" | "discard") => {
      const text = buildRemoteMacInstallAndRestartScript({
        productName: PRODUCT_NAME,
        phase,
        stageToken: "token-1",
      });
      expect(NodeChildProcess.spawnSync("/bin/sh", ["-n"], { input: text }).status).toBe(0);
      expect(text).toContain("staging.gate-token-1");
      return text;
    };
    const stage = script("stage");
    expect(stage.indexOf("codesign --verify")).toBeLessThan(stage.indexOf("\nexit 0"));
    expect(stage.indexOf("\nexit 0")).toBeLessThan(stage.indexOf("/bin/kill -TERM"));
    expect(script("swap")).not.toContain("ditto -x");
    const discard = script("discard");
    expect(discard.indexOf("\nexit 0")).toBeLessThan(discard.indexOf("/bin/kill -TERM"));
    expect(() =>
      buildRemoteMacInstallAndRestartScript({ productName: PRODUCT_NAME, phase: "swap" }),
    ).toThrow("stage token");
  });
});

describe("fail-closed process scanning and bundle swap guards", () => {
  it("throws MacProcessScanError on ENOBUFS, non-zero exit, missing ps, or missing selfPid", () => {
    const enobufs = () => ({
      error: Object.assign(new Error("spawnSync ps ENOBUFS"), { code: "ENOBUFS" }),
      status: null,
      stdout: "",
      stderr: "",
    });
    const nonZero = () => ({ error: undefined, status: 1, stdout: "", stderr: "ps failed" });
    const missingPs = () => ({
      error: Object.assign(new Error("spawnSync /bin/ps ENOENT"), { code: "ENOENT" }),
      status: null,
      stdout: "",
      stderr: "",
    });
    const missingSelf = () => ({
      error: undefined,
      status: 0,
      stdout: `99999 1 Tue Dec 22 10:00:00 2026 /usr/bin/other\n`,
      stderr: "",
    });

    for (const spawnSync of [enobufs, nonZero, missingPs, missingSelf]) {
      expect(() =>
        listRunningMacAppProcesses(APP_PATH, PRODUCT_NAME, {
          spawnSync: spawnSync as never,
          selfPid: 42,
        }),
      ).toThrow(MacProcessScanError);
      expect(() =>
        listBundlePids(APP_PATH, { spawnSync: spawnSync as never, selfPid: 42 }),
      ).toThrow(MacProcessScanError);
      expect(() =>
        isRunningInsideMacApp(
          [{ pid: 100, ppid: 1, startedAtRaw: "", startedAtMs: null, command: "" }],
          42,
          { spawnSync: spawnSync as never, selfPid: 42 },
        ),
      ).toThrow(MacProcessScanError);
    }
  });

  it("sets LC_ALL=C and 64 MiB maxBuffer and parses >1 MiB ps output cleanly", () => {
    const padding = "x".repeat(1200);
    const filler = Array.from(
      { length: 1000 },
      (_, i) => `${1000 + i} 1 Tue Dec 22 10:00:00 2026 /usr/bin/filler ${padding}`,
    ).join("\n");
    const bigStdout = [
      `42 1 Tue Dec 22 10:00:00 2026 /opt/homebrew/bin/node`,
      `21090 1 Mon Dec 21 20:58:24 2026 ${APP_PATH}/Contents/MacOS/${PRODUCT_NAME}`,
      filler,
    ].join("\n");
    expect(bigStdout.length).toBeGreaterThan(1024 * 1024);

    let capturedOptions: Record<string, unknown> | undefined;
    const spawnSync = (
      _bin: string,
      _args: ReadonlyArray<string>,
      opts: Record<string, unknown>,
    ) => {
      capturedOptions = opts;
      return { error: undefined, status: 0, stdout: bigStdout, stderr: "" };
    };

    const procs = listRunningMacAppProcesses(APP_PATH, PRODUCT_NAME, {
      spawnSync: spawnSync as never,
      selfPid: 42,
    });
    expect(procs.map((p) => p.pid)).toEqual([21090]);
    expect(capturedOptions?.maxBuffer).toBeGreaterThanOrEqual(64 * 1024 * 1024);
    expect((capturedOptions?.env as Record<string, string> | undefined)?.LC_ALL).toBe("C");
  });

  it("parseBundlePids matches main, server, and helper processes under <app>/Contents/", () => {
    const psComm = [
      `42 /opt/homebrew/bin/node`,
      `21090 ${APP_PATH}/Contents/MacOS/${PRODUCT_NAME}`,
      `21918 ${APP_PATH}/Contents/Frameworks/${PRODUCT_NAME} Helper.app/Contents/MacOS/${PRODUCT_NAME} Helper`,
      `22001 ${APP_PATH}/Contents/MacOS/${PRODUCT_NAME}`,
      `30000 /Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta)`,
    ].join("\n");
    expect(parseBundlePids(psComm, APP_PATH)).toEqual([21090, 21918, 22001]);
    expect(() => assertNoBundlePids(APP_PATH, { listBundlePids: () => [21090, 22001] })).toThrow(
      /Refusing to swap/,
    );
  });

  it("swapStagedMacAppIntoApplications refuses to swap when a bundle PID is alive or ps fails, and rolls back if a PID appears mid-swap", () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-swap-guard-"));
    try {
      const stagedApp = NodePath.join(tmpDir, "staged", `${PRODUCT_NAME}.app`);
      const installedApp = NodePath.join(tmpDir, "Applications", `${PRODUCT_NAME}.app`);
      NodeFS.mkdirSync(NodePath.join(stagedApp, "Contents"), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(installedApp, "Contents"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(stagedApp, "Contents", "version.txt"), "new-build");
      NodeFS.writeFileSync(NodePath.join(installedApp, "Contents", "version.txt"), "old-build");

      // 1. Live bundle PID blocks swap before rename
      expect(() =>
        swapStagedMacAppIntoApplications({
          stagedAppPath: stagedApp,
          installedAppPath: installedApp,
          skipCodesignVerify: true,
          skipLaunchServices: true,
          log: () => {},
          deps: { listBundlePids: () => [21090] },
        }),
      ).toThrow(/Refusing to swap/);
      expect(
        NodeFS.readFileSync(NodePath.join(installedApp, "Contents", "version.txt"), "utf8"),
      ).toBe("old-build");

      // 2. Process scan failure blocks swap before rename
      expect(() =>
        swapStagedMacAppIntoApplications({
          stagedAppPath: stagedApp,
          installedAppPath: installedApp,
          skipCodesignVerify: true,
          skipLaunchServices: true,
          log: () => {},
          deps: {
            listBundlePids: () => {
              throw new MacProcessScanError("ENOBUFS");
            },
          },
        }),
      ).toThrow(MacProcessScanError);
      expect(
        NodeFS.readFileSync(NodePath.join(installedApp, "Contents", "version.txt"), "utf8"),
      ).toBe("old-build");

      // 3. PID appearing between pre-rename check and post-rename check rolls back cleanly
      let checkCount = 0;
      expect(() =>
        swapStagedMacAppIntoApplications({
          stagedAppPath: stagedApp,
          installedAppPath: installedApp,
          skipCodesignVerify: true,
          skipLaunchServices: true,
          log: () => {},
          deps: {
            listBundlePids: () => {
              checkCount += 1;
              return checkCount === 1 ? [] : [21090];
            },
          },
        }),
      ).toThrow(/Refusing to swap/);
      expect(
        NodeFS.readFileSync(NodePath.join(installedApp, "Contents", "version.txt"), "utf8"),
      ).toBe("old-build");
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("restartInstalledMacApp skips swap and relaunches old bundle when a bundle process survives SIGKILL", async () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-survivor-"));
    try {
      const installedApp = NodePath.join(tmpDir, `${PRODUCT_NAME}.app`);
      const stagedApp = NodePath.join(tmpDir, "staged", `${PRODUCT_NAME}.app`);
      NodeFS.mkdirSync(installedApp, { recursive: true });
      NodeFS.mkdirSync(stagedApp, { recursive: true });

      const swapMock = vi.fn();
      const launchMock = vi.fn();
      let tick = 1_000_000;
      await expect(
        restartInstalledMacApp({
          installedAppPath: installedApp,
          stagedAppPath: stagedApp,
          productName: PRODUCT_NAME,
          stateDir: "",
          force: true,
          shutdownTimeoutMs: 20,
          stallQuitWaitMs: 20,
          bundleDrainTimeoutMs: 20,
          launchTimeoutMs: 100,
          pollIntervalMs: 5,
          log: () => {},
          deps: {
            now: () => {
              tick += 10;
              return tick;
            },
            sleep: async () => {},
            listProcesses: (() => {
              let calls = 0;
              return () => {
                calls += 1;
                if (calls === 1) {
                  return [{ pid: 100, ppid: 1, startedAtRaw: "", startedAtMs: 500, command: "" }];
                }
                return [
                  { pid: 200, ppid: 1, startedAtRaw: "", startedAtMs: 1_000_100, command: "" },
                ];
              };
            })(),
            // Main PID 100 exits, but helper PID 101 survives even after SIGKILL
            isPidAlive: (pid: number) => pid === 101 || pid === 200,
            listBundlePids: () => [101],
            sendSignal: () => {},
            swapStagedApp: swapMock,
            launchApp: launchMock,
          },
        }),
      ).rejects.toThrow(/survived shutdown/);

      expect(swapMock).not.toHaveBeenCalled();
      expect(launchMock).toHaveBeenCalledTimes(1);
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("recoverPendingM5Swap leaves fleet-state at pending-swap when process scan fails", async () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-recover-scan-"));
    try {
      const stagedApp = NodePath.join(tmpDir, "staged", `${PRODUCT_NAME}.app`);
      const installedApp = NodePath.join(tmpDir, "Applications", `${PRODUCT_NAME}.app`);
      const fleetStatePath = NodePath.join(tmpDir, "fleet-state.json");
      NodeFS.mkdirSync(stagedApp, { recursive: true });
      NodeFS.mkdirSync(installedApp, { recursive: true });
      NodeFS.writeFileSync(
        fleetStatePath,
        JSON.stringify({
          desiredBuildId: "build-new",
          devices: {
            m5: {
              status: "pending-swap",
              stagedAppPath: stagedApp,
              pendingBuildId: "build-new",
            },
          },
        }),
      );

      await expect(
        recoverPendingM5Swap({
          fleetStatePath,
          installedAppPath: installedApp,
          productName: PRODUCT_NAME,
          stateDir: tmpDir,
          deps: {
            listProcesses: () => {
              throw new MacProcessScanError("ps ENOBUFS");
            },
          },
        }),
      ).rejects.toThrow(MacProcessScanError);

      const after = JSON.parse(NodeFS.readFileSync(fleetStatePath, "utf8"));
      expect(after.devices.m5.status).toBe("pending-swap");
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("resolveInstalledBundleMtimeMs uses the newer of app.asar and .app directory mtime", () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-mtime-"));
    try {
      const appPath = NodePath.join(tmpDir, `${PRODUCT_NAME}.app`);
      const asarPath = NodePath.join(appPath, "Contents", "Resources", "app.asar");
      NodeFS.mkdirSync(NodePath.dirname(asarPath), { recursive: true });
      NodeFS.writeFileSync(asarPath, "asar");
      const oldTimeMs = Date.parse("2026-12-21T20:32:00Z");
      const newTimeMs = Date.parse("2026-12-21T21:35:00Z");
      NodeFS.utimesSync(asarPath, oldTimeMs / 1000, oldTimeMs / 1000);
      NodeFS.utimesSync(appPath, newTimeMs / 1000, newTimeMs / 1000);

      const resolved = resolveInstalledBundleMtimeMs(appPath);
      expect(resolved).toBeGreaterThanOrEqual(newTimeMs - 1000);
      const decision = evaluateRestartNeed({
        runningProcesses: [
          {
            pid: 21090,
            ppid: 1,
            startedAtRaw: "",
            startedAtMs: Date.parse("2026-12-21T20:58:00Z"),
            command: "",
          },
        ],
        bundleMtimeMs: resolved,
      });
      expect(decision.needed).toBe(true);
      expect(decision.reason).toBe("stale-process");
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("cleanupBundlePath retries rmSync and falls back to /bin/rm -rf on transient ENOTEMPTY", () => {
    let exists = true;
    const rmSync = vi.fn((_path, options) => {
      expect(options).toMatchObject({
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
      const err = Object.assign(new Error("ENOTEMPTY"), { code: "ENOTEMPTY" });
      throw err;
    });
    const spawnSync = vi.fn((cmd, args) => {
      expect(cmd).toBe("/bin/rm");
      expect(args).toEqual(["-rf", "/tmp/staged/.T3 Code (Custom).app.prev.123"]);
      exists = false;
      return { status: 0, stdout: "", stderr: "" };
    });

    expect(() =>
      cleanupBundlePath("/tmp/staged/.T3 Code (Custom).app.prev.123", {
        existsSync: () => exists,
        rmSync,
        spawnSync,
      }),
    ).not.toThrow();
    expect(rmSync).toHaveBeenCalledTimes(1);
    expect(spawnSync).toHaveBeenCalledTimes(1);
  });
});

describe("macOS bundle identity & TCC/Keychain continuity guard", () => {
  const baseIdentity = {
    bundlePath: APP_PATH,
    bundleId: "com.technoplato.t3code",
    bundleName: "T3 Code (Custom)",
    displayName: "T3 Code (Custom)",
    executableName: "T3 Code (Custom)",
    usageDescriptionKeys: [
      "NSAppleEventsUsageDescription",
      "NSLocalNetworkUsageDescription",
      "NSScreenCaptureUsageDescription",
    ],
    asarPackageName: "t3code-custom",
    asarCommitHash: "b2730c5c02aa",
    identifier: "com.technoplato.t3code",
    teamId: "4EC72DECN9",
    authorities: ["Apple Development: Created via API (Z4FM7DNN4X)"],
    isAdhoc: false,
    designatedRequirement:
      'identifier "com.technoplato.t3code" and anchor apple generic and certificate leaf[subject.CN] = "Apple Development: Created via API (Z4FM7DNN4X)"',
    helpers: [
      {
        name: "T3 Code (Custom) Helper.app",
        identifier: "com.technoplato.t3code.helper",
        teamId: "4EC72DECN9",
        authorities: ["Apple Development: Created via API (Z4FM7DNN4X)"],
        isAdhoc: false,
      },
    ],
  };

  it("parses codesign -dvvv and -d -r - output accurately", () => {
    const signed = parseCodesignInfo(`
Identifier=com.technoplato.t3code
CodeDirectory v=20400 size=314 flags=0x0(none) hashes=3+3 location=embedded
Authority=Apple Development: Created via API (Z4FM7DNN4X)
Authority=Apple Worldwide Developer Relations Certification Authority
TeamIdentifier=4EC72DECN9
`);
    expect(signed).toEqual({
      identifier: "com.technoplato.t3code",
      teamId: "4EC72DECN9",
      authorities: [
        "Apple Development: Created via API (Z4FM7DNN4X)",
        "Apple Worldwide Developer Relations Certification Authority",
      ],
      isAdhoc: false,
    });

    const adhoc = parseCodesignInfo(`
Identifier=com.technoplato.t3code
CodeDirectory v=20400 size=314 flags=0x2(adhoc) hashes=3+3 location=embedded
Signature=adhoc
TeamIdentifier=not set
`);
    expect(adhoc.isAdhoc).toBe(true);
    expect(adhoc.teamId).toBeNull();

    expect(
      parseDesignatedRequirement(
        'Executable=/Applications/T3 Code (Custom).app\ndesignated => identifier "com.technoplato.t3code" and anchor apple generic\n',
      ),
    ).toBe('identifier "com.technoplato.t3code" and anchor apple generic');
    expect(parseDesignatedRequirement('# designated => cdhash H"deadbeef"\n')).toBeNull();
  });

  it("passes when staged identity matches installed bundle and satisfies designated requirement", () => {
    const verifyRequirement = vi.fn();
    const result = assertMacBundleContinuity({
      installedAppPath: APP_PATH,
      stagedAppPath: "/tmp/staged/T3 Code (Custom).app",
      deps: {
        existsSync: () => true,
        readBundleIdentity: (bundlePath) => ({ ...baseIdentity, bundlePath }),
        verifyRequirement,
      },
    });
    expect(result.checked).toBe(true);
    expect(result.reason).toBe("matched");
    expect(verifyRequirement).toHaveBeenCalledWith(
      "/tmp/staged/T3 Code (Custom).app",
      baseIdentity.designatedRequirement,
    );
  });

  it("refuses swap on ad-hoc signing, safeStorage package name drift, bundleId mismatch, helper mismatch, or missing TCC keys", () => {
    const cases = [
      {
        label: "ad-hoc regression",
        patch: { isAdhoc: true, teamId: null, authorities: [] },
        pattern: /TeamIdentifier\/signing regression/,
      },
      {
        label: "app.asar package name drift",
        patch: { asarPackageName: "t3code" },
        pattern: /safeStorage Keychain item/,
      },
      {
        label: "bundleId drift",
        patch: { bundleId: "com.t3tools.t3code" },
        pattern: /CFBundleIdentifier mismatch/,
      },
      {
        label: "helper ad-hoc drift",
        patch: {
          helpers: [
            {
              name: "T3 Code (Custom) Helper.app",
              identifier: "com.technoplato.t3code.helper",
              teamId: null,
              authorities: [],
              isAdhoc: true,
            },
          ],
        },
        pattern: /Nested helper .* signing mismatch/,
      },
      {
        label: "missing TCC key",
        patch: { usageDescriptionKeys: ["NSLocalNetworkUsageDescription"] },
        pattern: /NSAppleEventsUsageDescription/,
      },
    ];

    for (const testCase of cases) {
      expect(
        () =>
          assertMacBundleContinuity({
            installedAppPath: APP_PATH,
            stagedAppPath: "/tmp/staged/T3 Code (Custom).app",
            deps: {
              existsSync: () => true,
              readBundleIdentity: (bundlePath) =>
                bundlePath === APP_PATH
                  ? baseIdentity
                  : { ...baseIdentity, ...testCase.patch, bundlePath },
              verifyRequirement: () => {},
            },
          }),
        testCase.label,
      ).toThrow(MacBundleContinuityError);
    }
  });
});

describe("dictation-safety gate in restartInstalledMacApp & recoverPendingM5Swap", () => {
  it("defers M5 restart/swap to pending-busy without sending signals while dictation is active", async () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-m5-dictation-gate-"));
    try {
      const stagedAppPath = NodePath.join(tmpDir, "staged", "T3 Code (Custom).app");
      NodeFS.mkdirSync(stagedAppPath, { recursive: true });
      const fleetStatePath = NodePath.join(tmpDir, "fleet-state.json");
      NodeFS.writeFileSync(
        fleetStatePath,
        JSON.stringify({
          desiredBuildId: "build-2",
          devices: {
            m5: {
              status: "pending-swap",
              installedBuildId: "build-1",
              pendingBuildId: "build-2",
              stagedAppPath,
            },
          },
        }),
      );

      const sendSignal = vi.fn();
      const swapStagedApp = vi.fn();
      const launchApp = vi.fn();
      const receipt = await restartInstalledMacApp({
        installedAppPath: APP_PATH,
        stagedAppPath,
        fleetStatePath,
        buildId: "build-2",
        productName: PRODUCT_NAME,
        stateDir: tmpDir,
        force: true,
        log: () => {},
        deps: {
          listProcesses: () => [
            {
              pid: 55555,
              ppid: 1,
              startedAtRaw: "Wed Dec  2 16:30:20 2026",
              startedAtMs: 1_700_000_000_000,
              command: `${APP_PATH}/Contents/MacOS/${PRODUCT_NAME}`,
            },
          ],
          resolveBundleMtime: () => 1_700_000_010_000,
          readAutoResume: () => ({
            enabled: true,
            parseOk: true,
            settingsPath: null,
            disabledProjectIds: [],
            reason: "default-enabled",
          }),
          sendSignal,
          swapStagedApp,
          launchApp,
          checkDictationGate: async () => ({
            busy: true,
            bypassed: false,
            signal: "server-presence",
            source: "active-dictation.json",
            phase: "recording",
            clientId: "desktop-m5",
            reason: "active T3 dictation (recording) on m5",
          }),
        },
      });

      expect(receipt.status).toBe("deferred-busy");
      expect(receipt.swapped).toBe(false);
      expect(sendSignal).not.toHaveBeenCalled();
      expect(swapStagedApp).not.toHaveBeenCalled();
      expect(launchApp).not.toHaveBeenCalled();

      const updatedState = JSON.parse(NodeFS.readFileSync(fleetStatePath, "utf8"));
      expect(updatedState.devices.m5.status).toBe("pending-busy");
      expect(updatedState.devices.m5.stagedAppPath).toBe(stagedAppPath);
      expect(updatedState.devices.m5.busySignal).toBe("server-presence");

      // recoverPendingM5Swap picks up pending-busy records and schedules swap once dictation clears.
      const scheduleDetached = vi.fn(() => ({ pid: 77777, logPath: "/tmp/restart.log" }));
      const recovered = await recoverPendingM5Swap({
        fleetStatePath,
        installedAppPath: APP_PATH,
        productName: PRODUCT_NAME,
        stateDir: tmpDir,
        log: () => {},
        deps: {
          listProcesses: () => [
            {
              pid: 55555,
              ppid: 1,
              startedAtRaw: "Wed Dec  2 16:30:20 2026",
              startedAtMs: 1_700_000_000_000,
              command: `${APP_PATH}/Contents/MacOS/${PRODUCT_NAME}`,
            },
          ],
          isRunningInsideMacApp: () => true,
          scheduleDetached,
          checkDictationGate: async () => ({
            busy: false,
            bypassed: false,
            signal: null,
            source: null,
            phase: null,
            clientId: null,
            reason: "clear",
          }),
        },
      });

      expect(recovered.status).toBe("scheduled-detached");
      expect(scheduleDetached).toHaveBeenCalledTimes(1);
      const readM5 = () => JSON.parse(NodeFS.readFileSync(fleetStatePath, "utf8")).devices.m5;
      expect(readM5()).toMatchObject({ status: "pending-swap", pendingBuildId: "build-2" });
      expect(readM5()).not.toHaveProperty("busySignal");

      const deferred = { ...readM5(), busySignal: "server-presence", busyPhase: "recording" };
      NodeFS.writeFileSync(fleetStatePath, JSON.stringify({ devices: { m5: deferred } }));
      recordM5InstalledInFleetState(fleetStatePath, { buildId: "build-2" });
      expect(readM5()).toMatchObject({ status: "installed", installedBuildId: "build-2" });
      for (const key of ["pendingBuildId", "busySignal", "busyPhase"]) {
        expect(readM5()).not.toHaveProperty(key);
      }
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
