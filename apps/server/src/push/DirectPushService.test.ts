// @effect-diagnostics nodeBuiltinImport:off -- Tests direct APNs JWT signing, payload shapes, and token persistence.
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
import {
  buildDirectApnsAlertPayload,
  buildDirectApnsClearPayload,
  type DirectApnsConfig,
  type DirectApnsTransport,
  directPushCollapseId,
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
            readonly pushType: "alert" | "background";
            readonly payload: Record<string, unknown>;
          }> = [];

          const fakeTransport: DirectApnsTransport = {
            send: async (req) => {
              sent.push({
                deviceToken: req.deviceToken,
                apsEnvironment: req.apsEnvironment,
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

          const fakeConfig: DirectApnsConfig = {
            teamId: "4EC72DECN9",
            keyId: "Z3FFD294T4",
            privateKeyPem: "fake",
            source: "test",
          };

          const layer = Layer.effect(
            DirectPushService.DirectPushService,
            DirectPushService.makeWithOptions({
              transport: fakeTransport,
              loadConfig: () => fakeConfig,
              startedAtMs: DateTime.toEpochMillis(T0),
            }),
          ).pipe(
            Layer.provide(ServerConfig.layerTest(tmpDir, { prefix: "t3-direct-push-" })),
            Layer.provide(NodeServices.layer),
            Layer.provide(
              Layer.mock(ServerEnvironment.ServerEnvironment)({
                getEnvironmentId: Effect.succeed(ENV_ID),
              }),
            ),
            Layer.provide(
              Layer.mock(ThreadManagement.ThreadManagementService)({
                getThreadShell: (id) => Effect.succeed(shells.get(id) ?? null),
                streamDomainEvents: Stream.empty,
              }),
            ),
            Layer.provide(
              Layer.mock(ProjectService.ProjectService)({
                snapshot: Effect.succeed({
                  projects: [{ id: PROJECT_ID, title: "t3code" } as never],
                } as never),
              }),
            ),
          );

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
});
