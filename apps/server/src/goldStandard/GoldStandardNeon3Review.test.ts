// Independent adversarial attack suite for #4313 Stage 1 review (NEON3, scratch branch only).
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
  PositiveInt,
  ProjectId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  buildGoldStandardStatusBadgeForSettings,
  deriveGoldStandardChatSurface,
  deriveGoldStandardPickerControls,
  deriveGoldStandardSlashCommandItems,
  effectiveThreadInteractionModeForSettings,
  resolveGoldStandardPromptSubmissionForSettings,
} from "../../../../packages/client-runtime/src/interactionMode.ts";
import * as NetService from "@t3tools/shared/Net";
import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { makeRun, makeThread } from "../../testkit/PersistenceFixtures.ts";
import { runCliWith } from "../binCli.ts";
import * as ServerConfig from "../config.ts";
import { stripDisabledGoldStandardSchema } from "../mcp/advertisedJsonSchema.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ThreadAccess from "../mcp/threadAccess.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { decodePendingTask } from "../scheduledTasks/webhookDedupe.ts";
import * as ServerSettings from "../serverSettings.ts";
import { AnalyticsService } from "../telemetry/AnalyticsService.ts";
import * as GoldStandardGate from "./GoldStandardGate.ts";
import * as GoldStandardService from "./GoldStandardService.ts";

const CODEX = ProviderInstanceId.make("codex");
const MODEL = { instanceId: CODEX, model: "gpt-5.4" };
const ISO_NOW = IsoDateTime.make("2026-12-28T05:00:00.000Z");
const NOW = DateTime.makeUnsafe(ISO_NOW);

const stubCodexAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId: CODEX,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("provider execution disabled in review test"),
};

describe("NEON3 Independent Adversarial Review (#4313 Stage 1)", () => {
  it.effect(
    "ATTACK-1 (JSON-escaped gold\\u002dstandard decode bypass): tests .includes('gold-standard') fast-path in ProjectionStore and OrchestrationEventStore",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const eventStore = yield* OrchestrationEventStore.OrchestrationEventStore;
        const eventSink = yield* EventSink.EventSinkV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;

        const threadId = ThreadId.make("thread:neon3-json-escape");
        const runId = RunId.make("run:neon3-json-escape");
        const attemptId = RunAttemptId.make("attempt:neon3-json-escape");
        const nodeId = NodeId.make("node:neon3-json-escape");
        const providerThreadId = ProviderThreadId.make("pt:neon3-json-escape");

        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`${threadId}:create`),
              type: "thread.created",
              threadId,
              providerInstanceId: CODEX,
              occurredAt: NOW,
              payload: makeThread(threadId, NOW, {
                projectId: ProjectId.make("project:neon3-escape"),
                title: "Escape Probe",
                providerInstanceId: CODEX,
                modelSelection: MODEL,
                runtimeMode: "full-access",
                interactionMode: "default",
              }),
            },
            {
              id: EventId.make(`${threadId}:run`),
              type: "run.created",
              threadId,
              runId,
              providerInstanceId: CODEX,
              occurredAt: NOW,
              payload: makeRun(threadId, runId, NOW, {
                providerInstanceId: CODEX,
                modelSelection: MODEL,
                rootNodeId: nodeId,
                activeAttemptId: attemptId,
                status: "running",
              }),
            },
            {
              id: EventId.make(`${threadId}:attempt`),
              type: "run-attempt.updated",
              threadId,
              runId,
              nodeId,
              providerInstanceId: CODEX,
              occurredAt: NOW,
              payload: {
                id: attemptId,
                runId,
                attemptOrdinal: PositiveInt.make(1),
                rootNodeId: nodeId,
                providerInstanceId: CODEX,
                providerThreadId,
                providerTurnId: null,
                reason: "initial",
                status: "running",
                startedAt: NOW,
                completedAt: null,
                startedModes: { runtimeMode: "full-access", interactionMode: "default" },
              },
            },
          ],
        });

        // Write valid JSON using standard JSON unicode escape \u002d for '-' (gold\u002dstandard).
        const escapedLiteral = '"interactionMode":"gold\\u002dstandard"';
        yield* sql`
          UPDATE orchestration_v2_projection_threads
          SET interaction_mode = 'gold-standard',
              payload_json = replace(payload_json, '"interactionMode":"default"', ${escapedLiteral})
          WHERE thread_id = ${threadId}
        `;
        yield* sql`
          UPDATE orchestration_v2_projection_run_attempts
          SET payload_json = replace(payload_json, '"interactionMode":"default"', ${escapedLiteral})
          WHERE attempt_id = ${attemptId}
        `;
        yield* sql`
          UPDATE orchestration_events
          SET payload_json = replace(payload_json, '"interactionMode":"default"', ${escapedLiteral})
          WHERE stream_id = ${threadId}
        `;

        const proj = yield* projections.getThreadProjection(threadId);
        const agentEvents = Array.from(
          yield* eventStore.readAgentEvents({ threadId, afterSequence: 0 }).pipe(Stream.runCollect),
        );
        const appEvents = Array.from(
          yield* eventStore
            .readApplicationEvents({ afterSequence: 0, throughSequence: 100 })
            .pipe(Stream.runCollect),
        );
        const agentThreadCreated = agentEvents.find((e) => e.event.type === "thread.created");
        const agentAttemptUpdated = agentEvents.find((e) => e.event.type === "run-attempt.updated");
        const appThreadCreated = appEvents.find(
          (e) => "event" in e && e.event.type === "thread.created",
        );

        const unreadable = yield* projections.getUnreadableThreadIds();
        const observed = {
          projectionThreadMode: proj.thread.interactionMode,
          projectionAttemptMode: proj.attempts[0]?.startedModes?.interactionMode,
          agentEventThreadMode:
            agentThreadCreated?.event.type === "thread.created"
              ? agentThreadCreated.event.payload.interactionMode
              : null,
          agentEventAttemptMode:
            agentAttemptUpdated?.event.type === "run-attempt.updated"
              ? agentAttemptUpdated.event.payload.startedModes?.interactionMode
              : null,
          appEventThreadMode:
            appThreadCreated &&
            "event" in appThreadCreated &&
            appThreadCreated.event.type === "thread.created"
              ? appThreadCreated.event.payload.interactionMode
              : null,
          unreadableThreadIds: unreadable,
        };
        console.log(`[NEON3_ATTACK_1_JSON_ESCAPE] ${JSON.stringify(observed)}`);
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

  it.effect(
    "ATTACK-2 (advertisedJsonSchema direct constant reader & schema edge cases): checks behavior with layerTest(true) and top-level const",
    () =>
      Effect.gen(function* () {
        const buildEnabledUnderLayerTest = yield* GoldStandardGate.isGoldStandardBuildEnabled.pipe(
          Effect.provide(GoldStandardGate.GoldStandardBuildGate.layerTest(true)),
        );
        const schemaWithEnum = { type: "string", enum: ["default", "plan", "gold-standard"] };
        const strippedUnderLayerTest = yield* Effect.sync(() =>
          stripDisabledGoldStandardSchema(schemaWithEnum),
        ).pipe(Effect.provide(GoldStandardGate.GoldStandardBuildGate.layerTest(true)));
        const topLevelConst = stripDisabledGoldStandardSchema({ const: "gold-standard" });
        const observed = {
          buildEnabledUnderLayerTest,
          strippedUnderLayerTest,
          topLevelConst,
        };
        console.log(`[NEON3_ATTACK_2_SCHEMA_READER] ${JSON.stringify(observed)}`);
        assert.strictEqual(buildEnabledUnderLayerTest, true);
        assert.deepStrictEqual(strippedUnderLayerTest, {
          type: "string",
          enum: ["default", "plan"],
        });
      }),
  );

  it.effect(
    "ATTACK-3 (OAuth T3-Mode-Limit + assertBroadestAccess + malformed settings.json + CLI flags + client-runtime)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          // 3a: OAuth client with T3-Mode-Limit: auto/gold-standard calling assertBroadestAccess
          const ceiling = McpInvocationContext.clientModeCeiling({
            sessionId: "oauth-1",
            label: "External",
            access: "auto",
            narrowedTo: { runtimeMode: "auto", interactionMode: "gold-standard" },
          });
          const broadestErr = yield* ThreadAccess.assertBroadestAccess(
            {
              scope: {
                environmentId: EnvironmentId.make("env:neon3"),
                capabilities: new Set(["orchestration"]),
                issuedAt: 1,
                requestNamespace: "oauth-1",
                thread: undefined,
                client: {
                  sessionId: "oauth-1",
                  label: "External",
                  access: "auto",
                  narrowedTo: { runtimeMode: "auto", interactionMode: "gold-standard" },
                },
              },
              limits: ceiling,
            },
            "schedule tasks",
          ).pipe(Effect.flip);

          // 3b: Invalid/unparseable settings.json carrying goldStandardEnabled: true
          const fs = yield* FileSystem.FileSystem;
          const badLayer = ServerConfig.layerTest(process.cwd(), { prefix: "neon3-bad-cfg-" }).pipe(
            Layer.provideMerge(ManagedPolicy.layerTest()),
            Layer.provideMerge(NodeServices.layer),
          );
          const { diskRead, fileReport } = yield* Effect.gen(function* () {
            const cfg = yield* ServerConfig.ServerConfig;
            yield* fs.writeFileString(
              cfg.settingsPath,
              `{ "goldStandardEnabled": true, "broken": [`,
            );
            const diskRead = yield* ServerSettings.readServerSettingsFromDisk;
            const fileReport = yield* ServerSettings.readServerSettingsFileReport;
            return { diskRead, fileReport };
          }).pipe(Effect.provide(badLayer));

          // 3c: CLI unknown --gold-standard flag is rejected
          const cliExit = yield* runCliWith(["--gold-standard"], { version: "0.0.0" }).pipe(
            Effect.provide(
              Layer.mergeAll(
                NodeServices.layer,
                NodeCrypto.layer,
                NetService.layer,
                FetchHttpClient.layer,
              ),
            ),
            Effect.exit,
          );

          // 3d: Client-runtime surface helpers while off
          const surfaceOff = deriveGoldStandardChatSurface({
            settings: { goldStandardEnabled: false },
            interactionMode: "gold-standard",
            onInteractionModeChange: () => {},
            onDesktopToggle: () => true,
          });
          const pickerOff = deriveGoldStandardPickerControls({
            settings: { goldStandardEnabled: false },
            interactionMode: "gold-standard",
            onUpdateInteractionMode: () => {},
          });
          const slashOff = deriveGoldStandardSlashCommandItems({
            settings: { goldStandardEnabled: false },
            item: { id: "slash:gold" },
          });
          const badgeOff = buildGoldStandardStatusBadgeForSettings({
            interactionMode: "gold-standard",
            isRunning: false,
            hasAssistantReply: true,
            run: null,
            runStatus: "on",
            settings: { goldStandardEnabled: false },
          });
          const promptOff = resolveGoldStandardPromptSubmissionForSettings({
            text: "/gold ship it",
            currentMode: "gold-standard",
            hasAttachmentsOrContext: false,
            settings: { goldStandardEnabled: false },
          });
          const effOff = effectiveThreadInteractionModeForSettings("gold-standard", {
            goldStandardEnabled: false,
          });

          const observed = {
            ceiling,
            broadestErrMessage: broadestErr.message,
            diskReadGoldEnabled: diskRead.goldStandardEnabled,
            fileReportTag: Option.isSome(fileReport) ? fileReport.value._tag : "None",
            fileReportHasGold:
              Option.isSome(fileReport) &&
              JSON.stringify(fileReport.value).includes("goldStandardEnabled"),
            cliGoldFlagRejected: Exit.isFailure(cliExit),
            surfaceOffEnabled: surfaceOff.enabled,
            surfaceOffMode: surfaceOff.interactionMode,
            pickerOffShow: pickerOff.showInteractionMode,
            slashOffCount: slashOff.length,
            badgeOffVisible: badgeOff.visible,
            promptOff,
            effOff,
          };
          console.log(`[NEON3_ATTACK_3_MISC_LOCK] ${JSON.stringify(observed)}`);
          assert.strictEqual(ceiling.interactionMode, "default");
          assert.notInclude(broadestErr.message, "gold-standard");
          assert.strictEqual(diskRead.goldStandardEnabled, false);
          assert.strictEqual(surfaceOff.enabled, false);
          assert.strictEqual(surfaceOff.interactionMode, "default");
          assert.strictEqual(pickerOff.showInteractionMode, false);
          assert.strictEqual(slashOff.length, 0);
          assert.strictEqual(badgeOff.visible, false);
          assert.strictEqual(effOff, "default");
          assert.deepStrictEqual(promptOff, {
            kind: "send",
            text: "/gold ship it",
            interactionMode: "default",
            modeChanged: false,
          });
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live(
    "ATTACK-4 (ThreadLaunch + LegacyV1Import + Due Pending Webhook + Analytics leak audit)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const capturedAnalytics: Array<{ readonly event: string; readonly props: unknown }> = [];
          const envDesc = descriptorOf("env:neon3-e2e", "Neon3");
          const base = McpToolkitSupport.makeMcpTestBaseLayer({
            prefix: "neon3-e2e-",
            name: "neon3-e2e",
            environmentDescriptor: envDesc,
            adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([stubCodexAdapter]),
            settings: { goldStandardEnabled: true },
          });
          const layerAnalytics = Layer.succeed(
            AnalyticsService,
            makeTestAnalytics((event, props) =>
              Effect.sync(() => {
                capturedAnalytics.push({ event, props });
                return true;
              }),
            ),
          );
          const layerFull = Layer.mergeAll(
            LegacyV1ThreadImporter.layer,
            GoldStandardService.layer,
            layerAnalytics,
          ).pipe(Layer.provideMerge(base));

          const ctx = yield* Layer.build(layerFull);
          const sql = Context.get(ctx, SqlClient.SqlClient);
          const projectStore = Context.get(ctx, ProjectStore.ProjectStoreV2);
          const orchestrator = Context.get(ctx, Orchestrator.OrchestratorV2);
          const threadLaunch = Context.get(ctx, ThreadLaunchService.ThreadLaunchService);
          const legacyImporter = Context.get(ctx, LegacyV1ThreadImporter.LegacyV1ThreadImporter);
          const schedules = Context.get(ctx, ScheduledTaskService.ScheduledTaskService);
          const fs = Context.get(ctx, FileSystem.FileSystem);
          const projectDir = yield* fs.makeTempDirectoryScoped({ prefix: "neon3-proj-" });
          const projectId = ProjectId.make("project:neon3-e2e");

          yield* projectStore.apply({
            type: "project.created",
            eventId: EventId.make("neon3:proj"),
            sequence: 1,
            aggregateKind: "project",
            aggregateId: projectId,
            occurredAt: ISO_NOW,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            payload: {
              projectId,
              title: "Neon3 Project",
              workspaceRoot: projectDir,
              defaultModelSelection: null,
              scripts: [],
              createdAt: ISO_NOW,
              updatedAt: ISO_NOW,
            },
          });

          // 4a: ThreadLaunchService.launch with interactionMode: "gold-standard"
          const launched = yield* threadLaunch.launch({
            commandId: CommandId.make("cmd:neon3-launch-gold"),
            projectId,
            title: "Launched gold thread",
            modelSelection: MODEL,
            runtimeMode: "full-access",
            interactionMode: "gold-standard",
            workspaceStrategy: { type: "root" },
            initialMessage: {
              messageId: MessageId.make("msg:neon3-launch-gold"),
              text: "Hello",
              attachments: [],
            },
            createdBy: "user",
            creationSource: "web",
          });
          assert.strictEqual(launched.projection.thread.interactionMode, "default");
          const launchGoldEvents = yield* sql<{ readonly n: number }>`
            SELECT count(*) AS n FROM orchestration_events
            WHERE stream_id = ${launched.threadId} AND payload_json LIKE '%"gold-standard"%'
          `;
          assert.strictEqual(launchGoldEvents[0]!.n, 0);

          // 4b: Legacy V1 importer on projection_threads row with interaction_mode = 'gold-standard'
          const legacyId = ThreadId.make("thread:neon3-legacy-gold");
          yield* sql`
            INSERT INTO projection_projects (
              project_id, title, workspace_root, scripts_json, created_at, updated_at
            ) VALUES (
              'project:neon3-legacy', 'Legacy', '/tmp/neon3-legacy', '[]', ${ISO_NOW}, ${ISO_NOW}
            )
          `;
          yield* sql`
            INSERT INTO projection_threads (
              thread_id, project_id, title, model_selection_json, runtime_mode,
              interaction_mode, created_at, updated_at
            ) VALUES (
              ${legacyId}, 'project:neon3-legacy', 'Legacy Gold',
              '{"instanceId":"codex","model":"gpt-5.4"}', 'full-access', 'gold-standard',
              ${ISO_NOW}, ${ISO_NOW}
            )
          `;
          const importedRes = yield* legacyImporter.reconcileShells;
          assert.isAtLeast(importedRes.importedThreadCount, 1);
          const legacyProj = yield* orchestrator.getThreadProjection(legacyId);
          assert.strictEqual(legacyProj.thread.interactionMode, "default");
          const legacyRawEvents = yield* sql<{ readonly n: number }>`
            SELECT count(*) AS n FROM orchestration_events
            WHERE stream_id = ${legacyId} AND payload_json LIKE '%"gold-standard"%'
          `;
          assert.strictEqual(legacyRawEvents[0]!.n, 0);

          // 4c: Raw gold-standard in scheduled_tasks + scheduled_task_webhook_pending + runNow
          const { task: whTask } = yield* schedules.upsert({
            title: TrimmedNonEmptyString.make("Webhook Pending Gold"),
            prompt: TrimmedNonEmptyString.make("Run webhook"),
            enabled: true,
            schedule: { type: "webhook", signature: null },
            projectId,
            threadId: null,
            workspaceStrategy: { type: "root" },
            modelSelection: MODEL,
            runtimeMode: "full-access",
            interactionMode: "default",
            creationSource: "web",
          });
          yield* sql`
            UPDATE scheduled_tasks SET interaction_mode = 'gold-standard'
            WHERE task_id = ${whTask.id}
          `;
          const pendingJson = JSON.stringify({
            ...whTask,
            interactionMode: "gold-standard",
          } satisfies ScheduledTask);
          const escapedPendingJson = pendingJson.replace('"gold-standard"', '"gold\\u002dstandard"');
          const decodedPending = yield* decodePendingTask(pendingJson);
          const decodedEscapedPending = yield* decodePendingTask(escapedPendingJson);
          const runNowRes = yield* schedules.runNow({ id: whTask.id });
          const afterWebhookRaw = yield* sql<{ readonly n: number }>`
            SELECT count(*) AS n FROM orchestration_events
            WHERE payload_json LIKE '%"gold-standard"%'
          `;

          // 4d: Verify ZERO captured analytics contain gold-standard
          const analyticsLeaks = capturedAnalytics.filter((a) =>
            JSON.stringify(a).toLowerCase().includes("gold-standard"),
          );

          console.log(
            `[NEON3_ATTACK_4_E2E] ${JSON.stringify({
              launchedMode: launched.projection.thread.interactionMode,
              legacyMode: legacyProj.thread.interactionMode,
              legacyRawEvents: legacyRawEvents[0]!.n,
              decodedPendingMode: decodedPending.interactionMode,
              decodedEscapedPendingMode: decodedEscapedPending.interactionMode,
              runNowTaskMode: runNowRes.task.interactionMode,
              afterWebhookRawEvents: afterWebhookRaw[0]!.n,
              analyticsLeaks: analyticsLeaks.length,
            })}`,
          );
          assert.strictEqual(decodedPending.interactionMode, "default");
          assert.strictEqual(decodedEscapedPending.interactionMode, "default");
          assert.strictEqual(runNowRes.task.interactionMode, "default");
          assert.strictEqual(afterWebhookRaw[0]!.n, 0);
          assert.deepStrictEqual(analyticsLeaks, []);
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
