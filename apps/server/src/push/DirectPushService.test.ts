// oxlint-disable effecttsgo/node-builtin-import -- Tests direct APNs JWT signing, payload shapes, and token persistence.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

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
  resolveDirectPushDelivery,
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

interface ShellLoad {
  readonly kind: "thread" | "index" | "panel";
  readonly ids: ReadonlyArray<ThreadId>;
}

function makeTestLayer(input: {
  readonly tmpDir: string;
  readonly shells: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>;
  readonly transport: DirectApnsTransport;
  readonly completionPushOnlyFrom?: ReadonlyArray<string>;
  readonly events?: Stream.Stream<{
    readonly type: string;
    readonly threadId: ThreadId;
    readonly payload?: unknown;
  }>;
  /** Runs once each read has its value, so a test can record it, or change threads behind it. */
  readonly onLoad?: (load: ShellLoad) => Effect.Effect<unknown, "unreadable">;
  readonly liveActivityCooldownMs?: number;
  readonly maxPushLogBytes?: number;
}) {
  const onLoad = input.onLoad ?? (() => Effect.void);
  const active = () => [...input.shells.values()].filter((shell) => shell.archivedAt === null);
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
      ...(input.liveActivityCooldownMs === undefined
        ? {}
        : { liveActivityCooldownMs: input.liveActivityCooldownMs }),
      ...(input.maxPushLogBytes === undefined ? {} : { maxPushLogBytes: input.maxPushLogBytes }),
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
        getThreadShell: (id: ThreadId) =>
          Effect.suspend(() => {
            const shell = input.shells.get(id) ?? null;
            return onLoad({ kind: "thread", ids: [id] }).pipe(Effect.as(shell));
          }),
        listActiveShellIndex: () =>
          Effect.suspend(() => {
            const index = active().map((shell) => ({
              ...shell,
              mayBeLive: shell.status === "running" || shell.pendingRuntimeRequest !== null,
              hasRemoteTasks: false,
              hasActionableProposedPlan: shell.hasActionableProposedPlan,
            }));
            return onLoad({ kind: "index", ids: [] }).pipe(Effect.as(index));
          }),
        getShellSnapshot: (options?: { readonly threadIds?: ReadonlyArray<ThreadId> }) =>
          Effect.suspend(() => {
            const threads = active().filter(
              (shell) => options?.threadIds === undefined || options.threadIds.includes(shell.id),
            );
            return onLoad({ kind: "panel", ids: threads.map((shell) => shell.id) }).pipe(
              Effect.as({ snapshotSequence: 1, threads, archivedThreads: [] }),
            );
          }),
        streamDomainEvents: input.events ?? Stream.empty,
      } as never),
    ),
    Layer.provide(
      Layer.succeed(ProjectService.ProjectService, {
        snapshot: Effect.succeed({ projects: [{ id: PROJECT_ID, title: "t3code" }] }),
      } as never),
    ),
  );
}

const okTransport = (
  sent: Array<Parameters<DirectApnsTransport["send"]>[0]>,
): DirectApnsTransport => ({
  send: async (request) => {
    sent.push(request);
    return { ok: true, status: 200, reason: null, apnsId: "apns-ok" };
  },
});

const withTmpDir = <A, E, R>(use: (tmpDir: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-direct-push-"))),
    use,
    (tmpDir) => Effect.sync(() => NodeFS.rmSync(tmpDir, { recursive: true, force: true })),
  );

const readPushLog = (stateDir: string) =>
  NodeFS.readFileSync(NodePath.join(stateDir, "direct-push-log.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

const PHONE = {
  deviceId: "iphone-1",
  label: "Michael's iPhone",
  platform: "ios",
  bundleId: "xyz.pisspoursoftware.harness.t3",
  apsEnvironment: "sandbox",
  pushToken: "token-iphone",
  notificationsEnabled: true,
  preferencesVersion: 2,
  notifyOnCompletion: true,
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

    const completionDelivery = resolveDirectPushDelivery("completion");
    assert.deepStrictEqual(completionDelivery, { interruptionLevel: "passive", priority: "5" });
    const completionPayload = buildDirectApnsAlertPayload({
      environmentId: ENV_ID,
      threadId: THREAD_A,
      title: "Thread completed",
      subtitle: "t3code",
      body: "All tests pass",
      badge: 2,
      deepLink: `/threads/${ENV_ID}/${THREAD_A}`,
      collapseId,
      delivery: completionDelivery,
    });
    const completionAps = completionPayload.aps as Record<string, unknown>;
    assert.deepInclude(completionAps, {
      badge: 2,
      "thread-id": `${ENV_ID}/${THREAD_A}`,
      "interruption-level": "passive",
    });
    assert.isUndefined(completionAps.sound);

    assert.deepStrictEqual(resolveDirectPushDelivery("approval"), {
      interruptionLevel: "time-sensitive",
      sound: "default",
      priority: "10",
    });
    assert.deepStrictEqual(resolveDirectPushDelivery("input"), {
      interruptionLevel: "time-sensitive",
      sound: "default",
      priority: "10",
    });
    assert.deepStrictEqual(resolveDirectPushDelivery("input", { planReady: true }), {
      interruptionLevel: "active",
      sound: "default",
      priority: "10",
    });
    assert.deepStrictEqual(resolveDirectPushDelivery("failure"), {
      interruptionLevel: "active",
      sound: "default",
      priority: "10",
    });
    assert.deepStrictEqual(resolveDirectPushDelivery("open-thread"), {
      interruptionLevel: "active",
      sound: "default",
      priority: "10",
    });
    assert.deepStrictEqual(resolveDirectPushDelivery("test"), {
      interruptionLevel: "active",
      sound: "default",
      priority: "10",
    });

    const approvalPayload = buildDirectApnsAlertPayload({
      environmentId: ENV_ID,
      threadId: THREAD_A,
      title: "Approval needed",
      subtitle: "t3code",
      body: "Approve command",
      badge: 1,
      deepLink: `/threads/${ENV_ID}/${THREAD_A}`,
      collapseId,
      delivery: resolveDirectPushDelivery("approval"),
    });
    assert.deepInclude(approvalPayload.aps as Record<string, unknown>, {
      badge: 1,
      sound: "default",
      "thread-id": `${ENV_ID}/${THREAD_A}`,
      "interruption-level": "time-sensitive",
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
              preferencesVersion: 2,
              notifyOnCompletion: true,
            });
            yield* service.registerDevice({
              deviceId: "ipad-1",
              label: "Michael's iPad",
              platform: "ipados",
              bundleId: "xyz.pisspoursoftware.harness.t3",
              apsEnvironment: "production",
              pushToken: "token-ipad",
              notificationsEnabled: true,
              preferencesVersion: 2,
              notifyOnCompletion: true,
            });
            yield* service.registerDevice({
              deviceId: "vision-1",
              label: "Michael's Apple Vision Pro",
              platform: "visionos",
              bundleId: "xyz.pisspoursoftware.harness.t3",
              apsEnvironment: "sandbox",
              pushToken: "token-vision",
              notificationsEnabled: true,
              preferencesVersion: 2,
              notifyOnCompletion: true,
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

            const { stateDir } = yield* ServerConfig.ServerConfig;
            // Every push that makes the phone draw its card again leaves one line; a skipped one leaves none.
            const cards = readPushLog(stateDir).filter((line) => line.event === "card");
            assert.deepStrictEqual(
              cards.map((line) => [line.action, line.why, line.activeCount, line.ok]),
              [
                ["update", ["first"], 1, true],
                ["end", ["count", "status"], 0, true],
                ["update", ["first"], 1, false],
              ],
            );
            assert.isFalse(JSON.stringify(cards).includes("Ship Live Activities"));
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

  it.effect("keeps an unread reply's notice when the thread runs again, until it is read", () =>
    Effect.gen(function* () {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-direct-push-stays-"));
      try {
        const first = makeShell({ id: THREAD_A, title: "Front door" });
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([[THREAD_A, first]]);
        const kinds: Array<string> = [];
        const transport: DirectApnsTransport = {
          send: async (request) => {
            kinds.push(request.pushType);
            return { ok: true, status: 200, reason: null, apnsId: "apns-ok" };
          },
        };
        yield* Effect.gen(function* () {
          const service = yield* DirectPushService.DirectPushService;
          yield* service.registerDevice(PHONE);
          yield* service.processThread(THREAD_A);
          assert.deepStrictEqual(kinds, ["alert"]);

          const running = {
            ...first,
            status: "running",
            latestRunCompletedAt: null,
          } as OrchestrationV2ThreadShell;
          shells.set(THREAD_A, running);
          yield* service.processThread(THREAD_A);
          assert.deepStrictEqual(kinds, ["alert"]);
          assert.strictEqual((yield* service.getStatus).activeAlertCount, 1);

          shells.set(THREAD_A, { ...running, lastVisitedAt: T2 });
          yield* service.processThread(THREAD_A);
          assert.deepStrictEqual(kinds, ["alert", "background"]);
          assert.strictEqual((yield* service.getStatus).activeAlertCount, 0);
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

  /** Events for the worker, and a way to know it has taken every one sent so far. */
  const makePump = Effect.gen(function* () {
    const queue = yield* Queue.unbounded<{
      readonly type: string;
      readonly threadId: ThreadId;
      readonly taken?: Deferred.Deferred<void>;
    }>();
    const send = Effect.fnUntraced(function* (threadIds: ReadonlyArray<ThreadId>) {
      for (const threadId of threadIds)
        yield* Queue.offer(queue, { type: "run.updated", threadId });
      const taken = yield* Deferred.make<void>();
      yield* Queue.offer(queue, { type: "test.marker", threadId: THREAD_A, taken });
      yield* Deferred.await(taken);
    });
    const events = Stream.fromQueue(queue).pipe(
      Stream.tap((event) =>
        event.taken === undefined ? Effect.void : Deferred.succeed(event.taken, undefined),
      ),
    );
    return { send, events };
  });

  /** Sends the first event, holds its thread read, and lets the others pile up behind it. */
  const burst = Effect.fnUntraced(function* (input: {
    readonly tmpDir: string;
    readonly shells: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>;
    readonly events: ReadonlyArray<ThreadId>;
    readonly whileHeld?: () => void;
    readonly onLoad?: (
      load: ShellLoad,
      alerted: Promise<void>,
    ) => Effect.Effect<unknown, "unreadable">;
  }) {
    const pump = yield* makePump;
    const held = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const alerted = Promise.withResolvers<void>();
    const loads: Array<ShellLoad> = [];
    const sent: Array<Parameters<DirectApnsTransport["send"]>[0]> = [];
    let started = false;
    yield* Effect.gen(function* () {
      const service = yield* DirectPushService.DirectPushService;
      yield* service.registerDevice({ ...PHONE, liveActivitiesEnabled: true });
      yield* service.registerLiveActivity({
        deviceId: PHONE.deviceId,
        activityId: "act-1",
        activityPushToken: "live-token",
      });
      loads.length = 0;
      started = true;
      yield* service.start();
      const [first, ...rest] = input.events;
      yield* pump.send([first!]);
      yield* Deferred.await(held);
      input.whileHeld?.();
      yield* pump.send(rest);
      yield* Deferred.succeed(release, undefined);
      yield* service.drain;
    }).pipe(
      Effect.provide(
        makeTestLayer({
          tmpDir: input.tmpDir,
          shells: input.shells,
          events: pump.events,
          transport: {
            send: async (request) => {
              if (request.pushType === "alert") alerted.resolve();
              return okTransport(sent).send(request);
            },
          },
          onLoad: (load) =>
            Effect.gen(function* () {
              if (!started) return;
              loads.push(load);
              if (input.onLoad !== undefined) yield* input.onLoad(load, alerted.promise);
              if (load.kind !== "thread" || !(yield* Deferred.succeed(held, undefined))) return;
              yield* Deferred.await(release);
            }),
        }),
      ),
    );
    return { loads, sent };
  });

  const alertedThreads = (sent: ReadonlyArray<Parameters<DirectApnsTransport["send"]>[0]>) =>
    sent
      .filter((push) => push.pushType === "alert")
      .map((push) => (push.payload.body as { readonly threadId?: string }).threadId);

  const RUNNING = { status: "running", latestRunCompletedAt: null } as const;
  const question = (id: ThreadId) =>
    makeShell({
      id,
      ...RUNNING,
      pendingRuntimeRequest: { id: `request-${id}` as never, kind: "user_input", createdAt: T1 },
    });

  it.effect("loads a thread once for a burst of events", () =>
    withTmpDir((tmpDir) =>
      Effect.gen(function* () {
        const shells = new Map(
          [THREAD_A, THREAD_B].map((id) => [id, makeShell({ id, ...RUNNING })]),
        );
        const { loads } = yield* burst({
          tmpDir,
          shells,
          events: [THREAD_A, ...Array.from({ length: 200 }, () => THREAD_B)],
        });
        const reads = loads.filter((load) => load.kind === "thread").map((load) => load.ids[0]);
        assert.deepStrictEqual(reads, [THREAD_A, THREAD_B]);
        // One panel update can be under way when the burst ends, and one more shows its last state.
        assert.isAtMost(loads.filter((load) => load.kind === "panel").length, 2);
      }),
    ),
  );

  it.effect("rings for a change that arrives while its thread is being read", () =>
    withTmpDir((tmpDir) =>
      Effect.gen(function* () {
        const shells = new Map([[THREAD_A, makeShell({ id: THREAD_A, ...RUNNING })]]);
        const { sent } = yield* burst({
          tmpDir,
          shells,
          events: [THREAD_A, THREAD_A],
          whileHeld: () => shells.set(THREAD_A, question(THREAD_A)),
        });
        assert.deepStrictEqual(alertedThreads(sent), [THREAD_A]);
      }),
    ),
  );

  it.effect("sends an alert waiting behind a burst without waiting for the Live Activity", () =>
    withTmpDir((tmpDir) =>
      Effect.gen(function* () {
        // Past the hold-back, so the panel is asked for before the alert's thread is reached.
        yield* TestClock.adjust("1 minute");
        const asks = ThreadId.make("thread-asks");
        const busy = Array.from({ length: 5 }, (_, index) => ThreadId.make(`thread-busy-${index}`));
        const { sent } = yield* burst({
          tmpDir,
          shells: new Map<ThreadId, OrchestrationV2ThreadShell>([
            ...busy.map((id) => [id, makeShell({ id, ...RUNNING })] as const),
            [asks, question(asks)],
          ]),
          events: [...busy.flatMap((id) => [id, id, id]), asks],
          onLoad: (load, alerted) =>
            load.kind === "panel" ? Effect.promise(() => alerted) : Effect.void,
        });
        assert.deepStrictEqual(alertedThreads(sent), [asks]);
      }),
    ),
  );

  it.effect("updates the Live Activity while events never pause, but not for each one", () =>
    withTmpDir((tmpDir) =>
      Effect.gen(function* () {
        yield* TestClock.adjust("1 minute");
        const busy = Array.from({ length: 40 }, (_, index) =>
          ThreadId.make(`thread-busy-${index}`),
        );
        const panelLoaded = yield* Deferred.make<void>();
        const { loads } = yield* burst({
          tmpDir,
          shells: new Map(busy.map((id) => [id, makeShell({ id, ...RUNNING })])),
          events: busy,
          onLoad: (load) => {
            if (load.kind === "panel") return Deferred.succeed(panelLoaded, undefined);
            // The burst cannot end before the panel has been read once.
            return load.ids[0] === busy.at(-1) ? Deferred.await(panelLoaded) : Effect.void;
          },
        });
        // That one, and one for the burst's last state.
        assert.strictEqual(loads.filter((load) => load.kind === "panel").length, 2);
      }),
    ),
  );

  it.effect("a passing read failure loses no alert and ends no Live Activity", () =>
    withTmpDir((tmpDir) =>
      Effect.gen(function* () {
        let failedOnce = false;
        const { loads, sent } = yield* burst({
          tmpDir,
          shells: new Map([[THREAD_A, question(THREAD_A)]]),
          events: [THREAD_A],
          onLoad: (load) => {
            if (load.kind === "index") return Effect.fail("unreadable" as const);
            if (load.kind !== "thread" || failedOnce) return Effect.void;
            failedOnce = true;
            return Effect.fail("unreadable" as const);
          },
        });
        assert.deepStrictEqual(alertedThreads(sent), [THREAD_A]);
        assert.include(
          loads.map((load) => load.kind),
          "index",
        );
        // Only the update sent when the phone registered.
        assert.strictEqual(sent.filter((push) => push.pushType === "liveactivity").length, 1);
      }),
    ),
  );

  it.effect("keeps the Live Activity when work passes to another thread between its reads", () =>
    withTmpDir((tmpDir) =>
      Effect.gen(function* () {
        const settled = { settledOverride: "settled", settledAt: T2 } as const;
        const shells = new Map([
          [THREAD_A, makeShell({ id: THREAD_A, ...RUNNING })],
          [THREAD_B, makeShell({ id: THREAD_B, ...settled })],
        ]);
        const { sent } = yield* burst({
          tmpDir,
          shells,
          events: [THREAD_A],
          onLoad: (load) =>
            Effect.sync(() => {
              if (load.kind !== "index") return;
              shells.set(THREAD_A, makeShell({ id: THREAD_A }));
              shells.set(THREAD_B, makeShell({ id: THREAD_B, ...settled, ...RUNNING }));
            }),
        });
        const updates = sent
          .filter((push) => push.pushType === "liveactivity")
          .map((push) => (push.payload.aps as { readonly event: string }).event);
        assert.isNotEmpty(updates);
        assert.notInclude(updates, "end");
      }),
    ),
  );

  it.effect(
    "does not load idle unsettled, settled, or archived threads for the Live Activity",
    () =>
      withTmpDir((tmpDir) =>
        Effect.gen(function* () {
          const id = (name: string) => ThreadId.make(`thread-${name}`);
          const settled = { settledOverride: "settled", settledAt: T2 } as const;
          const child = (name: string, parent: ThreadId, waits: boolean) => ({
            ...(waits ? question(id(name)) : makeShell({ id: id(name) })),
            creationSource: "mcp" as const,
            activityRunStatus: waits ? ("running" as const) : null,
            lineage: {
              rootThreadId: parent,
              parentThreadId: parent,
              relationshipToParent: "subagent" as const,
            },
          });
          const waiting = child("asking-child", id("settled-parent"), true);
          const all: ReadonlyArray<OrchestrationV2ThreadShell> = [
            makeShell({ id: THREAD_A, ...RUNNING }),
            makeShell({ id: id("finished") }),
            makeShell({ id: id("settled"), ...settled }),
            makeShell({ id: id("archived"), archivedAt: T2 }),
            child("finished-child", THREAD_A, false),
            // Settled, yet the panel still shows them: one works on, one waits through its child.
            makeShell({ id: id("settled-running"), ...settled, ...RUNNING }),
            makeShell({ id: id("settled-parent"), ...settled }),
            {
              ...waiting,
              pendingRuntimeRequest: { ...waiting.pendingRuntimeRequest!, userOnly: true },
            },
          ];
          const { loads, sent } = yield* burst({
            tmpDir,
            shells: new Map(all.map((shell) => [shell.id, shell])),
            events: [THREAD_A],
          });
          const panel = loads.findLast((load) => load.kind === "panel");
          assert.sameMembers(
            [...(panel?.ids ?? [])],
            [THREAD_A, id("settled-running"), id("settled-parent"), id("asking-child")],
          );
          const shown = sent.findLast((push) => push.pushType === "liveactivity")!.payload.aps as {
            readonly "content-state": { readonly props: string };
          };
          const { activities } = JSON.parse(shown["content-state"].props) as {
            readonly activities: ReadonlyArray<{ readonly threadId: string }>;
          };
          assert.sameMembers(
            activities.map((row) => row.threadId),
            [THREAD_A, id("settled-running"), id("settled-parent")],
          );
        }),
      ),
  );

  it.effect(
    "suppresses push alerts and Live Activities for hidden threads and their subagents",
    () =>
      withTmpDir((tmpDir) =>
        Effect.gen(function* () {
          const hiddenRoot = ThreadId.make("thread-hidden-root");
          const hiddenChild = ThreadId.make("thread-hidden-child");
          const hiddenWaitingChild: OrchestrationV2ThreadShell = {
            ...question(hiddenChild),
            creationSource: "mcp",
            activityRunStatus: "running",
            lineage: {
              rootThreadId: hiddenRoot,
              parentThreadId: hiddenRoot,
              relationshipToParent: "subagent",
              hidden: true,
            },
          };
          const hiddenRunningRoot = makeShell({
            id: hiddenRoot,
            ...RUNNING,
            lineage: {
              rootThreadId: hiddenRoot,
              parentThreadId: null,
              relationshipToParent: null,
              hidden: true,
            },
            pendingRuntimeRequest: {
              id: "req-hidden" as never,
              kind: "command",
              createdAt: T2,
              blocking: true,
            },
          });
          const { loads, sent } = yield* burst({
            tmpDir,
            shells: new Map<ThreadId, OrchestrationV2ThreadShell>([
              [THREAD_A, makeShell({ id: THREAD_A, ...RUNNING })],
              [hiddenRoot, hiddenRunningRoot],
              [
                hiddenChild,
                {
                  ...hiddenWaitingChild,
                  pendingRuntimeRequest: {
                    ...hiddenWaitingChild.pendingRuntimeRequest!,
                    userOnly: true,
                  },
                },
              ],
            ]),
            events: [hiddenRoot, hiddenChild, THREAD_A],
          });
          const panel = loads.findLast((load) => load.kind === "panel");
          assert.sameMembers([...(panel?.ids ?? [])], [THREAD_A]);
          assert.isEmpty(sent.filter((push) => push.pushType === "alert"));
          const shown = sent.findLast((push) => push.pushType === "liveactivity")!.payload.aps as {
            readonly "content-state": { readonly props: string };
          };
          const { activities } = JSON.parse(shown["content-state"].props) as {
            readonly activities: ReadonlyArray<{ readonly threadId: string }>;
          };
          assert.deepStrictEqual(
            activities.map((row) => row.threadId),
            [THREAD_A],
          );
        }),
      ),
  );

  it.effect(
    "ignores streaming turn-item.updated deltas and todo_list plan updates while observing state-changing turn items",
    () =>
      withTmpDir((tmpDir) =>
        Effect.gen(function* () {
          const secretThread = ThreadId.make("thread-secret-wait");
          const linkThread = ThreadId.make("thread-link-wait");
          const bgEndThread = ThreadId.make("thread-bg-end");
          const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
            [THREAD_A, makeShell({ id: THREAD_A, ...RUNNING })],
            [secretThread, makeShell({ id: secretThread, ...RUNNING })],
            [linkThread, makeShell({ id: linkThread, ...RUNNING })],
            [bgEndThread, makeShell({ id: bgEndThread, ...RUNNING })],
          ]);
          const queue = yield* Queue.unbounded<{
            readonly type: string;
            readonly threadId: ThreadId;
            readonly payload?: unknown;
            readonly taken?: Deferred.Deferred<void>;
          }>();
          const emit = Effect.fnUntraced(function* (
            events: ReadonlyArray<{
              readonly type: string;
              readonly threadId: ThreadId;
              readonly payload?: unknown;
            }>,
          ) {
            for (const event of events) yield* Queue.offer(queue, event);
            const taken = yield* Deferred.make<void>();
            yield* Queue.offer(queue, { type: "test.marker", threadId: THREAD_A, taken });
            yield* Deferred.await(taken);
          });
          const events = Stream.fromQueue(queue).pipe(
            Stream.tap((event) =>
              event.taken === undefined ? Effect.void : Deferred.succeed(event.taken, undefined),
            ),
          );
          const loads: Array<ShellLoad> = [];
          const sent: Array<Parameters<DirectApnsTransport["send"]>[0]> = [];

          yield* Effect.gen(function* () {
            const service = yield* DirectPushService.DirectPushService;
            yield* service.registerDevice({ ...PHONE, liveActivitiesEnabled: true });
            yield* service.registerLiveActivity({
              deviceId: PHONE.deviceId,
              activityId: "act-stream",
              activityPushToken: "live-token-stream",
            });
            loads.length = 0;
            sent.length = 0;
            yield* service.start();

            // 200 high-frequency streaming deltas + todo_list progress updates must be ignored.
            yield* emit([
              ...Array.from({ length: 100 }, () => ({
                type: "turn-item.updated",
                threadId: THREAD_A,
                payload: { type: "assistant_message", status: "running" },
              })),
              ...Array.from({ length: 50 }, () => ({
                type: "turn-item.updated",
                threadId: THREAD_A,
                payload: { type: "reasoning", status: "running" },
              })),
              ...Array.from({ length: 50 }, () => ({
                type: "turn-item.updated",
                threadId: THREAD_A,
                payload: { type: "command_execution", status: "running" },
              })),
              {
                type: "plan.updated",
                threadId: THREAD_A,
                payload: { kind: "todo_list" },
              },
            ]);
            yield* service.drain;

            assert.deepStrictEqual(loads, []);
            assert.deepStrictEqual(sent, []);

            // State-changing turn items (secret_request, link_request, terminal background work)
            // MUST still wake DirectPushService.
            shells.set(secretThread, question(secretThread));
            yield* emit([
              {
                type: "turn-item.updated",
                threadId: secretThread,
                payload: { type: "secret_request", status: "waiting" },
              },
            ]);
            yield* service.drain;
            assert.deepStrictEqual(alertedThreads(sent), [secretThread]);

            shells.set(linkThread, question(linkThread));
            yield* emit([
              {
                type: "turn-item.updated",
                threadId: linkThread,
                payload: { type: "link_request", status: "waiting" },
              },
            ]);
            yield* service.drain;
            assert.deepStrictEqual(alertedThreads(sent), [secretThread, linkThread]);

            shells.set(bgEndThread, makeShell({ id: bgEndThread, latestRunCompletedAt: T2 }));
            yield* emit([
              {
                type: "turn-item.updated",
                threadId: bgEndThread,
                payload: { type: "command_execution", status: "completed" },
              },
            ]);
            yield* service.drain;
            assert.deepStrictEqual(alertedThreads(sent), [secretThread, linkThread, bgEndThread]);
          }).pipe(
            Effect.provide(
              makeTestLayer({
                tmpDir,
                shells,
                transport: okTransport(sent),
                events,
                onLoad: (load) => Effect.sync(() => void loads.push(load)),
              }),
            ),
          );
        }),
      ),
  );

  it.effect(
    "surfaces unsettled actionable proposed-plan threads from the active shell index on boot without scanning idle threads",
    () =>
      withTmpDir((tmpDir) =>
        Effect.gen(function* () {
          const planThread = ThreadId.make("thread-boot-plan");
          const settledPlanThread = ThreadId.make("thread-settled-plan");
          const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
            [
              planThread,
              makeShell({
                id: planThread,
                title: "Review deployment plan",
                status: "completed",
                hasActionableProposedPlan: true,
                latestRunCompletedAt: T1,
              }),
            ],
            [
              settledPlanThread,
              makeShell({
                id: settledPlanThread,
                title: "Settled plan",
                status: "completed",
                hasActionableProposedPlan: true,
                settledOverride: "settled",
                settledAt: T2,
                latestRunCompletedAt: T1,
              }),
            ],
          ]);
          for (let i = 0; i < 300; i += 1) {
            const idleId = ThreadId.make(`thread-plan-idle-${i}`);
            shells.set(
              idleId,
              makeShell({ id: idleId, status: "completed", latestRunCompletedAt: T1 }),
            );
          }

          const loads: Array<ShellLoad> = [];
          const sent: Array<Parameters<DirectApnsTransport["send"]>[0]> = [];

          yield* Effect.gen(function* () {
            const service = yield* DirectPushService.DirectPushService;
            yield* service.registerDevice({ ...PHONE, liveActivitiesEnabled: true });
            // Register Live Activity on boot with zero prior events.
            yield* service.registerLiveActivity({
              deviceId: PHONE.deviceId,
              activityId: "act-boot-plan",
              activityPushToken: "live-token-boot-plan",
            });

            const panels = loads.filter((load) => load.kind === "panel");
            assert.strictEqual(panels.length, 1);
            assert.deepStrictEqual(panels[0]?.ids, [planThread]);

            const updates = sent.filter((req) => req.pushType === "liveactivity");
            assert.strictEqual(updates.length, 1);
            const aps = updates[0]!.payload.aps as {
              readonly event: string;
              readonly "content-state": { readonly props: string };
            };
            assert.strictEqual(aps.event, "update");
            const props = JSON.parse(aps["content-state"].props) as {
              readonly activeCount: number;
              readonly activities: ReadonlyArray<{
                readonly threadId: string;
                readonly phase: string;
              }>;
            };
            assert.strictEqual(props.activeCount, 1);
            assert.deepStrictEqual(
              props.activities.map((row) => [row.threadId, row.phase]),
              [[planThread, "waiting_for_input"]],
            );

            // Clearing the proposed plan ends the Live Activity cleanly.
            loads.length = 0;
            shells.set(
              planThread,
              makeShell({
                id: planThread,
                title: "Review deployment plan",
                status: "completed",
                hasActionableProposedPlan: false,
                latestRunCompletedAt: T1,
              }),
            );
            yield* service.processThread(planThread);
            assert.deepStrictEqual(
              sent
                .filter((req) => req.pushType === "liveactivity")
                .map((req) => (req.payload.aps as { readonly event?: string }).event),
              ["update", "end"],
            );
          }).pipe(
            Effect.provide(
              makeTestLayer({
                tmpDir,
                shells,
                transport: okTransport(sent),
                onLoad: (load) => Effect.sync(() => void loads.push(load)),
              }),
            ),
          );
        }),
      ),
  );

  it.effect(
    "coalesces rapid multi-thread lifecycle transitions under the Live Activity cooldown window",
    () =>
      withTmpDir((tmpDir) =>
        Effect.gen(function* () {
          yield* TestClock.adjust("1 minute");
          const threadC = ThreadId.make("thread-c");
          const threadD = ThreadId.make("thread-d");
          const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
            [THREAD_A, makeShell({ id: THREAD_A, ...RUNNING })],
            [THREAD_B, makeShell({ id: THREAD_B, ...RUNNING })],
            [threadC, makeShell({ id: threadC, ...RUNNING })],
            [threadD, makeShell({ id: threadD, ...RUNNING })],
          ]);
          const pump = yield* makePump;
          const loads: Array<ShellLoad> = [];
          const sent: Array<Parameters<DirectApnsTransport["send"]>[0]> = [];
          const firstPanel = yield* Deferred.make<void>();
          const secondPanel = yield* Deferred.make<void>();
          let started = false;
          let panelCount = 0;

          yield* Effect.gen(function* () {
            const service = yield* DirectPushService.DirectPushService;
            yield* service.registerDevice({ ...PHONE, liveActivitiesEnabled: true });
            yield* service.registerLiveActivity({
              deviceId: PHONE.deviceId,
              activityId: "act-cooldown",
              activityPushToken: "live-token-cooldown",
            });
            loads.length = 0;
            panelCount = 0;
            started = true;
            yield* service.start();

            // First transition runs immediately (leading edge) and starts the 2.5s cooldown.
            yield* pump.send([THREAD_A]);
            yield* Deferred.await(firstPanel);
            assert.strictEqual(panelCount, 1);

            // Rapid transitions across multiple threads within the 2.5s cooldown must NOT resync.
            for (const id of [THREAD_B, threadC, threadD]) {
              yield* TestClock.adjust("500 millis");
              yield* pump.send([id]);
            }
            // Wait until alertWorker finishes reading threadD's shell (1.5s elapsed < 2.5s cooldown).
            assert.strictEqual(panelCount, 1);

            // Advancing past the 2.5s cooldown runs ONE coalesced trailing sync covering B, C, D.
            yield* TestClock.adjust("1500 millis");
            yield* Deferred.await(secondPanel);
            assert.strictEqual(panelCount, 2);

            // Draining afterwards performs no redundant third panel scan.
            yield* service.drain;
            assert.strictEqual(panelCount, 2);
          }).pipe(
            Effect.provide(
              makeTestLayer({
                tmpDir,
                shells,
                transport: okTransport(sent),
                events: pump.events,
                liveActivityCooldownMs: 2_500,
                onLoad: (load) =>
                  Effect.gen(function* () {
                    if (!started) return;
                    loads.push(load);
                    if (load.kind !== "panel") return;
                    panelCount += 1;
                    if (panelCount === 1) yield* Deferred.succeed(firstPanel, undefined);
                    if (panelCount === 2) yield* Deferred.succeed(secondPanel, undefined);
                  }),
              }),
            ),
          );
        }),
      ),
  );

  it.effect(
    "queries only mayBeLive and previously-tracked Live Activity threads out of 300 idle unsettled threads, and cleanly ends when tracked threads complete",
    () =>
      withTmpDir((tmpDir) =>
        Effect.gen(function* () {
          const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
            [THREAD_A, makeShell({ id: THREAD_A, title: "Active task", ...RUNNING })],
          ]);
          for (let i = 0; i < 300; i += 1) {
            const idleId = ThreadId.make(`thread-idle-${i}`);
            shells.set(
              idleId,
              makeShell({
                id: idleId,
                title: `Idle historical ${i}`,
                status: "completed",
                settledOverride: null,
                latestRunCompletedAt: T1,
              }),
            );
          }

          const loads: Array<ShellLoad> = [];
          const sent: Array<Parameters<DirectApnsTransport["send"]>[0]> = [];

          yield* Effect.gen(function* () {
            const service = yield* DirectPushService.DirectPushService;
            yield* service.registerDevice({ ...PHONE, liveActivitiesEnabled: true });
            yield* service.registerLiveActivity({
              deviceId: PHONE.deviceId,
              activityId: "act-narrow",
              activityPushToken: "live-token-narrow",
            });

            const initialPanels = loads.filter((load) => load.kind === "panel");
            assert.strictEqual(initialPanels.length, 1);
            assert.deepStrictEqual(initialPanels[0]?.ids, [THREAD_A]);

            // When THREAD_A completes, mayBeLive becomes false, yet it is still queried once
            // because it was tracked on the Live Activity — allowing a clean APNs `end` event.
            loads.length = 0;
            shells.set(
              THREAD_A,
              makeShell({
                id: THREAD_A,
                title: "Active task",
                status: "completed",
                latestRunCompletedAt: T2,
                updatedAt: T2,
              }),
            );
            yield* service.processThread(THREAD_A);

            const endPanels = loads.filter((load) => load.kind === "panel");
            assert.isNotEmpty(endPanels);
            for (const panel of endPanels) {
              assert.deepStrictEqual(panel.ids, [THREAD_A]);
            }
            const liveActivityEvents = sent
              .filter((req) => req.pushType === "liveactivity")
              .map((req) => (req.payload.aps as { readonly event?: string }).event);
            assert.deepStrictEqual(liveActivityEvents, ["update", "end"]);

            // Once ended and idle, re-registering a Live Activity with 0 active threads skips
            // getShellSnapshot altogether instead of scanning the 300 idle unsettled threads.
            loads.length = 0;
            yield* service.registerLiveActivity({
              deviceId: PHONE.deviceId,
              activityId: "act-narrow-2",
              activityPushToken: "live-token-narrow-2",
            });
            assert.strictEqual(loads.filter((load) => load.kind === "panel").length, 0);
          }).pipe(
            Effect.provide(
              makeTestLayer({
                tmpDir,
                shells,
                transport: okTransport(sent),
                onLoad: (load) => Effect.sync(() => void loads.push(load)),
              }),
            ),
          );
        }),
      ),
  );

  it.effect("rotates direct-push-log.jsonl asynchronously once it exceeds maxPushLogBytes", () =>
    withTmpDir((tmpDir) =>
      Effect.gen(function* () {
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [THREAD_A, makeShell({ id: THREAD_A, title: "Alpha", latestRunCompletedAt: T1 })],
          [THREAD_B, makeShell({ id: THREAD_B, title: "Beta", latestRunCompletedAt: T2 })],
        ]);
        const sent: Array<Parameters<DirectApnsTransport["send"]>[0]> = [];

        yield* Effect.gen(function* () {
          const service = yield* DirectPushService.DirectPushService;
          const { stateDir } = yield* ServerConfig.ServerConfig;
          yield* service.registerDevice(PHONE);
          yield* service.processThread(THREAD_A);
          yield* service.processThread(THREAD_B);

          const activeLog = NodePath.join(stateDir, "direct-push-log.jsonl");
          const rotatedLog = `${activeLog}.1`;
          assert.isTrue(NodeFS.existsSync(activeLog));
          assert.isTrue(NodeFS.existsSync(rotatedLog));
          assert.strictEqual(readPushLog(stateDir).length, 1);
        }).pipe(
          Effect.provide(
            makeTestLayer({
              tmpDir,
              shells,
              transport: okTransport(sent),
              maxPushLogBytes: 250,
            }),
          ),
        );
      }),
    ),
  );

  // Written against the worker as it was before events were merged; both must give this log.
  it.effect("rings and logs the same alerts for a recorded sequence, however events arrive", () =>
    Effect.gen(function* () {
      const child = ThreadId.make("thread-child");
      const lineage = {
        rootThreadId: THREAD_A,
        parentThreadId: THREAD_A,
        relationshipToParent: "subagent",
      } as const;
      const childShell = (shell: OrchestrationV2ThreadShell): OrchestrationV2ThreadShell => ({
        ...shell,
        activityRunStatus: "running",
        creationSource: "mcp",
        lineage,
      });
      const at = (minutes: number) => DateTime.add(T0, { minutes });
      const steps: ReadonlyArray<OrchestrationV2ThreadShell> = [
        makeShell({ id: THREAD_A, ...RUNNING }),
        question(THREAD_A),
        makeShell({ id: THREAD_A, ...RUNNING }),
        childShell(question(child)),
        childShell(makeShell({ id: child, ...RUNNING })),
        makeShell({ id: THREAD_B, ...RUNNING }),
        makeShell({ id: THREAD_A, latestRunCompletedAt: at(5) }),
        makeShell({ id: THREAD_B, status: "failed", latestRunCompletedAt: at(6) }),
        makeShell({ id: THREAD_A, latestRunCompletedAt: at(5), lastVisitedAt: at(7) }),
        makeShell({ id: THREAD_A, latestRunId: "run-2" as never, latestRunCompletedAt: at(8) }),
        makeShell({
          id: THREAD_B,
          status: "failed",
          latestRunCompletedAt: at(6),
          archivedAt: at(9),
        }),
        makeShell({
          id: THREAD_A,
          latestRunId: "run-2" as never,
          latestRunCompletedAt: at(8),
          settledOverride: "settled",
          settledAt: at(10),
        }),
      ];
      const expected = [
        "push input thread-a input:request-thread-a",
        "clear input thread-a input:request-thread-a",
        "push input thread-child input:request-thread-child",
        "clear input thread-child input:request-thread-child",
        "push completion thread-a completion:run-1",
        "push failure thread-b failure:run-1",
        "clear completion thread-a completion:run-1",
        "push completion thread-a completion:run-2",
        "clear failure thread-b failure:run-1",
        "clear completion thread-a completion:run-2",
      ];
      for (const eventsPerStep of [1, 50]) {
        yield* withTmpDir((tmpDir) =>
          Effect.gen(function* () {
            const shells = new Map<ThreadId, OrchestrationV2ThreadShell>();
            const pump = yield* makePump;
            const sent: Array<Parameters<DirectApnsTransport["send"]>[0]> = [];
            yield* Effect.gen(function* () {
              const service = yield* DirectPushService.DirectPushService;
              const { stateDir } = yield* ServerConfig.ServerConfig;
              yield* service.registerDevice(PHONE);
              yield* service.start();
              for (const shell of steps) {
                shells.set(shell.id, shell);
                yield* pump.send(Array.from({ length: eventsPerStep }, () => shell.id));
                yield* service.drain;
              }
              assert.deepStrictEqual(
                readPushLog(stateDir).map(
                  (line) => `${line.event} ${line.kind} ${line.threadId} ${line.alertKey}`,
                ),
                expected,
              );
              assert.deepStrictEqual(
                sent.map((push) => push.pushType),
                expected.map((line) => (line.startsWith("push") ? "alert" : "background")),
              );
            }).pipe(
              Effect.provide(
                makeTestLayer({
                  tmpDir,
                  shells,
                  transport: okTransport(sent),
                  events: pump.events,
                }),
              ),
            );
          }),
        );
      }
    }),
  );

  it.effect(
    "applies Three Ps APNs delivery matrix across completion, approval, live input, plan review, failure, open-thread, and manual test pushes",
    () =>
      withTmpDir((tmpDir) =>
        Effect.gen(function* () {
          const approvalId = ThreadId.make("thread-approval");
          const captainQuestionId = ThreadId.make("thread-captain-q");
          const planId = ThreadId.make("thread-plan");
          const failedId = ThreadId.make("thread-fail");
          const completedId = ThreadId.make("thread-done");
          const bgActionId = ThreadId.make("thread-bg-action");
          const permDeniedId = ThreadId.make("thread-perm-denied");
          const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
            [
              approvalId,
              makeShell({
                id: approvalId,
                status: "running",
                pendingRuntimeRequest: { id: "req-cmd" as never, kind: "command", createdAt: T1 },
              }),
            ],
            [
              captainQuestionId,
              makeShell({
                id: captainQuestionId,
                status: "running",
                captain: { promotedAt: "2026-12-05T20:00:00.000Z", status: "asking" },
                pendingRuntimeRequest: {
                  id: "req-cap-q" as never,
                  kind: "user_input",
                  createdAt: T1,
                  blocking: false,
                },
              }),
            ],
            [
              planId,
              makeShell({
                id: planId,
                status: "completed",
                hasActionableProposedPlan: true,
                latestRunCompletedAt: T1,
              }),
            ],
            [
              failedId,
              makeShell({
                id: failedId,
                status: "failed",
                latestRunCompletedAt: T1,
              }),
            ],
            [
              completedId,
              makeShell({
                id: completedId,
                status: "completed",
                latestRunCompletedAt: T1,
              }),
            ],
            [
              bgActionId,
              makeShell({
                id: bgActionId,
                status: "completed",
                pendingBackgroundTasks: [
                  {
                    taskId: "oauth-login",
                    kind: "command",
                    awaited: true,
                    needsUserAction: true,
                    needsUserActionAt: "2026-12-05T20:01:00.000Z",
                  },
                ],
                latestRunCompletedAt: T1,
              }),
            ],
            [
              permDeniedId,
              makeShell({
                id: permDeniedId,
                status: "completed",
                latestRunPermissionDenied: true,
                latestRunCompletedAt: T1,
              }),
            ],
          ]);
          const sent: Array<Parameters<DirectApnsTransport["send"]>[0]> = [];

          yield* Effect.gen(function* () {
            const service = yield* DirectPushService.DirectPushService;
            yield* service.registerDevice(PHONE);

            for (const id of [
              approvalId,
              captainQuestionId,
              planId,
              failedId,
              completedId,
              bgActionId,
              permDeniedId,
            ]) {
              yield* service.processThread(id);
            }
            yield* service.sendOpenThreadAlert({
              deviceId: PHONE.deviceId,
              environmentId: ENV_ID,
              threadId: completedId,
              title: "Open thread",
              subtitle: "t3code",
              body: "Tap to view",
            });
            yield* service.sendTest({ kind: "alert", threadId: completedId });

            const profiles = sent.map((req) => {
              const aps = req.payload.aps as Record<string, unknown>;
              return {
                priority: req.priority,
                interruptionLevel: aps["interruption-level"],
                sound: aps.sound,
                title: (aps.alert as { readonly title?: string }).title,
              };
            });
            assert.deepStrictEqual(profiles, [
              {
                priority: "10",
                interruptionLevel: "time-sensitive",
                sound: "default",
                title: "Approval needed",
              },
              {
                priority: "10",
                interruptionLevel: "time-sensitive",
                sound: "default",
                title: "Input needed",
              },
              {
                priority: "10",
                interruptionLevel: "active",
                sound: "default",
                title: "Plan ready for review",
              },
              {
                priority: "10",
                interruptionLevel: "active",
                sound: "default",
                title: "Thread failed",
              },
              {
                priority: "5",
                interruptionLevel: "passive",
                sound: undefined,
                title: "Thread completed",
              },
              {
                priority: "10",
                interruptionLevel: "time-sensitive",
                sound: "default",
                title: "Input needed",
              },
              {
                priority: "10",
                interruptionLevel: "time-sensitive",
                sound: "default",
                title: "Input needed",
              },
              {
                priority: "10",
                interruptionLevel: "active",
                sound: "default",
                title: "Open thread",
              },
              {
                priority: "10",
                interruptionLevel: "active",
                sound: "default",
                title: "Thread completed",
              },
            ]);
          }).pipe(Effect.provide(makeTestLayer({ tmpDir, shells, transport: okTransport(sent) })));
        }),
      ),
  );

  it.effect(
    "suppresses quiet captains (preserving prior unread alerts #4029), outputSchema daemons, agent-triggered non-captains, delegated children, and internal requests",
    () =>
      withTmpDir((tmpDir) =>
        Effect.gen(function* () {
          const captainId = ThreadId.make("thread-captain");
          const voiceListenerId = ThreadId.make("thread-voice-listener");
          const voiceListenerFailId = ThreadId.make("thread-voice-listener-fail");
          const agentMirrorId = ThreadId.make("thread-agent-mirror");
          const delegatedId = ThreadId.make("thread-delegated");
          const authRefreshId = ThreadId.make("thread-auth-refresh");
          const dynamicToolId = ThreadId.make("thread-dynamic-tool");

          const captainBase = makeShell({
            id: captainId,
            title: "captain scribe",
            captain: { promotedAt: "2026-12-05T20:00:00.000Z", status: "active" },
            latestRunId: "run-msg" as never,
            latestRunCompletedAt: T1,
            latestRunQuiet: false,
            latestRunAgentTriggered: true,
          });
          const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
            [captainId, captainBase],
            [
              voiceListenerId,
              makeShell({
                id: voiceListenerId,
                title: "Chief Voice Listener",
                createdBy: "agent",
                latestRunHasOutputSchema: true,
                latestRunAgentTriggered: true,
                latestRunCompletedAt: T1,
              }),
            ],
            [
              voiceListenerFailId,
              makeShell({
                id: voiceListenerFailId,
                title: "Voice Triage",
                createdBy: "agent",
                status: "failed",
                latestRunHasOutputSchema: true,
                latestRunAgentTriggered: true,
                latestRunCompletedAt: T1,
              }),
            ],
            [
              agentMirrorId,
              makeShell({
                id: agentMirrorId,
                title: "Mirror wake",
                latestRunAgentTriggered: true,
                latestRunCompletedAt: T1,
              }),
            ],
            [
              delegatedId,
              makeShell({
                id: delegatedId,
                title: "Remote delegated child",
                status: "failed",
                delegatedFrom: {
                  environmentId: ENV_ID,
                  threadId: THREAD_A,
                  title: "Parent thread",
                },
                latestRunCompletedAt: T1,
              }),
            ],
            [
              authRefreshId,
              makeShell({
                id: authRefreshId,
                status: "running",
                latestRunCompletedAt: null,
                pendingRuntimeRequest: {
                  id: "req-auth" as never,
                  kind: "auth_refresh",
                  createdAt: T1,
                },
              }),
            ],
            [
              dynamicToolId,
              makeShell({
                id: dynamicToolId,
                status: "running",
                latestRunCompletedAt: null,
                pendingRuntimeRequest: {
                  id: "req-tool" as never,
                  kind: "dynamic_tool_call",
                  createdAt: T1,
                },
              }),
            ],
          ]);
          const sent: Array<Parameters<DirectApnsTransport["send"]>[0]> = [];

          yield* Effect.gen(function* () {
            const service = yield* DirectPushService.DirectPushService;
            yield* service.registerDevice(PHONE);

            // 1. Captain turn that called message_user (latestRunQuiet: false) delivers passive completion.
            yield* service.processThread(captainId);
            assert.strictEqual(sent.length, 1);
            assert.strictEqual(sent[0]?.priority, "5");
            assert.strictEqual((yield* service.getStatus).activeAlertCount, 1);

            // 2. Subsequent quiet captain heartbeat (latestRunQuiet: true) is suppressed AND preserves
            // the prior unread message_user alert (zero new alert, zero clear).
            shells.set(captainId, {
              ...captainBase,
              latestRunId: "run-quiet-heartbeat" as never,
              latestRunCompletedAt: T2,
              latestRunQuiet: true,
            });
            yield* service.processThread(captainId);
            assert.strictEqual(sent.length, 1);
            assert.strictEqual((yield* service.getStatus).activeAlertCount, 1);

            // 3. Output-schema daemons (completed & agent-created failed), non-captain agent wakes,
            // delegated children, auth_refresh, and dynamic_tool_call produce ZERO alerts.
            for (const id of [
              voiceListenerId,
              voiceListenerFailId,
              agentMirrorId,
              delegatedId,
              authRefreshId,
              dynamicToolId,
            ]) {
              yield* service.processThread(id);
            }
            assert.strictEqual(sent.length, 1);
          }).pipe(Effect.provide(makeTestLayer({ tmpDir, shells, transport: okTransport(sent) })));
        }),
      ),
  );

  it.effect(
    "coerces legacy pre-v2 registrations and persisted state to notifyOnCompletion: false (#3868) while honoring v2 preferences",
    () =>
      withTmpDir((tmpDir) =>
        Effect.gen(function* () {
          const completedId = ThreadId.make("thread-done");
          const questionId = ThreadId.make("thread-q");
          const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
            [completedId, makeShell({ id: completedId, latestRunCompletedAt: T1 })],
            [
              questionId,
              makeShell({
                id: questionId,
                status: "running",
                latestRunCompletedAt: null,
                pendingRuntimeRequest: {
                  id: "req-q" as never,
                  kind: "user_input",
                  createdAt: T1,
                },
              }),
            ],
          ]);

          // Pre-seed a legacy persisted direct-push-state.json without preferencesVersion (simulating
          // existing ~/.t3-custom/userdata/direct-push-state.json before mobile app rebuild).
          const stateDir = NodePath.join(tmpDir, "userdata");
          NodeFS.mkdirSync(stateDir, { recursive: true });
          NodeFS.writeFileSync(
            NodePath.join(stateDir, "direct-push-state.json"),
            JSON.stringify({
              version: 1,
              devices: {
                "legacy-disk": {
                  deviceId: "legacy-disk",
                  label: "Legacy iPhone on disk",
                  platform: "ios",
                  bundleId: "xyz.pisspoursoftware.harness.t3",
                  apsEnvironment: "sandbox",
                  pushToken: "token-legacy-disk",
                  notificationsEnabled: true,
                  notifyOnCompletion: true,
                  notifyOnApproval: true,
                  notifyOnInput: true,
                  notifyOnFailure: true,
                  updatedAt: "2026-12-29T10:00:00.000Z",
                  lastSuccessAt: null,
                  lastError: null,
                },
              },
              activeAlerts: {},
              lastNotifiedKeyByThread: {},
            }),
          );

          const sent: Array<Parameters<DirectApnsTransport["send"]>[0]> = [];
          const layer = Layer.effect(
            DirectPushService.DirectPushService,
            DirectPushService.makeWithOptions({
              transport: okTransport(sent),
              loadConfig: () => ({
                teamId: "4EC72DECN9",
                keyId: "Z3FFD294T4",
                privateKeyPem: "fake",
                source: "test",
              }),
              startedAtMs: DateTime.toEpochMillis(T0),
            }),
          ).pipe(
            Layer.provideMerge(ServerConfig.layerTest(tmpDir, tmpDir)),
            Layer.provideMerge(ServerSettings.layerTest({ completionPushOnlyFrom: [] })),
            Layer.provide(NodeServices.layer),
            Layer.provide(
              Layer.succeed(ServerEnvironment.ServerEnvironment, {
                getEnvironmentId: Effect.succeed(ENV_ID),
              } as never),
            ),
            Layer.provide(
              Layer.succeed(ThreadManagement.ThreadManagementService, {
                getThreadShell: (id: ThreadId) => Effect.succeed(shells.get(id) ?? null),
                listActiveShellIndex: () => Effect.succeed([]),
                getShellSnapshot: () =>
                  Effect.succeed({ snapshotSequence: 1, threads: [], archivedThreads: [] }),
                streamDomainEvents: Stream.empty,
              } as never),
            ),
            Layer.provide(
              Layer.succeed(ProjectService.ProjectService, {
                snapshot: Effect.succeed({ projects: [{ id: PROJECT_ID, title: "t3code" }] }),
              } as never),
            ),
          );

          yield* Effect.gen(function* () {
            const service = yield* DirectPushService.DirectPushService;
            // Register a legacy pre-v2 device over HTTP with notifyOnCompletion: true (no version).
            yield* service.registerDevice({
              deviceId: "legacy-http",
              label: "Legacy iPad",
              platform: "ipados",
              bundleId: "xyz.pisspoursoftware.harness.t3",
              apsEnvironment: "sandbox",
              pushToken: "token-legacy-http",
              notificationsEnabled: true,
              notifyOnCompletion: true,
            });
            // Register a v2 device with "Only when a thread needs you" ON (notifyOnCompletion: false).
            yield* service.registerDevice({
              deviceId: "v2-quiet",
              label: "v2 Quiet iPhone",
              platform: "ios",
              bundleId: "xyz.pisspoursoftware.harness.t3",
              apsEnvironment: "sandbox",
              pushToken: "token-v2-quiet",
              notificationsEnabled: true,
              preferencesVersion: 2,
              notifyOnCompletion: false,
            });
            // Register a v2 device that explicitly opted INTO completion pushes.
            yield* service.registerDevice({
              deviceId: "v2-optin",
              label: "v2 Opt-In Vision Pro",
              platform: "visionos",
              bundleId: "xyz.pisspoursoftware.harness.t3",
              apsEnvironment: "sandbox",
              pushToken: "token-v2-optin",
              notificationsEnabled: true,
              preferencesVersion: 2,
              notifyOnCompletion: true,
            });

            // Completion reaches ONLY v2-optin (and silently with priority 5 / passive).
            yield* service.processThread(completedId);
            assert.deepStrictEqual(
              sent.map((r) => [r.deviceToken, r.priority]),
              [["token-v2-optin", "5"]],
            );

            // Live input question reaches ALL 4 devices (time-sensitive, priority 10).
            sent.length = 0;
            yield* service.processThread(questionId);
            assert.sameMembers(
              sent.map((r) => r.deviceToken),
              ["token-legacy-disk", "token-legacy-http", "token-v2-quiet", "token-v2-optin"],
            );
            assert.isTrue(sent.every((r) => r.priority === "10"));
          }).pipe(Effect.provide(layer));
        }),
      ),
  );

  it.effect(
    "observes live provider-thread.updated and plan.updated events to alert and clear background user-action and plan-ready transitions",
    () =>
      withTmpDir((tmpDir) =>
        Effect.gen(function* () {
          const bgThread = ThreadId.make("thread-bg-live");
          const planThread = ThreadId.make("thread-plan-live");
          const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
            [bgThread, makeShell({ id: bgThread, status: "running", latestRunCompletedAt: null })],
            [
              planThread,
              makeShell({ id: planThread, status: "running", latestRunCompletedAt: null }),
            ],
          ]);
          const queue = yield* Queue.unbounded<{
            readonly type: string;
            readonly threadId: ThreadId;
            readonly payload?: unknown;
            readonly taken?: Deferred.Deferred<void>;
          }>();
          const emit = Effect.fnUntraced(function* (
            type: string,
            threadId: ThreadId,
            payload?: unknown,
          ) {
            yield* Queue.offer(
              queue,
              payload === undefined ? { type, threadId } : { type, threadId, payload },
            );
            const taken = yield* Deferred.make<void>();
            yield* Queue.offer(queue, { type: "test.marker", threadId, taken });
            yield* Deferred.await(taken);
          });
          const events = Stream.fromQueue(queue).pipe(
            Stream.tap((event) =>
              event.taken === undefined ? Effect.void : Deferred.succeed(event.taken, undefined),
            ),
          );
          const sent: Array<Parameters<DirectApnsTransport["send"]>[0]> = [];

          yield* Effect.gen(function* () {
            const service = yield* DirectPushService.DirectPushService;
            yield* service.registerDevice({
              ...PHONE,
              notifyOnCompletion: false,
            });
            yield* service.start();

            // provider-thread.updated triggers backgroundWorkNeedsUserAction alert and clears it.
            shells.set(
              bgThread,
              makeShell({
                id: bgThread,
                status: "completed",
                pendingBackgroundTasks: [
                  {
                    taskId: "device-login",
                    kind: "command",
                    awaited: true,
                    needsUserAction: true,
                    needsUserActionAt: "2026-12-05T20:01:00.000Z",
                  },
                ],
                latestRunCompletedAt: T1,
              }),
            );
            yield* emit("provider-thread.updated", bgThread);
            yield* service.drain;
            assert.strictEqual(sent.length, 1);
            assert.strictEqual(sent[0]?.pushType, "alert");
            assert.strictEqual(
              ((sent[0]!.payload.aps as Record<string, unknown>).alert as { title: string }).title,
              "Input needed",
            );

            shells.set(
              bgThread,
              makeShell({
                id: bgThread,
                status: "completed",
                pendingBackgroundTasks: [],
                latestRunCompletedAt: T1,
              }),
            );
            yield* emit("provider-thread.updated", bgThread);
            yield* service.drain;
            assert.strictEqual(sent.length, 2);
            assert.strictEqual(sent[1]?.pushType, "background");

            // plan.updated ignores todo_list updates and alerts/clears on proposed_plan transitions.
            shells.set(
              planThread,
              makeShell({
                id: planThread,
                status: "completed",
                hasActionableProposedPlan: true,
                latestRunCompletedAt: T1,
              }),
            );
            yield* emit("plan.updated", planThread, { kind: "todo_list" });
            yield* service.drain;
            assert.strictEqual(sent.length, 2);

            yield* emit("plan.updated", planThread, { kind: "proposed_plan" });
            yield* service.drain;
            assert.strictEqual(sent.length, 3);
            assert.strictEqual(sent[2]?.pushType, "alert");
            assert.strictEqual(
              ((sent[2]!.payload.aps as Record<string, unknown>).alert as { title: string }).title,
              "Plan ready for review",
            );

            shells.set(
              planThread,
              makeShell({
                id: planThread,
                status: "completed",
                hasActionableProposedPlan: false,
                latestRunCompletedAt: T1,
              }),
            );
            yield* emit("plan.updated", planThread, { kind: "proposed_plan" });
            yield* service.drain;
            assert.strictEqual(sent.length, 4);
            assert.strictEqual(sent[3]?.pushType, "background");
          }).pipe(
            Effect.provide(makeTestLayer({ tmpDir, shells, transport: okTransport(sent), events })),
          );
        }),
      ),
  );

  it.effect(
    "does not pollute activeAlerts/badges or send fanOutClear for undelivered completions, and prunes stale persisted completion alerts on startup",
    () =>
      withTmpDir((tmpDir) =>
        Effect.gen(function* () {
          const doneThread = ThreadId.make("thread-undelivered-done");
          const failedThenDoneThread = ThreadId.make("thread-failed-then-done");
          const approvalThenDoneThread = ThreadId.make("thread-approval-then-done");
          const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
            [doneThread, makeShell({ id: doneThread, latestRunCompletedAt: T1 })],
            [
              failedThenDoneThread,
              makeShell({
                id: failedThenDoneThread,
                status: "failed",
                latestRunId: "run-fail" as never,
                latestRunCompletedAt: T1,
              }),
            ],
            [
              approvalThenDoneThread,
              makeShell({
                id: approvalThenDoneThread,
                status: "running",
                latestRunCompletedAt: null,
                pendingRuntimeRequest: {
                  id: "req-approve" as never,
                  kind: "command",
                  createdAt: T1,
                },
              }),
            ],
          ]);

          const stateDir = NodePath.join(tmpDir, "userdata");
          NodeFS.mkdirSync(stateDir, { recursive: true });
          const statePath = NodePath.join(stateDir, "direct-push-state.json");
          NodeFS.writeFileSync(
            statePath,
            JSON.stringify({
              version: 1,
              devices: {
                "legacy-phone": {
                  deviceId: "legacy-phone",
                  label: "Legacy iPhone",
                  platform: "ios",
                  bundleId: "xyz.pisspoursoftware.harness.t3",
                  apsEnvironment: "sandbox",
                  pushToken: "token-legacy",
                  notificationsEnabled: true,
                  notifyOnCompletion: true,
                  notifyOnApproval: true,
                  notifyOnInput: true,
                  notifyOnFailure: true,
                  updatedAt: "2026-12-29T10:00:00.000Z",
                  lastSuccessAt: null,
                  lastError: null,
                },
              },
              activeAlerts: {
                "stale-comp-1": {
                  threadId: "stale-comp-1",
                  kind: "completion",
                  alertKey: "completion:old-1",
                  collapseId: "t3:old1",
                  notifiedAtMs: 1_000,
                  completedAtMs: 1_000,
                },
                "stale-comp-2": {
                  threadId: "stale-comp-2",
                  kind: "completion",
                  alertKey: "completion:old-2",
                  collapseId: "t3:old2",
                  notifiedAtMs: 1_000,
                  completedAtMs: 1_000,
                },
                "real-input-1": {
                  threadId: "real-input-1",
                  kind: "input",
                  alertKey: "input:req-1",
                  collapseId: "t3:inp1",
                  notifiedAtMs: 1_000,
                  completedAtMs: null,
                },
              },
              lastNotifiedKeyByThread: {},
            }),
          );

          const sent: Array<Parameters<DirectApnsTransport["send"]>[0]> = [];
          const layer = Layer.effect(
            DirectPushService.DirectPushService,
            DirectPushService.makeWithOptions({
              transport: okTransport(sent),
              loadConfig: () => ({
                teamId: "4EC72DECN9",
                keyId: "Z3FFD294T4",
                privateKeyPem: "fake",
                source: "test",
              }),
              startedAtMs: DateTime.toEpochMillis(T0),
            }),
          ).pipe(
            Layer.provideMerge(ServerConfig.layerTest(tmpDir, tmpDir)),
            Layer.provideMerge(ServerSettings.layerTest({ completionPushOnlyFrom: [] })),
            Layer.provide(NodeServices.layer),
            Layer.provide(
              Layer.succeed(ServerEnvironment.ServerEnvironment, {
                getEnvironmentId: Effect.succeed(ENV_ID),
              } as never),
            ),
            Layer.provide(
              Layer.succeed(ThreadManagement.ThreadManagementService, {
                getThreadShell: (id: ThreadId) => Effect.succeed(shells.get(id) ?? null),
                listActiveShellIndex: () => Effect.succeed([]),
                getShellSnapshot: () =>
                  Effect.succeed({ snapshotSequence: 1, threads: [], archivedThreads: [] }),
                streamDomainEvents: Stream.empty,
              } as never),
            ),
            Layer.provide(
              Layer.succeed(ProjectService.ProjectService, {
                snapshot: Effect.succeed({ projects: [{ id: PROJECT_ID, title: "t3code" }] }),
              } as never),
            ),
          );

          yield* Effect.gen(function* () {
            const service = yield* DirectPushService.DirectPushService;

            // Startup pruned the 2 stale completion alerts on disk while preserving real-input-1.
            assert.strictEqual((yield* service.getStatus).activeAlertCount, 1);
            const persistedAfterBoot = JSON.parse(NodeFS.readFileSync(statePath, "utf8")) as {
              readonly activeAlerts: Record<string, unknown>;
            };
            assert.deepStrictEqual(Object.keys(persistedAfterBoot.activeAlerts), ["real-input-1"]);

            // Undelivered completion does NOT add to activeAlerts or trigger fanOutClear when read.
            yield* service.processThread(doneThread);
            assert.strictEqual(sent.length, 0);
            assert.strictEqual((yield* service.getStatus).activeAlertCount, 1);
            shells.set(
              doneThread,
              makeShell({ id: doneThread, latestRunCompletedAt: T1, lastVisitedAt: T2 }),
            );
            yield* service.processThread(doneThread);
            assert.strictEqual(sent.length, 0);

            // An existing unread failure alert is preserved when a later completion has no listeners.
            yield* service.processThread(failedThenDoneThread);
            assert.strictEqual(sent.length, 1);
            assert.strictEqual((sent[0]!.payload.aps as { readonly badge?: number }).badge, 2);
            shells.set(
              failedThenDoneThread,
              makeShell({
                id: failedThenDoneThread,
                status: "completed",
                latestRunId: "run-ok" as never,
                latestRunCompletedAt: T2,
              }),
            );
            yield* service.processThread(failedThenDoneThread);
            assert.strictEqual(sent.length, 1);
            assert.strictEqual((yield* service.getStatus).activeAlertCount, 2);

            // A resolved live approval alert IS cleared when its post-approval completion has no listeners.
            yield* service.processThread(approvalThenDoneThread);
            assert.strictEqual(sent.length, 2);
            assert.strictEqual((yield* service.getStatus).activeAlertCount, 3);
            shells.set(
              approvalThenDoneThread,
              makeShell({
                id: approvalThenDoneThread,
                status: "completed",
                latestRunId: "run-after-approval" as never,
                latestRunCompletedAt: T2,
                pendingRuntimeRequest: null,
              }),
            );
            yield* service.processThread(approvalThenDoneThread);
            assert.strictEqual(sent.length, 3);
            assert.strictEqual(sent[2]?.pushType, "background");
            assert.strictEqual((yield* service.getStatus).activeAlertCount, 2);
          }).pipe(Effect.provide(layer));
        }),
      ),
  );
});
