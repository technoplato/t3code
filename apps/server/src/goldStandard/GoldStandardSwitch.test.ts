// Server-side `goldStandardEnabled` switch tests: off by default, non-client-mutable, fail-closed.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  IsoDateTime,
  NodeId,
  PositiveInt,
  ProjectId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { ClientServerSettingsPatch, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { createGoldStandardRun } from "@t3tools/shared/goldStandard";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { readGoldStandardClientBuildEnabled } from "../../../../packages/client-runtime/src/goldStandardClientBuildGate.prod.ts";
import * as InteractionModeHelpers from "../../../../packages/client-runtime/src/interactionMode.ts";
import {
  buildGoldStandardStatusBadge,
  isGoldStandardTurnUnproved,
  resolveGoldStandardPromptSubmission,
  resolveUserSendInteractionMode,
} from "../../../../packages/client-runtime/src/interactionMode.ts";
import * as GoldStandardBuildGateTestkit from "../../testkit/goldStandardBuildGate.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { resolveInteractionMode } from "../mcp/delegatedTaskModes.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as McpToolAccessTestkit from "../mcp/McpToolAccess.testkit.ts";
import { EnvironmentToolkit } from "../mcp/toolkits/environment/tools.ts";
import * as GoldStandardHandlers from "../mcp/toolkits/goldStandard/handlers.ts";
import { GoldStandardToolkit } from "../mcp/toolkits/goldStandard/tools.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { decodePendingTask, encodePendingTask } from "../scheduledTasks/webhookDedupe.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Ws from "../ws.ts";
import { readGoldStandardBuildEnabled as readProdGoldStandardBuildEnabled } from "./goldStandardBuildGate.prod.ts";
import * as GoldStandardGate from "./GoldStandardGate.ts";
import * as GoldStandardService from "./GoldStandardService.ts";

const NOW = IsoDateTime.make("2026-12-27T21:00:00.000Z");
const THREAD = ThreadId.make("thread:gold-switch-test");

const readGoldBuildEnv = (): string | undefined => process.env.T3CODE_GOLD_STANDARD_BUILD;
const writeGoldBuildEnv = (value: string | undefined): void => {
  if (value === undefined) {
    delete process.env.T3CODE_GOLD_STANDARD_BUILD;
  } else {
    process.env.T3CODE_GOLD_STANDARD_BUILD = value;
  }
};

const SCOPE: McpInvocationScope = {
  environmentId: EnvironmentId.make("env:test"),
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  requestNamespace: "test",
  interactionMode: "gold-standard",
  thread: {
    threadId: THREAD,
    providerSessionId: "session:test",
    providerInstanceId: ProviderInstanceId.make("claude_main"),
  },
  client: undefined,
};

const VERIFIED_SUMMARY = {
  runId: "gs:on-disk",
  threadId: THREAD,
  phase: "verified" as const,
  verified: true,
  rootClaim: "Everything requested",
  rootSummary: "Verified earlier on disk.",
  totalCells: 1,
  verifiedCells: 1,
  mitosisCells: 0,
  maxDepthReached: 0,
  totalAttempts: 1,
  failedAuditCount: 0,
  readingCount: 1,
  consensusQuestions: [],
  ideasTotal: 1,
  ideasHandled: 1,
  receiptsCount: 3,
  violations: [],
  updatedAt: NOW,
};

describe("Gold Standard server switch — off by default (#4313)", () => {
  it("defaults goldStandardEnabled to false and blocks client RPC and MCP tools from flipping it", () => {
    const defaults = DEFAULT_SERVER_SETTINGS as Record<string, unknown>;
    assert.strictEqual(defaults.goldStandardEnabled, false);
    assert.isFalse("goldStandardEnabled" in ClientServerSettingsPatch.fields);
    const envPrefFields = Object.keys(
      EnvironmentToolkit.tools.t3_environment_preferences_update.parametersSchema.fields,
    );
    assert.notInclude(envPrefFields, "goldStandardEnabled");
  });

  it.effect(
    "(a) GoldStandardService starts no run and answers 'off' / summary null even for runs already on disk",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-gold-switch-" });

        // Pre-seed a verified run file already on disk for this thread.
        const base = createGoldStandardRun({
          runId: "gs:preexisting",
          threadId: THREAD,
          rootClaim: "Preexisting verified run",
          rootSummary: "Verified before the switch existed.",
          now: NOW,
        });
        const preexisting = {
          ...base,
          phase: "verified",
          cells: { "cell:root": { ...base.cells["cell:root"], status: "verified" } },
          metaAudit: {
            passed: true,
            sourceCaptured: true,
            totalCells: 1,
            verifiedCells: 1,
            maxDepthReached: 0,
            understandingComplete: true,
            readingCount: 1,
            allRoutesBlindAndCalibrated: true,
            isolationDisjoint: true,
            isolationVerifiedFromThreads: true,
            crossFamilyVerified: true,
            receiptsCount: 1,
            receiptsFresh: true,
            ideasTotal: 0,
            ideasHandled: 0,
            canaryPassed: true,
            metaAuditorPassed: true,
            violations: [],
            auditedAt: NOW,
          },
        };
        yield* fs.writeFileString(
          path.join(dir, `${GoldStandardService.safeRunBasename("gs:preexisting")}.json`),
          JSON.stringify(preexisting),
        );

        const service = yield* GoldStandardService.makeGoldStandardService(dir).pipe(
          Effect.provide(ServerSettings.layerTest({})),
        );

        // Starting a new run MUST be refused when off, writing no file on disk.
        const initErr = yield* service
          .init(SCOPE, { runId: "gs:blocked", rootClaim: "Should not start" })
          .pipe(Effect.flip);
        assert.strictEqual(initErr.code, "capability_denied");
        const createdFile = yield* fs.exists(
          path.join(dir, `${GoldStandardService.safeRunBasename("gs:blocked")}.json`),
        );
        assert.isFalse(createdFile);

        // Even for a verified run already on disk, goldStandardThreadRun answers status "off" and summary null!
        const threadRun = (yield* service.getForThread(THREAD)) as {
          readonly threadId: ThreadId;
          readonly status?: string;
          readonly summary: unknown;
        };
        assert.strictEqual(threadRun.status, "off");
        assert.isNull(threadRun.summary);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("(c) shared client helpers say hidden, /gold never toggles, and no client renders a badge when off (including runs already on disk)", () => {
    // /gold must NEVER toggle when the server setting is off (default).
    assert.deepStrictEqual(
      resolveGoldStandardPromptSubmission({
        text: "/gold",
        currentMode: "default",
        hasAttachmentsOrContext: false,
      }),
      {
        kind: "send",
        text: "/gold",
        interactionMode: "default",
        modeChanged: false,
      },
    );
    assert.deepStrictEqual(
      resolveGoldStandardPromptSubmission({
        text: "/gold verify this",
        currentMode: "default",
        hasAttachmentsOrContext: false,
      }),
      {
        kind: "send",
        text: "/gold verify this",
        interactionMode: "default",
        modeChanged: false,
      },
    );
    assert.strictEqual(resolveUserSendInteractionMode("gold-standard"), "default");

    // Shared status badge helper MUST hide everything — never verified, never unproved — even with a verified run from disk!
    const badge = buildGoldStandardStatusBadge({
      interactionMode: "gold-standard",
      isRunning: false,
      hasAssistantReply: true,
      run: VERIFIED_SUMMARY,
    });
    assert.strictEqual(badge.visible, false);
    assert.strictEqual(badge.verified, false);
    assert.strictEqual(badge.unproved, false);
    assert.isNull(badge.phase);

    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: "decomposing",
      }),
      false,
    );

    // No thread-open Gold Standard fallback banner/strip/card helper is exposed while off;
    // stored gold threads open as effective default mode without rendering Gold chrome.
    assert.isUndefined(
      (InteractionModeHelpers as Record<string, unknown>).goldStandardDisabledFallbackNotice,
    );
    assert.strictEqual(
      InteractionModeHelpers.effectiveThreadInteractionMode("gold-standard", false),
      "default",
    );
    assert.strictEqual(
      InteractionModeHelpers.effectiveThreadInteractionMode("plan", false),
      "plan",
    );
  });

  it.effect(
    "ignores hand-edited settings.json, managed policy locks, and layerTest true while compiled build gate is off",
    () => {
      const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
      const makeRealSettingsLayer = (policyLayer = ManagedPolicy.layerTest()) =>
        ServerSettings.layer.pipe(
          Layer.provide(ServerSecretStore.layer),
          Layer.provideMerge(policyLayer),
          Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
          Layer.provideMerge(
            Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "gs-two-key-edit-" })),
          ),
        );

      return Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        // 1. Hand-editing settings.json before server start must still read false and refuse runs.
        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const runDir = yield* fs.makeTempDirectoryScoped({ prefix: "gs-two-key-start-" });
          yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }\n`);

          const settingsService = yield* ServerSettings.ServerSettingsService;
          const atStart = yield* settingsService.getSettings;
          assert.strictEqual(atStart.goldStandardEnabled, false);

          const fromDisk = yield* ServerSettings.readServerSettingsFromDisk;
          assert.strictEqual(fromDisk.goldStandardEnabled, false);

          const service = yield* GoldStandardService.makeGoldStandardService(runDir);
          const initErr = yield* service
            .init(SCOPE, { runId: "gs:file-edit-start", rootClaim: "Should stay blocked" })
            .pipe(Effect.flip);
          assert.strictEqual(initErr.code, "capability_denied");
          const threadRun = yield* service.getForThread(THREAD);
          assert.strictEqual(threadRun.status, "off");
          assert.isNull(threadRun.summary);
        }).pipe(Effect.provide(makeRealSettingsLayer()));

        // 2. Writing settings.json followed by an unrelated save must still leave goldStandardEnabled false.
        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const settingsService = yield* ServerSettings.ServerSettingsService;
          assert.strictEqual((yield* settingsService.getSettings).goldStandardEnabled, false);
          yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }\n`);
          const afterSave = yield* settingsService.updateSettings({ threadGroupsEnabled: true });
          assert.strictEqual(afterSave.goldStandardEnabled, false);
          assert.strictEqual((yield* settingsService.getSettings).goldStandardEnabled, false);
        }).pipe(Effect.provide(makeRealSettingsLayer()));

        // 3. Even a ManagedPolicy locking goldStandardEnabled: true cannot bypass the compiled build gate.
        const lockedTruePolicy = yield* ManagedPolicy.fromDocument("/test/policy.json", {
          schemaVersion: 1,
          organization: "Test Org",
          settings: {
            goldStandardEnabled: { value: true, locked: true },
          },
        });
        yield* Effect.gen(function* () {
          const settingsService = yield* ServerSettings.ServerSettingsService;
          assert.strictEqual((yield* settingsService.getSettings).goldStandardEnabled, false);
          const fromDisk = yield* ServerSettings.readServerSettingsFromDisk;
          assert.strictEqual(fromDisk.goldStandardEnabled, false);
        }).pipe(
          Effect.provide(
            makeRealSettingsLayer(Layer.succeed(ManagedPolicy.ManagedPolicy, lockedTruePolicy)),
          ),
        );

        // 4. ServerSettings.layerTest({ goldStandardEnabled: true }) alone without the test build-gate layer stays off.
        const testDir = yield* fs.makeTempDirectoryScoped({ prefix: "gs-two-key-test-" });
        yield* Effect.gen(function* () {
          const settingsService = yield* ServerSettings.ServerSettingsService;
          assert.strictEqual((yield* settingsService.getSettings).goldStandardEnabled, false);
          const service = yield* GoldStandardService.makeGoldStandardService(testDir);
          const initErr = yield* service
            .init(SCOPE, { runId: "gs:layer-test-only", rootClaim: "Needs both keys" })
            .pipe(Effect.flip);
          assert.strictEqual(initErr.code, "capability_denied");
          const created = yield* fs.exists(
            path.join(testDir, `${GoldStandardService.safeRunBasename("gs:layer-test-only")}.json`),
          );
          assert.isFalse(created);
        }).pipe(Effect.provide(ServerSettings.layerTest({ goldStandardEnabled: true })));
      }).pipe(Effect.provide(platform));
    },
  );

  it.live(
    "running settings file watcher never emits goldStandardEnabled true after a hand edit while build gate is off",
    () => {
      const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
      const realSettingsLayer = ServerSettings.layer.pipe(
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
        Layer.provideMerge(
          Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "gs-two-key-watch-" })),
        ),
      );
      return Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const service = yield* ServerSettings.ServerSettingsService;
        yield* service.start;
        const changes = yield* service.subscribeChanges;
        yield* fs.writeFileString(
          config.settingsPath,
          `{ "goldStandardEnabled": true, "defaultAutoPull": true }\n`,
        );
        const emitted = yield* changes.pipe(
          Stream.filter((settings) => settings.defaultAutoPull === true),
          Stream.runHead,
          Effect.timeoutOption(Duration.seconds(3)),
        );
        const unwrapped = Option.flatten(emitted);
        assert.isTrue(Option.isSome(unwrapped));
        assert.strictEqual(Option.getOrThrow(unwrapped).goldStandardEnabled, false);
        assert.strictEqual((yield* service.getSettings).goldStandardEnabled, false);
      }).pipe(Effect.scoped, Effect.provide(realSettingsLayer.pipe(Layer.provideMerge(platform))));
    },
  );

  it.effect(
    "compiled GOLD_STANDARD_BUILD_ENABLED constant is private and build gate stays false until a reviewed rollout",
    () =>
      Effect.gen(function* () {
        assert.strictEqual(
          "GOLD_STANDARD_BUILD_ENABLED" in (GoldStandardGate as Record<string, unknown>),
          false,
        );
        assert.strictEqual(yield* GoldStandardGate.isGoldStandardBuildEnabled, false);
      }),
  );

  it("GoldStandardGate exposes no caller-supplied buildEnabled override or unallowlisted exports", () => {
    assert.deepStrictEqual(Object.keys(GoldStandardGate).sort(), [
      "clampGoldStandardSettings",
      "isGoldStandardBuildEnabled",
      "makeGoldStandardGate",
      "makeGoldStandardSettingsClamper",
      "makeStoredInteractionModeCodec",
      "maskStoredInteractionMode",
      "maskStoredScheduledTask",
    ]);
  });

  it.effect(
    "forged twin Context.Service sharing the GoldStandardBuildGate key cannot enable the build gate (E03)",
    () =>
      Effect.gen(function* () {
        class ForgedBuildGate extends Context.Service<
          ForgedBuildGate,
          { readonly enabled: boolean }
          // oxlint-disable-next-line effecttsgo/deterministic-keys -- intentionally forges GoldStandardBuildGate key to verify runtime brand check
        >()("t3/testkit/goldStandardBuildGate") {}
        class ForgedLegacyBuildGate extends Context.Service<
          ForgedLegacyBuildGate,
          { readonly enabled: boolean }
          // oxlint-disable-next-line effecttsgo/deterministic-keys -- intentionally forges legacy key to verify runtime brand check
        >()("t3/goldStandard/GoldStandardGate/GoldStandardBuildGate") {}
        const enabled = yield* GoldStandardGate.isGoldStandardBuildEnabled.pipe(
          Effect.provideService(ForgedBuildGate, { enabled: true }),
          Effect.provideService(ForgedLegacyBuildGate, { enabled: true }),
        );
        assert.strictEqual(enabled, false);
      }),
  );

  it.effect(
    "single-source store write and decode gates block and mask gold-standard across events, projections, and webhook pending tasks",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const eventStore = yield* OrchestrationEventStore.OrchestrationEventStore;
        const eventSink = yield* EventSink.EventSinkV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const now = DateTime.makeUnsafe("2026-12-27T21:00:00.000Z");
        const threadId = ThreadId.make("thread:single-source-codec");
        const runId = RunId.make("run:single-source-codec");
        const attemptId = RunAttemptId.make("attempt:single-source-codec");
        const nodeId = NodeId.make("node:single-source-codec");
        const providerThreadId = ProviderThreadId.make("pt:single-source-codec");

        // 1. Write boundary: OrchestrationEventStore.prepareInsert sanitizes gold-standard events to default.
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`${threadId}:create`),
              type: "thread.created",
              threadId,
              providerInstanceId: ProviderInstanceId.make("codex"),
              occurredAt: now,
              payload: {
                createdBy: "user",
                creationSource: "web",
                id: threadId,
                projectId: ProjectId.make("project:single-source"),
                title: "Codec test",
                providerInstanceId: ProviderInstanceId.make("codex"),
                modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
                runtimeMode: "full-access",
                interactionMode: "gold-standard",
                branch: null,
                worktreePath: null,
                activeProviderThreadId: null,
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: threadId,
                },
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
                archivedAt: null,
                deletedAt: null,
                settledOverride: null,
                settledAt: null,
                lastVisitedAt: null,
              },
            },
            {
              id: EventId.make(`${threadId}:attempt`),
              type: "run-attempt.updated",
              threadId,
              runId,
              nodeId,
              providerInstanceId: ProviderInstanceId.make("codex"),
              occurredAt: now,
              payload: {
                id: attemptId,
                runId,
                attemptOrdinal: PositiveInt.make(1),
                rootNodeId: nodeId,
                providerInstanceId: ProviderInstanceId.make("codex"),
                providerThreadId,
                providerTurnId: null,
                reason: "initial",
                status: "running",
                startedAt: now,
                completedAt: null,
                startedModes: { runtimeMode: "full-access", interactionMode: "gold-standard" },
              },
            },
          ],
        });
        const writtenGold = yield* sql<{ readonly event_id: string }>`
          SELECT event_id FROM orchestration_events
          WHERE stream_id = ${threadId} AND payload_json LIKE '%"gold-standard"%'
        `;
        assert.deepStrictEqual(writtenGold, []);

        // 2. Decode boundary: raw SQL gold-standard in events, threads, and run attempts decodes as default.
        yield* sql`
          UPDATE orchestration_events
          SET payload_json = replace(payload_json, '"interactionMode":"default"', '"interactionMode":"gold-standard"')
          WHERE stream_id = ${threadId}
        `;
        yield* sql`
          UPDATE orchestration_v2_projection_threads
          SET interaction_mode = 'gold-standard',
              payload_json = json_set(payload_json, '$.interactionMode', 'gold-standard')
          WHERE thread_id = ${threadId}
        `;
        yield* sql`
          UPDATE orchestration_v2_projection_run_attempts
          SET payload_json = json_set(payload_json, '$.startedModes.interactionMode', 'gold-standard')
          WHERE attempt_id = ${attemptId}
        `;

        const readEvents = Array.from(
          yield* eventStore.readAgentEvents({ threadId, afterSequence: 0 }).pipe(Stream.runCollect),
        );
        assert.isAbove(readEvents.length, 0);
        assert.isFalse(JSON.stringify(readEvents).includes("gold-standard"));
        const caughtUp = Array.from(
          yield* eventStore
            .readApplicationEvents({ afterSequence: 0, throughSequence: 100 })
            .pipe(Stream.runCollect),
        );
        assert.isAbove(caughtUp.length, 0);
        assert.isFalse(JSON.stringify(caughtUp).includes("gold-standard"));
        const firstThreadEvent = caughtUp.find(
          (
            stored,
          ): stored is Extract<typeof stored, { readonly event: unknown }> & {
            readonly event: Extract<
              Extract<typeof stored, { readonly event: unknown }>["event"],
              { readonly type: "thread.created" }
            >;
          } => "event" in stored && stored.event.type === "thread.created",
        );
        assert.isDefined(firstThreadEvent);
        if (firstThreadEvent !== undefined) {
          const latestSeq = yield* eventStore.latestApplicationSequence;
          const liveEvents = yield* Effect.scoped(
            Effect.gen(function* () {
              const pull = yield* Stream.toPull(
                eventStore.streamApplicationEvents({ afterSequence: 0 }),
              );
              const replayed = yield* pull;
              assert.isAbove(replayed.length, 0);
              assert.isFalse(JSON.stringify(replayed).includes("gold-standard"));
              yield* eventStore.publishCommitted([
                {
                  ...firstThreadEvent,
                  sequence: latestSeq + 1,
                  event: {
                    ...firstThreadEvent.event,
                    payload: {
                      ...firstThreadEvent.event.payload,
                      interactionMode: "gold-standard",
                    },
                  },
                },
              ]);
              let publishedChunk: ReadonlyArray<typeof firstThreadEvent> = [];
              for (let i = 0; i < 6; i += 1) {
                const chunk = yield* pull;
                if (chunk.some((entry) => entry.sequence === latestSeq + 1)) {
                  publishedChunk = chunk as ReadonlyArray<typeof firstThreadEvent>;
                  break;
                }
              }
              return publishedChunk;
            }),
          );
          assert.isTrue(liveEvents.some((entry) => entry.sequence === latestSeq + 1));
          assert.isFalse(JSON.stringify(liveEvents).includes("gold-standard"));
        }

        const proj = yield* projections.getThreadProjection(threadId);
        assert.strictEqual(proj.thread.interactionMode, "default");
        assert.strictEqual(proj.attempts[0]?.startedModes?.interactionMode, "default");
        const shell = yield* projections.getThreadShell(threadId);
        assert.strictEqual(shell?.interactionMode, "default");
        const snapshot = yield* projections.getShellSnapshot();
        assert.isFalse(JSON.stringify(snapshot).includes("gold-standard"));
        assert.strictEqual(yield* projections.hasRawStoredGoldStandardMode!(threadId), true);

        // 3. Webhook pending task JSON write & decode boundaries mask gold-standard to default.
        const pendingTask: ScheduledTask = {
          id: ScheduledTaskId.make("sched:webhook-pending-gold"),
          title: TrimmedNonEmptyString.make("Webhook gold task"),
          prompt: TrimmedNonEmptyString.make("Run safely"),
          enabled: true,
          schedule: { type: "webhook", signature: null },
          projectId: ProjectId.make("project:single-source"),
          threadId: null,
          threadMode: "new_thread",
          sendMode: "queue",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "gold-standard",
          createdBy: "user",
          creationSource: "web",
          createdAt: NOW,
          updatedAt: NOW,
          nextRunAt: null,
          lastRunAt: null,
          lastRunStatus: "never",
          lastRunError: null,
          runCount: 0,
        };
        const encodedPending = yield* encodePendingTask(pendingTask);
        assert.isFalse(encodedPending.includes("gold-standard"));
        const rawGoldPending = encodedPending.replace(
          '"interactionMode":"default"',
          '"interactionMode":"gold-standard"',
        );
        const decodedPending = yield* decodePendingTask(rawGoldPending);
        assert.strictEqual(decodedPending.interactionMode, "default");
      }).pipe(
        Effect.provide(
          EventSink.layer.pipe(
            Layer.provideMerge(OrchestrationEventStore.layer),
            Layer.provideMerge(EventStore.layer),
            Layer.provideMerge(ProjectionStore.layer),
            Layer.provideMerge(SqlitePersistence.layerMemory),
            Layer.provideMerge(NodeCrypto.layer),
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect("isGoldStandardBuildEnabled ignores environment variable overrides", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const prev = readGoldBuildEnv();
            writeGoldBuildEnv("1");
            return prev;
          }),
          (prev) => Effect.sync(() => writeGoldBuildEnv(prev)),
        );
        assert.strictEqual(yield* GoldStandardGate.isGoldStandardBuildEnabled, false);
      }),
    ),
  );

  it.effect(
    "makeGoldStandardGate enforces the compiled build key independently, fails closed without settings, and has no env/argv escape hatches",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        // L04: compiled build key false MUST short-circuit without reading settings at all.
        let settingsReads = 0;
        const unclampedGate = yield* GoldStandardGate.makeGoldStandardGate(
          Option.some({
            getSettings: Effect.sync(() => {
              settingsReads += 1;
              return { goldStandardEnabled: true };
            }),
          }),
        );
        assert.strictEqual(yield* unclampedGate, false);
        assert.strictEqual(settingsReads, 0);

        // M35: absent or failing settings service MUST fail closed even when test build gate is true.
        const noneGate = yield* GoldStandardGate.makeGoldStandardGate(Option.none()).pipe(
          Effect.provide(GoldStandardBuildGateTestkit.GoldStandardBuildGate.layerTest(true)),
        );
        assert.strictEqual(yield* noneGate, false);
        const failingGate = yield* GoldStandardGate.makeGoldStandardGate(
          Option.some({ getSettings: Effect.fail("settings-read-failed") }),
        ).pipe(Effect.provide(GoldStandardBuildGateTestkit.GoldStandardBuildGate.layerTest(true)));
        assert.strictEqual(yield* failingGate, false);

        // L08 & L11: GoldStandardGate.ts reads no env/argv nor ships an enabled: true layer.
        const gateSource = yield* fs.readFileString(
          path.resolve(import.meta.dirname, "GoldStandardGate.ts"),
        );
        assert.isFalse(/\b(?:process\.env|Bun\.env|process\.argv)\b/.test(gateSource));
        assert.isFalse(/enabled\s*:\s*true/.test(gateSource));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("all seven GoldStandardService methods refuse with capability_denied while off", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "gs-g23-" });
      const service = yield* GoldStandardService.makeGoldStandardService(dir).pipe(
        Effect.provide(ServerSettings.layerTest({})),
      );
      const errs = yield* Effect.all([
        service.init(SCOPE, { runId: "gs:g23", rootClaim: "c" }).pipe(Effect.flip),
        service.understand(SCOPE, { runId: "gs:g23" }).pipe(Effect.flip),
        service
          .evaluate(SCOPE, { runId: "gs:g23", cellId: "cell:root", summary: "s" })
          .pipe(Effect.flip),
        service
          .decompose(SCOPE, {
            runId: "gs:g23",
            cellId: "cell:root",
            children: [{ claim: "a" }, { claim: "b" }],
          })
          .pipe(Effect.flip),
        service
          .recompose(SCOPE, { runId: "gs:g23", cellId: "cell:root", synthesizedSummary: "s" })
          .pipe(Effect.flip),
        service.audit(SCOPE, { runId: "gs:g23" }).pipe(Effect.flip),
        service.status(SCOPE, { runId: "gs:g23" }).pipe(Effect.flip),
      ]);
      for (const err of errs) {
        assert.strictEqual(err.code, "capability_denied");
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "goldStandardThreadsOnly hides Gold Standard tools when scope.goldStandard is false",
    () =>
      Effect.gen(function* () {
        const visibleWhenOff = yield* Effect.sync(() =>
          McpInvocationContext.goldStandardThreadsOnly(),
        ).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            ...SCOPE,
            goldStandard: false,
          }),
        );
        assert.strictEqual(visibleWhenOff, false);
      }),
  );

  it.effect(
    "t3_gold_standard handler refuses when scope.goldStandard is false even if service is enabled",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "gs-m08-" });
        const enabledService = yield* GoldStandardService.makeGoldStandardService(dir).pipe(
          Effect.provide(
            ServerSettings.layerTest({ goldStandardEnabled: true }).pipe(
              Layer.provideMerge(
                GoldStandardBuildGateTestkit.GoldStandardBuildGate.layerTest(true),
              ),
            ),
          ),
        );
        const stubThreads = ThreadManagementService.ThreadManagementService.of({
          getThreadShell: (id: ThreadId) =>
            Effect.succeed({
              ...McpToolAccessTestkit.liveThreadShell(id),
              providerInstanceId: SCOPE.thread!.providerInstanceId,
            }),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"]);
        const builtGoldToolkit = yield* GoldStandardToolkit.pipe(
          Effect.provide(McpToolAccess.HandlersLayer.layer(GoldStandardHandlers.layer)),
        );
        const handlerResult = yield* builtGoldToolkit
          .handle("t3_gold_standard", {
            action: "init",
            rootClaim: TrimmedNonEmptyString.make("Blocked by scope"),
          })
          .pipe(
            Stream.unwrap,
            Stream.run(Sink.last()),
            Effect.flatMap(Effect.fromOption),
            Effect.provideService(McpInvocationContext.McpInvocationContext, {
              ...SCOPE,
              goldStandard: false,
            }),
            Effect.provideService(GoldStandardService.GoldStandardService, enabledService),
            Effect.provideService(ThreadManagementService.ThreadManagementService, stubThreads),
          );
        assert.strictEqual(handlerResult.isFailure, true);
        assert.include(JSON.stringify(handlerResult.result).toLowerCase(), "gold standard");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "WS Gold Standard fallback handlers answer off when GoldStandardService is absent",
    () =>
      Effect.gen(function* () {
        const wsHandlers = Ws.makeGoldStandardWsRpcHandlers(Option.none());
        const unaryOff = yield* wsHandlers[WS_METHODS.goldStandardGetForThread]({
          threadId: THREAD,
        });
        assert.deepStrictEqual(unaryOff, { threadId: THREAD, status: "off", summary: null });
        const streamOff = yield* wsHandlers[WS_METHODS.goldStandardSubscribeForThread]({
          threadId: THREAD,
        }).pipe(Stream.runHead);
        assert.isTrue(Option.isSome(streamOff));
        assert.deepStrictEqual(Option.getOrThrow(streamOff), {
          threadId: THREAD,
          status: "off",
          summary: null,
        });
      }),
  );

  it.effect(
    "HTTP /mcp request scope reads goldStandard false from gate and masks stored gold-standard thread mode to default",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const envDescriptor = descriptorOf(
            EnvironmentId.make("env:gold-mcp-scope"),
            "Gold MCP Scope",
          );
          const layerEnv = Layer.succeed(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(envDescriptor.environmentId),
            getDescriptor: Effect.succeed(envDescriptor),
          });
          const layerRegistry = McpSessionRegistry.layer.pipe(
            Layer.provide(layerEnv),
            Layer.provide(NodeCrypto.layer),
          );
          const layerStores = Layer.mergeAll(
            EventStore.layer,
            ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer)),
          ).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
          const storesCtx = yield* Layer.build(
            EventSink.layer.pipe(Layer.provideMerge(layerStores), Layer.provide(NodeCrypto.layer)),
          );
          const sink = Context.get(storesCtx, EventSink.EventSinkV2);
          const sql = Context.get(storesCtx, SqlClient.SqlClient);
          const seededAt = DateTime.makeUnsafe("2026-12-27T21:00:00.000Z");
          yield* sink.write({
            events: [
              {
                id: EventId.make(`${THREAD}:mcp-scope-seed`),
                type: "thread.created",
                threadId: THREAD,
                occurredAt: seededAt,
                payload: {
                  createdBy: "user",
                  creationSource: "web",
                  id: THREAD,
                  projectId: ProjectId.make("project:mcp-scope"),
                  title: "Stored gold thread",
                  providerInstanceId: ProviderInstanceId.make("codex"),
                  modelSelection: {
                    instanceId: ProviderInstanceId.make("codex"),
                    model: "gpt-5.4",
                  },
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  branch: null,
                  worktreePath: null,
                  activeProviderThreadId: null,
                  lineage: {
                    parentThreadId: null,
                    relationshipToParent: null,
                    rootThreadId: THREAD,
                  },
                  forkedFrom: null,
                  createdAt: seededAt,
                  updatedAt: seededAt,
                  archivedAt: null,
                  deletedAt: null,
                  settledOverride: null,
                  settledAt: null,
                  lastVisitedAt: null,
                },
              },
            ],
          });
          yield* sql`
            UPDATE orchestration_v2_projection_threads
            SET interaction_mode = 'gold-standard',
                payload_json = json_set(payload_json, '$.interactionMode', 'gold-standard')
            WHERE thread_id = ${THREAD}
          `;

          const registryCtx = yield* Layer.build(layerRegistry);
          const registry = Context.get(registryCtx, McpSessionRegistry.McpSessionRegistry);
          const issued = yield* registry.issue({
            threadId: THREAD,
            providerInstanceId: ProviderInstanceId.make("codex"),
            capabilities: new Set(["orchestration"]),
          });
          const token = issued.config.authorizationHeader.slice("Bearer ".length);
          const ProbeToolkit = Toolkit.make(
            Tool.make("probe_scope", {
              description: "Returns goldStandard and interactionMode from invocation context.",
              success: Schema.Struct({
                goldStandard: Schema.Boolean,
                interactionMode: Schema.String,
              }),
              dependencies: [McpInvocationContext.McpInvocationContext],
            }),
          );
          const layerServer = McpHttpServer.layerMcpTransport(
            McpHttpServer.toolkitRegistration(
              ProbeToolkit,
              McpToolAccess.toLayer(ProbeToolkit, {
                probe_scope: McpToolAccess.reads(() =>
                  Effect.map(McpInvocationContext.McpInvocationContext, (scope) => ({
                    goldStandard: scope.goldStandard === true,
                    interactionMode: scope.interactionMode ?? "none",
                  })),
                ),
              }),
            ),
          ).pipe(
            Layer.provide(ServerSettings.layerTest({ goldStandardEnabled: true })),
            Layer.provide(Layer.succeedContext(registryCtx)),
            Layer.provide(Layer.succeedContext(storesCtx)),
          );
          yield* HttpRouter.serve(layerServer, {
            disableListenLog: true,
            disableLogger: true,
          }).pipe(Layer.build);
          const httpClient = (yield* HttpClient.HttpClient).pipe(
            HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
          );
          const response = yield* httpClient.post("/mcp", {
            headers: {
              accept: "application/json, text/event-stream",
              "mcp-method": "tools/call",
              "mcp-name": "probe_scope",
              "mcp-protocol-version": "2026-07-28",
            },
            body: HttpBody.text(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: {
                  name: "probe_scope",
                  arguments: {},
                  _meta: {
                    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                    "io.modelcontextprotocol/clientCapabilities": {},
                    "io.modelcontextprotocol/clientInfo": { name: "mcp-test", version: "1.0.0" },
                  },
                },
              }),
              "application/json",
            ),
          });
          assert.strictEqual(response.status, 200);
          const payload = (yield* response.json) as {
            readonly result?: {
              readonly structuredContent?: {
                readonly goldStandard?: boolean;
                readonly interactionMode?: string;
              };
            };
          };
          assert.deepStrictEqual(payload.result?.structuredContent, {
            goldStandard: false,
            interactionMode: "default",
          });
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer, NodeCrypto.layer),
        ),
      ),
  );

  it.effect(
    "never writes goldStandardEnabled true back to settings.json on save while compiled build gate is off",
    () => {
      const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
      const makeRealSettingsLayer = () =>
        ServerSettings.layer.pipe(
          Layer.provide(ServerSecretStore.layer),
          Layer.provideMerge(ManagedPolicy.layerTest()),
          Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
          Layer.provideMerge(
            Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "gs-disk-clamp-" })),
          ),
        );
      return Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;

        // A3: hand-edit to true, then unrelated save must scrub goldStandardEnabled from disk.
        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const settings = yield* ServerSettings.ServerSettingsService;
          yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }\n`);
          yield* settings.updateSettings({ threadGroupsEnabled: true });
          const rawOnDisk = yield* fs.readFileString(config.settingsPath);
          assert.isFalse(rawOnDisk.includes('"goldStandardEnabled": true'));
        }).pipe(Effect.provide(makeRealSettingsLayer()));

        // N01: even when ManagedPolicy defaults goldStandardEnabled to true, save scrubs the key from disk.
        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const settings = yield* ServerSettings.ServerSettingsService;
          yield* settings.updateSettings({ threadGroupsEnabled: true });
          const rawOnDisk = yield* fs.readFileString(config.settingsPath);
          assert.isFalse(rawOnDisk.includes("goldStandardEnabled"));
        }).pipe(
          Effect.provide(
            ServerSettings.layer.pipe(
              Layer.provide(ServerSecretStore.layer),
              Layer.provideMerge(
                ManagedPolicy.layerTest({
                  schemaVersion: 1,
                  organization: "Default Gold Policy",
                  settings: { goldStandardEnabled: { value: true, locked: false } },
                }),
              ),
              Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
              Layer.provideMerge(
                Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "gs-disk-n01-" })),
              ),
            ),
          ),
        );

        // A5: direct updateSettings({ goldStandardEnabled: true }) must never persist true on disk.
        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const settings = yield* ServerSettings.ServerSettingsService;
          yield* settings.updateSettings({ goldStandardEnabled: true });
          const rawOnDisk = yield* fs.readFileString(config.settingsPath);
          assert.isFalse(rawOnDisk.includes('"goldStandardEnabled": true'));
        }).pipe(Effect.provide(makeRealSettingsLayer()));
      }).pipe(Effect.provide(platform));
    },
  );

  it.effect(
    "subscribeForThread emits no duplicate off frames and opens zero settings subscriptions while build gate is off",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "gs-sub-cost-" });
        const realSettings = yield* ServerSettings.ServerSettingsService;
        let subscribeChangesCalls = 0;
        const countingSettings: ServerSettings.ServerSettingsService["Service"] = {
          ...realSettings,
          get streamChanges() {
            subscribeChangesCalls += 1;
            return realSettings.streamChanges;
          },
          get subscribeChanges() {
            subscribeChangesCalls += 1;
            return realSettings.subscribeChanges;
          },
        };
        const service = yield* GoldStandardService.makeGoldStandardService(dir).pipe(
          Effect.provideService(ServerSettings.ServerSettingsService, countingSettings),
        );
        const collected: Array<{ readonly status: string }> = [];
        const fiber = yield* service.subscribeForThread(THREAD).pipe(
          Stream.take(2),
          Stream.runForEach((entry) =>
            Effect.sync(() => {
              collected.push(entry);
            }),
          ),
          Effect.forkScoped,
        );
        yield* Effect.yieldNow;
        yield* realSettings.updateSettings({ threadGroupsEnabled: true });
        yield* TestClock.adjust(Duration.millis(100));
        yield* Effect.yieldNow;
        assert.strictEqual(collected.length, 1);
        assert.strictEqual(collected[0]?.status, "off");
        assert.strictEqual(subscribeChangesCalls, 0);
        yield* Fiber.interrupt(fiber);
      }).pipe(
        Effect.scoped,
        Effect.provide(Layer.mergeAll(ServerSettings.layerTest({}), NodeServices.layer)),
      ),
  );

  it.effect(
    "no non-test source file under apps/ or packages/ references GoldStandardBuildGate or bypasses the lock",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoRoot = path.resolve(import.meta.dirname, "../../../..");
        const offenders: Array<string> = [];
        const skipDirs = new Set([
          "node_modules",
          "dist",
          ".git",
          ".turbo",
          ".expo",
          ".vite",
          "coverage",
        ]);
        const isTestOrConfigPath = (rel: string) =>
          /(?:^|\/)(?:__tests__\/|testkit\/|testUtils\/|testing\/|stories\/|replays\/|benchmarks\/|vite\.config\.[cm]?[jt]s$|.*\.test\.[cm]?[jt]sx?$|.*\.spec\.[cm]?[jt]sx?$|.*\.testkit\.[cm]?[jt]sx?$|.*\.test-support\.[cm]?[jt]sx?$)/.test(
            rel,
          );
        const isSourceFile = (name: string) => /\.[cm]?[jt]sx?$/.test(name);
        const gateSelfRel = "apps/server/src/goldStandard/GoldStandardGate.ts";
        const testImportPattern =
          /(?:from|import)\s*[(\s]*["'][^"']*(?:(?:testkit|__tests__|testUtils)\/[^"']*|\.(?:test|spec|testkit|test-support)(?:\.[cm]?[jt]sx?)?)["']/;
        const stack = ["apps", "packages"];
        while (stack.length > 0) {
          const relDir = stack.pop()!;
          const absDir = path.join(repoRoot, relDir);
          const entries = yield* fs
            .readDirectory(absDir)
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
          for (const entry of entries) {
            if (skipDirs.has(entry)) continue;
            const relPath = `${relDir}/${entry}`;
            // Only skip top-level package build output dirs (e.g. apps/foo/build), never src/**/build (E01).
            if (entry === "build" && relPath.split("/").length === 3) continue;
            const absPath = path.join(repoRoot, relPath);
            const info = yield* fs.stat(absPath).pipe(Effect.orElseSucceed(() => null));
            if (info === null) continue;
            if (info.type === "Directory") {
              stack.push(relPath);
              continue;
            }
            if (!isSourceFile(entry) || isTestOrConfigPath(relPath) || relPath === gateSelfRel) {
              continue;
            }
            const text = yield* fs.readFileString(absPath).pipe(Effect.orElseSucceed(() => ""));
            const isDevScript = /(?:^|\/)scripts\//.test(relPath);
            const importsGateModule =
              /(?:GoldStandardGate|goldStandardBuildGate|goldStandardClientBuildGate)/.test(text);
            const gateNamespaces = new Set(
              Array.from(
                text.matchAll(
                  /import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+["'][^"']*(?:GoldStandardGate|goldStandardBuildGate|goldStandardClientBuildGate)[^"']*["']/g,
                ),
                (m) => m[1]!,
              ),
            );
            for (const aliasMatch of text.matchAll(
              /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\b/g,
            )) {
              if (gateNamespaces.has(aliasMatch[2]!)) gateNamespaces.add(aliasMatch[1]!);
            }
            const probesGateNamespace = Array.from(gateNamespaces).some((ns) =>
              new RegExp(
                `(?:(?:Object\\.(?:values|entries|keys|getOwnPropertyNames)|Reflect\\.ownKeys)\\s*\\(\\s*${ns}\\b|\\b${ns}\\s*\\[)`,
              ).test(text),
            );
            const touchesGateBypass =
              text.includes("GoldStandardBuildGate") ||
              text.includes("t3/goldStandard/GoldStandardGate") ||
              text.includes("t3/testkit/goldStandardBuildGate") ||
              text.includes("withGoldStandardClientBuildEnabled") ||
              (importsGateModule && /\.layerTest\b/.test(text)) ||
              probesGateNamespace ||
              (!isDevScript && testImportPattern.test(text));
            if (touchesGateBypass) {
              offenders.push(relPath);
            }
          }
        }
        assert.deepStrictEqual(offenders, []);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "shipping gate modules expose zero test-only override layers and build/lint guards stay active (W-C, W-D, G08)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoRoot = path.resolve(import.meta.dirname, "../../../..");

        // W-C (W2): Object.values(GoldStandardGate) exposes no layerTest or GoldStandardBuildGate.
        for (const exported of Object.values(GoldStandardGate)) {
          const rec = exported as { readonly layerTest?: unknown } | null | undefined;
          assert.strictEqual(typeof rec?.layerTest, "undefined");
        }
        assert.strictEqual(
          "GoldStandardBuildGate" in (GoldStandardGate as Record<string, unknown>),
          false,
        );

        // Shipping prod readers unconditionally return false even if the testkit layer is provided.
        assert.strictEqual(
          yield* readProdGoldStandardBuildEnabled(false).pipe(
            Effect.provide(GoldStandardBuildGateTestkit.GoldStandardBuildGate.layerTest(true)),
          ),
          false,
        );
        assert.strictEqual(
          "GOLD_STANDARD_CLIENT_BUILD_ENABLED" in
            (InteractionModeHelpers as Record<string, unknown>),
          false,
        );
        assert.strictEqual(
          InteractionModeHelpers.isGoldStandardFeatureEnabled({ goldStandardEnabled: true }),
          false,
        );
        assert.strictEqual(readGoldStandardClientBuildEnabled(false), false);

        // Guard verification: removing the oxlint rule or pack plugin breaks this test immediately.
        const rootViteConfig = yield* fs.readFileString(path.join(repoRoot, "vite.config.ts"));
        assert.include(rootViteConfig, '"t3code/no-test-imports-in-shipping": "error"');
        const serverViteConfig = yield* fs.readFileString(
          path.join(repoRoot, "apps/server/vite.config.ts"),
        );
        assert.include(serverViteConfig, 'name: "t3code:forbid-gold-standard-test-gate"');

        // W-F (G08): delegated children of a gold-standard parent inherit "default", never "gold-standard".
        assert.strictEqual(yield* resolveInteractionMode("gold-standard", undefined), "default");
        assert.strictEqual(yield* resolveInteractionMode("gold-standard", "inherit"), "default");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("user documentation states Gold Standard mode is not available in this build", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const docPath = path.resolve(import.meta.dirname, "../../../../docs/user/gold-standard.md");
      const content = yield* fs.readFileString(docPath);
      assert.match(content, /not available in this build/i);
      assert.isFalse(
        content.includes("type `/gold`"),
        "docs/user/gold-standard.md must not instruct users to activate Gold Standard via /gold while disabled",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "GoldStandardGate exports no function accepting a caller-supplied boolean override",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const gateSource = yield* fs.readFileString(
          path.resolve(import.meta.dirname, "GoldStandardGate.ts"),
        );
        const exportedFnDecls = gateSource.match(/export\s+(?:function|const)\s+\w+[^;{]+/g) ?? [];
        const offenders = exportedFnDecls.filter((decl) => /:\s*boolean\b/.test(decl));
        assert.deepStrictEqual(offenders, []);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "server startup scrubs a preexisting goldStandardEnabled true from settings.json while build gate is off",
    () => {
      const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
      const realSettingsLayer = ServerSettings.layer.pipe(
        Layer.provide(ServerSecretStore.layer),
        Layer.provideMerge(ManagedPolicy.layerTest()),
        Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
        Layer.provideMerge(
          Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "gs-startup-scrub-" })),
        ),
        Layer.provideMerge(platform),
      );
      return Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const config = yield* ServerConfig.ServerConfig;
        yield* fs.writeFileString(
          config.settingsPath,
          `{ "goldStandardEnabled": true, "defaultAutoPull": true }\n`,
        );
        const settings = yield* ServerSettings.ServerSettingsService;
        assert.strictEqual((yield* settings.getSettings).goldStandardEnabled, false);
        const rawOnDisk = yield* fs.readFileString(config.settingsPath);
        assert.isFalse(rawOnDisk.includes('"goldStandardEnabled": true'));
        assert.include(rawOnDisk, '"defaultAutoPull": true');
      }).pipe(Effect.provide(realSettingsLayer));
    },
  );

  it.effect(
    "client surfaces render no Gold Standard fallback banner, strip, or card while off",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoRoot = path.resolve(import.meta.dirname, "../../../..");
        for (const rel of [
          "apps/web/src/components/ChatView.tsx",
          "apps/mobile/src/features/threads/GoldStandardStatusStrip.tsx",
          "apps/mobile-nitro/src/features/thread/GoldStandardStatusCard.tsx",
        ]) {
          const text = yield* fs.readFileString(path.join(repoRoot, rel));
          assert.isFalse(
            text.includes("goldStandardDisabledFallbackNotice"),
            `${rel} must not render a Gold Standard fallback banner/strip/card while off`,
          );
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enables Gold Standard only when BOTH GoldStandardBuildGate.layerTest(true) AND settings.goldStandardEnabled true are active",
    () =>
      Effect.gen(function* () {
        assert.strictEqual(yield* GoldStandardGate.isGoldStandardBuildEnabled, false);
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "gs-two-key-truth-" });

        // (build=true via test layer, setting=false default) -> STILL OFF
        yield* Effect.gen(function* () {
          const settings = yield* ServerSettings.ServerSettingsService;
          assert.strictEqual((yield* settings.getSettings).goldStandardEnabled, false);
          const service = yield* GoldStandardService.makeGoldStandardService(dir);
          const err = yield* service
            .init(SCOPE, { runId: "gs:build-only", rootClaim: "Needs setting too" })
            .pipe(Effect.flip);
          assert.strictEqual(err.code, "capability_denied");
          assert.strictEqual((yield* service.getForThread(THREAD)).status, "off");
        }).pipe(
          Effect.provide(
            ServerSettings.layerTest({ goldStandardEnabled: false }).pipe(
              Layer.provideMerge(
                GoldStandardBuildGateTestkit.GoldStandardBuildGate.layerTest(true),
              ),
            ),
          ),
        );

        // (build=true via test layer, setting=true) -> ON, and toggling setting back to false turns it OFF live
        yield* Effect.gen(function* () {
          const settings = yield* ServerSettings.ServerSettingsService;
          assert.strictEqual((yield* settings.getSettings).goldStandardEnabled, true);
          const service = yield* GoldStandardService.makeGoldStandardService(dir);
          assert.strictEqual((yield* service.getForThread(THREAD)).status, "on");
          yield* settings.updateSettings({ goldStandardEnabled: false });
          assert.strictEqual((yield* settings.getSettings).goldStandardEnabled, false);
          assert.strictEqual((yield* service.getForThread(THREAD)).status, "off");
        }).pipe(
          Effect.provide(
            ServerSettings.layerTest({ goldStandardEnabled: true }).pipe(
              Layer.provideMerge(
                GoldStandardBuildGateTestkit.GoldStandardBuildGate.layerTest(true),
              ),
            ),
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
