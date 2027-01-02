// oxlint-disable effecttsgo/node-builtin-import -- unit names and RAM size come from the host.
import * as NodeCrypto from "node:crypto";

import {
  type AgentControlGroups,
  AGENT_DETACHED_JOB_ENV,
  type AgentProcess,
  AgentScope,
  agentScopeCommand,
  type AgentScopeShape,
  type AgentSystemdScope,
} from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as MacProcessEnvironment from "./macProcessEnvironment.ts";
import * as ProviderProcesses from "./providerProcesses.ts";
import { type WindowsKillJob, windowsKillJob } from "./windowsJob.ts";

const AGENT_SLICE = "app-t3code-agents.slice";
// Owns every agent slice and competes with the server's unit or scope under app.slice.
const AGENTS_PARENT_SLICE = "app-t3code.slice";
// Low weights yield CPU and disk to the server under contention, where the user manager
// has those controllers: current systemd delegates cpu, rarely io. TasksMax keeps agents
// below logind's 33% per-user task limit, leaving forks for the server.
const AGENTS_PARENT_PROPERTIES = ["CPUWeight=10", "IOWeight=10", "TasksMax=25%"];

export function ownedAgentSlice(stateDir: string): string {
  const hash = NodeCrypto.createHash("sha256").update(stateDir).digest("hex").slice(0, 12);
  return `app-t3code-agents-${hash}.slice`;
}

const GiB = 1024 ** 3;

/**
 * Agents leave about 6 GB free before throttling and 4 GB before an OOM kill (at
 * least half and three quarters of RAM go to agents) so the server and sshd keep
 * working. Without swap, MemoryHigh stalls every agent and never reaches the kill.
 */
function agentSliceMemoryLimits(totalBytes: number, hasSwap: boolean) {
  return {
    high: hasSwap ? Math.max(totalBytes - 6 * GiB, Math.floor(totalBytes / 2)) : "infinity",
    max: Math.max(totalBytes - 4 * GiB, Math.floor(totalBytes * 0.75)),
  };
}

export interface ScopeState {
  readonly loadState: string;
  readonly activeState: string;
  readonly result: string;
  readonly oomPolicy: string;
  readonly oomKills: number | undefined;
  readonly populated: boolean | undefined;
  readonly controlGroup: string;
}

/** Pipes can close before systemd records oom-kill; stopping, empty or OOM-counted scopes remain pending. */
function classifyScope(state: ScopeState): "oom-killed" | "gone" | "running" | "stopping" {
  if (state.result === "oom-kill") return "oom-killed";
  if (
    state.loadState !== "loaded" ||
    state.activeState === "inactive" ||
    state.activeState === "failed"
  ) {
    return "gone";
  }
  // A continuing scope records no OOM result, so there is none to wait for.
  if (state.oomPolicy === "continue") {
    return state.activeState === "deactivating" || state.populated === false ? "gone" : "running";
  }
  if (
    state.activeState === "deactivating" ||
    (state.oomKills ?? 0) > 0 ||
    state.populated === false
  ) {
    return "stopping";
  }
  return "running";
}

function parseKeyValues(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split("\n")) {
    const index = line.indexOf("=");
    if (index > 0) values.set(line.slice(0, index), line.slice(index + 1).trim());
  }
  return values;
}

function parseCgroupCounter(text: string, key: string): number | undefined {
  const match = new RegExp(`^${key} (\\d+)$`, "m").exec(text);
  return match === null ? undefined : Number(match[1]);
}

// systemd's default 90 s stop timeout would outlast our leftover-agent wait.
// Delegation lets rootless containers (Podman, kind) manage their own cgroups.
const SCOPE_OPTIONS = ["--property=TimeoutStopSec=10s", "--property=Delegate=yes"];
// An emptied OOMPolicy=continue scope unloads as a success and takes memory.events with it.
// This sleeper keeps it loaded until stop() has read the count. System directories come
// first so a hung mount in the inherited PATH cannot stall the launch.
const HOLD_SCRIPT = [
  "PATH=/usr/bin:/bin${PATH:+:$PATH} setsid sleep 2147483647 </dev/null >/dev/null 2>&1 &",
  'exec "$@"',
].join("\n");
// SD_MESSAGE_UNIT_OOMD_KILL, which the user manager logs for a unit systemd-oomd killed.
const OOMD_KILL_MESSAGE_ID = "d989611b15e44c9dbf31e3c81256e4ed";
// The desktop app and the service launcher SIGKILL the server 5 s after asking it to quit.
const SHUTDOWN_STOP_GRACE = "2 seconds";
// Past TimeoutStopSec, when systemd has killed whatever ignored the stop.
const STOPPED_UNIT_RETENTION = "15 seconds";
const STOP_RETRY_INTERVAL = "5 seconds";
const STOP_RETRY_ATTEMPTS = 5;
const STOPPING_POLL_INTERVAL = "100 millis";
const STOPPING_POLL_ATTEMPTS = 20;
const CLEAR_FAILED_INTERVAL = "1 second";
const CLEAR_FAILED_ATTEMPTS = 120;
const MAX_TRACKED_THREADS = 500;

const unitName = (name: string, suffix: string) =>
  `t3code-${name}-${NodeCrypto.randomUUID().slice(0, 8)}.${suffix}`;

// A job is created only once the agent runs, so a unit that is never held costs nothing.
function makeWindows(): AgentScopeShape {
  const jobs = new Map<string, WindowsKillJob>();
  return {
    ...AgentScope.defaultValue(),
    wrap: ({ command, args, name }) =>
      Effect.sync(() => ({ command, args, unit: unitName(name, "job") })),
    hold: (unit, pid) =>
      Effect.sync(() => {
        const existing = jobs.get(unit);
        if (existing) {
          existing.add(pid);
          return;
        }
        const job = windowsKillJob(pid);
        if (job !== undefined) jobs.set(unit, job);
      }),
    windowsJobPids: (unit) => jobs.get(unit)?.pids() ?? [],
    stop: (unit, options) => {
      const stopJob = Effect.sync(() => {
        const job = jobs.get(unit);
        jobs.delete(unit);
        job?.stop();
      });
      return options?.stopDelay === undefined ? stopJob : Effect.delay(stopJob, options.stopDelay);
    },
  };
}

// macOS has no scope or job to hold a process tree. A launch is marked with this variable
// instead: its descendants inherit it, and keep it once launchd adopts them.
const MAC_UNIT_VARIABLE = "T3CODE_AGENT_SCOPE_UNIT";
// One pass serves every agent that ended meanwhile, after their jobs had time to end themselves.
const MAC_REAP_DELAY = "2 seconds";
const MAC_TERMINATE_GRACE = "2 seconds";
const MAC_READ_CHUNK = 64;

/**
 * Whether an executable is an app the user sees, as opposed to a job. A runtime in a framework's
 * helper bundle is a job: `Python3.framework/…/Python.app/Contents/MacOS/Python`, also under
 * `Xcode.app`.
 */
export function isMacApp(executable: string): boolean {
  return /\.app\/Contents\/MacOS\/[^/]+$/i.test(executable) && !/\.framework\//i.test(executable);
}

type MacProcessEntry = {
  readonly ppid: number;
  readonly startedAt: number;
  readonly pgid?: number | undefined;
  readonly comm?: string | undefined;
};
type MacProcessTable = ReadonlyMap<number, MacProcessEntry>;
type MacPsRow = {
  readonly ppid: number;
  readonly pgid: number;
  readonly startedAt: number;
  readonly comm: string;
};
type MacPsTable = ReadonlyMap<number, MacPsRow>;

const MAC_PS_ROW_PATTERN =
  /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s*(.*)$/;

/** Parses the C-locale, UTC output of `ps -o pid=,ppid=,pgid=,lstart=,comm=`. */
function parseMacProcessTable(table: string): MacPsTable {
  const rows = new Map<number, MacPsRow>();
  for (const line of table.split("\n")) {
    const match = MAC_PS_ROW_PATTERN.exec(line);
    if (match === null) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const pgid = Number(match[3]);
    const startedAt = Date.parse(`${match[4]} GMT`);
    if (
      Number.isInteger(pid) &&
      pid > 0 &&
      Number.isInteger(ppid) &&
      ppid >= 0 &&
      Number.isInteger(pgid) &&
      pgid >= 0 &&
      !Number.isNaN(startedAt)
    ) {
      rows.set(pid, { ppid, pgid, startedAt, comm: match[5]!.trimEnd() });
    }
  }
  return rows;
}

const EMPTY_PID_SET: ReadonlySet<number> = new Set();

/** A process and its ancestors, stopping before `launchd` or any boundary PID in `stopAt`. */
function macLineage(
  table: MacProcessTable,
  pid: number,
  stopAt: ReadonlySet<number> = EMPTY_PID_SET,
): ReadonlyArray<number> {
  const lineage = [pid];
  for (;;) {
    const parent = table.get(lineage.at(-1)!)?.ppid;
    if (
      parent === undefined ||
      parent === 1 ||
      stopAt.has(parent) ||
      !table.has(parent) ||
      lineage.includes(parent)
    )
      return lineage;
    lineage.push(parent);
  }
}

/**
 * Processes of every launchd-rooted tree started since `since`, excluding lineages passing through
 * `excludeAncestors` (such as the server or a still-live agent).
 */
export function macTreesStartedSince(
  table: MacProcessTable,
  since: number,
  excludeAncestors: ReadonlySet<number> = EMPTY_PID_SET,
): ReadonlyArray<number> {
  return [...table.keys()].filter((pid) => {
    const lineage = macLineage(table, pid);
    const root = table.get(lineage.at(-1)!)!;
    return (
      root.ppid === 1 &&
      root.startedAt >= since &&
      (excludeAncestors.size === 0 || !lineage.some((ancestor) => excludeAncestors.has(ancestor)))
    );
  });
}

/**
 * Marked processes to stop (or count as live jobs) with their children. Spares `.app` bundles,
 * `T3CODE_DETACHED_JOB=1` subtrees, and unreadable executables; `stopAt` bounds ancestor walks.
 */
export function selectMacJobs(
  table: MacProcessTable,
  marked: ReadonlyArray<number>,
  executables: ReadonlyMap<number, string>,
  detachedJobs: ReadonlySet<number> = EMPTY_PID_SET,
  stopAt: ReadonlySet<number> = EMPTY_PID_SET,
): ReadonlyArray<number> {
  const isJob = (pid: number) => {
    if (detachedJobs.has(pid)) return false;
    const executable = executables.get(pid);
    return executable !== undefined && !isMacApp(executable);
  };
  const jobs = new Set(marked.filter((pid) => macLineage(table, pid, stopAt).every(isJob)));
  // SIP hides the environment of Apple's own tools, such as a `/bin/sleep` a job waits on.
  const children = Map.groupBy(table, ([, row]) => row.ppid);
  for (const parent of jobs) {
    for (const [pid] of children.get(parent) ?? []) if (isJob(pid)) jobs.add(pid);
  }
  return [...jobs];
}

/**
 * Descendants of a live agent process split into same-pgid helpers (such as stdio MCP servers)
 * and separate-pgid background jobs that would end with the session.
 */
function macAgentDescendantJobs(
  table: MacPsTable,
  agentPid: number,
): { readonly candidates: ReadonlyArray<number>; readonly helperPids: ReadonlySet<number> } {
  const agentRow = table.get(agentPid);
  if (agentRow === undefined) {
    return { candidates: [], helperPids: EMPTY_PID_SET };
  }
  const agentPgid = agentRow.pgid;
  const children = Map.groupBy(table, ([, row]) => row.ppid);
  const candidates: Array<number> = [];
  const helperPids = new Set<number>();
  const seen = new Set<number>([agentPid]);
  const pending = [agentPid];
  for (let parent = pending.pop(); parent !== undefined; parent = pending.pop()) {
    for (const [pid, row] of children.get(parent) ?? []) {
      if (seen.has(pid)) continue;
      seen.add(pid);
      pending.push(pid);
      if (row.pgid === agentPgid) {
        helperPids.add(pid);
      } else {
        candidates.push(pid);
      }
    }
  }
  return { candidates, helperPids };
}

const makeMac = Effect.gen(function* () {
  const clock = yield* Clock.Clock;
  const runner = yield* ProcessRunner.ProcessRunner;
  const hostEnvironment = yield* HostProcess.Environment;
  const layerScope = yield* Effect.scope;
  const roots = new Map<number, AgentProcess>();
  /** When each running unit was launched, then when each ended unit was, until the next pass. */
  const launched = new Map<string, number>();
  const unitPids = new Map<string, number>();
  const ended = new Map<string, number>();
  let passScheduled = false;

  // `execve()` keeps `(pid, lstart)` while replacing `comm` and `KERN_PROCARGS2`, so `hasJobs`
  // keys cached launches by `(startedAt, comm)` and `reapMacJobs` always reads fresh.
  const cachedLaunches = new Map<
    number,
    {
      readonly startedAt: number;
      readonly comm: string;
      readonly launch: MacProcessEnvironment.MacProcessLaunch;
    }
  >();
  const sameMacLaunchIdentity = (
    cached: { readonly startedAt: number; readonly comm: string },
    row: MacPsRow,
  ) => cached.startedAt === row.startedAt && cached.comm === row.comm;
  const tableReadLock = Semaphore.makeUnsafe(1);
  const launchReadLock = Semaphore.makeUnsafe(1);
  let waitingTable: Deferred.Deferred<Option.Option<MacPsTable | undefined>> | null = null;

  const pruneCachedLaunches = (table: MacPsTable) => {
    for (const [pid, cached] of cachedLaunches) {
      const live = table.get(pid);
      if (live === undefined || !sameMacLaunchIdentity(cached, live)) {
        cachedLaunches.delete(pid);
      }
    }
  };

  // Each read is a synchronous sysctl, so a long list is read in parts between other work.
  const readLaunches = (pids: ReadonlyArray<number>) =>
    Effect.forEach(Arr.chunksOf(pids, MAC_READ_CHUNK), (chunk) =>
      MacProcessEnvironment.readMacProcessLaunches(chunk, MAC_UNIT_VARIABLE).pipe(
        Effect.tap(() => Effect.yieldNow),
      ),
    ).pipe(Effect.map((parts) => new Map(parts.flatMap((part) => [...part]))));

  const readCachedLaunches = (table: MacPsTable, pids: ReadonlyArray<number>) => {
    if (pids.length === 0) {
      return Effect.succeed(new Map<number, MacProcessEnvironment.MacProcessLaunch>());
    }
    const findUncached = () =>
      pids.filter((pid) => {
        const row = table.get(pid);
        if (row === undefined) return false;
        const cached = cachedLaunches.get(pid);
        return cached === undefined || !sameMacLaunchIdentity(cached, row);
      });
    const collectCached = () => {
      const result = new Map<number, MacProcessEnvironment.MacProcessLaunch>();
      for (const pid of pids) {
        const row = table.get(pid);
        if (row === undefined) continue;
        const cached = cachedLaunches.get(pid);
        if (cached !== undefined && sameMacLaunchIdentity(cached, row)) {
          result.set(pid, cached.launch);
        }
      }
      return result;
    };
    return Effect.suspend(() => {
      if (findUncached().length === 0) return Effect.succeed(collectCached());
      return launchReadLock.withPermits(1)(
        Effect.gen(function* () {
          const missing = findUncached();
          const result = collectCached();
          if (missing.length > 0) {
            const fresh = yield* readLaunches(missing);
            for (const pid of missing) {
              const row = table.get(pid);
              const launch = fresh.get(pid);
              // Never cache transient `sysctl` failures or overwrite a newer `startedAt`.
              if (row === undefined || launch === undefined) continue;
              result.set(pid, launch);
              const existing = cachedLaunches.get(pid);
              if (existing === undefined || existing.startedAt <= row.startedAt) {
                cachedLaunches.set(pid, {
                  startedAt: row.startedAt,
                  comm: row.comm,
                  launch,
                });
              }
            }
          }
          return result;
        }),
      );
    });
  };

  const signal = (pids: ReadonlyArray<number>, name: NodeJS.Signals) => {
    for (const pid of pids) {
      try {
        process.kill(pid, name);
      } catch {}
    }
  };

  const listProcesses = runner
    .run({
      command: "/bin/ps",
      args: ["-x", "-o", "pid=,ppid=,pgid=,lstart=,comm="],
      env: { LC_ALL: "C", TZ: "UTC0" },
      timeout: "5 seconds",
    })
    .pipe(
      Effect.map((listed) => (listed.code === 0 ? parseMacProcessTable(listed.stdout) : undefined)),
      Effect.orElseSucceed(() => undefined),
    );

  const listProcessesAndPrune = listProcesses.pipe(
    Effect.tap((table) =>
      table === undefined ? Effect.void : Effect.sync(() => pruneCachedLaunches(table)),
    ),
  );

  // Two-slot linearizable waiting-batch single-flight across concurrent `hasJobs` probes:
  // callers share a `ps` read only if it has not started yet, and clearing `waitingTable` inside
  // `tableReadLock` before `ps` runs ensures late callers see a post-arrival snapshot.
  const readCoalescedProcessTable: Effect.Effect<MacPsTable | undefined> = Effect.suspend(() =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const existing = waitingTable;
        if (existing !== null) {
          const joined = yield* restore(Deferred.await(existing));
          if (Option.isSome(joined)) return joined.value;
          return yield* restore(readCoalescedProcessTable);
        }
        const flight = Deferred.makeUnsafe<Option.Option<MacPsTable | undefined>>();
        waitingTable = flight;
        const exit = yield* Effect.exit(
          restore(
            Effect.yieldNow.pipe(
              Effect.andThen(
                tableReadLock.withPermits(1)(
                  Effect.sync(() => {
                    if (waitingTable === flight) waitingTable = null;
                  }).pipe(Effect.andThen(listProcessesAndPrune)),
                ),
              ),
            ),
          ),
        );
        if (waitingTable === flight) {
          waitingTable = null;
        }
        if (Exit.isSuccess(exit)) {
          yield* Deferred.succeed(flight, Option.some(exit.value));
          return exit.value;
        }
        if (Cause.hasInterruptsOnly(exit.cause)) {
          yield* Deferred.succeed(flight, Option.none());
        } else {
          yield* Deferred.failCause(flight, exit.cause);
        }
        return yield* Effect.failCause(exit.cause);
      }),
    ),
  );

  const selectLaunchedJobs = (
    table: MacProcessTable,
    candidates: ReadonlyArray<number>,
    launches: ReadonlyMap<number, MacProcessEnvironment.MacProcessLaunch>,
    matchesUnit: (unit: string) => boolean,
    stopAt: ReadonlySet<number> = EMPTY_PID_SET,
  ) => {
    const marked = candidates.filter((pid) => {
      const unit = launches.get(pid)?.value;
      return unit !== undefined && matchesUnit(unit);
    });
    if (marked.length === 0) return [];
    const executables = new Map<number, string>();
    const detachedJobs = new Set<number>();
    for (const [pid, launch] of launches) {
      executables.set(pid, launch.executable);
      if (launch.detachedJob) detachedJobs.add(pid);
    }
    return selectMacJobs(table, marked, executables, detachedJobs, stopAt);
  };

  const reap = Effect.fn("agentScope.reapMacJobs")(function* (
    units: ReadonlyMap<string, number>,
    grace = true,
  ) {
    if (units.size === 0) return;
    const table = yield* tableReadLock.withPermits(1)(listProcessesAndPrune);
    if (table === undefined) return;
    // `lstart` has whole seconds.
    const since = Math.min(...units.values()) - 1000;
    const candidates = macTreesStartedSince(table, since, new Set([process.pid]));
    // Always read `KERN_PROCARGS2` fresh before signaling: `execve()` can replace envp in place.
    const launches = yield* readLaunches(candidates);
    const jobs = selectLaunchedJobs(table, candidates, launches, (value) => units.has(value));
    if (jobs.length === 0) return;

    yield* Effect.logInfo("Stopping processes an agent left running", {
      units: [...units.keys()],
      pids: jobs,
    });
    signal(jobs, "SIGTERM");
    if (!grace) return;
    yield* Effect.sleep(MAC_TERMINATE_GRACE);
    // A pid may be another process by now: only one that started before the pass is the same.
    const remaining = yield* tableReadLock.withPermits(1)(listProcessesAndPrune);
    signal(
      jobs.filter((pid) => remaining?.get(pid)?.startedAt === table.get(pid)?.startedAt),
      "SIGKILL",
    );
  });

  const takeEnded = () => {
    passScheduled = false;
    const units = new Map(ended);
    ended.clear();
    return units;
  };
  // Agents the server closes while it shuts down have no later pass. Shutdown does not wait
  // for their jobs to end.
  yield* Effect.addFinalizer(() => reap(takeEnded(), false));

  return {
    ...AgentScope.defaultValue(),
    processes: {
      roots,
      register(pid, agent, threadId) {
        const entry = { agent, threadId, registeredAt: clock.currentTimeMillisUnsafe() };
        roots.set(pid, entry);
        return () => {
          if (roots.get(pid) === entry) roots.delete(pid);
        };
      },
    },
    wrap: ({ command, args, name, env }) =>
      Effect.sync(() => {
        // Only the ACP runtime launches with `env`; nothing else would carry the marker.
        if (name !== "acp") return { command, args };
        const unit = `t3code-${name}-${NodeCrypto.randomUUID()}.launch`;
        launched.set(unit, clock.currentTimeMillisUnsafe());
        const launchEnv: Record<string, string> = { [MAC_UNIT_VARIABLE]: unit };
        // Clear any inherited opt-out so unmarked agent leaks stay reaped unless a child opts out.
        if (
          hostEnvironment[AGENT_DETACHED_JOB_ENV] === "1" ||
          env?.[AGENT_DETACHED_JOB_ENV] === "1"
        ) {
          launchEnv[AGENT_DETACHED_JOB_ENV] = "";
        }
        return { command, args, unit, env: launchEnv };
      }),
    hold: (unit, pid) =>
      Effect.sync(() => {
        if (launched.has(unit)) unitPids.set(unit, pid);
      }),
    hasJobs: Effect.fn("AgentScope.hasJobs")(function* (unit) {
      const launchedAt = launched.get(unit);
      if (launchedAt === undefined) return false;
      const table = yield* readCoalescedProcessTable;
      // A failed process-table read cannot confirm that detached jobs have exited.
      if (table === undefined) return true;
      if (!launched.has(unit)) return false;
      const since = launchedAt - 1000;
      const unitPid = unitPids.get(unit);
      const excluded = new Set<number>(
        unitPid === undefined ? [process.pid] : [process.pid, unitPid],
      );
      const launchdCandidates = macTreesStartedSince(table, since, excluded);
      const agentDescendants =
        unitPid === undefined
          ? { candidates: [], helperPids: EMPTY_PID_SET }
          : macAgentDescendantJobs(table, unitPid);
      const candidates =
        agentDescendants.candidates.length === 0
          ? launchdCandidates
          : [...new Set([...launchdCandidates, ...agentDescendants.candidates])];
      if (candidates.length === 0) return false;
      const launches = yield* readCachedLaunches(table, candidates);
      const stopAt =
        unitPid === undefined
          ? EMPTY_PID_SET
          : new Set<number>([process.pid, unitPid, ...agentDescendants.helperPids]);
      return (
        selectLaunchedJobs(table, candidates, launches, (value) => value === unit, stopAt).length >
        0
      );
    }),
    // Returns at once: closing a session never waits for the process table.
    stop: Effect.fn("AgentScope.stop")(function* (unit) {
      const launchedAt = launched.get(unit);
      if (launchedAt === undefined) return;
      launched.delete(unit);
      unitPids.delete(unit);
      ended.set(unit, launchedAt);
      if (passScheduled) return;
      passScheduled = true;
      yield* Effect.sleep(MAC_REAP_DELAY).pipe(
        Effect.andThen(Effect.uninterruptible(Effect.suspend(() => reap(takeEnded())))),
        Effect.forkIn(layerScope),
      );
    }),
  } satisfies AgentScopeShape;
});

export const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  if (platform === "win32") return makeWindows();
  if (platform === "darwin") return yield* makeMac;
  if (platform !== "linux") return AgentScope.defaultValue();

  const runner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostEnvironment = yield* HostProcess.Environment;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const { hasOtherLiveOwner } = yield* ProviderProcesses.ProviderProcesses;
  const totalMemoryBytes = yield* HostProcess.TotalMemoryBytes;
  const ownedSlice = ownedAgentSlice(stateDir);
  const layerScope = yield* Effect.scope;

  const resolve = (command: string, env: NodeJS.ProcessEnv) =>
    resolveCommandPath(command, { env }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
    );

  // systemd-run does not search the caller's cwd, so anchor a relative path to it. Keep ".."
  // as spelled: collapsing it would skip a symlinked parent directory.
  const anchor = (resolved: string) =>
    path.isAbsolute(resolved) ? resolved : `${process.cwd()}${path.sep}${resolved}`;

  // Termux and similar hosts have no /bin/sh, only an `sh` on PATH. Launcher
  // scripts put it in a shebang, which needs an absolute path.
  const shell = (yield* fileSystem.exists("/bin/sh").pipe(Effect.orElseSucceed(() => false)))
    ? "/bin/sh"
    : anchor((yield* resolve("sh", hostEnvironment)) ?? "/bin/sh");

  const run = (command: string, args: ReadonlyArray<string>) =>
    runner.run({ command, args, timeout: "5 seconds" }).pipe(Effect.option);

  const readCgroupFile = (controlGroup: string, file: string) =>
    fileSystem
      .readFileString(path.join("/sys/fs/cgroup", controlGroup, file))
      .pipe(Effect.orElseSucceed(() => ""));

  // Old agents keep their scopes when the server is killed, and the restarted
  // server resumes their sessions. Stop them first, so two copies of one
  // session never work in the same worktree.
  const stopLeftoverAgents = Effect.fn("agentScope.stopLeftoverAgents")(function* (
    systemctl: string,
  ) {
    if (hasOtherLiveOwner) return;
    const shown = yield* run(systemctl, [
      "--user",
      "show",
      ownedSlice,
      "--property=ActiveState,ControlGroup",
    ]);
    if (shown._tag === "None") return;
    const values = parseKeyValues(shown.value.stdout);
    if (values.get("ActiveState") !== "active") return;
    const controlGroup = values.get("ControlGroup") ?? "";
    const events = controlGroup ? yield* readCgroupFile(controlGroup, "cgroup.events") : "";
    if (parseCgroupCounter(events, "populated") === 0) return;
    yield* Effect.logWarning("Stopping agents left by a previous server", { slice: ownedSlice });
    const stopped = yield* runner
      .run({ command: systemctl, args: ["--user", "stop", ownedSlice], timeout: "30 seconds" })
      .pipe(Effect.option);
    if (stopped._tag === "None" || stopped.value.code !== 0) {
      yield* Effect.logWarning("Could not stop agents left by a previous server", {
        slice: ownedSlice,
        stderr: stopped._tag === "Some" ? stopped.value.stderr.trim() : undefined,
      });
    }
  });

  const findSystemd = Effect.fn("agentScope.findSystemd")(function* () {
    const runtimeDir = hostEnvironment.XDG_RUNTIME_DIR;
    if (runtimeDir === undefined || runtimeDir.length === 0) {
      yield* Effect.logInfo("Agent scopes are off: XDG_RUNTIME_DIR is not set");
      return undefined;
    }
    const systemdRun = yield* resolve("systemd-run", hostEnvironment);
    const systemctl = yield* resolve("systemctl", hostEnvironment);
    if (systemdRun === null || systemctl === null) {
      yield* Effect.logInfo("Agent scopes are off: systemd-run or systemctl not found");
      return undefined;
    }
    return { systemdRun, systemctl, runtimeDir };
  });

  const setUpScopes = Effect.fn("agentScope.setUpScopes")(function* ({
    systemdRun,
    systemctl,
    runtimeDir,
  }: {
    readonly systemdRun: string;
    readonly systemctl: string;
    readonly runtimeDir: string;
  }) {
    const probe = (options: ReadonlyArray<string>) =>
      run(systemdRun, [
        "--user",
        "--scope",
        "--quiet",
        "--collect",
        `--slice=${AGENT_SLICE}`,
        ...options,
        "--",
        "true",
      ]).pipe(Effect.map((result) => result._tag === "Some" && result.value.code === 0));
    // Scopes take OOMPolicy from systemd 253; older managers still get scopes.
    const supportsOomPolicy = yield* probe([...SCOPE_OPTIONS, "--property=OOMPolicy=stop"]);
    if (!supportsOomPolicy && !(yield* probe(SCOPE_OPTIONS))) {
      yield* Effect.logInfo("Agent scopes are off: no systemd user manager");
      return undefined;
    }
    const setProperties = Effect.fn("agentScope.setProperties")(function* (
      slice: string,
      properties: ReadonlyArray<string>,
    ) {
      const result = yield* run(systemctl, [
        "--user",
        "set-property",
        "--runtime",
        slice,
        ...properties,
      ]);
      if (result._tag === "Some" && result.value.code === 0) return true;
      yield* Effect.logWarning("Could not set resource limits on an agents slice", {
        slice,
        properties,
        stderr: result._tag === "Some" ? result.value.stderr.trim() : undefined,
      });
      return false;
    });
    // VMs and containers can resize RAM live, so each launch re-checks the total
    // the limits came from. A failed update is retried by the next launch.
    // An unreadable meminfo keeps the throttle, as before swap was checked.
    const readHasSwap = fileSystem.readFileString("/proc/meminfo").pipe(
      Effect.map((text) => /^SwapTotal:\s*0 kB$/m.exec(text) === null),
      Effect.orElseSucceed(() => true),
    );
    let appliedTotal: number | undefined;
    let appliedHasSwap: boolean | undefined;
    const memoryLimitsLock = yield* Semaphore.make(1);
    const applyMemoryLimits = memoryLimitsLock.withPermits(1)(
      Effect.gen(function* () {
        const total = totalMemoryBytes();
        const hasSwap = yield* readHasSwap;
        if (total === appliedTotal && hasSwap === appliedHasSwap) return;
        const limits = agentSliceMemoryLimits(total, hasSwap);
        const applied = yield* setProperties(AGENT_SLICE, [
          `MemoryHigh=${limits.high}`,
          `MemoryMax=${limits.max}`,
        ]);
        if (!applied) return;
        if (appliedTotal !== undefined) {
          yield* Effect.logInfo("Agent memory limits follow a memory change", {
            slice: AGENT_SLICE,
            previousTotal: appliedTotal,
            total,
            ...limits,
          });
        }
        appliedTotal = total;
        appliedHasSwap = hasSwap;
      }),
    );
    yield* Effect.all(
      [applyMemoryLimits, setProperties(AGENTS_PARENT_SLICE, AGENTS_PARENT_PROPERTIES)],
      { concurrency: 2, discard: true },
    );
    yield* Effect.logInfo("Agent scopes are on", {
      slice: AGENT_SLICE,
      ...agentSliceMemoryLimits(totalMemoryBytes(), yield* readHasSwap),
      oomPolicy: supportsOomPolicy,
    });
    return {
      systemdRun,
      systemctl,
      runtimeDir,
      supportsOomPolicy,
      applyMemoryLimits,
    };
  });

  const found = yield* findSystemd();
  // Layer acquisition is the startup barrier: recovery must not terminalize or
  // continue old runs while a previous server's providers can still execute.
  if (found !== undefined) yield* stopLeftoverAgents(found.systemctl);
  // Only launches and readings need the rest, so they wait for it instead of startup.
  // The layer owns the fiber: an interrupted waiter leaves it running for the others.
  const systemd =
    found === undefined
      ? Effect.undefined
      : Fiber.join(yield* setUpScopes(found).pipe(Effect.forkIn(layerScope)));

  // By unit, not by slice: another server sharing this home has its agents in the slice too.
  const launchedUnits = new Set<string>();
  const stopLaunchedAgents = Effect.fn("agentScope.stopLaunchedAgents")(function* (
    systemctl: string,
  ) {
    if (launchedUnits.size === 0) return;
    const units = [...launchedUnits];
    const stopped = yield* runner
      .run({
        command: systemctl,
        args: ["--user", "stop", ...units],
        timeout: SHUTDOWN_STOP_GRACE,
      })
      .pipe(Effect.option);
    if (stopped._tag === "Some") return;
    yield* run(systemctl, ["--user", "kill", "--signal=SIGKILL", ...units]);
  });
  if (found !== undefined) {
    // Its own fiber: a finalizer is uninterruptible, so timeouts could not end a wait in it, and
    // making it interruptible would cancel it at once when a signal interrupted the server.
    yield* Effect.addFinalizer(() =>
      stopLaunchedAgents(found.systemctl).pipe(Effect.forkDetach, Effect.flatMap(Fiber.await)),
    );
  }

  // `shared` scopes serve other threads too: tracked only for OOM diagnosis on old systemd.
  interface TrackedScope {
    readonly unit: string;
    readonly shared: boolean;
    oomKilled: boolean;
    /** The agent itself, as opposed to its tools and the holder. */
    pid?: number;
    /** Kills counted while the agent was still alive, so a tool's. */
    toolOomKills: number;
    forceKilled: boolean;
    /** stop() has decided whether the agent's exit was an OOM kill. */
    diagnosed: boolean;
  }
  const scopeByThread = new Map<string, TrackedScope>();
  const findByUnit = (unit: string) =>
    [...scopeByThread].find(([, tracked]) => tracked.unit === unit);

  const readScope = Effect.fn("agentScope.readScope")(function* (systemctl: string, unit: string) {
    const shown = yield* run(systemctl, [
      "--user",
      "show",
      unit,
      "--property=LoadState,ActiveState,Result,OOMPolicy,ControlGroup",
    ]);
    if (shown._tag === "None" || shown.value.code !== 0) return undefined;
    const values = parseKeyValues(shown.value.stdout);
    const controlGroup = values.get("ControlGroup") ?? "";
    const memoryEvents = controlGroup ? yield* readCgroupFile(controlGroup, "memory.events") : "";
    const cgroupEvents = controlGroup ? yield* readCgroupFile(controlGroup, "cgroup.events") : "";
    const populated = parseCgroupCounter(cgroupEvents, "populated");
    return {
      loadState: values.get("LoadState") ?? "",
      activeState: values.get("ActiveState") ?? "",
      result: values.get("Result") ?? "",
      oomPolicy: values.get("OOMPolicy") ?? "",
      oomKills: parseCgroupCounter(memoryEvents, "oom_kill"),
      populated: populated === undefined ? undefined : populated === 1,
      controlGroup,
    } satisfies ScopeState;
  });

  const clearFailed = Effect.fn("agentScope.clearFailed")(function* (
    systemctl: string,
    unit: string,
  ) {
    for (let attempt = 0; attempt < CLEAR_FAILED_ATTEMPTS; attempt++) {
      const state = yield* readScope(systemctl, unit);
      if (state === undefined) return;
      if (state.activeState === "failed") {
        yield* run(systemctl, ["--user", "reset-failed", unit]);
        return;
      }
      if (state.activeState !== "deactivating") return;
      yield* Effect.sleep(CLEAR_FAILED_INTERVAL);
    }
  });

  const forget = (systemctl: string, unit: string) =>
    clearFailed(systemctl, unit).pipe(Effect.forkIn(layerScope), Effect.asVoid);

  const evictOldest = Effect.fn("agentScope.evictOldest")(function* (systemctl: string) {
    const oldest = scopeByThread.entries().next();
    if (oldest.done === true) return;
    const [threadId, tracked] = oldest.value;
    const state = yield* readScope(systemctl, tracked.unit);
    if (scopeByThread.get(threadId) !== tracked) return;
    scopeByThread.delete(threadId);
    const status = state === undefined ? "running" : classifyScope(state);
    if (status === "running" || status === "stopping") {
      scopeByThread.set(threadId, tracked);
      return;
    }
    yield* forget(systemctl, tracked.unit);
  });

  const track = Effect.fn("agentScope.track")(function* (
    systemctl: string,
    threadId: string,
    unit: string | undefined,
    shared = false,
  ) {
    const previous = scopeByThread.get(threadId);
    scopeByThread.delete(threadId);
    if (unit !== undefined) {
      scopeByThread.set(threadId, {
        unit,
        shared,
        oomKilled: false,
        toolOomKills: 0,
        forceKilled: false,
        diagnosed: false,
      });
    }
    if (previous !== undefined) yield* forget(systemctl, previous.unit);
    if (scopeByThread.size > MAX_TRACKED_THREADS) yield* evictOldest(systemctl);
  });

  /**
   * systemd-oomd kills a whole scope, and a continuing one then unloads as after anyone's
   * SIGKILL. Only the journal tells them apart, once the last process has exited.
   */
  const oomdKilled = Effect.fn("agentScope.oomdKilled")(function* (unit: string) {
    for (let attempt = 0; attempt < STOPPING_POLL_ATTEMPTS; attempt++) {
      const logged = yield* run("journalctl", [
        "--user",
        `--user-unit=${unit}`,
        "--quiet",
        "--output=cat",
        "--lines=1",
        `MESSAGE_ID=${OOMD_KILL_MESSAGE_ID}`,
      ]);
      if (logged._tag === "None" || logged.value.code !== 0) return false;
      if (logged.value.stdout.trim().length > 0) return true;
      yield* Effect.sleep(STOPPING_POLL_INTERVAL);
    }
    return false;
  });

  /** Whether a continuing scope's agent still runs; undefined when that cannot be told. */
  const agentAlive = Effect.fn("agentScope.agentAlive")(function* (
    tracked: TrackedScope,
    state: ScopeState,
  ) {
    if (state.oomPolicy !== "continue" || tracked.pid === undefined) return undefined;
    const procs = yield* readCgroupFile(state.controlGroup, "cgroup.procs");
    const alive = procs.split("\n").includes(String(tracked.pid));
    if (alive) tracked.toolOomKills = state.oomKills ?? tracked.toolOomKills;
    return alive;
  });

  const markOomKilled = (threadId: string, tracked: TrackedScope) => {
    tracked.oomKilled = true;
    return Effect.logWarning("Agent scope was killed: out of memory", {
      threadId,
      unit: tracked.unit,
    });
  };

  const oomKilled: AgentScopeShape["oomKilled"] = Effect.fn("agentScope.oomKilled")(
    function* (threadId) {
      const tracked = scopeByThread.get(threadId);
      if (tracked === undefined) return false;
      if (tracked.oomKilled) return true;
      const scope = yield* systemd;
      if (scope === undefined) return false;
      for (let attempt = 0; attempt < STOPPING_POLL_ATTEMPTS; attempt++) {
        const state = yield* readScope(scope.systemctl, tracked.unit);
        const status = state === undefined ? undefined : classifyScope(state);
        const alive =
          state !== undefined && status === "running"
            ? yield* agentAlive(tracked, state)
            : undefined;
        // stop() may have diagnosed the exit during the reads above.
        if (tracked.oomKilled) return true;
        if (status === undefined) return false;
        // The agent is gone but stop() has yet to see its exit.
        const undiagnosed =
          scope.supportsOomPolicy && !tracked.diagnosed && (alive === false || status === "gone");
        if (status === "running" && !undiagnosed) return false;
        if (undiagnosed || status === "stopping") {
          yield* Effect.sleep(STOPPING_POLL_INTERVAL);
          continue;
        }
        yield* forget(scope.systemctl, tracked.unit);
        if (status === "gone") return false;
        yield* markOomKilled(threadId, tracked);
        return true;
      }
      return false;
    },
  );

  /** Succeeds with false when systemctl failed, so the scope may still be loaded. */
  const stopExited = Effect.fn("agentScope.stopExited")(function* (
    scope: { readonly systemctl: string; readonly supportsOomPolicy: boolean },
    unit: string,
    options: Parameters<AgentScopeShape["stop"]>[1],
  ) {
    const state = yield* readScope(scope.systemctl, unit);
    if (state === undefined) return false;
    const owner = findByUnit(unit);
    if (owner !== undefined && scope.supportsOomPolicy && !owner[1].diagnosed) {
      const [threadId, tracked] = owner;
      if (options?.sigkill === true && !tracked.forceKilled) {
        // memory.events names no victim: a kill counted since the agent was last seen
        // alive is taken for the agent's own.
        const kernelKilled =
          (yield* agentAlive(tracked, state)) === false &&
          (state.oomKills ?? 0) > tracked.toolOomKills;
        if (kernelKilled || (yield* oomdKilled(unit))) yield* markOomKilled(threadId, tracked);
      }
      tracked.diagnosed = true;
    }
    if (
      state.loadState !== "loaded" ||
      state.activeState !== "active" ||
      state.result === "oom-kill" ||
      state.populated === false
    )
      return true;
    // The kernel counts OOM kills before signaling the victim. Let OOMPolicy
    // record the result before a manual stop can overwrite it; an unreadable
    // counter cannot rule out that race. Older managers need us to stop it, and
    // a continuing scope records no OOM result: a tool's past kill stays counted.
    if (
      scope.supportsOomPolicy &&
      state.oomPolicy !== "continue" &&
      (state.oomKills === undefined || state.oomKills > 0)
    )
      return true;
    if (options?.stopDelay !== undefined) yield* Effect.sleep(options.stopDelay);
    const stopped = yield* run(scope.systemctl, ["--user", "stop", "--no-block", unit]);
    // systemctl exits 5 for a unit that has unloaded since the read above.
    return stopped._tag === "Some" && (stopped.value.code === 0 || stopped.value.code === 5);
  });

  const stop: AgentScopeShape["stop"] = Effect.fn("AgentScope.stop")(function* (unit, options) {
    if (!unit.startsWith("t3code-") || !unit.endsWith(".scope")) return;
    const scope = yield* systemd;
    if (scope === undefined) return;
    const forgetLaunched = Effect.sync(() => launchedUnits.delete(unit)).pipe(
      Effect.delay(STOPPED_UNIT_RETENTION),
      Effect.forkIn(layerScope),
    );
    if (yield* stopExited(scope, unit, options)) {
      yield* forgetLaunched;
      return;
    }
    yield* Effect.logWarning("Could not stop an exited agent's scope; retrying", { unit });
    // Nothing else ends the holder before the next server start.
    yield* Effect.gen(function* () {
      for (let attempt = 0; attempt < STOP_RETRY_ATTEMPTS; attempt++) {
        yield* Effect.sleep(STOP_RETRY_INTERVAL);
        if (yield* stopExited(scope, unit, options)) {
          yield* forgetLaunched;
          return;
        }
      }
      yield* Effect.logWarning("Gave up stopping an exited agent's scope", { unit });
    }).pipe(Effect.forkIn(layerScope));
  });

  const kill: AgentScopeShape["kill"] = Effect.fn("AgentScope.kill")(function* (threadId) {
    const tracked = scopeByThread.get(threadId);
    if (tracked === undefined || tracked.shared) return false;
    const scope = yield* systemd;
    if (scope === undefined) return false;
    const shown = yield* run(scope.systemctl, [
      "--user",
      "show",
      tracked.unit,
      "--property=ActiveState,ControlGroup",
    ]);
    if (shown._tag === "None" || shown.value.code !== 0) return false;
    const values = parseKeyValues(shown.value.stdout);
    if (values.get("ActiveState") !== "active") return false;
    tracked.forceKilled = true;
    const controlGroup = values.get("ControlGroup") ?? "";
    // cgroup.kill (Linux 5.14+) kills the whole tree at once; systemd's kill is the fallback.
    const killedByCgroup =
      controlGroup.length > 0 &&
      (yield* fileSystem
        .writeFileString(path.join("/sys/fs/cgroup", controlGroup, "cgroup.kill"), "1")
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ));
    if (killedByCgroup) return true;
    const killed = yield* run(scope.systemctl, [
      "--user",
      "kill",
      "--signal=SIGKILL",
      tracked.unit,
    ]);
    return killed._tag === "Some" && killed.value.code === 0;
  });

  let sliceControlGroup: string | undefined;
  const controlGroups: AgentScopeShape["controlGroups"] = Effect.gen(function* () {
    const scope = yield* systemd;
    if (scope === undefined) return undefined;
    if (sliceControlGroup === undefined) {
      const shown = yield* run(scope.systemctl, [
        "--user",
        "show",
        AGENT_SLICE,
        "--property=ControlGroup",
      ]);
      const controlGroup =
        shown._tag === "Some" ? parseKeyValues(shown.value.stdout).get("ControlGroup") : undefined;
      // Empty until the first agent starts the slice.
      if (controlGroup === undefined || controlGroup.length === 0) return undefined;
      sliceControlGroup = controlGroup;
    }
    const ownedControlGroup = path.join(sliceControlGroup, ownedSlice);
    const entries = yield* fileSystem
      .readDirectory(path.join("/sys/fs/cgroup", ownedControlGroup))
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const threadByUnit = new Map(
      [...scopeByThread].flatMap(([threadId, tracked]) =>
        tracked.shared ? [] : [[tracked.unit, threadId] as const],
      ),
    );
    return {
      slice: sliceControlGroup,
      scopes: entries.flatMap((unit) => {
        const agent = /^t3code-(.+)-[0-9a-f]{8}\.scope$/.exec(unit)?.[1];
        return agent === undefined
          ? []
          : [{ path: path.join(ownedControlGroup, unit), threadId: threadByUnit.get(unit), agent }];
      }),
    } satisfies AgentControlGroups;
  });

  const clear: AgentScopeShape["clear"] = Effect.fn("agentScope.clear")(function* (threadId) {
    if (!scopeByThread.has(threadId)) return;
    const scope = yield* systemd;
    if (scope !== undefined) yield* track(scope.systemctl, threadId, undefined);
  });

  return {
    wrap: Effect.fn("AgentScope.wrap")(function* ({
      command,
      args,
      name,
      threadId,
      env,
      survivesRestart,
      shared,
    }) {
      const resolved = yield* resolve(command, env ?? hostEnvironment);
      if (resolved === null) return { command, args };
      const scope = yield* systemd;
      if (scope === undefined) return agentScopeCommand({ command: resolved, args, shell });
      yield* scope.applyMemoryLimits;
      const unit = unitName(name, "scope");
      if (survivesRestart !== true) launchedUnits.add(unit);
      // An agent outlives a tool's OOM kill. Terminals and preview browsers have no agent to spare.
      const continuing = scope.supportsOomPolicy && (shared === true || threadId !== undefined);
      // A continuing shared scope cannot attribute a tool's OOM to one thread.
      // Clear the launch thread's previous scope instead.
      const owned = threadId !== undefined && !(continuing && shared === true);
      if (threadId !== undefined)
        yield* track(scope.systemctl, threadId, owned ? unit : undefined, shared === true);
      const systemdScope: AgentSystemdScope = {
        systemdRun: scope.systemdRun,
        runtimeDir: scope.runtimeDir,
        slice: survivesRestart === true ? AGENT_SLICE : ownedSlice,
        unit,
        // Without an owning thread nothing reads the result, so let systemd
        // unload the unit even when it fails.
        options: [
          ...SCOPE_OPTIONS,
          ...(scope.supportsOomPolicy
            ? [`--property=OOMPolicy=${continuing ? "continue" : "stop"}`]
            : []),
          ...(owned ? [] : ["--collect"]),
        ],
      };
      return {
        ...agentScopeCommand({
          ...(owned && continuing
            ? { command: shell, args: ["-c", HOLD_SCRIPT, "t3-agent", anchor(resolved), ...args] }
            : { command: anchor(resolved), args }),
          scope: systemdScope,
          shell,
        }),
        unit,
      };
    }),
    oomKilled,
    stop,
    hold: (unit, pid) =>
      Effect.sync(() => {
        const owner = findByUnit(unit);
        if (owner !== undefined) owner[1].pid = pid;
      }),
    kill,
    controlGroups,
    clear,
  } satisfies AgentScopeShape;
});

export const layer = Layer.effect(AgentScope, make).pipe(
  Layer.provide(ProcessRunner.layer),
  Layer.provideMerge(ProviderProcesses.layer),
);
