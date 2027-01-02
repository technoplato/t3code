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
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import * as ClientViewExport from "../background/ClientViewExport.ts";
import { emptyFocusedThreadSnapshot } from "../background/focusedThreadProjection.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as McpToolAccessTestkit from "../mcp/McpToolAccess.testkit.ts";
import * as TandemListenHandlers from "../mcp/toolkits/tandemListen/handlers.ts";
import { TandemListenToolkit } from "../mcp/toolkits/tandemListen/tools.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as RemoteOpenService from "../remoteOpen/RemoteOpenService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  TandemListenService,
  extractSelfSpeakerPolicyFromMeta,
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
          // Spawns with `--dedup --kinds segment.final,segment.revised,speakers --lines 0 --json`.
          expect(tail.spawnedCalls).toEqual([
            {
              bin: "/Users/test/.local/bin/tandem",
              args: [
                "app",
                "read",
                "tail",
                "--dedup",
                "--kinds",
                "segment.final,segment.revised,speakers",
                "--lines",
                "0",
                "--json",
              ],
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

          // Other diarized speakers, unlabeled speech, system audio, and replays must be ignored even with byHim: true.
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-sys",
              index: 100,
              speaker: "system audio: t3",
              his: true,
              text: "Ignore system audio",
            },
          });
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-other-diarized",
              index: 101,
              speaker: "speaker 2",
              byHim: true,
              text: "Ignore other diarized speaker",
            },
          });
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-blank",
              index: 102,
              speaker: "",
              byHim: true,
              text: "Ignore unlabeled speaker",
            },
          });
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-other",
              index: 103,
              speaker: "Mrs Rachel",
              byHim: true,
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
              index: 104,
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
            "--kinds",
            "segment.final,segment.revised,speakers",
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

  it("extracts strict multi-speaker vs solo self-speaker policies from meta.json", () => {
    const multiSpeakerPolicy = extractSelfSpeakerPolicyFromMeta({
      speakers: [
        { id: -10000, label: "system audio: Safari" },
        { id: 0, label: "speaker 0" },
        { id: 1, label: "🎩", his: true },
        { id: 2, label: "speaker 2" },
        { id: 12, label: "speaker 12 (🎩?)", guessesHim: true },
      ],
    });
    expect(multiSpeakerPolicy.allowUnlabeledFallback).toBe(false);
    expect([...multiSpeakerPolicy.labels]).toEqual(["🎩", "speaker 12 (🎩?)"]);

    const multiUnidentifiedPolicy = extractSelfSpeakerPolicyFromMeta({
      speakers: [
        { id: 0, label: "speaker 0" },
        { id: 1, label: "speaker 1" },
      ],
    });
    expect(multiUnidentifiedPolicy.allowUnlabeledFallback).toBe(false);
    expect(multiUnidentifiedPolicy.labels.size).toBe(0);

    const soloPolicy = extractSelfSpeakerPolicyFromMeta({
      speakers: [
        { id: -10000, label: "system audio: Safari" },
        { id: 0, label: "speaker 0" },
      ],
    });
    expect(soloPolicy.allowUnlabeledFallback).toBe(true);
    expect([...soloPolicy.labels]).toEqual(["speaker 0"]);
  });

  it.effect(
    "enforces ServerSettings tandemListenEnabled/autoSend, kills subprocess on disable, gates background captain nav, and keeps --dedup on transient crash",
    () =>
      Effect.gen(function* () {
        const tail = makeFakeTailHarness();
        let mirrorLive = true;
        let focusedSnapshot = makeFocusedSnapshot(threadA, {
          appActive: true,
          visible: true,
          clientId: "mobile-iphone-1",
        });
        const openedThreads: Array<RemoteOpenThreadInput> = [];

        const settingsLayer = ServerSettings.layerTest({
          tandemListenEnabled: false,
          tandemListenAutoSend: false,
        });
        const baseLayer = Layer.mergeAll(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-tandem-settings-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
          settingsLayer,
          Layer.succeed(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(envId),
          } as unknown as ServerEnvironment.ServerEnvironment["Service"]),
          Layer.succeed(ClientViewExport.ClientViewExport, {
            enabled: true,
            reportClientActivity: () => Effect.void,
            removeRpcClient: () => Effect.void,
            setTandemListenState: () => Effect.void,
            getFocusedThread: Effect.sync(() => focusedSnapshot),
            streamFocusedThread: Stream.empty,
          }),
          Layer.succeed(RemoteOpenService.RemoteOpenService, {
            ...RemoteOpenService.RemoteOpenService.defaultValue(),
            listDevices: Effect.succeed([
              {
                id: "iphone",
                label: "iPhone",
                platform: "ios" as const,
                connected: true,
                installed: true,
                status: "connected" as const,
                installedBuildId: "test",
                installedAt: null,
                connectedClientIds: ["mobile-iphone-1"],
                aliases: ["iphone"],
              },
            ]),
            openThread: (input) =>
              Effect.sync(() => {
                openedThreads.push(input);
                return {
                  ok: true,
                  deviceId: input.deviceId,
                  deviceLabel: "iPhone",
                  transport: "websocket" as const,
                  detail: "Opened",
                };
              }),
          }),
          Layer.succeed(ProjectStore.ProjectStoreV2, {
            list: () => Effect.succeed([{ projectId: projectSilviaId, title: "silvia" }]),
          } as unknown as ProjectStore.ProjectStoreV2["Service"]),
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
              ]),
            sendToThread: () => Effect.die("autoSend=false must not dispatch sendToThread"),
          } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
        );

        const layer = Layer.effect(
          TandemListenService,
          makeWithOptions({
            tandemBin: "/Users/test/.local/bin/tandem",
            checkAvailable: () => mirrorLive,
            readSelfSpeakerLabels: () => new Set(["🎩"]),
            spawnTail: tail.spawnTail,
            enableFsWatch: false,
            writeDiskSnapshot: () => {},
          }),
        ).pipe(Layer.provideMerge(baseLayer));

        yield* Effect.gen(function* () {
          const service = yield* TandemListenService;
          const settings = yield* ServerSettings.ServerSettingsService;

          // Disabled at startup: zero subprocess spawned and start() rejected.
          expect(tail.spawnedCalls).toHaveLength(0);
          expect((yield* service.status).available).toBe(false);
          const blockedStart = yield* service.start({ threadId: threadA }).pipe(Effect.result);
          expect(blockedStart._tag).toBe("Failure");

          // Re-enabling spawns tail subprocess and marks service available.
          const eventsQueue = yield* Queue.unbounded<TandemListenStreamEvent>();
          const streamFiber = yield* service.streamEvents.pipe(
            Stream.runForEach((event) => Queue.offer(eventsQueue, event).pipe(Effect.asVoid)),
            Effect.forkScoped,
          );
          yield* Queue.take(eventsQueue); // initial disabled snapshot

          yield* settings.updateSettings({ tandemListenEnabled: true });
          const enabledEvent = yield* Queue.take(eventsQueue);
          expect(enabledEvent.status.available).toBe(true);
          expect(tail.spawnedCalls).toHaveLength(1);

          // Voice "listen" honors ServerSettings tandemListenAutoSend=false and populates stopId/targetClientId.
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-l",
              index: 1,
              speaker: "🎩",
              text: "Listen",
            },
          });
          const startedEvt = yield* Queue.take(eventsQueue);
          expect(startedEvt.status.active).toBe(true);
          expect(startedEvt.status.autoSend).toBe(false);

          // Non-matching "switch to captain mode" during Listen is kept as dictated speech (not swallowed).
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-dict",
              index: 2,
              speaker: "🎩",
              text: "switch to captain mode",
            },
          });
          const dictatedEvt = yield* Queue.take(eventsQueue);
          expect(dictatedEvt.type).toBe("line.appended");

          // In-place segment.revised updates the line cleanly.
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            device: "phone",
            record: {
              kind: "segment.revised",
              segment: "seg-dict",
              index: 2,
              speaker: "🎩",
              text: "Switch to captain mode please.",
            },
          });
          const revisedEvt = yield* Queue.take(eventsQueue);
          expect(revisedEvt.type).toBe("line.revised");

          // Voice "stop" leaves draft unsent because autoSend=false, with stopId and targetClientId.
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-s",
              index: 3,
              speaker: "🎩",
              text: "Stop",
            },
          });
          const stoppedEvt = yield* Queue.take(eventsQueue);
          expect(stoppedEvt.type).toBe("session.stopped");
          if (stoppedEvt.type === "session.stopped") {
            expect(stoppedEvt.result.sent).toBe(false);
            expect(stoppedEvt.result.text).toBe("Switch to captain mode please.");
            expect(stoppedEvt.result.stopId).toBeTruthy();
            expect(stoppedEvt.result.targetClientId).toBe("mobile-iphone-1");
          }

          // Backgrounded T3 must NOT hijack navigation on "go to Captain Silvia".
          focusedSnapshot = makeFocusedSnapshot(threadA, {
            appActive: false,
            visible: false,
            clientId: "mobile-iphone-1",
          });
          tail.emitLine({
            type: "record",
            recording: "rec-655",
            device: "phone",
            record: {
              kind: "segment.final",
              segment: "seg-bg",
              index: 4,
              speaker: "🎩",
              text: "Go to Captain Silvia",
            },
          });
          // Start a session, then turn tandemListenEnabled=false -> kills subprocess and cancels session.
          yield* service.start({ threadId: threadA, clientId: "mobile-iphone-1" });
          yield* Queue.take(eventsQueue); // start snapshot
          expect(openedThreads).toHaveLength(0);

          yield* settings.updateSettings({ tandemListenEnabled: false });
          const cancelledEvt = yield* Queue.take(eventsQueue);
          expect(cancelledEvt.type).toBe("session.cancelled");
          expect(cancelledEvt.status.available).toBe(false);
          expect(cancelledEvt.status.active).toBe(false);
          expect(tail.getKillCount()).toBe(1);

          // Re-enable, start a session, then drop mirror availability on exit -> session auto-cancels and --dedup is preserved.
          yield* settings.updateSettings({ tandemListenEnabled: true });
          yield* Queue.take(eventsQueue); // available snapshot
          expect(tail.spawnedCalls[1]?.args).toContain("--dedup");

          yield* service.start({ threadId: threadA, clientId: "mobile-iphone-1" });
          yield* Queue.take(eventsQueue); // active snapshot
          mirrorLive = false;
          tail.emitExit(1, "");
          const droppedEvt = yield* Queue.take(eventsQueue);
          expect(droppedEvt.type).toBe("session.cancelled");
          expect(droppedEvt.status.available).toBe(false);
          expect(droppedEvt.status.active).toBe(false);

          yield* Fiber.interrupt(streamFiber);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "blocks outside/narrowed MCP callers from stopping or cancelling Tandem Listen without threadId or above their runtime mode",
    () =>
      Effect.gen(function* () {
        const tail = makeFakeTailHarness();
        const fullAccessShell = McpToolAccessTestkit.liveThreadShell(threadA, {
          runtimeMode: "full-access",
          interactionMode: "default",
        });

        const baseLayer = Layer.mergeAll(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-tandem-mcp-auth-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
          Layer.succeed(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(envId),
          } as unknown as ServerEnvironment.ServerEnvironment["Service"]),
          Layer.succeed(
            ClientViewExport.ClientViewExport,
            ClientViewExport.ClientViewExport.defaultValue(),
          ),
          Layer.succeed(
            RemoteOpenService.RemoteOpenService,
            RemoteOpenService.RemoteOpenService.defaultValue(),
          ),
          Layer.succeed(ThreadManagementService.ThreadManagementService, {
            getThreadShell: (id: ThreadId) =>
              Effect.succeed(id === threadA ? fullAccessShell : null),
          } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
        );

        const tandemLayer = Layer.effect(
          TandemListenService,
          makeWithOptions({
            tandemBin: "/Users/test/.local/bin/tandem",
            checkAvailable: () => true,
            spawnTail: tail.spawnTail,
            enableFsWatch: false,
            writeDiskSnapshot: () => {},
          }),
        ).pipe(Layer.provideMerge(baseLayer));

        const handlersLayer = McpToolAccess.HandlersLayer.layer(TandemListenHandlers.layer).pipe(
          Layer.provideMerge(tandemLayer),
        );

        const supervisedOutsideClient: McpInvocationContext.McpInvocationScope = {
          environmentId: envId,
          requestNamespace: "client:narrowed",
          thread: undefined,
          client: {
            sessionId: "session-narrowed",
            label: "Narrowed Client",
            access: "approval-required",
          },
          capabilities: new Set(["orchestration"]),
          issuedAt: 0,
        };

        const fullAccessOutsideClient: McpInvocationContext.McpInvocationScope = {
          environmentId: envId,
          requestNamespace: "client:full",
          thread: undefined,
          client: { sessionId: "session-full", label: "Full Client", access: "full-access" },
          capabilities: new Set(["orchestration"]),
          issuedAt: 0,
        };

        yield* Effect.gen(function* () {
          const service = yield* TandemListenService;
          yield* service.start({ threadId: threadA, clientId: "mac-1", autoSend: false });
          const toolkit = yield* TandemListenToolkit;

          const callTool = (
            scope: McpInvocationContext.McpInvocationScope,
            args: {
              readonly action: "start" | "stop" | "cancel" | "status";
              readonly threadId?: ThreadId;
              readonly send?: boolean;
            },
          ) =>
            toolkit
              .handle("t3_tandem_listen", args)
              .pipe(
                Stream.unwrap,
                Stream.run(Sink.last()),
                Effect.flatMap(Effect.fromOption),
                Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              );

          // Omitting threadId on stop/cancel from an outside client MUST be rejected (no wildcard hijack).
          const stopWithoutThread = yield* callTool(fullAccessOutsideClient, {
            action: "stop",
            send: true,
          });
          expect(stopWithoutThread.result).toMatchObject({ code: "invalid_request" });

          const cancelWithoutThread = yield* callTool(fullAccessOutsideClient, {
            action: "cancel",
          });
          expect(cancelWithoutThread.result).toMatchObject({ code: "invalid_request" });
          expect((yield* service.status).active).toBe(true);

          // Narrowed client targeting a full-access thread MUST be refused by McpToolAccess.writesThreads.
          const narrowedStop = yield* callTool(supervisedOutsideClient, {
            action: "stop",
            threadId: threadA,
            send: true,
          });
          expect(narrowedStop.result).toMatchObject({ code: "runtime_mode_escalation_denied" });
          expect((yield* service.status).active).toBe(true);

          // Read-only status still succeeds for narrowed client.
          const statusRes = yield* callTool(supervisedOutsideClient, { action: "status" });
          expect(statusRes.result).toMatchObject({ active: true, threadId: threadA });
        }).pipe(Effect.provide(handlersLayer));
      }),
  );
});
