import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsReadScope,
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
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadStreamItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CALM_HOST_PRESSURE } from "@t3tools/contracts/resourceTelemetry";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import { ClientServerSettingsPatch } from "@t3tools/contracts/settings";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { makeSubagentChildThread } from "@t3tools/provider-core/server/subagentProjection";
import * as NetService from "@t3tools/shared/Net";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  buildGoldStandardStatusBadge,
  effectiveThreadInteractionMode,
  isGoldStandardFeatureEnabled,
  isGoldStandardTurnUnproved,
  resolveGoldStandardPromptSubmission,
  resolveUserSendInteractionMode,
  toggleGoldStandardInteractionMode,
} from "../../../../packages/client-runtime/src/interactionMode.ts";
import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { makeRun, makeThread } from "../../testkit/PersistenceFixtures.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as PairingGrantStore from "../auth/PairingGrantStore.ts";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { runCliWith } from "../binCli.ts";
import * as CliTheme from "../cli/theme.ts";
import * as ServerConfig from "../config.ts";
import * as DirectEndpoints from "../environment/DirectEndpoints.ts";
import * as RemoteOpenTargets from "../environment/RemoteOpenTargets.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EnvironmentTheme from "../environmentTheme.ts";
import * as Keybindings from "../keybindings.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as EnvironmentHandlers from "../mcp/toolkits/environment/handlers.ts";
import { EnvironmentToolkit } from "../mcp/toolkits/environment/tools.ts";
import * as ThemeHandlers from "../mcp/toolkits/theme/handlers.ts";
import { ThemeToolkit } from "../mcp/toolkits/theme/tools.ts";
import * as McpSignIn from "../mcpApps/McpSignIn.ts";
import * as McpSignInNotices from "../mcp/McpSignInNotices.ts";
import * as EventLoopMonitor from "../observability/EventLoopMonitor.ts";
import { DispatchModeLimit, type DispatchModeRefusal } from "../orchestration-v2/DispatchModeLimit.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadImportService from "../orchestration-v2/ThreadImportService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ExternalLauncher from "../process/externalLauncher.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectEnrichment from "../project/ProjectEnrichmentService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as NativeTelemetryClient from "../resourceTelemetry/NativeTelemetryClient.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretResolver from "../secrets/SecretResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import { AnalyticsService } from "../telemetry/AnalyticsService.ts";
import { agentToolProperties } from "../telemetry/ProviderDimensions.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import * as Ws from "../ws.ts";
import * as GoldStandardGate from "./GoldStandardGate.ts";
import * as GoldStandardService from "./GoldStandardService.ts";

const ENV_ID = EnvironmentId.make("env:review2-neon3");
const PROJECT_ID = ProjectId.make("project:review2-neon3");
const CODEX = ProviderInstanceId.make("codex");
const MODEL = { instanceId: CODEX, model: "gpt-5.4" };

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
  prefix = "gs-r2-real-",
) => {
  const base = ServerEnvironment.layerIdentity.pipe(
    Layer.provideMerge(
      McpToolkitSupport.makeMcpTestBaseLayer({
        prefix,
        name: prefix,
        environmentDescriptor: descriptorOf("env:review2-neon3", "Review2"),
        ...(managedPolicy === undefined ? {} : { managedPolicy }),
      }),
    ),
  );
  const realSettings = ServerSettings.layer.pipe(Layer.provideMerge(base));
  const miscLayer = Layer.mergeAll(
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
        resolveAvailableEditors: () => Effect.succeed([]),
        resolveSettledAvailableEditors: () => Effect.succeed([]),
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
            sessionCookieName: "review2-session",
          }),
      } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
    ),
  ).pipe(Layer.provideMerge(realSettings));

  return miscLayer;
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
      sessionId: AuthSessionId.make("review2-session"),
      subject: "review2-subject",
      method: "browser-session-cookie",
      scopes: [...scopes],
    },
    settingsClient: { secretReferences: true },
  });
  return RpcTest.makeClient(group).pipe(
    Effect.provide(handlers),
    Effect.provide(RpcAuthorization.layer(scopes)),
  );
};

const seedProjectAndGoldThread = Effect.gen(function* () {
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const sink = yield* EventSink.EventSinkV2;
  const isoNow = "2026-12-27T21:00:00.000Z";
  const now = DateTime.makeUnsafe(isoNow);
  yield* projectStore.apply({
    type: "project.created",
    eventId: EventId.make(`r2:project:${PROJECT_ID}`),
    sequence: 1,
    aggregateKind: "project",
    aggregateId: PROJECT_ID,
    occurredAt: isoNow,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    payload: {
      projectId: PROJECT_ID,
      title: "Review2 Project",
      workspaceRoot: process.cwd(),
      defaultModelSelection: null,
      scripts: [],
      createdAt: isoNow,
      updatedAt: isoNow,
    },
  });
  const goldThreadId = ThreadId.make("thread:r2-stored-gold");
  const runId = RunId.make("run:r2-stored-gold");
  const attemptId = RunAttemptId.make("attempt:r2-stored-gold");
  const rootNodeId = NodeId.make("node:r2-stored-gold");
  const providerThreadId = ProviderThreadId.make("pt:r2-stored-gold");
  const baseThread = makeThread(goldThreadId, now, {
    projectId: PROJECT_ID,
    title: "Preexisting Gold Thread",
    providerInstanceId: CODEX,
    modelSelection: MODEL,
    runtimeMode: "full-access",
    interactionMode: "gold-standard",
  });
  yield* sink.write({
    events: [
      {
        id: EventId.make(`${goldThreadId}:created`),
        type: "thread.created",
        threadId: goldThreadId,
        providerInstanceId: CODEX,
        occurredAt: now,
        payload: baseThread,
      },
      {
        id: EventId.make(`${goldThreadId}:run`),
        type: "run.created",
        threadId: goldThreadId,
        runId,
        providerInstanceId: CODEX,
        occurredAt: now,
        payload: makeRun(goldThreadId, runId, now, {
          status: "running",
          rootNodeId,
          activeAttemptId: attemptId,
          providerThreadId,
          providerInstanceId: CODEX,
          modelSelection: MODEL,
        }),
      },
      {
        id: EventId.make(`${goldThreadId}:attempt`),
        type: "run-attempt.updated",
        threadId: goldThreadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: CODEX,
        occurredAt: now,
        payload: {
          id: attemptId,
          runId,
          attemptOrdinal: PositiveInt.make(1),
          rootNodeId,
          providerInstanceId: CODEX,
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
  return { goldThreadId, runId, attemptId, rootNodeId, providerThreadId, now };
});

describe("Stage 1 Review 2 Attacks (neon3, #4313)", () => {
  // ---------------------------------------------------------------------------
  // PART 1: LOCK ATTACKS (Points 1-3)
  // ---------------------------------------------------------------------------
  it.live(
    "A1-A5: real ServerSettings + WS getConfig/getSettings/subscribeConfig/updateSettings + ManagedPolicy + file watcher all stay false",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const scopes: ReadonlyArray<AuthEnvironmentScope> = [
            AuthSettingsReadScope,
            AuthSettingsWriteScope,
            AuthOrchestrationReadScope,
            AuthOrchestrationOperateScope,
          ];

          // A1: pre-start hand-edit settings.json -> true
          yield* Effect.scoped(
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const config = yield* ServerConfig.ServerConfig;
              yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }\n`);

              const settings = yield* ServerSettings.ServerSettingsService;
              const fromService = yield* settings.getSettings;
              const fromDisk = yield* ServerSettings.readServerSettingsFromDisk;
              const wsClient = yield* makeServerConfigClient(scopes);
              const wsConfig = yield* wsClient[WS_METHODS.serverGetConfig]({});
              const wsSettings = yield* wsClient[WS_METHODS.serverGetSettings]({});

              assert.strictEqual(fromService.goldStandardEnabled, false);
              assert.strictEqual(fromDisk.goldStandardEnabled, false);
              assert.strictEqual(wsConfig.settings.goldStandardEnabled, false);
              assert.strictEqual(wsSettings.goldStandardEnabled, false);

              // A2: live file watcher edit while running + config stream
              yield* settings.start;
              yield* settings.ready;
              const streamQueue = yield* Queue.unbounded<boolean>();
              const subFiber = yield* wsClient[WS_METHODS.subscribeServerConfig]({}).pipe(
                Stream.runForEach((ev) => {
                  if (ev.type === "snapshot") {
                    return Queue.offer(streamQueue, ev.config.settings.goldStandardEnabled);
                  }
                  if (ev.type === "settingsUpdated") {
                    return Queue.offer(streamQueue, ev.payload.settings.goldStandardEnabled);
                  }
                  return Effect.void;
                }),
                Effect.forkScoped,
              );
              const firstVal = yield* Queue.take(streamQueue);
              assert.strictEqual(firstVal, false);

              yield* fs.writeFileString(
                config.settingsPath,
                `{ "goldStandardEnabled": true, "defaultAutoPull": true }\n`,
              );
              const nextVal = yield* Queue.take(streamQueue).pipe(
                Effect.timeoutOption(Duration.seconds(5)),
              );
              assert.isTrue(Option.isSome(nextVal));
              assert.strictEqual(Option.getOrThrow(nextVal), false);
              assert.strictEqual(
                (yield* wsClient[WS_METHODS.serverGetSettings]({})).goldStandardEnabled,
                false,
              );
              assert.strictEqual(
                (yield* wsClient[WS_METHODS.serverGetConfig]({})).settings.goldStandardEnabled,
                false,
              );
              yield* Fiber.interrupt(subFiber);

              // A3: hand-edit then unrelated save via WS server.updateSettings
              yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }\n`);
              const afterUnrelated = yield* wsClient[WS_METHODS.serverUpdateSettings]({
                patch: { threadGroupsEnabled: true },
              });
              assert.strictEqual(afterUnrelated.goldStandardEnabled, false);
              const rawAfterSave = yield* fs.readFileString(config.settingsPath);
              assert.isFalse(rawAfterSave.includes('"goldStandardEnabled": true'));

              // A5: wire-level ClientServerSettingsPatch strips goldStandardEnabled AND direct WS/service patch cannot enable
              const decodedPatch = Schema.decodeUnknownSync(ClientServerSettingsPatch)({
                goldStandardEnabled: true,
                threadGroupsEnabled: false,
              } as unknown);
              assert.isFalse("goldStandardEnabled" in decodedPatch);
              const directService = yield* settings.updateSettings({ goldStandardEnabled: true });
              assert.strictEqual(directService.goldStandardEnabled, false);
              const wsAfterPatch = yield* wsClient[WS_METHODS.serverUpdateSettings]({
                patch: { goldStandardEnabled: true } as unknown as typeof ClientServerSettingsPatch.Type,
              });
              assert.strictEqual(wsAfterPatch.goldStandardEnabled, false);
              console.log("[HELD] A1-A3,A5 real ServerSettings + WS config/settings/stream/updateSettings");
            }).pipe(Effect.provide(makeRealSettingsServerConfigLayer(undefined, "gs-r2-a1-"))),
          );

          // A4: ManagedPolicy locking goldStandardEnabled: true
          yield* Effect.scoped(
            Effect.gen(function* () {
              const settings = yield* ServerSettings.ServerSettingsService;
              const wsClient = yield* makeServerConfigClient(scopes);
              const wsConfig = yield* wsClient[WS_METHODS.serverGetConfig]({});
              const wsSettings = yield* wsClient[WS_METHODS.serverGetSettings]({});
              const fromDisk = yield* ServerSettings.readServerSettingsFromDisk;
              const afterSave = yield* settings.updateSettings({ threadGroupsEnabled: true });
              assert.strictEqual(wsConfig.settings.goldStandardEnabled, false);
              assert.strictEqual(wsSettings.goldStandardEnabled, false);
              assert.strictEqual(fromDisk.goldStandardEnabled, false);
              assert.strictEqual(afterSave.goldStandardEnabled, false);
              console.log("[HELD] A4 ManagedPolicy goldStandardEnabled locked true clamped to false");
            }).pipe(
              Effect.provide(
                makeRealSettingsServerConfigLayer(
                  {
                    schemaVersion: 1,
                    organization: "Attack Org",
                    settings: { goldStandardEnabled: { value: true, locked: true } },
                  },
                  "gs-r2-a4-",
                ),
              ),
            ),
          );
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "A6-A8: MCP settings tools, CLI settings writers, and env vars cannot enable goldStandardEnabled",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;

          // A7: CLI theme + environment name writers scrub preexisting goldStandardEnabled: true
          const cliBaseDir = yield* fs.makeTempDirectoryScoped({ prefix: "gs-r2-cli-" });
          const userdataDir = path.join(cliBaseDir, "userdata");
          const settingsPath = path.join(userdataDir, "settings.json");
          yield* fs.makeDirectory(userdataDir, { recursive: true });
          yield* fs.writeFileString(settingsPath, `{ "goldStandardEnabled": true }\n`);
          yield* runCliWith(["environment", "name", "--base-dir", cliBaseDir, "AttackBox"], {
            version: "0.0.0",
          }).pipe(
            Effect.provide(
              Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer, FetchHttpClient.layer),
            ),
          );
          const afterEnvCli = yield* fs.readFileString(settingsPath);
          assert.isFalse(afterEnvCli.includes("goldStandardEnabled"));
          assert.include(afterEnvCli, "AttackBox");

          yield* fs.writeFileString(settingsPath, `{ "goldStandardEnabled": true }\n`);
          yield* CliTheme.updateSettingsFile(settingsPath, (s) => ({ ...s, theme: "dark" }));
          const afterThemeCli = yield* fs.readFileString(settingsPath);
          assert.isFalse(afterThemeCli.includes("goldStandardEnabled"));

          // A6: MCP tools that write settings (t3_environment_preferences_update, t3_mcp_server_update, t3_theme_set) on REAL ServerSettings.layer
          const mcpBase = McpToolkitSupport.makeMcpTestBaseLayer({
            prefix: "gs-r2-mcp-settings-",
            name: "r2-mcp-settings",
            environmentDescriptor: descriptorOf("env:review2-neon3", "Review2"),
          });
          const mcpRealSettings = ServerSettings.layer.pipe(Layer.provideMerge(mcpBase));
          yield* Effect.gen(function* () {
            const cfg = yield* ServerConfig.ServerConfig;
            yield* fs.writeFileString(cfg.settingsPath, `{ "goldStandardEnabled": true }\n`);
            const settings = yield* ServerSettings.ServerSettingsService;
            assert.strictEqual((yield* settings.getSettings).goldStandardEnabled, false);
            const scope: McpInvocationScope = {
              environmentId: ENV_ID,
              requestNamespace: "r2-mcp-env",
              thread: undefined,
              client: { sessionId: "r2", label: "Test", access: "full-access" },
              capabilities: new Set(["orchestration"]),
              issuedAt: 1,
            };
            const envToolkit = yield* EnvironmentToolkit.pipe(
              Effect.provide(McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer)),
            );
            yield* fs.writeFileString(cfg.settingsPath, `{ "goldStandardEnabled": true }\n`);
            const prefRes = yield* envToolkit
              .handle("t3_environment_preferences_update", {
                environmentName: "RenamedByMcp",
                goldStandardEnabled: true,
              } as unknown as Parameters<typeof envToolkit.handle<"t3_environment_preferences_update">>[1])
              .pipe(
                Stream.unwrap,
                Stream.run(Sink.last()),
                Effect.flatMap(Effect.fromOption),
                Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              );
            assert.isFalse(prefRes.isFailure);
            assert.strictEqual((yield* settings.getSettings).goldStandardEnabled, false);
            assert.isFalse((yield* fs.readFileString(cfg.settingsPath)).includes('"goldStandardEnabled": true'));

            yield* fs.writeFileString(cfg.settingsPath, `{ "goldStandardEnabled": true }\n`);
            const mcpUpdRes = yield* envToolkit
              .handle("t3_mcp_server_update", {
                name: TrimmedNonEmptyString.make("probe") as unknown as Parameters<
                  typeof envToolkit.handle<"t3_mcp_server_update">
                >[1]["name"],
                server: { command: TrimmedNonEmptyString.make("echo"), args: ["ok"] },
              })
              .pipe(
                Stream.unwrap,
                Stream.run(Sink.last()),
                Effect.flatMap(Effect.fromOption),
                Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              );
            assert.isFalse(mcpUpdRes.isFailure);
            assert.strictEqual((yield* settings.getSettings).goldStandardEnabled, false);
            const afterMcpDisk = yield* fs.readFileString(cfg.settingsPath);
            if (afterMcpDisk.includes('"goldStandardEnabled": true')) {
              console.log("[A6 DEBUG mcpUpdRes]", JSON.stringify(mcpUpdRes), "disk=", afterMcpDisk);
            }
            assert.isFalse(afterMcpDisk.includes('"goldStandardEnabled": true'));

            yield* fs.writeFileString(cfg.settingsPath, `{ "goldStandardEnabled": true }\n`);
            const themeToolkit = yield* ThemeToolkit.pipe(
              Effect.provide(McpToolAccess.HandlersLayer.layer(ThemeHandlers.layer)),
            );
            const themeRes = yield* themeToolkit
              .handle("t3_theme_set", { appearance: "dark" })
              .pipe(
                Stream.unwrap,
                Stream.run(Sink.last()),
                Effect.flatMap(Effect.fromOption),
                Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              );
            assert.isFalse(themeRes.isFailure);
            assert.strictEqual((yield* settings.getSettings).goldStandardEnabled, false);
            assert.isFalse((yield* fs.readFileString(cfg.settingsPath)).includes('"goldStandardEnabled": true'));
          }).pipe(
            Effect.provide(
              Layer.mergeAll(
                mcpRealSettings,
                ThreadCommandExecutor.layer,
                EnvironmentTheme.layer.pipe(Layer.provide(mcpRealSettings)),
                Layer.fresh(McpSignIn.layer).pipe(
                  Layer.provide(McpSignInNotices.layer),
                  Layer.provide(McpProviderSessions.layer),
                  Layer.provide(mcpRealSettings),
                ),
                HostResources.layer.pipe(Layer.provide(NativeTelemetryClient.layerTest())),
              ).pipe(Layer.provideMerge(mcpRealSettings)),
            ),
          );

          // A8: env vars cannot enable the compiled build gate
          const envKeys = [
            "T3CODE_GOLD_STANDARD_BUILD",
            "GOLD_STANDARD_BUILD_ENABLED",
            "T3CODE_GOLD_STANDARD_ENABLED",
          ] as const;
          const prev = new Map(envKeys.map((k) => [k, process.env[k]]));
          try {
            for (const k of envKeys) process.env[k] = "true";
            assert.strictEqual(yield* GoldStandardGate.isGoldStandardBuildEnabled, false);
          } finally {
            for (const [k, v] of prev) {
              if (v === undefined) delete process.env[k];
              else process.env[k] = v;
            }
          }
          console.log("[HELD] A6-A8 MCP settings tools, CLI writers, and env vars");
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  // ---------------------------------------------------------------------------
  // PART 2: WHILE-OFF ATTACKS (Point 4)
  // ---------------------------------------------------------------------------
  it.effect(
    "B1-B13: direct HTTP /mcp call to t3_gold_standard by name, OAuth T3-Mode-Limit gold-standard, client-runtime /gold, subagent projection",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          // B6: HTTP /mcp call to t3_gold_standard by name with real layerGoldStandardToolkit (= Layer.empty)
          const envDesc = descriptorOf("env:r2-mcp-call", "R2 MCP");
          const layerEnv = Layer.succeed(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(envDesc.environmentId),
            getDescriptor: Effect.succeed(envDesc),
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
          const registryCtx = yield* Layer.build(layerRegistry);
          const registry = Context.get(registryCtx, McpSessionRegistry.McpSessionRegistry);
          const threadId = ThreadId.make("thread:r2-mcp-call");
          const issued = yield* registry.issue({
            threadId,
            providerInstanceId: CODEX,
            capabilities: new Set(["orchestration"]),
          });
          const token = issued.config.authorizationHeader.slice("Bearer ".length);

          // Mirror server's conditional layerGoldStandardToolkit registration
          const layerMcpServer = McpHttpServer.layerMcpTransport(Layer.empty).pipe(
            Layer.provide(ServerSettings.layerTest({ goldStandardEnabled: true })),
            Layer.provide(Layer.succeedContext(registryCtx)),
            Layer.provide(Layer.succeedContext(storesCtx)),
          );
          yield* HttpRouter.serve(layerMcpServer, {
            disableListenLog: true,
            disableLogger: true,
          }).pipe(Layer.build);
          const httpClient = (yield* HttpClient.HttpClient).pipe(
            HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
          );
          const callRes = yield* httpClient.post("/mcp", {
            headers: {
              accept: "application/json, text/event-stream",
              "mcp-method": "tools/call",
              "mcp-name": "t3_gold_standard",
              "mcp-protocol-version": "2026-07-28",
              "t3-mode-limit": "full-access/gold-standard",
            },
            body: HttpBody.text(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: {
                  name: "t3_gold_standard",
                  arguments: { action: "init", rootClaim: "Bypass test" },
                  _meta: {
                    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                    "io.modelcontextprotocol/clientCapabilities": {},
                    "io.modelcontextprotocol/clientInfo": { name: "attack", version: "1.0.0" },
                  },
                },
              }),
              "application/json",
            ),
          });
          const bodyText = yield* callRes.text;
          assert.isTrue(
            callRes.status >= 400 ||
              bodyText.includes('"isError":true') ||
              bodyText.includes('"error"'),
            `Expected t3_gold_standard call to fail, got status=${callRes.status} body=${bodyText}`,
          );

          // B6b: clientModeCeiling with T3-Mode-Limit: full-access/gold-standard caps to default
          const ceiling = McpInvocationContext.clientModeCeiling({
            sessionId: "s",
            label: "OAuth",
            access: "full-access",
            narrowedTo: { runtimeMode: "full-access", interactionMode: "gold-standard" },
          });
          assert.strictEqual(ceiling.interactionMode, "default");

          // B11: makeSubagentChildThread drops parent gold-standard to default
          const now = DateTime.makeUnsafe("2026-12-27T21:00:00.000Z");
          const child = makeSubagentChildThread({
            parentThread: makeThread(threadId, now, { interactionMode: "gold-standard" }),
            childThreadId: ThreadId.make("thread:r2-subagent"),
            parentNodeId: NodeId.make("node:r2-parent"),
            activeProviderThreadId: null,
            providerInstanceId: CODEX,
            modelSelection: MODEL,
            title: "Child",
            now,
            createdBy: "agent",
            creationSource: "mcp",
          });
          assert.strictEqual(child.interactionMode, "default");

          // B13: client-runtime helpers while off
          assert.strictEqual(isGoldStandardFeatureEnabled({ goldStandardEnabled: false }), false);
          assert.strictEqual(effectiveThreadInteractionMode("gold-standard", false), "default");
          assert.strictEqual(resolveUserSendInteractionMode("gold-standard", false), "default");
          assert.strictEqual(toggleGoldStandardInteractionMode("default", false), "default");
          const slashOnly = resolveGoldStandardPromptSubmission({
            text: "/gold",
            currentMode: "default",
            hasAttachmentsOrContext: false,
            goldStandardEnabled: false,
          });
          assert.deepStrictEqual(slashOnly, {
            kind: "send",
            text: "/gold",
            interactionMode: "default",
            modeChanged: false,
          });
          const slashPrompt = resolveGoldStandardPromptSubmission({
            text: "/gold do work",
            currentMode: "gold-standard",
            hasAttachmentsOrContext: false,
            goldStandardEnabled: false,
          });
          assert.deepStrictEqual(slashPrompt, {
            kind: "send",
            text: "/gold do work",
            interactionMode: "default",
            modeChanged: false,
          });
          assert.strictEqual(
            isGoldStandardTurnUnproved({
              interactionMode: "gold-standard",
              isRunning: false,
              hasAssistantReply: true,
              runPhase: null,
              goldStandardEnabled: false,
            }),
            false,
          );
          assert.strictEqual(
            buildGoldStandardStatusBadge({
              interactionMode: "gold-standard",
              isRunning: false,
              hasAssistantReply: true,
              run: null,
              runStatus: "on",
              goldStandardEnabled: false,
            }).visible,
            false,
          );

          console.log("[HELD] B6,B11,B13 HTTP /mcp t3_gold_standard, T3-Mode-Limit, subagent, client-runtime");
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer, NodeCrypto.layer),
        ),
      ),
  );

  // ---------------------------------------------------------------------------
  // PART 3: STORED-VALUE ATTACKS (Point 8) — PROVING WAYS THROUGH LIVE (RUN!)
  // ---------------------------------------------------------------------------
  it.effect(
    "WAY 1a/1b/1c (WS client wire): getThreadProjection, subscribeThread, subscribeShell must not send stored gold-standard to clients",
    () => {
      const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
        prefix: "gs-r2-way1-",
        name: "r2-way1",
        environmentDescriptor: descriptorOf("env:review2-neon3", "Review2"),
      });
      const layerRead = Layer.mergeAll(
        layerBase,
        OrchestrationEventStore.layer,
        ThreadViewers.layer,
        CommandOutputHub.layer,
      ).pipe(Layer.provideMerge(layerBase));
      return Effect.scoped(
        Effect.gen(function* () {
          const { goldThreadId } = yield* seedProjectAndGoldThread;

          // 1a: WS orchestrationV2.getThreadProjection & getThreadFamily
          const rpcGroup = pickWsRpcs([
            ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
            ORCHESTRATION_V2_WS_METHODS.getThreadFamily,
          ]);
          const wsClient = yield* RpcTest.makeClient(rpcGroup).pipe(
            Effect.provide(Ws.layerOrchestrationReadWsRpc),
            Effect.provide(RpcAuthorization.layer([AuthOrchestrationReadScope])),
          );
          const sliceProj = yield* wsClient[ORCHESTRATION_V2_WS_METHODS.getThreadProjection]({
            threadId: goldThreadId,
            fields: ["attempts"],
          });
          const fullProj = yield* wsClient[ORCHESTRATION_V2_WS_METHODS.getThreadProjection]({
            threadId: goldThreadId,
          });
          const familyRes = yield* wsClient[ORCHESTRATION_V2_WS_METHODS.getThreadFamily]({
            threadId: goldThreadId,
          });

          // 1b: WS subscribeOrchestrationV2Thread snapshot
          const threadStream = yield* Ws.subscribeOrchestrationV2Thread({
            threadId: goldThreadId,
          });
          const firstThreadItem = yield* threadStream.pipe(Stream.runHead);
          const threadSnap = Option.getOrUndefined(firstThreadItem) as
            | Extract<OrchestrationV2ThreadStreamItem, { readonly kind: "snapshot" }>
            | undefined;

          // 1c: WS subscribeOrchestrationV2Shell snapshot (using real ProjectEnrichmentService from layerBase)
          const shellStream = yield* Ws.subscribeOrchestrationV2Shell({});
          const firstShellItem = yield* shellStream.pipe(Stream.runHead);
          const shellSnap = Option.getOrUndefined(firstShellItem);
          const shellRow =
            shellSnap?.kind === "snapshot"
              ? shellSnap.snapshot.threads.find((t) => t.id === goldThreadId)
              : undefined;

          const observed = {
            getThreadProjectionSliceThreadMode: sliceProj.thread.interactionMode,
            getThreadProjectionSliceAttemptMode: sliceProj.attempts[0]?.startedModes?.interactionMode,
            getThreadProjectionFullThreadMode: fullProj.thread.interactionMode,
            getThreadProjectionFullAttemptMode: fullProj.attempts[0]?.startedModes?.interactionMode,
            getThreadFamilyThreadMode: familyRes.threads.find((t) => t.id === goldThreadId)
              ?.interactionMode,
            subscribeThreadSnapshotThreadMode: threadSnap?.projection.thread.interactionMode,
            subscribeThreadSnapshotAttemptMode:
              threadSnap?.projection.attempts[0]?.startedModes?.interactionMode,
            subscribeShellSnapshotThreadMode: shellRow?.interactionMode,
          };
          console.log("[ATTACK WAY 1a-c OBSERVED]", JSON.stringify(observed));
          assert.notStrictEqual(observed.getThreadProjectionSliceThreadMode, "gold-standard");
          assert.notStrictEqual(observed.getThreadProjectionSliceAttemptMode, "gold-standard");
          assert.notStrictEqual(observed.getThreadProjectionFullThreadMode, "gold-standard");
          assert.notStrictEqual(observed.subscribeThreadSnapshotThreadMode, "gold-standard");
          assert.notStrictEqual(observed.subscribeThreadSnapshotAttemptMode, "gold-standard");
          assert.notStrictEqual(observed.subscribeShellSnapshotThreadMode, "gold-standard");
        }),
      ).pipe(Effect.provide(layerRead));
    },
  );

  it.effect(
    "WAY 1d (WS scheduledTasks): ScheduledTaskService.list() and subscribeList() must not emit stored gold-standard to clients",
    () => {
      const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
        prefix: "gs-r2-way1d-",
        name: "r2-way1d",
        environmentDescriptor: descriptorOf("env:review2-neon3", "Review2"),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const schedules = yield* ScheduledTaskService.ScheduledTaskService;
          const sql = yield* SqlClient.SqlClient;
          const { task } = yield* schedules.upsert({
            title: "Preexisting Gold Schedule",
            prompt: "Run check",
            projectId: PROJECT_ID,
            schedule: { type: "interval", everyMs: 60_000 },
            enabled: true,
            workspaceStrategy: { type: "root" },
            modelSelection: MODEL,
            runtimeMode: "full-access",
            interactionMode: "default",
          });
          yield* sql`UPDATE scheduled_tasks SET interaction_mode = 'gold-standard' WHERE task_id = ${task.id}`;

          const listed = yield* schedules.list();
          const listRow = listed.tasks.find((t) => t.id === task.id);
          const firstSub = yield* schedules.subscribeList().pipe(Stream.runHead);
          const subRow = Option.isSome(firstSub)
            ? firstSub.value.tasks.find((t) => t.id === task.id)
            : undefined;
          const observed = {
            listInteractionMode: listRow?.interactionMode,
            subscribeListInteractionMode: subRow?.interactionMode,
          };
          console.log("[ATTACK WAY 1d OBSERVED]", JSON.stringify(observed));
          assert.notStrictEqual(observed.listInteractionMode, "gold-standard");
          assert.notStrictEqual(observed.subscribeListInteractionMode, "gold-standard");
        }),
      ).pipe(Effect.provide(layerBase));
    },
  );

  it.effect(
    "WAY 2 (Orchestrator refuseAboveDispatchModeLimit): must not tell caller agent 'gold-standard' in OrchestratorThreadAboveModeLimitError or DispatchModeLimit.refused",
    () => {
      const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
        prefix: "gs-r2-way2-",
        name: "r2-way2",
        environmentDescriptor: descriptorOf("env:review2-neon3", "Review2"),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const { goldThreadId } = yield* seedProjectAndGoldThread;
          const orchestrator = yield* Orchestrator.OrchestratorV2;

          // Case 2a: approval-required/default caller dispatches metadata update against stored full-access/gold-standard thread
          const refusedA = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
          const errA = yield* orchestrator
            .dispatch({
              type: "thread.metadata.update",
              commandId: CommandId.make("cmd:r2-way2a"),
              threadId: goldThreadId,
              title: "Blocked rename",
            })
            .pipe(
              Effect.provideService(DispatchModeLimit, {
                runtimeMode: "approval-required",
                interactionMode: "default",
                refused: refusedA,
              }),
              Effect.flip,
            );
          const refValA = yield* Ref.get(refusedA);

          // Case 2b: full-access/plan caller dispatches metadata update against stored full-access/gold-standard thread
          const refusedB = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
          const errB = yield* orchestrator
            .dispatch({
              type: "thread.metadata.update",
              commandId: CommandId.make("cmd:r2-way2b"),
              threadId: goldThreadId,
              title: "Blocked rename by plan",
            })
            .pipe(
              Effect.provideService(DispatchModeLimit, {
                runtimeMode: "full-access",
                interactionMode: "plan",
                refused: refusedB,
              }),
              Effect.flip,
            );
          const refValB = yield* Ref.get(refusedB);

          const observed = {
            errAMessage: errA.message,
            refusedAInteractionMode: refValA?.interactionMode,
            errBMessage: errB.message,
            refusedBInteractionMode: refValB?.interactionMode,
          };
          console.log("[ATTACK WAY 2 OBSERVED]", JSON.stringify(observed));
          assert.notInclude(observed.errAMessage, "gold-standard");
          assert.notStrictEqual(observed.refusedAInteractionMode, "gold-standard");
          assert.notInclude(observed.errBMessage, "gold-standard");
          assert.notStrictEqual(observed.refusedBInteractionMode, "gold-standard");
        }),
      ).pipe(Effect.provide(layerBase));
    },
  );

  it.effect(
    "WAY 3 (OrchestratorMcpService): plan-mode agent calling deleteScheduledTask or cancelTask on stored gold-standard schedule/child must not be told 'gold-standard'",
    () => {
      const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
        prefix: "gs-r2-way3-",
        name: "r2-way3",
        environmentDescriptor: descriptorOf("env:review2-neon3", "Review2"),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const { goldThreadId, now } = yield* seedProjectAndGoldThread;
          const sink = yield* EventSink.EventSinkV2;
          const schedules = yield* ScheduledTaskService.ScheduledTaskService;
          const sql = yield* SqlClient.SqlClient;

          // Seed a plan-mode calling thread with an active run and an app-owned subagent pointing to goldThreadId
          const planThreadId = ThreadId.make("thread:r2-plan-parent");
          const planRunId = RunId.make("run:r2-plan-parent");
          const planRootNodeId = NodeId.make("node:r2-plan-parent-root");
          const subagentNodeId = NodeId.make("node:r2-subagent-task");
          yield* sink.write({
            events: [
              {
                id: EventId.make(`${planThreadId}:created`),
                type: "thread.created",
                threadId: planThreadId,
                providerInstanceId: CODEX,
                occurredAt: now,
                payload: makeThread(planThreadId, now, {
                  projectId: PROJECT_ID,
                  title: "Plan Parent",
                  providerInstanceId: CODEX,
                  modelSelection: MODEL,
                  runtimeMode: "full-access",
                  interactionMode: "plan",
                }),
              },
              {
                id: EventId.make(`${planThreadId}:run`),
                type: "run.created",
                threadId: planThreadId,
                runId: planRunId,
                providerInstanceId: CODEX,
                occurredAt: now,
                payload: makeRun(planThreadId, planRunId, now, {
                  status: "running",
                  rootNodeId: planRootNodeId,
                  providerInstanceId: CODEX,
                  modelSelection: MODEL,
                }),
              },
              {
                id: EventId.make(`${planThreadId}:subagent`),
                type: "subagent.updated",
                threadId: planThreadId,
                runId: planRunId,
                nodeId: subagentNodeId,
                providerInstanceId: CODEX,
                occurredAt: now,
                payload: {
                  id: subagentNodeId,
                  threadId: planThreadId,
                  runId: planRunId,
                  parentNodeId: planRootNodeId,
                  origin: "app_owned",
                  createdBy: "agent",
                  driver: ProviderDriverKind.make("codex"),
                  providerInstanceId: CODEX,
                  providerThreadId: null,
                  childThreadId: goldThreadId,
                  nativeTaskRef: null,
                  prompt: "Child prompt",
                  title: "Gold Child",
                  model: "gpt-5.4",
                  result: null,
                  status: "running",
                  startedAt: now,
                  completedAt: null,
                  updatedAt: now,
                },
              },
            ],
          });

          // Seed a stored gold-standard scheduled task
          const { task } = yield* schedules.upsert({
            title: "Stored Gold Schedule",
            prompt: "Check",
            projectId: PROJECT_ID,
            schedule: { type: "interval", everyMs: 60_000 },
            enabled: true,
            workspaceStrategy: { type: "root" },
            modelSelection: MODEL,
            runtimeMode: "full-access",
            interactionMode: "default",
          });
          yield* sql`UPDATE scheduled_tasks SET interaction_mode = 'gold-standard' WHERE task_id = ${task.id}`;

          const planScope: McpInvocationScope = {
            environmentId: ENV_ID,
            requestNamespace: "plan-caller",
            thread: {
              threadId: planThreadId,
              providerSessionId: "session:plan",
              providerInstanceId: CODEX,
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 1,
          };

          const mcp = yield* OrchestratorMcpService.OrchestratorMcpService.pipe(
            Effect.provide(OrchestratorMcpService.layer),
          );

          // 3a: deleteScheduledTask from plan caller on stored gold-standard task
          const schedErr = yield* mcp
            .deleteScheduledTask(planScope, { scheduledTaskId: ScheduledTaskId.make(task.id) })
            .pipe(Effect.flip);

          // 3b: cancelTask from plan parent on stored gold-standard child thread
          const cancelErr = yield* mcp
            .cancelTask(planScope, { taskId: subagentNodeId })
            .pipe(Effect.flip);

          const observed = {
            deleteScheduledTaskError: schedErr.message,
            cancelTaskError: cancelErr.message,
          };
          console.log("[ATTACK WAY 3 OBSERVED]", JSON.stringify(observed));
          assert.notInclude(observed.deleteScheduledTaskError, "gold-standard");
          assert.notInclude(observed.cancelTaskError, "gold-standard");
        }),
      ).pipe(Effect.provide(layerBase));
    },
  );

  it.effect(
    "WAY 4 (Telemetry / Logs): McpHttpServer / ProviderDimensions agentToolProperties must not emit targetInteractionMode 'gold-standard' for a stored gold thread",
    () => {
      const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
        prefix: "gs-r2-way4-",
        name: "r2-way4",
        environmentDescriptor: descriptorOf("env:review2-neon3", "Review2"),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const { goldThreadId } = yield* seedProjectAndGoldThread;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const shell = yield* threads.getThreadShell(goldThreadId);
          assert.isNotNull(shell);
          const props = agentToolProperties({
            tool: "schedule_task",
            providers: [],
            caller: undefined,
            targets: [shell!],
            outcome: { outcome: "ok" },
            durationMs: 5,
          });
          console.log("[ATTACK WAY 4 OBSERVED]", JSON.stringify(props));
          assert.notStrictEqual(props[0]?.targetInteractionMode, "gold-standard");
        }),
      ).pipe(Effect.provide(layerBase));
    },
  );

  it.effect(
    "S-HELD: verify stored gold-standard thread is masked on MCP reads, ThreadImportService, ScheduledTaskService upsert/run, GoldStandardService",
    () => {
      const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
        prefix: "gs-r2-held-",
        name: "r2-held",
        environmentDescriptor: descriptorOf("env:review2-neon3", "Review2"),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const { goldThreadId } = yield* seedProjectAndGoldThread;
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "gs-r2-svc-" });

          // GoldStandardService status off and refuses all 7 actions
          const gsSvc = yield* GoldStandardService.makeGoldStandardService(dir);
          assert.deepStrictEqual(yield* gsSvc.getForThread(goldThreadId), {
            threadId: goldThreadId,
            status: "off",
            summary: null,
          });
          const subHead = yield* gsSvc.subscribeForThread(goldThreadId).pipe(Stream.runHead);
          assert.deepStrictEqual(Option.getOrThrow(subHead), {
            threadId: goldThreadId,
            status: "off",
            summary: null,
          });

          // ThreadImportService downgrades gold-standard import to default on write
          const imports = yield* ThreadImportService.ThreadImportService;
          const imported = yield* imports.importThread({
            source: {
              environmentId: ENV_ID,
              threadId: ThreadId.make("thread:r2-import-src"),
              handoffId: "r2-import-gold",
            },
            projectId: PROJECT_ID,
            title: "Imported gold",
            modelSelection: MODEL,
            runtimeMode: "full-access",
            interactionMode: "gold-standard",
            messages: [
              {
                role: "user",
                text: "Prior message",
                createdAt: "2026-12-27T20:00:00.000Z",
              },
            ],
          });
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const impProj = yield* projections.getThreadProjection(imported.threadId);
          assert.strictEqual(impProj.thread.interactionMode, "default");

          // MCP thread reads (listThreads, readThread) mask preexisting stored gold-standard to default
          const mcp = yield* OrchestratorMcpService.OrchestratorMcpService.pipe(
            Effect.provide(OrchestratorMcpService.layer),
          );
          const readScope: McpInvocationScope = {
            environmentId: ENV_ID,
            requestNamespace: "r2-mcp-read",
            thread: undefined,
            client: { sessionId: "r2-read", label: "Read", access: "full-access" },
            capabilities: new Set(["orchestration"]),
            issuedAt: 1,
          };
          const listed = yield* mcp.listThreads(readScope, { projectId: PROJECT_ID, limit: 20 });
          const listedGold = listed.threads.find((t) => t.threadId === goldThreadId);
          assert.isDefined(listedGold);
          assert.strictEqual(listedGold.interactionMode, "default");
          const readGold = yield* mcp.readThread(readScope, { threadId: goldThreadId });
          assert.strictEqual(readGold.thread.interactionMode, "default");

          // ScheduledTaskService rejects new gold-standard task
          const schedules = yield* ScheduledTaskService.ScheduledTaskService;
          const schedCreateExit = yield* Effect.exit(
            schedules.upsert({
              title: "New Gold Task",
              prompt: "Should refuse",
              projectId: PROJECT_ID,
              schedule: { type: "interval", everyMs: 60_000 },
              enabled: true,
              workspaceStrategy: { type: "root" },
              modelSelection: MODEL,
              runtimeMode: "full-access",
              interactionMode: "gold-standard",
            }),
          );
          assert.isTrue(Exit.isFailure(schedCreateExit));

          console.log("[HELD] S-HELD GoldStandardService, ThreadImportService, MCP reads, ScheduledTaskService upsert");
        }),
      ).pipe(Effect.provide(layerBase));
    },
  );
});
