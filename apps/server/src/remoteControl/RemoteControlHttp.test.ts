// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect -- Uses temp directories and calls a real server as a local script does.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  type ClientActivityReportInput,
  FOCUSED_THREAD_SCHEMA_VERSION,
  FOCUSED_THREAD_STALE_AFTER_SECONDS,
  type FocusedThreadSnapshot,
} from "@t3tools/contracts/background";
import { CommandId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it as vitestIt } from "vite-plus/test";
import { it as effectIt } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ClientViewExport from "../background/ClientViewExport.ts";
import { ClientViewSnapshot } from "../background/clientViewHydration.ts";
import * as ServerConfig from "../config.ts";
import * as RemoteOpenService from "../remoteOpen/RemoteOpenService.ts";

const decodeClientViewSnapshot = Schema.decodeUnknownSync(
  Schema.fromJsonString(ClientViewSnapshot),
);
import {
  appendRemoteControlLog,
  checkHidIdleGate,
  clampTimeoutMs,
  isCuaToolMutatingForeground,
  layer as remoteControlLayer,
  resolveDesktopControlSocketPath,
} from "./RemoteControlHttp.ts";

describe("RemoteControlHttp", () => {
  vitestIt("allows read-only and virtual-display CUA tools even when HID is active", () => {
    expect(isCuaToolMutatingForeground("check_permissions")).toBe(false);
    expect(isCuaToolMutatingForeground("get_screen_size")).toBe(false);
    expect(isCuaToolMutatingForeground("agent_display")).toBe(false);
    expect(isCuaToolMutatingForeground("click")).toBe(true);

    expect(checkHidIdleGate({ tool: "get_screen_size", idleSeconds: 12 })).toEqual({
      allowed: true,
    });
    expect(checkHidIdleGate({ tool: "agent_display", idleSeconds: 5 })).toEqual({ allowed: true });
  });

  vitestIt(
    "enforces the 15-minute HID idle gate on mutating CUA tools unless explicitly requested",
    () => {
      const blocked = checkHidIdleGate({ tool: "click", idleSeconds: 120 });
      expect(blocked.allowed).toBe(false);

      expect(
        checkHidIdleGate({ tool: "click", idleSeconds: 120, explicitUserRequest: true }),
      ).toEqual({ allowed: true });
      expect(checkHidIdleGate({ tool: "click", idleSeconds: 950 })).toEqual({ allowed: true });
      expect(checkHidIdleGate({ tool: "click", idleSeconds: null }).allowed).toBe(false);
    },
  );

  vitestIt("keeps a week of callers", () => {
    const stateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-remote-log-"));
    try {
      const entry = {
        route: "cua" as const,
        command: "click",
        allowed: false,
        idleSeconds: 12,
        explicitUserRequest: false,
        callerAddress: "127.0.0.1",
        callerAgent: "node",
        sessionId: "session",
      };
      const days = ["2026-12-01", "2026-12-07", "2026-12-08", "2026-12-14"];
      for (const day of days) {
        appendRemoteControlLog(stateDir, { ...entry, at: `${day}T12:00:00.000Z` });
      }
      const log = NodeFS.readFileSync(NodePath.join(stateDir, "remote-control-log.jsonl"), "utf8");
      const kept = log
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as typeof entry);
      expect(kept).toEqual(
        ["2026-12-07", "2026-12-08", "2026-12-14"].map((day) => ({
          ...entry,
          at: `${day}T12:00:00.000Z`,
        })),
      );
    } finally {
      NodeFS.rmSync(stateDir, { recursive: true, force: true });
    }
  });

  vitestIt("clamps timeouts and resolves deterministic desktop control socket paths", () => {
    expect(clampTimeoutMs(undefined, 15_000)).toBe(15_000);
    expect(clampTimeoutMs(100, 15_000)).toBe(1_000);
    expect(clampTimeoutMs(999_999, 15_000)).toBe(120_000);

    const sockA = resolveDesktopControlSocketPath("/tmp/example-t3-state");
    const sockB = resolveDesktopControlSocketPath("/tmp/example-t3-state");
    expect(sockA).toBe(sockB);
    expect(sockA).toMatch(/\.sock$/);
  });

  effectIt.effect(
    "serves GET /api/remote-control/dictation-status on direct loopback and rejects rebound, proxied and cf-ray requests",
    () =>
      Effect.gen(function* () {
        const snapshot = {
          version: 1 as const,
          updatedAtMs: 1_800_000_000_000,
          serverPid: 4242,
          activeSpeechStreams: 1,
          devices: {
            iphone: {
              active: true,
              phase: "recording" as const,
              clientId: "mobile-iphone-1",
              startedAtMs: 1_799_999_990_000,
              leaseExpiresAtMs: 1_800_000_045_000,
            },
          },
        };
        let authAttempts = 0;
        const fakeRemoteOpen = {
          ...RemoteOpenService.RemoteOpenService.defaultValue(),
          getDictationStatus: Effect.succeed(snapshot),
        };
        const requestContext = Context.make(ServerConfig.ServerConfig, {
          stateDir: NodeOS.tmpdir(),
        } as ServerConfig.ServerConfig["Service"]).pipe(
          Context.add(EnvironmentAuth.EnvironmentAuth, {
            authenticateHttpRequest: () => {
              authAttempts += 1;
              return Effect.fail(new Error("auth-required") as never);
            },
          } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
        );

        const makeReq = (remoteAddress: string, headers: Record<string, string> = {}) => {
          const webReq = new Request("http://127.0.0.1:3773/api/remote-control/dictation-status", {
            method: "GET",
            headers: { host: "127.0.0.1:3773", ...headers },
          });
          Object.defineProperty(webReq, "remoteAddress", { value: remoteAddress });
          return webReq;
        };

        yield* Effect.acquireUseRelease(
          // Provided to the layer and not to the request, as server.ts does.
          Effect.sync(() =>
            HttpRouter.toWebHandler(
              remoteControlLayer.pipe(
                Layer.provide(Layer.succeed(RemoteOpenService.RemoteOpenService, fakeRemoteOpen)),
              ),
              { disableLogger: true },
            ),
          ),
          ({ handler }) =>
            Effect.promise(async () => {
              // Direct loopback without Origin/Sec-Fetch-Site succeeds without interactive auth.
              const loopbackResponse = await handler(makeReq("127.0.0.1"), requestContext);
              expect(loopbackResponse.status).toBe(200);
              expect(await loopbackResponse.json()).toMatchObject({ ok: true, ...snapshot });
              expect(authAttempts).toBe(0);

              // Browser-originated request even on loopback requires operate auth (CSRF protection).
              const originResponse = await handler(
                makeReq("127.0.0.1", { origin: "https://evil.example" }),
                requestContext,
              );
              expect(originResponse.status).not.toBe(200);
              expect(authAttempts).toBe(1);

              // A rebound DNS name reaches the loopback socket but still names itself in Host.
              for (const [index, host] of [
                "evil.example:3773",
                "localhost.evil.example",
                "127.0.0.1@evil.example",
                "",
              ].entries()) {
                const reboundResponse = await handler(
                  makeReq("127.0.0.1", { host }),
                  requestContext,
                );
                expect(reboundResponse.status, host).not.toBe(200);
                expect(authAttempts, host).toBe(2 + index);
              }
              for (const host of ["localhost:3773", "[::1]:3773", "LOCALHOST"]) {
                const localResponse = await handler(makeReq("127.0.0.1", { host }), requestContext);
                expect(localResponse.status, host).toBe(200);
              }

              // Cloudflare Tunnel / non-direct requests are always forbidden (403).
              const cfResponse = await handler(
                makeReq("127.0.0.1", { "cf-ray": "abc123" }),
                requestContext,
              );
              expect(cfResponse.status).toBe(403);

              // Non-private internet IP is forbidden (403).
              const publicResponse = await handler(makeReq("203.0.113.10"), requestContext);
              expect(publicResponse.status).toBe(403);
            }),
          ({ dispose }) => Effect.promise(() => dispose()),
        );
      }),
  );

  effectIt.effect(
    "serves GET /api/remote-control/focused-thread and /events SSE on direct loopback and rejects rebound, origin, sec-fetch-site, and relay requests",
    () =>
      Effect.gen(function* () {
        const envId = EnvironmentId.make("env-1");
        const projectId = ProjectId.make("proj-1");
        const threadA = ThreadId.make("thread-a");
        const threadB = ThreadId.make("thread-b");
        const snapshotA: FocusedThreadSnapshot = {
          schemaVersion: FOCUSED_THREAD_SCHEMA_VERSION,
          updatedAt: "2027-01-02T05:22:39.047Z",
          staleAfterSeconds: FOCUSED_THREAD_STALE_AFTER_SECONDS,
          serverPid: 4242,
          environmentId: envId,
          focusedThreadId: threadA,
          threadUri: `t3-thread://v2/${envId}/${threadA}`,
          projectId,
          projectTitle: "t3code",
          title: "captain t3",
          captain: true,
          captainKind: "chief",
          parentCaptainThreadId: null,
          parentCaptainTitle: null,
          parentCaptainKind: null,
          surface: "desktop",
          appActive: false,
          visible: true,
          lastActiveAt: "2027-01-02T05:22:31.000Z",
          leaseExpiresAt: "2027-01-02T05:24:39.000Z",
          device: {
            clientId: "client-1",
            deviceName: "M5",
            formFactor: "desktop",
            os: "macOS",
          },
          recentFocused: [
            {
              windowId: "win-1",
              focusedThreadId: threadA,
              threadUri: `t3-thread://v2/${envId}/${threadA}`,
              projectId,
              projectTitle: "t3code",
              title: "captain t3",
              captain: true,
              captainKind: "chief",
              parentCaptainThreadId: null,
              parentCaptainTitle: null,
              parentCaptainKind: null,
              surface: "desktop",
              appActive: false,
              visible: true,
              lastActiveAt: "2027-01-02T05:22:31.000Z",
              leaseExpiresAt: "2027-01-02T05:24:39.000Z",
              device: {
                clientId: "client-1",
                deviceName: "M5",
                formFactor: "desktop",
                os: "macOS",
              },
            },
          ],
        };
        const snapshotB: FocusedThreadSnapshot = {
          ...snapshotA,
          focusedThreadId: threadB,
          threadUri: `t3-thread://v2/${envId}/${threadB}`,
        };

        const streamQueue = yield* Queue.unbounded<FocusedThreadSnapshot>();
        yield* Queue.offer(streamQueue, snapshotA);
        yield* Queue.offer(streamQueue, snapshotB);

        let authAttempts = 0;
        const fakeClientViewExport = {
          ...ClientViewExport.ClientViewExport.defaultValue(),
          enabled: true,
          getFocusedThread: Effect.succeed(snapshotA),
          streamFocusedThread: Stream.fromQueue(streamQueue),
        };
        const requestContext = Context.make(ServerConfig.ServerConfig, {
          stateDir: NodeOS.tmpdir(),
        } as ServerConfig.ServerConfig["Service"]).pipe(
          Context.add(EnvironmentAuth.EnvironmentAuth, {
            authenticateHttpRequest: () => {
              authAttempts += 1;
              return Effect.fail(new Error("auth-required") as never);
            },
          } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
        );

        const makeReq = (
          path: string,
          remoteAddress: string,
          headers: Record<string, string> = {},
        ) => {
          const webReq = new Request(`http://127.0.0.1:3773${path}`, {
            method: "GET",
            headers: { host: "127.0.0.1:3773", ...headers },
          });
          Object.defineProperty(webReq, "remoteAddress", { value: remoteAddress });
          return webReq;
        };

        yield* Effect.acquireUseRelease(
          Effect.sync(() =>
            HttpRouter.toWebHandler(
              remoteControlLayer.pipe(
                Layer.provide(
                  Layer.succeed(ClientViewExport.ClientViewExport, fakeClientViewExport),
                ),
              ),
              { disableLogger: true },
            ),
          ),
          ({ handler }) =>
            Effect.promise(async () => {
              // Direct loopback GET returns exact v1 JSON without auth.
              const getRes = await handler(
                makeReq("/api/remote-control/focused-thread", "127.0.0.1"),
                requestContext,
              );
              expect(getRes.status).toBe(200);
              expect(await getRes.json()).toEqual(snapshotA);
              expect(authAttempts).toBe(0);

              // Direct loopback SSE emits initial snapshot + live update as data: JSON lines.
              const sseRes = await handler(
                makeReq("/api/remote-control/focused-thread/events", "127.0.0.1"),
                requestContext,
              );
              expect(sseRes.status).toBe(200);
              expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
              const reader = sseRes.body!.getReader();
              const decoder = new TextDecoder();
              let buffer = "";
              const events: Array<FocusedThreadSnapshot> = [];
              while (events.length < 2) {
                const chunk = await reader.read();
                if (chunk.done) break;
                buffer += decoder.decode(chunk.value, { stream: true });
                let idx = buffer.indexOf("\n\n");
                while (idx !== -1) {
                  const frame = buffer.slice(0, idx);
                  buffer = buffer.slice(idx + 2);
                  if (frame.startsWith("data: ")) {
                    events.push(JSON.parse(frame.slice(6)) as FocusedThreadSnapshot);
                  }
                  idx = buffer.indexOf("\n\n");
                }
              }
              await reader.cancel();
              expect(events).toEqual([snapshotA, snapshotB]);
              expect(authAttempts).toBe(0);

              // Both routes enforce identical loopback guard: Origin, Sec-Fetch-Site, rebound Host, cf-ray, public IP.
              for (const path of [
                "/api/remote-control/focused-thread",
                "/api/remote-control/focused-thread/events",
              ]) {
                const beforeAuth = authAttempts;
                expect(
                  (
                    await handler(
                      makeReq(path, "127.0.0.1", { origin: "https://evil.example" }),
                      requestContext,
                    )
                  ).status,
                ).not.toBe(200);
                expect(
                  (
                    await handler(
                      makeReq(path, "127.0.0.1", { "sec-fetch-site": "cross-site" }),
                      requestContext,
                    )
                  ).status,
                ).not.toBe(200);
                expect(
                  (
                    await handler(
                      makeReq(path, "127.0.0.1", { host: "evil.example:3773" }),
                      requestContext,
                    )
                  ).status,
                ).not.toBe(200);
                expect(authAttempts).toBe(beforeAuth + 3);

                expect(
                  (await handler(makeReq(path, "127.0.0.1", { "cf-ray": "ray-1" }), requestContext))
                    .status,
                ).toBe(403);
                expect((await handler(makeReq(path, "203.0.113.10"), requestContext)).status).toBe(
                  403,
                );
              }
            }),
          ({ dispose }) => Effect.promise(() => dispose()),
        );
      }),
  );

  effectIt.effect(
    "returns 503 on focused-thread GET and SSE routes when client-view export is disabled",
    () =>
      Effect.gen(function* () {
        const requestContext = Context.make(ServerConfig.ServerConfig, {
          stateDir: NodeOS.tmpdir(),
        } as ServerConfig.ServerConfig["Service"]).pipe(
          Context.add(EnvironmentAuth.EnvironmentAuth, {
            authenticateHttpRequest: () => Effect.fail(new Error("auth-required") as never),
          } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
        );
        const makeReq = (path: string, remoteAddress: string) => {
          const webReq = new Request(`http://127.0.0.1:3773${path}`, {
            method: "GET",
            headers: { host: "127.0.0.1:3773" },
          });
          Object.defineProperty(webReq, "remoteAddress", { value: remoteAddress });
          return webReq;
        };
        yield* Effect.acquireUseRelease(
          Effect.sync(() =>
            HttpRouter.toWebHandler(
              remoteControlLayer.pipe(
                Layer.provide(
                  Layer.succeed(
                    ClientViewExport.ClientViewExport,
                    ClientViewExport.ClientViewExport.defaultValue(),
                  ),
                ),
              ),
              { disableLogger: true },
            ),
          ),
          ({ handler }) =>
            Effect.promise(async () => {
              for (const path of [
                "/api/remote-control/focused-thread",
                "/api/remote-control/focused-thread/events",
              ]) {
                const res = await handler(makeReq(path, "127.0.0.1"), requestContext);
                expect(res.status).toBe(503);
                expect(await res.json()).toEqual({ error: "Client view export is disabled" });
                // Relay/non-direct requests are still blocked with 403 before export-disabled checks.
                expect((await handler(makeReq(path, "203.0.113.10"), requestContext)).status).toBe(
                  403,
                );
              }
            }),
          ({ dispose }) => Effect.promise(() => dispose()),
        );
      }),
  );
});

const freePort = Effect.callback<number>((resume) => {
  const server = NodeNet.createServer();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    server.close(() =>
      resume(Effect.succeed(typeof address === "object" && address !== null ? address.port : 0)),
    );
  });
});

const fileCreated = (directory: string, fileName: string) =>
  Effect.callback<void>((resume) => {
    if (NodeFS.existsSync(NodePath.join(directory, fileName))) {
      resume(Effect.void);
      return;
    }
    const watcher = NodeFS.watch(directory, (_event, changed) => {
      if (changed !== fileName) return;
      watcher.close();
      resume(Effect.void);
    });
    return Effect.sync(() => watcher.close());
  });

describe("focused-thread signal through a real server", () => {
  effectIt.live(
    "writes mode 0600 focused-thread.json on startup, streams real SSE on thread switch & delegated parentCaptain resolution, renews leases silently, and keeps client-view.json untouched",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-focused-thread-e2e-" });
        const stateDir = NodePath.join(baseDir, "userdata");
        yield* fs.makeDirectory(stateDir);
        const port = yield* freePort;
        const origin = `http://127.0.0.1:${port}`;
        const options = {
          env: {
            PATH: (yield* HostProcess.Environment).PATH,
            HOME: baseDir,
            OTEL_SDK_DISABLED: "true",
            T3CODE_DEV_SEED: "0",
            T3CODE_EXPORT_CLIENT_VIEW: "true",
          },
          extendEnv: false,
          stdin: "ignore",
        } as const;
        const bin = NodePath.join(import.meta.dirname, "../bin.ts");
        const ready = yield* fileCreated(stateDir, "server-runtime.json").pipe(
          Effect.forkScoped({ startImmediately: true }),
        );
        const server = yield* spawner.spawn(
          ChildProcess.make(
            process.execPath,
            [
              bin,
              "serve",
              baseDir,
              "--base-dir",
              baseDir,
              "--host",
              "127.0.0.1",
              "--port",
              `${port}`,
            ],
            { ...options, forceKillAfter: "10 seconds", stdout: "ignore", stderr: "ignore" },
          ),
        );
        yield* Fiber.join(ready).pipe(
          Effect.raceFirst(
            Effect.flatMap(server.exitCode, (code) =>
              Effect.die(new Error(`server exited with ${code} before it was ready`)),
            ),
          ),
        );

        // 1. Startup created focused-thread.json with mode 0600 and valid empty schemaVersion: 1.
        const focusedFilePath = NodePath.join(stateDir, ClientViewExport.FOCUSED_THREAD_FILE_NAME);
        expect(NodeFS.existsSync(focusedFilePath)).toBe(true);
        expect(NodeFS.statSync(focusedFilePath).mode & 0o777).toBe(0o600);
        const startupDisk = JSON.parse(
          NodeFS.readFileSync(focusedFilePath, "utf8"),
        ) as FocusedThreadSnapshot;
        expect(startupDisk.schemaVersion).toBe(FOCUSED_THREAD_SCHEMA_VERSION);
        expect(startupDisk.focusedThreadId).toBeNull();
        expect(startupDisk.recentFocused).toEqual([]);

        // 2. Authenticate a real WS RPC client and create real project + captains + delegated child.
        const issued = yield* spawner.spawn(
          ChildProcess.make(
            process.execPath,
            [bin, "auth", "session", "issue", "--token-only", "--base-dir", baseDir],
            { ...options, stderr: "ignore" },
          ),
        );
        const token = (yield* issued.stdout.pipe(Stream.decodeText(), Stream.mkString)).trim();
        const ticket = yield* Effect.promise(async () => {
          const response = await fetch(`${origin}/api/auth/websocket-ticket`, {
            method: "POST",
            headers: { authorization: `Bearer ${token}` },
          });
          expect(response.status).toBe(200);
          return ((await response.json()) as { ticket: string }).ticket;
        });
        const protocol = yield* Layer.build(
          RpcClient.layerProtocolSocket().pipe(
            Layer.provide(
              Socket.layerWebSocket(
                `${origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`,
              ),
            ),
            Layer.provide(RpcSerialization.layerJson),
            Layer.provide(NodeWS.layerWebSocketConstructor),
          ),
        );
        const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
        const serverConfig = yield* client[WS_METHODS.serverGetConfig]({});
        const environmentId = serverConfig.environment.environmentId;
        const firstProvider = serverConfig.providers[0];
        const modelSelection = {
          instanceId: firstProvider?.instanceId ?? ProviderInstanceId.make("codex"),
          model: firstProvider?.models[0]?.slug ?? "gpt-5",
        };
        const { projectId } = yield* client[WS_METHODS.projectsEnsureScratch]({});

        const chiefCaptainId = ThreadId.make("thread-e2e-chief");
        const projectCaptainId = ThreadId.make("thread-e2e-project-captain");
        const workerId = ThreadId.make("thread-e2e-worker");

        for (const cmd of [
          {
            type: "thread.create" as const,
            commandId: CommandId.make("e2e-create-chief"),
            threadId: chiefCaptainId,
            projectId,
            title: "chief of captains",
            modelSelection,
            runtimeMode: "full-access" as const,
            interactionMode: "default" as const,
            branch: null,
            worktreePath: null,
            captain: true,
            captainKind: "chief" as const,
            createdBy: "user" as const,
            creationSource: "web" as const,
          },
          {
            type: "thread.create" as const,
            commandId: CommandId.make("e2e-create-project-captain"),
            threadId: projectCaptainId,
            projectId,
            title: "captain t3",
            modelSelection,
            runtimeMode: "full-access" as const,
            interactionMode: "default" as const,
            branch: null,
            worktreePath: null,
            captain: true,
            captainKind: "project" as const,
            createdBy: "user" as const,
            creationSource: "web" as const,
          },
          {
            type: "thread.create" as const,
            commandId: CommandId.make("e2e-create-worker"),
            threadId: workerId,
            projectId,
            title: "implement 5219",
            modelSelection,
            runtimeMode: "full-access" as const,
            interactionMode: "default" as const,
            branch: null,
            worktreePath: null,
            createdBy: "user" as const,
            creationSource: "web" as const,
          },
          {
            type: "thread.captain.assign" as const,
            commandId: CommandId.make("e2e-assign-worker"),
            threadId: workerId,
            captainThreadId: projectCaptainId,
          },
        ]) {
          yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](cmd);
        }

        // 3. Connect real loopback SSE reader before reporting activity.
        const sseResponse = yield* Effect.promise(() =>
          fetch(`${origin}/api/remote-control/focused-thread/events`),
        );
        expect(sseResponse.status).toBe(200);
        const sseReader = sseResponse.body!.getReader();
        yield* Effect.addFinalizer(() =>
          Effect.promise(() => sseReader.cancel()).pipe(Effect.ignore),
        );
        const sseDecoder = new TextDecoder();
        let sseBuffer = "";
        const nextSseEvent = () =>
          Effect.promise(async () => {
            while (true) {
              const idx = sseBuffer.indexOf("\n\n");
              if (idx !== -1) {
                const frame = sseBuffer.slice(0, idx);
                sseBuffer = sseBuffer.slice(idx + 2);
                if (frame.startsWith("data: ")) {
                  return JSON.parse(frame.slice(6)) as FocusedThreadSnapshot;
                }
                continue;
              }
              const chunk = await sseReader.read();
              if (chunk.done) throw new Error("SSE stream closed unexpectedly");
              sseBuffer += sseDecoder.decode(chunk.value, { stream: true });
            }
          });

        // Initial SSE snapshot is empty.
        const sseInitial = yield* nextSseEvent();
        expect(sseInitial.focusedThreadId).toBeNull();

        // 4. Report viewing the chief captain thread -> SSE + HTTP GET + focused-thread.json match.
        const t1 = yield* Clock.currentTimeMillis;
        const reportActivity = (overrides: {
          readonly threadId: ThreadId;
          readonly seq: number;
          readonly focused: boolean;
          readonly visible: boolean;
          readonly observedAtMs: number;
          readonly lastGestureAtMs: number;
          readonly ttlMs?: number;
        }) =>
          client[WS_METHODS.serverReportClientActivity]({
            environmentId,
            clientId: "desktop-e2e-1",
            clientKind: "desktop-renderer",
            visible: overrides.visible,
            focused: overrides.focused,
            recentlyInteracted: true,
            appState: overrides.visible ? "active" : "background",
            scopes: [{ type: "provider-status" }],
            ttlMs: overrides.ttlMs ?? 45_000,
            observedAt: DateTime.makeUnsafe(overrides.observedAtMs),
            identity: { formFactor: "desktop", os: "macOS", deviceName: "M5", connection: "local" },
            view: {
              windowId: "desktop-win-1",
              seq: overrides.seq,
              focused: overrides.focused,
              visible: overrides.visible,
              lastGestureAtMs: overrides.lastGestureAtMs,
              environmentId,
              threadId: overrides.threadId,
            },
          } satisfies ClientActivityReportInput);

        yield* reportActivity({
          threadId: chiefCaptainId,
          seq: 1,
          focused: true,
          visible: true,
          observedAtMs: t1,
          lastGestureAtMs: t1,
        });
        const sseChief = yield* nextSseEvent();
        expect(sseChief).toMatchObject({
          schemaVersion: 1,
          environmentId,
          focusedThreadId: chiefCaptainId,
          title: "chief of captains",
          projectId,
          captain: true,
          captainKind: "chief",
          parentCaptainThreadId: null,
          parentCaptainTitle: null,
          parentCaptainKind: null,
          surface: "desktop",
          appActive: true,
          visible: true,
        });
        const httpChief = yield* Effect.promise(async () => {
          const res = await fetch(`${origin}/api/remote-control/focused-thread`);
          expect(res.status).toBe(200);
          return (await res.json()) as FocusedThreadSnapshot;
        });
        expect(httpChief.focusedThreadId).toBe(chiefCaptainId);
        const diskChief = JSON.parse(
          NodeFS.readFileSync(focusedFilePath, "utf8"),
        ) as FocusedThreadSnapshot;
        expect(diskChief.focusedThreadId).toBe(chiefCaptainId);

        // 5. Silent lease renewal (longer ttlMs, same thread/focus/visible/gesture) rewrites disk without SSE.
        const tRenew = yield* Clock.currentTimeMillis;
        yield* reportActivity({
          threadId: chiefCaptainId,
          seq: 1,
          focused: true,
          visible: true,
          observedAtMs: tRenew,
          lastGestureAtMs: t1,
          ttlMs: 60_000,
        });
        const httpRenewed = yield* Effect.promise(async () => {
          const res = await fetch(`${origin}/api/remote-control/focused-thread`);
          return (await res.json()) as FocusedThreadSnapshot;
        });
        expect(httpRenewed.leaseExpiresAt).not.toBe(sseChief.leaseExpiresAt);
        const diskRenewed = JSON.parse(
          NodeFS.readFileSync(focusedFilePath, "utf8"),
        ) as FocusedThreadSnapshot;
        expect(diskRenewed.leaseExpiresAt).toBe(httpRenewed.leaseExpiresAt);

        // 6. Switch to delegated worker in Mac split-screen (focused=false, visible=true):
        // next SSE event MUST be the worker (proving the renewal emitted ZERO SSE events!)
        // with server-derived parentCaptain* populated.
        const t2 = yield* Clock.currentTimeMillis;
        yield* reportActivity({
          threadId: workerId,
          seq: 2,
          focused: false,
          visible: true,
          observedAtMs: t2,
          lastGestureAtMs: t2,
        });
        const sseWorker = yield* nextSseEvent();
        expect(sseWorker).toMatchObject({
          focusedThreadId: workerId,
          title: "implement 5219",
          captain: false,
          captainKind: null,
          parentCaptainThreadId: projectCaptainId,
          parentCaptainTitle: "captain t3",
          parentCaptainKind: "project",
          surface: "desktop",
          appActive: false,
          visible: true,
        });

        // 7. client-view.json keeps its untouched v1 schema.
        const clientViewFilePath = NodePath.join(stateDir, ClientViewExport.CLIENT_VIEW_FILE_NAME);
        if (NodeFS.existsSync(clientViewFilePath)) {
          const decodedClientView = decodeClientViewSnapshot(
            NodeFS.readFileSync(clientViewFilePath, "utf8"),
          );
          expect(decodedClientView.version).toBe(1);
        }

        // 8. Real server rejects cf-ray with 403 and Origin with non-200 on both routes.
        const cfStatus = yield* Effect.promise(
          async () =>
            (
              await fetch(`${origin}/api/remote-control/focused-thread`, {
                headers: { "cf-ray": "cf-test" },
              })
            ).status,
        );
        expect(cfStatus).toBe(403);
        const originStatus = yield* Effect.promise(
          async () =>
            (
              await fetch(`${origin}/api/remote-control/focused-thread/events`, {
                headers: { origin: "https://evil.example" },
              })
            ).status,
        );
        expect(originStatus).not.toBe(200);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
