// @effect-diagnostics nodeBuiltinImport:off -- Tests standalone Node macOS install/restart utilities.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  buildRemoteMacInstallAndRestartScript,
  evaluateRestartNeed,
  isAncestorOfPid,
  parseMacAppProcesses,
  parseParentPidTable,
  readAutoResumeReadiness,
  restartInstalledMacApp,
  sanitizeMacLaunchEnv,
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
      T3CODE_THREAD_ID: "thread-1",
      T3_ACP_MCP_ENDPOINT: "http://127.0.0.1:3773/mcp",
      ANTIGRAVITY_APP_DATA_DIR: "/tmp/agy",
      GEMINI_HOME: "/tmp/gemini",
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

    const withoutRestart = buildRemoteMacInstallAndRestartScript({
      productName: PRODUCT_NAME,
      defaultHomeDirName: ".t3-custom",
      restart: false,
    });
    expect(withoutRestart).toContain("Skipping remote restart");
    expect(withoutRestart).not.toContain("/bin/kill -TERM");

    const syntaxCheck = NodeChildProcess.spawnSync("/bin/sh", ["-n"], {
      input: withRestart,
      encoding: "utf8",
    });
    expect(syntaxCheck.status).toBe(0);
  });
});
