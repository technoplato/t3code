import { describe, expect, it } from "@effect/vitest";
import { NodeId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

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
  selectHydrogenProvider,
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
      state: { context: null, flags: [], logTo: [], heartbeatSeconds: 75 },
    });
    expect(prompt).toContain("Do NOT run polling loops");
    expect(prompt).toContain("standing rule, behavioral transform");
    expect(prompt).toContain('threadId: "thread-a"');
  });

  it.effect(
    "runs full lifecycle: start -> 0-token local watcher -> child batch -> adaptive update -> status -> stop",
    () =>
      Effect.gen(function* () {
        const parentThreadId = ThreadId.make("thread-parent-a");
        const childThreadId = ThreadId.make("thread-child-hydrogen");
        const taskId = NodeId.make("node-child-task-1");

        const firstBatchDelivered = yield* Deferred.make<void>();
        const sentMessages: Array<{ threadId: ThreadId; message: string }> = [];
        const cancelledTasks: Array<NodeId> = [];
        const delegatedTargets: Array<{
          providerInstanceId?: string | undefined;
          model?: string | undefined;
        }> = [];
        const syncedContexts: Array<{ name: string; flags: ReadonlyArray<string> }> = [];
        let killed = false;
        let lineCallback: ((line: string) => void) | undefined;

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

        const mockOrchestrator = Layer.mock(OrchestratorMcpService.OrchestratorMcpService)({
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
            });
            return Effect.succeed({
              taskId,
              childThreadId,
              link: `[Scribe Tail](t3-thread://v2/env/${childThreadId})`,
              status: "running",
            } as never);
          },
          sendToThread: (_scope, input) => {
            sentMessages.push({ threadId: input.threadId, message: input.message });
            return Deferred.succeed(firstBatchDelivered, undefined).pipe(
              Effect.as({ delivery: "steered" } as never),
            );
          },
          cancelTask: (_scope, input) => {
            cancelledTasks.push(input.taskId);
            return Effect.succeed({ cancelled: true } as never);
          },
        });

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
          expect(started.watcherPid).toBe(42424);
          expect(delegatedTargets).toEqual([
            { providerInstanceId: "antigravity_2", model: "gemini-4-hydrogen" },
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
          expect(sentMessages[0]?.message).toContain("#2080");
          expect(sentMessages[0]?.message).toContain("Flag dark mode and Foldkit");

          const updated = yield* svc.update(scope, {
            flags: ["dark mode", "Foldkit"],
            logTo: ["issues:#3238", "handoff"],
          });
          expect(updated.flags).toEqual(["dark mode", "Foldkit"]);
          expect(updated.batchesDelivered).toBe(1);
          expect(sentMessages).toHaveLength(2);
          expect(sentMessages[1]?.message).toContain("adaptive context updated");
          expect(syncedContexts.length).toBe(2);

          const status = yield* svc.status(scope);
          expect(status.active).toBe(true);
          expect(status.batchesDelivered).toBe(1);

          const stopped = yield* svc.stop(scope);
          expect(stopped.stopped).toBe(true);
          expect(killed).toBe(true);
          expect(cancelledTasks).toEqual([taskId]);

          const afterStop = yield* svc.status(scope);
          expect(afterStop.active).toBe(false);
        }).pipe(Effect.provide(testLayer));
      }),
  );
});
