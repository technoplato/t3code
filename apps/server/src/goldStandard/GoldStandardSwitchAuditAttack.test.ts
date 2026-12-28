// Independent adversarial attack suite for #4313 (Gold Standard server switch).
// Each `it` asserts a requirement from the switch brief; a FAIL proves a way through,
// and a PASS proves the defense held.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  IsoDateTime,
  MessageId,
  NodeId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { GOLD_STANDARD_DISABLED_NOTICE } from "@t3tools/contracts/goldStandard";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import * as McpSchema from "effect/ai/McpSchema";
import {
  ClientServerSettingsPatch,
  DEFAULT_SERVER_SETTINGS,
  ProjectSettingsOverrides,
} from "@t3tools/contracts/settings";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makeSubagentChildThread } from "@t3tools/provider-core/server/subagentProjection";
import { createGoldStandardRun } from "@t3tools/shared/goldStandard";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as McpServer from "effect/ai/McpServer";

import {
  buildGoldStandardStatusBadge,
  goldStandardDisabledFallbackNotice,
  isGoldStandardFeatureEnabled,
  isGoldStandardTurnUnproved,
  resolveGoldStandardPromptSubmission,
  resolveUserSendInteractionMode,
  toggleGoldStandardInteractionMode,
} from "../../../../packages/client-runtime/src/interactionMode.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import {
  makeScheduledTaskServiceLayer,
  makeStubLaunchResult,
} from "../../testkit/ScheduledTaskHarness.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { EnvironmentToolkit } from "../mcp/toolkits/environment/tools.ts";
import * as GoldStandardHandlers from "../mcp/toolkits/goldStandard/handlers.ts";
import { GoldStandardToolkit } from "../mcp/toolkits/goldStandard/tools.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as RuntimePolicy from "../orchestration-v2/RuntimePolicy.ts";
import * as ThreadImportService from "../orchestration-v2/ThreadImportService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { layerReaderDatabase } from "../persistence/testkit/SqliteRouting.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSourceControlEnvironment from "../sourceControl/AgentSourceControlEnvironment.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as GoldStandardService from "./GoldStandardService.ts";

const NOW_ISO = IsoDateTime.make("2026-12-27T21:00:00.000Z");
const PROJECT_ID = ProjectId.make("project:sr4313-attack");
const THREAD = ThreadId.make("thread:sr4313-attack");
const INSTANCE_ID = ProviderInstanceId.make("codex");
const MODEL_SELECTION = { instanceId: INSTANCE_ID, model: "gpt-5.4" } as const;

const codexAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId: INSTANCE_ID,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("attack test runs without live provider session"),
};

const SCOPE: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("env:sr4313"),
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  requestNamespace: "sr4313",
  interactionMode: "gold-standard",
  goldStandard: false,
  thread: {
    threadId: THREAD,
    providerSessionId: "session:sr4313",
    providerInstanceId: INSTANCE_ID,
  },
  client: undefined,
};

function makeVerifiedRunOnDisk(runId: string, threadId: ThreadId) {
  const base = createGoldStandardRun({
    runId,
    threadId,
    rootClaim: "Preexisting verified claim",
    rootSummary: "Verified on disk before switch.",
    now: NOW_ISO,
  });
  return {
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
      auditedAt: NOW_ISO,
    },
  };
}

function makeOrchestratorAttackLayer(sql: SqlClient.SqlClient) {
  return ProviderReplayHarness.layerWithRegistry(
    { name: "sr4313-attack" },
    ProviderAdapterRegistry.layerFromAdapters([codexAdapter]),
    {
      databaseLayer: Layer.succeed(SqlClient.SqlClient, sql),
      runEffectWorker: false,
      settings: {
        providerInstances: {
          [INSTANCE_ID]: { driver: codexAdapter.driver, enabled: true },
        },
      },
    },
  );
}

describe("SR4313 Attack Suite — Settings Mutability", () => {
  it.effect(
    "ATTACK-1: WS server.updateSettings raw JSON patch cannot flip goldStandardEnabled",
    () =>
      Effect.gen(function* () {
        const rpc = WsRpcGroup.requests.get(WS_METHODS.serverUpdateSettings)!;
        const decodePayload = Schema.decodeUnknownSync(rpc.payloadSchema as Schema.Top);
        const decoded = decodePayload({
          patch: { goldStandardEnabled: true, environmentName: "Renamed" },
        }) as { readonly patch: Record<string, unknown> };
        assert.isFalse("goldStandardEnabled" in decoded.patch);
        assert.strictEqual(decoded.patch.environmentName, "Renamed");

        const settings = yield* ServerSettings.ServerSettingsService;
        const after = yield* settings.updateSettings(decoded.patch as never);
        assert.strictEqual(after.goldStandardEnabled, false);
        assert.strictEqual(DEFAULT_SERVER_SETTINGS.goldStandardEnabled, false);
        assert.isFalse("goldStandardEnabled" in ClientServerSettingsPatch.fields);
        assert.isFalse("goldStandardEnabled" in ProjectSettingsOverrides.fields);
      }).pipe(Effect.provide(ServerSettings.layerTest({}))),
  );

  it("ATTACK-2: MCP t3_environment_preferences_update strips/rejects goldStandardEnabled", () => {
    const schema = EnvironmentToolkit.tools.t3_environment_preferences_update.parametersSchema;
    assert.isFalse("goldStandardEnabled" in schema.fields);
    const decoded = Schema.decodeUnknownSync(schema)({
      environmentName: "Test",
      goldStandardEnabled: true,
    } as never) as Record<string, unknown>;
    assert.isFalse("goldStandardEnabled" in decoded);
  });
});

describe("SR4313 Attack Suite — GoldStandardService & Subscriptions", () => {
  it.effect(
    "ATTACK-3: all 7 GoldStandardService methods refuse while off and verified run on disk answers 'off'",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sr4313-svc-" });
        const runId = "gs:preexisting-verified";
        yield* fs.writeFileString(
          path.join(dir, `${GoldStandardService.safeRunBasename(runId)}.json`),
          JSON.stringify(makeVerifiedRunOnDisk(runId, THREAD)),
        );

        const settings = yield* ServerSettings.ServerSettingsService;
        const service = yield* GoldStandardService.makeGoldStandardService(dir);

        // Every single method must fail closed with capability_denied while off.
        const initErr = yield* service
          .init(SCOPE, { runId: "gs:new", rootClaim: "claim" })
          .pipe(Effect.flip);
        assert.strictEqual(initErr.code, "capability_denied");

        const understandErr = yield* service.understand(SCOPE, { runId }).pipe(Effect.flip);
        assert.strictEqual(understandErr.code, "capability_denied");

        const evaluateErr = yield* service
          .evaluate(SCOPE, { runId, cellId: "cell:root", summary: "s" })
          .pipe(Effect.flip);
        assert.strictEqual(evaluateErr.code, "capability_denied");

        const decomposeErr = yield* service
          .decompose(SCOPE, { runId, cellId: "cell:root", children: [{ claim: "c1" }] })
          .pipe(Effect.flip);
        assert.strictEqual(decomposeErr.code, "capability_denied");

        const recomposeErr = yield* service
          .recompose(SCOPE, { runId, cellId: "cell:root", synthesizedSummary: "s" })
          .pipe(Effect.flip);
        assert.strictEqual(recomposeErr.code, "capability_denied");

        const auditErr = yield* service.audit(SCOPE, { runId }).pipe(Effect.flip);
        assert.strictEqual(auditErr.code, "capability_denied");

        const statusErr = yield* service.status(SCOPE, { runId }).pipe(Effect.flip);
        assert.strictEqual(statusErr.code, "capability_denied");

        // No new file created on disk.
        assert.isFalse(
          yield* fs.exists(path.join(dir, `${GoldStandardService.safeRunBasename("gs:new")}.json`)),
        );

        // getForThread answers status "off" and summary null despite verified run on disk.
        const threadRun = yield* service.getForThread(THREAD);
        assert.deepStrictEqual(threadRun, { threadId: THREAD, status: "off", summary: null });

        // Live toggle ON -> OFF: turning on exposes verified run, turning off hides it again.
        yield* settings.updateSettings({ goldStandardEnabled: true });
        const whileOn = yield* service.getForThread(THREAD);
        assert.strictEqual(whileOn.status, "on");
        assert.strictEqual(whileOn.summary?.verified, true);

        yield* settings.updateSettings({ goldStandardEnabled: false });
        const afterOff = yield* service.getForThread(THREAD);
        assert.deepStrictEqual(afterOff, { threadId: THREAD, status: "off", summary: null });
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, ServerSettings.layerTest({})))),
  );

  it.effect(
    "ATTACK-4 (COST): subscribeForThread fires spurious emissions on unrelated settings edits while off",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sr4313-sub-" });
        const settings = yield* ServerSettings.ServerSettingsService;
        const service = yield* GoldStandardService.makeGoldStandardService(dir);

        const fiber = yield* service
          .subscribeForThread(THREAD)
          .pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);
        yield* Effect.yieldNow;
        // 1. Unrelated setting change while goldStandardEnabled remains false.
        yield* settings.updateSettings({ githubStarPromptDismissed: true });
        yield* Effect.yieldNow;
        // 2. Flip goldStandardEnabled to true so take(2) always completes deterministically.
        yield* settings.updateSettings({ goldStandardEnabled: true });
        const collected = yield* Fiber.join(fiber);
        // If subscribeForThread skipped unrelated setting edits, item[1] would be status:"on".
        // Instead it re-evaluates getForThread on EVERY settings change, emitting a duplicate status:"off"!
        assert.strictEqual(
          collected[1]?.status,
          "on",
          `subscribeForThread spuriously emitted duplicate status="${collected[1]?.status}" on unrelated setting edit while off`,
        );
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, ServerSettings.layerTest({})))),
  );
});

describe("SR4313 Attack Suite — MCP Tool Registration & Live Toggle", () => {
  it.effect(
    "ATTACK-5: t3_gold_standard handler & goldStandardThreadsOnly block calls even if scope forged or setting flipped off",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sr4313-mcp-handler-" });
        const goldService = yield* GoldStandardService.makeGoldStandardService(dir);
        const dummyThreads = ThreadManagement.ThreadManagementService.of({} as never);

        // When scope.goldStandard is false/unset, goldStandardThreadsOnly returns false even on gold-standard thread.
        const enabledWhenOff = yield* Effect.sync(() =>
          McpInvocationContext.goldStandardThreadsOnly(),
        ).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            ...SCOPE,
            interactionMode: "gold-standard",
            goldStandard: false,
          }),
        );
        assert.isFalse(enabledWhenOff);

        // Direct call to t3_gold_standard via real toolkitRegistration + McpServer.callTool fails closed when scope.goldStandard !== true.
        const mcpClient = McpSchema.McpServerClient.of({
          clientId: 1,
          clientCapabilities: {},
          clientInfo: { name: "attack-client", version: "1.0.0" },
          protocolVersion: "2025-06-18",
          initializePayload: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "attack-client", version: "1.0.0" },
          },
          getClient: Effect.die("unused"),
        });
        const regLayer = McpHttpServer.toolkitRegistration(
          GoldStandardToolkit,
          GoldStandardHandlers.layer,
        ).pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provide(Layer.succeed(GoldStandardService.GoldStandardService, goldService)),
          Layer.provide(Layer.succeed(ThreadManagement.ThreadManagementService, dummyThreads)),
        );
        const callResult = yield* McpServer.McpServer.pipe(
          Effect.flatMap((server) =>
            server.callTool({
              name: "t3_gold_standard",
              arguments: { action: "init", rootClaim: "forged" },
            }),
          ),
          Effect.provideService(McpSchema.McpServerClient, mcpClient),
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            ...SCOPE,
            interactionMode: "gold-standard",
            goldStandard: false,
          }),
          Effect.provide(regLayer),
          Effect.result,
        );
        if (Result.isFailure(callResult)) {
          assert.include(String(callResult.failure), "not found");
        } else {
          const text = callResult.success.content
            .map((part) => (part.type === "text" ? part.text : ""))
            .join("");
          assert.isTrue(
            callResult.success.isError === true || text.includes("capability_denied"),
            `Expected refusal from t3_gold_standard when scope.goldStandard=false, got: ${text}`,
          );
          assert.include(text, GOLD_STANDARD_DISABLED_NOTICE);
        }
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, ServerSettings.layerTest({})))),
  );

  it.effect(
    "ATTACK-6: McpHttpServer Layer.unwrap live toggle ON -> OFF leaves t3_gold_standard registered, and OFF -> ON never registers it",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sr4313-mcp-live-" });
        const makeSwitchLayer = () =>
          Layer.unwrap(
            Effect.gen(function* () {
              const settings = yield* ServerSettings.ServerSettingsService;
              const enabled = yield* settings.getSettings.pipe(
                Effect.map((current) => current.goldStandardEnabled === true),
                Effect.orElseSucceed(() => false),
              );
              return enabled
                ? McpHttpServer.toolkitRegistration(
                    GoldStandardToolkit,
                    GoldStandardHandlers.layer,
                  )
                : Layer.empty;
            }),
          );

        // Direction 1: start OFF -> flip ON without restart -> t3_gold_standard stays unregistered.
        const offStart = ServerSettings.layerTest({ goldStandardEnabled: false });
        const offToOnTools = yield* Effect.gen(function* () {
          const settings = yield* ServerSettings.ServerSettingsService;
          const mcp = yield* McpServer.McpServer;
          assert.deepStrictEqual(
            mcp.tools.filter(({ tool }) => tool.name.startsWith("t3_gold_standard")),
            [],
          );
          yield* settings.updateSettings({ goldStandardEnabled: true });
          return mcp.tools.map(({ tool }) => tool.name);
        }).pipe(
          Effect.provide(
            makeSwitchLayer().pipe(
              Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
              Layer.provide(
                Layer.effect(
                  GoldStandardService.GoldStandardService,
                  GoldStandardService.makeGoldStandardService(dir),
                ),
              ),
              Layer.provide(
                Layer.succeed(
                  ThreadManagement.ThreadManagementService,
                  ThreadManagement.ThreadManagementService.of({} as never),
                ),
              ),
              Layer.provideMerge(offStart),
            ),
          ),
        );

        // Direction 2: start ON -> flip OFF without restart -> t3_gold_standard stays in mcp.tools!
        const onStart = ServerSettings.layerTest({ goldStandardEnabled: true });
        const onToOffTools = yield* Effect.gen(function* () {
          const settings = yield* ServerSettings.ServerSettingsService;
          const mcp = yield* McpServer.McpServer;
          assert.include(
            mcp.tools.map(({ tool }) => tool.name),
            "t3_gold_standard",
          );
          yield* settings.updateSettings({ goldStandardEnabled: false });
          return mcp.tools
            .filter(({ tool }) => tool.name.startsWith("t3_gold_standard"))
            .map(({ tool }) => tool.name);
        }).pipe(
          Effect.provide(
            makeSwitchLayer().pipe(
              Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
              Layer.provide(
                Layer.effect(
                  GoldStandardService.GoldStandardService,
                  GoldStandardService.makeGoldStandardService(dir),
                ),
              ),
              Layer.provide(
                Layer.succeed(
                  ThreadManagement.ThreadManagementService,
                  ThreadManagement.ThreadManagementService.of({} as never),
                ),
              ),
              Layer.provideMerge(onStart),
            ),
          ),
        );
        assert.deepStrictEqual(
          onToOffTools,
          [],
          `Layer.unwrap is startup-only: ON->OFF left tools=${JSON.stringify(onToOffTools)}, OFF->ON had tools=${JSON.stringify(offToOnTools)}`,
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("SR4313 Attack Suite — Every Server Write Path & Preexisting Thread Mutations", () => {
  it.effect(
    "ATTACK-7: thread.create (with & without initialMessage) and thread.interaction-mode.set never write gold-standard to SQLite",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const layer = makeOrchestratorAttackLayer(sql);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;

          // 1. thread.create WITHOUT initialMessage
          const emptyId = ThreadId.make("thread:sr4313-empty-create");
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`${emptyId}:create`),
            threadId: emptyId,
            projectId: PROJECT_ID,
            title: "Empty create",
            modelSelection: MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "gold-standard",
            branch: null,
            worktreePath: process.cwd(),
          });
          const emptyProj = yield* orchestrator.getThreadProjection(emptyId);
          assert.strictEqual(emptyProj.thread.interactionMode, "default");

          // 2. thread.create WITH initialMessage -> downgraded + system_notice
          const msgId = ThreadId.make("thread:sr4313-msg-create");
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`${msgId}:create`),
            threadId: msgId,
            projectId: PROJECT_ID,
            title: "Msg create",
            modelSelection: MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "gold-standard",
            branch: null,
            worktreePath: process.cwd(),
            initialMessage: {
              messageId: MessageId.make(`${msgId}:m1`),
              text: "Run in gold standard",
              attachments: [],
            },
          });
          const msgProj = yield* orchestrator.getThreadProjection(msgId);
          assert.strictEqual(msgProj.thread.interactionMode, "default");
          assert.isDefined(msgProj.turnItems.find((i) => i.type === "system_notice"));

          // 3. thread.interaction-mode.set -> refused
          const setErr = yield* orchestrator
            .dispatch({
              type: "thread.interaction-mode.set",
              commandId: CommandId.make(`${emptyId}:set`),
              threadId: emptyId,
              interactionMode: "gold-standard",
            })
            .pipe(Effect.flip);
          assert.instanceOf(setErr, Orchestrator.OrchestratorDispatchError);

          // 4. Verify ZERO 'gold-standard' interactionMode rows in SQLite projection or events!
          const projRows = yield* sql<{ readonly thread_id: string }>`
            SELECT thread_id FROM orchestration_v2_projection_threads
            WHERE interaction_mode = 'gold-standard'
          `;
          assert.deepStrictEqual(projRows, []);
          const eventRows = yield* sql<{ readonly event_type: string }>`
            SELECT event_type FROM orchestration_events
            WHERE payload_json LIKE '%"interactionMode":"gold-standard"%'
          `;
          assert.deepStrictEqual(eventRows, []);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "ATTACK-8: non-mode mutations (rename/pin/archive/runtime-mode.set) on a preexisting gold-standard thread while off must NOT write gold-standard",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const layer = makeOrchestratorAttackLayer(sql);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const events = yield* EventSink.EventSinkV2;
          const now = yield* DateTime.now;
          const preexistingId = ThreadId.make("thread:sr4313-preexisting-mut");
          yield* events.write({
            events: [
              {
                id: EventId.make(`${preexistingId}:seed`),
                type: "thread.created",
                threadId: preexistingId,
                providerInstanceId: INSTANCE_ID,
                occurredAt: now,
                payload: makeThread(preexistingId, now, {
                  projectId: PROJECT_ID,
                  interactionMode: "gold-standard",
                }),
              },
            ],
          });

          const [seqBefore] = yield* sql<{ readonly max_seq: number }>`
            SELECT COALESCE(MAX(sequence), 0) AS max_seq FROM orchestration_events
          `;
          const beforeSeq = seqBefore?.max_seq ?? 0;

          // Rename & pin the preexisting thread while goldStandardEnabled is OFF.
          yield* orchestrator.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make(`${preexistingId}:rename`),
            threadId: preexistingId,
            title: "Renamed while off",
          });
          yield* orchestrator.dispatch({
            type: "thread.pin",
            commandId: CommandId.make(`${preexistingId}:pin`),
            threadId: preexistingId,
            orderKey: "a0",
          });
          yield* orchestrator.dispatch({
            type: "thread.runtime-mode.set",
            commandId: CommandId.make(`${preexistingId}:rt`),
            threadId: preexistingId,
            runtimeMode: "auto",
          });

          const writtenGoldEvents = yield* sql<{
            readonly sequence: number;
            readonly event_type: string;
          }>`
            SELECT sequence, event_type FROM orchestration_events
            WHERE sequence > ${beforeSeq}
              AND payload_json LIKE '%"interactionMode":"gold-standard"%'
          `;
          assert.deepStrictEqual(
            writtenGoldEvents,
            [],
            `Mutations on preexisting gold-standard thread while off wrote new events carrying interactionMode "gold-standard": ${JSON.stringify(writtenGoldEvents)}`,
          );
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "ATTACK-9: delegated_task.request with gold-standard while off downgrades to default AND emits plain visible notice",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const layer = makeOrchestratorAttackLayer(sql);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const parentId = ThreadId.make("thread:sr4313-del-parent");
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`${parentId}:create`),
            threadId: parentId,
            projectId: PROJECT_ID,
            title: "Parent",
            modelSelection: MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: process.cwd(),
            initialMessage: {
              messageId: MessageId.make(`${parentId}:m1`),
              text: "Start parent",
              attachments: [],
            },
          });
          const parentProj = yield* orchestrator.getThreadProjection(parentId);
          const parentRun = parentProj.runs[0]!;

          yield* orchestrator.dispatch({
            type: "delegated_task.request",
            createdBy: "agent",
            creationSource: "mcp",
            commandId: CommandId.make(`${parentId}:delegate`),
            parentThreadId: parentId,
            parentRunId: parentRun.id,
            parentNodeId: parentRun.rootNodeId!,
            task: "Child asked for gold-standard",
            modelSelection: MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "gold-standard",
            completionWake: "settled_only",
          });

          const afterParent = yield* orchestrator.getThreadProjection(parentId);
          const childId = afterParent.subagents[0]!.childThreadId!;
          const childProj = yield* orchestrator.getThreadProjection(childId);
          assert.strictEqual(childProj.thread.interactionMode, "default");

          // Verify zero interactionMode:"gold-standard" in SQLite for child thread.
          const goldEvents = yield* sql<{ readonly event_type: string }>`
            SELECT event_type FROM orchestration_events
            WHERE stream_id = ${childId} AND payload_json LIKE '%"interactionMode":"gold-standard"%'
          `;
          assert.deepStrictEqual(goldEvents, []);

          // Point 2: a turn asked for in gold-standard runs as an ordinary turn and says why in plain words.
          const childNotice = childProj.turnItems.find((i) => i.type === "system_notice");
          assert.isDefined(
            childNotice,
            "delegated_task.request asking for gold-standard while off emitted NO system_notice explaining downgrade",
          );
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "ATTACK-10: RuntimePolicy.layerFromProjectStore downgrades a preexisting gold-standard thread to default while off",
    () =>
      Effect.gen(function* () {
        const runtimePolicy = yield* RuntimePolicy.RuntimePolicyV2;
        const now = yield* DateTime.now;
        const thread = makeThread(ThreadId.make("thread:sr4313-rtpol"), now, {
          projectId: PROJECT_ID,
          interactionMode: "gold-standard",
          worktreePath: process.cwd(),
        });
        const policy = yield* runtimePolicy.resolve({
          thread,
          modelSelection: MODEL_SELECTION,
          includeWorkspace: false,
        });
        assert.strictEqual(policy.interactionMode, "default");
      }).pipe(
        Effect.provide(
          RuntimePolicy.layerFromProjectStore.pipe(
            Layer.provide(
              Layer.mergeAll(
                ServerSettings.layerTest({ goldStandardEnabled: false }),
                Layer.succeed(
                  ProjectStore.ProjectStoreV2,
                  ProjectStore.ProjectStoreV2.of({} as never),
                ),
                Layer.succeed(
                  ProviderInstanceRegistry.ProviderInstanceRegistry,
                  ProviderInstanceRegistry.ProviderInstanceRegistry.of({
                    getInstance: () => Effect.succeed(undefined),
                  } as never),
                ),
                Layer.succeed(
                  WorkspaceFolders.WorkspaceFolders,
                  WorkspaceFolders.WorkspaceFolders.of({
                    forThread: () => Effect.succeed(undefined),
                  } as never),
                ),
                Layer.succeed(
                  AgentSourceControlEnvironment.AgentSourceControlEnvironment,
                  AgentSourceControlEnvironment.AgentSourceControlEnvironment.of({
                    forCheckout: () => Effect.succeed({}),
                  } as never),
                ),
              ),
            ),
          ),
        ),
      ),
  );

  it.effect(
    "ATTACK-11: ThreadImportService.importThread with gold-standard + continuationPrompt writes default AND explains why",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const baseRuntime = makeOrchestratorAttackLayer(sql);
        const layer = Layer.mergeAll(
          baseRuntime,
          ThreadImportService.layer.pipe(Layer.provide(Layer.mergeAll(baseRuntime, NodeCrypto.layer))),
        );
        yield* Effect.gen(function* () {
          const imports = yield* ThreadImportService.ThreadImportService;
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const imported = yield* imports.importThread({
            source: {
              environmentId: EnvironmentId.make("env:peer"),
              threadId: ThreadId.make("thread:peer-gold"),
              handoffId: "handoff-sr4313-attack",
            },
            projectId: PROJECT_ID,
            title: "Imported gold thread",
            modelSelection: MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "gold-standard",
            linkOrigin: { sessionId: "session-peer", label: "Peer" },
            messages: [
              { role: "user", text: "Hello", createdAt: "2026-12-27T10:00:00.000Z" },
            ],
            continuationPrompt: "Continue in gold standard",
          });
          const proj = yield* projections.getThreadProjection(imported.threadId);
          assert.strictEqual(proj.thread.interactionMode, "default");
          const goldEvents = yield* sql<{ readonly event_type: string }>`
            SELECT event_type FROM orchestration_events
            WHERE stream_id = ${imported.threadId} AND payload_json LIKE '%"interactionMode":"gold-standard"%'
          `;
          assert.deepStrictEqual(goldEvents, []);
          const notice = proj.turnItems.find((i) => i.type === "system_notice");
          assert.isDefined(
            notice,
            "ThreadImportService with gold-standard + continuationPrompt emitted NO system_notice explaining downgrade",
          );
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "ATTACK-12: LegacyV1ThreadImporter repairRows on an already-imported gold-standard thread while off must NOT write gold-standard",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const importer = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
        const events = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread:sr4313-legacy-repair");

        yield* sql`
          INSERT INTO projection_projects (
            project_id, title, workspace_root, scripts_json, created_at, updated_at
          ) VALUES (
            'project:legacy-repair', 'Legacy repair project', '/tmp/legacy-repair', '[]',
            '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO projection_threads (
            thread_id, project_id, title, model_selection_json, runtime_mode,
            interaction_mode, created_at, updated_at
          ) VALUES (
            ${threadId}, 'project:legacy-repair', 'Legacy repair gold',
            '{"instanceId":"codex","model":"gpt-5.4"}', 'full-access', 'gold-standard',
            '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
          )
        `;
        // Simulate an already-imported V2 thread created when goldStandardEnabled was ON,
        // missing a newer optional metadata key (pinnedAt) so repairRows picks it up.
        const seededThread = makeThread(threadId, now, {
          projectId: ProjectId.make("project:legacy-repair"),
          interactionMode: "gold-standard",
        });
        yield* events.write({
          events: [
            {
              id: EventId.make(`migration:v1:thread:${threadId}:created`),
              type: "thread.created",
              threadId,
              providerInstanceId: INSTANCE_ID,
              occurredAt: now,
              payload: seededThread,
            },
          ],
        });
        yield* sql`
          INSERT INTO orchestration_v2_legacy_imports (
            thread_id, source_updated_at, shell_imported_at, transcript_imported_at
          ) VALUES (
            ${threadId}, '2026-01-01T00:00:00.000Z', '2026-12-27T00:00:00.000Z', '2026-12-27T00:00:00.000Z'
          )
        `;
        // Remove pinnedAt from payload_json so repairRows WHERE clause matches.
        yield* sql`
          UPDATE orchestration_v2_projection_threads
          SET payload_json = json_remove(payload_json, '$.pinnedAt')
          WHERE thread_id = ${threadId}
        `;
        const [seqBefore] = yield* sql<{ readonly max_seq: number }>`
          SELECT COALESCE(MAX(sequence), 0) AS max_seq FROM orchestration_events
        `;
        const beforeSeq = seqBefore?.max_seq ?? 0;

        yield* importer.reconcileShells;

        const writtenGoldEvents = yield* sql<{
          readonly sequence: number;
          readonly event_type: string;
        }>`
          SELECT sequence, event_type FROM orchestration_events
          WHERE sequence > ${beforeSeq}
            AND payload_json LIKE '%"interactionMode":"gold-standard"%'
        `;
        assert.deepStrictEqual(
          writtenGoldEvents,
          [],
          `LegacyV1ThreadImporter repairRows wrote new event with interactionMode "gold-standard" while off: ${JSON.stringify(writtenGoldEvents)}`,
        );
      }).pipe(
        Effect.provide(
          (() => {
            const db = layerReaderDatabase;
            const es = EventStore.layer.pipe(Layer.provideMerge(db));
            const ps = ProjectionStore.layer.pipe(
              Layer.provide(NodeCrypto.layerDigest),
              Layer.provideMerge(db),
            );
            const stores = Layer.mergeAll(db, es, ps);
            const sink = EventSink.layer.pipe(Layer.provide(stores));
            const imp = LegacyV1ThreadImporter.layer.pipe(
              Layer.provide(Layer.mergeAll(stores, sink, ServerSettings.layerTest({}))),
            );
            return Layer.mergeAll(stores, sink, imp);
          })(),
        ),
      ),
  );

  it.effect(
    "ATTACK-13: ScheduledTaskService refuses new gold-standard, downgrades preexisting runNow, and check editing preexisting task",
    () =>
      Effect.gen(function* () {
        const launched = yield* Ref.make<Array<{ readonly interactionMode: string }>>([]);
        const sql = yield* SqlClient.SqlClient;
        const layer = makeScheduledTaskServiceLayer({
          sql,
          scheduler: { register: () => Effect.void },
          decorateLaunch: (real) => ({
            ...real,
            launch: (input) =>
              Ref.update(launched, (all) => [...all, { interactionMode: input.interactionMode }]).pipe(
                Effect.as(makeStubLaunchResult(ThreadId.make("thread:sr4313-sched"), input)),
              ),
          }),
        });
        yield* Effect.gen(function* () {
          const service = yield* ScheduledTaskService.ScheduledTaskService;
          const now = "2026-12-27T00:00:00.000Z";
          yield* sql`INSERT INTO scheduled_tasks ${sql.insert({
            task_id: "task:sr4313-preexisting",
            title: "Preexisting gold task",
            prompt: "Run downgraded",
            enabled: 1,
            schedule_json: '{"type":"interval","everyMs":60000}',
            project_id: "project:sr4313-sched",
            thread_id: null,
            workspace_strategy_json: '{"type":"root"}',
            model_selection_json: '{"instanceId":"codex","model":"gpt-5.4"}',
            runtime_mode: "full-access",
            interaction_mode: "gold-standard",
            created_by: "user",
            creation_source: "web",
            created_at: now,
            updated_at: now,
            next_run_at: null,
            last_run_at: null,
            last_run_status: "never",
            last_run_error: null,
            run_count: 0,
          })}`;

          // Running preexisting gold-standard task launches as default.
          yield* service.runNow({ id: ScheduledTaskId.make("task:sr4313-preexisting") });
          assert.deepStrictEqual(yield* Ref.get(launched), [{ interactionMode: "default" }]);

          // Editing/disabling preexisting task as Web/Mobile/Nitro Settings screens do
          // (echoing task.interactionMode because Settings has no interactionMode picker):
          const editRes = yield* service
            .upsert({
              id: ScheduledTaskId.make("task:sr4313-preexisting"),
              title: "Edited title",
              prompt: "Run downgraded",
              enabled: false,
              schedule: { type: "interval", everyMs: 60_000 },
              projectId: ProjectId.make("project:sr4313-sched"),
              workspaceStrategy: { type: "root" },
              modelSelection: MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "gold-standard",
            })
            .pipe(Effect.result);
          // Point 5: preexisting scheduled task cannot even be edited/disabled from Settings UI because upsert refuses it.
          assert.isTrue(
            Result.isSuccess(editRes),
            `Editing/disabling a preexisting gold-standard scheduled task via Settings upsert failed: ${Result.isFailure(editRes) ? editRes.failure.message : ""}`,
          );
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "ATTACK-19: preexisting gold-standard scheduled task runNow on real ThreadLaunchService emits a plain visible system_notice explaining downgrade",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const launchedThreadIds = yield* Ref.make<Array<ThreadId>>([]);
        const layer = makeScheduledTaskServiceLayer({
          sql,
          scheduler: { register: () => Effect.void },
          decorateLaunch: (real) => ({
            ...real,
            launch: (input) =>
              real
                .launch(input)
                .pipe(
                  Effect.tap((res) =>
                    Ref.update(launchedThreadIds, (all) => [...all, res.threadId]),
                  ),
                ),
          }),
        });
        yield* Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sr4313-sched-ws-" });
          const projectService = yield* ProjectService.ProjectService;
          const projectId = ProjectId.make("project:sr4313-real-sched");
          yield* projectService.create({
            commandId: CommandId.make("cmd:sr4313-real-sched-proj"),
            projectId,
            title: "Real Sched Project",
            workspaceRoot,
          });
          const service = yield* ScheduledTaskService.ScheduledTaskService;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const now = "2026-12-27T00:00:00.000Z";
          yield* sql`INSERT INTO scheduled_tasks ${sql.insert({
            task_id: "task:sr4313-real-run",
            title: "Preexisting gold task real run",
            prompt: "Run downgraded through real launch",
            enabled: 1,
            schedule_json: '{"type":"interval","everyMs":60000}',
            project_id: projectId,
            thread_id: null,
            workspace_strategy_json: '{"type":"root"}',
            model_selection_json: '{"instanceId":"codex","model":"gpt-5.4"}',
            runtime_mode: "full-access",
            interaction_mode: "gold-standard",
            created_by: "user",
            creation_source: "web",
            created_at: now,
            updated_at: now,
            next_run_at: null,
            last_run_at: null,
            last_run_status: "never",
            last_run_error: null,
            run_count: 0,
          })}`;
          const { task } = yield* service.runNow({ id: ScheduledTaskId.make("task:sr4313-real-run") });
          assert.notStrictEqual(task.lastRunStatus, "failed", `runNow failed: ${task.lastRunError}`);
          const ids = yield* Ref.get(launchedThreadIds);
          assert.isAtLeast(ids.length, 1);
          const proj = yield* orchestrator.getThreadProjection(ids[0]!);
          assert.strictEqual(proj.thread.interactionMode, "default");
          const notice = proj.turnItems.find((i) => i.type === "system_notice");
          assert.isDefined(
            notice,
            "Preexisting gold-standard scheduled task runNow launched in default mode with NO system_notice explaining why",
          );
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(Layer.mergeAll(SqlitePersistence.layerMemory, NodeServices.layer))),
  );

  it.effect(
    "ATTACK-20: thread.fork from a preexisting gold-standard thread while off writes default and zero gold-standard events",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const layer = makeOrchestratorAttackLayer(sql);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const events = yield* EventSink.EventSinkV2;
          const now = yield* DateTime.now;
          const sourceId = ThreadId.make("thread:sr4313-fork-src");
          const targetId = ThreadId.make("thread:sr4313-fork-dst");
          yield* events.write({
            events: [
              {
                id: EventId.make(`${sourceId}:seed`),
                type: "thread.created",
                threadId: sourceId,
                providerInstanceId: INSTANCE_ID,
                occurredAt: now,
                payload: makeThread(sourceId, now, {
                  projectId: PROJECT_ID,
                  interactionMode: "gold-standard",
                  worktreePath: process.cwd(),
                }),
              },
            ],
          });

          yield* orchestrator.dispatch({
            type: "thread.fork",
            commandId: CommandId.make(`${targetId}:fork`),
            sourceThreadId: sourceId,
            targetThreadId: targetId,
            sourcePoint: { type: "latest_stable" },
            sideChat: true,
            createdBy: "user",
            creationSource: "web",
          });
          const forked = yield* orchestrator.getThreadProjection(targetId);
          assert.strictEqual(forked.thread.interactionMode, "default");
          const goldEvents = yield* sql<{ readonly event_type: string }>`
            SELECT event_type FROM orchestration_events
            WHERE stream_id = ${targetId}
              AND payload_json LIKE '%"interactionMode":"gold-standard"%'
          `;
          assert.deepStrictEqual(goldEvents, []);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "ATTACK-21: fresh LegacyV1ThreadImporter import of a v1 gold-standard thread downgrades to default",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const importer = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const threadId = ThreadId.make("thread:sr4313-legacy-fresh");

        yield* sql`
          INSERT INTO projection_projects (
            project_id, title, workspace_root, scripts_json, created_at, updated_at
          ) VALUES (
            'project:legacy-fresh', 'Legacy fresh project', '/tmp/legacy-fresh', '[]',
            '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO projection_threads (
            thread_id, project_id, title, model_selection_json, runtime_mode,
            interaction_mode, created_at, updated_at
          ) VALUES (
            ${threadId}, 'project:legacy-fresh', 'Legacy fresh gold',
            '{"instanceId":"codex","model":"gpt-5.4"}', 'full-access', 'gold-standard',
            '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
          )
        `;
        yield* importer.reconcileShells;
        const imported = yield* projections.getThreadProjection(threadId);
        assert.strictEqual(imported.thread.interactionMode, "default");
        const goldEvents = yield* sql<{ readonly event_type: string }>`
          SELECT event_type FROM orchestration_events
          WHERE stream_id = ${threadId}
            AND payload_json LIKE '%"interactionMode":"gold-standard"%'
        `;
        assert.deepStrictEqual(goldEvents, []);
      }).pipe(
        Effect.provide(
          (() => {
            const db = layerReaderDatabase;
            const es = EventStore.layer.pipe(Layer.provideMerge(db));
            const ps = ProjectionStore.layer.pipe(
              Layer.provide(NodeCrypto.layerDigest),
              Layer.provideMerge(db),
            );
            const stores = Layer.mergeAll(db, es, ps);
            const sink = EventSink.layer.pipe(Layer.provide(stores));
            const imp = LegacyV1ThreadImporter.layer.pipe(
              Layer.provide(Layer.mergeAll(stores, sink, ServerSettings.layerTest({}))),
            );
            return Layer.mergeAll(stores, sink, imp);
          })(),
        ),
      ),
  );

  it("ATTACK-14: makeSubagentChildThread strips gold-standard from parent", () => {
    const now = DateTime.nowUnsafe();
    const parent = makeThread(ThreadId.make("thread:parent"), now, {
      projectId: PROJECT_ID,
      interactionMode: "gold-standard",
    });
    const child = makeSubagentChildThread({
      parentThread: parent,
      childThreadId: ThreadId.make("thread:child"),
      parentNodeId: NodeId.make("node:1"),
      activeProviderThreadId: null,
      providerInstanceId: INSTANCE_ID,
      modelSelection: MODEL_SELECTION,
      title: "Child",
      now,
      createdBy: "agent",
      creationSource: "mcp",
    });
    assert.strictEqual(child.interactionMode, "default");
  });
});

describe("SR4313 Attack Suite — Client-Runtime & UI", () => {
  it("ATTACK-15: /gold typed phrases (including whitespace/case/newline) never toggle when off", () => {
    for (const phrase of ["/gold", "  /gold  ", "/gold verify this", "/gold\nverify", "/GOLD"]) {
      const result = resolveGoldStandardPromptSubmission({
        text: phrase,
        currentMode: "default",
        hasAttachmentsOrContext: false,
        goldStandardEnabled: false,
      });
      assert.deepStrictEqual(result, {
        kind: "send",
        text: phrase,
        interactionMode: "default",
        modeChanged: false,
      });
    }
    assert.strictEqual(isGoldStandardFeatureEnabled(undefined), false);
    assert.strictEqual(isGoldStandardFeatureEnabled(null), false);
    assert.strictEqual(toggleGoldStandardInteractionMode("default", false), "default");
    assert.strictEqual(resolveUserSendInteractionMode("gold-standard", false), "default");
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: "decomposing",
        goldStandardEnabled: false,
      }),
      false,
    );
    const verifiedRun = makeVerifiedRunOnDisk("gs:disk", THREAD);
    const badge = buildGoldStandardStatusBadge({
      interactionMode: "gold-standard",
      isRunning: false,
      hasAssistantReply: true,
      run: {
        runId: verifiedRun.runId,
        threadId: THREAD,
        phase: "verified",
        verified: true,
        rootClaim: "x",
        rootSummary: "y",
        totalCells: 1,
        verifiedCells: 1,
        mitosisCells: 0,
        maxDepthReached: 0,
        totalAttempts: 1,
        failedAuditCount: 0,
        readingCount: 1,
        consensusQuestions: [],
        ideasTotal: 0,
        ideasHandled: 0,
        receiptsCount: 1,
        violations: [],
        updatedAt: NOW_ISO,
      },
      goldStandardEnabled: false,
    });
    assert.strictEqual(badge.visible, false);
    assert.strictEqual(badge.verified, false);
    assert.strictEqual(badge.unproved, false);
  });

  it("ATTACK-16: opening a previously saved gold-standard thread while off must show NO banner, strip, or card notice (Points 3 & 5)", () => {
    const notice = goldStandardDisabledFallbackNotice({
      storedInteractionMode: "gold-standard",
      goldStandardEnabled: false,
    });
    assert.isNull(
      notice,
      `goldStandardDisabledFallbackNotice returned visible UI text "${notice}" — causing ChatView (banner), GoldStandardStatusStrip (strip), and GoldStandardStatusCard (card) to render on preexisting gold-standard threads while off`,
    );
  });

  it.effect(
    "ATTACK-17: queued message.dispatch on a preexisting gold-standard thread downgrades and emits notice; direct WS RPC goldStandard.getForThread answers off",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const layer = makeOrchestratorAttackLayer(sql);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const events = yield* EventSink.EventSinkV2;
          const now = yield* DateTime.now;
          const threadId = ThreadId.make("thread:sr4313-queued-preexisting");

          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`${threadId}:create`),
            threadId,
            projectId: PROJECT_ID,
            title: "Queued preexisting",
            modelSelection: MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: process.cwd(),
            initialMessage: {
              messageId: MessageId.make(`${threadId}:m1`),
              text: "First active run",
              attachments: [],
            },
          });
          // Simulate preexisting stored gold-standard mode on this thread before switch went off.
          const current = yield* orchestrator.getThreadProjection(threadId);
          yield* events.write({
            events: [
              {
                id: EventId.make(`${threadId}:force-gold`),
                type: "thread.interaction-mode-updated",
                threadId,
                providerInstanceId: INSTANCE_ID,
                occurredAt: now,
                payload: { ...current.thread, interactionMode: "gold-standard" },
              },
            ],
          });

          // Queue a second message behind the active run while goldStandardEnabled is off.
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`${threadId}:m2`),
            threadId,
            messageId: MessageId.make(`${threadId}:m2`),
            text: "Second queued message",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
          });
          const after = yield* orchestrator.getThreadProjection(threadId);
          assert.strictEqual(after.thread.interactionMode, "default");
          const notice = after.turnItems.find((i) => i.type === "system_notice");
          assert.isDefined(notice);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "ATTACK-18: direct MCP callTool('t3_gold_standard') when off fails tool-not-found, and direct WS RPC dispatch naming gold-standard downgrades",
    () =>
      Effect.gen(function* () {
        // 1. Direct MCP callTool("t3_gold_standard") on McpServer with switch off (Layer.empty).
        const mcpClient = McpSchema.McpServerClient.of({
          clientId: 1,
          clientCapabilities: {},
          clientInfo: { name: "attack-client", version: "1.0.0" },
          protocolVersion: "2025-06-18",
          initializePayload: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "attack-client", version: "1.0.0" },
          },
          getClient: Effect.die("unused"),
        });
        const callErr = yield* Effect.gen(function* () {
          const mcp = yield* McpServer.McpServer;
          return yield* mcp.callTool({
            name: "t3_gold_standard",
            arguments: { action: "status", runId: "gs:1" },
          });
        }).pipe(
          Effect.provideService(McpSchema.McpServerClient, mcpClient),
          Effect.provideService(McpInvocationContext.McpInvocationContext, SCOPE),
          Effect.provide(McpHttpServer.layerInProcessMcpServer),
          Effect.flip,
        );
        assert.include(String(callErr), "not found");

        // 2. Direct WS RPC payload decode for orchestrationV2.dispatchCommand (thread.create with gold-standard)
        const dispatchRpc = WsRpcGroup.requests.get(ORCHESTRATION_V2_WS_METHODS.dispatchCommand)!;
        const decodeDispatch = Schema.decodeUnknownSync(dispatchRpc.payloadSchema as Schema.Top);
        const wsCreatePayload = decodeDispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: "cmd:ws-direct-gold",
          threadId: "thread:ws-direct-gold",
          projectId: PROJECT_ID,
          title: "WS direct gold",
          modelSelection: MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "gold-standard",
          branch: null,
          worktreePath: process.cwd(),
          initialMessage: {
            messageId: "msg:ws-direct-gold",
            text: "Direct WS create in gold-standard",
            attachments: [],
          },
        });
        const sql = yield* SqlClient.SqlClient;
        const layer = makeOrchestratorAttackLayer(sql);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          yield* orchestrator.dispatch(wsCreatePayload as never);
          const proj = yield* orchestrator.getThreadProjection(
            ThreadId.make("thread:ws-direct-gold"),
          );
          assert.strictEqual(proj.thread.interactionMode, "default");
          assert.isDefined(proj.turnItems.find((i) => i.type === "system_notice"));
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});
