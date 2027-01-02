// oxlint-disable effecttsgo/node-builtin-import -- fake systemd binaries live in a temp dir.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it, vi } from "@effect/vitest";
import {
  AGENT_DETACHED_JOB_ENV,
  AGENT_DETACHED_JOB_OPT_OUT,
  AgentScope,
} from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import { makeCodexAppServerSpawnCommand } from "../orchestration-v2/Adapters/CodexAdapter.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProviderProcesses from "./providerProcesses.ts";
import {
  isMacApp,
  macTreesStartedSince,
  make,
  ownedAgentSlice,
  selectMacJobs,
} from "./agentScope.ts";
import * as MacProcessEnvironment from "./macProcessEnvironment.ts";

const GiB = 1024 ** 3;

interface FakeUnit {
  activeState: string;
  result: string;
  oomPolicy?: string;
  controlGroup?: string;
}

const withFakeSystemd = <A, E>(
  body: (input: {
    readonly scope: Effect.Success<typeof make>;
    readonly units: Map<string, FakeUnit>;
    readonly calls: ReadonlyArray<ReadonlyArray<string>>;
    /** The calls that have exited. */
    readonly completed: ReadonlyArray<ReadonlyArray<string>>;
    readonly failingVerbs: Set<string>;
    /** Verbs systemctl is still waiting on when its timeout ends. */
    readonly timingOutVerbs: Set<string>;
    /** Units the journal records as killed by systemd-oomd. */
    readonly oomdKills: Set<string>;
    readonly stateDir: string;
    readonly cgroupRoot: string;
    readonly memory: { total: number; swapKb: number };
  }) => Effect.Effect<A, E>,
  // A user manager older than systemd 253 rejects OOMPolicy on scopes.
  {
    oomPolicy = true,
    leftovers = false,
    liveOwner = false,
    slow = false,
  }: {
    readonly oomPolicy?: boolean;
    readonly leftovers?: boolean;
    readonly liveOwner?: boolean;
    /** Every systemd call takes a second on the test clock, which runs alongside `body`. */
    readonly slow?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const bin = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-agent-scope-"));
    for (const name of ["systemd-run", "systemctl", "agent"]) {
      NodeFS.writeFileSync(NodePath.join(bin, name), "", { mode: 0o755 });
    }
    const cgroupRoot = NodePath.join(bin, "cgroup");
    const units = new Map<string, FakeUnit>();
    const calls: Array<ReadonlyArray<string>> = [];
    const completed: Array<ReadonlyArray<string>> = [];
    const firstCall = yield* Deferred.make<void>();
    const failingVerbs = new Set<string>();
    const timingOutVerbs = new Set<string>();
    let bodyDone = false;
    const oomdKills = new Set<string>();
    const memory = { total: 16 * GiB, swapKb: 2 * 1024 ** 2 };
    const output = (stdout: string, code = 0): ProcessRunner.ProcessRunOutput => ({
      stdout,
      stderr: "",
      code: ChildProcessSpawner.ExitCode(code),
      timedOut: false,
      stdoutTruncated: false,
      stderrTruncated: false,
      stdoutInvalidUtf8: false,
      stderrInvalidUtf8: false,
    });
    const runner = ProcessRunner.ProcessRunner.of({
      run: ({ command, args }) =>
        Effect.gen(function* () {
          calls.push(args);
          if (timingOutVerbs.has(args[1]!)) {
            return yield* new ProcessRunner.ProcessTimeoutError({
              command,
              argumentCount: args.length,
              timeoutMs: 0,
            });
          }
          if (!oomPolicy && args.some((arg) => arg.startsWith("--property=OOMPolicy="))) {
            return output("", 1);
          }
          const [, verb, unit = ""] = args;
          if (failingVerbs.has(verb!)) return output("", 1);
          if (verb?.startsWith("--user-unit=")) {
            return output(oomdKills.has(verb.slice("--user-unit=".length)) ? "killed\n" : "");
          }
          if (verb === "reset-failed") units.delete(unit);
          if (verb !== "show") return output("");
          const state = units.get(unit);
          return output(
            state === undefined
              ? "LoadState=not-found\nActiveState=inactive\nResult=success\n"
              : `LoadState=loaded\nActiveState=${state.activeState}\nResult=${state.result}\n` +
                  `OOMPolicy=${state.oomPolicy ?? ""}\nControlGroup=${state.controlGroup ?? ""}\n`,
          );
        }).pipe(
          Effect.tap(() => Deferred.succeed(firstCall, undefined)),
          Effect.tap(() => (slow && !bodyDone ? Effect.sleep("1 second") : Effect.void)),
          Effect.tap(() => Effect.sync(() => completed.push(args))),
        ),
    });
    const fileSystem = yield* FileSystem.FileSystem;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    if (leftovers) {
      units.set(ownedAgentSlice(stateDir), { activeState: "active", result: "success" });
    }
    const acquire = make.pipe(
      Effect.provideService(ProviderProcesses.ProviderProcesses, { hasOtherLiveOwner: liveOwner }),
      Effect.provideService(ProcessRunner.ProcessRunner, runner),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.TotalMemoryBytes, () => memory.total),
      Effect.provideService(HostProcess.Environment, {
        PATH: bin,
        XDG_RUNTIME_DIR: "/run/user/1",
      }),
      Effect.provideService(FileSystem.FileSystem, {
        ...fileSystem,
        // Synchronous, so TestClock.adjust runs a stop from its sleep to its next one.
        readFileString: (path) =>
          Effect.sync(() => {
            if (path === "/proc/meminfo") {
              return `MemTotal:       16384 kB\nSwapTotal:      ${memory.swapKb} kB\n`;
            }
            const target = path.replace("/sys/fs/cgroup", cgroupRoot);
            return NodeFS.existsSync(target) ? NodeFS.readFileSync(target, "utf8") : "";
          }),
        readDirectory: (path, options) =>
          fileSystem.readDirectory(path.replace("/sys/fs/cgroup", cgroupRoot), options),
        writeFileString: (path, data, options) =>
          fileSystem.writeFileString(path.replace("/sys/fs/cgroup", cgroupRoot), data, options),
      }),
    );
    const running = acquire.pipe(
      Effect.flatMap((scope) =>
        body({
          scope,
          units,
          calls,
          completed,
          failingVerbs,
          timingOutVerbs,
          oomdKills,
          stateDir,
          cgroupRoot,
          memory,
        }),
      ),
      // The layer closes after the test clock has stopped advancing.
      Effect.ensuring(Effect.sync(() => (bodyDone = true))),
      Effect.ensuring(Effect.sync(() => NodeFS.rmSync(bin, { recursive: true, force: true }))),
    );
    if (!slow) return yield* running;
    const fiber = yield* Effect.forkChild(running);
    yield* Deferred.await(firstCall);
    yield* TestClock.adjust("1 minute");
    return yield* Fiber.join(fiber);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-agent-scope-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );

/** Reports an exit no journal record explains, so stop() looks for one until it gives up. */
const stopUnexplained = Effect.fnUntraced(function* (
  scope: Effect.Success<typeof make>,
  unit: string,
) {
  const stopping = yield* Effect.forkChild(scope.stop(unit, { sigkill: true }));
  yield* TestClock.adjust("2 seconds");
  yield* Fiber.join(stopping);
});

const unitOf = (launch: Pick<ChildProcess.StandardCommand, "args">) =>
  launch.args
    .map(String)
    .find((arg) => arg.startsWith("--unit="))
    ?.slice("--unit=".length) ?? "";

const sliceOf = (launch: { readonly args: ReadonlyArray<string> }) =>
  launch.args.find((arg) => arg.startsWith("--slice="))?.slice("--slice=".length) ?? "";

/** An active scope as systemd and the kernel report it, with the agent itself gone. */
const exitedAgent = (
  units: Map<string, FakeUnit>,
  cgroupRoot: string,
  unit: string,
  {
    populated,
    oomKills,
    oomPolicy = "stop",
    procs = [],
  }: {
    readonly populated: boolean;
    readonly oomKills: number | undefined;
    readonly oomPolicy?: string;
    readonly procs?: ReadonlyArray<number>;
  },
) => {
  const controlGroup = `/${unit}`;
  NodeFS.mkdirSync(NodePath.join(cgroupRoot, controlGroup), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(cgroupRoot, controlGroup, "cgroup.events"),
    `populated ${populated ? 1 : 0}\nfrozen 0\n`,
  );
  NodeFS.writeFileSync(
    NodePath.join(cgroupRoot, controlGroup, "cgroup.procs"),
    procs.map((pid) => `${pid}\n`).join(""),
  );
  // An undefined count leaves memory.events unreadable.
  if (oomKills !== undefined) {
    NodeFS.writeFileSync(
      NodePath.join(cgroupRoot, controlGroup, "memory.events"),
      `low 0\nhigh 0\nmax 0\noom ${oomKills}\noom_kill ${oomKills}\noom_group_kill 0\n`,
    );
  }
  units.set(unit, { activeState: "active", result: "success", oomPolicy, controlGroup });
};

const stopsOf = (calls: ReadonlyArray<ReadonlyArray<string>>) =>
  calls.filter(([, verb]) => verb === "stop");
const launchCodex = (
  scope: Effect.Success<typeof make>,
  threadId: string,
  env?: NodeJS.ProcessEnv,
) =>
  makeCodexAppServerSpawnCommand({ command: "agent", args: ["app-server"], threadId, env }).pipe(
    Effect.provideService(AgentScope, scope),
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.map(({ command }) => {
      assert(ChildProcess.isStandardCommand(command));
      return command;
    }),
  );

describe("AgentScope service", () => {
  it.effect("labels a thread from its newest scope until its next session clears it", () =>
    withFakeSystemd(({ scope, units }) =>
      Effect.gen(function* () {
        const first = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        units.set(unitOf(first), { activeState: "failed", result: "oom-kill" });
        const second = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        units.set(unitOf(second), { activeState: "active", result: "success" });
        expect(yield* scope.oomKilled("a")).toBe(false);

        units.set(unitOf(second), { activeState: "failed", result: "oom-kill" });
        expect(yield* scope.oomKilled("a")).toBe(true);
        units.delete(unitOf(second));
        expect(yield* scope.oomKilled("a")).toBe(true);

        yield* scope.clear("a");
        expect(yield* scope.oomKilled("a")).toBe(false);
      }),
    ),
  );

  it.effect(
    "keeps shared Codex scopes running without attributing their OOM to the launch thread",
    () =>
      withFakeSystemd(({ scope, units, calls }) =>
        Effect.gen(function* () {
          const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
          expect(agent.args).toContain("--property=OOMPolicy=continue");
          units.set(unitOf(agent), { activeState: "failed", result: "oom-kill" });
          expect(yield* scope.oomKilled("a")).toBe(true);

          const executable = String(agent.args.at(-1));
          const codex = yield* launchCodex(scope, "a", {
            PATH: NodePath.relative(process.cwd(), NodePath.dirname(executable)),
          });
          // Anchored to the cwd for systemd-run, with its ".." kept; it names the same file.
          const anchored = String(codex.args.at(-2));
          expect(NodePath.isAbsolute(anchored)).toBe(true);
          expect(NodePath.resolve(anchored)).toBe(executable);
          expect(codex.args).toContain("--property=OOMPolicy=continue");
          expect(codex.args).not.toContain("--property=OOMPolicy=stop");
          expect(codex.args).toContain("--property=TimeoutStopSec=10s");
          expect(codex.args).toContain("--collect");
          units.set(unitOf(codex), { activeState: "active", result: "success" });
          expect(yield* scope.oomKilled("a")).toBe(false);
          units.set(unitOf(codex), { activeState: "failed", result: "oom-kill" });
          expect(yield* scope.oomKilled("a")).toBe(false);
          expect(
            calls.filter(([, verb, unit]) => verb === "show" && unit === unitOf(codex)),
          ).toEqual([]);
        }),
      ),
  );

  it.effect("labels a continuing scope only for the agent's own OOM kill", () =>
    withFakeSystemd(({ scope, units, cgroupRoot }) =>
      Effect.gen(function* () {
        const agentPid = 100;
        const launch = Effect.fnUntraced(function* (threadId: string) {
          const unit = unitOf(
            yield* scope.wrap({ command: "agent", args: [], name: "t", threadId }),
          );
          yield* scope.hold(unit, agentPid);
          const observe = (oomKills: number, procs: ReadonlyArray<number>) =>
            exitedAgent(units, cgroupRoot, unit, {
              populated: true,
              oomPolicy: "continue",
              oomKills,
              procs,
            });
          return { unit, observe };
        });

        // A tool's kill was counted while the agent lived; only the next one is the agent's.
        const own = yield* launch("own");
        own.observe(1, [agentPid, 200]);
        expect(yield* scope.oomKilled("own")).toBe(false);
        own.observe(2, [200]);
        yield* scope.stop(own.unit, { sigkill: true });
        expect(yield* scope.oomKilled("own")).toBe(true);

        const tool = yield* launch("tool");
        tool.observe(1, [agentPid, 200]);
        expect(yield* scope.oomKilled("tool")).toBe(false);
        tool.observe(1, [200]);
        yield* stopUnexplained(scope, tool.unit);
        expect(yield* scope.oomKilled("tool")).toBe(false);

        // The same count after an exit that no unexpected SIGKILL caused.
        const exited = yield* launch("exited");
        exited.observe(1, [200]);
        yield* scope.stop(exited.unit, { sigkill: false });
        expect(yield* scope.oomKilled("exited")).toBe(false);

        const forced = yield* launch("forced");
        forced.observe(1, [agentPid, 200]);
        expect(yield* scope.kill("forced")).toBe(true);
        forced.observe(1, [200]);
        yield* scope.stop(forced.unit, { sigkill: true });
        expect(yield* scope.oomKilled("forced")).toBe(false);

        // Someone's kill -9 of the agent, with nothing OOM-killed.
        const single = yield* launch("single");
        single.observe(0, [200]);
        yield* stopUnexplained(scope, single.unit);
        expect(yield* scope.oomKilled("single")).toBe(false);
      }),
    ),
  );

  it.effect("labels a whole-scope kill only when the journal blames systemd-oomd", () =>
    withFakeSystemd(({ scope, oomdKills }) =>
      Effect.gen(function* () {
        // Both units have unloaded as a success by the time the turn fails.
        const killScope = Effect.fnUntraced(function* (threadId: string, byOomd: boolean) {
          const unit = unitOf(
            yield* scope.wrap({ command: "agent", args: [], name: "t", threadId }),
          );
          yield* scope.hold(unit, 100);
          const labeled = yield* Effect.forkChild(scope.oomKilled(threadId));
          const stopping = yield* Effect.forkChild(scope.stop(unit, { sigkill: true }));
          yield* TestClock.adjust("100 millis");
          // The record follows the exit of the scope's last process.
          if (byOomd) oomdKills.add(unit);
          yield* TestClock.adjust("2 seconds");
          yield* Fiber.join(stopping);
          return yield* Fiber.join(labeled);
        });
        expect(yield* killScope("oomd", true)).toBe(true);
        expect(yield* killScope("manual", false)).toBe(false);
      }),
    ),
  );

  it.effect("labels an OOM kill whose exit arrives late, before the delayed stop", () =>
    withFakeSystemd(({ scope, units, calls, cgroupRoot }) =>
      Effect.gen(function* () {
        const unit = unitOf(
          yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" }),
        );
        yield* scope.hold(unit, 100);
        exitedAgent(units, cgroupRoot, unit, {
          populated: true,
          oomPolicy: "continue",
          oomKills: 1,
          procs: [200],
        });
        // The turn fails on the closed pipe before the exit reaches stop().
        const labeled = yield* Effect.forkChild(scope.oomKilled("a"));
        yield* TestClock.adjust("100 millis");
        yield* Effect.forkChild(scope.stop(unit, { sigkill: true, stopDelay: "2 seconds" }));
        yield* TestClock.adjust("100 millis");
        expect(yield* Fiber.join(labeled)).toBe(true);
        expect(stopsOf(calls)).toEqual([]);
        yield* TestClock.adjust("2 seconds");
        expect(stopsOf(calls)).toEqual([["--user", "stop", "--no-block", unit]]);
      }),
    ),
  );

  it.effect("retries a stop systemctl failed, which would leave the holder running", () =>
    withFakeSystemd(({ scope, units, calls, cgroupRoot, failingVerbs }) =>
      Effect.gen(function* () {
        const unit = unitOf(
          yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" }),
        );
        exitedAgent(units, cgroupRoot, unit, {
          populated: true,
          oomPolicy: "continue",
          oomKills: 0,
          procs: [200],
        });
        failingVerbs.add("show");
        yield* scope.stop(unit);
        // The thread's next session does not end the retries.
        yield* scope.clear("a");
        failingVerbs.delete("show");
        failingVerbs.add("stop");
        yield* TestClock.adjust("5 seconds");
        expect(stopsOf(calls)).toHaveLength(1);
        failingVerbs.delete("stop");
        yield* TestClock.adjust("5 seconds");
        yield* TestClock.adjust("1 minute");
        expect(stopsOf(calls)).toHaveLength(2);
      }),
    ),
  );

  it.effect.each([{ oomPolicy: true }, { oomPolicy: false }])(
    "Force stop kills a thread's own scope but never a shared Codex scope (OOM policy $oomPolicy)",
    ({ oomPolicy }) =>
      withFakeSystemd(
        ({ scope, units, calls, cgroupRoot }) =>
          Effect.gen(function* () {
            const agent = yield* scope.wrap({
              command: "agent",
              args: [],
              name: "t",
              threadId: "a",
            });
            exitedAgent(units, cgroupRoot, unitOf(agent), { populated: true, oomKills: 0 });
            const codex = yield* launchCodex(scope, "b");
            exitedAgent(units, cgroupRoot, unitOf(codex), { populated: true, oomKills: 0 });

            expect(yield* scope.kill("a")).toBe(true);
            expect(
              NodeFS.readFileSync(NodePath.join(cgroupRoot, unitOf(agent), "cgroup.kill"), "utf8"),
            ).toBe("1");
            expect(yield* scope.kill("b")).toBe(false);
            expect(NodeFS.existsSync(NodePath.join(cgroupRoot, unitOf(codex), "cgroup.kill"))).toBe(
              false,
            );
            expect(calls.filter(([, verb]) => verb === "kill")).toEqual([]);
          }),
        { oomPolicy },
      ),
  );

  it.effect("follows a live memory or swap change at the next launch", () =>
    withFakeSystemd(({ scope, calls, failingVerbs, memory }) =>
      Effect.gen(function* () {
        const launch = scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const memoryLimits = () =>
          calls
            .filter(
              ([, verb, , slice]) => verb === "set-property" && slice === "app-t3code-agents.slice",
            )
            .map((args) => args.slice(4));
        yield* launch;
        yield* launch;
        expect(memoryLimits()).toEqual([[`MemoryHigh=${10 * GiB}`, `MemoryMax=${12 * GiB}`]]);

        // A VM balloon or `pct set --memory` grows RAM while the server keeps running.
        memory.total = 22 * GiB;
        failingVerbs.add("set-property");
        yield* launch;
        yield* launch;
        failingVerbs.delete("set-property");
        yield* launch;
        yield* launch;
        const grown = [`MemoryHigh=${16 * GiB}`, `MemoryMax=${18 * GiB}`];
        expect(memoryLimits()).toEqual([
          [`MemoryHigh=${10 * GiB}`, `MemoryMax=${12 * GiB}`],
          grown,
          grown,
          grown,
        ]);

        // Without swap, MemoryHigh only throttles; MemoryMax must OOM-kill the runaway.
        memory.swapKb = 0;
        yield* launch;
        expect(memoryLimits().at(-1)).toEqual(["MemoryHigh=infinity", `MemoryMax=${18 * GiB}`]);
      }),
    ),
  );

  it.effect("stops agents a killed server left before startup completes", () =>
    withFakeSystemd(
      ({ scope, calls, stateDir }) =>
        Effect.gen(function* () {
          expect(stopsOf(calls)).toEqual([["--user", "stop", ownedAgentSlice(stateDir)]]);
          const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
          expect(sliceOf(agent)).toBe(ownedAgentSlice(stateDir));
          expect(agent.args).toContain("--property=TimeoutStopSec=10s");
          const terminal = yield* scope.wrap({
            command: "agent",
            args: [],
            name: "terminal",
            survivesRestart: true,
          });
          expect(sliceOf(terminal)).toBe("app-t3code-agents.slice");
          expect(terminal.args).toContain("--no-ask-password");
          expect(terminal.args).toContain("--property=OOMPolicy=stop");
          expect(stopsOf(calls)).toHaveLength(1);
        }),
      { leftovers: true },
    ),
  );

  it.effect("stops agents still running when the server shuts down cleanly", () =>
    Effect.gen(function* () {
      const { unit, calls } = yield* withFakeSystemd(({ scope, units, calls, cgroupRoot }) =>
        Effect.gen(function* () {
          const unit = unitOf(
            yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" }),
          );
          exitedAgent(units, cgroupRoot, unit, {
            populated: true,
            oomPolicy: "continue",
            oomKills: 0,
            procs: [200],
          });
          return { unit, calls };
        }),
      );
      expect(stopsOf(calls).flat(), "units stopped once the layer has closed").toContain(unit);
    }),
  );

  it.effect("kills agents that ignore the shutdown stop, but not a terminal", () =>
    Effect.gen(function* () {
      const running = yield* Deferred.make<{
        readonly unit: string;
        readonly calls: ReadonlyArray<ReadonlyArray<string>>;
      }>();
      const server = withFakeSystemd(({ scope, calls, timingOutVerbs }) =>
        Effect.gen(function* () {
          const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
          yield* scope.wrap({
            command: "agent",
            args: [],
            name: "terminal",
            survivesRestart: true,
          });
          timingOutVerbs.add("stop");
          yield* Deferred.succeed(running, { unit: unitOf(agent), calls });
          return yield* Effect.never;
        }),
      );
      const fiber = yield* Effect.forkChild(server);
      const { unit, calls } = yield* Deferred.await(running);
      // A quit signal interrupts the server.
      yield* Fiber.interrupt(fiber);
      expect(calls.slice(-2)).toEqual([
        ["--user", "stop", unit],
        ["--user", "kill", "--signal=SIGKILL", unit],
      ]);
    }),
  );

  it.effect("startup waits only for the cleanup of leftover agents", () =>
    withFakeSystemd(
      ({ completed }) =>
        Effect.sync(() =>
          // The state check and the stop. The scope probe and slice limits can finish later.
          expect(completed.length, "systemd calls awaited before startup").toBe(2),
        ),
      { leftovers: true, slow: true },
    ),
  );

  it.effect("first uses share one scope setup, even when another waiter is interrupted", () =>
    withFakeSystemd(
      ({ scope, calls, completed }) =>
        Effect.gen(function* () {
          const setupOf = (from: ReadonlyArray<ReadonlyArray<string>>) =>
            from.filter(([, verb]) => verb === "--scope" || verb === "set-property");
          const interrupted = yield* Effect.forkChild(scope.controlGroups, {
            startImmediately: true,
          });
          const reading = yield* Effect.forkChild(
            scope.controlGroups.pipe(Effect.map(() => setupOf(completed).length)),
            { startImmediately: true },
          );
          const launching = yield* Effect.forkChild(
            scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" }),
            { startImmediately: true },
          );
          yield* Fiber.interrupt(interrupted);

          expect(yield* Fiber.join(reading)).toBe(3);
          expect(unitOf(yield* Fiber.join(launching))).toMatch(/^t3code-t-/);
          expect(setupOf(calls)).toHaveLength(3);
        }),
      { slow: true },
    ),
  );

  it.effect("leaves the slice to another live server sharing this home", () =>
    withFakeSystemd(({ calls }) => Effect.sync(() => expect(stopsOf(calls)).toEqual([])), {
      leftovers: true,
      liveOwner: true,
    }),
  );

  it.effect("stops leftover processes only in an active agent scope", () =>
    withFakeSystemd(({ scope, units, calls, cgroupRoot }) =>
      Effect.gen(function* () {
        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const unit = unitOf(agent);
        expect(agent.unit).toBe(unit);

        yield* scope.stop("session-2.scope");
        expect(calls.some((args) => args.includes("session-2.scope"))).toBe(false);
        yield* scope.stop(unit);
        exitedAgent(units, cgroupRoot, unit, { populated: false, oomKills: 0 });
        yield* scope.stop(unit);
        exitedAgent(units, cgroupRoot, unit, { populated: true, oomKills: 0 });
        units.get(unit)!.activeState = "deactivating";
        yield* scope.stop(unit);
        expect(stopsOf(calls)).toEqual([]);

        units.get(unit)!.activeState = "active";
        yield* scope.stop(unit);
        expect(stopsOf(calls)).toEqual([["--user", "stop", "--no-block", unit]]);
        expect(yield* scope.oomKilled("a")).toBe(false);
      }),
    ),
  );
});

describe("macOS launch marker", () => {
  it.each([
    ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", true],
    ["/Applications/Visual Studio Code.app/Contents/MacOS/Electron", true],
    [
      "/Applications/Xcode.app/Contents/Developer/Library/Frameworks/Python3.framework/Versions/3.9/Resources/Python.app/Contents/MacOS/Python",
      false,
    ],
    [
      "/opt/homebrew/Cellar/python@3.13/3.13.1/Frameworks/Python.framework/Versions/3.13/Resources/Python.app/Contents/MacOS/Python",
      false,
    ],
    ["/Applications/Xcode.app/Contents/Developer/usr/bin/python3", false],
    ["/opt/homebrew/bin/node", false],
  ])("tells an app from a job: %s", (executable, app) => {
    expect(isMacApp(executable)).toBe(app);
  });

  it("stops a job and its children, but not an app a job launched, its helpers, or opted-out detached job subtrees", () => {
    const node = "/opt/homebrew/bin/node";
    const editor = "/Applications/Visual Studio Code.app/Contents/MacOS/Electron";
    const helper =
      "/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper";
    const row = (ppid: number, startedAt = 100) => ({ ppid, startedAt });
    const table = new Map([
      [10, row(1)], // launcher the agent detached, waiting for the editor
      [11, row(10)], // editor
      [12, row(11)], // editor helper, launched without the marker
      [20, row(1)], // detached job
      [21, row(20)], // its `/bin/sleep`, whose environment SIP hides
      [22, row(20)], // opted-out child spawned by an unmarked job
      [23, row(22)], // SIP child of the opted-out child
      [30, row(1, 50)], // the user's shell, older than the agent
      [31, row(30)],
      [40, row(1)], // top-level opted-out detached job (T3CODE_DETACHED_JOB=1)
      [41, row(40)], // child of opted-out job that cleared T3CODE_DETACHED_JOB
      [42, row(40)], // SIP child of opted-out job
    ]);
    const executables = new Map([
      [10, node],
      [11, editor],
      [12, helper],
      [20, node],
      [21, "/bin/sleep"],
      [22, node],
      [23, "/bin/sleep"],
      [40, node],
      [41, node],
      [42, "/bin/sleep"],
    ]);
    expect(macTreesStartedSince(table, 100)).toEqual([10, 11, 12, 20, 21, 22, 23, 40, 41, 42]);
    expect(selectMacJobs(table, [10, 11, 20, 22, 40, 41], executables, new Set([22, 40]))).toEqual([
      10, 20, 21,
    ]);
  });

  it("reads both the scope unit and T3CODE_DETACHED_JOB=1 from the environment, never from arguments", () => {
    const launch = (args: ReadonlyArray<string>, env: ReadonlyArray<string>) => {
      const body = Buffer.from(["/usr/bin/job", "", "", ...args, ...env, ""].join("\0"));
      const output = Buffer.concat([Buffer.alloc(4), body]);
      output.writeInt32LE(args.length, 0);
      return MacProcessEnvironment.parseMacProcessLaunch(output, output.byteLength, "UNIT");
    };
    expect(
      launch(["job", "UNIT=argument", AGENT_DETACHED_JOB_OPT_OUT], ["HOME=/", "UNIT=marked"]),
    ).toEqual({
      executable: "/usr/bin/job",
      value: "marked",
      detachedJob: false,
    });
    expect(
      launch(["job", "UNIT=argument"], ["HOME=/", "UNIT=marked", AGENT_DETACHED_JOB_OPT_OUT]),
    ).toEqual({
      executable: "/usr/bin/job",
      value: "marked",
      detachedJob: true,
    });
    expect(launch(["job"], ["HOME=/", "UNIT=marked", `${AGENT_DETACHED_JOB_ENV}=0`])).toEqual({
      executable: "/usr/bin/job",
      value: "marked",
      detachedJob: false,
    });
    expect(launch(["job", "UNIT=argument"], ["HOME=/"]).value).toBeUndefined();
  });

  const MAC_TEST_EPOCH_MS = Date.parse("2027-01-01T20:00:00.000Z");
  const formatMacLstart = (ms: number) => {
    const seconds = Math.floor((ms - MAC_TEST_EPOCH_MS) / 1000);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `Fri Jan  1 20:${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)} 2027`;
  };

  const encodeMacProcArgs2 = (
    executable: string,
    args: ReadonlyArray<string>,
    env: ReadonlyArray<string>,
  ) => {
    const body = Buffer.from([executable, "", "", ...args, ...env, ""].join("\0"));
    const output = Buffer.concat([Buffer.alloc(4), body]);
    output.writeInt32LE(args.length, 0);
    return output;
  };

  const withFakeMac = <A, E>(
    body: (input: {
      readonly scope: Effect.Success<typeof make>;
      readonly setPsRows: (
        rows: ReadonlyArray<{
          readonly pid: number;
          readonly ppid: number;
          readonly pgid?: number;
          readonly startedAt: number;
          readonly comm?: string;
        }>,
        code?: number,
        extraLines?: ReadonlyArray<string>,
      ) => void;
      readonly setProcArgs: (
        pid: number,
        executable: string,
        env: ReadonlyArray<string>,
        args?: ReadonlyArray<string>,
      ) => void;
      readonly deleteProcArgs: (pid: number) => void;
      readonly setBeforePs: (hook: (() => Effect.Effect<void>) | undefined) => void;
      readonly psCalls: () => number;
      readonly sysctlReads: ReadonlyArray<number>;
      readonly baseTimeMs: number;
    }) => Effect.Effect<A, E>,
    options: { readonly hostEnv?: NodeJS.ProcessEnv } = {},
  ) =>
    Effect.suspend(() => {
      const baseTimeMs = MAC_TEST_EPOCH_MS;
      let psStdout = "";
      let psExitCode = 0;
      let psCallCount = 0;
      let beforePs: (() => Effect.Effect<void>) | undefined;
      const procArgsByPid = new Map<number, Buffer>();
      const sysctlReads: Array<number> = [];

      const setPsRows = (
        rows: ReadonlyArray<{
          readonly pid: number;
          readonly ppid: number;
          readonly pgid?: number;
          readonly startedAt: number;
          readonly comm?: string;
        }>,
        code = 0,
        extraLines: ReadonlyArray<string> = [],
      ) => {
        psExitCode = code;
        psStdout = [
          ...rows.map(
            (row) =>
              `${row.pid} ${row.ppid} ${row.pgid ?? row.pid} ${formatMacLstart(row.startedAt)} ${row.comm ?? "/opt/homebrew/bin/node"}`,
          ),
          ...extraLines,
        ].join("\n");
      };
      const setProcArgs = (
        pid: number,
        executable: string,
        env: ReadonlyArray<string>,
        args: ReadonlyArray<string> = [executable],
      ) => {
        procArgsByPid.set(pid, encodeMacProcArgs2(executable, args, env));
      };
      const deleteProcArgs = (pid: number) => {
        procArgsByPid.delete(pid);
      };
      const setBeforePs = (hook: (() => Effect.Effect<void>) | undefined) => {
        beforePs = hook;
      };

      const runner = ProcessRunner.ProcessRunner.of({
        run: () =>
          Effect.gen(function* () {
            if (beforePs !== undefined) yield* beforePs();
            psCallCount += 1;
            return {
              stdout: psStdout,
              stderr: "",
              code: ChildProcessSpawner.ExitCode(psExitCode),
              timedOut: false,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            };
          }),
      });

      const fakeBinding = {
        DataType: { I32: 1, U32: 2, U8Array: 3, BigInt: 4 },
        load: ({ paramsValue }: { readonly paramsValue: ReadonlyArray<unknown> }) => {
          const mib = paramsValue[0] as Buffer;
          const output = paramsValue[2] as Buffer;
          const size = paramsValue[3] as Buffer;
          const pid = mib.readInt32LE(8);
          sysctlReads.push(pid);
          const encoded = procArgsByPid.get(pid);
          if (encoded === undefined) return -1;
          encoded.copy(output);
          size.writeBigUInt64LE(BigInt(encoded.byteLength));
          return 0;
        },
      } as unknown as NonNullable<(typeof MacProcessEnvironment.NativeBinding)["Service"]>;

      return Effect.gen(function* () {
        yield* TestClock.setTime(baseTimeMs);
        const scope = yield* make.pipe(
          Effect.provideService(ProviderProcesses.ProviderProcesses, { hasOtherLiveOwner: false }),
          Effect.provideService(ProcessRunner.ProcessRunner, runner),
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provideService(HostProcess.TotalMemoryBytes, () => 16 * GiB),
          Effect.provideService(HostProcess.Environment, options.hostEnv ?? {}),
        );
        return yield* body({
          scope,
          setPsRows,
          setProcArgs,
          deleteProcArgs,
          setBeforePs,
          psCalls: () => psCallCount,
          sysctlReads,
          baseTimeMs,
        });
      }).pipe(
        Effect.scoped,
        Effect.provideService(MacProcessEnvironment.NativeBinding, fakeBinding),
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-agent-scope-mac-" }).pipe(
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      );
    });

  it.effect(
    "coalesces concurrent hasJobs probes, caches launches by (pid, startedAt), honors T3CODE_DETACHED_JOB=1, and releases once jobs exit",
    () =>
      withFakeMac(
        ({ scope, setPsRows, setProcArgs, psCalls, sysctlReads, baseTimeMs }) =>
          Effect.gen(function* () {
            const l1 = yield* scope.wrap({ command: "agy", args: ["acp"], name: "acp" });
            const l2 = yield* scope.wrap({ command: "agy", args: ["acp"], name: "acp" });
            const l3 = yield* scope.wrap({ command: "agy", args: ["acp"], name: "acp" });
            assert(l1.unit !== undefined && l2.unit !== undefined && l3.unit !== undefined);
            // Host opt-out must never leak into spawned ACP agents.
            expect(l1.env?.[AGENT_DETACHED_JOB_ENV]).toBe("");
            yield* scope.hold(l1.unit, 4001);
            yield* scope.hold(l2.unit, 4002);
            yield* scope.hold(l3.unit, 4003);

            const jobStart = baseTimeMs + 5_000;
            setPsRows([
              // Server + live agent processes launched in the same second must never count as jobs.
              { pid: process.pid, ppid: 1, startedAt: baseTimeMs },
              { pid: 4001, ppid: process.pid, startedAt: baseTimeMs },
              { pid: 4002, ppid: 1, startedAt: baseTimeMs },
              { pid: 4003, ppid: process.pid, startedAt: baseTimeMs },
              // Unit 1: live unmarked detached job + SIP child.
              { pid: 5001, ppid: 1, startedAt: jobStart },
              { pid: 5002, ppid: 5001, startedAt: jobStart },
              // Unit 2: opted-out T3CODE_DETACHED_JOB=1 job + child + SIP child.
              { pid: 6001, ppid: 1, startedAt: jobStart },
              { pid: 6002, ppid: 6001, startedAt: jobStart },
              { pid: 6003, ppid: 6001, startedAt: jobStart },
              // Unit 3: launched .app bundle (must be spared and not pin idle eviction).
              { pid: 7001, ppid: 1, startedAt: jobStart },
            ]);
            setProcArgs(4001, "/opt/homebrew/bin/agy", [`T3CODE_AGENT_SCOPE_UNIT=${l1.unit}`]);
            setProcArgs(4002, "/opt/homebrew/bin/agy", [`T3CODE_AGENT_SCOPE_UNIT=${l2.unit}`]);
            setProcArgs(4003, "/opt/homebrew/bin/agy", [`T3CODE_AGENT_SCOPE_UNIT=${l3.unit}`]);
            setProcArgs(5001, "/opt/homebrew/bin/node", [`T3CODE_AGENT_SCOPE_UNIT=${l1.unit}`]);
            setProcArgs(5002, "/bin/sleep", []);
            setProcArgs(6001, "/opt/homebrew/bin/node", [
              `T3CODE_AGENT_SCOPE_UNIT=${l2.unit}`,
              AGENT_DETACHED_JOB_OPT_OUT,
            ]);
            setProcArgs(6002, "/opt/homebrew/bin/node", [`T3CODE_AGENT_SCOPE_UNIT=${l2.unit}`]);
            setProcArgs(6003, "/bin/sleep", []);
            setProcArgs(7001, "/Applications/Preview.app/Contents/MacOS/Preview", [
              `T3CODE_AGENT_SCOPE_UNIT=${l3.unit}`,
            ]);

            // Concurrent Stage-6 LRU probes coalesce into 1 `ps` and 1 `sysctl` read per candidate.
            const firstSweep = yield* Effect.all(
              [scope.hasJobs!(l1.unit), scope.hasJobs!(l2.unit), scope.hasJobs!(l3.unit)],
              { concurrency: "unbounded" },
            );
            expect(firstSweep).toEqual([true, false, false]);
            expect(psCalls()).toBe(1);
            const firstReadCount = sysctlReads.length;
            expect(new Set(sysctlReads).size).toBe(firstReadCount);

            // Second sweep with unchanged `(pid, startedAt)` performs 0 additional `sysctl` reads.
            const secondSweep = yield* Effect.all(
              [scope.hasJobs!(l1.unit), scope.hasJobs!(l2.unit), scope.hasJobs!(l3.unit)],
              { concurrency: "unbounded" },
            );
            expect(secondSweep).toEqual([true, false, false]);
            expect(psCalls()).toBe(2);
            expect(sysctlReads.length).toBe(firstReadCount);

            // Once the detached job exits, unit 1 unpins immediately.
            setPsRows([
              { pid: process.pid, ppid: 1, startedAt: baseTimeMs },
              { pid: 4001, ppid: process.pid, startedAt: baseTimeMs },
              { pid: 6001, ppid: 1, startedAt: jobStart },
              { pid: 6002, ppid: 6001, startedAt: jobStart },
            ]);
            expect(yield* scope.hasJobs!(l1.unit)).toBe(false);

            // Reusing PID 5001 with a newer `startedAt` misses the cache and detects the new job.
            setPsRows([
              { pid: process.pid, ppid: 1, startedAt: baseTimeMs },
              { pid: 5001, ppid: 1, startedAt: baseTimeMs + 15_000 },
            ]);
            expect(yield* scope.hasJobs!(l1.unit)).toBe(true);
            expect(sysctlReads.at(-1)).toBe(5001);

            // A failed `ps` read fails safe so a transient scan error does not trigger eviction.
            setPsRows([], 1);
            expect(yield* scope.hasJobs!(l1.unit)).toBe(true);

            // Stopping the unit retires it from `hasJobs` immediately.
            yield* scope.stop(l1.unit);
            expect(yield* scope.hasJobs!(l1.unit)).toBe(false);
          }),
        { hostEnv: { [AGENT_DETACHED_JOB_ENV]: "1" } },
      ),
  );

  it.effect(
    "reapMacJobs skips T3CODE_DETACHED_JOB=1 subtrees and .app bundles while still reaping unmarked setsid orphans on stop",
    () =>
      withFakeMac(({ scope, setPsRows, setProcArgs, baseTimeMs }) => {
        const signals: Array<readonly [number, string | number | undefined]> = [];
        const killSpy = vi.spyOn(process, "kill").mockImplementation((pid, sig) => {
          signals.push([pid, sig]);
          return true;
        });
        return Effect.gen(function* () {
          const launch = yield* scope.wrap({ command: "agy", args: ["acp"], name: "acp" });
          assert(launch.unit !== undefined);
          const jobStart = baseTimeMs + 5_000;
          setPsRows([
            // Unmarked leaked setsid orphan + SIP child (must be reaped).
            { pid: 8001, ppid: 1, startedAt: jobStart },
            { pid: 8002, ppid: 8001, startedAt: jobStart },
            // Explicitly opted-out detached job + child + SIP child (must survive).
            { pid: 8010, ppid: 1, startedAt: jobStart },
            { pid: 8011, ppid: 8010, startedAt: jobStart },
            { pid: 8012, ppid: 8010, startedAt: jobStart },
            // Launched GUI .app bundle (must survive).
            { pid: 8020, ppid: 1, startedAt: jobStart },
          ]);
          setProcArgs(8001, "/opt/homebrew/bin/node", [`T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`]);
          setProcArgs(8002, "/bin/sleep", []);
          setProcArgs(8010, "/opt/homebrew/bin/node", [
            `T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`,
            AGENT_DETACHED_JOB_OPT_OUT,
          ]);
          setProcArgs(8011, "/opt/homebrew/bin/node", [`T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`]);
          setProcArgs(8012, "/bin/sleep", []);
          setProcArgs(8020, "/Applications/Safari.app/Contents/MacOS/Safari", [
            `T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`,
          ]);

          yield* scope.stop(launch.unit);
          yield* TestClock.adjust("2 seconds");
          expect(signals).toEqual([
            [8001, "SIGTERM"],
            [8002, "SIGTERM"],
          ]);

          // 8002 exited after SIGTERM; 8001 ignored it and gets SIGKILL after the grace window.
          setPsRows([
            { pid: 8001, ppid: 1, startedAt: jobStart },
            { pid: 8010, ppid: 1, startedAt: jobStart },
            { pid: 8011, ppid: 8010, startedAt: jobStart },
            { pid: 8012, ppid: 8010, startedAt: jobStart },
            { pid: 8020, ppid: 1, startedAt: jobStart },
          ]);
          yield* TestClock.adjust("2 seconds");
          expect(signals).toEqual([
            [8001, "SIGTERM"],
            [8002, "SIGTERM"],
            [8001, "SIGKILL"],
          ]);
        }).pipe(Effect.ensuring(Effect.sync(() => killSpy.mockRestore())));
      }),
  );

  it.effect(
    "invalidates cached launches on execve comm change, retries transient sysctl misses, and reads fresh in reapMacJobs",
    () =>
      withFakeMac(({ scope, setPsRows, setProcArgs, deleteProcArgs, sysctlReads, baseTimeMs }) => {
        const signals: Array<readonly [number, string | number | undefined]> = [];
        const killSpy = vi.spyOn(process, "kill").mockImplementation((pid, sig) => {
          signals.push([pid, sig]);
          return true;
        });
        return Effect.gen(function* () {
          const launch = yield* scope.wrap({ command: "agy", args: ["acp"], name: "acp" });
          assert(launch.unit !== undefined);
          const jobStart = baseTimeMs + 5_000;

          // 1. Transient `sysctl` failure for PID 8100 must not be cached.
          setPsRows(
            [
              { pid: 8100, ppid: 1, pgid: 8100, startedAt: jobStart, comm: "/bin/sh" },
              {
                pid: 8101,
                ppid: 1,
                pgid: 8101,
                startedAt: jobStart,
                comm: "/opt/homebrew/bin/node",
              },
              {
                pid: 8102,
                ppid: 1,
                pgid: 8102,
                startedAt: jobStart,
                comm: "/opt/homebrew/bin/node",
              },
            ],
            0,
            ["not-a-valid-ps-row", "0 1 0 Fri Jan  1 20:00:05 2027 /bad/pid"],
          );
          deleteProcArgs(8100);
          setProcArgs(8101, "/opt/homebrew/bin/node", [`T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`]);
          setProcArgs(8102, "/opt/homebrew/bin/node", [
            `T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`,
            AGENT_DETACHED_JOB_OPT_OUT,
          ]);
          expect(yield* scope.hasJobs!(launch.unit)).toBe(true);

          // 2. PID 8100 becomes readable and PID 8101 execve's into a different `comm` with opt-out.
          setProcArgs(8100, "/bin/sh", [`T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`]);
          setProcArgs(8101, "/opt/homebrew/bin/python3", [
            `T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`,
            AGENT_DETACHED_JOB_OPT_OUT,
          ]);
          setPsRows([
            { pid: 8100, ppid: 1, pgid: 8100, startedAt: jobStart, comm: "/bin/sh" },
            {
              pid: 8101,
              ppid: 1,
              pgid: 8101,
              startedAt: jobStart,
              comm: "/opt/homebrew/bin/python3",
            },
            {
              pid: 8102,
              ppid: 1,
              pgid: 8102,
              startedAt: jobStart,
              comm: "/opt/homebrew/bin/node",
            },
          ]);
          const readsBeforeRetry = sysctlReads.length;
          expect(yield* scope.hasJobs!(launch.unit)).toBe(true);
          expect(sysctlReads.slice(readsBeforeRetry)).toEqual([8100, 8101]);

          // Remove 8100: 8101's cache entry was invalidated by `comm` change so opt-out is honored.
          setPsRows([
            {
              pid: 8101,
              ppid: 1,
              pgid: 8101,
              startedAt: jobStart,
              comm: "/opt/homebrew/bin/python3",
            },
            {
              pid: 8102,
              ppid: 1,
              pgid: 8102,
              startedAt: jobStart,
              comm: "/opt/homebrew/bin/node",
            },
          ]);
          expect(yield* scope.hasJobs!(launch.unit)).toBe(false);

          // 3. Same-`comm` execve() keeps `(pid, startedAt, comm)` identical while swapping envp:
          //    cache 8103 as unmarked and 8102 as opted-out, then flip BOTH envs before `stop()`.
          setProcArgs(8103, "/opt/homebrew/bin/node", [`T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`]);
          setPsRows([
            {
              pid: 8102,
              ppid: 1,
              pgid: 8102,
              startedAt: jobStart,
              comm: "/opt/homebrew/bin/node",
            },
            {
              pid: 8103,
              ppid: 1,
              pgid: 8103,
              startedAt: jobStart,
              comm: "/opt/homebrew/bin/node",
            },
          ]);
          expect(yield* scope.hasJobs!(launch.unit)).toBe(true);
          // 8103 execve's same comm adding opt-out (must be spared); 8102 drops opt-out (reaped).
          setProcArgs(8103, "/opt/homebrew/bin/node", [
            `T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`,
            AGENT_DETACHED_JOB_OPT_OUT,
          ]);
          setProcArgs(8102, "/opt/homebrew/bin/node", [`T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`]);
          yield* scope.stop(launch.unit);
          yield* TestClock.adjust("2 seconds");
          expect(signals).toEqual([[8102, "SIGTERM"]]);
          // Drain the 2s SIGKILL grace window so the uninterruptible reap fiber completes cleanly.
          setPsRows([
            {
              pid: 8103,
              ppid: 1,
              pgid: 8103,
              startedAt: jobStart,
              comm: "/opt/homebrew/bin/node",
            },
          ]);
          yield* TestClock.adjust("2 seconds");
          expect(signals).toEqual([[8102, "SIGTERM"]]);
        }).pipe(Effect.ensuring(Effect.sync(() => killSpy.mockRestore())));
      }),
  );

  it.effect(
    "hasJobs ignores same-pgid agent helpers while counting separate-pgid children still parented by the live agent",
    () =>
      withFakeMac(({ scope, setPsRows, setProcArgs, baseTimeMs }) =>
        Effect.gen(function* () {
          const launch = yield* scope.wrap({ command: "agy", args: ["acp"], name: "acp" });
          assert(launch.unit !== undefined);
          yield* scope.hold(launch.unit, 4001);
          const jobStart = baseTimeMs + 5_000;

          // Server runs inside a GUI `.app` bundle; agent + MCP helper share pgid 4001.
          const baseRows = [
            {
              pid: 1000,
              ppid: 1,
              pgid: 1000,
              startedAt: baseTimeMs - 60_000,
              comm: "/Applications/T3 Code (Custom).app/Contents/MacOS/T3 Code (Custom)",
            },
            {
              pid: process.pid,
              ppid: 1000,
              pgid: 1000,
              startedAt: baseTimeMs - 60_000,
              comm: "/Applications/T3 Code (Custom).app/Contents/MacOS/T3 Code (Custom)",
            },
            {
              pid: 4001,
              ppid: process.pid,
              pgid: 4001,
              startedAt: baseTimeMs,
              comm: "/opt/homebrew/bin/agy",
            },
            {
              pid: 4010,
              ppid: 4001,
              pgid: 4001,
              startedAt: jobStart,
              comm: "/opt/homebrew/bin/node",
            },
          ];
          setProcArgs(4001, "/opt/homebrew/bin/agy", [`T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`]);
          setProcArgs(4010, "/opt/homebrew/bin/node", [`T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`]);

          // Same-pgid MCP helper alone must NOT pin idle eviction.
          setPsRows(baseRows);
          expect(yield* scope.hasJobs!(launch.unit)).toBe(false);

          // Separate-pgid background job directly parented by live agent pins idle eviction.
          setProcArgs(4020, "/opt/homebrew/bin/node", [`T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`]);
          setPsRows([
            ...baseRows,
            {
              pid: 4020,
              ppid: 4001,
              pgid: 4020,
              startedAt: jobStart,
              comm: "/opt/homebrew/bin/node",
            },
          ]);
          expect(yield* scope.hasJobs!(launch.unit)).toBe(true);

          // Separate-pgid job spawned under a same-pgid helper (`lazy-mcp`) also pins eviction.
          setProcArgs(4030, "/opt/homebrew/bin/python3", [
            `T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`,
          ]);
          setPsRows([
            ...baseRows,
            {
              pid: 4030,
              ppid: 4010,
              pgid: 4030,
              startedAt: jobStart,
              comm: "/opt/homebrew/bin/python3",
            },
          ]);
          expect(yield* scope.hasJobs!(launch.unit)).toBe(true);

          // Separate-pgid job opted out with T3CODE_DETACHED_JOB=1 (and its child) does not pin.
          setProcArgs(4040, "/opt/homebrew/bin/python3", [
            `T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`,
            AGENT_DETACHED_JOB_OPT_OUT,
          ]);
          setProcArgs(4041, "/opt/homebrew/bin/node", [`T3CODE_AGENT_SCOPE_UNIT=${launch.unit}`]);
          setPsRows([
            ...baseRows,
            {
              pid: 4040,
              ppid: 4010,
              pgid: 4040,
              startedAt: jobStart,
              comm: "/opt/homebrew/bin/python3",
            },
            {
              pid: 4041,
              ppid: 4040,
              pgid: 4040,
              startedAt: jobStart,
              comm: "/opt/homebrew/bin/node",
            },
          ]);
          expect(yield* scope.hasJobs!(launch.unit)).toBe(false);
        }),
      ),
  );

  it.effect("wakes coalesced hasJobs joiners cleanly when the leader fiber is interrupted", () =>
    withFakeMac(({ scope, setPsRows, setProcArgs, setBeforePs, psCalls, baseTimeMs }) =>
      Effect.gen(function* () {
        const l1 = yield* scope.wrap({ command: "agy", args: ["acp"], name: "acp" });
        const l2 = yield* scope.wrap({ command: "agy", args: ["acp"], name: "acp" });
        assert(l1.unit !== undefined && l2.unit !== undefined);
        const jobStart = baseTimeMs + 5_000;
        setPsRows([
          {
            pid: 9100,
            ppid: 1,
            pgid: 9100,
            startedAt: jobStart,
            comm: "/opt/homebrew/bin/node",
          },
        ]);
        setProcArgs(9100, "/opt/homebrew/bin/node", [`T3CODE_AGENT_SCOPE_UNIT=${l2.unit}`]);

        const psStarted = yield* Deferred.make<void>();
        const releasePs = yield* Deferred.make<void>();
        let gated = true;
        setBeforePs(() =>
          gated
            ? Deferred.succeed(psStarted, undefined).pipe(Effect.andThen(Deferred.await(releasePs)))
            : Effect.void,
        );

        const leader = yield* Effect.forkChild(scope.hasJobs!(l1.unit), { startImmediately: true });
        const joiner = yield* Effect.forkChild(scope.hasJobs!(l2.unit), { startImmediately: true });
        yield* Deferred.await(psStarted);

        // Interrupting the leader must wake the joiner to run a fresh ps read instead of hanging.
        gated = false;
        yield* Fiber.interrupt(leader);
        expect(yield* Fiber.join(joiner)).toBe(true);
        expect(psCalls()).toBe(1);
      }),
    ),
  );
});
