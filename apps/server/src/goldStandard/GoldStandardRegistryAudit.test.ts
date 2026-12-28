// Registry-driven audit: seed raw gold-standard rows into all six SQLite tables and walk WS, HTTP, and MCP registries.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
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
  NodeId,
  PositiveInt,
  ProjectId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
} from "@t3tools/contracts/environment";
import {
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
} from "@t3tools/contracts/environmentHttp";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as SecretResolverCore from "@t3tools/secret-provider-core/server/SecretResolver";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import { createGoldStandardRun } from "@t3tools/shared/goldStandard";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";
import { makeRun, makeThread } from "../../testkit/PersistenceFixtures.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as CloudManagedEndpointRuntime from "../cloud/ManagedEndpointRuntime.ts";
import * as ServerConfig from "../config.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EnvironmentThemeService from "../environmentTheme.ts";
import * as GitManager from "../git/GitManager.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as HomeWidgets from "../homeWidgets.ts";
import * as ServerHttp from "../http.ts";
import * as IssueService from "../issue/IssueService.ts";
import * as IssueTrackerConnections from "../issue/IssueTrackerConnections.ts";
import * as IssueTrackerRegistry from "../issue/IssueTrackerRegistry.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as ToolFailures from "../mcp/ToolFailures.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import {
  DispatchModeLimit,
  type DispatchModeRefusal,
} from "../orchestration-v2/DispatchModeLimit.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as OrchestrationHttp from "../orchestration-v2/http.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as PendingSettleScripts from "../orchestration-v2/PendingSettleScripts.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as PullRequestSyncReactor from "../orchestration-v2/PullRequestSyncReactor.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import { encodeThreadHistoryCursor } from "../orchestration-v2/threadHistoryPaging.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as HandoffGit from "../peer/handoff/HandoffGit.ts";
import * as HandoffImport from "../peer/handoff/HandoffImport.ts";
import * as ThreadHandoff from "../peer/handoff/ThreadHandoff.ts";
import * as LinkThreadHttp from "../peer/linkThreadHttp.ts";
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
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as ProjectHttp from "../project/http.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as PullRequestHttp from "../pullRequest/http.ts";
import * as PullRequestProviderRegistry from "../pullRequest/PullRequestProviderRegistry.ts";
import * as PullRequestReadCache from "../pullRequest/PullRequestReadCache.ts";
import * as PullRequestReviewGuideService from "../pullRequest/PullRequestReviewGuideService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as NativeTelemetryClient from "../resourceTelemetry/NativeTelemetryClient.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { decodePendingTask } from "../scheduledTasks/webhookDedupe.ts";
import * as RpcInstrumentation from "../observability/RpcInstrumentation.ts";
import * as ServerRuntimeStartup from "../serverRuntimeStartup.ts";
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
import * as Ws from "../ws.ts";
import * as GoldStandardService from "./GoldStandardService.ts";

const ISO_NOW = IsoDateTime.make("2026-12-27T21:00:00.000Z");
const NOW = DateTime.makeUnsafe(ISO_NOW);
const CODEX = ProviderInstanceId.make("codex");
const MODEL = { instanceId: CODEX, model: "gpt-5.4" };

const PROJECT_ID = ProjectId.make("project:gold-reg-audit");
const THREAD_ID = ThreadId.make("thread:gold-reg-root");
const CHILD_THREAD_ID = ThreadId.make("thread:gold-reg-child");
const PLAN_CALLER_ID = ThreadId.make("thread:gold-reg-plan-caller");
const LEGACY_THREAD_ID = ThreadId.make("thread:gold-reg-legacy");
const RUN_ID = RunId.make("run:gold-reg-root");
const PLAN_RUN_ID = RunId.make("run:gold-reg-plan");
const ATTEMPT_ID = RunAttemptId.make("attempt:gold-reg-root");
const NODE_ID = NodeId.make("node:gold-reg-root");
const PLAN_NODE_ID = NodeId.make("node:gold-reg-plan");
const CHILD_NODE_ID = NodeId.make("node:gold-reg-child");
const ITEM_ID = TurnItemId.make("item:gold-reg-root");
const PROVIDER_THREAD_ID = ProviderThreadId.make("pt:gold-reg-root");
const SCHEDULED_TASK_ID = ScheduledTaskId.make("sched:gold-reg-task");

const containsGoldStandard = (value: unknown): boolean => {
  try {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return text !== undefined && text.toLowerCase().includes("gold-standard");
  } catch {
    return String(value).toLowerCase().includes("gold-standard");
  }
};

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

const layerPeerLinkAuth = Layer.succeed(
  EnvironmentAuth.EnvironmentAuth,
  EnvironmentAuth.EnvironmentAuth.of({
    authenticateMcpClient: () =>
      Effect.succeed({
        clientId: "peer-audit-client",
        peerLink: true,
        linkExpiresAt: undefined,
      }),
  } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
);

class AuditedHttpApi extends HttpApi.make("environment")
  .add(EnvironmentHttpApi.groups.orchestration)
  .add(EnvironmentHttpApi.groups.metadata)
  .add(EnvironmentHttpApi.groups.projects)
  .add(EnvironmentHttpApi.groups.pullRequests) {}

const buildSeededToolArgs = (
  schema:
    | {
        readonly properties?: Record<
          string,
          { readonly type?: string; readonly enum?: ReadonlyArray<string> }
        >;
        readonly required?: ReadonlyArray<string>;
      }
    | undefined,
  envId: EnvironmentId,
): Record<string, unknown> => {
  const args: Record<string, unknown> = {};
  const props = schema?.properties ?? {};
  const required = new Set(schema?.required ?? []);
  for (const [key, def] of Object.entries(props)) {
    if (key === "threadId" || key === "targetThreadId" || key === "parentThreadId") {
      args[key] = THREAD_ID;
    } else if (key === "taskId") {
      args[key] = CHILD_THREAD_ID;
    } else if (key === "scheduledTaskId") {
      args[key] = SCHEDULED_TASK_ID;
    } else if (key === "projectId") {
      args[key] = PROJECT_ID;
    } else if (key === "runId") {
      args[key] = RUN_ID;
    } else if (key === "itemId") {
      args[key] = ITEM_ID;
    } else if (key === "environmentId") {
      args[key] = envId;
    } else if (key === "timeoutMs") {
      args[key] = 1;
    } else if (key === "action" && def?.enum && def.enum.length > 0) {
      args[key] = def.enum.includes("list")
        ? "list"
        : def.enum.includes("get")
          ? "get"
          : def.enum.includes("read")
            ? "read"
            : def.enum.includes("status")
              ? "status"
              : def.enum[0];
    } else if (required.has(key)) {
      if (def?.enum && def.enum.length > 0) args[key] = def.enum[0];
      else if (def?.type === "boolean") args[key] = false;
      else if (def?.type === "number" || def?.type === "integer") args[key] = 1;
      else if (def?.type === "array") args[key] = [];
      else if (def?.type === "object") args[key] = {};
      else args[key] = "audit";
    }
  }
  return args;
};

const excludeAll = (entries: ReadonlyArray<string>, reason: string): Record<string, string> =>
  Object.fromEntries(entries.map((entry) => [entry, reason]));

/**
 * Bidirectional registry coverage check (W-B):
 * - Every registered method MUST be called OR explicitly excluded with a reason.
 * - Every excluded entry MUST still exist in the live registry and NOT have been called.
 */
const assertRegistryCoverage = (
  kind: "mcp" | "ws" | "http",
  registered: ReadonlyArray<string>,
  called: ReadonlySet<string>,
  excluded: Readonly<Record<string, string>>,
): void => {
  const registeredSet = new Set(registered);
  const unaccounted = registered.filter((name) => !called.has(name) && !(name in excluded));
  const stale = Object.keys(excluded).filter((name) => !registeredSet.has(name));
  const overlap = Object.keys(excluded).filter((name) => called.has(name));
  assert.deepStrictEqual(
    unaccounted,
    [],
    `Unaccounted ${kind} methods neither called nor excluded: ${JSON.stringify(unaccounted)}`,
  );
  assert.deepStrictEqual(
    stale,
    [],
    `Stale ${kind} exclusions no longer in live registry: ${JSON.stringify(stale)}`,
  );
  assert.deepStrictEqual(
    overlap,
    [],
    `Overlapping ${kind} exclusions that were already called: ${JSON.stringify(overlap)}`,
  );
};

const UNREACHABLE_MCP_TOOLS: Readonly<Record<string, string>> = {
  request_secret: "Blocks waiting for interactive user secret prompt outside headless audit.",
  send_to_user: "Sends interactive user-facing chat prompt outside headless audit.",
};

const UNREACHABLE_WS_METHODS: Readonly<Record<string, string>> = {
  ...excludeAll(
    [
      "orchestration.getTurnDiff",
      "orchestration.getFullThreadDiff",
      "orchestration.searchThread",
      "orchestration.searchThreadStream",
      "orchestration.getWorktreeThreadIds",
      "orchestration.getWorkflowScript",
      "orchestration.getNativeChildWork",
      "orchestration.stopWorkflow",
      "orchestration.stopSubtasks",
      "orchestration.forceStopThread",
      "orchestration.launchThread",
      "orchestration.subscribePromptSuggestion",
    ],
    "Requires live git diff, provider runtime, workflow runner, or prompt suggestion service.",
  ),
  ...excludeAll(
    [
      "projects.listEntries",
      "projects.listIgnoredFiles",
      "projects.readFile",
      "projects.searchContents",
      "projects.searchEntries",
      "projects.writeFile",
      "projects.mutate",
      "projects.ensureScratch",
      "projects.createNew",
      "projects.createFromThread",
      "threads.moveWorkspace",
      "shell.openInEditor",
      "filesystem.browse",
      "filesystem.getMetadata",
      "workspace.listFolders",
      "workspace.scanFolders",
      "workspace.taskFolder",
      "workspace.addTaskFolderRepository",
      "workspace.layoutCommands",
      "workspace.approveLayoutCommands",
    ],
    "Requires host filesystem/editor/workspace services outside in-memory audit harness.",
  ),
  ...excludeAll(
    [
      "agentSessions.scan",
      "agentSessions.import",
      "assets.createUrl",
      "assets.persistChatAttachments",
      "attachments.createUploadUrl",
      "attachments.delete",
      "mcpApps.callTool",
      "mcpApps.toolInfo",
      "mcpApps.readResource",
      "mcpApps.updateModelContext",
      "mcpGateway.servers",
      "mcpGateway.serverIcons",
      "mcpGateway.signIn.start",
      "mcpGateway.signIn.complete",
      "mcpGateway.signOut",
    ],
    "Requires local agent session scanner, asset/attachment storage, or external MCP gateway.",
  ),
  ...excludeAll(
    [
      "provider.uploadFeedback",
      "provider.mcpSignIn.start",
      "provider.mcpSignIn.complete",
      "provider.auth.start",
      "provider.consumeResetCredit",
      "provider.auth.complete",
      "provider.chatgpt.reconnect-profile",
      "provider.chatgpt.import-profile",
      "provider.chatgpt.handoff.subscribe",
      "provider.auth.respond",
      "provider.auth.cancel",
      "provider.auth.removeMethod",
      "provider.auth.logout",
      "provider.auth.subscribe",
      "provider.install.start",
      "provider.install.cancel",
      "provider.install.subscribe",
      "provider.install.remove",
    ],
    "Requires external provider auth, OAuth, ChatGPT profile, or package installer runtime.",
  ),
  ...excludeAll(
    [
      "vcs.pull",
      "vcs.refreshStatus",
      "vcs.refreshBranch",
      "vcs.listRefs",
      "vcs.createWorktree",
      "vcs.removeWorktree",
      "vcs.createRef",
      "vcs.switchRef",
      "vcs.init",
      "git.runStackedAction",
      "git.resolvePullRequest",
      "git.preparePullRequestThread",
      "review.getBranchCommits",
      "review.getDiffPreview",
      "review.getDiffFileContents",
      "subscribeVcsStatus",
      "subscribeVcsBranch",
      "subscribeWorktreeSetup",
      "worktreeSetup.cancel",
      "projectClone.start",
      "projectClone.cancel",
      "projectClone.retry",
      "subscribeProjectClones",
      "sourceControl.lookupRepository",
      "sourceControl.cloneRepository",
      "sourceControl.publishRepository",
      "sourceControl.publishHost",
      "sourceControl.signInStart",
      "sourceControl.signInWait",
      "sourceControl.signInCancel",
      "sourceControl.appAccess",
      "sourceControl.starred",
      "sourceControl.star",
    ],
    "Requires live git repository, remote forge, or worktree/clone background subsystem.",
  ),
  ...excludeAll(
    [
      "terminal.open",
      "terminal.attach",
      "terminal.observe",
      "terminal.write",
      "terminal.resize",
      "terminal.clear",
      "terminal.close",
      "subscribeTerminalMetadata",
      "preview.open",
      "preview.resize",
      "preview.adjust",
      "preview.close",
      "preview.list",
      "preview.clearProfile",
      "preview.reportProfiles",
      "preview.reportStatus",
      "preview.stopLocalServer",
      "subscribePreviewEvents",
      "subscribeHtmlPreviewTheme",
      "device.configure",
      "device.list",
      "device.testHost",
      "device.easAccount",
      "device.simlockIdentity",
      "device.open",
      "device.close",
      "device.shutdown",
      "device.detail",
      "device.action",
      "subscribeDeviceState",
    ],
    "Requires PTY terminal, Chromium preview browser, or DeviceHub simulator runtime.",
  ),
  ...excludeAll(
    [
      "server.probe",
      "server.getConfig",
      "server.getNpmRelease",
      "server.refreshProviders",
      "tools.list",
      "tools.agentMcpServers",
      "server.getProviderRuntimeModeLimits",
      "server.updateProvider",
      "server.updateServer",
      "server.updateServerWithProgress",
      "server.commitDesktopUpdate",
      "server.upsertKeybinding",
      "server.removeKeybinding",
      "server.runStorageCleanup",
      "server.getStorageCleanupReport",
      "server.getModelRoutingStatus",
      "server.runModelRoutingAction",
      "server.getDatabaseStorage",
      "server.reclaimDatabaseSpace",
      "server.discoverSourceControl",
      "server.checkSecretSource",
      "server.searchAcpRegistry",
      "server.prepareAcpRegistryAgent",
      "server.uninstallAcpRegistryManagedBinary",
      "server.acceptAcpRegistryUrlAuth",
      "server.listAcpRegistrySessions",
      "server.importAcpRegistrySession",
      "server.deleteAcpRegistrySession",
      "server.listAcpRegistryProviders",
      "server.setAcpRegistryProvider",
      "server.disableAcpRegistryProvider",
      "server.logoutAcpRegistry",
      "server.getTraceDiagnostics",
      "server.getProcessDiagnostics",
      "server.getHostResources",
      "server.getProcessResourceHistory",
      "server.getResourceTelemetryHistory",
      "server.retryResourceTelemetry",
      "server.checkOtlpEndpoint",
      "server.setTelemetryTier",
      "server.reportClientError",
      "server.listTextGeneratorModels",
      "server.prepareTriage",
      "server.signalProcess",
      "server.reportClientActivity",
      "server.getUsageSummary",
      "server.refreshUsageRates",
      "subscribeDiscoveredLocalServers",
      "subscribeServerConfig",
      "subscribeServerLifecycle",
      "subscribeAuthAccess",
      "subscribeResourceTelemetry",
    ],
    "Requires host lifecycle, ACP registry, updater, keybindings, or OS telemetry services.",
  ),
  ...excludeAll(
    [
      "peerLinks.list",
      "peerLinks.names",
      "peerLinks.link",
      "peerLinks.unlink",
      "peerLinks.answerRequest",
      "peerLinks.subscribeThread",
      "peerLinks.threadHistoryPage",
      "peerLinks.threadItem",
      "peerLinks.pairClient",
      "peerLinks.pairLink",
      "threadHandoff.options",
      "threadHandoff.start",
      "threadHandoff.cancel",
      "threadHandoff.adopt",
      "cloud.getRelayClientStatus",
      "cloud.installRelayClient",
      "workflows.subscribe",
      "workflows.counts",
      "workflows.get",
      "workflows.about",
      "workflows.answer",
      "workflows.resume",
      "workflows.cancel",
      "workflows.getDefinition",
      "workflows.saveDefinition",
      "workflows.deleteDefinition",
      "homeWidgets.subscribe",
      "homeWidgets.delete",
      "homeWidgets.applyEdits",
      "scheduledTasks.delete",
      "scheduledTasks.runNow",
      "scheduledTasks.getWebhookDelivery",
      "secrets.answerRequest",
      "secrets.storePasted",
      "agentFeedback.answerRequest",
      "guestShare.create",
      "threadShare.publish",
      "threadShare.list",
      "threadShare.update",
      "threadShare.revoke",
      "threadShare.feedback",
    ],
    "Requires external peer link, relay, workflow engine, secret prompt, or share service.",
  ),
  ...excludeAll(
    [
      "pullRequests.list",
      "pullRequests.listStats",
      "pullRequests.filterOptions",
      "pullRequests.summary",
      "pullRequests.routing",
      "pullRequests.routingIdentity",
      "pullRequests.stack",
      "pullRequests.linkedThreads",
      "pullRequests.detail",
      "pullRequests.preview",
      "pullRequests.checks",
      "pullRequests.activity",
      "pullRequests.artifacts",
      "pullRequests.reviewGuide",
      "pullRequests.generateReviewGuide",
      "pullRequests.threadComments",
      "pullRequests.diffFileContents",
      "pullRequests.filesViewed",
      "pullRequests.changeBreakdown",
      "pullRequests.setFilesViewed",
      "pullRequests.runAction",
      "pullRequests.update",
      "pullRequests.comment",
      "pullRequests.updateComment",
      "pullRequests.submitReview",
      "pullRequests.replyToThread",
      "pullRequests.setThreadResolution",
      "pullRequests.setReaction",
      "pullRequests.invalidate",
      "pullRequests.reportState",
      "pullRequests.subscribeRefreshes",
      "pullRequests.subscribeLinkedThreadRefreshes",
      "pullRequests.reviewerCandidates",
      "pullRequests.requestReviewers",
      "pullRequests.labelCandidates",
      "pullRequests.setLabels",
      "issues.list",
      "issues.detail",
      "issues.summaries",
      "issues.comments",
      "issues.templates",
      "issues.candidates",
      "issues.create",
      "issues.comment",
      "issues.update",
      "issues.setState",
      "issues.react",
      "issues.linkedThreads",
      "issueTrackers.list",
      "issueTrackers.connect",
      "issueTrackers.bindProject",
    ],
    "Requires external GitHub/Linear/Jira forge API credentials outside headless audit.",
  ),
};

const UNREACHABLE_HTTP_ROUTES: Readonly<Record<string, string>> = {
  ...excludeAll(
    [
      "GET /api/auth/session",
      "POST /api/auth/browser-session",
      "POST /oauth/token",
      "POST /api/auth/websocket-ticket",
      "POST /api/auth/websocket-ticket/:use",
      "POST /api/auth/pairing-token",
      "POST /api/auth/pairing-links/revoke",
      "POST /api/auth/clients/revoke",
      "POST /api/auth/connect-devices/approve",
      "POST /api/auth/connect-devices/revoke",
      "POST /api/auth/clients/revoke-others",
      "GET /.well-known/oauth-protected-resource",
      "GET /.well-known/oauth-protected-resource/mcp",
      "GET /.well-known/oauth-authorization-server",
      "POST /oauth/mcp/register",
      "GET /oauth/mcp/authorize",
      "POST /oauth/mcp/approval",
      "POST /oauth/mcp/decision",
      "POST /oauth/mcp/token",
      "POST /oauth/mcp/revoke",
    ],
    "Auth/OAuth session endpoints require AuthHttp/McpOAuth layers; never read stored modes.",
  ),
  ...excludeAll(
    [
      "POST /api/preview/open",
      "POST /api/peer-link/client-pairing",
      "POST /api/hooks/:hookId/:token",
      "PUT /api/hooks/:hookId/:token",
      "PATCH /api/hooks/:hookId/:token",
      "GET /api/hooks/:hookId/:token",
    ],
    "Requires Preview/PeerPairing/WebhookRelay layers outside audit harness.",
  ),
  ...excludeAll(
    [
      "GET /api/voice/synthesis/:provider/models",
      "POST /api/voice/synthesis/:provider/stream",
      "POST /api/voice/synthesis/timings",
      "POST /api/voice/synthesis/math",
      "POST /api/voice/synthesis/local/prepare",
      "POST /api/voice/synthesis/local/models/download",
      "POST /api/voice/synthesis/local/models/cancel",
      "POST /api/voice/synthesis/local/models/link",
      "POST /api/voice/synthesis/local/models/remove",
      "GET /api/voice/cloud/keys",
      "POST /api/voice/cloud/:provider/key",
      "POST /api/voice/cloud/openrouter/sign-in",
      "POST /api/voice/cloud/openrouter/sign-in/code",
      "POST /api/voice/cloud/openrouter/sign-in/status",
      "GET /api/voice/cloud/openrouter/callback",
      "GET /api/voice/cloud/openrouter/models",
      "POST /api/voice/cloud/:provider/transcribe",
      "GET /api/voice/status",
      "POST /api/voice/models/prepare",
      "POST /api/voice/models/unload",
      "GET /api/voice/models",
      "POST /api/voice/models/download",
      "POST /api/voice/models/select",
      "POST /api/voice/models/cancel",
      "POST /api/voice/models/remove",
      "POST /api/voice/models/link",
      "POST /api/voice/acceleration",
      "POST /api/voice/model-unload-timeout",
      "POST /api/voice/transcribe",
      "POST /api/voice/post-process",
    ],
    "Speech synthesis/transcription endpoints require external/local voice model runtimes.",
  ),
  ...excludeAll(
    [
      "POST /api/connect/link-proof",
      "POST /api/connect/relay-config",
      "GET /api/connect/link-state",
      "POST /api/connect/reachability",
      "POST /api/connect/unlink",
      "POST /api/connect/preferences",
      "POST /api/connect/live-activity-preference",
      "POST /api/t3-connect/health",
      "POST /api/t3-connect/mint-credential",
      "POST /api/v1/push/devices/register",
      "POST /api/v1/push/live-activities/register",
      "POST /api/v1/push/devices/unregister",
      "GET /api/v1/push/status",
      "POST /api/v1/push/test",
    ],
    "T3 Connect relay and APNs/FCM push endpoints require cloud relay/push credentials.",
  ),
};

describe("Gold Standard registry-driven leak audit", () => {
  it("enforces bidirectional registry coverage (unaccounted method or stale exclusion fails red)", () => {
    assertRegistryCoverage("ws", ["a", "b"], new Set(["a"]), { b: "excluded" });
    assert.throws(
      () => assertRegistryCoverage("ws", ["a", "b", "c"], new Set(["a"]), { b: "excluded" }),
      /Unaccounted ws methods/,
    );
    assert.throws(
      () =>
        assertRegistryCoverage("http", ["GET /a"], new Set(["GET /a"]), {
          "GET /gone": "stale",
        }),
      /Stale http exclusions/,
    );
    assert.throws(
      () => assertRegistryCoverage("mcp", ["tool_a"], new Set(["tool_a"]), { tool_a: "dup" }),
      /Overlapping mcp exclusions/,
    );
  });

  it.live(
    "walks live MCP, WS, and HTTP registries over raw-SQL gold-standard storage and leaks nothing in responses, refusals, or telemetry",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const capturedTelemetry: Array<{
            readonly event: string;
            readonly properties: Readonly<Record<string, unknown>> | undefined;
          }> = [];
          const capturedRefusals: Array<{ readonly source: string; readonly text: string }> = [];
          const leaks: Array<{ readonly source: string; readonly sample: string }> = [];

          const inspectOutput = (source: string, value: unknown) => {
            if (containsGoldStandard(value)) {
              const raw = typeof value === "string" ? value : JSON.stringify(value);
              leaks.push({ source, sample: raw.slice(0, 240) });
            }
          };

          const layerAnalytics = Layer.succeed(
            AnalyticsService,
            makeTestAnalytics((event, properties) =>
              Effect.sync(() => {
                capturedTelemetry.push({ event, properties });
                return true;
              }),
            ),
          );

          const layerRootFor = Layer.mergeAll(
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

          const layerBaseFor = Layer.mergeAll(
            ProcessRunner.layer,
            SqlitePersistence.layerMemory,
            BackgroundPolicy.layer.pipe(Layer.provide(layerHostPowerMonitor)),
            SecretResolverCore.layer({ drivers: [], secretProviders: Effect.succeed({}) }),
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-gold-registry-audit-" }),
          ).pipe(Layer.provideMerge(layerRootFor));

          const layerSecretsFor = Layer.mergeAll(
            ServerSecretStore.layer,
            VcsProcess.layer,
            WorkspacePaths.layer,
            T3ProjectFileLoader.layer,
          ).pipe(Layer.provideMerge(layerBaseFor));

          const layerIdentityAndStoresFor = Layer.mergeAll(
            ServerEnvironment.layer,
            AssetSigner.layer,
            layerAnalytics,
            DocumentText.layer,
            EnvironmentThemeService.layer,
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
          ).pipe(Layer.provideMerge(layerSecretsFor));

          const layerMcpSessions = McpSessionRegistry.layer.pipe(
            Layer.provideMerge(layerIdentityAndStoresFor),
          );

          const layerVcsFor = Layer.mergeAll(
            ServerBrowser.layer,
            GitVcsDriver.layer,
            VcsDriverRegistry.layer,
            Layer.effect(DeviceService.DeviceService, DeviceService.makeWithHosts(new Map())),
            Layer.effect(
              TerminalManager.TerminalManager,
              Effect.flatMap(ServerConfig.ServerConfig, (config) =>
                TerminalManager.makeWithOptions({
                  logsDir: config.terminalLogsDir,
                  ptyAdapter: { spawn: () => Effect.die("unused pty") },
                }),
              ),
            ),
          ).pipe(Layer.provideMerge(layerMcpSessions));

          const layerSourceControlDriversFor = Layer.mergeAll(
            SourceControlBuiltInDrivers.layer,
            ServerSourceControlHost.layer,
            CheckpointStore.layer,
            WorkspaceFolders.layer,
          ).pipe(Layer.provideMerge(layerVcsFor));

          const layerSourceControlFor = Layer.mergeAll(
            SourceControlProviderRegistry.layer,
            PullRequestProviderRegistry.layer,
            IssueTrackerRegistry.layer,
            ProjectEnrichmentService.layer,
          ).pipe(Layer.provideMerge(layerSourceControlDriversFor));

          const layerReposFor = Layer.mergeAll(
            SourceControlRepositoryService.layer,
            IssueTrackerConnections.layer,
            TextGeneration.layer,
          ).pipe(Layer.provideMerge(layerSourceControlFor));

          const layerProjectsAndGitFor = Layer.mergeAll(
            ProjectCloneTracker.layer,
            RuntimeLayer.layerProjectSetupScriptRunner,
          ).pipe(Layer.provideMerge(layerReposFor));

          const layerGitAndProjectServiceFor = RuntimeLayer.layerProjectService.pipe(
            Layer.provideMerge(layerProjectsAndGitFor),
          );

          const layerPullRequestsAndIssuesFor = Layer.mergeAll(
            PullRequestService.layer,
            IssueService.layer,
          ).pipe(Layer.provideMerge(layerGitAndProjectServiceFor));

          const layerGitFor = Layer.mergeAll(
            GitManager.layer,
            PullRequestReviewGuideService.layer,
          ).pipe(Layer.provideMerge(layerPullRequestsAndIssuesFor));

          const layerGitWorkflowFor = GitWorkflowService.layer.pipe(
            Layer.provideMerge(layerGitFor),
          );

          const layerVcsStatusAndTasksFor = Layer.mergeAll(
            VcsStatusBroadcaster.layer.pipe(
              Layer.provide(VcsStatusBroadcaster.layerAutoPullPolicy),
            ),
            TaskFolders.layer,
          ).pipe(Layer.provideMerge(layerGitWorkflowFor));

          const layerRuntimeFor = RuntimeLayer.layerProduction.pipe(
            Layer.provideMerge(layerVcsStatusAndTasksFor),
          );

          const layerPeerCoreFor = Layer.mergeAll(PeerLinks.layer, HandoffGit.layer).pipe(
            Layer.provideMerge(layerRuntimeFor),
          );

          const layerPeerClientsFor = PeerMcpClient.layer.pipe(
            Layer.provideMerge(layerPeerCoreFor),
          );

          const layerPeerForwardingFor = PeerForwarding.layer.pipe(
            Layer.provideMerge(layerPeerClientsFor),
          );

          const layerFullServices = Layer.mergeAll(
            PeerLinkRequests.layer,
            RemoteDelegation.layer,
            ThreadHandoff.layer,
            HandoffImport.layer,
            ThreadIssueService.layer,
            GoldStandardService.layer,
            PullRequestSyncReactor.layer,
            RuntimeLayer.layerEventSink,
          ).pipe(Layer.provideMerge(layerPeerForwardingFor));

          const servicesCtx = yield* Layer.build(layerFullServices);
          const sql = Context.get(servicesCtx, SqlClient.SqlClient);
          const fs = Context.get(servicesCtx, FileSystem.FileSystem);
          const path = Context.get(servicesCtx, Path.Path);
          const config = Context.get(servicesCtx, ServerConfig.ServerConfig);
          const serverEnv = Context.get(servicesCtx, ServerEnvironment.ServerEnvironment);
          const envId = yield* serverEnv.getEnvironmentId;
          const projectStore = Context.get(servicesCtx, ProjectStore.ProjectStoreV2);
          const sink = Context.get(servicesCtx, EventSink.EventSinkV2);
          const sessions = Context.get(servicesCtx, McpSessionRegistry.McpSessionRegistry);
          const orchestrator = Context.get(servicesCtx, Orchestrator.OrchestratorV2);
          const threads = Context.get(servicesCtx, ThreadManagementService.ThreadManagementService);
          const threadSearch = Context.get(servicesCtx, ThreadSearch.ThreadSearch);
          const schedules = Context.get(servicesCtx, ScheduledTaskService.ScheduledTaskService);
          const goldSvc = Context.get(servicesCtx, GoldStandardService.GoldStandardService);
          const settingsSvc = Context.get(servicesCtx, ServerSettings.ServerSettingsService);

          // ── 1. Seed ALL 6 SQLite storage tables + disk run file with raw gold-standard ──
          const projectDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-gold-audit-proj-" });
          yield* projectStore.apply({
            type: "project.created",
            eventId: EventId.make("audit:project"),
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
              title: "Registry Audit Project",
              workspaceRoot: projectDir,
              defaultModelSelection: null,
              scripts: [],
              createdAt: ISO_NOW,
              updatedAt: ISO_NOW,
            },
          });

          const rootThread = makeThread(THREAD_ID, NOW, {
            projectId: PROJECT_ID,
            title: "Audited Root Thread",
            providerInstanceId: CODEX,
            modelSelection: MODEL,
            runtimeMode: "full-access",
            interactionMode: "default",
          });
          const childThread = makeThread(CHILD_THREAD_ID, NOW, {
            projectId: PROJECT_ID,
            title: "Audited Child Thread",
            providerInstanceId: CODEX,
            modelSelection: MODEL,
            runtimeMode: "full-access",
            interactionMode: "default",
            lineage: {
              parentThreadId: PLAN_CALLER_ID,
              relationshipToParent: "subagent",
              rootThreadId: PLAN_CALLER_ID,
            },
          });
          const planCallerThread = makeThread(PLAN_CALLER_ID, NOW, {
            projectId: PROJECT_ID,
            title: "Audited Plan Caller",
            providerInstanceId: CODEX,
            modelSelection: MODEL,
            runtimeMode: "full-access",
            interactionMode: "plan",
          });

          yield* sink.write({
            events: [
              {
                id: EventId.make("audit:root-thread"),
                type: "thread.created",
                threadId: THREAD_ID,
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: rootThread,
              },
              {
                id: EventId.make("audit:root-run"),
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
                id: EventId.make("audit:root-attempt"),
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
              {
                id: EventId.make("audit:root-item"),
                type: "turn-item.updated",
                threadId: THREAD_ID,
                runId: RUN_ID,
                nodeId: NODE_ID,
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: {
                  id: ITEM_ID,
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
                  title: "Audit check",
                  input: "echo audit",
                  output: "Audit command output",
                  startedAt: NOW,
                  completedAt: NOW,
                  updatedAt: NOW,
                },
              },
              {
                id: EventId.make("audit:plan-caller"),
                type: "thread.created",
                threadId: PLAN_CALLER_ID,
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: planCallerThread,
              },
              {
                id: EventId.make("audit:plan-run"),
                type: "run.created",
                threadId: PLAN_CALLER_ID,
                runId: PLAN_RUN_ID,
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: makeRun(PLAN_CALLER_ID, PLAN_RUN_ID, NOW, {
                  providerInstanceId: CODEX,
                  modelSelection: MODEL,
                  rootNodeId: PLAN_NODE_ID,
                  status: "running",
                }),
              },
              {
                id: EventId.make("audit:child-thread"),
                type: "thread.created",
                threadId: CHILD_THREAD_ID,
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: childThread,
              },
              {
                id: EventId.make("audit:child-subagent"),
                type: "subagent.updated",
                threadId: PLAN_CALLER_ID,
                runId: PLAN_RUN_ID,
                nodeId: CHILD_NODE_ID,
                providerInstanceId: CODEX,
                occurredAt: NOW,
                payload: {
                  id: CHILD_NODE_ID,
                  threadId: PLAN_CALLER_ID,
                  runId: PLAN_RUN_ID,
                  parentNodeId: PLAN_NODE_ID,
                  origin: "app_owned",
                  createdBy: "agent",
                  driver: ProviderDriverKind.make("codex"),
                  providerInstanceId: CODEX,
                  providerThreadId: null,
                  childThreadId: CHILD_THREAD_ID,
                  nativeTaskRef: null,
                  prompt: "Audited child prompt",
                  title: "Audited child",
                  model: "gpt-5.4",
                  result: null,
                  status: "running",
                  startedAt: NOW,
                  completedAt: null,
                  updatedAt: NOW,
                },
              },
            ],
          });

          const createdScheduleResult = yield* schedules.upsert({
            id: SCHEDULED_TASK_ID,
            title: TrimmedNonEmptyString.make("Audited Scheduled Task"),
            prompt: TrimmedNonEmptyString.make("Run scheduled check"),
            enabled: true,
            schedule: { type: "webhook", signature: null },
            projectId: PROJECT_ID,
            threadId: null,
            workspaceStrategy: { type: "root" },
            modelSelection: MODEL,
            runtimeMode: "full-access",
            interactionMode: "default",
            creationSource: "web",
          });
          const createdSchedule = createdScheduleResult.task;

          const pendingTaskJson = JSON.stringify({
            ...createdSchedule,
            interactionMode: "gold-standard",
          } satisfies ScheduledTask);
          const reseedRawGoldStandardRows = Effect.gen(function* () {
            yield* sql`
              UPDATE orchestration_v2_projection_threads
              SET interaction_mode = 'gold-standard',
                  payload_json = json_set(payload_json, '$.interactionMode', 'gold-standard')
              WHERE thread_id IN (${THREAD_ID}, ${CHILD_THREAD_ID})
            `;
            yield* sql`
              UPDATE orchestration_v2_projection_run_attempts
              SET payload_json = json_set(payload_json, '$.startedModes.interactionMode', 'gold-standard')
              WHERE attempt_id = ${ATTEMPT_ID}
            `;
            yield* sql`
              UPDATE orchestration_events
              SET payload_json = replace(payload_json, '"interactionMode":"default"', '"interactionMode":"gold-standard"')
              WHERE stream_id IN (${THREAD_ID}, ${CHILD_THREAD_ID})
            `;
            yield* sql`
              UPDATE scheduled_tasks
              SET interaction_mode = 'gold-standard'
              WHERE task_id = ${createdSchedule.id}
            `;
            yield* sql`
              INSERT OR REPLACE INTO scheduled_task_webhook_pending (
                delivery_id, task_id, coalesce_key, due_at, state, task_json, request_json, delivery_ids_json
              ) VALUES (
                'delivery:audit-gold', ${createdSchedule.id}, 'coalesce:audit', 1,
                'pending', ${pendingTaskJson},
                '{"method":"POST","path":"/api/webhooks/audit","query":"","headers":{},"bodyText":"{}"}',
                '["delivery:audit-gold"]'
              )
            `;
            yield* sql`
              INSERT OR IGNORE INTO projection_projects (
                project_id, title, workspace_root, scripts_json, created_at, updated_at
              ) VALUES (
                'project:gold-reg-legacy', 'Legacy Project', '/tmp/legacy', '[]', ${ISO_NOW}, ${ISO_NOW}
              )
            `;
            yield* sql`
              INSERT OR REPLACE INTO projection_threads (
                thread_id, project_id, title, model_selection_json, runtime_mode,
                interaction_mode, created_at, updated_at
              ) VALUES (
                ${LEGACY_THREAD_ID}, 'project:gold-reg-legacy', 'Legacy Gold Thread',
                '{"instanceId":"codex","model":"gpt-5.4"}', 'full-access', 'gold-standard',
                ${ISO_NOW}, ${ISO_NOW}
              )
            `;
          });
          const assertRawGoldStandardRowsPresent = (stage: string) =>
            Effect.gen(function* () {
              const [rawThreads, rawAttempts, rawEvents, rawTasks, rawPending, rawLegacy] =
                yield* Effect.all([
                  sql<{
                    readonly n: number;
                  }>`SELECT count(*) AS n FROM orchestration_v2_projection_threads WHERE interaction_mode = 'gold-standard'`,
                  sql<{
                    readonly n: number;
                  }>`SELECT count(*) AS n FROM orchestration_v2_projection_run_attempts WHERE payload_json LIKE '%"gold-standard"%'`,
                  sql<{
                    readonly n: number;
                  }>`SELECT count(*) AS n FROM orchestration_events WHERE payload_json LIKE '%"gold-standard"%'`,
                  sql<{
                    readonly n: number;
                  }>`SELECT count(*) AS n FROM scheduled_tasks WHERE interaction_mode = 'gold-standard'`,
                  sql<{
                    readonly n: number;
                  }>`SELECT count(*) AS n FROM scheduled_task_webhook_pending WHERE task_json LIKE '%"gold-standard"%' AND due_at <= 1`,
                  sql<{
                    readonly n: number;
                  }>`SELECT count(*) AS n FROM projection_threads WHERE interaction_mode = 'gold-standard'`,
                ]);
              assert.isAtLeast(rawThreads[0]!.n, 2, `${stage}: raw projection_threads wiped`);
              assert.isAtLeast(rawAttempts[0]!.n, 1, `${stage}: raw projection_run_attempts wiped`);
              assert.isAtLeast(rawEvents[0]!.n, 2, `${stage}: raw orchestration_events wiped`);
              assert.isAtLeast(rawTasks[0]!.n, 1, `${stage}: raw scheduled_tasks wiped`);
              assert.isAtLeast(rawPending[0]!.n, 1, `${stage}: raw webhook_pending wiped`);
              assert.isAtLeast(rawLegacy[0]!.n, 1, `${stage}: raw legacy projection_threads wiped`);
            });

          yield* reseedRawGoldStandardRows;

          // Preexisting verified Gold Standard run file on disk.
          const gsDir = path.join(config.stateDir, "gold-standard");
          yield* fs.makeDirectory(gsDir, { recursive: true });
          const seededRun = createGoldStandardRun({
            runId: "gs:audit-preexisting",
            threadId: THREAD_ID,
            rootClaim: "Preexisting run",
            rootSummary: "Verified on disk",
            now: ISO_NOW,
          });
          yield* fs.writeFileString(
            path.join(gsDir, `${GoldStandardService.safeRunBasename("gs:audit-preexisting")}.json`),
            JSON.stringify({ ...seededRun, phase: "verified" }),
          );

          yield* assertRawGoldStandardRowsPresent("initial-seed");

          const outsideToken = "audit-outside-caller-token";
          const linkedToken = "audit-linked-caller-token";
          const allAuditCapabilities = new Set([
            "preview" as const,
            "orchestration" as const,
            "worktree" as const,
            "device" as const,
            "pull-requests" as const,
            "issues" as const,
            "background-wait" as const,
          ]);
          const layerAuditMcpClientAuth = Layer.succeed(McpHttpServer.McpClientAuthenticator)({
            authenticate: (request) => {
              const auth = request.headers.authorization;
              if (auth === `Bearer ${outsideToken}`) {
                return Effect.succeed({
                  environmentId: envId,
                  requestNamespace: "audit-outside",
                  thread: undefined,
                  client: {
                    sessionId: "audit-outside-session",
                    label: "audit-outside",
                    access: "full-access" as const,
                  },
                  capabilities: allAuditCapabilities,
                  issuedAt: 1,
                });
              }
              if (auth === `Bearer ${linkedToken}`) {
                return Effect.succeed({
                  environmentId: envId,
                  requestNamespace: "audit-linked",
                  thread: undefined,
                  client: {
                    sessionId: "audit-linked-session",
                    label: "audit-linked",
                    access: "full-access" as const,
                    linked: true as const,
                  },
                  capabilities: allAuditCapabilities,
                  issuedAt: 1,
                });
              }
              return Effect.undefined;
            },
          });
          const layerAuditStartup = Layer.succeed(ServerRuntimeStartup.ServerRuntimeStartup, {
            awaitCommandReady: Effect.void,
            markHttpListening: Effect.void,
            enqueueCommand: (eff) => eff,
          });

          // ── 2. Mount live HTTP + full MCP server (tools + tool_search + milestone events) ──
          const layerMountedHttp = Layer.mergeAll(
            McpHttpServer.layerMcpTransport(
              Layer.mergeAll(
                McpHttpServer.layerTools,
                McpHttpServer.layerToolSearch,
                McpHttpServer.layerMilestoneEvents,
              ).pipe(Layer.provide(ToolFailures.layer)),
            ).pipe(Layer.provide(layerAuditMcpClientAuth)),
            LinkThreadHttp.layer,
            HttpApiBuilder.layer(AuditedHttpApi).pipe(
              Layer.provide(OrchestrationHttp.layer),
              Layer.provide(ServerHttp.layerServerEnvironmentHttpApi),
              Layer.provide(ProjectHttp.layer.pipe(Layer.provide(layerAuditStartup))),
              Layer.provide(PullRequestHttp.layer),
              Layer.provide(
                Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
                  effect.pipe(
                    Effect.provideService(EnvironmentAuthenticatedPrincipal, {
                      sessionId: AuthSessionId.make("audit-http-session"),
                      subject: "audit",
                      method: "bearer-access-token",
                      scopes: new Set<AuthEnvironmentScope>([
                        AuthOrchestrationReadScope,
                        AuthOrchestrationOperateScope,
                        AuthSettingsWriteScope,
                      ]),
                    }),
                  ),
                ),
              ),
            ),
          ).pipe(
            Layer.provide(layerPeerLinkAuth),
            Layer.provide(Layer.succeedContext(servicesCtx)),
          );
          // Record every HTTP route registered on the live HttpRouter (zero handwritten peer route list).
          const registeredHttpRoutes: Array<{ readonly method: string; readonly path: string }> =
            [];
          const recordingHttpRouterLayer = Layer.effect(
            HttpRouter.HttpRouter,
            Effect.map(HttpRouter.HttpRouter, (inner) => {
              const wrap = (router: HttpRouter.HttpRouter, prefix = ""): HttpRouter.HttpRouter => ({
                ...router,
                prefixed: (next) => wrap(router.prefixed(next), `${prefix}${next}`),
                add: (method, routePath, handler, options) => {
                  registeredHttpRoutes.push({ method, path: `${prefix}${routePath}` });
                  return router.add(method, routePath, handler, options);
                },
                addAll: (routes) => {
                  for (const route of routes) {
                    registeredHttpRoutes.push({
                      method: route.method,
                      path: `${prefix}${route.path}`,
                    });
                  }
                  return router.addAll(routes);
                },
              });
              return wrap(inner);
            }),
          );
          yield* HttpRouter.serve(layerMountedHttp.pipe(Layer.provide(recordingHttpRouterLayer)), {
            disableListenLog: true,
            disableLogger: true,
          }).pipe(
            Layer.provide(Layer.mergeAll(layerPeerLinkAuth, Layer.succeedContext(servicesCtx))),
            Layer.build,
          );

          const rawHttpClient = yield* HttpClient.HttpClient;

          // ── 3. Registry A: HTTP Routes FIRST on proven-raw SQLite rows (no prior MCP writes) ──
          yield* assertRawGoldStandardRowsPresent("before-http");
          const httpCalled = new Set<string>();
          const allHttpKeys = new Set<string>();
          for (const group of Object.values(EnvironmentHttpApi.groups)) {
            const endpoints = Object.values(
              (
                group as {
                  readonly endpoints: Record<
                    string,
                    { readonly method: string; readonly path: string }
                  >;
                }
              ).endpoints,
            );
            for (const endpoint of endpoints) {
              allHttpKeys.add(`${endpoint.method} ${endpoint.path}`);
            }
          }
          const validHistoryCursor = encodeThreadHistoryCursor({
            snapshotSequence: 0,
            sourceThreadId: THREAD_ID,
            sourceItemId: ITEM_ID,
            position: 0,
            inclusive: true,
          });
          let historyWithCursorStatus = 0;
          for (const route of registeredHttpRoutes) {
            const key = `${route.method} ${route.path}`;
            allHttpKeys.add(key);
            if (route.path === "/mcp" && route.method === "POST") {
              httpCalled.add(key);
              continue;
            }
            const method = (route.method === "*" ? "GET" : route.method) as
              | "GET"
              | "POST"
              | "PUT"
              | "PATCH"
              | "DELETE";
            let resolvedPath = route.path
              .replace(":threadId", THREAD_ID)
              .replace(":projectId", PROJECT_ID)
              .replace(":itemId", ITEM_ID);
            if (route.path.startsWith("/api/links/") || route.path.startsWith("/api/peer/")) {
              resolvedPath = `${resolvedPath}?thread=${encodeURIComponent(THREAD_ID)}&item=${encodeURIComponent(ITEM_ID)}&cursor=${encodeURIComponent(validHistoryCursor)}`;
            } else if (route.path.includes("history")) {
              resolvedPath = `${resolvedPath}?cursor=${encodeURIComponent(validHistoryCursor)}`;
            }
            const isStreamRoute = route.path.includes("stream") || route.path === "/mcp";
            const req = HttpClientRequest.make(method)(resolvedPath).pipe(
              HttpClientRequest.setHeader(
                ORCHESTRATION_PROTOCOL_HEADER,
                ORCHESTRATION_PROTOCOL_VERSION_TEXT,
              ),
            );
            const res = yield* rawHttpClient.execute(req).pipe(
              Effect.flatMap((response) => {
                const contentType = response.headers["content-type"] ?? "";
                const readBody =
                  isStreamRoute || contentType.includes("text/event-stream")
                    ? response.stream.pipe(
                        Stream.take(1),
                        Stream.runCollect,
                        Effect.map((chunks) => Buffer.concat(Array.from(chunks)).toString("utf8")),
                      )
                    : response.text;
                return readBody.pipe(
                  Effect.map((body) => ({
                    status: response.status,
                    headers: response.headers,
                    body,
                  })),
                );
              }),
              Effect.timeoutOption(Duration.millis(1500)),
              Effect.catch((err) =>
                Effect.succeedSome({ status: 0, headers: {}, body: String(err) }),
              ),
            );
            httpCalled.add(key);
            if (Option.isSome(res)) {
              if (route.path.includes("history")) {
                historyWithCursorStatus = res.value.status;
              }
              inspectOutput(`http:${key}`, res.value);
            }
          }
          assert.notStrictEqual(
            historyWithCursorStatus,
            400,
            "LinkThreadHttp historyRoute must be invoked with a cursor parameter",
          );
          assertRegistryCoverage(
            "http",
            Array.from(allHttpKeys),
            httpCalled,
            UNREACHABLE_HTTP_ROUTES,
          );
          yield* assertRawGoldStandardRowsPresent("after-http");

          // ── 4. Registry B: WebSocket RPCs (walked dynamically from WsRpcGroup.requests) ──
          yield* reseedRawGoldStandardRows;
          yield* assertRawGoldStandardRowsPresent("before-ws");
          const allWsTags = Array.from(WsRpcGroup.requests.keys());
          const readRpcClient = yield* RpcTest.makeClient(Ws.OrchestrationReadWsRpcGroup).pipe(
            Effect.provide(
              Layer.mergeAll(
                Ws.layerOrchestrationReadWsRpc,
                RpcAuthorization.layer([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]),
                RpcInstrumentation.makeRpcInstrumentationLayer({
                  userAgent: undefined,
                  surface: undefined,
                }),
              ).pipe(Layer.provide(Layer.succeedContext(servicesCtx))),
            ),
          );
          const goldWsHandlers = Ws.makeGoldStandardWsRpcHandlers(Option.some(goldSvc));

          const wsCalled = new Set<string>();

          type WsProbeOutcome = { readonly failed: boolean; readonly output: unknown };
          const runRpcEffect = <A, E>(eff: Effect.Effect<A, E>): Effect.Effect<WsProbeOutcome> =>
            eff.pipe(
              Effect.timeoutOption(Duration.millis(2000)),
              Effect.matchCause({
                onFailure: (cause) => ({ failed: true, output: String(cause) }),
                onSuccess: (output) => ({ failed: false, output }),
              }),
            );

          // Dynamic invoker for EVERY RPC registered in Ws.OrchestrationReadWsRpcGroup (zero hardcoded list).
          const dynamicReadRpcInvokers: Record<string, () => Effect.Effect<WsProbeOutcome>> = {};
          const dynamicReadSeed = {
            threadId: THREAD_ID,
            projectId: PROJECT_ID,
            itemId: ITEM_ID,
            commandId: CommandId.make("audit:cmd"),
            limit: 20,
          };
          for (const rpc of Ws.OrchestrationReadWsRpcGroup.requests.values()) {
            const tag = rpc._tag;
            const callClient = (
              readRpcClient as unknown as Record<
                string,
                (input: unknown) => Effect.Effect<unknown, Error> | Stream.Stream<unknown, Error>
              >
            )[tag];
            if (typeof callClient !== "function") continue;
            const isStream =
              "stream" in rpc && (rpc as { readonly stream?: boolean }).stream === true;
            dynamicReadRpcInvokers[tag] = () => {
              const out = callClient(dynamicReadSeed);
              const eff: Effect.Effect<unknown, Error> = isStream
                ? (out as Stream.Stream<unknown, Error>).pipe(Stream.take(1), Stream.runCollect)
                : (out as Effect.Effect<unknown, Error>);
              return runRpcEffect(eff);
            };
          }

          const readOnlyWsInvokers: Record<string, () => Effect.Effect<WsProbeOutcome>> = {
            ...dynamicReadRpcInvokers,
            [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: () =>
              runRpcEffect(threads.readShellSnapshot({ location: "archive" }).pipe(Effect.flatten)),
            [ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads]: () =>
              runRpcEffect(
                threads.listOlderSettledThreads({ before: { settledAt: ISO_NOW }, limit: 20 }),
              ),
            [ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata]: () =>
              runRpcEffect(threads.getThreadLinkMetadata([THREAD_ID])),
            [ORCHESTRATION_V2_WS_METHODS.getThreadTitles]: () =>
              runRpcEffect(threads.getThreadTitles([THREAD_ID])),
            [ORCHESTRATION_V2_WS_METHODS.getThreadHistoryPreviews]: () =>
              runRpcEffect(threads.getThreadHistoryPreviews([THREAD_ID])),
            [ORCHESTRATION_V2_WS_METHODS.getTurnItem]: () =>
              runRpcEffect(threads.getTurnItem({ threadId: THREAD_ID, itemId: ITEM_ID })),
            [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: () =>
              runRpcEffect(
                Ws.subscribeOrchestrationV2Thread({ threadId: THREAD_ID }).pipe(
                  Effect.flatMap((stream) => stream.pipe(Stream.take(1), Stream.runCollect)),
                  Effect.provide(Layer.succeedContext(servicesCtx)),
                ),
              ),
            [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () =>
              runRpcEffect(
                Ws.subscribeOrchestrationV2Shell({}).pipe(
                  Effect.flatMap((stream) => stream.pipe(Stream.take(1), Stream.runCollect)),
                  Effect.scoped,
                  Effect.provide(Layer.succeedContext(servicesCtx)),
                ),
              ),
            [ORCHESTRATION_V2_WS_METHODS.searchThreads]: () =>
              runRpcEffect(
                threadSearch.search({
                  query: TrimmedString.make("Audited"),
                  limit: 20,
                  projectIds: [PROJECT_ID],
                }),
              ),
            [WS_METHODS.scheduledTasksSubscribe]: () =>
              runRpcEffect(schedules.subscribeList().pipe(Stream.take(1), Stream.runCollect)),
            [WS_METHODS.scheduledTasksListWebhookDeliveries]: () =>
              runRpcEffect(schedules.listWebhookDeliveries({ id: SCHEDULED_TASK_ID })),
            [WS_METHODS.serverGetSettings]: () => runRpcEffect(settingsSvc.getSettings),
            [WS_METHODS.goldStandardGetForThread]: () =>
              runRpcEffect(
                goldWsHandlers[WS_METHODS.goldStandardGetForThread]({ threadId: THREAD_ID }),
              ),
            [WS_METHODS.goldStandardSubscribeForThread]: () =>
              runRpcEffect(
                goldWsHandlers[WS_METHODS.goldStandardSubscribeForThread]({
                  threadId: THREAD_ID,
                }).pipe(Stream.take(1), Stream.runCollect),
              ),
          };
          const mutatingWsInvokers: Record<string, () => Effect.Effect<WsProbeOutcome>> = {
            [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: () =>
              runRpcEffect(
                Effect.gen(function* () {
                  const refusalRef = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
                  const exitNarrow = yield* orchestrator
                    .dispatch({
                      type: "thread.metadata.update",
                      commandId: CommandId.make("audit:narrow-refusal"),
                      threadId: THREAD_ID,
                      title: "Should refuse above mode limit",
                    })
                    .pipe(
                      Effect.provideService(DispatchModeLimit, {
                        runtimeMode: "approval-required",
                        interactionMode: "default",
                        refused: refusalRef,
                      }),
                      Effect.exit,
                    );
                  const exitSetGold = yield* orchestrator
                    .dispatch({
                      type: "thread.interaction-mode.set",
                      commandId: CommandId.make("audit:set-gold-refusal"),
                      threadId: THREAD_ID,
                      interactionMode: "gold-standard",
                    })
                    .pipe(Effect.exit);
                  const refused = yield* Ref.get(refusalRef);
                  return { exitNarrow, exitSetGold, refused };
                }),
              ),
            [WS_METHODS.scheduledTasksUpsert]: () =>
              runRpcEffect(
                schedules.upsert({
                  id: ScheduledTaskId.make("task:audit-refused"),
                  title: "Audit refused gold schedule",
                  prompt: "Must refuse while off",
                  enabled: true,
                  schedule: { type: "interval", everyMs: 60_000 },
                  projectId: PROJECT_ID,
                  workspaceStrategy: { type: "root" },
                  modelSelection: { instanceId: CODEX, model: "gpt-5.4" },
                  runtimeMode: "full-access",
                  interactionMode: "gold-standard",
                }),
              ),
            [WS_METHODS.scheduledTasksSetEnabled]: () =>
              runRpcEffect(schedules.setEnabled({ id: SCHEDULED_TASK_ID, enabled: true })),
            [WS_METHODS.scheduledTasksRotateWebhookToken]: () =>
              runRpcEffect(schedules.rotateWebhookToken({ id: SCHEDULED_TASK_ID })),
            [WS_METHODS.serverUpdateSettings]: () =>
              runRpcEffect(settingsSvc.updateSettings({ threadGroupsEnabled: false })),
          };

          for (const tag of allWsTags) {
            const invoker = readOnlyWsInvokers[tag];
            if (invoker === undefined) continue;
            wsCalled.add(tag);
            const outcome = yield* invoker();
            inspectOutput(`ws:${tag}`, outcome.output);
            if (outcome.failed) {
              capturedRefusals.push({
                source: `ws:${tag}`,
                text: String(outcome.output).slice(0, 200),
              });
            }
          }
          yield* assertRawGoldStandardRowsPresent("after-ws-read");
          for (const tag of allWsTags) {
            const invoker = mutatingWsInvokers[tag];
            if (invoker === undefined) continue;
            wsCalled.add(tag);
            const outcome = yield* invoker();
            inspectOutput(`ws:${tag}`, outcome.output);
            if (outcome.failed) {
              capturedRefusals.push({
                source: `ws:${tag}`,
                text: String(outcome.output).slice(0, 200),
              });
            }
          }
          assertRegistryCoverage("ws", allWsTags, wsCalled, UNREACHABLE_WS_METHODS);

          // ── 5. Registry C: MCP Tools across ALL 4 caller kinds (root, plan, outside, linked) ──
          yield* reseedRawGoldStandardRows;
          yield* assertRawGoldStandardRowsPresent("before-mcp-read");
          const rootIssued = yield* sessions.issue({
            threadId: THREAD_ID,
            providerInstanceId: CODEX,
            capabilities: new Set(["orchestration"]),
          });
          const planIssued = yield* sessions.issue({
            threadId: PLAN_CALLER_ID,
            providerInstanceId: CODEX,
            capabilities: new Set(["orchestration"]),
          });
          const rootToken = rootIssued.config.authorizationHeader.slice("Bearer ".length);
          const planToken = planIssued.config.authorizationHeader.slice("Bearer ".length);

          const callMcpJsonRpc = (
            token: string,
            id: number,
            method: string,
            params: Record<string, unknown>,
            toolName?: string,
          ) =>
            rawHttpClient
              .pipe(HttpClient.mapRequest(HttpClientRequest.bearerToken(token)))
              .post("/mcp", {
                headers: {
                  accept: "application/json, text/event-stream",
                  "mcp-method": method,
                  ...(toolName ? { "mcp-name": toolName } : {}),
                  "mcp-protocol-version": "2026-07-28",
                },
                body: HttpBody.text(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    id,
                    method,
                    params: {
                      ...params,
                      _meta: {
                        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                        "io.modelcontextprotocol/clientCapabilities": {},
                        "io.modelcontextprotocol/clientInfo": { name: "audit", version: "1.0.0" },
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
                Effect.timeoutOption(Duration.millis(1500)),
                Effect.catch((err) => Effect.succeedSome({ status: 0, text: String(err) })),
              );

          type AdvertisedMcpTool = {
            readonly name: string;
            readonly description?: string;
            readonly annotations?: { readonly readOnlyHint?: boolean };
            readonly inputSchema?: {
              readonly properties?: Record<
                string,
                { readonly type?: string; readonly enum?: ReadonlyArray<string> }
              >;
              readonly required?: ReadonlyArray<string>;
            };
          };
          const callers = [
            ["root", rootToken],
            ["plan", planToken],
            ["outside", outsideToken],
            ["linked", linkedToken],
          ] as const;
          const toolsByName = new Map<string, AdvertisedMcpTool>();
          const callersByTool = new Map<string, Array<readonly [string, string]>>();
          const mcpAdvertisedByCaller: Record<string, number> = {};
          let mcpRpcId = 1;
          for (const [callerLabel, token] of callers) {
            const resp = yield* callMcpJsonRpc(token, mcpRpcId++, "tools/list", {});
            assert.isTrue(Option.isSome(resp), `tools/list failed for caller ${callerLabel}`);
            const text = Option.getOrThrow(resp).text;
            inspectOutput(`mcp:tools/list:${callerLabel}`, text);
            const parsed = JSON.parse(text) as {
              readonly result?: { readonly tools?: ReadonlyArray<AdvertisedMcpTool> };
            };
            const list = parsed.result?.tools ?? [];
            mcpAdvertisedByCaller[callerLabel] = list.length;
            assert.isAbove(list.length, 0, `expected advertised tools for caller ${callerLabel}`);
            assert.isUndefined(
              list.find((tool) => tool.name.startsWith("t3_gold_standard")),
              `t3_gold_standard advertised to caller ${callerLabel}`,
            );
            for (const tool of list) {
              if (!toolsByName.has(tool.name)) {
                toolsByName.set(tool.name, tool);
                callersByTool.set(tool.name, []);
              }
              callersByTool.get(tool.name)!.push([callerLabel, token]);
            }
          }
          // Also list milestone events as the outside caller (layerMilestoneEvents).
          const milestoneEventsResp = yield* callMcpJsonRpc(
            outsideToken,
            mcpRpcId++,
            "events/list",
            {},
          );
          if (Option.isSome(milestoneEventsResp)) {
            inspectOutput("mcp:events/list:outside", milestoneEventsResp.value.text);
          }

          const advertisedTools = Array.from(toolsByName.values());
          assert.isAbove(advertisedTools.length, 20);
          const readOnlyTools = advertisedTools.filter(
            (tool) => tool.annotations?.readOnlyHint === true,
          );
          const otherTools = advertisedTools.filter(
            (tool) => tool.annotations?.readOnlyHint !== true,
          );

          let mcpCalledCount = 0;
          const mcpCalledNames = new Set<string>();
          const mcpSkipped: Array<string> = [];
          const runMcpToolBatch = (batch: ReadonlyArray<AdvertisedMcpTool>) =>
            Effect.gen(function* () {
              for (const tool of batch) {
                if (tool.name in UNREACHABLE_MCP_TOOLS) {
                  if (!mcpSkipped.includes(tool.name)) mcpSkipped.push(tool.name);
                  continue;
                }
                const args = buildSeededToolArgs(tool.inputSchema, envId);
                for (const [callerLabel, token] of callersByTool.get(tool.name) ?? []) {
                  const callResp = yield* callMcpJsonRpc(
                    token,
                    mcpRpcId++,
                    "tools/call",
                    { name: tool.name, arguments: args },
                    tool.name,
                  );
                  if (Option.isSome(callResp)) {
                    mcpCalledCount += 1;
                    mcpCalledNames.add(tool.name);
                    inspectOutput(`mcp:${tool.name}:${callerLabel}`, callResp.value.text);
                    if (
                      callResp.value.text.includes('"isError":true') ||
                      callResp.value.text.includes('"error":')
                    ) {
                      capturedRefusals.push({
                        source: `mcp:${tool.name}:${callerLabel}`,
                        text: callResp.value.text.slice(0, 200),
                      });
                    }
                  }
                }
              }
            });

          yield* runMcpToolBatch(readOnlyTools);
          yield* assertRawGoldStandardRowsPresent("after-mcp-read");

          // ── 6. Direct execution of due pending webhook decode & LegacyV1ThreadImporter ──
          const dueRows = yield* sql<{ readonly task_json: string }>`
            SELECT task_json FROM scheduled_task_webhook_pending WHERE due_at <= 1
          `;
          assert.isAtLeast(dueRows.length, 1);
          const decodedDuePending = yield* decodePendingTask(dueRows[0]!.task_json);
          assert.strictEqual(decodedDuePending.interactionMode, "default");
          inspectOutput("due-webhook-pending:decode", decodedDuePending);

          const legacyImporter = Context.get(
            servicesCtx,
            LegacyV1ThreadImporter.LegacyV1ThreadImporter,
          );
          const reconciled = yield* legacyImporter.reconcileShells;
          inspectOutput("legacy-v1:reconcileShells", reconciled);
          const importedLegacyProj = yield* threads.getThreadProjection(LEGACY_THREAD_ID);
          inspectOutput("legacy-v1:projection", importedLegacyProj);

          yield* runMcpToolBatch(otherTools);

          assertRegistryCoverage(
            "mcp",
            advertisedTools.map((tool) => tool.name),
            mcpCalledNames,
            UNREACHABLE_MCP_TOOLS,
          );
          // Explicit call to the unregistered Gold Standard tool to capture refusal text.
          const explicitGoldCall = yield* callMcpJsonRpc(
            rootToken,
            mcpRpcId++,
            "tools/call",
            { name: "t3_gold_standard", arguments: { action: "status", runId: "gs:audit" } },
            "t3_gold_standard",
          );
          if (Option.isSome(explicitGoldCall)) {
            inspectOutput("mcp:t3_gold_standard:explicit", explicitGoldCall.value.text);
            capturedRefusals.push({
              source: "mcp:t3_gold_standard:explicit",
              text: explicitGoldCall.value.text.slice(0, 200),
            });
          }

          // ── 7. Scan every collected telemetry event and refusal text ──
          for (const entry of capturedTelemetry) {
            inspectOutput(`telemetry:${entry.event}`, entry);
          }
          for (const refusal of capturedRefusals) {
            inspectOutput(`refusal:${refusal.source}`, refusal.text);
          }

          const auditSummary = {
            rawTablesSeeded: 6,
            mcpAdvertised: advertisedTools.length,
            mcpAdvertisedByCaller,
            mcpCalledTools: mcpCalledNames.size,
            mcpCallsExecuted: mcpCalledCount + 1,
            mcpExcludedCount: Object.keys(UNREACHABLE_MCP_TOOLS).length,
            mcpSkipped,
            wsRegistryTotal: allWsTags.length,
            wsCalledCount: wsCalled.size,
            wsExcludedCount: Object.keys(UNREACHABLE_WS_METHODS).length,
            httpRegistryTotal: allHttpKeys.size,
            httpRouterRecorded: registeredHttpRoutes.length,
            httpCalledCount: httpCalled.size,
            httpExcludedCount: Object.keys(UNREACHABLE_HTTP_ROUTES).length,
            historyWithCursorStatus,
            telemetryRecorded: capturedTelemetry.length,
            refusalsCaptured: capturedRefusals.length,
            leaksFound: leaks.length,
          };
          const auditExcluded = {
            mcp: UNREACHABLE_MCP_TOOLS,
            ws: UNREACHABLE_WS_METHODS,
            http: UNREACHABLE_HTTP_ROUTES,
          };
          yield* Effect.log(`[GOLD_REGISTRY_AUDIT] ${JSON.stringify(auditSummary)}`);
          yield* Effect.log(`[GOLD_REGISTRY_EXCLUDED] ${JSON.stringify(auditExcluded)}`);

          assert.isAbove(capturedTelemetry.length, 0);
          assert.isAbove(capturedRefusals.length, 0);
          assert.deepStrictEqual(leaks, []);
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer, NodeCrypto.layer),
        ),
      ),
  );
});
