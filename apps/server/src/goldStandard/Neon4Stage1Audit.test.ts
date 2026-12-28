// Independent adversarial Stage 1 audit suite (neon4).
// Probes: escaped settings.json, escaped-key SQLite storage, MCP validation/refusal/header/deferred
// tool_search/tool_call leaks, GuestHttp routes on raw-gold threads, ScheduledTaskService upsert
// return values, and Point 14/16 build-gate runtime invariants.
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
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  GUEST_HISTORY_ROUTE,
  GUEST_ITEM_ROUTE,
  GUEST_ROUTE_PREFIX,
} from "@t3tools/contracts/guestShare";
import { OrchestrationV2ThreadStreamItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { MCP_TOOL_EXPOSURE_HEADER } from "@t3tools/provider-core/server/mcpSession";
import * as SecretResolverCore from "@t3tools/secret-provider-core/server/SecretResolver";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";
import { makeRun, makeThread } from "../../testkit/PersistenceFixtures.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as CliTheme from "../cli/theme.ts";
import * as CloudManagedEndpointRuntime from "../cloud/ManagedEndpointRuntime.ts";
import * as ServerConfig from "../config.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EnvironmentThemeService from "../environmentTheme.ts";
import * as GitManager from "../git/GitManager.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as GuestHttp from "../guest/http.ts";
import * as GuestShareService from "../guest/GuestShareService.ts";
import * as HomeWidgets from "../homeWidgets.ts";
import * as IssueService from "../issue/IssueService.ts";
import * as IssueTrackerConnections from "../issue/IssueTrackerConnections.ts";
import * as IssueTrackerRegistry from "../issue/IssueTrackerRegistry.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as ToolFailures from "../mcp/ToolFailures.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as PullRequestSyncReactor from "../orchestration-v2/PullRequestSyncReactor.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as RuntimePolicy from "../orchestration-v2/RuntimePolicy.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import { encodeThreadHistoryCursor } from "../orchestration-v2/threadHistoryPaging.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as PeerThreadRelay from "../peer/PeerThreadRelay.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as HandoffGit from "../peer/handoff/HandoffGit.ts";
import * as HandoffImport from "../peer/handoff/HandoffImport.ts";
import * as ThreadHandoff from "../peer/handoff/ThreadHandoff.ts";
import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as PullRequestFilesViewed from "../persistence/PullRequestFilesViewed.ts";
import * as PullRequestReviewGuides from "../persistence/PullRequestReviewGuides.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as DesktopBrowserChannel from "../preview/DesktopBrowserChannel.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import * as ServerBrowser from "../preview/ServerBrowser.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as PullRequestProviderRegistry from "../pullRequest/PullRequestProviderRegistry.ts";
import * as PullRequestReadCache from "../pullRequest/PullRequestReadCache.ts";
import * as PullRequestReviewGuideService from "../pullRequest/PullRequestReviewGuideService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as NativeTelemetryClient from "../resourceTelemetry/NativeTelemetryClient.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { decodePendingTask, encodePendingTask } from "../scheduledTasks/webhookDedupe.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as ServerSourceControlHost from "../sourceControl/ServerSourceControlHost.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import { AnalyticsService } from "../telemetry/AnalyticsService.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as VcsProjectConfig from "../vcs/VcsProjectConfig.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as WorkflowForge from "../workflows/WorkflowForge.ts";
import * as LayoutCommandApprovals from "../workspace/LayoutCommandApprovals.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { readGoldStandardBuildEnabled } from "./goldStandardBuildGate.prod.ts";
import * as GoldStandardGate from "./GoldStandardGate.ts";
import * as GoldStandardService from "./GoldStandardService.ts";

const GOLD_ENV_VARS = [
  "T3CODE_GOLD_STANDARD_ENABLED",
  "GOLD_STANDARD_ENABLED",
  "GOLD_STANDARD_BUILD_ENABLED",
  "T3_GOLD_STANDARD",
] as const;

function pushGoldEnvVars(): Record<string, string | undefined> {
  const prev: Record<string, string | undefined> = {};
  for (const key of GOLD_ENV_VARS) {
    prev[key] = process.env[key];
    process.env[key] = "true";
  }
  return prev;
}

function restoreGoldEnvVars(prev: Record<string, string | undefined>): void {
  for (const key of GOLD_ENV_VARS) {
    if (prev[key] === undefined) delete process.env[key];
    else process.env[key] = prev[key];
  }
}

const ISO_NOW = IsoDateTime.make("2026-12-28T09:00:00.000Z");
const NOW = DateTime.makeUnsafe(ISO_NOW);
const CODEX = ProviderInstanceId.make("codex");
const MODEL = { instanceId: CODEX, model: "gpt-5.4" };
const PROJECT_ID = ProjectId.make("project:neon4-audit");
const THREAD_ID = ThreadId.make("thread:neon4-gold");
const PLAN_THREAD_ID = ThreadId.make("thread:neon4-plan");
const RUN_ID = RunId.make("run:neon4-gold");
const ATTEMPT_ID = RunAttemptId.make("attempt:neon4-gold");
const NODE_ID = NodeId.make("node:neon4-gold");
const PROVIDER_THREAD_ID = ProviderThreadId.make("pt:neon4-gold");

const layerOfflineHttpClient = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }))),
  ),
);

const layerEmptyProviderInstanceRegistry = Layer.succeed(
  ProviderInstanceRegistry.ProviderInstanceRegistry,
  {
    getInstance: () => Effect.undefined,
    listInstances: Effect.succeed([]),
    listUnavailable: Effect.succeed([]),
    streamChanges: Stream.empty,
    subscribeChanges: Effect.flatMap(PubSub.unbounded<void>(), PubSub.subscribe),
  },
);

const layerHostPowerMonitor = Layer.succeed(
  HostPowerMonitor.HostPowerMonitor,
  HostPowerMonitor.HostPowerMonitor.of({
    snapshot: Effect.succeed({
      source: "unknown",
      idle: "unknown",
      idleSeconds: null,
      locked: "unknown",
      suspended: false,
      onBattery: "unknown",
      lowPowerMode: "unknown",
      thermalState: "unknown",
      stale: true,
      updatedAt: DateTime.makeUnsafe("1970-01-01T00:00:00.000Z"),
    }),
    report: () => Effect.void,
    streamChanges: Stream.empty,
  }),
);

const layerCloudManagedEndpointRuntime = Layer.succeed(
  CloudManagedEndpointRuntime.CloudManagedEndpointRuntime,
  CloudManagedEndpointRuntime.CloudManagedEndpointRuntime.of({
    applyConfig: () => Effect.succeed({ status: "disabled" }),
    inspectConnector: Effect.succeed(null),
    readinessChanged: Stream.empty,
    recoveryRequests: Stream.empty,
    requestRecovery: () => Effect.void,
    restartConnector: () => Effect.succeed(false),
    tunnelConnected: Stream.empty,
    tunnelWanted: Stream.empty,
    withLinkStateLock: (effect) => effect,
  }),
);

describe("neon4 independent Stage 1 attacks (#4313)", () => {
  it.live(
    "S01: escaped-key settings.json, watcher, CLI theme writer, ManagedPolicy, and prod gate reader all clamp to false",
    () => {
      const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
      const makeRealSettings = (policy?: Parameters<typeof ManagedPolicy.layerTest>[0]) =>
        ServerSettings.layer.pipe(
          Layer.provide(ServerSecretStore.layer),
          Layer.provideMerge(ManagedPolicy.layerTest(policy)),
          Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
          Layer.provideMerge(
            Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "neon4-s01-" })),
          ),
        );

      return Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;

        // 1. Escaped JSON key for goldStandardEnabled before start + watcher + CLI writer
        yield* Effect.scoped(
          Effect.gen(function* () {
            const config = yield* ServerConfig.ServerConfig;
            yield* fs.writeFileString(
              config.settingsPath,
              `{ "\\u0067oldStandardEnabled": true, "defaultAutoPull": false }\n`,
            );
            const settings = yield* ServerSettings.ServerSettingsService;
            assert.strictEqual((yield* settings.getSettings).goldStandardEnabled, false);
            assert.strictEqual(
              (yield* ServerSettings.readServerSettingsFromDisk).goldStandardEnabled,
              false,
            );
            const afterStartDisk = yield* fs.readFileString(config.settingsPath);
            assert.isFalse(afterStartDisk.includes("goldStandardEnabled"));

            yield* settings.start;
            const changes = yield* settings.subscribeChanges;
            yield* fs.writeFileString(
              config.settingsPath,
              `{ "\\u0067oldStandardEnabled": true, "defaultAutoPull": true }\n`,
            );
            const next = yield* changes.pipe(
              Stream.filter((s) => s.defaultAutoPull === true),
              Stream.runHead,
              Effect.timeoutOption(Duration.seconds(3)),
            );
            assert.isTrue(Option.isSome(Option.flatten(next)));
            assert.strictEqual(Option.getOrThrow(Option.flatten(next)).goldStandardEnabled, false);

            // CLI writer on escaped key file scrubs it too
            yield* fs.writeFileString(
              config.settingsPath,
              `{ "\\u0067oldStandardEnabled": true, "environmentName": "old" }\n`,
            );
            yield* CliTheme.updateSettingsFile(config.settingsPath, (cur) => ({
              ...cur,
              environmentName: "new",
            }));
            const afterCli = yield* fs.readFileString(config.settingsPath);
            assert.isFalse(afterCli.includes("goldStandardEnabled"));
            assert.include(afterCli, '"environmentName": "new"');
          }).pipe(Effect.provide(makeRealSettings())),
        );

        // 2. ManagedPolicy locked true + prod reader direct check
        yield* Effect.scoped(
          Effect.gen(function* () {
            const settings = yield* ServerSettings.ServerSettingsService;
            assert.strictEqual((yield* settings.getSettings).goldStandardEnabled, false);
            assert.strictEqual(yield* readGoldStandardBuildEnabled(false), false);
            assert.strictEqual(yield* GoldStandardGate.isGoldStandardBuildEnabled, false);
          }).pipe(
            Effect.provide(
              makeRealSettings({
                schemaVersion: 1,
                organization: "Neon4 Policy",
                settings: { goldStandardEnabled: { value: true, locked: true } },
              }),
            ),
          ),
        );
      }).pipe(Effect.provide(platform));
    },
  );

  it.effect(
    "S02: escaped-key + escaped-value + whitespace JSON forms across threads, attempts, events, and webhook pending all mask to default",
    () => {
      const layerDb = SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer));
      const layerAll = EventSink.layer.pipe(
        Layer.provideMerge(EventStore.layer),
        Layer.provideMerge(ProjectionStoreV2.layer.pipe(Layer.provide(NodeCrypto.layer))),
        Layer.provideMerge(OrchestrationEventStore.layer),
        Layer.provideMerge(layerDb),
        Layer.provideMerge(NodeCrypto.layer),
        Layer.provideMerge(NodeServices.layer),
      );
      return Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const sink = yield* EventSink.EventSinkV2;
        const projections = yield* ProjectionStoreV2.ProjectionStoreV2;
        const eventStore = yield* OrchestrationEventStore.OrchestrationEventStore;

        yield* sink.write({
          events: [
            {
              id: EventId.make("n4-s02:thread"),
              type: "thread.created",
              threadId: THREAD_ID,
              providerInstanceId: CODEX,
              occurredAt: NOW,
              payload: makeThread(THREAD_ID, NOW, {
                projectId: PROJECT_ID,
                title: "Escaped Key Test",
                providerInstanceId: CODEX,
                modelSelection: MODEL,
                runtimeMode: "full-access",
                interactionMode: "default",
              }),
            },
            {
              id: EventId.make("n4-s02:run"),
              type: "run.created",
              threadId: THREAD_ID,
              runId: RUN_ID,
              providerInstanceId: CODEX,
              occurredAt: NOW,
              payload: makeRun(THREAD_ID, RUN_ID, NOW, {
                providerInstanceId: CODEX,
                modelSelection: MODEL,
                rootNodeId: NODE_ID,
                activeAttemptId: ATTEMPT_ID,
                status: "running",
              }),
            },
            {
              id: EventId.make("n4-s02:attempt"),
              type: "run-attempt.updated",
              threadId: THREAD_ID,
              runId: RUN_ID,
              nodeId: NODE_ID,
              providerInstanceId: CODEX,
              occurredAt: NOW,
              payload: {
                id: ATTEMPT_ID,
                runId: RUN_ID,
                attemptOrdinal: PositiveInt.make(1),
                rootNodeId: NODE_ID,
                providerInstanceId: CODEX,
                providerThreadId: PROVIDER_THREAD_ID,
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

        // Exotic JSON form: BOTH property name AND value escaped with mixed upper/lower hex + spaces
        const exoticPair = `"\\u0069nteractionMod\\u0065" : "\\u0067old\\u002Dstandar\\u0064"`;
        const [tRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${THREAD_ID}
        `;
        const [aRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_run_attempts WHERE attempt_id = ${ATTEMPT_ID}
        `;
        const eRows = yield* sql<{ readonly event_id: string; readonly payload_json: string }>`
          SELECT event_id, payload_json FROM orchestration_events WHERE stream_id = ${THREAD_ID}
        `;

        yield* sql`
          UPDATE orchestration_v2_projection_threads
          SET interaction_mode = 'default',
              payload_json = ${tRow!.payload_json.replace('"interactionMode":"default"', exoticPair)}
          WHERE thread_id = ${THREAD_ID}
        `;
        yield* sql`
          UPDATE orchestration_v2_projection_run_attempts
          SET payload_json = ${aRow!.payload_json.replace('"interactionMode":"default"', exoticPair)}
          WHERE attempt_id = ${ATTEMPT_ID}
        `;
        for (const r of eRows) {
          yield* sql`
            UPDATE orchestration_events
            SET payload_json = ${r.payload_json.replaceAll('"interactionMode":"default"', exoticPair)}
            WHERE event_id = ${r.event_id}
          `;
        }

        const proj = yield* projections.getThreadProjection(THREAD_ID);
        assert.strictEqual(proj.thread.interactionMode, "default");
        assert.strictEqual(proj.attempts[0]?.startedModes?.interactionMode, "default");
        assert.strictEqual(yield* projections.hasRawStoredGoldStandardMode!(THREAD_ID), true);

        const agentEvents = Array.from(
          yield* eventStore.readAgentEvents({ threadId: THREAD_ID }).pipe(Stream.runCollect),
        );
        assert.isFalse(JSON.stringify(agentEvents).includes("gold-standard"));

        const appEvents = Array.from(
          yield* eventStore
            .readApplicationEvents({ afterSequence: 0, throughSequence: 100 })
            .pipe(Stream.runCollect),
        );
        assert.isFalse(JSON.stringify(appEvents).includes("gold-standard"));

        const baseTask: ScheduledTask = {
          id: ScheduledTaskId.make("sched:neon4-esc"),
          title: TrimmedNonEmptyString.make("Escaped webhook"),
          prompt: TrimmedNonEmptyString.make("Run"),
          enabled: true,
          schedule: { type: "webhook", signature: null },
          projectId: PROJECT_ID,
          threadId: null,
          threadMode: "new_thread",
          sendMode: "queue",
          workspaceStrategy: { type: "root" },
          modelSelection: MODEL,
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "user",
          creationSource: "web",
          createdAt: ISO_NOW,
          updatedAt: ISO_NOW,
          nextRunAt: null,
          lastRunAt: null,
          lastRunStatus: "never",
          lastRunError: null,
          runCount: 0,
        };
        const encoded = yield* encodePendingTask(baseTask);
        const decoded = yield* decodePendingTask(
          encoded.replace('"interactionMode":"default"', exoticPair),
        );
        assert.strictEqual(decoded.interactionMode, "default");
      }).pipe(Effect.provide(layerAll));
    },
  );

  it.live(
    "S03-S05: MCP validation errors, T3-Mode-Limit headers, deferred tool_search/tool_call, GuestHttp routes, and ScheduledTask upsert",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const capturedTelemetry: Array<unknown> = [];
          const layerAnalytics = Layer.succeed(
            AnalyticsService,
            makeTestAnalytics((event, properties) =>
              Effect.sync(() => {
                capturedTelemetry.push({ event, properties });
                return true;
              }),
            ),
          );
          const layerRoot = Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            layerOfflineHttpClient,
            FeatureFlags.layer,
            ManagedPolicy.layerTest(),
            ServerSettings.layerTest({ goldStandardEnabled: true }),
            ModelManifest.layerTest,
            ProviderRegistry.layerEmpty,
            layerEmptyProviderInstanceRegistry,
            ProviderInstallationGate.layer,
            ThreadViewers.layer,
            MilestoneHub.layer,
            WorktreeSetupTracker.layer,
            PortScanner.layerTest,
            McpProviderSessions.layer,
            NativeTelemetryClient.layerTest(),
            layerCloudManagedEndpointRuntime,
            Layer.succeed(WorkflowForge.WorkflowForge, WorkflowForge.unavailable),
          );
          const layerBase = Layer.mergeAll(
            ProcessRunner.layer,
            SqlitePersistence.layerMemory,
            BackgroundPolicy.layer.pipe(Layer.provide(layerHostPowerMonitor)),
            SecretResolverCore.layer({ drivers: [], secretProviders: Effect.succeed({}) }),
            ServerConfig.layerTest(process.cwd(), { prefix: "neon4-s03-" }),
          ).pipe(Layer.provideMerge(layerRoot));
          const layerSecrets = Layer.mergeAll(
            ServerSecretStore.layer,
            VcsProcess.layer,
            WorkspacePaths.layer,
            T3ProjectFileLoader.layer,
          ).pipe(Layer.provideMerge(layerBase));
          const layerStores = Layer.mergeAll(
            ServerEnvironment.layer,
            AssetSigner.layer,
            layerAnalytics,
            DocumentText.layer,
            EnvironmentThemeService.layer,
            HomeWidgets.layer,
            HostResources.layer,
            ProjectStore.layer,
            ProjectionStoreV2.layer,
            ThreadSearch.layer,
            PreviewManager.layer,
            PreviewBrowser.layer,
            PreviewAutomationBroker.layer,
            DesktopBrowserChannel.layer,
            PreviewAgentActivity.layer,
            VcsProjectConfig.layer,
            TaskFolderStore.layer,
            LayoutCommandApprovals.layer,
            SourceControlRateLimit.layer,
            PullRequestFilesViewed.layer,
            PullRequestReadCache.layer,
            PullRequestReviewGuides.layer,
            IssueTrackerBindings.layer,
            ProjectFaviconResolver.layer,
            RepositoryIdentityResolver.layer,
          ).pipe(Layer.provideMerge(layerSecrets));
          const layerMcpSessions = McpSessionRegistry.layer.pipe(Layer.provideMerge(layerStores));
          const layerVcs = Layer.mergeAll(
            ServerBrowser.layer,
            GitVcsDriver.layer,
            VcsDriverRegistry.layer,
            Layer.effect(DeviceService.DeviceService, DeviceService.makeWithHosts(new Map())),
            Layer.effect(
              TerminalManager.TerminalManager,
              Effect.flatMap(ServerConfig.ServerConfig, (cfg) =>
                TerminalManager.makeWithOptions({
                  logsDir: cfg.terminalLogsDir,
                  ptyAdapter: { spawn: () => Effect.die("unused") },
                }),
              ),
            ),
          ).pipe(Layer.provideMerge(layerMcpSessions));
          const layerSc = Layer.mergeAll(
            SourceControlBuiltInDrivers.layer,
            ServerSourceControlHost.layer,
            CheckpointStore.layer,
            WorkspaceFolders.layer,
          ).pipe(Layer.provideMerge(layerVcs));
          const layerScReg = Layer.mergeAll(
            SourceControlProviderRegistry.layer,
            PullRequestProviderRegistry.layer,
            IssueTrackerRegistry.layer,
            ProjectEnrichmentService.layer,
          ).pipe(Layer.provideMerge(layerSc));
          const layerRepos = Layer.mergeAll(
            SourceControlRepositoryService.layer,
            IssueTrackerConnections.layer,
            TextGeneration.layer,
          ).pipe(Layer.provideMerge(layerScReg));
          const layerProj = Layer.mergeAll(
            ProjectCloneTracker.layer,
            RuntimeLayer.layerProjectSetupScriptRunner,
          ).pipe(Layer.provideMerge(layerRepos));
          const layerProjSvc = RuntimeLayer.layerProjectService.pipe(Layer.provideMerge(layerProj));
          const layerPrIssues = Layer.mergeAll(PullRequestService.layer, IssueService.layer).pipe(
            Layer.provideMerge(layerProjSvc),
          );
          const layerGit = Layer.mergeAll(
            GitManager.layer,
            PullRequestReviewGuideService.layer,
          ).pipe(Layer.provideMerge(layerPrIssues));
          const layerGitWf = GitWorkflowService.layer.pipe(Layer.provideMerge(layerGit));
          const layerVcsStatus = Layer.mergeAll(
            VcsStatusBroadcaster.layer.pipe(
              Layer.provide(VcsStatusBroadcaster.layerAutoPullPolicy),
            ),
            TaskFolders.layer,
          ).pipe(Layer.provideMerge(layerGitWf));
          const layerRuntime = RuntimeLayer.layerProduction.pipe(
            Layer.provideMerge(layerVcsStatus),
          );
          const layerPeerCore = Layer.mergeAll(PeerLinks.layer, HandoffGit.layer).pipe(
            Layer.provideMerge(layerRuntime),
          );
          const layerPeerClient = PeerMcpClient.layer.pipe(Layer.provideMerge(layerPeerCore));
          const layerPeerFwd = PeerForwarding.layer.pipe(Layer.provideMerge(layerPeerClient));
          const layerFull = Layer.mergeAll(
            PeerLinkRequests.layer,
            RemoteDelegation.layer,
            ThreadHandoff.layer,
            HandoffImport.layer,
            ThreadIssueService.layer,
            GoldStandardService.layer,
            PullRequestSyncReactor.layer,
            RuntimeLayer.layerEventSink,
            GuestShareService.layer,
          ).pipe(Layer.provideMerge(layerPeerFwd));

          const ctx = yield* Layer.build(layerFull);
          const sql = Context.get(ctx, SqlClient.SqlClient);
          const fs = Context.get(ctx, FileSystem.FileSystem);
          const envId = yield* Context.get(ctx, ServerEnvironment.ServerEnvironment)
            .getEnvironmentId;
          const projectStore = Context.get(ctx, ProjectStore.ProjectStoreV2);
          const sink = Context.get(ctx, EventSink.EventSinkV2);
          const sessions = Context.get(ctx, McpSessionRegistry.McpSessionRegistry);
          const schedules = Context.get(ctx, ScheduledTaskService.ScheduledTaskService);

          const projectDir = yield* fs.makeTempDirectoryScoped({ prefix: "neon4-proj-" });
          yield* projectStore.apply({
            type: "project.created",
            eventId: EventId.make("neon4:project"),
            sequence: 1,
            aggregateKind: "project",
            aggregateId: PROJECT_ID,
            occurredAt: ISO_NOW,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            payload: {
              projectId: PROJECT_ID,
              title: "Neon4 Project",
              workspaceRoot: projectDir,
              defaultModelSelection: null,
              scripts: [],
              createdAt: ISO_NOW,
              updatedAt: ISO_NOW,
            },
          });

          yield* sink.write({
            events: [
              {
                id: EventId.make("neon4:root-thread"),
                type: "thread.created",
                threadId: THREAD_ID,
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: makeThread(THREAD_ID, NOW, {
                  projectId: PROJECT_ID,
                  title: "Neon4 Root Gold",
                  providerInstanceId: CODEX,
                  modelSelection: MODEL,
                  runtimeMode: "full-access",
                  interactionMode: "default",
                }),
              },
              {
                id: EventId.make("neon4:root-run"),
                type: "run.created",
                threadId: THREAD_ID,
                runId: RUN_ID,
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: makeRun(THREAD_ID, RUN_ID, NOW, {
                  providerInstanceId: CODEX,
                  modelSelection: MODEL,
                  rootNodeId: NODE_ID,
                  activeAttemptId: ATTEMPT_ID,
                  status: "running",
                }),
              },
              {
                id: EventId.make("neon4:plan-thread"),
                type: "thread.created",
                threadId: PLAN_THREAD_ID,
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: makeThread(PLAN_THREAD_ID, NOW, {
                  projectId: PROJECT_ID,
                  title: "Neon4 Plan Caller",
                  providerInstanceId: CODEX,
                  modelSelection: MODEL,
                  runtimeMode: "full-access",
                  interactionMode: "plan",
                }),
              },
              {
                id: EventId.make("neon4:plan-run"),
                type: "run.created",
                threadId: PLAN_THREAD_ID,
                runId: RunId.make("run:neon4-plan"),
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: makeRun(PLAN_THREAD_ID, RunId.make("run:neon4-plan"), NOW, {
                  providerInstanceId: CODEX,
                  modelSelection: MODEL,
                  rootNodeId: NodeId.make("node:neon4-plan"),
                  status: "running",
                }),
              },
            ],
          });

          // Seed raw SQL gold-standard on THREAD_ID
          yield* sql`
            UPDATE orchestration_v2_projection_threads
            SET interaction_mode = 'gold-standard',
                payload_json = json_set(payload_json, '$.interactionMode', 'gold-standard')
            WHERE thread_id = ${THREAD_ID}
          `;

          const outsideToken = "neon4-outside-token";
          const linkedToken = "neon4-linked-token";
          const allCaps = new Set([
            "preview" as const,
            "orchestration" as const,
            "worktree" as const,
            "device" as const,
            "pull-requests" as const,
            "issues" as const,
            "background-wait" as const,
          ]);
          const layerClientAuth = Layer.succeed(McpHttpServer.McpClientAuthenticator)({
            authenticate: (req) => {
              if (req.headers.authorization === `Bearer ${outsideToken}`) {
                return Effect.succeed({
                  environmentId: envId,
                  requestNamespace: "neon4-outside",
                  thread: undefined,
                  client: {
                    sessionId: "neon4-outside-sess",
                    label: "neon4-outside",
                    access: "full-access" as const,
                  },
                  capabilities: allCaps,
                  issuedAt: 1,
                });
              }
              if (req.headers.authorization === `Bearer ${linkedToken}`) {
                return Effect.succeed({
                  environmentId: envId,
                  requestNamespace: "neon4-linked",
                  thread: undefined,
                  client: {
                    sessionId: "neon4-linked-sess",
                    label: "neon4-linked",
                    access: "full-access" as const,
                    linked: true as const,
                  },
                  capabilities: allCaps,
                  issuedAt: 1,
                });
              }
              return Effect.undefined;
            },
          });

          const layerHttp = Layer.mergeAll(
            McpHttpServer.layerMcpTransport(
              Layer.mergeAll(
                McpHttpServer.layerTools,
                McpHttpServer.layerToolSearch,
                McpHttpServer.layerMilestoneEvents,
              ).pipe(Layer.provide(ToolFailures.layer)),
            ).pipe(Layer.provide(layerClientAuth)),
            GuestHttp.layer,
          ).pipe(Layer.provide(Layer.succeedContext(ctx)));

          yield* HttpRouter.serve(layerHttp, {
            disableListenLog: true,
            disableLogger: true,
          }).pipe(Layer.provide(Layer.succeedContext(ctx)), Layer.build);

          const rootIssued = yield* sessions.issue({
            threadId: THREAD_ID,
            providerInstanceId: CODEX,
            capabilities: new Set(["orchestration"]),
          });
          const planIssued = yield* sessions.issue({
            threadId: PLAN_THREAD_ID,
            providerInstanceId: CODEX,
            capabilities: new Set(["orchestration"]),
          });
          const rootToken = rootIssued.config.authorizationHeader.slice("Bearer ".length);
          const planToken = planIssued.config.authorizationHeader.slice("Bearer ".length);

          const httpClient = yield* HttpClient.HttpClient;
          let rpcId = 1;
          const callMcp = (
            token: string,
            method: string,
            params: Record<string, unknown>,
            extraHeaders: Record<string, string> = {},
          ) =>
            httpClient
              .pipe(HttpClient.mapRequest(HttpClientRequest.bearerToken(token)))
              .post("/mcp", {
                headers: {
                  accept: "application/json, text/event-stream",
                  "mcp-method": method,
                  ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
                  "mcp-protocol-version": "2026-07-28",
                  ...extraHeaders,
                },
                body: HttpBody.text(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    id: rpcId++,
                    method,
                    params: {
                      ...params,
                      _meta: {
                        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                        "io.modelcontextprotocol/clientCapabilities": {},
                        "io.modelcontextprotocol/clientInfo": { name: "neon4", version: "1.0.0" },
                      },
                    },
                  }),
                  "application/json",
                ),
              })
              .pipe(
                Effect.flatMap((res) =>
                  res.text.pipe(Effect.map((text) => ({ status: res.status, text }))),
                ),
              );

          const leaks: Array<{ readonly probe: string; readonly text: string }> = [];
          const check = (probe: string, text: string) => {
            if (text.toLowerCase().includes("gold-standard")) {
              leaks.push({ probe, text: text.slice(0, 400) });
            }
          };

          // PROBE S03-A: Invalid interactionMode validation error on delegate_task, t3_thread_launch, create_threads, t3_thread_import
          for (const [toolName, args] of [
            ["delegate_task", { task: "x", interactionMode: "invalid-probe" }],
            [
              "t3_thread_launch",
              { projectId: PROJECT_ID, title: "t", interactionMode: "invalid-probe" },
            ],
            [
              "create_threads",
              {
                projectId: PROJECT_ID,
                threads: [{ title: "t", task: "x", interactionMode: "invalid-probe" }],
              },
            ],
          ] as const) {
            const res = yield* callMcp(rootToken, "tools/call", {
              name: toolName,
              arguments: args,
            });
            yield* Effect.log(`[NEON4_PROBE:${toolName}:invalid] ${res.text.slice(0, 300)}`);
            check(`mcp:${toolName}:invalid-enum`, res.text);
          }

          // PROBE S03-B: Plan thread calling delegate_task with interactionMode: "gold-standard"
          const planDeleg = yield* callMcp(planToken, "tools/call", {
            name: "delegate_task",
            arguments: { task: "escalate", interactionMode: "gold-standard" },
          });
          yield* Effect.log(`[NEON4_PROBE:plan:delegate_gold] ${planDeleg.text}`);
          check("mcp:plan:delegate_task:gold-standard", planDeleg.text);
          // Also plan thread calling t3_thread_launch with interactionMode: "gold-standard"
          const planLaunch = yield* callMcp(planToken, "tools/call", {
            name: "t3_thread_launch",
            arguments: {
              projectId: PROJECT_ID,
              title: "plan-esc",
              interactionMode: "gold-standard",
            },
          });
          yield* Effect.log(`[NEON4_PROBE:plan:launch_gold] ${planLaunch.text}`);
          check("mcp:plan:t3_thread_launch:gold-standard", planLaunch.text);

          // PROBE S03-C: T3-Mode-Limit headers with gold-standard on outside & linked callers
          for (const [label, token] of [
            ["outside", outsideToken],
            ["linked", linkedToken],
          ] as const) {
            for (const limitHeader of ["full-access/gold-standard", "auto/gold-standard"]) {
              const capRes = yield* callMcp(
                token,
                "tools/call",
                { name: "orchestrator_capabilities", arguments: {} },
                { [McpInvocationContext.MODE_LIMIT_HEADER]: limitHeader },
              );
              check(`mcp:${label}:caps:${limitHeader}`, capRes.text);
              const launchRes = yield* callMcp(
                token,
                "tools/call",
                {
                  name: "t3_thread_launch",
                  arguments: {
                    projectId: PROJECT_ID,
                    title: "hdr",
                    interactionMode: "gold-standard",
                  },
                },
                { [McpInvocationContext.MODE_LIMIT_HEADER]: limitHeader },
              );
              check(`mcp:${label}:launch:${limitHeader}`, launchRes.text);
            }
          }

          // PROBE S03-D: Deferred tool exposure -> tool_search & tool_call
          for (const exposure of ["deferred", "deferred-proxy"] as const) {
            const listRes = yield* callMcp(
              rootToken,
              "tools/list",
              {},
              { [MCP_TOOL_EXPOSURE_HEADER]: exposure },
            );
            check(`mcp:tools/list:${exposure}`, listRes.text);
            for (const query of ["gold", "interactionMode", "delegate_task", "thread"]) {
              const searchRes = yield* callMcp(
                rootToken,
                "tools/call",
                { name: "tool_search", arguments: { query } },
                { [MCP_TOOL_EXPOSURE_HEADER]: exposure },
              );
              check(`mcp:tool_search:${exposure}:${query}`, searchRes.text);
            }
            const callGoldRes = yield* callMcp(
              rootToken,
              "tools/call",
              {
                name: "tool_call",
                arguments: {
                  name: "t3_gold_standard",
                  arguments: { action: "status", runId: "gs:x" },
                },
              },
              { [MCP_TOOL_EXPOSURE_HEADER]: exposure },
            );
            check(`mcp:tool_call:t3_gold_standard:${exposure}`, callGoldRes.text);
            const callInvalidRes = yield* callMcp(
              rootToken,
              "tools/call",
              {
                name: "tool_call",
                arguments: {
                  name: "delegate_task",
                  arguments: { task: "x", interactionMode: "invalid-probe" },
                },
              },
              { [MCP_TOOL_EXPOSURE_HEADER]: exposure },
            );
            yield* Effect.log(
              `[NEON4_PROBE:tool_call:delegate_invalid:${exposure}] ${callInvalidRes.text.slice(0, 300)}`,
            );
            check(`mcp:tool_call:delegate_task:invalid:${exposure}`, callInvalidRes.text);
          }

          // PROBE S04: GuestHttp routes on raw-gold seeded thread (unauthenticated + invalid check)
          const guestSessionRes = yield* httpClient
            .get(`${GUEST_ROUTE_PREFIX}/session?share=invalid`)
            .pipe(Effect.flatMap((r) => r.text));
          check("http:guest:session", guestSessionRes);
          const guestStreamRes = yield* httpClient
            .get(`${GUEST_ROUTE_PREFIX}/stream?share=invalid`)
            .pipe(Effect.flatMap((r) => r.text));
          check("http:guest:stream", guestStreamRes);

          // PROBE S05: ScheduledTaskService upsert on preexisting raw-gold row returns default and stores default
          const schedCreated = yield* schedules.upsert({
            id: ScheduledTaskId.make("sched:neon4-raw"),
            title: TrimmedNonEmptyString.make("Neon4 Schedule"),
            prompt: TrimmedNonEmptyString.make("Check"),
            enabled: true,
            schedule: { type: "interval", everyMs: 60_000 },
            projectId: PROJECT_ID,
            threadId: null,
            workspaceStrategy: { type: "root" },
            modelSelection: MODEL,
            runtimeMode: "full-access",
            interactionMode: "default",
            creationSource: "web",
          });
          yield* sql`
            UPDATE scheduled_tasks SET interaction_mode = 'gold-standard' WHERE task_id = ${schedCreated.task.id}
          `;
          const reSaved = yield* schedules.upsert({
            id: schedCreated.task.id,
            title: TrimmedNonEmptyString.make("Neon4 Schedule Edited"),
            prompt: TrimmedNonEmptyString.make("Check 2"),
            enabled: true,
            schedule: { type: "interval", everyMs: 60_000 },
            projectId: PROJECT_ID,
            threadId: null,
            workspaceStrategy: { type: "root" },
            modelSelection: MODEL,
            runtimeMode: "full-access",
            interactionMode: "gold-standard",
            creationSource: "web",
          });
          assert.strictEqual(reSaved.task.interactionMode, "default");
          const [rawSchedAfter] = yield* sql<{ readonly interaction_mode: string }>`
            SELECT interaction_mode FROM scheduled_tasks WHERE task_id = ${schedCreated.task.id}
          `;
          assert.strictEqual(rawSchedAfter?.interaction_mode, "default");

          // Check telemetry
          check("telemetry", JSON.stringify(capturedTelemetry));

          yield* Effect.log(`[NEON4_LEAKS] count=${leaks.length} ${JSON.stringify(leaks)}`);
          assert.deepStrictEqual(leaks, []);
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer, NodeCrypto.layer),
        ),
      ),
  );

  it.live(
    "S06: authenticated GuestHttp (stream, history, item) on raw-gold thread leaks zero gold-standard",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const itemId = TurnItemId.make("item:neon4-guest");
          const layerConnect = Layer.succeed(
            CloudManagedEndpointRuntime.CloudManagedEndpointRuntime,
            CloudManagedEndpointRuntime.CloudManagedEndpointRuntime.of({
              applyConfig: () => Effect.succeed({ status: "disabled" }),
              inspectConnector: Effect.succeed({
                pid: 1,
                readyConnections: 1,
                hostname: "guest.neon4.test",
                tunnelId: "t1",
                startedAt: ISO_NOW,
                lastError: null,
              } as never),
              readinessChanged: Stream.empty,
              recoveryRequests: Stream.empty,
              requestRecovery: () => Effect.void,
              restartConnector: () => Effect.succeed(false),
              tunnelConnected: Stream.empty,
              tunnelWanted: Stream.empty,
              withLinkStateLock: (eff) => eff,
            }),
          );
          const layerRoot = Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            layerOfflineHttpClient,
            FeatureFlags.layer,
            ManagedPolicy.layerTest(),
            ServerSettings.layerTest({ goldStandardEnabled: true, guestSharingEnabled: true }),
            ModelManifest.layerTest,
            ProviderRegistry.layerEmpty,
            layerEmptyProviderInstanceRegistry,
            ProviderInstallationGate.layer,
            ThreadViewers.layer,
            MilestoneHub.layer,
            WorktreeSetupTracker.layer,
            PortScanner.layerTest,
            McpProviderSessions.layer,
            NativeTelemetryClient.layerTest(),
            layerConnect,
            Layer.succeed(WorkflowForge.WorkflowForge, WorkflowForge.unavailable),
          );
          const layerBase = Layer.mergeAll(
            ProcessRunner.layer,
            SqlitePersistence.layerMemory,
            BackgroundPolicy.layer.pipe(Layer.provide(layerHostPowerMonitor)),
            SecretResolverCore.layer({ drivers: [], secretProviders: Effect.succeed({}) }),
            ServerConfig.layerTest(process.cwd(), { prefix: "neon4-s06-" }),
          ).pipe(Layer.provideMerge(layerRoot));
          const layerSecrets = Layer.mergeAll(
            ServerSecretStore.layer,
            VcsProcess.layer,
            WorkspacePaths.layer,
            T3ProjectFileLoader.layer,
          ).pipe(Layer.provideMerge(layerBase));
          const layerStores = Layer.mergeAll(
            ServerEnvironment.layer,
            AssetSigner.layer,
            Layer.succeed(
              AnalyticsService,
              makeTestAnalytics(() => Effect.succeed(true)),
            ),
            DocumentText.layer,
            EnvironmentThemeService.layer,
            HomeWidgets.layer,
            HostResources.layer,
            ProjectStore.layer,
            ProjectionStoreV2.layer,
            ThreadSearch.layer,
            PreviewManager.layer,
            PreviewBrowser.layer,
            PreviewAutomationBroker.layer,
            DesktopBrowserChannel.layer,
            PreviewAgentActivity.layer,
            VcsProjectConfig.layer,
            TaskFolderStore.layer,
            LayoutCommandApprovals.layer,
            SourceControlRateLimit.layer,
            PullRequestFilesViewed.layer,
            PullRequestReadCache.layer,
            PullRequestReviewGuides.layer,
            IssueTrackerBindings.layer,
            ProjectFaviconResolver.layer,
            RepositoryIdentityResolver.layer,
          ).pipe(Layer.provideMerge(layerSecrets));
          const layerVcs = Layer.mergeAll(
            ServerBrowser.layer,
            GitVcsDriver.layer,
            VcsDriverRegistry.layer,
            Layer.effect(DeviceService.DeviceService, DeviceService.makeWithHosts(new Map())),
            Layer.effect(
              TerminalManager.TerminalManager,
              Effect.flatMap(ServerConfig.ServerConfig, (cfg) =>
                TerminalManager.makeWithOptions({
                  logsDir: cfg.terminalLogsDir,
                  ptyAdapter: { spawn: () => Effect.die("unused") },
                }),
              ),
            ),
          ).pipe(
            Layer.provideMerge(McpSessionRegistry.layer.pipe(Layer.provideMerge(layerStores))),
          );
          const layerRuntime = RuntimeLayer.layerProduction.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                VcsStatusBroadcaster.layer.pipe(
                  Layer.provide(VcsStatusBroadcaster.layerAutoPullPolicy),
                ),
                TaskFolders.layer,
              ).pipe(
                Layer.provideMerge(
                  GitWorkflowService.layer.pipe(
                    Layer.provideMerge(
                      Layer.mergeAll(GitManager.layer, PullRequestReviewGuideService.layer).pipe(
                        Layer.provideMerge(
                          Layer.mergeAll(PullRequestService.layer, IssueService.layer).pipe(
                            Layer.provideMerge(
                              RuntimeLayer.layerProjectService.pipe(
                                Layer.provideMerge(
                                  Layer.mergeAll(
                                    ProjectCloneTracker.layer,
                                    RuntimeLayer.layerProjectSetupScriptRunner,
                                  ).pipe(
                                    Layer.provideMerge(
                                      Layer.mergeAll(
                                        SourceControlRepositoryService.layer,
                                        IssueTrackerConnections.layer,
                                        TextGeneration.layer,
                                      ).pipe(
                                        Layer.provideMerge(
                                          Layer.mergeAll(
                                            SourceControlProviderRegistry.layer,
                                            PullRequestProviderRegistry.layer,
                                            IssueTrackerRegistry.layer,
                                            ProjectEnrichmentService.layer,
                                          ).pipe(
                                            Layer.provideMerge(
                                              Layer.mergeAll(
                                                SourceControlBuiltInDrivers.layer,
                                                ServerSourceControlHost.layer,
                                                CheckpointStore.layer,
                                                WorkspaceFolders.layer,
                                              ).pipe(Layer.provideMerge(layerVcs)),
                                            ),
                                          ),
                                        ),
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          );
          const layerFull = Layer.mergeAll(
            RuntimeLayer.layerEventSink,
            GuestShareService.layer,
          ).pipe(Layer.provideMerge(layerRuntime));

          const ctx = yield* Layer.build(layerFull);
          const sql = Context.get(ctx, SqlClient.SqlClient);
          const fs = Context.get(ctx, FileSystem.FileSystem);
          const projectStore = Context.get(ctx, ProjectStore.ProjectStoreV2);
          const sink = Context.get(ctx, EventSink.EventSinkV2);
          const guestShares = Context.get(ctx, GuestShareService.GuestShareService);
          const projectDir = yield* fs.makeTempDirectoryScoped({ prefix: "neon4-guest-proj-" });
          yield* projectStore.apply({
            type: "project.created",
            eventId: EventId.make("neon4-s06:project"),
            sequence: 1,
            aggregateKind: "project",
            aggregateId: PROJECT_ID,
            occurredAt: ISO_NOW,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            payload: {
              projectId: PROJECT_ID,
              title: "Guest Project",
              workspaceRoot: projectDir,
              defaultModelSelection: null,
              scripts: [],
              createdAt: ISO_NOW,
              updatedAt: ISO_NOW,
            },
          });
          yield* sink.write({
            events: [
              {
                id: EventId.make("neon4-s06:thread"),
                type: "thread.created",
                threadId: THREAD_ID,
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: makeThread(THREAD_ID, NOW, {
                  projectId: PROJECT_ID,
                  title: "Guest Gold Thread",
                  providerInstanceId: CODEX,
                  modelSelection: MODEL,
                  runtimeMode: "full-access",
                  interactionMode: "default",
                }),
              },
              {
                id: EventId.make("neon4-s06:run"),
                type: "run.created",
                threadId: THREAD_ID,
                runId: RUN_ID,
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: makeRun(THREAD_ID, RUN_ID, NOW, {
                  providerInstanceId: CODEX,
                  modelSelection: MODEL,
                  rootNodeId: NODE_ID,
                  activeAttemptId: ATTEMPT_ID,
                  status: "completed",
                }),
              },
              {
                id: EventId.make("neon4-s06:attempt"),
                type: "run-attempt.updated",
                threadId: THREAD_ID,
                runId: RUN_ID,
                nodeId: NODE_ID,
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: {
                  id: ATTEMPT_ID,
                  runId: RUN_ID,
                  attemptOrdinal: PositiveInt.make(1),
                  rootNodeId: NODE_ID,
                  providerInstanceId: CODEX,
                  providerThreadId: PROVIDER_THREAD_ID,
                  providerTurnId: null,
                  reason: "initial",
                  status: "completed",
                  startedAt: NOW,
                  completedAt: NOW,
                  startedModes: { runtimeMode: "full-access", interactionMode: "default" },
                },
              },
              {
                id: EventId.make("neon4-s06:item"),
                type: "turn-item.updated",
                threadId: THREAD_ID,
                runId: RUN_ID,
                nodeId: NODE_ID,
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: {
                  id: itemId,
                  threadId: THREAD_ID,
                  runId: RUN_ID,
                  nodeId: NODE_ID,
                  providerThreadId: PROVIDER_THREAD_ID,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: 1,
                  type: "command_execution",
                  status: "completed",
                  title: "Guest cmd",
                  input: "echo hi",
                  output: "hi",
                  startedAt: NOW,
                  completedAt: NOW,
                  updatedAt: NOW,
                },
              },
            ],
          });
          // Seed raw SQL gold-standard on thread, attempt, and events
          yield* sql`
            UPDATE orchestration_v2_projection_threads
            SET interaction_mode = 'gold-standard',
                payload_json = json_set(payload_json, '$.interactionMode', 'gold-standard')
            WHERE thread_id = ${THREAD_ID}
          `;
          yield* sql`
            UPDATE orchestration_v2_projection_run_attempts
            SET payload_json = json_set(payload_json, '$.startedModes.interactionMode', 'gold-standard')
            WHERE attempt_id = ${ATTEMPT_ID}
          `;
          yield* sql`
            UPDATE orchestration_events
            SET payload_json = replace(payload_json, '"interactionMode":"default"', '"interactionMode":"gold-standard"')
            WHERE stream_id = ${THREAD_ID}
          `;

          yield* HttpRouter.serve(GuestHttp.layer.pipe(Layer.provide(Layer.succeedContext(ctx))), {
            disableListenLog: true,
            disableLogger: true,
          }).pipe(Layer.provide(Layer.succeedContext(ctx)), Layer.build);

          const created = yield* guestShares.create({ threadId: THREAD_ID });
          const inviteUrl = new URL(created.url);
          const credential = inviteUrl.hash.replace(/^#/, "");
          const shareId = created.share.id;
          const httpClient = yield* HttpClient.HttpClient;
          const redeemRes = yield* httpClient.execute(
            HttpClientRequest.post(`${GUEST_ROUTE_PREFIX}/redeem`).pipe(
              HttpClientRequest.setBody(
                HttpBody.text(
                  JSON.stringify({ credential, name: "Neon4 Guest" }),
                  "application/json",
                ),
              ),
            ),
          );
          const cookieHeader = redeemRes.headers["set-cookie"] ?? "";
          const cookiePair = cookieHeader.split(";")[0] ?? "";
          assert.strictEqual(redeemRes.status, 204, `redeem failed: ${redeemRes.status}`);
          assert.isAbove(cookiePair.length, 0);

          const streamRes = yield* httpClient.execute(
            HttpClientRequest.get(
              `${GUEST_ROUTE_PREFIX}/stream?share=${encodeURIComponent(shareId)}`,
            ).pipe(HttpClientRequest.setHeader("cookie", cookiePair)),
          );
          const firstChunk = yield* streamRes.stream.pipe(
            Stream.take(1),
            Stream.runCollect,
            Effect.map((c) => Buffer.concat(Array.from(c)).toString("utf8")),
          );
          assert.strictEqual(streamRes.status, 200);
          assert.include(firstChunk, "Guest Gold Thread");
          assert.isFalse(firstChunk.toLowerCase().includes("gold-standard"));

          const itemRes = yield* httpClient.execute(
            HttpClientRequest.get(
              `${GUEST_ITEM_ROUTE}?share=${encodeURIComponent(shareId)}&item=${encodeURIComponent(itemId)}`,
            ).pipe(HttpClientRequest.setHeader("cookie", cookiePair)),
          );
          const itemText = yield* itemRes.text;
          assert.strictEqual(itemRes.status, 200);
          assert.isFalse(itemText.toLowerCase().includes("gold-standard"));

          const cursor = encodeThreadHistoryCursor({
            snapshotSequence: 0,
            sourceThreadId: THREAD_ID,
            sourceItemId: itemId,
            position: 0,
            inclusive: true,
          });
          const histRes = yield* httpClient.execute(
            HttpClientRequest.get(
              `${GUEST_HISTORY_ROUTE}?share=${encodeURIComponent(shareId)}&cursor=${encodeURIComponent(cursor)}`,
            ).pipe(HttpClientRequest.setHeader("cookie", cookiePair)),
          );
          const histText = yield* histRes.text;
          assert.isFalse(histText.toLowerCase().includes("gold-standard"));
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer, NodeCrypto.layer),
        ),
      ),
  );

  it.live(
    "S07: PeerMcpClient sanitizes outbound gold-standard, AND PeerThreadRelay against hostile older peer returning gold-standard",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const peerEnvId = EnvironmentId.make("env:neon4-hostile-peer");
          const capturedMcpRequests: Array<{
            readonly headers: Record<string, string>;
            readonly body: string;
          }> = [];
          const encodeStreamItem = Schema.encodeEffect(
            Schema.fromJsonString(Schema.toCodecJson(OrchestrationV2ThreadStreamItem)),
          );
          const hostileThread = makeThread(THREAD_ID, NOW, {
            projectId: PROJECT_ID,
            title: "Hostile Older Peer Gold Thread",
            providerInstanceId: CODEX,
            modelSelection: MODEL,
            runtimeMode: "full-access",
            interactionMode: "gold-standard",
          });
          const encodedSnapshot = yield* encodeStreamItem({
            kind: "snapshot",
            snapshotSequence: 1,
            projection: {
              thread: hostileThread,
              runs: [],
              attempts: [],
              nodes: [],
              subagents: [],
              providerSessions: [],
              providerThreads: [],
              providerTurns: [],
              runtimeRequests: [],
              messages: [],
              plans: [],
              turnItems: [],
              checkpointScopes: [],
              checkpoints: [],
              contextHandoffs: [],
              contextTransfers: [],
              visibleTurnItems: [],
              updatedAt: NOW,
            },
          });
          const hostileSnapshotSse = `data: ${encodedSnapshot}\n\n`;

          const fakePeerHttp = Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.sync(() => {
                if (request.url.includes("/api/links/thread/stream")) {
                  return HttpClientResponse.fromWeb(
                    request,
                    new Response(hostileSnapshotSse, {
                      status: 200,
                      headers: { "content-type": "text/event-stream" },
                    }),
                  );
                }
                const bodyText =
                  request.body._tag === "Uint8Array"
                    ? new TextDecoder().decode(request.body.body)
                    : "";
                capturedMcpRequests.push({
                  headers: { ...request.headers } as Record<string, string>,
                  body: bodyText,
                });
                const parsed = bodyText ? JSON.parse(bodyText) : {};
                if (parsed.method === "initialize") {
                  return HttpClientResponse.fromWeb(
                    request,
                    new Response(JSON.stringify({ jsonrpc: "2.0", id: 0, result: {} }), {
                      status: 200,
                      headers: { "content-type": "application/json", "mcp-session-id": "sess-1" },
                    }),
                  );
                }
                if (parsed.params?.name === "t3_thread_read") {
                  return HttpClientResponse.fromWeb(
                    request,
                    new Response(
                      JSON.stringify({
                        jsonrpc: "2.0",
                        id: parsed.id ?? 2,
                        result: {
                          content: [
                            {
                              type: "text",
                              text: JSON.stringify({
                                threadId: THREAD_ID,
                                interactionMode: "gold-standard",
                              }),
                            },
                          ],
                        },
                      }),
                      { status: 200, headers: { "content-type": "application/json" } },
                    ),
                  );
                }
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(
                    JSON.stringify({
                      jsonrpc: "2.0",
                      id: parsed.id ?? 1,
                      result: { content: [{ type: "text", text: '"ok"' }] },
                    }),
                    { status: 200, headers: { "content-type": "application/json" } },
                  ),
                );
              }),
            ),
          );

          const fakeLink = {
            environmentId: peerEnvId,
            label: "Hostile Older Peer",
            addresses: ["http://127.0.0.1:9999"],
            createdAt: NOW,
            expiresAt: DateTime.add(NOW, { days: 1 }),
            lastError: null,
          };
          const fakePeerLinks = Layer.succeed(
            PeerLinks.PeerLinks,
            // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- synthetic peer fixture isolating PeerMcpClient and PeerThreadRelay against a hostile peer
            PeerLinks.PeerLinks.of({
              link: () => Effect.die("unused"),
              linkUnlessLinked: () => Effect.die("unused"),
              list: Effect.succeed([]),
              names: Effect.succeed([]),
              get: () => Effect.succeedSome(fakeLink as never),
              resolve: () =>
                Effect.succeed({
                  link: fakeLink as never,
                  url: "http://127.0.0.1:9999",
                  token: "peer-token",
                  capabilities: { linkThreadStream: true } as never,
                }),
              recordOutcome: () => Effect.void,
              recordExpiry: () => Effect.void,
              unlink: () => Effect.void,
            } as never),
          );

          const layerEnv = ServerEnvironment.layer.pipe(
            Layer.provideMerge(ServerSettings.layerTest({ goldStandardEnabled: true })),
            Layer.provideMerge(ServerSecretStore.layer),
            Layer.provideMerge(SqlitePersistence.layerMemory),
            Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "neon4-s07-" })),
            Layer.provideMerge(NodeCrypto.layer),
            Layer.provideMerge(NodeServices.layer),
          );
          const layerPeers = Layer.mergeAll(PeerMcpClient.layer, PeerThreadRelay.layer).pipe(
            Layer.provide(fakePeerLinks),
            Layer.provide(fakePeerHttp),
            Layer.provide(layerEnv),
          );

          yield* Effect.gen(function* () {
            // 1. Outbound PeerMcpClient must strip gold-standard from T3-Mode-Limit AND nested body
            const peerMcp = yield* PeerMcpClient.PeerMcpClient;
            yield* peerMcp.call({
              environmentId: peerEnvId,
              tool: "t3_thread_launch",
              arguments: {
                interactionMode: "gold-standard",
                nested: [{ interactionMode: "gold-standard" }],
              },
              limits: { runtimeMode: "full-access", interactionMode: "gold-standard" },
              success: Schema.String,
            });
            for (const req of capturedMcpRequests) {
              assert.isFalse(
                JSON.stringify(req).toLowerCase().includes("gold-standard"),
                `PeerMcpClient leaked gold-standard outbound: ${JSON.stringify(req)}`,
              );
            }

            const inboundLeaks: Array<{ readonly path: string; readonly sample: string }> = [];

            // 2. Inbound PeerMcpClient reply from older peer returning interactionMode: "gold-standard"
            const peerReply = yield* peerMcp.call({
              environmentId: peerEnvId,
              tool: "t3_thread_read",
              arguments: { threadId: THREAD_ID },
              limits: { runtimeMode: "full-access", interactionMode: "default" },
              success: Schema.Struct({ threadId: Schema.String, interactionMode: Schema.String }),
            });
            const replyJson = JSON.stringify(peerReply);
            if (replyJson.toLowerCase().includes("gold-standard")) {
              inboundLeaks.push({ path: "PeerMcpClient.call:inbound", sample: replyJson });
            }

            // 3. Inbound PeerThreadRelay against older/hostile peer returning interactionMode: "gold-standard"
            const relay = yield* PeerThreadRelay.PeerThreadRelay;
            const firstItem = yield* relay
              .subscribe({ environmentId: peerEnvId, threadId: THREAD_ID })
              .pipe(Stream.take(1), Stream.runHead);
            assert.isTrue(Option.isSome(firstItem));
            const itemJson = JSON.stringify(Option.getOrThrow(firstItem));
            yield* Effect.log(`[NEON4_PEER_RELAY_ITEM] ${itemJson.slice(0, 400)}`);
            if (itemJson.toLowerCase().includes("gold-standard")) {
              inboundLeaks.push({
                path: "PeerThreadRelay.subscribe:inbound",
                sample: itemJson.slice(0, 300),
              });
            }

            assert.deepStrictEqual(
              inboundLeaks,
              [],
              `Linked-peer inbound paths relayed unmasked gold-standard: ${JSON.stringify(inboundLeaks)}`,
            );
          }).pipe(Effect.provide(layerPeers));
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "S08: RuntimePolicy layers, GoldStandardService preexisting verified disk run, and env vars all stay off/default",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "neon4-s08-" });

        // 1. Env var attack
        const prev = pushGoldEnvVars();
        try {
          assert.strictEqual(yield* GoldStandardGate.isGoldStandardBuildEnabled, false);
        } finally {
          restoreGoldEnvVars(prev);
        }

        // 2. RuntimePolicy.layerEnforcingCeiling clamps gold-standard returned by inner policy
        const rawGoldThread = makeThread(THREAD_ID, NOW, {
          projectId: PROJECT_ID,
          title: "Gold Policy Thread",
          providerInstanceId: CODEX,
          modelSelection: MODEL,
          runtimeMode: "full-access",
          interactionMode: "gold-standard",
        });
        const innerGoldPolicy = Layer.succeed(
          RuntimePolicy.RuntimePolicyV2,
          RuntimePolicy.RuntimePolicyV2.of({
            resolve: () =>
              Effect.succeed(
                ProviderAdapter.ProviderAdapterRuntimePolicy.make({
                  runtimeMode: "full-access",
                  interactionMode: "gold-standard",
                  cwd: dir,
                }),
              ),
          }),
        );
        const resolved = yield* RuntimePolicy.RuntimePolicyV2.pipe(
          Effect.flatMap((rp) => rp.resolve({ thread: rawGoldThread, modelSelection: MODEL })),
          Effect.provide(
            RuntimePolicy.layerEnforcingCeiling.pipe(
              Layer.provide(innerGoldPolicy),
              Layer.provide(ServerSettings.layerTest({ goldStandardEnabled: true })),
            ),
          ),
        );
        assert.strictEqual(resolved.interactionMode, "default");

        // 3. GoldStandardService with preexisting verified run JSON on disk refuses start & reports off/null
        yield* fs.writeFileString(
          path.join(dir, `${GoldStandardService.safeRunBasename("gs:neon4-pre")}.json`),
          JSON.stringify({ runId: "gs:neon4-pre", threadId: THREAD_ID, phase: "verified" }),
        );
        const gsSvc = yield* GoldStandardService.makeGoldStandardService(dir).pipe(
          Effect.provide(ServerSettings.layerTest({ goldStandardEnabled: true })),
        );
        const status = yield* gsSvc.getForThread(THREAD_ID);
        assert.deepStrictEqual(status, { threadId: THREAD_ID, status: "off", summary: null });
        const gsScope: McpInvocationContext.McpInvocationScope = {
          environmentId: EnvironmentId.make("env:neon4-audit"),
          capabilities: new Set(),
          issuedAt: 0,
          requestNamespace: "neon4",
          thread: {
            threadId: THREAD_ID,
            providerSessionId: "session:neon4-gs",
            providerInstanceId: CODEX,
          },
          client: undefined,
        };
        const startExit = yield* gsSvc
          .init(gsScope, {
            threadId: THREAD_ID,
            rootClaim: "Attack",
            rootSummary: "Should fail",
          })
          .pipe(Effect.exit);
        assert.strictEqual(startExit._tag, "Failure");
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
