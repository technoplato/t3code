/* oxlint-disable effecttsgo/node-builtin-import -- Tests standalone Node fleet deploy pipe and lock helpers. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  DEFAULT_DEPLOY_LOCK_MAX_AGE_MS,
  DEFAULT_DEVICE_LOCK_MAX_AGE_MS,
  DEFAULT_REMOTE_DEPLOY_TIMEOUT_MS,
  deployMacAppToRemoteHost,
  isDeviceLockActive,
  isPidAlive,
  withDeviceLock,
} from "./lib/fleet-deploy.mjs";
import { DictationBusyError } from "./lib/dictation-gate.mjs";
import { resolveFleetPaths } from "./lib/fleet-config.mjs";

const spawnedChildren: Array<NodeChildProcess.ChildProcess> = [];
const tempDirs: Array<string> = [];

function trackChild(child: NodeChildProcess.ChildProcess): NodeChildProcess.ChildProcess {
  spawnedChildren.push(child);
  return child;
}

function makeTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const child of spawnedChildren.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already exited
      }
    }
  }
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("deployMacAppToRemoteHost", () => {
  // regression: #4638
  it("kills a continuously writing producer and settles promptly when ssh exits non-zero mid-stream", async () => {
    let producerPid = -1;
    const syncAnalytics = vi.fn();

    await expect(
      deployMacAppToRemoteHost({
        host: "laptop-self",
        sourceAppPath: "/tmp/T3 Code (Custom).app",
        productName: "T3 Code (Custom)",
        restart: true,
        paths: resolveFleetPaths("/tmp/fake-home"),
        timeoutMs: 5_000,
        killGraceMs: 250,
        syncAnalytics,
        spawnProducer: () => {
          const child = trackChild(
            NodeChildProcess.spawn(
              process.execPath,
              [
                "-e",
                `
                  const chunk = Buffer.alloc(65536, 0x61);
                  const pump = () => {
                    while (process.stdout.write(chunk)) {}
                  };
                  process.stdout.on("drain", pump);
                  process.stdout.on("error", () => {});
                  pump();
                  setTimeout(() => process.exit(0), 30_000);
                `,
              ],
              { stdio: ["ignore", "pipe", "pipe"] },
            ),
          );
          producerPid = child.pid ?? -1;
          return child;
        },
        spawnConsumer: () =>
          trackChild(
            NodeChildProcess.spawn(
              process.execPath,
              [
                "-e",
                `
                  process.stdin.once("data", () => {
                    process.exit(255);
                  });
                `,
              ],
              { stdio: ["pipe", "pipe", "pipe"] },
            ),
          ),
      }),
    ).rejects.toThrow(/Remote install on laptop-self failed \(255\)/);

    expect(producerPid).toBeGreaterThan(0);
    expect(isPidAlive(producerPid)).toBe(false);
    expect(syncAnalytics).not.toHaveBeenCalled();
  });

  it("terminates a stalled idle producer when ssh exits non-zero without relying on SIGPIPE", async () => {
    let producerPid = -1;

    await expect(
      deployMacAppToRemoteHost({
        host: "laptop-self",
        sourceAppPath: "/tmp/T3 Code (Custom).app",
        productName: "T3 Code (Custom)",
        restart: false,
        timeoutMs: 5_000,
        killGraceMs: 250,
        spawnProducer: () => {
          const child = trackChild(
            NodeChildProcess.spawn(
              process.execPath,
              [
                "-e",
                `
                  process.stdout.write("PK\\x03\\x04");
                  setInterval(() => {}, 10_000);
                `,
              ],
              { stdio: ["ignore", "pipe", "pipe"] },
            ),
          );
          producerPid = child.pid ?? -1;
          return child;
        },
        spawnConsumer: () =>
          trackChild(
            NodeChildProcess.spawn(
              process.execPath,
              ["-e", "setTimeout(() => process.exit(255), 25);"],
              { stdio: ["pipe", "pipe", "pipe"] },
            ),
          ),
      }),
    ).rejects.toThrow(/Remote install on laptop-self failed \(255\)/);

    expect(producerPid).toBeGreaterThan(0);
    expect(isPidAlive(producerPid)).toBe(false);
  });

  it("escalates to SIGKILL when a stalled producer ignores SIGTERM after ssh drops", async () => {
    let producerPid = -1;

    await expect(
      deployMacAppToRemoteHost({
        host: "work",
        sourceAppPath: "/tmp/T3 Code (Custom).app",
        productName: "T3 Code (Custom)",
        restart: true,
        timeoutMs: 5_000,
        killGraceMs: 80,
        spawnProducer: () => {
          const child = trackChild(
            NodeChildProcess.spawn(
              process.execPath,
              [
                "-e",
                `
                  process.on("SIGTERM", () => {});
                  process.stdout.write("header");
                  setInterval(() => {}, 10_000);
                `,
              ],
              { stdio: ["ignore", "pipe", "pipe"] },
            ),
          );
          producerPid = child.pid ?? -1;
          return child;
        },
        spawnConsumer: () =>
          trackChild(
            NodeChildProcess.spawn(
              process.execPath,
              ["-e", "setTimeout(() => process.exit(255), 20);"],
              { stdio: ["pipe", "pipe", "pipe"] },
            ),
          ),
      }),
    ).rejects.toThrow(/Remote install on work failed \(255\)/);

    expect(producerPid).toBeGreaterThan(0);
    expect(isPidAlive(producerPid)).toBe(false);
  });

  it("aborts and kills producer when ssh closes stdin and exits 0 before the archive finishes", async () => {
    let producerPid = -1;

    await expect(
      deployMacAppToRemoteHost({
        host: "oldmini",
        sourceAppPath: "/tmp/T3 Code (Custom).app",
        productName: "T3 Code (Custom)",
        restart: true,
        timeoutMs: 5_000,
        killGraceMs: 150,
        spawnProducer: () => {
          const child = trackChild(
            NodeChildProcess.spawn(
              process.execPath,
              [
                "-e",
                `
                  process.stdout.write("partial-zip");
                  setInterval(() => {}, 10_000);
                `,
              ],
              { stdio: ["ignore", "pipe", "pipe"] },
            ),
          );
          producerPid = child.pid ?? -1;
          return child;
        },
        spawnConsumer: () =>
          trackChild(
            NodeChildProcess.spawn(
              process.execPath,
              ["-e", "setTimeout(() => process.exit(0), 25);"],
              { stdio: ["pipe", "pipe", "pipe"] },
            ),
          ),
      }),
    ).rejects.toThrow(/Remote install on oldmini closed (early|stdin early)/);

    expect(producerPid).toBeGreaterThan(0);
    expect(isPidAlive(producerPid)).toBe(false);
  });

  it("enforces bounded transfer timeout and releases <device>.lock promptly when transfer stalls", async () => {
    const locksDir = makeTempDir("t3-fleet-lock-timeout-");
    const lockPath = NodePath.join(locksDir, "laptop.lock");
    let producerPid = -1;
    let consumerPid = -1;

    await expect(
      withDeviceLock(locksDir, "laptop", "fleet-watch syncing test-build", async () => {
        expect(NodeFS.existsSync(lockPath)).toBe(true);
        await deployMacAppToRemoteHost({
          host: "laptop-self",
          sourceAppPath: "/tmp/T3 Code (Custom).app",
          productName: "T3 Code (Custom)",
          restart: true,
          timeoutMs: 120,
          killGraceMs: 60,
          spawnProducer: () => {
            const child = trackChild(
              NodeChildProcess.spawn(process.execPath, ["-e", "setInterval(() => {}, 10_000);"], {
                stdio: ["ignore", "pipe", "pipe"],
              }),
            );
            producerPid = child.pid ?? -1;
            return child;
          },
          spawnConsumer: () => {
            const child = trackChild(
              NodeChildProcess.spawn(process.execPath, ["-e", "setInterval(() => {}, 10_000);"], {
                stdio: ["pipe", "pipe", "pipe"],
              }),
            );
            consumerPid = child.pid ?? -1;
            return child;
          },
        });
      }),
    ).rejects.toThrow(/Remote install on laptop-self timed out after 120ms/);

    expect(NodeFS.existsSync(lockPath)).toBe(false);
    expect(producerPid).toBeGreaterThan(0);
    expect(consumerPid).toBeGreaterThan(0);
    expect(isPidAlive(producerPid)).toBe(false);
    expect(isPidAlive(consumerPid)).toBe(false);
  });

  it("kills ssh consumer promptly when ditto producer exits non-zero", async () => {
    let consumerPid = -1;

    await expect(
      deployMacAppToRemoteHost({
        host: "laptop-self",
        sourceAppPath: "/tmp/missing.app",
        productName: "T3 Code (Custom)",
        restart: true,
        timeoutMs: 5_000,
        killGraceMs: 150,
        spawnProducer: () =>
          trackChild(
            NodeChildProcess.spawn(
              process.execPath,
              ["-e", 'process.stdout.write("bad"); setTimeout(() => process.exit(1), 20);'],
              { stdio: ["ignore", "pipe", "pipe"] },
            ),
          ),
        spawnConsumer: () => {
          const child = trackChild(
            NodeChildProcess.spawn(
              process.execPath,
              ["-e", "process.stdin.resume(); setInterval(() => {}, 10_000);"],
              { stdio: ["pipe", "pipe", "pipe"] },
            ),
          );
          consumerPid = child.pid ?? -1;
          return child;
        },
      }),
    ).rejects.toThrow(/ditto failed \(1\) streaming to laptop-self/);

    expect(consumerPid).toBeGreaterThan(0);
    expect(isPidAlive(consumerPid)).toBe(false);
  });

  it("streams full archive on success, configures SSH ServerAlive keepalives, and syncs analytics", async () => {
    const dir = makeTempDir("t3-fleet-deploy-ok-");
    const outFile = NodePath.join(dir, "received-bytes.txt");
    const paths = resolveFleetPaths(dir);
    const syncAnalytics = vi.fn();
    let capturedSshArgs: ReadonlyArray<string> = [];

    await deployMacAppToRemoteHost({
      host: "oldmini",
      sourceAppPath: "/tmp/T3 Code (Custom).app",
      productName: "T3 Code (Custom)",
      restart: true,
      paths,
      syncAnalytics,
      spawnProducer: () =>
        trackChild(
          NodeChildProcess.spawn(
            process.execPath,
            ["-e", "process.stdout.end(Buffer.alloc(262144, 0x5a));"],
            { stdio: ["ignore", "pipe", "pipe"] },
          ),
        ),
      spawnConsumer: ({ sshArgs }) => {
        capturedSshArgs = sshArgs;
        return trackChild(
          NodeChildProcess.spawn(
            process.execPath,
            [
              "-e",
              `
                const fs = require("node:fs");
                let total = 0;
                process.stdin.on("data", (chunk) => { total += chunk.length; });
                process.stdin.on("end", () => {
                  fs.writeFileSync(${JSON.stringify(outFile)}, String(total));
                  process.exit(0);
                });
              `,
            ],
            { stdio: ["pipe", "pipe", "pipe"] },
          ),
        );
      },
    });

    expect(NodeFS.readFileSync(outFile, "utf8")).toBe("262144");
    expect(capturedSshArgs).toContain("ServerAliveInterval=10");
    expect(capturedSshArgs).toContain("ServerAliveCountMax=3");
    expect(syncAnalytics).toHaveBeenCalledTimes(1);
    expect(syncAnalytics).toHaveBeenCalledWith({ host: "oldmini", paths });
  });

  it("looks for dictation again once the app is staged, before it quits the running one", async () => {
    const deploy = async (busyAt: number | null) => {
      const steps: string[] = [];
      let checks = 0;
      const deployed = deployMacAppToRemoteHost({
        host: "laptop-self",
        sourceAppPath: "/tmp/T3 Code (Custom).app",
        productName: "T3 Code (Custom)",
        restart: true,
        checkDictationGate: () => {
          checks += 1;
          steps.push("gate");
          const busy = checks === busyAt;
          return {
            busy,
            bypassed: false,
            signal: busy ? "mac-system-dictation" : null,
            source: null,
            phase: null,
            clientId: null,
            reason: busy ? "dictating" : "clear",
          };
        },
        spawnProducer: () =>
          trackChild(
            NodeChildProcess.spawn(process.execPath, ["-e", "process.stdout.end('app');"], {
              stdio: ["ignore", "pipe", "pipe"],
            }),
          ),
        spawnConsumer: ({ sshCommand }) => {
          const script = Buffer.from(/'([A-Za-z0-9+/=]{100,})'/.exec(sshCommand)![1]!, "base64");
          steps.push(script.includes("is untouched.") ? "stage" : "install");
          return trackChild(
            NodeChildProcess.spawn(process.execPath, ["-e", "process.stdin.resume();"], {
              stdio: ["pipe", "pipe", "pipe"],
            }),
          );
        },
        runRemoteScript: async ({ phase }) => {
          steps.push(phase);
        },
      });
      const outcome = await deployed.then(
        () => "installed",
        (error: unknown) => (error instanceof DictationBusyError ? "busy" : String(error)),
      );
      return { outcome, steps };
    };

    expect(await deploy(null)).toEqual({
      outcome: "installed",
      steps: ["gate", "stage", "gate", "swap"],
    });
    expect(await deploy(1)).toEqual({ outcome: "busy", steps: ["gate"] });
    expect(await deploy(2)).toEqual({
      outcome: "busy",
      steps: ["gate", "stage", "gate", "discard"],
    });
  });
});

describe("withDeviceLock & isDeviceLockActive", () => {
  it("sizes lock TTLs strictly above remote transfer timeouts", () => {
    expect(DEFAULT_REMOTE_DEPLOY_TIMEOUT_MS).toBe(300_000);
    expect(DEFAULT_DEVICE_LOCK_MAX_AGE_MS).toBeGreaterThan(DEFAULT_REMOTE_DEPLOY_TIMEOUT_MS);
    expect(DEFAULT_DEPLOY_LOCK_MAX_AGE_MS).toBeGreaterThan(DEFAULT_DEVICE_LOCK_MAX_AGE_MS);
  });

  it("blocks concurrent contenders while active and reclaims dead, expired, or recycled-PID locks safely", async () => {
    const locksDir = makeTempDir("t3-fleet-locks-");
    const lockPath = NodePath.join(locksDir, "laptop.lock");

    // 1. Live active lock blocks a second contender.
    const activeOutcome = await withDeviceLock(locksDir, "laptop", "holder-one", async () => {
      const contended = await withDeviceLock(locksDir, "laptop", "holder-two", () => "ran");
      expect(contended).toEqual({ locked: false, holder: "holder-one" });
      return "done-one";
    });
    expect(activeOutcome).toEqual({ locked: true, value: "done-one" });
    expect(NodeFS.existsSync(lockPath)).toBe(false);

    // 2. Legacy lockfile held by a still-alive wedged PID past maxAgeMs is reclaimed.
    const baseIso = "2026-12-30T00:26:27.885Z";
    const baseMs = Date.parse(baseIso);
    NodeFS.writeFileSync(
      lockPath,
      `${JSON.stringify({
        pid: 51657,
        holder: "fleet-watch syncing stuck-build",
        acquiredAt: baseIso,
      })}\n`,
      "utf8",
    );
    const expiredCheck = isDeviceLockActive(JSON.parse(NodeFS.readFileSync(lockPath, "utf8")), {
      nowMs: baseMs + DEFAULT_DEVICE_LOCK_MAX_AGE_MS + 1_000,
      checkPidAlive: () => true,
    });
    expect(expiredCheck.active).toBe(false);
    expect(expiredCheck.reason).toContain("expired");

    const reclaimedExpired = await withDeviceLock(
      locksDir,
      "laptop",
      "fresh-sync",
      () => "reclaimed",
      {
        nowMs: baseMs + DEFAULT_DEVICE_LOCK_MAX_AGE_MS + 1_000,
        checkPidAlive: () => true,
      },
    );
    expect(reclaimedExpired).toEqual({ locked: true, value: "reclaimed" });
    expect(NodeFS.existsSync(lockPath)).toBe(false);

    // 3. Recycled OS PID (lstart mismatch) is detected and reclaimed even before TTL expiry.
    NodeFS.writeFileSync(
      lockPath,
      `${JSON.stringify({
        pid: 42424,
        pidStartedAt: "Mon Dec 28 10:00:00 2026",
        holder: "crashed-holder",
        acquiredAt: baseIso,
      })}\n`,
      "utf8",
    );
    const recycledOutcome = await withDeviceLock(
      locksDir,
      "laptop",
      "new-holder",
      () => "reclaimed-recycled",
      {
        nowMs: baseMs + 5_000,
        checkPidAlive: () => true,
        readProcessStartedAt: (pid) =>
          pid === 42424 ? "Tue Dec 29 20:00:00 2026" : "Tue Dec 29 20:05:00 2026",
      },
    );
    expect(recycledOutcome).toEqual({ locked: true, value: "reclaimed-recycled" });

    // 4. Token-safe release: an evicted slow holder finishing late never deletes the new owner's lockfile.
    let FinishSlowHolder!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      FinishSlowHolder = resolve;
    });
    const slowPromise = withDeviceLock(
      locksDir,
      "laptop",
      "slow-holder",
      async () => {
        await slowGate;
        return "slow-done";
      },
      { maxAgeMs: 50, nowMs: baseMs },
    );

    let newHolderObservedLockBeforeSlowRelease = false;
    let newHolderObservedLockAfterSlowRelease = false;
    const fastOutcome = await withDeviceLock(
      locksDir,
      "laptop",
      "reclaiming-holder",
      async () => {
        newHolderObservedLockBeforeSlowRelease = NodeFS.existsSync(lockPath);
        FinishSlowHolder();
        await slowPromise;
        newHolderObservedLockAfterSlowRelease = NodeFS.existsSync(lockPath);
        const current = JSON.parse(NodeFS.readFileSync(lockPath, "utf8"));
        expect(current.holder).toBe("reclaiming-holder");
        return "fast-done";
      },
      { maxAgeMs: 60_000, nowMs: baseMs + 1_000 },
    );

    expect(fastOutcome).toEqual({ locked: true, value: "fast-done" });
    expect(newHolderObservedLockBeforeSlowRelease).toBe(true);
    expect(newHolderObservedLockAfterSlowRelease).toBe(true);
    expect(NodeFS.existsSync(lockPath)).toBe(false);
  });
});
