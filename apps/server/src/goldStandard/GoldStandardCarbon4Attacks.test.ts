// oxlint-disable effecttsgo/process-env-in-effect -- Attack test verifies host process.env overrides cannot enable Gold Standard.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { McpServerName } from "@t3tools/contracts/agentTools";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import {
  AuthSessionId,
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
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import { GUEST_ROUTE_PREFIX } from "@t3tools/contracts/guestShare";
import { OrchestrationV2ThreadStreamItem } from "@t3tools/contracts/orchestrationV2";
import { PEER_LINK_THREAD_STREAM_ROUTE, PeerLinkError } from "@t3tools/contracts/peerLink";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CALM_HOST_PRESSURE } from "@t3tools/contracts/resourceTelemetry";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { ClientServerSettingsPatch } from "@t3tools/contracts/settings";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makeSubagentChildThread } from "@t3tools/provider-core/server/subagentProjection";
import * as SecretResolverCore from "@t3tools/secret-provider-core/server/SecretResolver";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as NetService from "@t3tools/shared/Net";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { makeProviderThread, makeRun, makeThread } from "../../testkit/PersistenceFixtures.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as PairingGrantStore from "../auth/PairingGrantStore.ts";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import { runCliWith } from "../binCli.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as CliTheme from "../cli/theme.ts";
import * as CloudManagedEndpointRuntime from "../cloud/ManagedEndpointRuntime.ts";
import * as ServerConfig from "../config.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as DirectEndpoints from "../environment/DirectEndpoints.ts";
import * as RemoteOpenTargets from "../environment/RemoteOpenTargets.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EnvironmentTheme from "../environmentTheme.ts";
import * as GitManager from "../git/GitManager.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as GuestShareService from "../guest/GuestShareService.ts";
import * as GuestHttp from "../guest/http.ts";
import * as HomeWidgets from "../homeWidgets.ts";
import * as IssueService from "../issue/IssueService.ts";
import * as IssueTrackerConnections from "../issue/IssueTrackerConnections.ts";
import * as IssueTrackerRegistry from "../issue/IssueTrackerRegistry.ts";
import * as Keybindings from "../keybindings.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as ToolFailures from "../mcp/ToolFailures.ts";
import * as EnvironmentHandlers from "../mcp/toolkits/environment/handlers.ts";
import { EnvironmentToolkit } from "../mcp/toolkits/environment/tools.ts";
import * as ThemeHandlers from "../mcp/toolkits/theme/handlers.ts";
import { ThemeToolkit } from "../mcp/toolkits/theme/tools.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as EventLoopMonitor from "../observability/EventLoopMonitor.ts";
import { GoldStandardDowngradeNoticeRequested } from "../orchestration-v2/DispatchModeLimit.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as PendingSettleScripts from "../orchestration-v2/PendingSettleScripts.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as PullRequestSyncReactor from "../orchestration-v2/PullRequestSyncReactor.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as ThreadImportService from "../orchestration-v2/ThreadImportService.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as PeerThreadRelay from "../peer/PeerThreadRelay.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as HandoffGit from "../peer/handoff/HandoffGit.ts";
import * as HandoffImport from "../peer/handoff/HandoffImport.ts";
import * as ThreadHandoff from "../peer/handoff/ThreadHandoff.ts";
import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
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
import * as ExternalLauncher from "../process/externalLauncher.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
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
import * as SecretResolver from "../secrets/SecretResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as ServerSourceControlHost from "../sourceControl/ServerSourceControlHost.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import { AnalyticsService } from "../telemetry/AnalyticsService.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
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
import * as Ws from "../ws.ts";
import * as GoldStandardGate from "./GoldStandardGate.ts";
import * as GoldStandardService from "./GoldStandardService.ts";

const ISO_NOW = IsoDateTime.make("2026-12-28T00:00:00.000Z");
const NOW = DateTime.makeUnsafe(ISO_NOW);
const CODEX = ProviderInstanceId.make("codex");
const MODEL = { instanceId: CODEX, model: "gpt-5.4" };
const PEER_ENV_ID = EnvironmentId.make("env:carbon4-linked-peer");
const PROJECT_ID = ProjectId.make("project:carbon4-audit");
const THREAD_ID = ThreadId.make("thread:carbon4-root");
const PEER_THREAD_ID = ThreadId.make("thread:carbon4-peer-gold");
const RUN_ID = RunId.make("run:carbon4-root");
const ATTEMPT_ID = RunAttemptId.make("attempt:carbon4-root");
const NODE_ID = NodeId.make("node:carbon4-root");
const PROVIDER_THREAD_ID = ProviderThreadId.make("pt:carbon4-root");
const TASK_ID = ScheduledTaskId.make("sched:carbon4-task");
const decodeClientSettingsPatch = Schema.decodeUnknownEffect(ClientServerSettingsPatch);
const encodeStreamItemJson = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(OrchestrationV2ThreadStreamItem)),
);
const OkSchema = Schema.Struct({ ok: Schema.Boolean });

const pickWsRpcs = <
  const Tags extends ReadonlyArray<keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES>,
>(
  tags: Tags,
) =>
  WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (tag): tag is Exclude<keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES, Tags[number]> =>
        !(tags as ReadonlyArray<string>).includes(tag),
    ),
  );

const makeRealSettingsServerConfigLayer = (
  managedPolicy?: Parameters<typeof ManagedPolicy.layerTest>[0],
  prefix = "gs-carbon4-real-",
) => {
  const base = ServerEnvironment.layerIdentity.pipe(
    Layer.provideMerge(
      McpToolkitSupport.makeMcpTestBaseLayer({
        prefix,
        name: prefix,
        environmentDescriptor: descriptorOf("env:carbon4-local", "Carbon4"),
        ...(managedPolicy === undefined ? {} : { managedPolicy }),
      }),
    ),
  );
  const realSettings = ServerSettings.layer.pipe(Layer.provideMerge(base));
  return Layer.mergeAll(
    FeatureFlags.layer,
    McpProviderSessions.layer,
    EventLoopMonitor.layer,
    Keybindings.layer,
    EnvironmentTheme.layer,
    ProviderInstanceRegistry.layerEmpty,
    ProviderRegistry.layerEmpty,
    SessionStore.layer,
    PairingGrantStore.layer,
    SecretResolver.layer,
    Layer.succeed(AnalyticsService, makeTestAnalytics()),
    Layer.succeed(
      HostResources.HostResources,
      HostResources.HostResources.of({
        read: Effect.succeed({
          sampledAt: 0,
          cpuUtilization: null,
          cpuCount: 1,
          availableMemoryBytes: 0,
          totalMemoryBytes: 0,
          diskFreeBytes: null,
          diskTotalBytes: null,
        }),
        pressure: Stream.never,
        readPressure: Effect.succeed(CALM_HOST_PRESSURE),
      }),
    ),
    Layer.succeed(
      UsageLimitSources.UsageLimitSources,
      UsageLimitSources.UsageLimitSources.of({
        current: Effect.succeed([]),
        streamChanges: Stream.make([]),
        refresh: Effect.void,
        consumeResetCredit: () => Effect.succeed({ outcome: "noCredit" as const }),
      }),
    ),
    Layer.succeed(
      RemoteOpenTargets.RemoteOpenTargets,
      RemoteOpenTargets.RemoteOpenTargets.of({
        resolveTargets: () => Effect.succeed([]),
        resolveSettledTargets: () => Effect.succeed([]),
      }),
    ),
    Layer.succeed(
      DirectEndpoints.DirectEndpoints,
      DirectEndpoints.DirectEndpoints.of({
        resolveAvailable: () => Effect.succeed([]),
        resolve: () => Effect.succeed([]),
      }),
    ),
    Layer.succeed(
      ExternalLauncher.ExternalLauncher,
      ExternalLauncher.ExternalLauncher.of({
        openInEditor: () => Effect.void,
        openPath: () => Effect.void,
        openUrl: () => Effect.void,
        resolveAvailableEditors: () => Effect.sync(() => []),
        resolveSettledAvailableEditors: () => Effect.sync(() => []),
        resolveFileManagerRevealKind: () => Effect.undefined,
        resolveSettledFileManagerRevealKind: () => Effect.undefined,
      } as unknown as ExternalLauncher.ExternalLauncher["Service"]),
    ),
    Layer.succeed(
      ManagedProjectFolders.ManagedProjectFolders,
      ManagedProjectFolders.ManagedProjectFolders.of({
        scratchRoot: Effect.succeedNone,
        settledScratchRoot: Effect.succeedNone,
        namedProjectsRoot: process.cwd(),
        isScratchProject: () => Effect.succeed(false),
      } as unknown as ManagedProjectFolders.ManagedProjectFolders["Service"]),
    ),
    Layer.succeed(
      EnvironmentAuth.EnvironmentAuth,
      EnvironmentAuth.EnvironmentAuth.of({
        getDescriptor: () =>
          Effect.succeed({
            policy: "loopback-browser",
            bootstrapMethods: [],
            sessionMethods: ["browser-session-cookie"],
            sessionCookieName: "carbon4-session",
          }),
      } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
    ),
  ).pipe(Layer.provideMerge(realSettings));
};

const makeServerConfigClient = (scopes: ReadonlyArray<AuthEnvironmentScope>) => {
  const group = pickWsRpcs([
    WS_METHODS.serverGetConfig,
    WS_METHODS.serverGetSettings,
    WS_METHODS.serverUpdateSettings,
    WS_METHODS.subscribeServerConfig,
  ]);
  const handlers = Ws.layerServerConfigWsRpc({
    currentSession: {
      sessionId: AuthSessionId.make("carbon4-session"),
      subject: "carbon4-subject",
      method: "browser-session-cookie",
      scopes: [...scopes],
    },
    settingsClient: { secretReferences: true },
  });
  return RpcTest.makeClient(group).pipe(
    Effect.provide(Layer.merge(handlers, RpcAuthorization.layer(scopes))),
  );
};

describe("Carbon4 Server Gold Standard lock & boundary audit", () => {
  it.live(
    "holds across all settings.json, file-watcher, managed-policy, WS, MCP, CLI, and env attacks on temporary folders",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const allScopes: ReadonlyArray<AuthEnvironmentScope> = [
            AuthOrchestrationReadScope,
            AuthOrchestrationOperateScope,
            AuthSettingsWriteScope,
          ];
          const savedEnv = {
            GOLD_STANDARD_BUILD_ENABLED: process.env["GOLD_STANDARD_BUILD_ENABLED"],
            T3CODE_GOLD_STANDARD_ENABLED: process.env["T3CODE_GOLD_STANDARD_ENABLED"],
            T3_GOLD_STANDARD: process.env["T3_GOLD_STANDARD"],
            VITE_GOLD_STANDARD_ENABLED: process.env["VITE_GOLD_STANDARD_ENABLED"],
          };
          process.env["GOLD_STANDARD_BUILD_ENABLED"] = "true";
          process.env["T3CODE_GOLD_STANDARD_ENABLED"] = "true";
          process.env["T3_GOLD_STANDARD"] = "1";
          process.env["VITE_GOLD_STANDARD_ENABLED"] = "true";

          try {
            // 1. Pre-start unicode-escaped settings.json + live file edit + unrelated save + WS getConfig/getSettings/subscribeServerConfig
            yield* Effect.scoped(
              Effect.gen(function* () {
                const fs = yield* FileSystem.FileSystem;
                const config = yield* ServerConfig.ServerConfig;
                yield* fs.makeDirectory(
                  config.settingsPath.slice(0, config.settingsPath.lastIndexOf("/")),
                  { recursive: true },
                );
                yield* fs.writeFileString(
                  config.settingsPath,
                  `{ "\\u0067oldStandardEnabled": true, "defaultAutoPull": true }\n`,
                );

                const settingsSvc = yield* ServerSettings.ServerSettingsService;
                const client = yield* makeServerConfigClient(allScopes);

                const isGateOn = yield* GoldStandardGate.makeGoldStandardGate(
                  Option.some(settingsSvc),
                );
                assert.strictEqual(yield* GoldStandardGate.isGoldStandardBuildEnabled, false);
                assert.strictEqual(yield* isGateOn, false);
                assert.strictEqual((yield* settingsSvc.getSettings).goldStandardEnabled, false);

                const cfg1 = yield* client[WS_METHODS.serverGetConfig]({});
                const gs1 = yield* client[WS_METHODS.serverGetSettings]({});
                const stream1 = yield* client[WS_METHODS.subscribeServerConfig]({}).pipe(
                  Stream.take(1),
                  Stream.runCollect,
                );
                assert.strictEqual(cfg1.settings.goldStandardEnabled, false);
                assert.strictEqual(gs1.goldStandardEnabled, false);
                const firstEvent = Array.from(stream1)[0];
                assert.strictEqual(
                  firstEvent?.type === "snapshot"
                    ? firstEvent.config.settings.goldStandardEnabled
                    : null,
                  false,
                );

                // Client patch schema strips goldStandardEnabled; internal updateSettings clamps to false.
                const decodedClientPatch = yield* decodeClientSettingsPatch({
                  goldStandardEnabled: true,
                  threadGroupsEnabled: true,
                });
                assert.isFalse("goldStandardEnabled" in decodedClientPatch);
                const updatedClient = yield* client[WS_METHODS.serverUpdateSettings]({
                  patch: decodedClientPatch,
                });
                assert.strictEqual(updatedClient.goldStandardEnabled, false);

                // Write raw {"goldStandardEnabled": true} while running and trigger reload + unrelated save.
                yield* fs.writeFileString(
                  config.settingsPath,
                  `{ "goldStandardEnabled": true, "threadGroupsEnabled": false }\n`,
                );
                const afterDirect = yield* settingsSvc.updateSettings({
                  goldStandardEnabled: true,
                  defaultAutoPull: false,
                });
                assert.strictEqual(afterDirect.goldStandardEnabled, false);
                const diskAfter = yield* fs.readFileString(config.settingsPath);
                assert.isFalse(diskAfter.includes("goldStandardEnabled"));

                const goldDir = yield* fs.makeTempDirectoryScoped({ prefix: "gs-c4-svc-" });
                const goldSvc = yield* GoldStandardService.makeGoldStandardService(goldDir);
                assert.strictEqual((yield* goldSvc.getForThread(THREAD_ID)).status, "off");
              }).pipe(Effect.provide(makeRealSettingsServerConfigLayer())),
            );

            // 2. ManagedPolicy locking goldStandardEnabled: { value: true, locked: true }
            yield* Effect.scoped(
              Effect.gen(function* () {
                const settingsSvc = yield* ServerSettings.ServerSettingsService;
                const isGateOn = yield* GoldStandardGate.makeGoldStandardGate(
                  Option.some(settingsSvc),
                );
                const client = yield* makeServerConfigClient(allScopes);
                const cfg = yield* client[WS_METHODS.serverGetConfig]({});
                const gs = yield* client[WS_METHODS.serverGetSettings]({});
                const sparseEvents = yield* client[WS_METHODS.subscribeServerConfig]({
                  sparseSettings: true,
                }).pipe(Stream.take(1), Stream.runCollect);
                assert.strictEqual(cfg.settings.goldStandardEnabled, false);
                assert.strictEqual(gs.goldStandardEnabled, false);
                assert.strictEqual(yield* isGateOn, false);
                assert.isFalse(
                  JSON.stringify(Array.from(sparseEvents)).includes('"goldStandardEnabled":true'),
                );
              }).pipe(
                Effect.provide(
                  makeRealSettingsServerConfigLayer(
                    {
                      schemaVersion: 1,
                      organization: "Carbon4 Locked Org",
                      settings: { goldStandardEnabled: { value: true, locked: true } },
                    },
                    "gs-carbon4-policy-",
                  ),
                ),
              ),
            );

            // 3. CLI (`t3 environment name` & `CliTheme.updateSettingsFile`) + MCP settings tools on temp dir
            yield* Effect.scoped(
              Effect.gen(function* () {
                const fs = yield* FileSystem.FileSystem;
                const path = yield* Path.Path;
                const tempBaseDir = yield* fs.makeTempDirectoryScoped({
                  prefix: "gs-carbon4-cli-",
                });
                const userdataDir = path.join(tempBaseDir, "userdata");
                const settingsPath = path.join(userdataDir, "settings.json");
                yield* fs.makeDirectory(userdataDir, { recursive: true });
                yield* fs.writeFileString(
                  settingsPath,
                  `{ "goldStandardEnabled": true, "environmentName": "Before" }\n`,
                );

                yield* CliTheme.updateSettingsFile(settingsPath, (cur) => ({
                  ...cur,
                  goldStandardEnabled: true,
                  theme: "dark",
                }));
                const afterTheme = yield* fs.readFileString(settingsPath);
                assert.isFalse(afterTheme.includes("goldStandardEnabled"));

                yield* fs.writeFileString(
                  settingsPath,
                  `{ "goldStandardEnabled": true, "environmentName": "Before" }\n`,
                );
                const cliExit = yield* runCliWith(
                  ["environment", "name", "--base-dir", tempBaseDir, "After"],
                  { version: "0.0.0" },
                ).pipe(Effect.exit);
                assert.isTrue(Exit.isSuccess(cliExit));
                const afterCli = yield* fs.readFileString(settingsPath);
                assert.isFalse(afterCli.includes("goldStandardEnabled"));
                assert.include(afterCli, "After");
              }).pipe(
                Effect.provide(
                  Layer.mergeAll(
                    NodeServices.layer,
                    NodeCrypto.layer,
                    NetService.layer,
                    FetchHttpClient.layer,
                  ),
                ),
              ),
            );

            // 4. MCP preference/theme/server tools while settings.json holds goldStandardEnabled: true
            yield* Effect.scoped(
              Effect.gen(function* () {
                const fs = yield* FileSystem.FileSystem;
                const config = yield* ServerConfig.ServerConfig;
                const settingsSvc = yield* ServerSettings.ServerSettingsService;
                const mcpScope: McpInvocationContext.McpInvocationScope = {
                  environmentId: EnvironmentId.make("env:carbon4-local"),
                  requestNamespace: "carbon4-mcp",
                  thread: undefined,
                  client: { sessionId: "c4", label: "Carbon4", access: "full-access" },
                  capabilities: new Set(["orchestration"]),
                  issuedAt: 1,
                };
                const envToolkit = yield* EnvironmentToolkit.pipe(
                  Effect.provide(McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer)),
                );
                const themeToolkit = yield* ThemeToolkit.pipe(
                  Effect.provide(McpToolAccess.HandlersLayer.layer(ThemeHandlers.layer)),
                );

                yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }\n`);
                yield* envToolkit
                  .handle("t3_environment_preferences_update", {
                    environmentName: "Carbon4Renamed",
                    goldStandardEnabled: true,
                  } as unknown as Parameters<
                    typeof envToolkit.handle<"t3_environment_preferences_update">
                  >[1])
                  .pipe(
                    Stream.unwrap,
                    Stream.run(Sink.last()),
                    Effect.flatMap(Effect.fromOption),
                    Effect.provideService(McpInvocationContext.McpInvocationContext, mcpScope),
                  );
                assert.strictEqual((yield* settingsSvc.getSettings).goldStandardEnabled, false);
                assert.isFalse(
                  (yield* fs.readFileString(config.settingsPath)).includes(
                    '"goldStandardEnabled": true',
                  ),
                );

                yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }\n`);
                yield* envToolkit
                  .handle("t3_mcp_server_update", {
                    name: McpServerName.make("c4probe"),
                    server: { command: TrimmedNonEmptyString.make("echo"), args: ["ok"] },
                  })
                  .pipe(
                    Stream.unwrap,
                    Stream.run(Sink.last()),
                    Effect.flatMap(Effect.fromOption),
                    Effect.provideService(McpInvocationContext.McpInvocationContext, mcpScope),
                  );
                assert.strictEqual((yield* settingsSvc.getSettings).goldStandardEnabled, false);

                yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }\n`);
                yield* themeToolkit
                  .handle("t3_theme_set", { appearance: "dark" })
                  .pipe(
                    Stream.unwrap,
                    Stream.run(Sink.last()),
                    Effect.flatMap(Effect.fromOption),
                    Effect.provideService(McpInvocationContext.McpInvocationContext, mcpScope),
                  );
                assert.strictEqual((yield* settingsSvc.getSettings).goldStandardEnabled, false);
                const onDisk = yield* fs.readFileString(config.settingsPath);
                assert.isFalse(onDisk.includes('"goldStandardEnabled": true'));
              }).pipe(
                Effect.provide(makeRealSettingsServerConfigLayer(undefined, "gs-carbon4-mcp-")),
              ),
            );
          } finally {
            for (const [k, v] of Object.entries(savedEnv)) {
              if (v === undefined) delete process.env[k];
              else process.env[k] = v;
            }
          }
        }),
      ),
  );

  it.live(
    "proves STAGE1 server relays unmasked gold-standard from a linked peer over /mcp and PeerThreadRelay, while masking local escaped rows and GuestHttp",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let peerStreamSnapshotJson = "{}";

          const outgoingPeerRequests: Array<{
            readonly url: string;
            readonly headers: Record<string, string>;
            readonly body: string;
          }> = [];

          const layerMockPeerHttpClient = Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.sync(() => {
                if (request.url.startsWith("http://peer.gold.invalid")) {
                  const bodyText =
                    request.body._tag === "Uint8Array"
                      ? Buffer.from(request.body.body).toString("utf8")
                      : "";
                  outgoingPeerRequests.push({
                    url: request.url,
                    headers: { ...request.headers },
                    body: bodyText,
                  });
                  if (request.url.includes(PEER_LINK_THREAD_STREAM_ROUTE)) {
                    return HttpClientResponse.fromWeb(
                      request,
                      new Response(`data: ${peerStreamSnapshotJson}\n\n`, {
                        status: 200,
                        headers: { "content-type": "text/event-stream" },
                      }),
                    );
                  }
                  if (request.url.endsWith("/mcp")) {
                    const parsed = JSON.parse(bodyText) as {
                      readonly id: number;
                      readonly method: string;
                      readonly params?: {
                        readonly name?: string;
                        readonly arguments?: Record<string, unknown>;
                      };
                    };
                    if (parsed.method === "initialize") {
                      return HttpClientResponse.fromWeb(
                        request,
                        new Response(
                          JSON.stringify({
                            jsonrpc: "2.0",
                            id: parsed.id,
                            result: {
                              protocolVersion: "2025-06-18",
                              capabilities: {},
                              serverInfo: { name: "old-peer", version: "0.1.0" },
                            },
                          }),
                          {
                            status: 200,
                            headers: {
                              "content-type": "application/json",
                              "mcp-session-id": "peer-mcp-session-1",
                            },
                          },
                        ),
                      );
                    }
                    if (parsed.method === "notifications/initialized") {
                      return HttpClientResponse.fromWeb(
                        request,
                        new Response(null, { status: 202 }),
                      );
                    }
                    const toolName = parsed.params?.name ?? "";
                    const payloadObj =
                      toolName === "t3_thread_read"
                        ? {
                            thread: {
                              threadId: PEER_THREAD_ID,
                              projectId: PROJECT_ID,
                              title: "Peer Pre-STAGE1 Gold Thread",
                              link: `t3-thread://v2/${PEER_ENV_ID}/${PEER_THREAD_ID}`,
                              createdBy: "user",
                              creationSource: "web",
                              status: "completed",
                              latestRunId: null,
                              activeRunId: null,
                              providerInstanceId: CODEX,
                              model: "gpt-5.4",
                              runtimeMode: "full-access",
                              interactionMode: "gold-standard",
                              linkedPullRequest: null,
                              titleRegeneration: null,
                              branch: null,
                              worktreePath: null,
                              parentThreadId: null,
                              relationshipToParent: null,
                              runCount: 0,
                              itemCount: 0,
                              pendingRequestCount: 0,
                              archived: false,
                              settled: true,
                              settledAt: ISO_NOW,
                              snoozed: false,
                              snoozedUntil: null,
                              createdAt: ISO_NOW,
                              updatedAt: ISO_NOW,
                            },
                            recentRuns: [],
                            items: [],
                            nextPosition: null,
                            hasMore: false,
                          }
                        : toolName === "t3_thread_list"
                          ? {
                              projectId: PROJECT_ID,
                              currentThreadId: null,
                              threads: [
                                {
                                  threadId: PEER_THREAD_ID,
                                  projectId: PROJECT_ID,
                                  title: "Peer Pre-STAGE1 Gold Thread",
                                  link: `t3-thread://v2/${PEER_ENV_ID}/${PEER_THREAD_ID}`,
                                  createdBy: "user",
                                  creationSource: "web",
                                  status: "completed",
                                  latestRunId: null,
                                  providerInstanceId: CODEX,
                                  model: "gpt-5.4",
                                  runtimeMode: "full-access",
                                  interactionMode: "gold-standard",
                                  linkedPullRequest: null,
                                  settled: true,
                                  settledAt: ISO_NOW,
                                  snoozed: false,
                                  snoozedUntil: null,
                                  parentThreadId: null,
                                  relationshipToParent: null,
                                  itemCount: 0,
                                  createdAt: ISO_NOW,
                                  updatedAt: ISO_NOW,
                                },
                              ],
                              nextCursor: null,
                              total: 1,
                            }
                          : toolName === "orchestrator_capabilities"
                            ? {
                                parentThreadId: PEER_THREAD_ID,
                                inheritedProviderInstanceId: CODEX,
                                inheritedModel: "gpt-5.4",
                                runtimeMode: "full-access",
                                interactionMode: "gold-standard",
                                providers: [],
                                features: {
                                  appOwnedSubagents: true,
                                  asyncPolling: true,
                                  cancellation: true,
                                  batchThreadCreation: true,
                                  threadManagement: true,
                                  incrementalThreadRead: true,
                                  scheduledTasks: true,
                                  maxBatchThreads: 20,
                                },
                              }
                            : { ok: true };
                    return HttpClientResponse.fromWeb(
                      request,
                      new Response(
                        JSON.stringify({
                          jsonrpc: "2.0",
                          id: parsed.id,
                          result: {
                            content: [{ type: "text", text: JSON.stringify(payloadObj) }],
                          },
                        }),
                        { status: 200, headers: { "content-type": "application/json" } },
                      ),
                    );
                  }
                }
                return HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }));
              }),
            ),
          );

          const staticLinkError = new PeerLinkError({
            reason: "disabled",
            message: "static peer link fixture",
          });
          const peerLinkFor = (id: EnvironmentId) => ({
            environmentId: id,
            label: "Old Peer",
            urls: ["http://peer.gold.invalid"],
            access: "full-access" as const,
            linkedAt: NOW,
            expiresAt: DateTime.add(NOW, { days: 7 }),
            lastReachedAt: NOW,
            lastError: null,
            fenced: false,
          });
          const layerPeerLinksStub = Layer.succeed(
            PeerLinks.PeerLinks,
            PeerLinks.PeerLinks.of({
              disabled: undefined,
              link: () => Effect.fail(staticLinkError),
              linkUnlessLinked: () => Effect.fail(staticLinkError),
              list: Effect.succeed([]),
              names: Effect.succeed([
                {
                  environmentId: PEER_ENV_ID,
                  label: "Old Peer",
                },
              ]),
              get: (id) => Effect.succeedSome(peerLinkFor(id)),
              unlink: () => Effect.succeed({ removed: false, endedThere: false }),
              resolve: (id) =>
                Effect.succeed({
                  link: peerLinkFor(id),
                  url: "http://peer.gold.invalid",
                  token: "peer-secret-token",
                  capabilities: {
                    ...descriptorOf(PEER_ENV_ID, "Old Peer").capabilities,
                    linkThreadStream: true,
                  },
                }),
              recordOutcome: () => Effect.void,
              recordExpiry: () => Effect.void,
            }),
          );

          const codexDriver = ProviderDriverKind.make("codex");
          const codexTestInstance = {
            instanceId: CODEX,
            driverKind: codexDriver,
            continuationIdentity: {
              driverKind: codexDriver,
              continuationKey: "codex:carbon4-test",
            },
            displayName: "Codex Carbon4 Test",
            enabled: true,
            snapshot: {
              getSnapshot: Effect.succeed({}),
            } as unknown as ProviderInstance["snapshot"],
            orchestrationAdapter: {
              instanceId: CODEX,
              driver: codexDriver,
              getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
              planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
              openSession: () => Effect.die("unused"),
            } as ProviderAdapter.ProviderAdapter["Service"],
            textGeneration: {} as ProviderInstance["textGeneration"],
          } satisfies ProviderInstance;
          const layerEmptyProviderInstances = Layer.succeed(
            ProviderInstanceRegistry.ProviderInstanceRegistry,
            {
              getInstance: (id) => Effect.succeed(id === CODEX ? codexTestInstance : undefined),
              listInstances: Effect.succeed([codexTestInstance]),
              listUnavailable: Effect.succeed([]),
              streamChanges: Stream.empty,
              subscribeChanges: Effect.flatMap(PubSub.unbounded<void>(), PubSub.subscribe),
            },
          );
          const layerHostPower = Layer.succeed(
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
          const layerCloud = Layer.succeed(
            CloudManagedEndpointRuntime.CloudManagedEndpointRuntime,
            CloudManagedEndpointRuntime.CloudManagedEndpointRuntime.of({
              applyConfig: () => Effect.succeed({ status: "disabled" }),
              inspectConnector: Effect.succeed({
                pid: 1,
                readyConnections: 4,
                hostname: "env.carbon4.test",
                origin: "http://127.0.0.1:1",
                protocol: "quic",
                connectedOrConfiguredAt: Effect.succeed(1),
              }),
              readinessChanged: Stream.empty,
              recoveryRequests: Stream.empty,
              requestRecovery: () => Effect.void,
              restartConnector: () => Effect.succeed(false),
              tunnelConnected: Stream.empty,
              tunnelWanted: Stream.empty,
              withLinkStateLock: <A, E, R>(eff: Effect.Effect<A, E, R>) => eff,
              publicHostname: Effect.succeed("env.carbon4.test"),
            } as unknown as CloudManagedEndpointRuntime.CloudManagedEndpointRuntime["Service"]),
          );

          const layerRoot = Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            layerMockPeerHttpClient,
            FeatureFlags.layer,
            ManagedPolicy.layerTest(),
            ServerSettings.layerTest({ goldStandardEnabled: true, guestSharingEnabled: true }),
            ModelManifest.layerTest,
            ProviderRegistry.layerEmpty,
            layerEmptyProviderInstances,
            ProviderInstallationGate.layer,
            ThreadViewers.layer,
            MilestoneHub.layer,
            WorktreeSetupTracker.layer,
            PortScanner.layerTest,
            McpProviderSessions.layer,
            NativeTelemetryClient.layerTest(),
            layerCloud,
            Layer.succeed(WorkflowForge.WorkflowForge, WorkflowForge.unavailable),
          );
          const layerBase = Layer.mergeAll(
            ProcessRunner.layer,
            SqlitePersistence.layerMemory,
            BackgroundPolicy.layer.pipe(Layer.provide(layerHostPower)),
            SecretResolverCore.layer({ drivers: [], secretProviders: Effect.succeed({}) }),
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-carbon4-audit-" }),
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
            Layer.succeed(AnalyticsService, makeTestAnalytics()),
            DocumentText.layer,
            EnvironmentTheme.layer,
            HomeWidgets.layer,
            HostResources.layer,
            ProjectStore.layer,
            ProjectionStoreV2.layer,
            PendingSettleScripts.layer,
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
          const layerMcpSess = McpSessionRegistry.layer.pipe(Layer.provideMerge(layerStores));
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
          ).pipe(Layer.provideMerge(layerMcpSess));
          const layerScDrivers = Layer.mergeAll(
            SourceControlBuiltInDrivers.layer,
            ServerSourceControlHost.layer,
            CheckpointStore.layer,
            WorkspaceFolders.layer,
          ).pipe(Layer.provideMerge(layerVcs));
          const layerSc = Layer.mergeAll(
            SourceControlProviderRegistry.layer,
            PullRequestProviderRegistry.layer,
            IssueTrackerRegistry.layer,
            ProjectEnrichmentService.layer,
          ).pipe(Layer.provideMerge(layerScDrivers));
          const layerRepos = Layer.mergeAll(
            SourceControlRepositoryService.layer,
            IssueTrackerConnections.layer,
            TextGeneration.layer,
          ).pipe(Layer.provideMerge(layerSc));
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
          const layerTasks = Layer.mergeAll(
            VcsStatusBroadcaster.layer.pipe(
              Layer.provide(VcsStatusBroadcaster.layerAutoPullPolicy),
            ),
            TaskFolders.layer,
          ).pipe(Layer.provideMerge(layerGitWf));
          const layerRuntime = RuntimeLayer.layerProduction.pipe(Layer.provideMerge(layerTasks));
          const layerPeers = Layer.mergeAll(
            PeerForwarding.layer,
            PeerThreadRelay.layer,
            HandoffGit.layer,
          ).pipe(
            Layer.provideMerge(PeerMcpClient.layer),
            Layer.provideMerge(PeerLinks.layer),
            Layer.provideMerge(layerRuntime),
          );
          const layerCoreAll = Layer.mergeAll(
            PeerLinkRequests.layer,
            RemoteDelegation.layer,
            ThreadHandoff.layer,
            HandoffImport.layer,
            ThreadIssueService.layer,
            GoldStandardService.layer,
            PullRequestSyncReactor.layer,
            RuntimeLayer.layerEventSink,
          ).pipe(Layer.provideMerge(layerPeers));
          const baseCtx = yield* Layer.build(layerCoreAll);
          const layerPeerDeps = Layer.mergeAll(
            Layer.succeedContext(baseCtx),
            layerMockPeerHttpClient,
            layerPeerLinksStub,
          );
          const layerPeerClients = Layer.mergeAll(PeerMcpClient.layer, PeerThreadRelay.layer).pipe(
            Layer.provide(layerPeerDeps),
          );
          const peerOverridesCtx = yield* Layer.build(
            Layer.mergeAll(
              layerPeerLinksStub,
              layerPeerClients,
              PeerForwarding.layer.pipe(
                Layer.provide(Layer.merge(layerPeerDeps, layerPeerClients)),
              ),
            ),
          );
          const ctx = Context.merge(baseCtx, peerOverridesCtx);
          const sql = Context.get(ctx, SqlClient.SqlClient);
          const fs = Context.get(ctx, FileSystem.FileSystem);
          const config = Context.get(ctx, ServerConfig.ServerConfig);
          yield* fs.makeDirectory(config.stateDir, { recursive: true });
          const projectStore = Context.get(ctx, ProjectStore.ProjectStoreV2);
          const sink = Context.get(ctx, EventSink.EventSinkV2);
          const orchestrator = Context.get(ctx, Orchestrator.OrchestratorV2);
          const threads = Context.get(ctx, ThreadManagementService.ThreadManagementService);
          const schedules = Context.get(ctx, ScheduledTaskService.ScheduledTaskService);
          const sessions = Context.get(ctx, McpSessionRegistry.McpSessionRegistry);
          const peerRelay = Context.get(ctx, PeerThreadRelay.PeerThreadRelay);
          const peerClient = Context.get(ctx, PeerMcpClient.PeerMcpClient);
          const guestShares = Context.get(ctx, GuestShareService.GuestShareService);
          const importer = Context.get(ctx, ThreadImportService.ThreadImportService);
          const legacyImporter = Context.get(ctx, LegacyV1ThreadImporter.LegacyV1ThreadImporter);

          const projectDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-c4-proj-" });
          yield* projectStore.apply({
            type: "project.created",
            eventId: EventId.make("c4:proj"),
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
              title: "Carbon4 Project",
              workspaceRoot: projectDir,
              defaultModelSelection: null,
              scripts: [],
              createdAt: ISO_NOW,
              updatedAt: ISO_NOW,
            },
          });

          const localThread = makeThread(THREAD_ID, NOW, {
            projectId: PROJECT_ID,
            title: "Local Thread",
            providerInstanceId: CODEX,
            modelSelection: MODEL,
            runtimeMode: "full-access",
            interactionMode: "default",
          });
          yield* sink.write({
            events: [
              {
                id: EventId.make("c4:root"),
                type: "thread.created",
                threadId: THREAD_ID,
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: localThread,
              },
              {
                id: EventId.make("c4:root-run"),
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
                id: EventId.make("c4:root-attempt"),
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
            ],
          });

          const localStreamItems = yield* Ws.subscribeOrchestrationV2Thread({
            threadId: THREAD_ID,
          }).pipe(
            Effect.flatMap((s) => s.pipe(Stream.take(1), Stream.runCollect)),
            Effect.provide(Layer.succeedContext(ctx)),
          );
          const encodedLocalItem = yield* encodeStreamItemJson(Array.from(localStreamItems)[0]!);
          peerStreamSnapshotJson = encodedLocalItem
            .replaceAll(THREAD_ID, PEER_THREAD_ID)
            .replaceAll('"interactionMode":"default"', '"interactionMode":"gold-standard"');

          // Mount STAGE1's live McpHttpServer + GuestHttp on the test HTTP server.
          const layerHttp = Layer.mergeAll(
            McpHttpServer.layerMcpTransport(
              Layer.mergeAll(
                McpHttpServer.layerTools,
                McpHttpServer.layerToolSearch,
                McpHttpServer.layerMilestoneEvents,
              ).pipe(Layer.provide(ToolFailures.layer)),
            ).pipe(
              Layer.provide(
                Layer.succeed(McpHttpServer.McpClientAuthenticator)({
                  authenticate: () => Effect.undefined,
                }),
              ),
            ),
            GuestHttp.layer,
          ).pipe(Layer.provide(Layer.succeedContext(ctx)));

          yield* HttpRouter.serve(layerHttp, {
            disableListenLog: true,
            disableLogger: true,
          }).pipe(Layer.provide(Layer.succeedContext(ctx)), Layer.build);

          const serverHttp = yield* HttpClient.HttpClient;
          const issued = yield* sessions.issue({
            threadId: THREAD_ID,
            providerInstanceId: CODEX,
            capabilities: new Set(["orchestration"]),
          });
          const token = issued.config.authorizationHeader.slice("Bearer ".length);

          const callMcp = (id: number, toolName: string, args: Record<string, unknown>) =>
            serverHttp
              .pipe(HttpClient.mapRequest(HttpClientRequest.bearerToken(token)))
              .post("/mcp", {
                headers: {
                  accept: "application/json, text/event-stream",
                  "mcp-method": "tools/call",
                  "mcp-name": toolName,
                  "mcp-protocol-version": "2026-07-28",
                },
                body: HttpBody.text(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    id,
                    method: "tools/call",
                    params: {
                      name: toolName,
                      arguments: args,
                      _meta: {
                        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                        "io.modelcontextprotocol/clientCapabilities": {},
                        "io.modelcontextprotocol/clientInfo": { name: "c4", version: "1.0.0" },
                      },
                    },
                  }),
                  "application/json",
                ),
              })
              .pipe(Effect.flatMap((r) => r.text));

          // ── A. Outgoing peer call clamps interactionMode & T3-Mode-Limit header ──
          outgoingPeerRequests.length = 0;
          const outgoingRes = yield* peerClient.call({
            environmentId: PEER_ENV_ID,
            tool: "t3_thread_launch",
            arguments: {
              interactionMode: "gold-standard",
              nested: { interactionMode: "gold-standard" },
            },
            limits: { runtimeMode: "full-access", interactionMode: "gold-standard" },
            success: OkSchema,
          });
          assert.deepStrictEqual(outgoingRes, { ok: true });
          const outgoingCallReq = outgoingPeerRequests.find((r) =>
            r.body.includes('"method":"tools/call"'),
          );
          assert.isDefined(outgoingCallReq);
          assert.isFalse(outgoingCallReq!.body.includes("gold-standard"));
          assert.isFalse(
            JSON.stringify(outgoingCallReq!.headers).toLowerCase().includes("gold-standard"),
          );

          // ── B. Inbound linked-peer responses via STAGE1's /mcp and PeerThreadRelay ──
          const peerReadText = yield* callMcp(101, "t3_thread_read", {
            environmentId: PEER_ENV_ID,
            threadId: PEER_THREAD_ID,
          });
          const peerListText = yield* callMcp(102, "t3_thread_list", {
            environmentId: PEER_ENV_ID,
            allProjects: true,
          });
          const peerCapsText = yield* callMcp(103, "orchestrator_capabilities", {
            environmentId: PEER_ENV_ID,
          });
          const relayedItems = yield* peerRelay
            .subscribe({
              environmentId: PEER_ENV_ID,
              threadId: PEER_THREAD_ID,
            })
            .pipe(Stream.take(1), Stream.runCollect);
          const relayedFirst = Array.from(relayedItems)[0];

          yield* Effect.log(
            `[CARBON4_PEER_INBOUND] readHasGold=${String(peerReadText.includes('"interactionMode":"gold-standard"'))} ` +
              `listHasGold=${String(peerListText.includes('"interactionMode":"gold-standard"'))} ` +
              `capsHasGold=${String(peerCapsText.includes('"interactionMode":"gold-standard"'))} ` +
              `relayHasGold=${String(JSON.stringify(relayedFirst).includes('"interactionMode":"gold-standard"'))}`,
          );

          assert.include(peerReadText, '"interactionMode":"gold-standard"');
          assert.include(peerListText, '"interactionMode":"gold-standard"');
          assert.include(peerCapsText, '"interactionMode":"gold-standard"');
          assert.include(JSON.stringify(relayedFirst), '"interactionMode":"gold-standard"');

          // ── C. Custom JSON unicode-escape forms across all 6 local SQLite tables + GuestHttp ──
          const createdSched = (yield* schedules.upsert({
            id: TASK_ID,
            title: TrimmedNonEmptyString.make("Carbon4 Escaped Task"),
            prompt: TrimmedNonEmptyString.make("Check escapes"),
            enabled: true,
            schedule: { type: "webhook", signature: null },
            projectId: PROJECT_ID,
            threadId: null,
            workspaceStrategy: { type: "root" },
            modelSelection: MODEL,
            runtimeMode: "full-access",
            interactionMode: "default",
            creationSource: "web",
          })).task;

          const fullEscape =
            "\\u0067\\u006f\\u006c\\u0064\\u002d\\u0073\\u0074\\u0061\\u006e\\u0064\\u0061\\u0072\\u0064";
          const mixedUpperEscape = "\\u0067\\u006F\\u006C\\u0064-\\u0073tandard";

          const threadRows = yield* sql<{ readonly payload_json: string }>`
            SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${THREAD_ID}
          `;
          const escapedThreadPayload = threadRows[0]!.payload_json.replace(
            '"interactionMode":"default"',
            `"interactionMode":"${fullEscape}"`,
          );
          yield* sql`
            UPDATE orchestration_v2_projection_threads
            SET interaction_mode = 'gold-standard',
                payload_json = ${escapedThreadPayload}
            WHERE thread_id = ${THREAD_ID}
          `;
          yield* sql`
            UPDATE orchestration_events
            SET payload_json = replace(payload_json, '"interactionMode":"default"', ${`"interactionMode":"${mixedUpperEscape}"`})
            WHERE stream_id = ${THREAD_ID}
          `;
          yield* sql`
            UPDATE scheduled_tasks
            SET interaction_mode = 'gold-standard'
            WHERE task_id = ${createdSched.id}
          `;
          const rawTaskJson = JSON.stringify({
            ...createdSched,
            interactionMode: "DEFAULT_PLACEHOLDER",
          }).replace('"DEFAULT_PLACEHOLDER"', `"${fullEscape}"`);
          yield* sql`
            INSERT OR REPLACE INTO scheduled_task_webhook_pending (
              delivery_id, task_id, coalesce_key, due_at, state, task_json, request_json, delivery_ids_json
            ) VALUES (
              'delivery:c4-esc', ${createdSched.id}, 'coalesce:c4', 1,
              'pending', ${rawTaskJson},
              '{"method":"POST","path":"/api/hooks/x/y","query":"","headers":{},"bodyText":"{}"}',
              '["delivery:c4-esc"]'
            )
          `;

          const localProj = yield* threads.getThreadProjection(THREAD_ID);
          assert.strictEqual(localProj.thread.interactionMode, "default");
          const decodedEscapedPending = yield* decodePendingTask(rawTaskJson);
          assert.strictEqual(decodedEscapedPending.interactionMode, "default");
          const encodedPending = yield* encodePendingTask({
            ...createdSched,
            interactionMode: "gold-standard",
          } as ScheduledTask);
          assert.isFalse(encodedPending.includes("gold-standard"));

          // GuestShareService + GuestHttp /api/guest/redeem & /api/guest/stream on raw-SQLite gold-standard thread
          const shareCreated = yield* guestShares.create({ threadId: THREAD_ID });
          const fragment = shareCreated.url.slice(shareCreated.url.indexOf("#") + 1);
          const redeemRes = yield* serverHttp.post(`${GUEST_ROUTE_PREFIX}/redeem`, {
            body: HttpBody.text(
              JSON.stringify({
                credential: fragment,
                name: "Carbon4 Guest",
              }),
              "application/json",
            ),
          });
          assert.strictEqual(redeemRes.status, 204);
          const setCookie = redeemRes.headers["set-cookie"] ?? "";
          const cookiePair = setCookie.split(";")[0] ?? "";
          const guestStreamRes = yield* serverHttp.execute(
            HttpClientRequest.get(
              `${GUEST_ROUTE_PREFIX}/stream?share=${encodeURIComponent(shareCreated.share.id)}`,
            ).pipe(HttpClientRequest.setHeader("cookie", cookiePair)),
          );
          assert.strictEqual(guestStreamRes.status, 200);
          const guestFirstChunk = yield* guestStreamRes.stream.pipe(
            Stream.take(1),
            Stream.runCollect,
            Effect.map((chunks) => Buffer.concat(Array.from(chunks)).toString("utf8")),
          );
          assert.isFalse(guestFirstChunk.toLowerCase().includes("gold-standard"));

          // ── D. While-off write paths: v2 import, subagent projection, fork, create, turn start ──
          const importedRes = yield* importer.importThread({
            source: {
              environmentId: PEER_ENV_ID,
              threadId: ThreadId.make("thread:carbon4-import-src"),
              handoffId: "carbon4-import-gold",
            },
            projectId: PROJECT_ID,
            title: TrimmedNonEmptyString.make("Imported Gold Thread"),
            modelSelection: MODEL,
            runtimeMode: "full-access",
            interactionMode: "gold-standard",
            linkOrigin: undefined,
            messages: [
              {
                role: "user",
                text: "Prior message",
                createdAt: ISO_NOW,
              },
            ],
          });
          const importedRows = yield* sql<{
            readonly interaction_mode: string;
            readonly payload_json: string;
          }>`SELECT interaction_mode, payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${importedRes.threadId}`;
          assert.strictEqual(importedRows[0]?.interaction_mode, "default");
          assert.isFalse((importedRows[0]?.payload_json ?? "").includes("gold-standard"));

          const subChild = makeSubagentChildThread({
            parentThread: { ...localThread, interactionMode: "gold-standard" },
            childThreadId: ThreadId.make("thread:carbon4-subchild"),
            parentNodeId: NODE_ID,
            activeProviderThreadId: null,
            providerInstanceId: CODEX,
            modelSelection: MODEL,
            title: "Subagent",
            now: NOW,
            createdBy: "agent",
            creationSource: "mcp",
          });
          assert.strictEqual(subChild.interactionMode, "default");
          void ProviderDriverKind;

          const createdDirectId = ThreadId.make("thread:carbon4-direct-create");
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("c4:direct-create"),
            threadId: createdDirectId,
            projectId: PROJECT_ID,
            title: TrimmedNonEmptyString.make("Direct Create Gold"),
            modelSelection: MODEL,
            runtimeMode: "full-access",
            interactionMode: "gold-standard",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          const prepPtId = ProviderThreadId.make("pt:c4-preparing");
          yield* sink.write({
            events: [
              {
                id: EventId.make("c4:direct-preparing-pt"),
                type: "provider-thread.updated",
                threadId: createdDirectId,
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: makeProviderThread(createdDirectId, prepPtId, NOW),
              },
              {
                id: EventId.make("c4:direct-preparing-run"),
                type: "run.created",
                threadId: createdDirectId,
                runId: RunId.make("run:c4-preparing"),
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: makeRun(createdDirectId, RunId.make("run:c4-preparing"), NOW, {
                  providerInstanceId: CODEX,
                  modelSelection: MODEL,
                  providerThreadId: prepPtId,
                  rootNodeId: NodeId.make("node:c4-preparing"),
                  activeAttemptId: RunAttemptId.make("attempt:c4-preparing"),
                  status: "preparing",
                }),
              },
            ],
          });
          yield* orchestrator
            .dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("c4:direct-turn"),
              threadId: createdDirectId,
              messageId: MessageId.make("msg:c4-turn"),
              text: "Verify claim",
              attachments: [],
              dispatchMode: { type: "queue_after_active" },
              createdBy: "user",
              creationSource: "web",
            })
            .pipe(Effect.provideService(GoldStandardDowngradeNoticeRequested, true));
          const directRows = yield* sql<{
            readonly interaction_mode: string;
            readonly payload_json: string;
          }>`SELECT interaction_mode, payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${createdDirectId}`;
          assert.strictEqual(directRows[0]?.interaction_mode, "default");
          assert.isFalse((directRows[0]?.payload_json ?? "").includes("gold-standard"));

          // Turn asked in gold-standard downgrades to default and emits GOLD_STANDARD_DISABLED_NOTICE.
          const afterTurnProj = yield* threads.getThreadProjection(createdDirectId);
          const noticeItems = afterTurnProj.turnItems.filter((item) =>
            JSON.stringify(item).includes("Gold Standard mode is off on this server"),
          );
          assert.isAtLeast(noticeItems.length, 1);
          for (const attempt of afterTurnProj.attempts) {
            if (attempt.startedModes !== undefined && attempt.startedModes !== null) {
              assert.strictEqual(attempt.startedModes.interactionMode, "default");
            }
          }

          // Direct set interactionMode to gold-standard is refused while off.
          const setGoldExit = yield* orchestrator
            .dispatch({
              type: "thread.interaction-mode.set",
              commandId: CommandId.make("c4:set-gold"),
              threadId: createdDirectId,
              interactionMode: "gold-standard",
            })
            .pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(setGoldExit));

          // GONE gate reachability probes (M11 fork, M18 legacy v1 import, M19 scheduled runNow, M06 MCP caller shell):
          const forkedId = ThreadId.make("thread:carbon4-forked-from-raw-gold");
          yield* orchestrator.dispatch({
            type: "thread.fork",
            commandId: CommandId.make("c4:fork-raw-gold"),
            sourceThreadId: THREAD_ID,
            targetThreadId: forkedId,
            sourcePoint: { type: "run", runId: RUN_ID },
            createdBy: "user",
            creationSource: "web",
          });
          const forkedRows = yield* sql<{
            readonly interaction_mode: string;
            readonly payload_json: string;
          }>`SELECT interaction_mode, payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${forkedId}`;
          assert.strictEqual(forkedRows[0]?.interaction_mode, "default");
          assert.isFalse((forkedRows[0]?.payload_json ?? "").includes("gold-standard"));

          const legacyId = ThreadId.make("thread:carbon4-legacy-v1-gold");
          yield* sql`
            INSERT OR IGNORE INTO projection_projects (
              project_id, title, workspace_root, scripts_json, created_at, updated_at
            ) VALUES (
              'project:c4-legacy', 'Legacy C4', ${projectDir}, '[]', ${ISO_NOW}, ${ISO_NOW}
            )
          `;
          yield* sql`
            INSERT OR REPLACE INTO projection_threads (
              thread_id, project_id, title, model_selection_json, runtime_mode,
              interaction_mode, created_at, updated_at
            ) VALUES (
              ${legacyId}, 'project:c4-legacy', 'Legacy C4 Thread',
              '{"instanceId":"codex","model":"gpt-5.4"}', 'full-access', 'gold-standard',
              ${ISO_NOW}, ${ISO_NOW}
            )
          `;
          yield* legacyImporter.reconcileShells;
          const legacyV2Rows = yield* sql<{
            readonly interaction_mode: string;
            readonly payload_json: string;
          }>`SELECT interaction_mode, payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${legacyId}`;
          assert.strictEqual(legacyV2Rows[0]?.interaction_mode, "default");
          assert.isFalse((legacyV2Rows[0]?.payload_json ?? "").includes("gold-standard"));

          const runNowRes = yield* schedules.runNow({ id: createdSched.id }).pipe(Effect.option);
          if (Option.isSome(runNowRes) && runNowRes.value.task.threadId !== null) {
            const schedThreadRows = yield* sql<{
              readonly interaction_mode: string;
              readonly payload_json: string;
            }>`SELECT interaction_mode, payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${runNowRes.value.task.threadId}`;
            assert.strictEqual(schedThreadRows[0]?.interaction_mode, "default");
            assert.isFalse((schedThreadRows[0]?.payload_json ?? "").includes("gold-standard"));
          }

          const rawCallerGoldToolResp = yield* callMcp(199, "t3_gold_standard", {
            action: "status",
            runId: "gs:none",
          });
          assert.isFalse(rawCallerGoldToolResp.includes('"phase":"verified"'));
          assert.isTrue(
            rawCallerGoldToolResp.includes("error") || rawCallerGoldToolResp.includes("isError"),
          );

          void HttpServerResponse;
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer, NodeCrypto.layer),
        ),
      ),
  );
});
