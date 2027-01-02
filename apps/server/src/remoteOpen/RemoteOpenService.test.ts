// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect -- Uses temp directories and calls a real server as a local script does.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import type {
  ActiveDictationSnapshot,
  ClientActivityReportInput,
} from "@t3tools/contracts/background";
import {
  AuthSessionId,
  EnvironmentId,
  RpcClientId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import type { InstalledDeviceRecord } from "@t3tools/contracts/remoteOpen";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as DirectPushService from "../push/DirectPushService.ts";
import * as RemoteOpenService from "./RemoteOpenService.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-remote-open-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

const ENV_ID = EnvironmentId.make("env-test-1");
const THREAD_ID = ThreadId.make("thread-test-1");

describe("resolveRemoteOpenTargets", () => {
  it("merges installed fleet devices with live WS and Direct APNs devices and excludes simulators", () => {
    const installed: InstalledDeviceRecord[] = [
      {
        id: "m5",
        label: "M5 Mac mini",
        platform: "macos",
        role: "macos-local",
        bundleId: "com.technoplato.t3code",
        hostnames: ["blackflags-Mac-Mini.local"],
        installed: true,
        installedBuildId: "build-1",
        installedAt: "2026-12-28T20:00:00.000Z",
        aliases: ["m5", "mac mini"],
      },
      {
        id: "oldmini",
        label: "Old Mac mini",
        platform: "macos",
        role: "macos-remote",
        sshHosts: ["oldmini"],
        hostnames: ["servers-Mac-mini.local"],
        installed: true,
        installedBuildId: "build-1",
        installedAt: "2026-12-28T20:00:00.000Z",
        aliases: ["oldmini", "old mac mini"],
      },
      {
        id: "laptop",
        label: "MacBook Pro",
        platform: "macos",
        role: "macos-remote",
        sshHosts: ["laptop-self"],
        hostnames: ["laptop.local"],
        installed: true,
        installedBuildId: "build-1",
        installedAt: "2026-12-28T20:00:00.000Z",
        aliases: ["macbook pro", "laptop"],
      },
      {
        id: "iphone",
        label: "iPhone",
        platform: "ios",
        role: "ios",
        udid: "00008150-001915CC0178401C",
        bundleId: "xyz.pisspoursoftware.harness.t3",
        installed: true,
        installedBuildId: "build-1",
        installedAt: "2026-12-28T20:00:00.000Z",
        aliases: ["iphone"],
      },
    ];

    const targets = RemoteOpenService.resolveRemoteOpenTargets({
      installedDevices: installed,
      localHostName: "blackflags-Mac-Mini.local",
      connectedClients: [
        {
          sessionId: AuthSessionId.make("sess-1"),
          rpcClientId: RpcClientId.make(1),
          clientId: "desktop-laptop-1",
          clientKind: "desktop-renderer",
          visible: true,
          focused: true,
          appState: "active",
          identity: { os: "macOS", deviceName: "laptop.local", connection: "direct" },
          updatedAtMs: 1000,
          expiresAtMs: 60_000,
        },
        {
          sessionId: AuthSessionId.make("sess-2"),
          rpcClientId: RpcClientId.make(2),
          clientId: "mobile-push-iphone-1",
          clientKind: "mobile",
          visible: true,
          focused: true,
          appState: "active",
          identity: { formFactor: "phone", os: "iOS", deviceName: "Michael's iPhone" },
          updatedAtMs: 1000,
          expiresAtMs: 60_000,
        },
        {
          sessionId: AuthSessionId.make("sess-sim"),
          rpcClientId: RpcClientId.make(3),
          clientId: "mobile-sim-1",
          clientKind: "mobile",
          visible: true,
          focused: true,
          appState: "active",
          identity: { formFactor: "phone", os: "iOS", deviceName: "iPhone 18 Pro Simulator" },
          updatedAtMs: 1000,
          expiresAtMs: 60_000,
        },
      ],
      directPushDevices: [
        {
          deviceId: "push-iphone-1",
          label: "iPhone",
          platform: "ios",
          bundleId: "xyz.pisspoursoftware.harness.t3",
          apsEnvironment: "sandbox",
          notificationsEnabled: true,
          liveActivitiesEnabled: true,
          hasLiveActivityToken: false,
          updatedAt: "2026-12-28T20:00:00.000Z",
          lastSuccessAt: "2026-12-28T20:00:00.000Z",
          lastError: null,
        },
      ],
    });

    const ids = targets.map((t) => t.device.id);
    expect(ids).toEqual(["iphone", "laptop", "m5", "oldmini"]);
    expect(targets.some((t) => t.device.label.includes("Simulator"))).toBe(false);

    const iphone = targets.find((t) => t.device.id === "iphone");
    expect(iphone?.device.connected).toBe(true);
    expect(iphone?.device.connectedClientIds).toEqual(["mobile-push-iphone-1"]);
    expect(iphone?.directPushDeviceId).toBe("push-iphone-1");

    const laptop = targets.find((t) => t.device.id === "laptop");
    expect(laptop?.device.connected).toBe(true);
    expect(laptop?.device.connectedClientIds).toEqual(["desktop-laptop-1"]);

    const oldmini = targets.find((t) => t.device.id === "oldmini");
    expect(oldmini?.device.connected).toBe(false);
    expect(oldmini?.device.status).toBe("reachable");
  });
});

const dictationTestLayer = (stateDir: string) =>
  RemoteOpenService.layer.pipe(
    Layer.provide(
      Layer.succeed(ServerConfig.ServerConfig, {
        stateDir,
      } as ServerConfig.ServerConfig["Service"]),
    ),
    Layer.provide(
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(ENV_ID),
      } as ServerEnvironment.ServerEnvironment["Service"]),
    ),
    Layer.provide(
      Layer.succeed(ProcessRunner.ProcessRunner, {
        run: () => Effect.die("unused"),
      } as unknown as ProcessRunner.ProcessRunner["Service"]),
    ),
    Layer.provide(
      Layer.succeed(DirectPushService.DirectPushService, {
        getStatus: Effect.succeed({
          apnsConfigured: false,
          environmentId: ENV_ID,
          teamId: "TEAM",
          keyId: "KEY",
          activeAlertCount: 0,
          devices: [],
        }),
        sendOpenThreadAlert: () => Effect.die("unused"),
      } as unknown as DirectPushService.DirectPushService["Service"]),
    ),
    Layer.provide(
      Layer.succeed(ThreadManagement.ThreadManagementService, {
        getThreadShell: () => Effect.succeed(null),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]),
    ),
    Layer.provide(
      Layer.succeed(ProjectService.ProjectService, {
        snapshot: Effect.succeed({ projects: [] }),
      } as unknown as ProjectService.ProjectService["Service"]),
    ),
  );

const dictationReport = (
  clientKind: "mobile" | "web",
  voiceInput?: ClientActivityReportInput["voiceInput"],
): ClientActivityReportInput => ({
  clientId: clientKind === "mobile" ? "mobile-iphone-1" : "shared-browser-id",
  clientKind,
  visible: true,
  focused: true,
  recentlyInteracted: true,
  appState: "active",
  scopes: [],
  observedAt: DateTime.makeUnsafe("2027-01-01T00:00:00.000Z"),
  identity:
    clientKind === "mobile"
      ? { formFactor: "phone", os: "iOS", deviceName: "Michael's iPhone" }
      : { os: "macOS", connection: "local" },
  ...(voiceInput === undefined ? {} : { voiceInput }),
});

describe("RemoteOpenService.openThread", () => {
  it.effect(
    "uses live WebSocket for foreground iPhone, devicectl when backgrounded, and Direct APNs when locked",
    () =>
      Effect.gen(function* () {
        const rootDir = makeTempDir();
        const stateDir = NodePath.join(rootDir, "userdata");
        NodeFS.mkdirSync(stateDir, { recursive: true });
        NodeFS.writeFileSync(
          NodePath.join(stateDir, RemoteOpenService.INSTALLED_DEVICES_FILE_NAME),
          JSON.stringify({
            version: 1,
            updatedAt: "2026-12-28T20:00:00.000Z",
            devices: [
              {
                id: "iphone",
                label: "iPhone",
                platform: "ios",
                role: "ios",
                udid: "00008150-001915CC0178401C",
                bundleId: "xyz.pisspoursoftware.harness.t3",
                installed: true,
                installedBuildId: "build-1",
                installedAt: "2026-12-28T20:00:00.000Z",
                aliases: ["iphone"],
              },
              {
                id: "laptop",
                label: "MacBook Pro",
                platform: "macos",
                role: "macos-remote",
                sshHosts: ["laptop-self"],
                hostnames: ["laptop.local"],
                installed: true,
                installedBuildId: "build-1",
                installedAt: "2026-12-28T20:00:00.000Z",
                aliases: ["macbook pro", "laptop"],
              },
            ],
          }),
        );

        const executedCommands: Array<{
          readonly command: string;
          readonly args: ReadonlyArray<string>;
        }> = [];
        let devicectlExitCode = 0;
        const pushCalls: Array<{ readonly deviceId: string; readonly threadId: ThreadId }> = [];

        const testLayer = RemoteOpenService.layer.pipe(
          Layer.provide(
            Layer.succeed(ServerConfig.ServerConfig, {
              stateDir,
            } as ServerConfig.ServerConfig["Service"]),
          ),
          Layer.provide(
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getEnvironmentId: Effect.succeed(ENV_ID),
            } as ServerEnvironment.ServerEnvironment["Service"]),
          ),
          Layer.provide(
            Layer.succeed(ProcessRunner.ProcessRunner, {
              run: (req: Parameters<ProcessRunner.ProcessRunner["Service"]["run"]>[0]) => {
                executedCommands.push({ command: req.command, args: [...req.args] });
                const code = req.command === "xcrun" ? devicectlExitCode : 0;
                return Effect.succeed({
                  code,
                  stdout: "",
                  stderr: code === 0 ? "" : "Device is locked",
                  stdoutTruncated: false,
                  stderrTruncated: false,
                  stdoutInvalidUtf8: false,
                  stderrInvalidUtf8: false,
                  timedOut: false,
                });
              },
            } as unknown as ProcessRunner.ProcessRunner["Service"]),
          ),
          Layer.provide(
            Layer.succeed(DirectPushService.DirectPushService, {
              getStatus: Effect.succeed({
                apnsConfigured: true,
                environmentId: ENV_ID,
                teamId: "TEAM",
                keyId: "KEY",
                activeAlertCount: 0,
                devices: [
                  {
                    deviceId: "apns-iphone-1",
                    label: "iPhone",
                    platform: "ios",
                    bundleId: "xyz.pisspoursoftware.harness.t3",
                    apsEnvironment: "sandbox",
                    notificationsEnabled: true,
                    liveActivitiesEnabled: true,
                    hasLiveActivityToken: false,
                    updatedAt: "2026-12-28T20:00:00.000Z",
                    lastSuccessAt: "2026-12-28T20:00:00.000Z",
                    lastError: null,
                  },
                ],
              }),
              sendOpenThreadAlert: (
                input: Parameters<
                  DirectPushService.DirectPushService["Service"]["sendOpenThreadAlert"]
                >[0],
              ) => {
                pushCalls.push({ deviceId: input.deviceId, threadId: input.threadId });
                return Effect.succeed({
                  deviceId: input.deviceId,
                  label: "iPhone",
                  ok: true,
                  status: 200,
                  reason: null,
                  apnsId: "apns-123",
                });
              },
            } as unknown as DirectPushService.DirectPushService["Service"]),
          ),
          Layer.provide(
            Layer.succeed(ThreadManagement.ThreadManagementService, {
              getThreadShell: () => Effect.succeed(null),
            } as unknown as ThreadManagement.ThreadManagementService["Service"]),
          ),
          Layer.provide(
            Layer.succeed(ProjectService.ProjectService, {
              snapshot: Effect.succeed({ projects: [] }),
            } as unknown as ProjectService.ProjectService["Service"]),
          ),
        );

        yield* Effect.gen(function* () {
          const remoteOpen = yield* RemoteOpenService.RemoteOpenService;

          // 1. Offline remote MacBook Pro launches via SSH `open "t3-thread://..."`
          const sshResult = yield* remoteOpen.openThread({
            deviceId: "laptop",
            threadId: THREAD_ID,
          });
          expect(sshResult.transport).toBe("ssh");
          expect(executedCommands.at(-1)?.command).toBe("ssh");
          expect(executedCommands.at(-1)?.args.join(" ")).toContain(
            `t3-thread://v2/${ENV_ID}/${THREAD_ID}`,
          );

          // 2. Offline iPhone on Wi-Fi launches via `xcrun devicectl --payload-url`
          const devicectlResult = yield* remoteOpen.openThread({
            deviceId: "iphone",
            threadId: THREAD_ID,
          });
          expect(devicectlResult.transport).toBe("devicectl");
          expect(executedCommands.at(-1)?.command).toBe("xcrun");
          expect(executedCommands.at(-1)?.args).toContain("--payload-url");

          // 3. Locked / off-Wi-Fi iPhone falls back cleanly to targeted Direct APNs push
          devicectlExitCode = 1;
          const pushResult = yield* remoteOpen.openThread({
            deviceId: "iphone",
            threadId: THREAD_ID,
          });
          expect(pushResult.transport).toBe("direct-push");
          expect(pushCalls).toEqual([{ deviceId: "apns-iphone-1", threadId: THREAD_ID }]);

          // 4. Active foreground iPhone navigates instantaneously over WebSocket
          const eventFiber = yield* remoteOpen.streamEvents.pipe(
            Stream.take(1),
            Stream.runCollect,
            Effect.forkScoped({ startImmediately: true }),
          );
          yield* remoteOpen.reportClientActivity(
            AuthSessionId.make("sess-iphone"),
            RpcClientId.make(7),
            {
              clientId: "mobile-apns-iphone-1",
              clientKind: "mobile",
              visible: true,
              focused: true,
              recentlyInteracted: true,
              appState: "active",
              scopes: [],
              observedAt: yield* DateTime.now,
              identity: { formFactor: "phone", os: "iOS", deviceName: "iPhone" },
            },
          );
          const wsResult = yield* remoteOpen.openThread({
            deviceId: "iphone",
            threadId: THREAD_ID,
          });
          expect(wsResult.transport).toBe("websocket");
          const events = yield* Fiber.join(eventFiber);
          expect(events).toHaveLength(1);
          expect(events[0]?.targetClientIds).toEqual(["mobile-apns-iphone-1"]);
          expect(events[0]?.threadId).toBe(THREAD_ID);
        }).pipe(Effect.provide(testLayer));
      }),
  );

  it.effect(
    "writes atomic 0600 active-dictation.json per canonical fleet device ID, tracks server speech streams, and expires stale leases",
    () =>
      Effect.gen(function* () {
        const rootDir = makeTempDir();
        const stateDir = NodePath.join(rootDir, "userdata");
        NodeFS.mkdirSync(stateDir, { recursive: true });
        const dictationPath = NodePath.join(stateDir, RemoteOpenService.ACTIVE_DICTATION_FILE_NAME);

        const testLayer = dictationTestLayer(stateDir);

        yield* Effect.gen(function* () {
          const remoteOpen = yield* RemoteOpenService.RemoteOpenService;

          // 1. iPhone client reports active dictation -> immediately written to 0600 active-dictation.json.
          yield* remoteOpen.reportClientActivity(
            AuthSessionId.make("sess-iphone"),
            RpcClientId.make(1),
            {
              clientId: "mobile-iphone-1",
              clientKind: "mobile",
              visible: true,
              focused: true,
              recentlyInteracted: true,
              appState: "active",
              scopes: [],
              observedAt: yield* DateTime.now,
              identity: { formFactor: "phone", os: "iOS", deviceName: "Michael's iPhone" },
              voiceInput: {
                active: true,
                phase: "recording",
                startedAtMs: 1_000,
                ownerKey: "thread:iphone",
              },
            },
          );

          expect(NodeFS.existsSync(dictationPath)).toBe(true);
          const mode = NodeFS.statSync(dictationPath).mode & 0o777;
          expect(mode).toBe(0o600);
          const onDisk = JSON.parse(NodeFS.readFileSync(dictationPath, "utf8"));
          expect(onDisk.version).toBe(1);
          expect(onDisk.devices.iphone).toMatchObject({
            active: true,
            phase: "recording",
            clientId: "mobile-iphone-1",
            startedAtMs: 1_000,
            ownerKey: "thread:iphone",
          });

          // 2. Active server speech stream attributes to connected client's canonical device ID even when client voiceInput is off.
          yield* remoteOpen.reportClientActivity(
            AuthSessionId.make("sess-m5"),
            RpcClientId.make(2),
            {
              clientId: "desktop-m5-1",
              clientKind: "desktop-renderer",
              visible: true,
              focused: true,
              recentlyInteracted: true,
              appState: "active",
              scopes: [],
              observedAt: yield* DateTime.now,
              identity: { os: "macOS", connection: "local" },
            },
          );
          yield* remoteOpen.trackSpeechStream(
            AuthSessionId.make("sess-m5"),
            Effect.gen(function* () {
              const duringStream = yield* remoteOpen.getDictationStatus;
              expect(duringStream.activeSpeechStreams).toBe(1);
              expect(duringStream.devices.m5).toMatchObject({
                active: true,
                phase: "transcribing",
                clientId: "desktop-m5-1",
              });
            }),
          );
          const afterStream = yield* remoteOpen.getDictationStatus;
          expect(afterStream.activeSpeechStreams).toBe(0);
          expect(afterStream.devices.m5).toBeUndefined();

          // 3. Lease expires after 45s if client stops heartbeating without disconnecting.
          yield* TestClock.adjust(`${RemoteOpenService.DICTATION_LEASE_TTL_MS + 1_000} millis`);
          const afterExpiry = yield* remoteOpen.getDictationStatus;
          expect(afterExpiry.devices.iphone).toBeUndefined();
        }).pipe(Effect.provide(testLayer));
      }),
  );

  it.effect("keeps a device busy while any of its tabs dictates, through a dropped socket", () =>
    Effect.gen(function* () {
      const stateDir = makeTempDir();
      const onDisk = Effect.sync(
        () =>
          JSON.parse(
            NodeFS.readFileSync(
              NodePath.join(stateDir, RemoteOpenService.ACTIVE_DICTATION_FILE_NAME),
              "utf8",
            ),
          ) as ActiveDictationSnapshot,
      );
      yield* Effect.gen(function* () {
        const remoteOpen = yield* RemoteOpenService.RemoteOpenService;
        const browser = AuthSessionId.make("sess-browser");
        const [dictatingTab, idleTab, reloadedTab] = [1, 2, 3].map((id) => RpcClientId.make(id));
        const recording = { active: true, phase: "recording", ownerKey: "thread:a" } as const;

        yield* remoteOpen.reportClientActivity(
          browser,
          dictatingTab!,
          dictationReport("web", recording),
        );
        yield* remoteOpen.reportClientActivity(browser, idleTab!, dictationReport("web"));
        // A stream in this browser session belongs to the tab that dictates.
        yield* remoteOpen.trackSpeechStream(
          browser,
          Effect.gen(function* () {
            expect((yield* onDisk).devices.m5).toMatchObject(recording);
          }),
        );
        yield* remoteOpen.removeRpcClient(browser, idleTab!);
        expect((yield* onDisk).devices.m5).toMatchObject(recording);

        // The dictating tab loses its socket; an idle tab that connects does not clear it.
        yield* TestClock.adjust("10 seconds");
        yield* remoteOpen.removeRpcClient(browser, dictatingTab!);
        yield* remoteOpen.reportClientActivity(browser, idleTab!, dictationReport("web"));
        expect((yield* onDisk).devices.m5).toMatchObject(recording);

        // The reconnected tab takes the recording over, and its end clears the device at once.
        yield* remoteOpen.reportClientActivity(
          browser,
          reloadedTab!,
          dictationReport("web", recording),
        );
        yield* remoteOpen.reportClientActivity(browser, reloadedTab!, dictationReport("web"));
        expect((yield* onDisk).devices).toEqual({});

        // A phone that never comes back holds its device only until the lease ends.
        const phone = AuthSessionId.make("sess-iphone");
        yield* remoteOpen.reportClientActivity(
          phone,
          RpcClientId.make(4),
          dictationReport("mobile", recording),
        );
        yield* remoteOpen.removeRpcClient(phone, RpcClientId.make(4));
        expect((yield* onDisk).devices.iphone).toMatchObject(recording);
        expect(
          (yield* remoteOpen.listDevices).flatMap((device) => device.connectedClientIds),
        ).not.toContain("mobile-iphone-1");
        yield* TestClock.adjust(`${RemoteOpenService.DICTATION_LEASE_TTL_MS + 1_000} millis`);
        expect((yield* onDisk).devices).toEqual({});
      }).pipe(Effect.provide(dictationTestLayer(stateDir)));
    }),
  );

  it.effect("renews the exported lease for as long as a server speech stream runs", () =>
    Effect.gen(function* () {
      const stateDir = makeTempDir();
      yield* Effect.gen(function* () {
        const remoteOpen = yield* RemoteOpenService.RemoteOpenService;
        const phone = AuthSessionId.make("sess-iphone");
        yield* remoteOpen.reportClientActivity(phone, RpcClientId.make(1), {
          ...dictationReport("mobile"),
          ttlMs: 120_000,
        });
        yield* remoteOpen.trackSpeechStream(
          phone,
          Effect.gen(function* () {
            for (let elapsedMs = 0; elapsedMs < 90_000; elapsedMs += 5_000) {
              yield* TestClock.adjust("5 seconds");
              const nowMs = yield* Clock.currentTimeMillis;
              const snapshot = JSON.parse(
                NodeFS.readFileSync(
                  NodePath.join(stateDir, RemoteOpenService.ACTIVE_DICTATION_FILE_NAME),
                  "utf8",
                ),
              ) as ActiveDictationSnapshot;
              expect(snapshot.activeSpeechStreams).toBe(1);
              expect(snapshot.devices.iphone?.leaseExpiresAtMs).toBeGreaterThan(nowMs);
            }
          }),
        );
      }).pipe(Effect.provide(dictationTestLayer(stateDir)));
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
    const watcher = NodeFS.watch(directory, (_event, changed) => {
      if (changed !== fileName) return;
      watcher.close();
      resume(Effect.void);
    });
    return Effect.sync(() => watcher.close());
  });

describe("dictation status through a real server", () => {
  it.live("a voice report over /ws reaches the HTTP status and active-dictation.json", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-dictation-e2e-" });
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
      // The server records its runtime state once it answers requests.
      yield* Fiber.join(ready).pipe(
        Effect.raceFirst(
          Effect.flatMap(server.exitCode, (code) =>
            Effect.die(new Error(`server exited with ${code} before it was ready`)),
          ),
        ),
      );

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

      const readBoth = Effect.promise(async () => {
        const response = await fetch(`${origin}/api/remote-control/dictation-status`);
        expect(response.status).toBe(200);
        return {
          http: (await response.json()) as ActiveDictationSnapshot,
          disk: JSON.parse(
            NodeFS.readFileSync(
              NodePath.join(stateDir, RemoteOpenService.ACTIVE_DICTATION_FILE_NAME),
              "utf8",
            ),
          ) as ActiveDictationSnapshot,
        };
      });

      yield* client[WS_METHODS.serverReportClientActivity](
        dictationReport("mobile", { active: true, phase: "recording", ownerKey: "thread:e2e" }),
      );
      const during = yield* readBoth;
      for (const snapshot of [during.http, during.disk]) {
        expect(snapshot.devices.iphone).toMatchObject({
          active: true,
          phase: "recording",
          clientId: "mobile-iphone-1",
          ownerKey: "thread:e2e",
        });
      }

      yield* client[WS_METHODS.serverReportClientActivity](dictationReport("mobile"));
      const after = yield* readBoth;
      expect(after.http.devices).toEqual({});
      expect(after.disk.devices).toEqual({});
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
