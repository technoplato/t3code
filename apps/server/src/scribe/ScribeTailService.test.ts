import { describe, expect, it } from "@effect/vitest";
import { NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import {
  DEFAULT_SCRIBE_TAIL_MODEL,
  SCRIBE_TAIL_HELP_GUIDE,
  ScribeTailService,
  buildScribeTailSubagentPrompt,
  createBatchCoalescer,
  formatSpeechBatchMessage,
  isModelAtOrAboveHydrogen,
  make,
  parseTailStreamLine,
  selectHydrogenProvider,
  type ScribeTailLifecycleEvent,
  type ScribeTailProcessHandle,
} from "./ScribeTailService.ts";

describe("ScribeTailService", () => {
  it("enforces the Gemini 4 Hydrogen floor and rejects Flash / Haiku models", () => {
    expect(isModelAtOrAboveHydrogen("gemini-4-hydrogen")).toBe(true);
    expect(isModelAtOrAboveHydrogen("gemini-4-neon")).toBe(true);
    expect(isModelAtOrAboveHydrogen("claude-sonnet-4-5")).toBe(true);
    expect(isModelAtOrAboveHydrogen("gemini-4-flash")).toBe(false);
    expect(isModelAtOrAboveHydrogen("flash")).toBe(false);
    expect(isModelAtOrAboveHydrogen("flash_lite")).toBe(false);
    expect(isModelAtOrAboveHydrogen("claude-haiku-4-5")).toBe(false);
  });

  it("selects the Antigravity instance with the highest remaining Hydrogen quota", () => {
    const selected = selectHydrogenProvider({
      providers: [
        {
          providerInstanceId: ProviderInstanceId.make("antigravity_low"),
          driverKind: "antigravity",
          canRunChildTask: true,
          models: [{ id: "gemini-4-hydrogen" }],
          quota: { windows: [{ remainingPercent: 12 }] },
        },
        {
          providerInstanceId: ProviderInstanceId.make("antigravity_high"),
          driverKind: "antigravity",
          canRunChildTask: true,
          models: [{ id: "gemini-4-hydrogen" }],
          quota: { windows: [{ remainingPercent: 95 }] },
        },
        {
          providerInstanceId: ProviderInstanceId.make("cursor"),
          driverKind: "cursor",
          canRunChildTask: false,
          models: [{ id: "gemini-4-hydrogen" }],
        },
      ],
    });
    expect(selected).toEqual({
      providerInstanceId: ProviderInstanceId.make("antigravity_high"),
      model: DEFAULT_SCRIBE_TAIL_MODEL,
    });
  });

  it("coalesces rapid speech records into one batch", async () => {
    let resolveBatch!: (batch: ReadonlyArray<string>) => void;
    const done = new Promise<ReadonlyArray<string>>((resolve) => {
      resolveBatch = resolve;
    });
    const coalescer = createBatchCoalescer<string>({
      quietMs: 5,
      maxWaitMs: 300,
      onFlush: (batch) => {
        resolveBatch(batch);
      },
    });
    coalescer.push("line-1");
    coalescer.push("line-2");
    const flushed = await done;
    expect(flushed).toEqual(["line-1", "line-2"]);
    coalescer.dispose();
  });

  it("formats speech batches with active flags and logging targets", () => {
    const text = formatSpeechBatchMessage(
      [
        {
          kind: "segment.final",
          index: 2056,
          speaker: "🎩",
          text: "I want a periodic heartbeat",
          at: "2026-12-10T01:33:47.000-05:00",
        },
      ],
      {
        context: "Architecture chat",
        flags: ["dark mode", "Foldkit"],
        logTo: ["issues:#3238"],
        heartbeatSeconds: 75,
      },
    );
    expect(text).toContain("#2056 01:33:47 [🎩] I want a periodic heartbeat");
    expect(text).toContain("Active context/rules: Architecture chat");
    expect(text).toContain("Active flags: dark mode, Foldkit");
    expect(text).toContain("Log targets: issues:#3238");

    const prompt = buildScribeTailSubagentPrompt({
      parentThreadId: ThreadId.make("thread-a"),
      recording: "current",
      state: { context: null, flags: [], logTo: [], heartbeatSeconds: 0 },
    });
    expect(prompt).toContain("Do NOT run polling loops");
    expect(prompt).toContain("standing rule, behavioral transform");
    expect(prompt).toContain('threadId: "thread-a"');
    expect(prompt).toContain("Active-speech heartbeat: disabled");

    const allPrompt = buildScribeTailSubagentPrompt({
      parentThreadId: ThreadId.make("thread-chief"),
      recording: "all",
      state: { context: null, flags: [], logTo: [], heartbeatSeconds: 0 },
    });
    expect(allPrompt).toContain("tandem app read tail --recording all");
    expect(allPrompt).toContain("scribe tail --recording all");
    expect(allPrompt).toContain("Cross-mic & dictation deduplication");
    expect(allPrompt).toContain("[rec:<id>] #A–#B");

    const parsedTop = parseTailStreamLine(
      JSON.stringify({
        type: "record",
        recording: 638,
        folder: "2026-12-29_638",
        record: { kind: "segment.final", index: 210, speaker: "🎩", text: "Quest request" },
      }),
    );
    expect(parsedTop).toMatchObject({
      kind: "segment.final",
      recording: "638",
      folder: "2026-12-29_638",
      index: 210,
    });
    const parsedNested = parseTailStreamLine(
      JSON.stringify({
        type: "record",
        record: {
          kind: "segment.final",
          recording: "R631",
          index: 12,
          speaker: "🎩",
          text: "Room mic",
        },
      }),
    );
    expect(parsedNested?.recording).toBe("R631");

    const multiBatch = formatSpeechBatchMessage(
      [parsedTop!, parsedNested!],
      { context: null, flags: [], logTo: [], heartbeatSeconds: 0 },
      { recording: "all" },
    );
    expect(multiBatch).toContain("recording:all");
    expect(multiBatch).toContain("[rec:638] #210");
    expect(multiBatch).toContain("[rec:R631] #12");

    const parsedPhone = parseTailStreamLine(
      JSON.stringify({
        type: "record",
        recording: "rec-uuid-638",
        folder: "638 - Dec 29, 2026",
        device: "phone",
        record: { kind: "segment.final", index: 215, speaker: "🎩", text: "Phone mic line" },
      }),
    );
    const parsedIpad = parseTailStreamLine(
      JSON.stringify({
        type: "record",
        recording: "rec-uuid-638",
        folder: "638 - Dec 29, 2026",
        device: "ipad",
        record: { kind: "segment.final", index: 216, speaker: "🎩", text: "iPad mic line" },
      }),
    );
    expect(parsedPhone?.device).toBe("phone");
    const crossMicBatch = formatSpeechBatchMessage(
      [parsedPhone!, parsedIpad!],
      { context: null, flags: [], logTo: [], heartbeatSeconds: 0 },
      { recording: "all" },
    );
    expect(crossMicBatch).toContain("[rec:rec-uuid-638 · R638/phone] #215");
    expect(crossMicBatch).toContain("[rec:rec-uuid-638 · R638/ipad] #216");
  });

  it.effect(
    "runs full silent lifecycle with single-flight coalescing: start -> 0-token local watcher -> silent batches -> adaptive update -> status -> stop",
    () =>
      Effect.gen(function* () {
        const parentThreadId = ThreadId.make("thread-parent-a");
        const childThreadId = ThreadId.make("thread-child-hydrogen");
        const taskId = NodeId.make("node-child-task-1");

        const firstBatchDelivered = yield* Deferred.make<void>();
        const releaseFirstRun = yield* Deferred.make<void>();
        const secondBatchDelivered = yield* Deferred.make<void>();
        const sentMessages: Array<{
          threadId: ThreadId;
          message: string;
          silent?: boolean | undefined;
        }> = [];
        const cancelledTasks: Array<NodeId> = [];
        const delegatedTargets: Array<{
          providerInstanceId?: string | undefined;
          model?: string | undefined;
          silent?: boolean | undefined;
        }> = [];
        const syncedContexts: Array<{ name: string; flags: ReadonlyArray<string> }> = [];
        let killed = false;
        let lineCallback: ((line: string) => void) | undefined;
        let runCounter = 0;

        const fakeHandle: ScribeTailProcessHandle = {
          pid: 42424,
          onLine: (cb) => {
            lineCallback = cb;
          },
          onExit: () => {},
          kill: () => {
            killed = true;
          },
        };

        const orchestratorStub: Pick<
          OrchestratorMcpService.OrchestratorMcpServiceShape,
          "capabilities" | "delegateTask" | "sendToThread" | "waitForThread" | "cancelTask"
        > = {
          capabilities: () =>
            Effect.succeed({
              providers: [
                {
                  providerInstanceId: ProviderInstanceId.make("antigravity_2"),
                  driverKind: "antigravity",
                  displayName: "Antigravity",
                  canRunChildTask: true,
                  canRunCrossProviderChildTask: true,
                  models: [{ id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" }],
                  constraints: [],
                  quota: { windows: [{ remainingPercent: 98 }] },
                },
              ],
            } as never),
          delegateTask: (_scope, input) => {
            delegatedTargets.push({
              providerInstanceId: input.target?.providerInstanceId,
              model: input.target?.model,
              silent: input.silent,
            });
            return Effect.succeed({
              taskId,
              childThreadId,
              link: `[Tandem Tail](t3-thread://v2/env/${childThreadId})`,
              status: "running",
            } as never);
          },
          sendToThread: (_scope, input) => {
            runCounter += 1;
            const runId = RunId.make(`run-child-${runCounter}`);
            sentMessages.push({
              threadId: input.threadId,
              message: input.message,
              silent: input.silent,
            });
            const notify =
              sentMessages.length === 1
                ? Deferred.succeed(firstBatchDelivered, undefined)
                : input.message.includes("#2081")
                  ? Deferred.succeed(secondBatchDelivered, undefined)
                  : Effect.void;
            return notify.pipe(Effect.as({ delivery: "started", runId } as never));
          },
          waitForThread: (_scope, input) =>
            input.runId === RunId.make("run-child-1")
              ? Deferred.await(releaseFirstRun).pipe(
                  Effect.as({ timedOut: false, status: "completed" } as never),
                )
              : Effect.succeed({ timedOut: false, status: "completed" } as never),
          cancelTask: (_scope, input) => {
            cancelledTasks.push(input.taskId);
            return Effect.succeed({ cancelled: true } as never);
          },
        };
        const mockOrchestrator = Layer.succeed(
          OrchestratorMcpService.OrchestratorMcpService,
          OrchestratorMcpService.OrchestratorMcpService.of(
            orchestratorStub as unknown as OrchestratorMcpService.OrchestratorMcpServiceShape,
          ),
        );

        const scope = {
          thread: { threadId: parentThreadId },
        } as unknown as McpInvocationScope;

        const testLayer = Layer.effect(
          ScribeTailService,
          make({
            scribeBin: "/fake/scribe",
            spawnTail: () => fakeHandle,
            syncCliContext: (_bin, name, state) => {
              syncedContexts.push({ name, flags: state.flags });
            },
            batchQuietMs: 5,
            batchMaxWaitMs: 200,
          }),
        ).pipe(Layer.provide(mockOrchestrator));

        yield* Effect.gen(function* () {
          const svc = yield* ScribeTailService;

          const help = yield* svc.help();
          expect(help.guide).toBe(SCRIBE_TAIL_HELP_GUIDE);

          const rejected = yield* Effect.flip(svc.start(scope, { model: "gemini-4-flash" }));
          expect(rejected.message).toMatch(/Hydrogen floor/);

          const started = yield* svc.start(scope, {
            context: "Chatting with TJ",
            flags: ["dark mode"],
            logTo: ["issues:#3238"],
          });
          expect(started.active).toBe(true);
          expect(started.model).toBe("gemini-4-hydrogen");
          expect(started.childThreadId).toBe(childThreadId);
          expect(started.heartbeatSeconds).toBe(0);
          expect(started.watcherPid).toBe(42424);
          expect(delegatedTargets).toEqual([
            {
              providerInstanceId: "antigravity_2",
              model: "gemini-4-hydrogen",
              silent: true,
            },
          ]);
          expect(sentMessages).toHaveLength(0);

          lineCallback?.(
            JSON.stringify({
              type: "record",
              record: {
                kind: "segment.final",
                index: 2080,
                speaker: "🎩",
                text: "Flag dark mode and Foldkit",
                at: "2026-12-10T09:30:00.000-05:00",
              },
            }),
          );
          lineCallback?.(JSON.stringify({ type: "heartbeat", cursor: 11540 }));

          yield* Deferred.await(firstBatchDelivered);
          expect(sentMessages).toHaveLength(1);
          expect(sentMessages[0]?.threadId).toBe(childThreadId);
          expect(sentMessages[0]?.silent).toBe(true);
          expect(sentMessages[0]?.message).toContain("#2080");
          expect(sentMessages[0]?.message).toContain("Flag dark mode and Foldkit");

          // While batch #1 is in flight, multiple speech lines must coalesce into ONE follow-up batch.
          lineCallback?.(
            JSON.stringify({
              type: "record",
              record: {
                kind: "segment.final",
                index: 2081,
                speaker: "🎩",
                text: "First buffered line while busy",
                at: "2026-12-10T09:30:05.000-05:00",
              },
            }),
          );
          lineCallback?.(
            JSON.stringify({
              type: "record",
              record: {
                kind: "segment.final",
                index: 2082,
                speaker: "🎩",
                text: "Second buffered line while busy",
                at: "2026-12-10T09:30:08.000-05:00",
              },
            }),
          );
          expect(sentMessages).toHaveLength(1);

          yield* Deferred.succeed(releaseFirstRun, undefined);
          yield* Deferred.await(secondBatchDelivered);
          expect(sentMessages).toHaveLength(2);
          expect(sentMessages[1]?.silent).toBe(true);
          expect(sentMessages[1]?.message).toContain("#2081");
          expect(sentMessages[1]?.message).toContain("#2082");

          const updated = yield* svc.update(scope, {
            flags: ["dark mode", "Foldkit"],
            logTo: ["issues:#3238", "handoff"],
          });
          expect(updated.flags).toEqual(["dark mode", "Foldkit"]);
          expect(updated.batchesDelivered).toBe(2);
          expect(sentMessages).toHaveLength(3);
          expect(sentMessages[2]?.silent).toBe(true);
          expect(sentMessages[2]?.message).toContain("adaptive context updated");
          expect(syncedContexts.length).toBe(2);

          const status = yield* svc.status(scope);
          expect(status.active).toBe(true);
          expect(status.batchesDelivered).toBe(2);

          const stopped = yield* svc.stop(scope);
          expect(stopped.stopped).toBe(true);
          expect(killed).toBe(true);
          expect(cancelledTasks).toEqual([taskId]);

          const afterStop = yield* svc.status(scope);
          expect(afterStop.active).toBe(false);
        }).pipe(Effect.provide(testLayer));
      }),
  );

  it.effect(
    "guards duplicate recording: all watchers, surfaces early stderr exit, and tears down on thread archive/delete (#4552)",
    () =>
      Effect.gen(function* () {
        const threadA = ThreadId.make("thread-chief-a");
        const threadB = ThreadId.make("thread-captain-b");
        const scopeA = { thread: { threadId: threadA } } as unknown as McpInvocationScope;
        const scopeB = { thread: { threadId: threadB } } as unknown as McpInvocationScope;

        const lifecycleQueue = yield* Queue.unbounded<ScribeTailLifecycleEvent>();
        const cancelledSignal = yield* Queue.unbounded<string>();
        const cancelledTasks: Array<{
          readonly taskId: NodeId;
          readonly reason?: string | undefined;
        }> = [];
        const spawnedArgs: Array<ReadonlyArray<string>> = [];
        const captainKinds = new Map<ThreadId, "chief" | "project" | null>([
          [threadA, "chief"],
          [threadB, "project"],
        ]);
        let killedCount = 0;
        let failNextSpawnWithStderr: string | null = null;
        let holdNextDelegate: {
          readonly started: Deferred.Deferred<void>;
          readonly block: Deferred.Deferred<void>;
        } | null = null;
        let taskSeq = 0;

        const orchestratorStub: Pick<
          OrchestratorMcpService.OrchestratorMcpServiceShape,
          "capabilities" | "delegateTask" | "sendToThread" | "waitForThread" | "cancelTask"
        > = {
          capabilities: () =>
            Effect.succeed({
              providers: [
                {
                  providerInstanceId: ProviderInstanceId.make("antigravity_1"),
                  driverKind: "antigravity",
                  displayName: "Antigravity",
                  canRunChildTask: true,
                  canRunCrossProviderChildTask: true,
                  models: [{ id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" }],
                  constraints: [],
                  quota: { windows: [{ remainingPercent: 90 }] },
                },
              ],
            } as never),
          delegateTask: () => {
            const held = holdNextDelegate;
            holdNextDelegate = null;
            taskSeq += 1;
            const childId = ThreadId.make(`thread-child-${taskSeq}`);
            const result = {
              taskId: NodeId.make(`task-${taskSeq}`),
              childThreadId: childId,
              link: `t3-thread://v2/env/${childId}`,
              status: "running",
            } as never;
            return held === null
              ? Effect.succeed(result)
              : Deferred.succeed(held.started, undefined).pipe(
                  Effect.andThen(Deferred.await(held.block)),
                  Effect.as(result),
                );
          },
          sendToThread: () =>
            Effect.succeed({ delivery: "started", runId: RunId.make("run-1") } as never),
          waitForThread: () => Effect.succeed({ timedOut: false, status: "completed" } as never),
          cancelTask: (_scope, input) => {
            cancelledTasks.push({ taskId: input.taskId, reason: input.reason });
            Queue.offerUnsafe(cancelledSignal, input.reason ?? "");
            return Effect.succeed({ cancelled: true } as never);
          },
        };

        const testLayer = Layer.effect(
          ScribeTailService,
          make({
            scribeBin: "/fake/scribe",
            spawnTail: (_bin, args) => {
              spawnedArgs.push(args);
              const stderrToFail = failNextSpawnWithStderr;
              failNextSpawnWithStderr = null;
              return {
                pid: 51515,
                onLine: () => {},
                onStderr: (cb) => {
                  if (stderrToFail !== null) cb(stderrToFail);
                },
                onExit: (cb) => {
                  if (stderrToFail !== null) cb(2, stderrToFail);
                },
                kill: () => {
                  killedCount += 1;
                },
              };
            },
            syncCliContext: () => {},
            resolveThreadCaptainKind: (id) => Effect.succeed(captainKinds.get(id) ?? null),
            lifecycleEvents: Stream.fromQueue(lifecycleQueue),
            batchQuietMs: 5,
            batchMaxWaitMs: 100,
          }),
        ).pipe(
          Layer.provide(
            Layer.succeed(
              OrchestratorMcpService.OrchestratorMcpService,
              OrchestratorMcpService.OrchestratorMcpService.of(
                orchestratorStub as unknown as OrchestratorMcpService.OrchestratorMcpServiceShape,
              ),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const svc = yield* ScribeTailService;

          // 1. Early tail process exit surfaces captured stderr and leaves no active watcher or leaked child task.
          failNextSpawnWithStderr = "fatal: unknown recording id 'bogus-999'";
          const earlyFail = yield* Effect.flip(svc.start(scopeA, { recording: "bogus-999" }));
          expect(earlyFail.code).toBe("orchestration_error");
          expect(earlyFail.message).toContain("fatal: unknown recording id 'bogus-999'");
          expect((yield* svc.status(scopeA)).active).toBe(false);

          // 2. Start recording: "all" on threadA, then verify threadB is blocked from spawning a duplicate "all" watcher.
          const startedAll = yield* svc.start(scopeA, { recording: "all" });
          expect(startedAll.active).toBe(true);
          expect(startedAll.recording).toBe("all");
          expect(spawnedArgs.at(-1)).toEqual([
            "tail",
            "--recording",
            "all",
            "--lines",
            "0",
            "--json",
          ]);

          const duplicateAll = yield* Effect.flip(svc.start(scopeB, { recording: "all" }));
          expect(duplicateAll.code).toBe("invalid_request");
          expect(duplicateAll.message).toContain(threadA);

          // 3. Archiving threadA automatically stops its watcher, cancels its child task, and frees recording: "all".
          yield* Queue.offer(lifecycleQueue, { type: "thread.archived", threadId: threadA });
          const archivedReason = yield* Queue.take(cancelledSignal);
          expect(archivedReason).toBe("Thread archived");
          expect((yield* svc.status(scopeA)).active).toBe(false);
          expect(killedCount).toBeGreaterThanOrEqual(2);
          expect(cancelledTasks.some((entry) => entry.reason === "Thread archived")).toBe(true);

          // Now threadB can claim recording: "all", and thread.deleted cleans it up too.
          const bStarted = yield* svc.start(scopeB, { recording: "all" });
          expect(bStarted.active).toBe(true);
          yield* Queue.offer(lifecycleQueue, { type: "thread.deleted", threadId: threadB });
          const deletedReason = yield* Queue.take(cancelledSignal);
          expect(deletedReason).toBe("Thread deleted");
          expect((yield* svc.status(scopeB)).active).toBe(false);
          expect(cancelledTasks.some((entry) => entry.reason === "Thread deleted")).toBe(true);

          // 4. Downgrading a Chief watcher with recording: "all" tears down and frees "all",
          // and demoting a project captain watcher tears down too.
          const chiefAll = yield* svc.start(scopeA, { recording: "all" });
          expect(chiefAll.active).toBe(true);
          yield* Queue.offer(lifecycleQueue, {
            type: "thread.tool-overrides-updated",
            threadId: threadA,
            payload: { captain: { promotedAt: "2026-12-29T12:00:00.000Z" as never } },
          });
          const downgradedReason = yield* Queue.take(cancelledSignal);
          expect(downgradedReason).toBe(
            "Chief of captains downgraded while tailing all recordings",
          );
          expect((yield* svc.status(scopeA)).active).toBe(false);

          const bCurrent = yield* svc.start(scopeB, { recording: "current" });
          expect(bCurrent.active).toBe(true);
          yield* Queue.offer(lifecycleQueue, {
            type: "thread.tool-overrides-updated",
            threadId: threadB,
            payload: { captain: null },
          });
          const demotedReason = yield* Queue.take(cancelledSignal);
          expect(demotedReason).toBe("Captain demoted");
          expect((yield* svc.status(scopeB)).active).toBe(false);

          // 5. Interrupting start mid-delegateTask kills the spawned tail process and releases recording: "all".
          const killsBeforeInterrupt = killedCount;
          const startedDelegate = yield* Deferred.make<void>();
          const blockDelegate = yield* Deferred.make<void>();
          holdNextDelegate = { started: startedDelegate, block: blockDelegate };
          const startFiber = yield* Effect.forkChild(svc.start(scopeA, { recording: "all" }));
          yield* Deferred.await(startedDelegate);
          yield* Fiber.interrupt(startFiber);
          expect(killedCount).toBe(killsBeforeInterrupt + 1);
          expect((yield* svc.status(scopeA)).active).toBe(false);

          // Because allRecordingOwner was released on interrupt, threadB can claim recording: "all" immediately.
          captainKinds.set(threadB, "chief");
          const reclaimed = yield* svc.start(scopeB, { recording: "all" });
          expect(reclaimed.active).toBe(true);
          yield* svc.stop(scopeB);
        }).pipe(Effect.provide(testLayer));
      }),
  );

  it.effect(
    "invokes tandem app read tail when configured with the tandem CLI binary while preserving legacy scribe fallback",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread-tandem-bin");
        const scope = { thread: { threadId } } as unknown as McpInvocationScope;
        const spawnedCalls: Array<{ bin: string; args: ReadonlyArray<string> }> = [];
        const delegatedTitles: Array<string> = [];

        const orchestratorStub: Pick<
          OrchestratorMcpService.OrchestratorMcpServiceShape,
          "capabilities" | "delegateTask" | "sendToThread" | "waitForThread" | "cancelTask"
        > = {
          capabilities: () =>
            Effect.succeed({
              providers: [
                {
                  providerInstanceId: ProviderInstanceId.make("antigravity_1"),
                  driverKind: "antigravity",
                  displayName: "Antigravity",
                  canRunChildTask: true,
                  canRunCrossProviderChildTask: true,
                  models: [{ id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" }],
                  constraints: [],
                  quota: { windows: [{ remainingPercent: 90 }] },
                },
              ],
            } as never),
          delegateTask: (_scope, input) => {
            if (input.title) delegatedTitles.push(input.title);
            return Effect.succeed({
              taskId: NodeId.make("task-tandem-1"),
              childThreadId: ThreadId.make("thread-child-tandem-1"),
              link: "t3-thread://v2/env/thread-child-tandem-1",
              status: "running",
            } as never);
          },
          sendToThread: () =>
            Effect.succeed({ delivery: "started", runId: RunId.make("run-1") } as never),
          waitForThread: () => Effect.succeed({ timedOut: false, status: "completed" } as never),
          cancelTask: () => Effect.succeed({ cancelled: true } as never),
        };

        const testLayer = Layer.effect(
          ScribeTailService,
          make({
            scribeBin: "/Users/example/.local/bin/tandem",
            spawnTail: (bin, args) => {
              spawnedCalls.push({ bin, args });
              return {
                pid: 61616,
                onLine: () => {},
                onExit: () => {},
                kill: () => {},
              };
            },
            syncCliContext: () => {},
            batchQuietMs: 5,
            batchMaxWaitMs: 100,
          }),
        ).pipe(
          Layer.provide(
            Layer.succeed(
              OrchestratorMcpService.OrchestratorMcpService,
              OrchestratorMcpService.OrchestratorMcpService.of(
                orchestratorStub as unknown as OrchestratorMcpService.OrchestratorMcpServiceShape,
              ),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const svc = yield* ScribeTailService;
          const started = yield* svc.start(scope, { recording: "current" });
          expect(started.active).toBe(true);
          expect(spawnedCalls).toEqual([
            {
              bin: "/Users/example/.local/bin/tandem",
              args: ["app", "read", "tail", "--recording", "current", "--lines", "0", "--json"],
            },
          ]);
          expect(delegatedTitles).toEqual(["Tandem Tail (current)"]);
          yield* svc.stop(scope);
        }).pipe(Effect.provide(testLayer));
      }),
  );
});
