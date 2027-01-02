import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  FocusedThreadSnapshot,
  FocusedThreadTandemListen,
} from "@t3tools/contracts/background";
import type { RemoteOpenDevice, RemoteOpenThreadInput } from "@t3tools/contracts/remoteOpen";
import type {
  TandemListenDiskSnapshot,
  TandemListenStreamEvent,
} from "@t3tools/contracts/tandemListen";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as ClientViewExport from "../background/ClientViewExport.ts";
import { emptyFocusedThreadSnapshot } from "../background/focusedThreadProjection.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as RemoteOpenService from "../remoteOpen/RemoteOpenService.ts";
import {
  TandemListenService,
  makeWithOptions,
  parseTandemTailStreamLine,
  type TandemTailProcessHandle,
} from "./TandemListenService.ts";

const envId = EnvironmentId.make("env-test-tandem");
const threadA = ThreadId.make("thread-a");
const captainSilviaId = ThreadId.make("thread-captain-silvia");
const captainTandemId = ThreadId.make("thread-captain-tandem");
const captainChiefId = ThreadId.make("thread-captain-chief");
const projectSilviaId = ProjectId.make("proj-silvia");
const projectTandemId = ProjectId.make("proj-tandem");
const projectGeneralId = ProjectId.make("proj-general");

function makeFocusedSnapshot(
  threadId: ThreadId | null,
  options?: {
    readonly appActive?: boolean;
    readonly visible?: boolean;
    readonly clientId?: string;
  },
): FocusedThreadSnapshot {
  const base = emptyFocusedThreadSnapshot({
    environmentId: envId,
    serverPid: 1234,
    nowMs: 1_700_000_000_000,
  });
  if (threadId === null) return base;
  return {
    ...base,
    focusedThreadId: threadId,
    threadUri: `t3-thread://v2/${envId}/${threadId}`,
    appActive: options?.appActive ?? true,
    visible: options?.visible ?? true,
    device: {
      clientId: options?.clientId ?? "mobile-iphone-1",
      deviceName: "iPhone",
      formFactor: "phone",
      os: "iOS",
    },
  };
}

function makeFakeTailHarness() {
  const spawnedCalls: Array<{ readonly bin: string; readonly args: ReadonlyArray<string> }> = [];
  const lineHandlers: Array<(line: string) => void> = [];
  const exitHandlers: Array<(code: number | null, stderr?: string) => void> = [];
  let killCount = 0;

  const spawnTail = (bin: string, args: ReadonlyArray<string>): TandemTailProcessHandle => {
    spawnedCalls.push({ bin, args });
    const myLineHandlers: Array<(line: string) => void> = [];
    const myExitHandlers: Array<(code: number | null, stderr?: string) => void> = [];
    return {
      pid: 9990 + spawnedCalls.length,
      onLine: (cb) => {
        myLineHandlers.push(cb);
        lineHandlers.push(cb);
      },
      onExit: (cb) => {
        myExitHandlers.push(cb);
        exitHandlers.push(cb);
      },
      kill: () => {
        killCount += 1;
      },
    };
  };

  return {
    spawnTail,
    spawnedCalls,
    emitLine: (payload: unknown) => {
      const raw = typeof payload === "string" ? payload : JSON.stringify(payload);
      const latest = lineHandlers.at(-1);
      latest?.(raw);
    },
    emitExit: (code: number | null, stderr?: string) => {
      const latest = exitHandlers.at(-1);
      latest?.(code, stderr);
    },
    getKillCount: () => killCount,
  };
}

describe("TandemListenService", () => {
  it("parses Tandem --dedup NDJSON envelopes and direct records", () => {
    const parsed = parseTandemTailStreamLine(
      JSON.stringify({
        type: "record",
        recording: "d92e9aac-701b-430f-9545-051d0a7d10aa",
        folder: "655 — 2027-01-01 — d92e9aac",
        device: "phone",
        record: {
          kind: "segment.final",
          segment: "01a2d4ec-b506-7d5d-8e11-0516eed0894c",
          index: 2776,
          start: 23742.83,
          speaker: "🎩",
          text: "Hello from Tandem",
          at: "2027-01-02T05:43:30.000Z",
        },
      }),
    );
    expect(parsed).toEqual({
      kind: "segment.final",
      recording: "d92e9aac-701b-430f-9545-051d0a7d10aa",
      folder: "655 — 2027-01-01 — d92e9aac",
      device: "phone",
      segmentId: "01a2d4ec-b506-7d5d-8e11-0516eed0894c",
      index: 2776,
      startSeconds: 23742.83,
      speaker: "🎩",
      text: "Hello from Tandem",
      at: "2027-01-02T05:43:30.000Z",
    });
  });

  it.effect(
    "runs start -> speaker filter -> dual-mic dedup -> stop+send -> focused-thread state update",
    () =>
      Effect.gen(function* () {
        const tail = makeFakeTailHarness();
        const focusedStates: Array<FocusedThreadTandemListen | null> = [];
        const diskSnapshots: Array<TandemListenDiskSnapshot> = [];
        const sentMessages: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];

        const layer = Layer.effect(
          TandemListenService,
          makeWithOptions({
            tandemBin: "/Users/test/.local/bin/tandem",
            checkAvailable: () => true,
            readSelfSpeakerLabels: () => new Set(["🎩"]),
            spawnTail: tail.spawnTail,
            enableFsWatch: false,
            writeDiskSnapshot: (snapshot) => {
              diskSnapshots.push(snapshot);
            },
          }),
        ).pipe(
          Layer.provide(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-tandem-listen-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
          ),
          Layer.provide(
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getEnvironmentId: Effect.succeed(envId),
            } as unknown as ServerEnvironment.ServerEnvironment["Service"]),
          ),
          Layer.provide(
            Layer.succeed(ClientViewExport.ClientViewExport, {
              enabled: true,
              reportClientActivity: () => Effect.void,
              removeRpcClient: () => Effect.void,
              setTandemListenState: (state) =>
                Effect.sync(() => {
                  focusedStates.push(state);
                }),
              getFocusedThread: Effect.succeed(makeFocusedSnapshot(threadA)),
              streamFocusedThread: Stream.empty,
            }),
          ),
          Layer.provide(
            Layer.succeed(RemoteOpenService.RemoteOpenService, {
              ...RemoteOpenService.RemoteOpenService.defaultValue(),
            }),
          ),
          Layer.provide(
            Layer.succeed(ThreadManagementService.ThreadManagementService, {
              getThreadShell: (id: ThreadId) =>
                Effect.succeed(
                  id === threadA
                    ? {
                        id: threadA,
                        projectId: projectGeneralId,
                        deletedAt: null,
                        archivedAt: null,
                      }
                    : null,
                ),
              sendToThread: (input: {
                readonly projectId: ProjectId;
                readonly threadId: ThreadId;
                readonly messageId: MessageId;
                readonly text: string;
                readonly createdBy: string;
                readonly creationSource: string;
              }) =>
                Effect.sync(() => {
                  expect(input.projectId).toBe(projectGeneralId);
                  expect(input.createdBy).toBe("user");
                  expect(input.creationSource).toBe("server");
                  sentMessages.push({ threadId: input.threadId, text: input.text });
                  return {
                    message: { id: input.messageId },
                    run: { id: RunId.make("run-tandem-1") },
                    delivery: "started" as const,
                  };
                }),
            } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
          ),
        );

        yield* Effect.gen(function* () {
          const service = yield* TandemListenService;
          // Spawns with `--dedup --lines 0 --json` by default.
          expect(tail.spawnedCalls).toEqual([
            {
              bin: "/Users/test/.local/bin/tandem",
              args: ["app", "read", "tail", "--dedup", "--lines", "0", "--json"],
            },
          ]);

          const eventsQueue = yield* Queue.unbounded<TandemListenStreamEvent>();
          const streamFiber = yield* service.streamEvents.pipe(
            Stream.runForEach((event) => Queue.offer(eventsQueue, event).pipe(Effect.asVoid)),
            Effect.forkScoped,
          );
          const initialEvent = yield* Queue.take(eventsQueue);
          expect(initialEvent.type).toBe("snapshot");
          if (initialEvent.type === "snapshot") {
            expect(initialEvent.status.available).toBe(true);
            expect(initialEvent.status.active).toBe(false);
          }

          const started = yield* service.start({
            threadId: threadA,
            clientId: "mobile-iphone-1",
            autoSend: true,
          });
          expect(started.active).toBe(true);
          expect(started.threadId).toBe(threadA);
          expect(focusedStates.at(-1)).toMatchObject({ active: true, threadId: threadA });
          expect(diskSnapshots.at(-1)).toMatchObject({ active: true, threadId: threadA });
          yield* Queue.take(eventsQueue); // start snapshot

          // Other speaker & system audio & replay must be ignored.
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-sys",
              index: 100,
              speaker: "system audio: t3",
              text: "Ignore system audio",
            },
          });
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-other",
              index: 101,
              speaker: "Mrs Rachel",
              text: "Ignore other speaker",
            },
          });
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-replay",
              index: 102,
              speaker: "🎩",
              replay: true,
              text: "Ignore replay",
            },
          });

          // First valid spoken line from phone.
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            folder: "655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-1",
              index: 2776,
              start: 100.5,
              speaker: "🎩",
              text: "Let's listen to music and refactor the header.",
              at: "2027-01-02T05:43:30.000Z",
            },
          });
          const firstAppended = yield* Queue.take(eventsQueue);
          expect(firstAppended.type).toBe("line.appended");
          if (firstAppended.type === "line.appended") {
            expect(firstAppended.line.text).toBe("Let's listen to music and refactor the header.");
          }

          // Dual-mic echo from Mac recording within window must be deduplicated.
          tail.emitLine({
            type: "record",
            recording: "rec-657",
            folder: "657",
            device: "desktop",
            record: {
              kind: "segment.final",
              segment: "seg-1-mac",
              index: 50,
              start: 100.7,
              speaker: "🎩",
              text: "let's listen to music and refactor the header",
              at: "2027-01-02T05:43:31.000Z",
            },
          });

          // Second distinct line.
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            folder: "655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-2",
              index: 2777,
              start: 105.0,
              speaker: "🎩",
              text: "Keep the button right next to the mic.",
              at: "2027-01-02T05:43:35.000Z",
            },
          });
          const secondAppended = yield* Queue.take(eventsQueue);
          expect(secondAppended.type).toBe("line.appended");

          const statusMid = yield* service.status;
          expect(statusMid.lines.map((l) => l.text)).toEqual([
            "Let's listen to music and refactor the header.",
            "Keep the button right next to the mic.",
          ]);

          // Stop + send dispatches one message with Tandem provenance link.
          const stopped = yield* service.stop({ threadId: threadA, send: true });
          expect(stopped.stopped).toBe(true);
          expect(stopped.sent).toBe(true);
          expect(stopped.lineCount).toBe(2);
          expect(stopped.runId).toBe(RunId.make("run-tandem-1"));
          expect(sentMessages).toHaveLength(1);
          expect(sentMessages[0]?.threadId).toBe(threadA);
          expect(sentMessages[0]?.text).toContain(
            "Let's listen to music and refactor the header. Keep the button right next to the mic.",
          );
          expect(sentMessages[0]?.text).toContain("[Tandem #2776–#2777]");
          expect(focusedStates.at(-1)).toEqual({
            active: false,
            threadId: null,
            startedAt: null,
          });

          yield* Fiber.interrupt(streamFiber);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "handles hands-free voice commands ('listen', 'stop', 'go to captain <name>') and falls back gracefully when --dedup is unsupported",
    () =>
      Effect.gen(function* () {
        const tail = makeFakeTailHarness();
        const openedThreads: Array<RemoteOpenThreadInput> = [];
        const sentMessages: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];
        const sentDeferred = yield* Deferred.make<void>();
        const openedDeferred = yield* Deferred.make<void>();

        const iphoneDevice: RemoteOpenDevice = {
          id: "iphone",
          label: "iPhone",
          platform: "ios",
          connected: true,
          installed: true,
          status: "connected",
          installedBuildId: "test",
          installedAt: null,
          connectedClientIds: ["mobile-iphone-1"],
          aliases: ["iphone", "phone"],
        };

        const layer = Layer.effect(
          TandemListenService,
          makeWithOptions({
            tandemBin: "/Users/test/.local/bin/tandem",
            checkAvailable: () => true,
            readSelfSpeakerLabels: () => new Set(["🎩"]),
            spawnTail: tail.spawnTail,
            enableFsWatch: false,
            writeDiskSnapshot: () => {},
          }),
        ).pipe(
          Layer.provide(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-tandem-voice-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
          ),
          Layer.provide(
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getEnvironmentId: Effect.succeed(envId),
            } as unknown as ServerEnvironment.ServerEnvironment["Service"]),
          ),
          Layer.provide(
            Layer.succeed(ClientViewExport.ClientViewExport, {
              enabled: true,
              reportClientActivity: () => Effect.void,
              removeRpcClient: () => Effect.void,
              setTandemListenState: () => Effect.void,
              getFocusedThread: Effect.succeed(
                makeFocusedSnapshot(threadA, { clientId: "mobile-iphone-1" }),
              ),
              streamFocusedThread: Stream.empty,
            }),
          ),
          Layer.provide(
            Layer.succeed(RemoteOpenService.RemoteOpenService, {
              ...RemoteOpenService.RemoteOpenService.defaultValue(),
              listDevices: Effect.succeed([iphoneDevice]),
              openThread: (input) =>
                Effect.gen(function* () {
                  openedThreads.push(input);
                  yield* Deferred.succeed(openedDeferred, undefined);
                  return {
                    ok: true,
                    deviceId: input.deviceId,
                    deviceLabel: "iPhone",
                    transport: "websocket" as const,
                    detail: "Opened on iPhone",
                  };
                }),
            }),
          ),
          Layer.provide(
            Layer.succeed(ProjectStore.ProjectStoreV2, {
              list: () =>
                Effect.succeed([
                  { projectId: projectSilviaId, title: "silvia" },
                  { projectId: projectTandemId, title: "scribe" },
                  { projectId: projectGeneralId, title: "general" },
                ]),
            } as unknown as ProjectStore.ProjectStoreV2["Service"]),
          ),
          Layer.provide(
            Layer.succeed(ThreadManagementService.ThreadManagementService, {
              getThreadShell: () =>
                Effect.succeed({
                  id: threadA,
                  projectId: projectGeneralId,
                  deletedAt: null,
                  archivedAt: null,
                }),
              listProjectThreads: () =>
                Effect.succeed([
                  {
                    id: captainSilviaId,
                    projectId: projectSilviaId,
                    title: "Captain Silvia",
                    isCaptain: true,
                    captainKind: "project",
                  },
                  {
                    id: captainTandemId,
                    projectId: projectTandemId,
                    title: "Captain Tandem",
                    isCaptain: true,
                    captainKind: "project",
                  },
                  {
                    id: captainChiefId,
                    projectId: projectGeneralId,
                    title: "Captain of Captains",
                    isCaptain: true,
                    captainKind: "chief",
                  },
                ]),
              sendToThread: (input: {
                readonly projectId: ProjectId;
                readonly threadId: ThreadId;
                readonly messageId: MessageId;
                readonly text: string;
              }) =>
                Effect.gen(function* () {
                  sentMessages.push({ threadId: input.threadId, text: input.text });
                  yield* Deferred.succeed(sentDeferred, undefined);
                  return {
                    message: { id: input.messageId },
                    run: { id: RunId.make("run-voice-1") },
                    delivery: "started" as const,
                  };
                }),
            } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
          ),
        );

        yield* Effect.gen(function* () {
          const service = yield* TandemListenService;
          // Simulate an older tandem binary rejecting `--dedup`: service must immediately fall back to `--recording all`.
          tail.emitExit(2, "unknown option: --dedup");
          expect(tail.spawnedCalls).toHaveLength(2);
          expect(tail.spawnedCalls[1]?.args).toEqual([
            "app",
            "read",
            "tail",
            "--recording",
            "all",
            "--lines",
            "0",
            "--json",
          ]);

          const eventsQueue = yield* Queue.unbounded<TandemListenStreamEvent>();
          const streamFiber = yield* service.streamEvents.pipe(
            Stream.runForEach((event) => Queue.offer(eventsQueue, event).pipe(Effect.asVoid)),
            Effect.forkScoped,
          );
          yield* Queue.take(eventsQueue); // initial inactive snapshot

          // Saying "listen" as a whole line starts Listen on the focused thread (and excludes "listen").
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-cmd-listen",
              index: 10,
              speaker: "🎩",
              text: "Listen.",
            },
          });
          const startEvent = yield* Queue.take(eventsQueue);
          expect(startEvent.type).toBe("snapshot");
          if (startEvent.type === "snapshot") {
            expect(startEvent.status.active).toBe(true);
            expect(startEvent.status.threadId).toBe(threadA);
            expect(startEvent.status.lines).toEqual([]);
          }

          // Speak content line.
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-body-1",
              index: 11,
              speaker: "🎩",
              text: "Ship the mobile composer fix.",
            },
          });
          const bodyEvent = yield* Queue.take(eventsQueue);
          expect(bodyEvent.type).toBe("line.appended");

          // Saying "stop" as a whole line ends Listen and sends (and excludes "stop").
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-cmd-stop",
              index: 12,
              speaker: "🎩",
              text: "Stop!",
            },
          });
          yield* Deferred.await(sentDeferred);
          expect(sentMessages).toHaveLength(1);
          expect(sentMessages[0]?.text).toContain("Ship the mobile composer fix.");
          expect(sentMessages[0]?.text).not.toContain("Listen");
          expect(sentMessages[0]?.text).not.toContain("Stop");

          // Saying "go to Captain Silvia" opens Captain Silvia on the focused iPhone via RemoteOpenService.
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-nav-silvia",
              index: 13,
              speaker: "🎩",
              text: "Okay, go to Captain Silvia.",
            },
          });
          yield* Deferred.await(openedDeferred);
          expect(openedThreads).toEqual([
            {
              deviceId: "iphone",
              threadId: captainSilviaId,
              environmentId: envId,
            },
          ]);

          yield* Fiber.interrupt(streamFiber);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("hides availability and rejects start when no Tandem recording is live", () =>
    Effect.gen(function* () {
      const tail = makeFakeTailHarness();
      const layer = Layer.effect(
        TandemListenService,
        makeWithOptions({
          tandemBin: "/nonexistent/tandem",
          checkAvailable: () => false,
          spawnTail: tail.spawnTail,
          enableFsWatch: false,
          writeDiskSnapshot: () => {},
        }),
      ).pipe(
        Layer.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-tandem-unavail-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
        ),
        Layer.provide(
          Layer.succeed(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(envId),
          } as unknown as ServerEnvironment.ServerEnvironment["Service"]),
        ),
        Layer.provide(
          Layer.succeed(
            ClientViewExport.ClientViewExport,
            ClientViewExport.ClientViewExport.defaultValue(),
          ),
        ),
        Layer.provide(
          Layer.succeed(
            RemoteOpenService.RemoteOpenService,
            RemoteOpenService.RemoteOpenService.defaultValue(),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const service = yield* TandemListenService;
        expect(tail.spawnedCalls).toHaveLength(0);
        const status = yield* service.status;
        expect(status.available).toBe(false);
        const startResult = yield* service.start({ threadId: threadA }).pipe(Effect.result);
        expect(startResult._tag).toBe("Failure");
        if (startResult._tag === "Failure") {
          expect(startResult.failure.reason).toBe("unavailable");
        }
      }).pipe(Effect.provide(layer));
    }),
  );
});
