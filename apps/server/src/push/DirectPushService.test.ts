// oxlint-disable effecttsgo/node-builtin-import -- Tests direct APNs JWT signing, payload shapes, and token persistence.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  buildDirectApnsAlertPayload,
  buildDirectApnsClearPayload,
  buildDirectApnsLiveActivityEndPayload,
  buildDirectApnsLiveActivityUpdatePayload,
  type DirectApnsConfig,
  type DirectApnsTransport,
  directPushCollapseId,
  directPushLiveActivityTopic,
  signDirectApnsJwt,
} from "./DirectApnsClient.ts";
import * as DirectPushService from "./DirectPushService.ts";

const ENV_ID = EnvironmentId.make("a0dbf765-2746-4963-b6a6-1b6d112c00ed");
const PROJECT_ID = ProjectId.make("proj-1");
const THREAD_A = ThreadId.make("thread-a");
const THREAD_B = ThreadId.make("thread-b");

const T0 = DateTime.makeUnsafe("2026-12-05T20:00:00.000Z");
const T1 = DateTime.makeUnsafe("2026-12-05T20:01:00.000Z");
const T2 = DateTime.makeUnsafe("2026-12-05T20:02:00.000Z");
const T3 = DateTime.makeUnsafe("2026-12-05T20:03:00.000Z");

function makeShell(
  overrides: Partial<OrchestrationV2ThreadShell> & { readonly id: ThreadId },
): OrchestrationV2ThreadShell {
  return {
    projectId: PROJECT_ID,
    title: "Fix push notifications",
    providerInstanceId: "antigravity" as never,
    modelSelection: { instanceId: "antigravity" as never, model: "gemini-4-neon" as never },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: overrides.id,
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: "run-1" as never,
    activeRunId: null,
    status: "completed",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: T0,
    updatedAt: T1,
    latestRunRequestedAt: T0,
    latestRunStartedAt: T0,
    latestRunCompletedAt: T1,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

function makeTestLayer(input: {
  readonly tmpDir: string;
  readonly shells: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>;
  readonly transport: DirectApnsTransport;
  readonly completionPushOnlyFrom?: ReadonlyArray<string>;
}) {
  const config: DirectApnsConfig = {
    teamId: "4EC72DECN9",
    keyId: "Z3FFD294T4",
    privateKeyPem: "fake",
    source: "test",
  };
  return Layer.effect(
    DirectPushService.DirectPushService,
    DirectPushService.makeWithOptions({
      transport: input.transport,
      loadConfig: () => config,
      startedAtMs: DateTime.toEpochMillis(T0),
    }),
  ).pipe(
    Layer.provideMerge(ServerConfig.layerTest(input.tmpDir, { prefix: "t3-direct-push-" })),
    Layer.provideMerge(
      ServerSettings.layerTest({ completionPushOnlyFrom: input.completionPushOnlyFrom ?? [] }),
    ),
    Layer.provide(NodeServices.layer),
    Layer.provide(
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(ENV_ID),
      } as never),
    ),
    Layer.provide(
      Layer.succeed(ThreadManagement.ThreadManagementService, {
        getThreadShell: (id: ThreadId) => Effect.succeed(input.shells.get(id) ?? null),
        getShellSnapshot: () =>
          Effect.succeed({
            snapshotSequence: 1,
            threads: [...input.shells.values()],
            archivedThreads: [],
          }),
        streamDomainEvents: Stream.empty,
      } as never),
    ),
    Layer.provide(
      Layer.succeed(ProjectService.ProjectService, {
        snapshot: Effect.succeed({ projects: [{ id: PROJECT_ID, title: "t3code" }] }),
      } as never),
    ),
  );
}

const PHONE = {
  deviceId: "iphone-1",
  label: "Michael's iPhone",
  platform: "ios",
  bundleId: "xyz.pisspoursoftware.harness.t3",
  apsEnvironment: "sandbox",
  pushToken: "token-iphone",
  notificationsEnabled: true,
} as const;

describe("DirectApnsClient", () => {
  it("produces deterministic <=64-byte collapse IDs and valid ES256 APNs JWTs", () => {
    const collapseId = directPushCollapseId(ENV_ID, THREAD_A);
    assert.isAtMost(Buffer.byteLength(collapseId, "utf8"), 64);
    assert.strictEqual(collapseId, directPushCollapseId(ENV_ID, THREAD_A));
    assert.notStrictEqual(collapseId, directPushCollapseId(ENV_ID, THREAD_B));

    const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const jwt = signDirectApnsJwt({
      teamId: "4EC72DECN9",
      keyId: "Z3FFD294T4",
      privateKeyPem,
      issuedAtUnixSeconds: 1_796_500_000,
    });
    const parts = jwt.split(".");
    assert.strictEqual(parts.length, 3);
    const verified = NodeCrypto.verify(
      "sha256",
      Buffer.from(`${parts[0]}.${parts[1]}`),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(parts[2]!, "base64url"),
    );
    assert.isTrue(verified);

    const alertPayload = buildDirectApnsAlertPayload({
      environmentId: ENV_ID,
      threadId: THREAD_A,
      title: "Thread completed",
      subtitle: "t3code",
      body: "All tests pass",
      badge: 2,
      deepLink: `/threads/${ENV_ID}/${THREAD_A}`,
      collapseId,
    });
    assert.deepInclude(alertPayload.aps as Record<string, unknown>, {
      badge: 2,
      sound: "default",
      "thread-id": `${ENV_ID}/${THREAD_A}`,
    });

    const clearPayload = buildDirectApnsClearPayload({
      environmentId: ENV_ID,
      threadId: THREAD_A,
      badge: 1,
      collapseId,
    });
    assert.deepInclude(clearPayload.aps as Record<string, unknown>, {
      "content-available": 1,
      badge: 1,
    });
    assert.strictEqual(clearPayload.t3Action, "clear_thread_notifications");
  });
});

describe("DirectPushService", () => {
  it.effect(
    "notifies all Apple devices on completion, heals sandbox/production mismatch, and sends silent cleanup pushes when read",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-direct-push-test-"));
        try {
          const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
            [THREAD_A, makeShell({ id: THREAD_A, title: "Alpha task", latestRunCompletedAt: T1 })],
            [THREAD_B, makeShell({ id: THREAD_B, title: "Beta task", latestRunCompletedAt: T2 })],
          ]);

          const sent: Array<{
            readonly deviceToken: string;
            readonly apsEnvironment: "sandbox" | "production";
            readonly apnsTopic?: string;
            readonly pushType: "alert" | "background" | "liveactivity";
            readonly payload: Record<string, unknown>;
          }> = [];

          const fakeTransport: DirectApnsTransport = {
            send: async (req) => {
              sent.push({
                deviceToken: req.deviceToken,
                apsEnvironment: req.apsEnvironment,
                ...(req.apnsTopic ? { apnsTopic: req.apnsTopic } : {}),
                pushType: req.pushType,
                payload: req.payload,
              });
              // Simulate a device initially registered as "production" that actually needs "sandbox".
              if (req.deviceToken === "token-ipad" && req.apsEnvironment === "production") {
                return { ok: false, status: 400, reason: "BadDeviceToken", apnsId: null };
              }
              return { ok: true, status: 200, reason: null, apnsId: "apns-ok" };
            },
          };

          const layer = makeTestLayer({ tmpDir, shells, transport: fakeTransport });

          yield* Effect.gen(function* () {
            const service = yield* DirectPushService.DirectPushService;
            yield* service.registerDevice({
              deviceId: "iphone-1",
              label: "Michael's iPhone",
              platform: "ios",
              bundleId: "xyz.pisspoursoftware.harness.t3",
              apsEnvironment: "sandbox",
              pushToken: "token-iphone",
              notificationsEnabled: true,
            });
            yield* service.registerDevice({
              deviceId: "ipad-1",
              label: "Michael's iPad",
              platform: "ipados",
              bundleId: "xyz.pisspoursoftware.harness.t3",
              apsEnvironment: "production",
              pushToken: "token-ipad",
              notificationsEnabled: true,
            });
            yield* service.registerDevice({
              deviceId: "vision-1",
              label: "Michael's Apple Vision Pro",
              platform: "visionos",
              bundleId: "xyz.pisspoursoftware.harness.t3",
              apsEnvironment: "sandbox",
              pushToken: "token-vision",
              notificationsEnabled: true,
            });

            // Thread A completes -> alerts all 3 devices (plus 1 sandbox self-heal retry for iPad), badge=1.
            yield* service.processThread(THREAD_A);
            const afterA = sent.filter((item) => item.pushType === "alert");
            assert.strictEqual(afterA.length, 4);
            assert.strictEqual(
              (afterA[0]?.payload.aps as { readonly badge?: number } | undefined)?.badge,
              1,
            );

            // Duplicate re-evaluation of Thread A must NOT re-alert.
            yield* service.processThread(THREAD_A);
            assert.strictEqual(sent.filter((item) => item.pushType === "alert").length, 4);

            // Thread B completes -> alerts all 3 devices directly on sandbox (iPad was healed!), badge=2.
            yield* service.processThread(THREAD_B);
            const status = yield* service.getStatus;
            assert.strictEqual(status.activeAlertCount, 2);
            assert.strictEqual(
              status.devices.find((d) => d.deviceId === "ipad-1")?.apsEnvironment,
              "sandbox",
            );

            // Reading Thread A on any device sends silent cleanup pushes to all 3 devices with badge=1.
            shells.set(
              THREAD_A,
              makeShell({
                id: THREAD_A,
                title: "Alpha task",
                latestRunCompletedAt: T1,
                lastVisitedAt: T3,
              }),
            );
            yield* service.processThread(THREAD_A);
            const clearsAfterA = sent.filter((item) => item.pushType === "background");
            assert.strictEqual(clearsAfterA.length, 3);
            assert.strictEqual(
              (clearsAfterA[0]?.payload.aps as { readonly badge?: number } | undefined)?.badge,
              1,
            );
            assert.strictEqual(clearsAfterA[0]?.payload.t3Action, "clear_thread_notifications");
            assert.strictEqual(clearsAfterA[0]?.payload.threadId, THREAD_A);

            // Archiving Thread B sends silent cleanup pushes with badge=0.
            shells.set(
              THREAD_B,
              makeShell({
                id: THREAD_B,
                title: "Beta task",
                latestRunCompletedAt: T2,
                archivedAt: T3,
              }),
            );
            yield* service.processThread(THREAD_B);
            const clearsAfterB = sent.filter((item) => item.pushType === "background");
            assert.strictEqual(clearsAfterB.length, 6);
            assert.strictEqual(
              (clearsAfterB[3]?.payload.aps as { readonly badge?: number } | undefined)?.badge,
              0,
            );
          }).pipe(Effect.provide(layer));
        } finally {
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it("builds valid APNs liveactivity update/end payloads under 4 KB with stringified props", () => {
    const aggregate = {
      title: "T3 Code",
      subtitle: "1 active agent",
      activeCount: 1,
      updatedAt: "2026-12-06T00:05:00.000Z",
      urlScheme: "xyz.pisspoursoftware.harness.t3",
      activities: [
        {
          environmentId: ENV_ID,
          threadId: THREAD_A,
          projectTitle: "t3code",
          threadTitle: "Fix live activities",
          modelTitle: "gpt-5.4",
          phase: "running" as const,
          status: "Working",
          updatedAt: "2026-12-06T00:05:00.000Z",
          deepLink: `/threads/${ENV_ID}/${THREAD_A}`,
        },
      ],
    };
    const updatePayload = buildDirectApnsLiveActivityUpdatePayload({
      timestampSeconds: 1_765_000_000,
      staleDateSeconds: 1_765_000_600,
      aggregate,
    });
    const updateAps = updatePayload.aps as Record<string, unknown>;
    assert.strictEqual(updateAps.event, "update");
    assert.strictEqual(updateAps["stale-date"], 1_765_000_600);
    const contentState = updateAps["content-state"] as { name: string; props: string };
    assert.strictEqual(contentState.name, "AgentActivity");
    assert.strictEqual(JSON.parse(contentState.props).urlScheme, "xyz.pisspoursoftware.harness.t3");
    assert.isBelow(Buffer.byteLength(JSON.stringify(updatePayload), "utf8"), 4096);

    const endPayload = buildDirectApnsLiveActivityEndPayload({
      timestampSeconds: 1_765_000_100,
      dismissalDateSeconds: 1_765_000_400,
      aggregate: { ...aggregate, activeCount: 0, subtitle: "Agent work completed" },
    });
    assert.strictEqual((endPayload.aps as Record<string, unknown>).event, "end");
    assert.strictEqual(
      (endPayload.aps as Record<string, unknown>)["dismissal-date"],
      1_765_000_400,
    );
    assert.strictEqual(
      directPushLiveActivityTopic("xyz.pisspoursoftware.harness.t3"),
      "xyz.pisspoursoftware.harness.t3.push-type.liveactivity",
    );
  });

  it.effect(
    "pushes APNs liveactivity updates and ends cleanly when active threads finish, without clobbering idle devices",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "t3-direct-push-live-activity-"),
        );
        try {
          const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
            [
              THREAD_A,
              makeShell({
                id: THREAD_A,
                title: "Ship Live Activities",
                status: "running",
                latestRunCompletedAt: null,
                updatedAt: T1,
              }),
            ],
          ]);

          const sent: Array<{
            readonly deviceToken: string;
            readonly apnsTopic?: string;
            readonly pushType: "alert" | "background" | "liveactivity";
            readonly payload: Record<string, unknown>;
          }> = [];
          let rejectLiveToken = false;

          const fakeTransport: DirectApnsTransport = {
            send: async (req) => {
              sent.push({
                deviceToken: req.deviceToken,
                ...(req.apnsTopic ? { apnsTopic: req.apnsTopic } : {}),
                pushType: req.pushType,
                payload: req.payload,
              });
              if (rejectLiveToken && req.pushType === "liveactivity") {
                return { ok: false, status: 410, reason: "Unregistered", apnsId: null };
              }
              return { ok: true, status: 200, reason: null, apnsId: "apns-la" };
            },
          };

          const layer = makeTestLayer({ tmpDir, shells, transport: fakeTransport });

          yield* Effect.gen(function* () {
            const service = yield* DirectPushService.DirectPushService;
            yield* service.registerDevice({
              deviceId: "iphone-la",
              label: "Michael's iPhone",
              platform: "ios",
              bundleId: "xyz.pisspoursoftware.harness.t3",
              apsEnvironment: "sandbox",
              pushToken: "alert-token-1",
              notificationsEnabled: true,
              liveActivitiesEnabled: true,
            });

            // Registering a Live Activity push token immediately syncs the running thread.
            yield* service.registerLiveActivity({
              deviceId: "iphone-la",
              activityId: "act-1",
              activityPushToken: "live-token-1",
            });
            const updates = sent.filter((item) => item.pushType === "liveactivity");
            assert.strictEqual(updates.length, 1);
            assert.strictEqual(updates[0]?.deviceToken, "live-token-1");
            assert.strictEqual(
              updates[0]?.apnsTopic,
              "xyz.pisspoursoftware.harness.t3.push-type.liveactivity",
            );
            assert.strictEqual(
              (updates[0]?.payload.aps as Record<string, unknown> | undefined)?.event,
              "update",
            );

            // Re-processing unchanged state does NOT send duplicate Live Activity pushes.
            yield* service.processThread(THREAD_A);
            assert.strictEqual(sent.filter((item) => item.pushType === "liveactivity").length, 1);

            // Thread completes -> sends APNs `end` event and clears the ended activity token.
            shells.set(
              THREAD_A,
              makeShell({
                id: THREAD_A,
                title: "Ship Live Activities",
                status: "completed",
                latestRunCompletedAt: T2,
                updatedAt: T2,
              }),
            );
            yield* service.processThread(THREAD_A);
            const afterEnd = sent.filter((item) => item.pushType === "liveactivity");
            assert.strictEqual(afterEnd.length, 2);
            assert.strictEqual(
              (afterEnd[1]?.payload.aps as Record<string, unknown> | undefined)?.event,
              "end",
            );
            const statusAfterEnd = yield* service.getStatus;
            assert.strictEqual(statusAfterEnd.devices[0]?.hasLiveActivityToken, false);

            // Registering a new token while this server has 0 active threads does NOT send `end`
            // (so an idle second Mac never kills an active card driven by another server).
            yield* service.registerLiveActivity({
              deviceId: "iphone-la",
              activityId: "act-2",
              activityPushToken: "live-token-idle",
            });
            assert.strictEqual(sent.filter((item) => item.pushType === "liveactivity").length, 2);

            // A 410 on a Live Activity token clears only the live token, keeping the device intact.
            rejectLiveToken = true;
            shells.set(
              THREAD_A,
              makeShell({
                id: THREAD_A,
                title: "Second task",
                status: "running",
                latestRunCompletedAt: null,
                updatedAt: T3,
              }),
            );
            yield* service.processThread(THREAD_A);
            const statusAfter410 = yield* service.getStatus;
            assert.strictEqual(statusAfter410.devices.length, 1);
            assert.strictEqual(statusAfter410.devices[0]?.hasLiveActivityToken, false);
          }).pipe(Effect.provide(layer));
        } finally {
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "rings for a delegated agent's question under its top-level thread, clears it once answered, and logs both",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-direct-push-child-"));
        try {
          const ask = (
            id: ThreadId,
            parentThreadId: ThreadId,
            creationSource: "mcp" | "provider",
          ) =>
            makeShell({
              id,
              title: "Question desk",
              status: "running",
              activityRunStatus: "running",
              creationSource,
              lineage: {
                rootThreadId: THREAD_A,
                parentThreadId,
                relationshipToParent: "subagent",
              },
              pendingRuntimeRequest: {
                id: `request-${id}` as never,
                kind: "user_input",
                createdAt: T1,
              },
            });
          // The question sits two levels down, under a delegated lead that is still working.
          const lead = ThreadId.make("thread-lead");
          const native = ThreadId.make("thread-native");
          const running = { status: "running", activityRunStatus: "running" } as const;
          const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
            [THREAD_A, makeShell({ id: THREAD_A, title: "Front door", ...running })],
            [lead, { ...ask(lead, THREAD_A, "mcp"), title: "Lead", pendingRuntimeRequest: null }],
            [THREAD_B, ask(THREAD_B, lead, "mcp")],
            [native, ask(native, THREAD_A, "provider")],
          ]);
          const sent: Array<Parameters<DirectApnsTransport["send"]>[0]> = [];
          const transport: DirectApnsTransport = {
            send: async (request) => {
              sent.push(request);
              return { ok: true, status: 200, reason: null, apnsId: "apns-ok" };
            },
          };

          yield* Effect.gen(function* () {
            const service = yield* DirectPushService.DirectPushService;
            const { stateDir } = yield* ServerConfig.ServerConfig;
            yield* service.registerDevice(PHONE);

            yield* service.processThread(native);
            assert.strictEqual(sent.length, 0);

            yield* service.processThread(THREAD_B);
            yield* service.processThread(THREAD_B);
            assert.strictEqual(sent.length, 1);
            assert.deepInclude(sent[0]?.payload.aps as Record<string, unknown>, {
              alert: {
                title: "Input needed",
                subtitle: "t3code",
                body: "Front door: Question desk",
              },
            });
            assert.deepInclude(sent[0]?.payload.body as Record<string, unknown>, {
              deepLink: `/threads/${ENV_ID}/${THREAD_B}`,
            });

            shells.set(THREAD_B, {
              ...ask(THREAD_B, lead, "mcp"),
              pendingRuntimeRequest: null,
            });
            yield* service.processThread(THREAD_B);
            assert.deepStrictEqual(
              sent.map((request) => request.pushType),
              ["alert", "background"],
            );

            const log = NodeFS.readFileSync(
              NodePath.join(stateDir, "direct-push-log.jsonl"),
              "utf8",
            )
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line) as Record<string, unknown>);
            assert.strictEqual(log.length, 2);
            const alert = { threadId: THREAD_B, kind: "input", threadTitle: "Question desk" };
            assert.deepInclude(log[0], { ...alert, event: "push", topLevelThreadId: THREAD_A });
            assert.deepInclude(log[1], {
              ...alert,
              event: "clear",
              alertKey: log[0]?.alertKey,
              sentAt: log[0]?.sentAt,
              readAt: null,
            });
          }).pipe(Effect.provide(makeTestLayer({ tmpDir, shells, transport })));
        } finally {
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect("completionPushOnlyFrom silences completions elsewhere, and only completions", () =>
    Effect.gen(function* () {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-direct-push-desk-"));
      try {
        const elsewhere = ProjectId.make("proj-elsewhere");
        const named = ThreadId.make("thread-named");
        const failed = ThreadId.make("thread-failed");
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [THREAD_A, makeShell({ id: THREAD_A })],
          [THREAD_B, makeShell({ id: THREAD_B, projectId: elsewhere })],
          [named, makeShell({ id: named, projectId: elsewhere })],
          [failed, makeShell({ id: failed, projectId: elsewhere, status: "failed" })],
        ]);
        const rang: Array<unknown> = [];
        const transport: DirectApnsTransport = {
          send: async (request) => {
            rang.push((request.payload.body as { readonly threadId?: string }).threadId);
            return { ok: true, status: 200, reason: null, apnsId: "apns-ok" };
          },
        };
        yield* Effect.gen(function* () {
          const service = yield* DirectPushService.DirectPushService;
          const settings = yield* ServerSettings.ServerSettingsService;
          yield* service.registerDevice(PHONE);
          for (const id of [THREAD_A, THREAD_B, named, failed]) yield* service.processThread(id);
          assert.deepStrictEqual(rang, [THREAD_A, named, failed]);
          assert.strictEqual((yield* service.getStatus).activeAlertCount, 3);

          // Turning it off does not ring for what finished while it was on.
          yield* settings.updateSettings({ completionPushOnlyFrom: [] });
          yield* service.processThread(THREAD_B);
          assert.strictEqual(rang.length, 3);
        }).pipe(
          Effect.provide(
            makeTestLayer({
              tmpDir,
              shells,
              transport,
              completionPushOnlyFrom: [PROJECT_ID, named],
            }),
          ),
        );
      } finally {
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      }
    }),
  );
});
