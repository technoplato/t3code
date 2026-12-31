import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  NodeId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProviderRouting from "../provider/ProviderRoutingService.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { ServerActivation } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderFailoverWorker from "./ProviderFailoverWorker.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import {
  makeRun,
  makeProviderThread,
  makeThread,
  makeTurnItem,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const startAt = DateTime.makeUnsafe(startMs);
    const queries = yield* Queue.unbounded<number>();
    const settings = {
      autoResumeLimitedThreads: true,
      snoozeLimitedThreads: false,
    };

    const databaseLayer = SqlitePersistence.layerMemory;
    const baseRuntime = ProviderReplayHarness.layerWithRegistry(
      { name: "usage-limit-recovery-worker" },
      ProviderAdapterRegistry.layerFromAdapters([]),
      { databaseLayer, runEffectWorker: false, settings },
    );
    const observedProjectionStore = Layer.effect(
      ProjectionStore.ProjectionStoreV2,
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        return ProjectionStore.ProjectionStoreV2.of({
          ...store,
          getLimitRecoveryCandidates: (now) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
              Effect.andThen(store.getLimitRecoveryCandidates(now)),
            ),
        });
      }),
    ).pipe(Layer.provide(baseRuntime));

    const workerDeps = Layer.mergeAll(
      baseRuntime,
      observedProjectionStore,
      Scheduler.layer,
      ServerSettings.layerTest(settings),
    );

    const threadId = ThreadId.make("thread:limit-recovery-idle-sweep");
    const armedRunId = RunId.make("run:limit-recovery-armed");
    const failedRunId = RunId.make("run:limit-recovery-failed");

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      // Seed one armed thread whose resetAt is 60s ahead so SQLite reports a 60s wake time.
      const thread = makeThread(threadId, startAt, {
        limitRecovery: {
          runId: armedRunId,
          resetAt: DateTime.formatIso(DateTime.makeUnsafe(startMs + 60_000)),
          autoResume: true,
        },
      });
      yield* sink.write({
        events: [
          threadCreatedEvent("event:limit-sweep:thread", thread, startAt),
          runEvent(
            "event:limit-sweep:armed-run",
            "run.created",
            makeRun(threadId, armedRunId, startAt, {
              status: "completed",
              completedAt: startAt,
            }),
            startAt,
          ),
        ],
      });

      yield* Layer.build(UsageLimitRecoveryWorker.layer);

      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);

      const streamingEvent: OrchestrationV2DomainEvent = turnItemUpdatedEvent(
        "event:limit-sweep:assistant-delta",
        {
          id: TurnItemId.make("item:limit-sweep:assistant"),
          threadId,
          runId: armedRunId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "running",
          title: null,
          startedAt: DateTime.makeUnsafe(startMs + 60_000),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe(startMs + 60_000),
          type: "assistant_message",
          messageId: MessageId.make("message:limit-sweep:assistant"),
          text: "working",
          streaming: true,
        },
        DateTime.makeUnsafe(startMs + 60_000),
      );
      yield* sink.write({ events: [streamingEvent] });
      yield* TestClock.adjust("30 seconds");

      const failedAt = DateTime.makeUnsafe(startMs + 90_000);
      yield* sink.write({
        events: [
          runEvent(
            "event:limit-sweep:failed-run",
            "run.updated",
            makeRun(threadId, failedRunId, failedAt, {
              ordinal: 2,
              status: "failed",
              completedAt: failedAt,
            }),
            failedAt,
          ),
        ],
      });
      yield* TestClock.adjust("5 seconds");
      // A streaming item does not wake the worker; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(workerDeps));
  }),
);

const claudeDriver = ProviderDriverKind.make("claudeAgent");
const spentLogin = ProviderInstanceId.make("claude_spent");
const otherLogin = ProviderInstanceId.make("claude_other");
const thirdLogin = ProviderInstanceId.make("claude_third");
const pausedSelection = { instanceId: spentLogin, model: "claude-opus-5-6" };

const poolProvider = (
  instanceId: ProviderInstanceId,
  usedPercent: number,
  resetsAt: string,
): ServerProvider => ({
  instanceId,
  driver: claudeDriver,
  enabled: true,
  installed: true,
  version: "2.1.354",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-30T18:00:00.000Z",
  models: ["claude-opus-5-6", "claude-haiku-5-5"].map((slug) => ({
    slug,
    name: slug,
    isCustom: false,
    capabilities: null,
  })),
  slashCommands: [],
  skills: [],
  usageLimits: {
    checkedAt: "2026-12-30T18:00:00.000Z",
    windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent, resetsAt }],
  },
});

/** The real login router over two spent logins, and an `open` that gives the other one quota. */
const makePool = Effect.fn("makePool")(function* (
  options: {
    /** A login whose adapter is not registered, so a start on it is rejected. */
    readonly broken?: ProviderInstanceId;
    readonly failover?: boolean;
    readonly activation?: Effect.Effect<void>;
  } = {},
) {
  const startMs = Date.parse("2026-12-30T18:00:00.000Z");
  yield* TestClock.setTime(startMs);
  const at = (minutes: number) => DateTime.makeUnsafe(startMs + minutes * 60_000);
  const ownReset = DateTime.formatIso(at(24 * 60));
  const otherReset = DateTime.formatIso(at(60));
  const readings = yield* PubSub.unbounded<ReadonlyArray<ServerProvider>>();
  let providers = [
    poolProvider(spentLogin, 100, ownReset),
    poolProvider(otherLogin, 100, otherReset),
  ];
  const settings = {
    autoResumeLimitedThreads: true,
    providerInstances: {
      [spentLogin]: { driver: claudeDriver, enabled: true },
      [otherLogin]: { driver: claudeDriver, enabled: true },
      [thirdLogin]: { driver: claudeDriver, enabled: true },
    },
    modelRouting: { enabled: true },
  };
  const layerRegistry = Layer.effect(
    ProviderRegistry.ProviderRegistry,
    Effect.map(ProviderRegistry.ProviderRegistry, (registry) => ({
      ...registry,
      getProviders: Effect.sync(() => providers),
      streamChanges: Stream.fromPubSub(readings),
    })),
  ).pipe(Layer.provide(ProviderRegistryMock.layer()));
  const layerRouting = ProviderRouting.makeLayer({
    disableBackgroundReconcile: true,
    disableCreditProbing: true,
  }).pipe(
    Layer.provideMerge(layerRegistry),
    Layer.provide(Layer.merge(ServerSettings.layerTest(settings), NodeServices.layer)),
  );
  const adapters = [spentLogin, otherLogin, thirdLogin]
    .filter((instanceId) => instanceId !== options.broken)
    .map((instanceId) =>
      McpToolkitSupport.makeScriptedProviderAdapter({
        instanceId,
        driver: claudeDriver,
        model: pausedSelection.model,
        cwd: process.cwd(),
        capabilities: ClaudeProviderCapabilities,
        turns: [],
      }),
    );
  const sweeps = new Map<string, Effect.Effect<void>>();
  const layerScheduler = Layer.succeed(Scheduler.Scheduler, {
    register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
      Effect.gen(function* () {
        const context = yield* Effect.context<R>();
        sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
      }),
  });
  const layer = Layer.merge(
    UsageLimitRecoveryWorker.layer,
    options.failover ? ProviderFailoverWorker.layer : Layer.empty,
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        layerScheduler,
        ServerSettings.layerTest(settings),
        Layer.succeed(ServerActivation, options.activation),
      ),
    ),
    Layer.provideMerge(
      ProviderReplayHarness.layerWithRegistry(
        { name: "usage-limit-pool" },
        ProviderAdapterRegistry.layerFromAdapters(adapters),
        { databaseLayer: SqlitePersistence.layerMemory, runEffectWorker: false, settings },
      ),
    ),
    Layer.provideMerge(layerRouting),
  );
  const setProviders = (next: ReadonlyArray<ServerProvider>) =>
    Effect.suspend(() => {
      providers = [...next];
      return PubSub.publish(readings, providers);
    }).pipe(Effect.andThen(Effect.yieldNow), Effect.andThen(TestClock.adjust("1 second")));
  return {
    at,
    ownReset,
    layer,
    sweep: Effect.suspend(() => sweeps.get("usage-limit-recovery")!),
    setProviders,
    openOther: Effect.suspend(() =>
      setProviders([providers[0]!, poolProvider(otherLogin, 4, otherReset)]),
    ),
  };
});
const pausedPool = makePool();

/** A thread whose last run stopped on the spent login's limit, armed to resume at its reset. */
const seedPausedThread = Effect.fn("seedPausedThread")(function* (
  name: string,
  pool: Effect.Success<typeof pausedPool>,
  thread: Partial<OrchestrationV2AppThread> = {},
  autoResume = true,
) {
  const sink = yield* EventSink.EventSinkV2;
  const at = pool.at(0);
  const threadId = ThreadId.make(`thread:${name}`);
  const runId = RunId.make(`run:${name}`);
  const nodeId = NodeId.make(`node:${name}`);
  yield* sink.write({
    events: [
      threadCreatedEvent(
        `event:${name}:thread`,
        makeThread(threadId, at, {
          providerInstanceId: spentLogin,
          modelSelection: pausedSelection,
          limitRecovery: {
            runId,
            resetAt: pool.ownReset,
            autoResume,
            model: pausedSelection.model,
          },
          ...thread,
        }),
        at,
      ),
      runEvent(
        `event:${name}:run`,
        "run.created",
        makeRun(threadId, runId, at, {
          providerInstanceId: spentLogin,
          modelSelection: pausedSelection,
          rootNodeId: nodeId,
          status: "failed",
          completedAt: at,
        }),
        at,
      ),
      turnItemUpdatedEvent(
        `event:${name}:limit`,
        makeTurnItem(threadId, TurnItemId.make(`item:${name}`), at, {
          type: "error",
          status: "failed",
          runId,
          nodeId,
          failure: {
            class: "usage_limit",
            message: "Limit reached.",
            code: null,
            retryable: true,
            resetAt: pool.ownReset,
          },
        }),
        at,
      ),
    ],
  });
  return threadId;
});

const startedOn = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const { runs } = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(threadId);
    return runs
      .filter((run) => run.status !== "queued" && run.status !== "failed")
      .map((run) => `${run.providerInstanceId} ${run.modelSelection.model}`);
  });

const heard = <A, E>(stream: Stream.Stream<A, E>) =>
  stream.pipe(Stream.take(1), Stream.runDrain, Effect.forkScoped({ startImmediately: true }));

const activeRun = Effect.fn("activeRun")(function* (threadId: ThreadId) {
  const { runs } = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(threadId);
  return runs.find((run) => run.status === "starting" || run.status === "running");
});

/** The login refuses the turn the thread is running, as its provider would report it. */
const refuseTurn = Effect.fn("refuseTurn")(function* (threadId: ThreadId, resetAt: string | null) {
  const run = (yield* activeRun(threadId))!;
  const at = yield* DateTime.now;
  yield* (yield* EventSink.EventSinkV2).write({
    events: [
      turnItemUpdatedEvent(
        `event:refused:${run.id}:item`,
        makeTurnItem(threadId, TurnItemId.make(`item:refused:${run.id}`), at, {
          type: "error",
          status: "failed",
          runId: run.id,
          nodeId: run.rootNodeId,
          failure: {
            class: "usage_limit",
            message: "Limit reached.",
            code: null,
            retryable: true,
            resetAt,
          },
        }),
        at,
      ),
      runEvent(
        `event:refused:${run.id}:run`,
        "run.updated",
        { ...run, status: "failed", completedAt: at },
        at,
      ),
    ],
  });
  return run;
});

it.effect("paused threads resume as soon as another login of the pool has quota", () =>
  Effect.gen(function* () {
    const pool = yield* pausedPool;
    yield* Effect.gen(function* () {
      const paused = yield* Effect.forEach(["a", "b", "c"], (name) => seedPausedThread(name, pool));
      const kept = [
        yield* seedPausedThread("stopped", pool, {}, false),
        yield* seedPausedThread("settled", pool, { settledOverride: "settled" }),
        yield* seedPausedThread("abandoned", pool, {
          lineage: {
            rootThreadId: ThreadId.make("thread:settled"),
            parentThreadId: ThreadId.make("thread:settled"),
            relationshipToParent: "subagent",
          },
        }),
        yield* seedPausedThread("snoozed", pool, { snoozedUntil: pool.at(300) }),
        yield* seedPausedThread("moved", pool, {
          modelSelection: { ...pausedSelection, model: "claude-haiku-5-5" },
        }),
      ];
      const started = Effect.forEach(paused, startedOn);

      yield* pool.sweep;
      assert.deepEqual(yield* started, [[], [], []]);

      yield* pool.openOther;
      yield* pool.sweep;
      const resumed = [`${otherLogin} ${pausedSelection.model}`];
      assert.deepEqual(yield* started, [resumed, resumed, []]);
      // The third waits until one of the two is shown to be working.
      yield* pool.sweep;
      yield* pool.sweep;
      assert.deepEqual(yield* started, [resumed, resumed, []]);
      const run = (yield* activeRun(paused[0]!))!;
      const at = yield* DateTime.now;
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          turnItemUpdatedEvent(
            "event:a:thinking",
            makeTurnItem(paused[0]!, TurnItemId.make("item:a:thinking"), at, {
              type: "reasoning",
              status: "completed",
              runId: run.id,
              nodeId: run.rootNodeId,
              text: "Continuing.",
              streaming: false,
            }),
            at,
          ),
        ],
      });
      yield* TestClock.adjust("1 second");
      yield* pool.sweep;
      assert.deepEqual(yield* started, [resumed, resumed, resumed]);
      assert.deepEqual(yield* Effect.forEach(kept, startedOn), [[], [], [], [], []]);
    }).pipe(Effect.provide(pool.layer));
  }),
);

it.effect("a login that keeps refusing is left alone while its meter still shows quota", () =>
  Effect.gen(function* () {
    const pool = yield* pausedPool;
    yield* Effect.gen(function* () {
      const routing = yield* ProviderRouting.ProviderRoutingService;
      const paused = yield* Effect.forEach(["a", "b"], (name) => seedPausedThread(name, pool));
      yield* pool.sweep;
      let starts = 0;
      // One hour in which the provider refuses every turn for three hours, with 96% on the meter.
      for (let tick = 0; tick < 240; tick += 1) {
        const checkedAt = DateTime.formatIso(yield* DateTime.now);
        const other = poolProvider(otherLogin, 4, DateTime.formatIso(pool.at(5 * 60)));
        yield* pool.setProviders([
          poolProvider(spentLogin, 100, pool.ownReset),
          { ...other, usageLimits: { ...other.usageLimits!, checkedAt } },
        ]);
        yield* pool.sweep;
        for (const threadId of paused) {
          if ((yield* activeRun(threadId)) === undefined) continue;
          starts += 1;
          const resetAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { hours: 3 }));
          const run = yield* refuseTurn(threadId, resetAt);
          yield* routing.recordLimitHit({
            instanceId: run.providerInstanceId,
            model: run.modelSelection.model,
            resetAt,
            reason: "usage_limit",
          });
        }
        yield* TestClock.adjust("14 seconds");
      }
      assert.equal(starts, 2);
      yield* TestClock.adjust("121 minutes");
      yield* pool.sweep;
      assert.lengthOf((yield* Effect.forEach(paused, startedOn)).flat(), 2);
    }).pipe(Effect.provide(pool.layer));
  }),
);

it.effect("a chat every login refused resumes on the first one back, not the last to refuse", () =>
  Effect.gen(function* () {
    const pool = yield* makePool({ failover: true });
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const routing = yield* ProviderRouting.ProviderRoutingService;
      const resets = new Map([
        [spentLogin, DateTime.formatIso(pool.at(54))],
        [otherLogin, DateTime.formatIso(pool.at(24 * 60))],
        [thirdLogin, DateTime.formatIso(pool.at(3 * 24 * 60))],
      ]);
      // Every meter shows quota until its login refuses, and the first two reset first.
      const refused = new Set<ProviderInstanceId>();
      const readings = Effect.suspend(() =>
        pool.setProviders(
          [...resets].map(([id, resetsAt]) =>
            poolProvider(id, refused.has(id) ? 100 : 40, resetsAt),
          ),
        ),
      );
      yield* readings;
      const threadId = yield* seedPausedThread("order", pool, { limitRecovery: null });
      yield* (yield* ThreadManagement.ThreadManagementService).dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("order-message"),
        threadId,
        messageId: MessageId.make("message:order"),
        text: "Go on.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      for (const instanceId of [spentLogin, otherLogin, thirdLogin]) {
        const run = (yield* activeRun(threadId))!;
        assert.equal(run.providerInstanceId, instanceId);
        refused.add(instanceId);
        yield* readings;
        // The next login's turn, or after the last refusal the router's record of it.
        const settled =
          instanceId === thirdLogin
            ? yield* heard(routing.streamChanges)
            : yield* heard(
                orchestrator.streamDomainEvents.pipe(
                  Stream.filter((event) => event.type === "run.created"),
                ),
              );
        yield* refuseTurn(threadId, resets.get(instanceId)!);
        yield* Fiber.join(settled);
      }
      yield* pool.sweep;
      yield* TestClock.adjust("5 seconds");
      yield* pool.sweep;
      yield* TestClock.adjust("53 minutes");
      yield* pool.sweep;
      assert.isUndefined(yield* activeRun(threadId));
      yield* TestClock.adjust("1 minute");
      yield* pool.sweep;
      assert.equal((yield* activeRun(threadId))?.providerInstanceId, spentLogin);
    }).pipe(Effect.scoped, Effect.provide(pool.layer));
  }),
);

it.effect("a chat whose early restart was rejected still resumes at its own reset", () =>
  Effect.gen(function* () {
    const pool = yield* makePool({ broken: otherLogin });
    yield* Effect.gen(function* () {
      const threadId = yield* seedPausedThread("rejected", pool);
      yield* pool.openOther;
      yield* pool.sweep;
      assert.deepEqual(yield* startedOn(threadId), []);
      yield* TestClock.adjust("24 hours");
      yield* pool.sweep;
      assert.deepEqual(yield* startedOn(threadId), [`${spentLogin} ${pausedSelection.model}`]);
    }).pipe(Effect.provide(pool.layer));
  }),
);

it.effect(
  "a chat refused without a date after an early restart still resumes at its own reset",
  () =>
    Effect.gen(function* () {
      const pool = yield* pausedPool;
      yield* Effect.gen(function* () {
        const routing = yield* ProviderRouting.ProviderRoutingService;
        const threadId = yield* seedPausedThread("undated", pool);
        yield* pool.openOther;
        let refusals = 0;
        const refuseEveryStart = Effect.fnUntraced(function* (minutes: number) {
          for (let minute = 0; minute < minutes; minute += 1) {
            yield* pool.sweep;
            if ((yield* activeRun(threadId)) !== undefined) {
              refusals += 1;
              const run = yield* refuseTurn(threadId, null);
              yield* routing.recordLimitHit({
                instanceId: run.providerInstanceId,
                model: run.modelSelection.model,
                resetAt: null,
                reason: "usage_limit",
              });
            }
            yield* TestClock.adjust("1 minute");
          }
        });
        yield* refuseEveryStart(60);
        assert.equal(refusals, 4);
        yield* pool.sweep;
        const { limitRecovery } = (yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(
          threadId,
        )).thread;
        assert.equal(limitRecovery?.resetAt, pool.ownReset);

        yield* TestClock.adjust("22 hours");
        yield* pool.sweep;
        assert.isUndefined(yield* activeRun(threadId));
        yield* TestClock.adjust("1 hour");
        // Refused at the reset too, there is nothing left to wait for.
        yield* refuseEveryStart(60);
        assert.equal(refusals, 5);
      }).pipe(Effect.provide(pool.layer));
    }),
);

it.effect("quota that opened before the server listened still resumes a chat", () =>
  Effect.gen(function* () {
    const activation = yield* Deferred.make<void>();
    const pool = yield* makePool({ activation: Deferred.await(activation) });
    yield* Effect.gen(function* () {
      const threadId = yield* seedPausedThread("startup", pool);
      yield* pool.sweep;
      yield* pool.openOther;
      yield* Deferred.succeed(activation, undefined);
      yield* TestClock.adjust("1 second");
      yield* pool.sweep;
      assert.deepEqual(yield* startedOn(threadId), [`${otherLogin} ${pausedSelection.model}`]);

      // A failover that was slow to check credit comes after the restart.
      const late = yield* Effect.exit(
        (yield* Orchestrator.OrchestratorV2).dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("routing-failover:late"),
          messageId: MessageId.make("routing-failover:late"),
          threadId,
          failoverOfRunId: RunId.make("run:startup"),
          modelSelection: { ...pausedSelection, instanceId: thirdLogin },
          text: "Continue where you left off.",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
        }),
      );
      assert.isTrue(Exit.isFailure(late));
    }).pipe(Effect.provide(pool.layer));
  }),
);

it.effect("a paused thread resumes at another login's reset without a new reading", () =>
  Effect.gen(function* () {
    const pool = yield* pausedPool;
    yield* Effect.gen(function* () {
      const threadId = yield* seedPausedThread("waiting", pool);
      yield* pool.sweep;
      yield* TestClock.adjust("59 minutes");
      yield* pool.sweep;
      assert.deepEqual(yield* startedOn(threadId), []);
      yield* TestClock.adjust("2 minutes");
      yield* pool.sweep;
      assert.deepEqual(yield* startedOn(threadId), [`${otherLogin} ${pausedSelection.model}`]);
    }).pipe(Effect.provide(pool.layer));
  }),
);

it.effect("a message queued on a spent login starts on the login that has quota", () =>
  Effect.gen(function* () {
    const pool = yield* pausedPool;
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const threadId = yield* seedPausedThread("queue", pool, {}, false);
      const providerThread = makeProviderThread(
        threadId,
        ProviderThreadId.make("provider-thread:queue"),
        pool.at(1),
        { driver: claudeDriver, providerInstanceId: otherLogin },
      );
      const laterRun = makeRun(threadId, RunId.make("run:queue:later"), pool.at(1), {
        ordinal: 2,
        providerThreadId: providerThread.id,
        providerInstanceId: otherLogin,
        modelSelection: { ...pausedSelection, instanceId: otherLogin },
        status: "running",
      });
      yield* sink.write({
        events: [
          providerThreadUpdatedEvent("event:queue:provider", providerThread, pool.at(1)),
          runEvent("event:queue:later", "run.created", laterRun, pool.at(1)),
        ],
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("queue-message"),
        threadId,
        messageId: MessageId.make("message:queued"),
        text: "Then tidy up.",
        attachments: [],
        modelSelection: pausedSelection,
        dispatchMode: { type: "queue_after_active" },
        explicitQueue: true,
        createdBy: "user",
        creationSource: "web",
      });
      yield* sink.write({
        events: [
          runEvent(
            "event:queue:later-done",
            "run.updated",
            { ...laterRun, status: "completed", completedAt: pool.at(2) },
            pool.at(2),
          ),
        ],
      });
      const queuedRun = Effect.map(orchestrator.getThreadProjection(threadId), ({ runs }) =>
        runs.find((run) => run.userMessageId === "message:queued")!,
      );
      yield* pool.sweep;
      assert.equal((yield* queuedRun).status, "queued");

      yield* pool.openOther;
      yield* pool.sweep;
      const started = yield* queuedRun;
      assert.notEqual(started.status, "queued");
      assert.deepEqual(started.modelSelection, { ...pausedSelection, instanceId: otherLogin });
    }).pipe(Effect.provide(pool.layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    projectId: ProjectId.make("project:limited"),
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-test",
    },
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it.effect.each([
    { cancel: "after its limit", cancelStatus: "failed", resumed: false },
    { cancel: "as its limit lands", cancelStatus: "cancel_requested", resumed: false },
    { cancel: "never", cancelStatus: null, resumed: true },
  ] as const)(
    "a delegated child whose task is cancelled $cancel resumes at the reset: $resumed",
    ({ cancel, cancelStatus, resumed }) =>
      Effect.gen(function* () {
        const driver = ProviderDriverKind.make("claudeAgent");
        const instanceId = ProviderInstanceId.make("claudeAgent");
        const modelSelection = { instanceId, model: "claude-test" };
        const cwd = yield* checkpointWorkspace("task-cancel-usage-limit");
        let limitInFlight: Effect.Effect<void> = Effect.void;
        const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
        const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
          instanceId,
          driver,
          model: modelSelection.model,
          cwd,
          capabilities: ClaudeProviderCapabilities,
          turns,
          onInterrupt: () => Effect.suspend(() => limitInFlight),
        });
        const sweeps = new Map<string, Effect.Effect<void>>();
        const base = McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "t3-task-cancel-usage-limit-",
          name: "task-cancel-usage-limit",
          adapterRegistry: ProviderAdapterRegistry.layerSingle(adapter),
          settings: { autoResumeLimitedThreads: true },
          environmentDescriptor: descriptorOf(
            EnvironmentId.make("environment:task-cancel-limit"),
            "Task Cancel Limit",
          ),
        });
        const layerTest = Layer.merge(
          OrchestratorMcpService.layer,
          UsageLimitRecoveryWorker.layer.pipe(
            Layer.provide(
              Layer.succeed(Scheduler.Scheduler, {
                register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
                  Effect.gen(function* () {
                    const context = yield* Effect.context<R>();
                    sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
                  }),
              }),
            ),
          ),
        ).pipe(Layer.provideMerge(base));

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const parentThreadId = ThreadId.make("thread:task-cancel-limit-parent");
          // Read the cursor before forking: `streamDomainEvents` reads it only once the fiber
          // runs, so an event committed in between would be missed and the join would hang.
          const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
            eventSink
              .latestSequence()
              .pipe(
                Effect.flatMap((afterSequence) =>
                  orchestrator
                    .streamDomainEventsFrom(afterSequence)
                    .pipe(
                      Stream.filter(predicate),
                      Stream.take(1),
                      Stream.runDrain,
                      Effect.forkScoped,
                    ),
                ),
              );
          const turnRunning = () =>
            watch(
              (event) =>
                event.type === "provider-turn.updated" && event.payload.status === "running",
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-parent"),
            threadId: parentThreadId,
            projectId: ProjectId.make("project:task-cancel-limit"),
            title: "Parent",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const parentRunning = yield* turnRunning();
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("start-parent"),
            threadId: parentThreadId,
            messageId: MessageId.make("message:start-parent"),
            text: "Delegate a review",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          yield* Fiber.join(parentRunning);
          const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
          const childRunning = yield* turnRunning();
          const delegation = {
            type: "delegated_task.request",
            commandId: CommandId.make("delegate"),
            parentThreadId,
            parentRunId: parentRun.id,
            parentNodeId: parentRun.rootNodeId!,
            task: "Review the change",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            completionWake: "always",
            createdBy: "agent",
            creationSource: "mcp",
          } as const;
          yield* orchestrator.dispatch(delegation);
          yield* worker.drain();
          yield* Fiber.join(childRunning);
          const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
          const childThreadId = task.childThreadId!;
          const child = turns.find((entry) => entry.turn.threadId === childThreadId)!;
          const childTurn = (yield* orchestrator.getThreadProjection(childThreadId))
            .providerTurns[0]!;
          const sweep = Effect.andThen(
            Effect.suspend(() => sweeps.get("usage-limit-recovery")!),
            worker.drain(),
          );
          const scope: McpInvocationScope = {
            environmentId: EnvironmentId.make("environment:task-cancel-limit"),
            requestNamespace: "provider-session:task-cancel-limit",
            thread: {
              threadId: parentThreadId,
              providerSessionId: "provider-session:task-cancel-limit",
              providerInstanceId: instanceId,
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 1,
          };
          const cancelTask = Effect.gen(function* () {
            const result = yield* service.cancelTask(scope, {
              taskId: task.id,
              clientRequestId: "cancel-task",
            });
            yield* worker.drain();
            return result.status;
          });
          const now = yield* DateTime.now;
          const childFailed = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === child.turn.runId &&
              event.payload.status === "failed",
          );
          const hitLimit = Effect.forEach(
            [
              {
                type: "provider_turn.updated",
                driver,
                providerTurn: { ...childTurn, status: "failed", completedAt: now },
              },
              {
                type: "turn.terminal",
                driver,
                providerThreadId: childTurn.providerThreadId,
                providerTurnId: childTurn.id,
                runOrdinal: child.turn.runOrdinal,
                failureItemOrdinal: 1,
                status: "failed",
                failure: {
                  class: "usage_limit",
                  message: "Claude usage limit reached.",
                  code: null,
                  retryable: null,
                  resetAt: DateTime.formatIso(DateTime.add(now, { minutes: 1 })),
                },
                threadDisposition: "reusable",
              },
            ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
            (event) => Queue.offer(child.events, event),
            { discard: true },
          );
          let cancelled: string | null = null;
          if (cancel === "as its limit lands") {
            limitInFlight = hitLimit;
            cancelled = yield* cancelTask;
          } else {
            yield* hitLimit;
          }
          yield* Fiber.join(childFailed);
          yield* worker.drain();
          yield* sweep;
          if (cancel === "after its limit") cancelled = yield* cancelTask;
          if (cancel === "never") {
            const sibling = { ...delegation, commandId: CommandId.make("waiting-sibling") };
            yield* orchestrator.dispatch(sibling);
            const siblings = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents;
            const parked = yield* Deferred.make<void>();
            const start = yield* worker
              .runOnce({
                launchSlot: { capacity: 1, release: Deferred.succeed(parked, undefined) },
              })
              .pipe(Effect.forkScoped);
            yield* Deferred.await(parked);
            yield* TestClock.adjust("59 seconds");
            yield* orchestrator.dispatch(sibling);
            assert.deepEqual(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.map(
                (item) => item.id,
              ),
              siblings.map((item) => item.id),
            );
            assert.lengthOf(turns, 2);
            yield* service.cancelTask(scope, {
              taskId: siblings.find((item) => item.id !== task.id)!.id,
              clientRequestId: "cancel-waiting",
            });
            yield* Fiber.join(start);
            yield* TestClock.adjust("1 second");
            assert.lengthOf(turns, 2);
          }
          assert.equal(cancelled, cancelStatus);
          if (cancel !== "never") yield* TestClock.adjust("1 minute");
          yield* sweep;
          const childAfter = yield* orchestrator.getThreadProjection(childThreadId);
          assert.deepEqual(
            childAfter.messages.flatMap((message) =>
              message.role === "user" ? [message.text] : [],
            ),
            resumed ? ["Review the change", "Continue where you left off."] : ["Review the change"],
          );
        }).pipe(Effect.provide(layerTest));
      }),
  );
});
