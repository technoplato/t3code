import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { DictationBusyError } from "./dictation-gate.mjs";
import { buildRemoteMacInstallAndRestartScript } from "./mac-app-restart.mjs";

export const DEFAULT_REMOTE_DEPLOY_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_CHILD_KILL_GRACE_MS = 2_000;
export const DEFAULT_DEVICE_LOCK_MAX_AGE_MS = 15 * 60 * 1000;
export const DEFAULT_DEPLOY_LOCK_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const CORRUPT_LOCK_GRACE_MS = 5_000;

function readJsonFile(filePath, fallback = null) {
  try {
    return JSON.parse(NodeFS.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function defaultReadProcessStartedAt(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const result = NodeChildProcess.spawnSync("ps", ["-p", String(pid), "-o", "lstart="], {
    encoding: "utf8",
    timeout: 2_000,
  });
  if (result.status !== 0 || !result.stdout) return null;
  const trimmed = result.stdout.trim();
  return trimmed.length > 0 ? trimmed : null;
}

let cachedSelfStartedAt;
function getSelfProcessStartedAt() {
  if (cachedSelfStartedAt === undefined) {
    cachedSelfStartedAt = defaultReadProcessStartedAt(process.pid);
  }
  return cachedSelfStartedAt;
}

export function isDeviceLockActive(
  existing,
  {
    maxAgeMs = DEFAULT_DEVICE_LOCK_MAX_AGE_MS,
    nowMs = Date.now(),
    checkPidAlive = isPidAlive,
    readProcessStartedAt = defaultReadProcessStartedAt,
  } = {},
) {
  if (!existing || typeof existing !== "object") {
    return { active: false, reason: "invalid-lock-payload" };
  }
  const pid = existing.pid;
  if (!Number.isInteger(pid) || pid <= 0 || !checkPidAlive(pid)) {
    return { active: false, reason: `dead-pid (${pid ?? "missing"})` };
  }

  const explicitExpiresMs =
    typeof existing.expiresAt === "string" ? Date.parse(existing.expiresAt) : Number.NaN;
  const acquiredMs =
    typeof existing.acquiredAt === "string" ? Date.parse(existing.acquiredAt) : Number.NaN;
  const effectiveExpiresMs = Number.isFinite(explicitExpiresMs)
    ? explicitExpiresMs
    : Number.isFinite(acquiredMs) && Number.isFinite(maxAgeMs) && maxAgeMs > 0
      ? acquiredMs + maxAgeMs
      : Number.NaN;
  if (Number.isFinite(effectiveExpiresMs) && nowMs >= effectiveExpiresMs) {
    const ageMs = Number.isFinite(acquiredMs) ? Math.max(0, nowMs - acquiredMs) : null;
    return {
      active: false,
      reason:
        ageMs !== null
          ? `expired (age ${ageMs}ms >= maxAge ${maxAgeMs}ms)`
          : "expired (past expiresAt)",
    };
  }

  if (typeof existing.pidStartedAt === "string" && existing.pidStartedAt.length > 0) {
    const liveStartedAt =
      pid === process.pid && readProcessStartedAt === defaultReadProcessStartedAt
        ? getSelfProcessStartedAt()
        : readProcessStartedAt(pid);
    if (liveStartedAt && liveStartedAt !== existing.pidStartedAt) {
      return {
        active: false,
        reason: `recycled-pid (${pid} started "${liveStartedAt}" != "${existing.pidStartedAt}")`,
      };
    }
  }

  return { active: true, reason: "alive" };
}

export function withDeviceLock(locksDir, deviceId, holder, fn, options = {}) {
  const defaultMaxAgeMs =
    deviceId === "deploy" ? DEFAULT_DEPLOY_LOCK_MAX_AGE_MS : DEFAULT_DEVICE_LOCK_MAX_AGE_MS;
  const {
    maxAgeMs = defaultMaxAgeMs,
    nowMs: nowMsOption,
    checkPidAlive = isPidAlive,
    readProcessStartedAt = defaultReadProcessStartedAt,
  } = options;
  const currentNowMs = () => (typeof nowMsOption === "number" ? nowMsOption : Date.now());

  NodeFS.mkdirSync(locksDir, { recursive: true });
  const lockPath = NodePath.join(locksDir, `${deviceId}.lock`);
  const token = NodeCrypto.randomUUID();
  const acquiredAtMs = currentNowMs();
  const pidStartedAt =
    readProcessStartedAt === defaultReadProcessStartedAt
      ? getSelfProcessStartedAt()
      : readProcessStartedAt(process.pid);
  const payload = JSON.stringify({
    pid: process.pid,
    ...(pidStartedAt ? { pidStartedAt } : {}),
    token,
    holder,
    acquiredAt: new Date(acquiredAtMs).toISOString(),
    ...(Number.isFinite(maxAgeMs) && maxAgeMs > 0
      ? { expiresAt: new Date(acquiredAtMs + maxAgeMs).toISOString() }
      : {}),
  });

  const tryAcquire = () => {
    const tmpLockPath = `${lockPath}.acquire.${process.pid}.${token}`;
    NodeFS.writeFileSync(tmpLockPath, `${payload}\n`, "utf8");
    try {
      NodeFS.linkSync(tmpLockPath, lockPath);
    } finally {
      NodeFS.rmSync(tmpLockPath, { force: true });
    }
  };

  let acquired = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      tryAcquire();
      acquired = true;
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;

      let stat;
      try {
        stat = NodeFS.statSync(lockPath);
      } catch (statError) {
        if (statError?.code === "ENOENT") continue;
        throw statError;
      }

      const nowMs = currentNowMs();
      const existing = readJsonFile(lockPath, null);
      if (!existing) {
        if (nowMs - stat.mtimeMs < CORRUPT_LOCK_GRACE_MS) {
          return Promise.resolve({ locked: false, holder: "initializing" });
        }
      } else {
        const check = isDeviceLockActive(existing, {
          maxAgeMs,
          nowMs,
          checkPidAlive,
          readProcessStartedAt,
        });
        if (check.active) {
          return Promise.resolve({
            locked: false,
            holder: existing.holder ?? `pid ${existing.pid}`,
          });
        }
        console.warn(
          `[fleet] Reclaiming stale lock ${deviceId}.lock (holder=${JSON.stringify(existing.holder ?? `pid ${existing.pid}`)}, reason=${check.reason}).`,
        );
      }

      try {
        const currentStat = NodeFS.statSync(lockPath);
        if (currentStat.ino === stat.ino) {
          NodeFS.rmSync(lockPath, { force: true });
        }
      } catch (unlinkError) {
        if (unlinkError?.code !== "ENOENT") throw unlinkError;
      }
    }
  }

  if (!acquired) {
    const existing = readJsonFile(lockPath, null);
    return Promise.resolve({
      locked: false,
      holder: existing?.holder ?? (existing?.pid ? `pid ${existing.pid}` : "contended"),
    });
  }

  const release = () => {
    try {
      const current = readJsonFile(lockPath, null);
      if (current && current.token && current.token !== token) {
        return;
      }
      NodeFS.rmSync(lockPath, { force: true });
    } catch {
      // Best-effort cleanup
    }
  };

  return Promise.resolve()
    .then(fn)
    .then(
      (value) => {
        release();
        return { locked: true, value };
      },
      (error) => {
        release();
        throw error;
      },
    );
}

function formatExitReason(code, signal) {
  if (signal) return `signal ${signal}`;
  return String(code ?? 1);
}

function sshArgsForScript(host, script) {
  const encodedScript = Buffer.from(script, "utf8").toString("base64");
  const sshCommand = `SCRIPT="$(printf '%s' '${encodedScript}' | /usr/bin/base64 -D)" && /bin/sh -c "$SCRIPT"`;
  const sshArgs = [
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=10",
    "-o",
    "ServerAliveInterval=10",
    "-o",
    "ServerAliveCountMax=3",
    host,
    sshCommand,
  ];
  return { sshCommand, sshArgs };
}

/** Runs a follow-up script that reads no archive. */
async function runRemoteScriptOverSsh({ host, phase, script, timeoutMs }) {
  const { sshArgs } = sshArgsForScript(host, script);
  await new Promise((resolve, reject) => {
    const ssh = NodeChildProcess.spawn("ssh", sshArgs, {
      stdio: ["ignore", "inherit", "inherit"],
      ...(Number.isFinite(timeoutMs) && timeoutMs > 0 ? { timeout: timeoutMs } : {}),
    });
    ssh.on("error", reject);
    ssh.on("exit", (code, signal) => {
      if (code === 0) resolve(undefined);
      else {
        reject(new Error(`Remote ${phase} on ${host} failed (${formatExitReason(code, signal)})`));
      }
    });
  });
}

/**
 * Streams a signed Mac app to `host`, installs it and, unless `restart` is false, restarts it.
 *
 * With `checkDictationGate`, throws `DictationBusyError` instead of touching the running app. The
 * transfer takes minutes, so the gate runs again once the app is staged there, right before the quit.
 */
export async function deployMacAppToRemoteHost({
  host,
  sourceAppPath,
  productName,
  defaultHomeDirName = ".t3-custom",
  restart,
  paths,
  timeoutMs = DEFAULT_REMOTE_DEPLOY_TIMEOUT_MS,
  killGraceMs = DEFAULT_CHILD_KILL_GRACE_MS,
  spawnProducer,
  spawnConsumer,
  runRemoteScript = runRemoteScriptOverSsh,
  syncAnalytics,
  checkDictationGate,
}) {
  const refuseWhileDictating = async () => {
    const gate = await checkDictationGate?.();
    if (gate?.busy) throw new DictationBusyError(gate, host);
  };
  await refuseWhileDictating();

  const recheckBeforeSwap = restart !== false && checkDictationGate !== undefined;
  const stageToken = NodeCrypto.randomUUID();
  const remoteScript = (phase) =>
    buildRemoteMacInstallAndRestartScript({
      productName,
      defaultHomeDirName,
      restart,
      phase,
      stageToken,
    });
  const { sshCommand, sshArgs } = sshArgsForScript(
    host,
    remoteScript(recheckBeforeSwap ? "stage" : "all"),
  );

  console.log(`[fleet] Streaming signed ${productName}.app to ${host}...`);
  await new Promise((resolve, reject) => {
    const ditto = spawnProducer
      ? spawnProducer({ sourceAppPath, host, productName })
      : NodeChildProcess.spawn("ditto", ["-c", "-k", "--keepParent", sourceAppPath, "-"], {
          stdio: ["ignore", "pipe", "inherit"],
        });
    const ssh = spawnConsumer
      ? spawnConsumer({ host, sshCommand, sshArgs, productName })
      : NodeChildProcess.spawn("ssh", sshArgs, {
          stdio: ["pipe", "inherit", "inherit"],
        });

    let settled = false;
    let aborting = false;
    let consumerClosedEarly = false;
    let primaryError = null;
    let producerStdoutEnded = false;

    let dittoExited = ditto.exitCode !== null || ditto.signalCode !== null;
    let dittoCode = ditto.exitCode;
    let dittoSignal = ditto.signalCode;

    let sshExited = ssh.exitCode !== null || ssh.signalCode !== null;
    let sshCode = ssh.exitCode;
    let sshSignal = ssh.signalCode;

    const activeTimers = new Set();
    const trackTimer = (timer) => {
      timer.unref?.();
      activeTimers.add(timer);
      return timer;
    };
    const clearAllTimers = () => {
      for (const timer of activeTimers) {
        clearTimeout(timer);
      }
      activeTimers.clear();
    };

    const destroyPipes = () => {
      try {
        if (ditto.stdout && ssh.stdin) {
          ditto.stdout.unpipe(ssh.stdin);
        }
      } catch {
        // Ignore unpipe errors during teardown
      }
      try {
        if (ditto.stdout && !ditto.stdout.destroyed) {
          ditto.stdout.destroy();
        }
      } catch {
        // Ignore stream destroy errors
      }
      try {
        if (ssh.stdin && !ssh.stdin.destroyed) {
          ssh.stdin.destroy();
        }
      } catch {
        // Ignore stream destroy errors
      }
    };

    const killedChildren = new WeakSet();
    const terminateChild = (child, isExitedFn) => {
      if (!child || isExitedFn() || killedChildren.has(child)) return;
      killedChildren.add(child);
      try {
        child.kill("SIGTERM");
      } catch {
        // Process may already have exited
      }
      trackTimer(
        setTimeout(
          () => {
            if (!isExitedFn()) {
              try {
                child.kill("SIGKILL");
              } catch {
                // Process may already have exited
              }
            }
          },
          Math.max(10, killGraceMs),
        ),
      );
    };

    const settleReject = (error) => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      destroyPipes();
      reject(error);
    };

    const settleResolve = () => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      destroyPipes();
      resolve(undefined);
    };

    const maybeSettle = () => {
      if (settled) return;
      if (aborting) {
        if (dittoExited && sshExited) {
          settleReject(primaryError ?? new Error(`Remote install on ${host} failed`));
        }
        return;
      }
      if (!dittoExited || !sshExited) return;
      if (dittoCode !== 0 || dittoSignal !== null) {
        settleReject(
          new Error(
            `ditto failed (${formatExitReason(dittoCode, dittoSignal)}) streaming to ${host}`,
          ),
        );
        return;
      }
      if (sshCode !== 0 || sshSignal !== null) {
        settleReject(
          new Error(`Remote install on ${host} failed (${formatExitReason(sshCode, sshSignal)})`),
        );
        return;
      }
      settleResolve();
    };

    const abortTransfer = (error, { deferSshKillMs = 0 } = {}) => {
      if (settled) return;
      if (!primaryError) {
        primaryError = error;
      }
      const firstAbort = !aborting;
      aborting = true;
      destroyPipes();
      terminateChild(ditto, () => dittoExited);
      if (deferSshKillMs > 0 && !sshExited) {
        trackTimer(
          setTimeout(() => {
            terminateChild(ssh, () => sshExited);
          }, deferSshKillMs),
        );
      } else {
        terminateChild(ssh, () => sshExited);
      }
      if (firstAbort) {
        trackTimer(
          setTimeout(
            () => {
              settleReject(primaryError ?? error);
            },
            Math.max(10, killGraceMs) + deferSshKillMs + 500,
          ),
        );
      }
      maybeSettle();
    };

    const handleConsumerClosedEarly = (reason) => {
      if (settled || producerStdoutEnded) return;
      consumerClosedEarly = true;
      abortTransfer(new Error(`Remote install on ${host} ${reason}`), {
        deferSshKillMs: sshExited ? 0 : 50,
      });
    };

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      trackTimer(
        setTimeout(() => {
          abortTransfer(new Error(`Remote install on ${host} timed out after ${timeoutMs}ms`));
        }, timeoutMs),
      );
    }

    ditto.on("error", (error) => {
      dittoExited = true;
      abortTransfer(error);
    });
    ssh.on("error", (error) => {
      sshExited = true;
      abortTransfer(error);
    });

    if (!ditto.stdout || !ssh.stdin) {
      abortTransfer(new Error(`Failed to open stdio pipes for ditto | ssh transfer to ${host}`));
      return;
    }

    ditto.stdout.on("end", () => {
      producerStdoutEnded = true;
    });
    ditto.stdout.on("error", (error) => {
      if (!aborting) {
        abortTransfer(error);
      }
    });

    ssh.stdin.on("error", (error) => {
      if (aborting) return;
      if (
        error?.code === "EPIPE" ||
        error?.code === "ERR_STREAM_PREMATURE_CLOSE" ||
        error?.code === "ERR_STREAM_DESTROYED"
      ) {
        handleConsumerClosedEarly("closed stdin early before archive stream completed");
        return;
      }
      abortTransfer(error);
    });
    ssh.stdin.on("close", () => {
      if (aborting || settled) return;
      if (!producerStdoutEnded && !dittoExited) {
        handleConsumerClosedEarly("closed stdin early before archive stream completed");
      }
    });

    ditto.stdout.pipe(ssh.stdin);

    ditto.on("exit", (code, signal) => {
      dittoExited = true;
      dittoCode = code;
      dittoSignal = signal;
      if (!aborting && (code !== 0 || signal !== null)) {
        abortTransfer(
          new Error(`ditto failed (${formatExitReason(code, signal)}) streaming to ${host}`),
        );
        return;
      }
      maybeSettle();
    });

    ssh.on("exit", (code, signal) => {
      sshExited = true;
      sshCode = code;
      sshSignal = signal;
      if (code !== 0 || signal !== null) {
        const sshExitError = new Error(
          `Remote install on ${host} failed (${formatExitReason(code, signal)})`,
        );
        if (consumerClosedEarly && (code !== null || signal !== "SIGTERM")) {
          primaryError = sshExitError;
        }
        abortTransfer(sshExitError);
        return;
      }
      if (!aborting && !producerStdoutEnded && !dittoExited) {
        abortTransfer(
          new Error(`Remote install on ${host} closed early before archive stream completed`),
        );
        return;
      }
      maybeSettle();
    });

    if (dittoExited || sshExited) {
      if (dittoExited && (dittoCode !== 0 || dittoSignal !== null)) {
        abortTransfer(
          new Error(
            `ditto failed (${formatExitReason(dittoCode, dittoSignal)}) streaming to ${host}`,
          ),
        );
      } else if (sshExited && (sshCode !== 0 || sshSignal !== null)) {
        abortTransfer(
          new Error(`Remote install on ${host} failed (${formatExitReason(sshCode, sshSignal)})`),
        );
      } else {
        maybeSettle();
      }
    }
  });

  if (recheckBeforeSwap) {
    const runPhase = (phase) =>
      runRemoteScript({ host, phase, script: remoteScript(phase), timeoutMs });
    try {
      await refuseWhileDictating();
    } catch (error) {
      await runPhase("discard").catch((discardError) => {
        console.warn(
          `[fleet] Could not delete the staged app on ${host}; the next install does: ${discardError instanceof Error ? discardError.message : String(discardError)}`,
        );
      });
      throw error;
    }
    await runPhase("swap");
  }

  if (paths && syncAnalytics) {
    syncAnalytics({ host, paths });
  }
}
