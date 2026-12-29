import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import {
  EventId,
  IsoDateTime,
  NodeId,
  ProjectId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  GOLD_STANDARD_CODEX_CONTEXT_KEY,
  GOLD_STANDARD_MODE_INSTRUCTIONS,
  GOLD_STANDARD_NO_MCP_INSTRUCTIONS,
  GOLD_STANDARD_RPC_METHODS,
  GOLD_STANDARD_SCAN_ENTRIES,
  GOLD_STANDARD_SETTING_KEY,
  GOLD_STANDARD_TOOL_NAME,
  GOLD_STANDARD_WIRE_MODE,
} from "@t3tools/contracts/goldStandardStrings.on";
import { OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpInteractionMode,
  OrchestratorMcpThreadImportInput,
} from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import { interactionModeInstructions } from "@t3tools/provider-core/server/interactionModeInstructions";
import {
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makeSubagentChildThread } from "@t3tools/provider-core/server/subagentProjection";
import { CursorDriver } from "@t3tools/provider-cursor/server";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as FileSystem from "effect/FileSystem";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";

import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import { classifyForbiddenShippingModule } from "../../../../scripts/lib/shippingBoundary.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { resolveInteractionMode } from "../mcp/delegatedTaskModes.ts";
import { AttachmentToolkit } from "../mcp/toolkits/attachment/tools.ts";
import { DeviceScreenshotToolkit, DeviceStandardToolkit } from "../mcp/toolkits/device/tools.ts";
import { EnvironmentToolkit } from "../mcp/toolkits/environment/tools.ts";
import { FeedbackToolkit } from "../mcp/toolkits/feedback/tools.ts";
import { HomeWidgetToolkit } from "../mcp/toolkits/homeWidgets/tools.ts";
import { HtmlPreviewToolkit, HtmlRenderToolkit } from "../mcp/toolkits/html/tools.ts";
import { IssuesToolkit } from "../mcp/toolkits/issues/tools.ts";
import { MessageToolkit } from "../mcp/toolkits/message/tools.ts";
import { OrchestratorToolkit } from "../mcp/toolkits/orchestrator/tools.ts";
import { PreviewSnapshotToolkit, PreviewStandardToolkit } from "../mcp/toolkits/preview/tools.ts";
import { PreviewControlsToolkit } from "../mcp/toolkits/previewControls/tools.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import { PullRequestsToolkit } from "../mcp/toolkits/pullRequests/tools.ts";
import { ScribeTailToolkit } from "../mcp/toolkits/scribeTail/tools.ts";
import { ShareToolkit } from "../mcp/toolkits/share/tools.ts";
import { ThemeToolkit } from "../mcp/toolkits/theme/tools.ts";
import { ThreadToolkit } from "../mcp/toolkits/thread/tools.ts";
import { ToolSearchToolkit } from "../mcp/toolkits/toolSearch/tools.ts";
import { WorkflowToolkit } from "../mcp/toolkits/workflow/tools.ts";
import { WorktreeToolkit } from "../mcp/toolkits/worktree/tools.ts";
import * as ClaudeAdapter from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { layerReaderDatabase } from "../persistence/testkit/SqliteRouting.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { BUILT_IN_DRIVERS } from "../provider/builtInDrivers.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Ref from "effect/Ref";

const ISO_NOW = IsoDateTime.make("2026-12-28T12:00:00.000Z");
const NOW = DateTime.makeUnsafe(ISO_NOW);
const CODEX = ProviderInstanceId.make("codex");
const MODEL = { instanceId: CODEX, model: "gpt-5.4" };
const REPO_CWD = process.cwd();
const NODE_BIN = process.execPath;
const decodeMode = Schema.decodeUnknownSync(ProviderInteractionMode);
const decodeMcpMode = Schema.decodeUnknownSync(OrchestratorMcpInteractionMode);
const decodeRuntimePolicy = Schema.decodeSync(ProviderAdapter.ProviderAdapterRuntimePolicy);
const decodeCommandJson = Schema.decodeUnknownSync(Schema.fromJsonString(OrchestrationV2Command));
const decodeScheduledUpsertJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(ScheduledTaskUpsertInput),
);
const decodeThreadImportJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(OrchestratorMcpThreadImportInput),
);

const layerV2Stores = EventSink.layer.pipe(
  Layer.provideMerge(EventStore.layer),
  Layer.provideMerge(
    Layer.mergeAll(
      OrchestrationEventStore.layer,
      ProjectionStoreV2.layer.pipe(Layer.provide(NodeCrypto.layer)),
    ),
  ),
  Layer.provideMerge(SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer))),
);

const layerLegacyDb = layerReaderDatabase;
const layerLegacyEventStore = EventStore.layer.pipe(Layer.provideMerge(layerLegacyDb));
const layerLegacyProjectionStore = ProjectionStoreV2.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(layerLegacyDb),
);
const layerLegacyStores = Layer.mergeAll(
  layerLegacyDb,
  layerLegacyEventStore,
  layerLegacyProjectionStore,
);
const layerLegacySink = EventSink.layer.pipe(Layer.provide(layerLegacyStores));
const layerLegacyImporterOnly = LegacyV1ThreadImporter.layer.pipe(
  Layer.provide(Layer.mergeAll(layerLegacyStores, layerLegacySink)),
);
const layerLegacyImporter = Layer.mergeAll(
  layerLegacyStores,
  layerLegacySink,
  layerLegacyImporterOnly,
);

describe("Stage 1 carbon5 server, provider, persistence, and built-binary attacks", () => {
  it("normalizes unoffered modes across command/task wire schemas and keeps error texts free of mode strings", () => {
    for (const variant of [
      GOLD_STANDARD_WIRE_MODE,
      "GOLD-STANDARD",
      "gold_standard",
      "gold standard",
      "future-mode",
      "",
    ]) {
      assert.strictEqual(decodeMode(variant), "default");
      assert.strictEqual(decodeMcpMode(variant), "default");
    }
    assert.strictEqual(decodeMcpMode("inherit"), "inherit");
    assert.strictEqual(decodeMcpMode("plan"), "plan");

    const rawCreateJson = `{"type":"thread.create","createdBy":"user","creationSource":"web","commandId":"cmd:c5:1","threadId":"thread:c5:1","projectId":"proj:c5","title":"Test","modelSelection":{"instanceId":"codex","model":"gpt-5.4"},"runtimeMode":"full-access","interactionMode":"\\u0067old-standard","branch":null,"worktreePath":null}`;
    const decodedCreate = decodeCommandJson(rawCreateJson);
    assert.strictEqual(decodedCreate.type, "thread.create");
    if (decodedCreate.type === "thread.create") {
      assert.strictEqual(decodedCreate.interactionMode, "default");
    }

    const rawSetModeJson = `{"type":"thread.interaction-mode.set","commandId":"cmd:c5:2","threadId":"thread:c5:1","interactionMode":${JSON.stringify(GOLD_STANDARD_WIRE_MODE)}}`;
    const decodedSetMode = decodeCommandJson(rawSetModeJson);
    assert.strictEqual(decodedSetMode.type, "thread.interaction-mode.set");
    if (decodedSetMode.type === "thread.interaction-mode.set") {
      assert.strictEqual(decodedSetMode.interactionMode, "default");
    }

    const rawTaskJson = `{"title":"Scheduled c5","prompt":"Check","enabled":true,"schedule":{"type":"interval","everyMs":60000},"projectId":"proj:c5","workspaceStrategy":{"type":"root"},"modelSelection":{"instanceId":"codex","model":"gpt-5.4"},"runtimeMode":"full-access","interactionMode":"\\u0067old-standard"}`;
    const decodedTask = decodeScheduledUpsertJson(rawTaskJson);
    assert.strictEqual(decodedTask.interactionMode, "default");

    const rawImportJson = `{"source":{"environmentId":"env:c5-peer","threadId":"thread:c5-peer","handoffId":"handoff-c5"},"projectId":"proj:c5","title":"Imported gold thread","modelSelection":{"instanceId":"codex","model":"gpt-5.4"},"runtimeMode":"full-access","interactionMode":"\\u0067old-standard","messages":[{"role":"user","text":"Keep ${GOLD_STANDARD_WIRE_MODE} in user text","createdAt":"2026-12-28T12:00:00.000Z"}]}`;
    const decodedImport = decodeThreadImportJson(rawImportJson);
    assert.strictEqual(decodedImport.interactionMode, "default");
    assert.include(decodedImport.messages[0]?.text ?? "", GOLD_STANDARD_WIRE_MODE);

    for (const nonString of [42, true, null, {}, ["gold-standard"]]) {
      let message = "";
      try {
        decodeMode(nonString);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      assert.isAbove(message.length, 0);
      assert.include(message, '"default"');
      assert.include(message, '"plan"');
      assert.notInclude(message.toLowerCase(), "gold");
    }
  });

  it("omits unoffered mode strings from every WS RPC schema and every MCP toolkit schema", () => {
    const rpcNames = [...WsRpcGroup.requests.keys(), ...Object.values(WS_METHODS)];
    assert.notInclude(rpcNames, GOLD_STANDARD_RPC_METHODS.getForThread);
    assert.notInclude(rpcNames, GOLD_STANDARD_RPC_METHODS.subscribeForThread);

    for (const [tag, rpc] of WsRpcGroup.requests) {
      for (const [label, schema] of [
        ["payload", rpc.payloadSchema],
        ["success", rpc.successSchema],
        ["error", rpc.errorSchema],
      ] as const) {
        const doc = JSON.stringify(Schema.toJsonSchemaDocument(schema));
        assert.notInclude(doc, GOLD_STANDARD_WIRE_MODE, `${tag} ${label} leaked wire mode`);
        assert.notInclude(doc, GOLD_STANDARD_SETTING_KEY, `${tag} ${label} leaked setting key`);
        assert.notInclude(doc, GOLD_STANDARD_TOOL_NAME, `${tag} ${label} leaked tool name`);
      }
    }

    const allToolkits = [
      OrchestratorToolkit,
      ThreadToolkit,
      MessageToolkit,
      EnvironmentToolkit,
      WorkflowToolkit,
      PullRequestsToolkit,
      ShareToolkit,
      ScribeTailToolkit,
      AttachmentToolkit,
      ProjectToolkit,
      FeedbackToolkit,
      PreviewControlsToolkit,
      ThemeToolkit,
      HomeWidgetToolkit,
      PreviewSnapshotToolkit,
      PreviewStandardToolkit,
      WorktreeToolkit,
      ToolSearchToolkit,
      IssuesToolkit,
      DeviceScreenshotToolkit,
      DeviceStandardToolkit,
      HtmlPreviewToolkit,
      HtmlRenderToolkit,
    ];
    for (const toolkit of allToolkits) {
      for (const [name, tool] of Object.entries(toolkit.tools)) {
        assert.notStrictEqual(name, GOLD_STANDARD_TOOL_NAME);
        assert.notInclude(name.toLowerCase(), "gold");
        const paramDoc = JSON.stringify(Tool.getJsonSchema(tool));
        assert.notInclude(paramDoc, GOLD_STANDARD_WIRE_MODE, `MCP ${name} leaked wire mode`);
        assert.notInclude(paramDoc, GOLD_STANDARD_SETTING_KEY, `MCP ${name} leaked setting key`);
        assert.notInclude(paramDoc, GOLD_STANDARD_TOOL_NAME, `MCP ${name} leaked tool name`);
      }
    }
  });

  it.effect(
    "normalizes caller mode before rank checks so escalation failure text never echoes gold-standard",
    () => {
      const decodedCallerAsk = decodeMcpMode(GOLD_STANDARD_WIRE_MODE);
      const decodedParentMode = decodeMode(GOLD_STANDARD_WIRE_MODE);
      return Effect.gen(function* () {
        const failure = yield* resolveInteractionMode("plan", decodedCallerAsk).pipe(Effect.flip);
        assert.strictEqual(failure.code, "interaction_mode_escalation_denied");
        assert.notInclude(failure.message.toLowerCase(), "gold");
        assert.include(
          failure.message,
          "Child interaction mode default is broader than parent mode plan",
        );

        const parent = makeThread(ThreadId.make("thread:c5-parent"), NOW, {
          projectId: ProjectId.make("proj:c5"),
          title: "Parent",
          providerInstanceId: CODEX,
          modelSelection: MODEL,
          runtimeMode: "full-access",
          interactionMode: decodedParentMode,
        });
        const child = makeSubagentChildThread({
          parentThread: parent,
          childThreadId: ThreadId.make("thread:c5-child"),
          parentNodeId: NodeId.make("node:c5-child"),
          activeProviderThreadId: ProviderThreadId.make("pt:c5-child"),
          providerInstanceId: CODEX,
          modelSelection: MODEL,
          title: "Child",
          now: NOW,
          createdBy: "agent",
          creationSource: "mcp",
        });
        assert.strictEqual(child.interactionMode, "default");
      });
    },
  );

  it.effect(
    "loads raw and escaped stored rows in getThreadShell, getShellSnapshot, getThreadProjection, and events without rewriting SQLite",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const sink = yield* EventSink.EventSinkV2;
        const projections = yield* ProjectionStoreV2.ProjectionStoreV2;
        const eventStore = yield* OrchestrationEventStore.OrchestrationEventStore;
        const tid = ThreadId.make("thread:c5-stored");

        const seed = makeThread(tid, NOW, {
          projectId: ProjectId.make("proj:c5-stored"),
          title: "Stored gold thread",
          providerInstanceId: CODEX,
          modelSelection: MODEL,
          runtimeMode: "full-access",
          interactionMode: "default",
        });
        yield* sink.write({
          events: [
            {
              id: EventId.make("c5:stored:created"),
              type: "thread.created",
              threadId: tid,
              providerInstanceId: CODEX,
              occurredAt: NOW,
              payload: seed,
            },
            {
              id: EventId.make("c5:stored:meta"),
              type: "thread.metadata-updated",
              threadId: tid,
              providerInstanceId: CODEX,
              occurredAt: NOW,
              payload: seed,
            },
          ],
        });

        const [threadRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${tid}
        `;
        const [metaRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_events WHERE event_id = 'c5:stored:meta'
        `;
        const escapedPayload = threadRow!.payload_json.replace(
          '"interactionMode":"default"',
          '"interactionMode":"\\u0067\\u006f\\u006c\\u0064-standard"',
        );
        const rawMetaPayload = metaRow!.payload_json.replace(
          '"interactionMode":"default"',
          `"interactionMode":${JSON.stringify(GOLD_STANDARD_WIRE_MODE)}`,
        );

        yield* sql`
          UPDATE orchestration_v2_projection_threads
          SET interaction_mode = ${GOLD_STANDARD_WIRE_MODE}, payload_json = ${escapedPayload}
          WHERE thread_id = ${tid}
        `;
        yield* sql`
          UPDATE orchestration_events
          SET payload_json = ${rawMetaPayload}
          WHERE event_id = 'c5:stored:meta'
        `;

        const shell = yield* projections.getThreadShell(tid);
        assert.strictEqual(shell?.interactionMode, "default");

        const shellSnap = yield* projections.getShellSnapshot();
        const snapThread = shellSnap.threads.find((entry) => entry.id === tid);
        assert.strictEqual(snapThread?.interactionMode, "default");

        const fullProj = yield* projections.getThreadProjection(tid);
        assert.strictEqual(fullProj.thread.interactionMode, "default");

        const events = yield* Stream.runCollect(eventStore.readAgentEvents({ threadId: tid }));
        const metaEvt = events.find((entry) => entry.event.type === "thread.metadata-updated");
        assert.strictEqual(
          (metaEvt?.event.payload as { readonly interactionMode?: string } | undefined)
            ?.interactionMode,
          "default",
        );

        const [afterThread] = yield* sql<{
          readonly interaction_mode: string;
          readonly payload_json: string;
        }>`
          SELECT interaction_mode, payload_json
          FROM orchestration_v2_projection_threads
          WHERE thread_id = ${tid}
        `;
        assert.strictEqual(afterThread?.interaction_mode, GOLD_STANDARD_WIRE_MODE);
        assert.strictEqual(afterThread?.payload_json, escapedPayload);

        const [afterMeta] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_events WHERE event_id = 'c5:stored:meta'
        `;
        assert.strictEqual(afterMeta?.payload_json, rawMetaPayload);
      }).pipe(Effect.provide(layerV2Stores)),
  );

  it.effect(
    "imports legacy V1 gold-standard threads as default while preserving user transcript text verbatim and leaving V1 rows untouched",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const importer = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
        const projections = yield* ProjectionStoreV2.ProjectionStoreV2;
        const tid = ThreadId.make("thread:c5-legacy-gold");
        const userQuote = `User asked about ${GOLD_STANDARD_WIRE_MODE} and ${GOLD_STANDARD_TOOL_NAME}`;

        yield* sql`
          INSERT INTO projection_projects (
            project_id, title, workspace_root, scripts_json, created_at, updated_at
          ) VALUES (
            'project:c5-legacy', 'Legacy C5', '/tmp/c5-legacy', '[]',
            '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO projection_threads (
            thread_id, project_id, title, model_selection_json, runtime_mode,
            interaction_mode, created_at, updated_at
          ) VALUES (
            ${tid}, 'project:c5-legacy', 'Legacy gold thread',
            '{"instanceId":"codex","model":"gpt-5.4"}', 'full-access', ${GOLD_STANDARD_WIRE_MODE},
            '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO projection_thread_messages (
            message_id, thread_id, role, text, is_streaming, created_at, updated_at
          ) VALUES (
            'msg:c5-legacy:1', ${tid}, 'user', ${userQuote}, 0,
            '2026-01-01T00:01:00.000Z', '2026-01-01T00:01:00.000Z'
          )
        `;

        yield* importer.reconcileShells;
        yield* importer.ensureTranscript(tid);

        const proj = yield* projections.getThreadProjection(tid);
        assert.strictEqual(proj.thread.interactionMode, "default");
        assert.strictEqual(proj.messages[0]?.text, userQuote);

        const [legacyRow] = yield* sql<{ readonly interaction_mode: string }>`
          SELECT interaction_mode FROM projection_threads WHERE thread_id = ${tid}
        `;
        assert.strictEqual(legacyRow?.interaction_mode, GOLD_STANDARD_WIRE_MODE);
      }).pipe(Effect.provide(layerLegacyImporter)),
  );

  it.effect(
    "clamps outgoing PeerMcpClient headers and interactionMode arguments while preserving user prompt text, and accepts inbound T3-Mode-Limit gold-standard as default",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const capturedModeLimits = yield* Ref.make<ReadonlyArray<string | undefined>>([]);
          const ProbeParams = Schema.Struct({
            task: Schema.optional(Schema.String),
            runtimeMode: Schema.optional(RuntimeMode),
            interactionMode: Schema.optional(Schema.String),
            children: Schema.optional(
              Schema.Array(Schema.Struct({ interactionMode: Schema.optional(Schema.String) })),
            ),
          });
          const ProbeResult = Schema.Struct({
            modes: Schema.String,
            rawInteractionMode: Schema.String,
            echoedTask: Schema.String,
            childModes: Schema.Array(Schema.String),
          });
          const ProbeToolkit = Toolkit.make(
            Tool.make("starts_probe", {
              description: "Reports resolved modes and raw received wire arguments.",
              parameters: ProbeParams,
              success: ProbeResult,
              dependencies: [McpInvocationContext.McpInvocationContext],
            }),
          );
          const probeHandlers = McpToolAccess.toLayer(ProbeToolkit, {
            starts_probe: McpToolAccess.reads((input: typeof ProbeParams.Type) =>
              McpInvocationContext.McpInvocationContext.pipe(
                Effect.map((scope) => {
                  const ceiling = McpInvocationContext.clientModeCeiling(scope.client);
                  const effectiveMode =
                    input.interactionMode === undefined
                      ? ceiling.interactionMode
                      : decodeMode(input.interactionMode);
                  return {
                    modes: `${ceiling.runtimeMode}/${effectiveMode}`,
                    rawInteractionMode: input.interactionMode ?? "none",
                    echoedTask: input.task ?? "",
                    childModes: (input.children ?? []).map(
                      (entry) => entry.interactionMode ?? "none",
                    ),
                  };
                }),
              ),
            ),
          });
          const layerRecordMcp = HttpRouter.middleware(
            (httpEffect) =>
              Effect.gen(function* () {
                const req = yield* HttpServerRequest.HttpServerRequest;
                if (req.url.startsWith("/mcp")) {
                  yield* Ref.update(capturedModeLimits, (seen) => [
                    ...seen,
                    req.headers[McpInvocationContext.MODE_LIMIT_HEADER],
                  ]);
                }
                return yield* httpEffect;
              }),
            { global: true },
          );
          const peerBox = descriptorOf("env:c5-peer", "Peer C5");
          const peer = yield* servePeer(
            peerBox,
            Layer.mergeAll(
              McpHttpServer.toolkitRegistration(ProbeToolkit, probeHandlers),
              McpHttpServer.layerToolSearch,
            ),
            layerRecordMcp,
          );
          const linkingCtx = yield* Layer.build(
            layerLinkingEnvironment(descriptorOf("env:c5-here", "Here C5")),
          );
          const links = Context.get(linkingCtx, PeerLinks.PeerLinks);
          const peerClient = Context.get(linkingCtx, PeerMcpClient.PeerMcpClient);
          yield* linkTo(links, peer);

          const unoffered = GOLD_STANDARD_WIRE_MODE as never;
          const userPrompt = `Discuss ${GOLD_STANDARD_WIRE_MODE} without rewriting user text`;
          const outboundOut = yield* peerClient.call({
            environmentId: peerBox.environmentId,
            tool: "starts_probe",
            arguments: {
              task: userPrompt,
              interactionMode: unoffered,
              children: [{ interactionMode: unoffered }, { interactionMode: "plan" }],
            },
            limits: { runtimeMode: "full-access", interactionMode: unoffered },
            success: ProbeResult,
          });
          assert.strictEqual(outboundOut.modes, "auto/default");
          assert.strictEqual(outboundOut.rawInteractionMode, "default");
          assert.strictEqual(outboundOut.echoedTask, userPrompt);
          expect(outboundOut.childModes).toEqual(["default", "plan"]);

          const recordedLimits = yield* Ref.get(capturedModeLimits);
          assert.isAbove(recordedLimits.length, 0);
          for (const headerVal of recordedLimits) {
            assert.strictEqual(headerVal, "full-access/default");
          }

          const peerBearer = (yield* Ref.get(peer.bearers))[0];
          assert.isDefined(peerBearer);
          const liveHttp = yield* HttpClient.HttpClient;
          const mcpUrl = `${peer.url}/mcp`;
          const headers = {
            accept: "application/json, text/event-stream",
            authorization: peerBearer!,
            "t3-mode-limit": `full-access/${GOLD_STANDARD_WIRE_MODE}`,
          };
          const initRes = yield* liveHttp.post(mcpUrl, {
            headers,
            body: HttpBody.text(
              `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"old-peer","version":"1.0.0"}}}`,
              "application/json",
            ),
          });
          assert.strictEqual(initRes.status, 200);
          const sessionHeaders = {
            ...headers,
            "mcp-session-id": initRes.headers["mcp-session-id"]!,
            "mcp-protocol-version": "2025-06-18",
          };
          const callRes = yield* liveHttp.post(mcpUrl, {
            headers: sessionHeaders,
            body: HttpBody.text(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 2,
                method: "tools/call",
                params: {
                  name: "starts_probe",
                  arguments: { interactionMode: GOLD_STANDARD_WIRE_MODE },
                },
              }),
              "application/json",
            ),
          });
          assert.strictEqual(callRes.status, 200);
          const callText = yield* callRes.text;
          assert.include(callText, "auto/default");

          const listRes = yield* liveHttp.post(mcpUrl, {
            headers: sessionHeaders,
            body: HttpBody.text(
              `{"jsonrpc":"2.0","id":3,"method":"tools/list","params":{}}`,
              "application/json",
            ),
          });
          const listText = yield* listRes.text;
          assert.notInclude(listText, GOLD_STANDARD_TOOL_NAME);

          const directGoldCall = yield* liveHttp.post(mcpUrl, {
            headers: sessionHeaders,
            body: HttpBody.text(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 4,
                method: "tools/call",
                params: { name: GOLD_STANDARD_TOOL_NAME, arguments: { action: "init" } },
              }),
              "application/json",
            ),
          });
          const directGoldText = yield* directGoldCall.text;
          assert.include(directGoldText, `Tool '${GOLD_STANDARD_TOOL_NAME}' not found`);
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, FetchHttpClient.layer))),
  );

  it("emits zero Gold Standard instructions or options across all 10 BUILT_IN_DRIVERS and prompt/query builders", () => {
    assert.deepStrictEqual(
      BUILT_IN_DRIVERS.map((driver) => driver.driverKind),
      [
        "codex",
        "claudeAgent",
        "cursor",
        "fx",
        "opencode",
        "antigravity",
        "kiro",
        "pi",
        "muse",
        "acpRegistry",
      ],
    );
    const unoffered = GOLD_STANDARD_WIRE_MODE as never;

    assert.isUndefined(interactionModeInstructions.instructionsForMode(unoffered, true));
    assert.isUndefined(interactionModeInstructions.instructionsForMode(unoffered, false));
    assert.isFalse(interactionModeInstructions.needsResetFromMode(unoffered));
    assert.isUndefined(interactionModeInstructions.codexAdditionalContext(unoffered));
    assert.isUndefined(interactionModeInstructions.claudePolicyTag(unoffered));
    assert.deepStrictEqual(interactionModeInstructions.piExtensionModeInstructions, {});

    const decodedRuntimePolicy = decodeRuntimePolicy({
      runtimeMode: "full-access",
      interactionMode: GOLD_STANDARD_WIRE_MODE,
      cwd: "/tmp/c5-claude",
    });
    assert.strictEqual(decodedRuntimePolicy.interactionMode, "default");
    assert.throws(() =>
      ProviderAdapter.ProviderAdapterRuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: unoffered,
        cwd: "/tmp/c5-claude",
      }),
    );
    const claudePolicy = ClaudeAdapter.claudeRuntimeQueryPolicyForRuntimePolicy({
      runtimeMode: "full-access",
      interactionMode: unoffered,
      cwd: "/tmp/c5-claude",
    });
    assert.isUndefined(claudePolicy.interactionModeTag);

    assert.strictEqual(CursorDriver.driverKind, "cursor");

    const outputs = [
      t3AcpPromptWithInstructions({
        prompt: "run check",
        state: {
          interactionMode: unoffered,
          hasT3Mcp: true,
          hasDeviceTools: true,
          hasBrowserTools: true,
        },
      }),
      t3AcpPromptWithInstructions({
        prompt: "run check",
        state: {
          interactionMode: unoffered,
          hasT3Mcp: false,
          hasDeviceTools: false,
          hasBrowserTools: false,
        },
      }),
      t3OrchestrationPrompt({
        prompt: "run check",
        hasT3Mcp: true,
        hasDeviceTools: true,
        hasBrowserTools: true,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
        browserInstructionsDelivered: false,
        interactionMode: unoffered,
      }),
      t3OrchestrationPrompt({
        prompt: "follow up",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        browserInstructionsDelivered: false,
        interactionMode: "default",
        previousInteractionMode: unoffered,
      }),
      t3OrchestrationSystemPrompt(true, true, true, unoffered) ?? "",
      t3OrchestrationSystemPrompt(false, false, false, unoffered) ?? "",
    ];

    const header = GOLD_STANDARD_MODE_INSTRUCTIONS.split("\n")[0]!;
    const noMcpLine = GOLD_STANDARD_NO_MCP_INSTRUCTIONS.split("\n")[2]!;
    for (const rendered of outputs) {
      assert.notInclude(rendered, header);
      assert.notInclude(rendered, noMcpLine);
      assert.notInclude(rendered, GOLD_STANDARD_TOOL_NAME);
      assert.notInclude(rendered, GOLD_STANDARD_CODEX_CONTEXT_KEY);
    }
    assert.isAbove(GOLD_STANDARD_SCAN_ENTRIES.length, 40);
  });

  it.effect(
    "loads settings.json containing retired goldStandardEnabled: true without error, strips the key, and does not rewrite settings.json on load",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-c5-settings-" });
          const cfgCtx = yield* Layer.build(
            ServerConfig.layerTest(REPO_CWD, baseDir).pipe(Layer.provide(NodeServices.layer)),
          );
          const cfg = Context.get(cfgCtx, ServerConfig.ServerConfig);
          yield* fs.makeDirectory(path.dirname(cfg.settingsPath), { recursive: true });
          const rawJson = `{\n  "${GOLD_STANDARD_SETTING_KEY}": true,\n  "guestSharingEnabled": false\n}\n`;
          yield* fs.writeFileString(cfg.settingsPath, rawJson);

          const settingsCtx = yield* Layer.build(
            ServerSettingsModule.layer.pipe(
              Layer.provide(ServerSecretStore.layer),
              Layer.provide(ManagedPolicy.layerTest()),
              Layer.provide(SqlitePersistence.layerMemory),
              Layer.provide(Layer.succeedContext(cfgCtx)),
              Layer.provide(NodeServices.layer),
              Layer.provide(NodeCrypto.layer),
            ),
          );
          const service = Context.get(settingsCtx, ServerSettingsModule.ServerSettingsService);
          const loaded = yield* service.getSettings;
          assert.isFalse(Object.hasOwn(loaded, GOLD_STANDARD_SETTING_KEY));
          const diskAfter = yield* fs.readFileString(cfg.settingsPath);
          assert.strictEqual(diskAfter, rawJson);
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "built server CLI ignores runtime Gold Standard env vars and settings.json key on a temp base-dir",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          const binPath = path.resolve(import.meta.dirname, "../../../dist/bin.mjs");
          if (!(yield* fs.exists(binPath))) return;

          const tmpBase = yield* fs.makeTempDirectoryScoped({ prefix: "t3-c5-built-bin-" });
          const userdataDir = path.join(tmpBase, "userdata");
          yield* fs.makeDirectory(userdataDir, { recursive: true });
          yield* fs.writeFileString(
            path.join(userdataDir, "settings.json"),
            JSON.stringify({ [GOLD_STANDARD_SETTING_KEY]: true }),
          );

          const runCli = (args: ReadonlyArray<string>, extraEnv?: Record<string, string>) =>
            Effect.scoped(
              Effect.gen(function* () {
                const handle = yield* spawner.spawn(
                  ChildProcess.make(NODE_BIN, [binPath, ...args], {
                    cwd: tmpBase,
                    env: {
                      GOLD_STANDARD_ENABLED: "1",
                      T3CODE_GOLD_STANDARD: "1",
                      VITE_GOLD_STANDARD: "1",
                      ...extraEnv,
                    },
                    extendEnv: true,
                    forceKillAfter: "5 seconds",
                  }),
                );
                const [output, exitCode] = yield* Effect.all(
                  [Stream.mkString(Stream.decodeText(handle.all)), handle.exitCode],
                  { concurrency: 2 },
                );
                return { exitCode: Number(exitCode), output };
              }),
            );

          const policySettings = yield* runCli(["policy", "settings"]);
          assert.strictEqual(policySettings.exitCode, 0);
          assert.notInclude(policySettings.output, GOLD_STANDARD_SETTING_KEY);
          assert.notInclude(policySettings.output.toLowerCase(), "goldstandard");
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "loads a CUSTOM managed policy file containing retired goldStandardEnabled without ManagedPolicyFileError",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-c5-policy-" });
          const policyPath = path.join(dir, "policy.json");
          yield* fs.writeFileString(
            policyPath,
            JSON.stringify({
              schemaVersion: 1,
              organization: "Example Corp",
              settings: {
                [GOLD_STANDARD_SETTING_KEY]: { value: false, locked: true },
              },
            }),
          );
          const loaded = yield* ManagedPolicy.load(policyPath);
          assert.isDefined(loaded.summary);
        }),
      ).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
      ),
  );

  it("refuses provider-testing, source-control-testing, and shared/testing modules at the shipping boundary", () => {
    for (const testLayerPath of [
      "@t3tools/provider-testing/replayGate",
      "packages/provider-testing/src/replayGate.ts",
      "@t3tools/source-control-testing/fixtures",
      "@t3tools/shared/testing/providerEnv",
      "packages/shared/src/testing/providerEnv.ts",
    ]) {
      assert.strictEqual(
        classifyForbiddenShippingModule(testLayerPath),
        "test_layer",
        `Expected shipping boundary to refuse ${testLayerPath}`,
      );
    }
  });

  it("declares on-side Gold Standard error, service, and UI identifiers in GOLD_STANDARD_SCAN_ENTRIES", () => {
    const declaredTexts = GOLD_STANDARD_SCAN_ENTRIES.map((entry) => entry.text);
    for (const onSideIdentifier of [
      "t3code-gold-standard-ephemeral",
      "GoldStandardError",
      "MitosisRequired",
      "composite_not_blind",
      "calibration_failed",
      "duplicate_witness_threads",
      "slash:gold",
    ]) {
      assert.include(
        declaredTexts,
        onSideIdentifier,
        `GOLD_STANDARD_SCAN_ENTRIES is missing on-side identifier ${onSideIdentifier}`,
      );
    }
  });
});
