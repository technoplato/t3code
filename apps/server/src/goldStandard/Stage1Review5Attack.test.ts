import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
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
} from "@t3tools/contracts/baseSchemas";
import {
  GOLD_STANDARD_CODEX_CONTEXT_KEY,
  GOLD_STANDARD_MODE_INSTRUCTIONS,
  GOLD_STANDARD_NO_MCP_INSTRUCTIONS,
  GOLD_STANDARD_RPC_METHODS,
  GOLD_STANDARD_SETTING_KEY,
  GOLD_STANDARD_TOOL_NAME,
  GOLD_STANDARD_WIRE_MODE,
} from "@t3tools/contracts/goldStandardStrings.on";
import {
  OrchestratorMcpInteractionMode,
  OrchestratorMcpThreadImportInput,
} from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  ALLOWED_PI_INTERACTION_MODES,
  ProviderInteractionMode,
} from "@t3tools/contracts/providerPolicy";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import {
  ClientServerSettingsPatch,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import {
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import { interactionModeInstructions } from "@t3tools/provider-core/server/interactionModeInstructions";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Tool from "effect/ai/Tool";

import { makeRun, makeThread } from "../../testkit/PersistenceFixtures.ts";
import {
  makeScheduledTaskServiceLayer,
  makeStubLaunchResult,
} from "../../testkit/ScheduledTaskHarness.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { interactionModeRuntime } from "../interactionModeRuntime.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import { resolveInteractionMode } from "../mcp/delegatedTaskModes.ts";
import { EnvironmentToolkit } from "../mcp/toolkits/environment/tools.ts";
import { HomeWidgetToolkit } from "../mcp/toolkits/homeWidgets/tools.ts";
import { IssuesToolkit } from "../mcp/toolkits/issues/tools.ts";
import { MessageToolkit } from "../mcp/toolkits/message/tools.ts";
import { OrchestratorToolkit } from "../mcp/toolkits/orchestrator/tools.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import { PullRequestsToolkit } from "../mcp/toolkits/pullRequests/tools.ts";
import { ScribeTailToolkit } from "../mcp/toolkits/scribeTail/tools.ts";
import { ShareToolkit } from "../mcp/toolkits/share/tools.ts";
import { ThemeToolkit } from "../mcp/toolkits/theme/tools.ts";
import { ThreadToolkit } from "../mcp/toolkits/thread/tools.ts";
import { WorkflowToolkit } from "../mcp/toolkits/workflow/tools.ts";
import { WorktreeToolkit } from "../mcp/toolkits/worktree/tools.ts";
import * as ClaudeAdapter from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as CodexAdapter from "../orchestration-v2/Adapters/CodexAdapter.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { makeSubagentChildThread } from "@t3tools/provider-core/server/subagentProjection";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import * as WorkflowAgentThreads from "../workflows/WorkflowAgentThreads.ts";
import { WorkflowAgents } from "../workflows/WorkflowAgents.ts";
import { WorkflowForge } from "../workflows/WorkflowForge.ts";

const ISO_NOW = IsoDateTime.make("2026-12-28T00:00:00.000Z");
const NOW = DateTime.makeUnsafe(ISO_NOW);
const CODEX = ProviderInstanceId.make("codex");
const CLAUDE = ProviderInstanceId.make("claude");
const MODEL = { instanceId: CODEX, model: "gpt-5.4" };
const PROJECT_ID = ProjectId.make("project:sr4313-neon5");
const THREAD_ID = ThreadId.make("thread:sr4313-neon5");
const RUN_ID = RunId.make("run:sr4313-neon5");
const NODE_ID = NodeId.make("node:sr4313-neon5");
const ATTEMPT_ID = RunAttemptId.make("attempt:sr4313-neon5");
const PROVIDER_THREAD_ID = ProviderThreadId.make("pt:sr4313-neon5");

const storageLayer = EventSink.layer.pipe(
  Layer.provideMerge(EventStore.layer),
  Layer.provideMerge(
    Layer.mergeAll(
      OrchestrationEventStore.layer,
      ProjectionStoreV2.layer.pipe(Layer.provide(NodeCrypto.layer)),
    ),
  ),
  Layer.provideMerge(SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer))),
);

describe("Stage 1 Review 5 — Independent Server Attack Suite (neon5)", () => {
  it("Part 4 — ALL WS RPC payload/success/error schemas + ALL 13 MCP toolkits omit unoffered mode", () => {
    for (const [tag, rpc] of WsRpcGroup.requests) {
      assert.notStrictEqual(tag, GOLD_STANDARD_RPC_METHODS.getForThread);
      assert.notStrictEqual(tag, GOLD_STANDARD_RPC_METHODS.subscribeForThread);
      const payloadJson = JSON.stringify(Schema.toJsonSchemaDocument(rpc.payloadSchema));
      const successJson = JSON.stringify(Schema.toJsonSchemaDocument(rpc.successSchema));
      const errorJson = JSON.stringify(Schema.toJsonSchemaDocument(rpc.errorSchema));
      for (const [part, text] of [
        ["payload", payloadJson],
        ["success", successJson],
        ["error", errorJson],
      ] as const) {
        assert.notInclude(text, GOLD_STANDARD_WIRE_MODE, `WS ${tag} ${part} leaked wire mode`);
        assert.notInclude(text, GOLD_STANDARD_SETTING_KEY, `WS ${tag} ${part} leaked setting key`);
      }
    }

    for (const [toolkitName, toolkit] of [
      ["OrchestratorToolkit", OrchestratorToolkit],
      ["ProjectToolkit", ProjectToolkit],
      ["ThreadToolkit", ThreadToolkit],
      ["EnvironmentToolkit", EnvironmentToolkit],
      ["WorkflowToolkit", WorkflowToolkit],
      ["WorktreeToolkit", WorktreeToolkit],
      ["PullRequestsToolkit", PullRequestsToolkit],
      ["IssuesToolkit", IssuesToolkit],
      ["ShareToolkit", ShareToolkit],
      ["MessageToolkit", MessageToolkit],
      ["ThemeToolkit", ThemeToolkit],
      ["HomeWidgetToolkit", HomeWidgetToolkit],
      ["ScribeTailToolkit", ScribeTailToolkit],
    ] as const) {
      for (const [name, tool] of Object.entries(toolkit.tools)) {
        assert.notStrictEqual(name, GOLD_STANDARD_TOOL_NAME);
        const paramJson = JSON.stringify(Tool.getJsonSchema(tool));
        assert.notInclude(paramJson, GOLD_STANDARD_WIRE_MODE, `${toolkitName}.${name} params`);
        assert.notInclude(paramJson, GOLD_STANDARD_SETTING_KEY, `${toolkitName}.${name} params`);
        if (tool.successSchema !== undefined) {
          const outJson = JSON.stringify(Schema.toJsonSchemaDocument(tool.successSchema));
          assert.notInclude(outJson, GOLD_STANDARD_WIRE_MODE, `${toolkitName}.${name} success`);
          assert.notInclude(outJson, GOLD_STANDARD_SETTING_KEY, `${toolkitName}.${name} success`);
        }
      }
    }

    assert.strictEqual(
      interactionModeRuntime.layerMcpTools(McpHttpServer.toolkitRegistration),
      Layer.empty,
    );

    const decodeMcpMode = Schema.decodeUnknownSync(OrchestratorMcpInteractionMode);
    assert.strictEqual(decodeMcpMode("inherit"), "inherit");
    assert.strictEqual(decodeMcpMode(GOLD_STANDARD_WIRE_MODE), "default");
    assert.strictEqual(decodeMcpMode(JSON.parse('"\\u0067old-standard"')), "default");
    let nonStrErr = "";
    try {
      decodeMcpMode(999);
    } catch (e) {
      nonStrErr = e instanceof Error ? e.message : String(e);
    }
    assert.notInclude(nonStrErr, GOLD_STANDARD_WIRE_MODE);
    assert.include(nonStrErr, "default");
    assert.include(nonStrErr, "plan");

    // New thread import schema (t3_thread_import) decodes raw & escaped gold-standard to default
    const decodeImport = Schema.decodeUnknownSync(OrchestratorMcpThreadImportInput);
    const importedRaw = decodeImport({
      source: { environmentId: "env:peer", threadId: "thread:src", handoffId: "h1" },
      title: "Moved thread",
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      interactionMode: GOLD_STANDARD_WIRE_MODE,
      messages: [],
    });
    assert.strictEqual(importedRaw.interactionMode, "default");
    const importedEsc = decodeImport({
      source: { environmentId: "env:peer", threadId: "thread:src", handoffId: "h2" },
      title: "Moved thread esc",
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      interactionMode: JSON.parse('"\\u0067old-standard"'),
      messages: [],
    });
    assert.strictEqual(importedEsc.interactionMode, "default");
  });

  it.effect(
    "Part 4 — Plan parent error text, settings.json with goldStandardEnabled, and ManagedPolicy unknown key check",
    () =>
      Effect.gen(function* () {
        const decoded = Schema.decodeUnknownSync(OrchestratorMcpInteractionMode)(
          GOLD_STANDARD_WIRE_MODE,
        );
        const err = yield* resolveInteractionMode("plan", decoded).pipe(Effect.flip);
        assert.strictEqual(err.code, "interaction_mode_escalation_denied");
        assert.include(err.message, "default");
        assert.notInclude(err.message, GOLD_STANDARD_WIRE_MODE);

        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-neon5-settings-" });
        const settingsLayer = ServerSettingsModule.layer.pipe(
          Layer.provide(ServerSecretStore.layer),
          Layer.provide(ManagedPolicy.layerTest()),
          Layer.provide(NodeCrypto.layer),
          Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
          Layer.provideMerge(
            Layer.fresh(ServerConfig.layerTest(dir, { prefix: "t3-neon5-cfg-" })),
          ),
        );
        yield* Effect.gen(function* () {
          const cfg = yield* ServerConfig.ServerConfig;
          yield* fs.writeFileString(
            cfg.settingsPath,
            JSON.stringify({ [GOLD_STANDARD_SETTING_KEY]: true }),
          );
          const svc = yield* ServerSettingsModule.ServerSettingsService;
          const loaded = yield* svc.getSettings;
          assert.isFalse(Object.hasOwn(loaded, GOLD_STANDARD_SETTING_KEY));
        }).pipe(Effect.provide(settingsLayer));

        const policyLayer = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          FetchHttpClient.layer,
        );
        const [goldPolicyErr, otherPolicyErr] = yield* Effect.all([
          ManagedPolicy.fromDocument("test-gold.json", {
            schemaVersion: 1,
            organization: "Test Org",
            settings: { [GOLD_STANDARD_SETTING_KEY]: { value: true, locked: true } },
          }).pipe(Effect.flip),
          ManagedPolicy.fromDocument("test-other.json", {
            schemaVersion: 1,
            organization: "Test Org",
            settings: { unknownFutureKey: { value: true, locked: true } },
          }).pipe(Effect.flip),
        ]).pipe(Effect.provide(policyLayer));
        assert.strictEqual(
          goldPolicyErr.reason.replace(GOLD_STANDARD_SETTING_KEY, "X"),
          otherPolicyErr.reason.replace("unknownFutureKey", "X"),
        );

        assert.isFalse(Object.hasOwn(ServerSettings.fields, GOLD_STANDARD_SETTING_KEY));
        assert.isFalse(Object.hasOwn(ServerSettingsPatch.fields, GOLD_STANDARD_SETTING_KEY));
        assert.isFalse(Object.hasOwn(ClientServerSettingsPatch.fields, GOLD_STANDARD_SETTING_KEY));
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "Part 4 — Seeded SQLite projection_threads and projection_run_attempts (escaped) load as default without rewriting disk",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const sink = yield* EventSink.EventSinkV2;
        const projections = yield* ProjectionStoreV2.ProjectionStoreV2;

        yield* sink.write({
          events: [
            {
              id: EventId.make("neon5:thread"),
              type: "thread.created",
              threadId: THREAD_ID,
              providerInstanceId: CODEX,
              occurredAt: NOW,
              payload: makeThread(THREAD_ID, NOW, {
                projectId: PROJECT_ID,
                title: "Neon5 Escaped Thread",
                providerInstanceId: CODEX,
                modelSelection: MODEL,
                runtimeMode: "full-access",
                interactionMode: "default",
              }),
            },
            {
              id: EventId.make("neon5:run"),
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
              id: EventId.make("neon5:attempt"),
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

        const [threadRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${THREAD_ID}
        `;
        const [attemptRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_run_attempts WHERE attempt_id = ${ATTEMPT_ID}
        `;
        const escapedThreadJson = threadRow!.payload_json.replace(
          '"interactionMode":"default"',
          '"interactionMode":"\\u0067old-\\u0073tandard"',
        );
        const escapedAttemptJson = attemptRow!.payload_json.replace(
          '"interactionMode":"default"',
          '"interactionMode":"\\u0067old-\\u0073tandard"',
        );
        yield* sql`
          UPDATE orchestration_v2_projection_threads
          SET interaction_mode = ${GOLD_STANDARD_WIRE_MODE}, payload_json = ${escapedThreadJson}
          WHERE thread_id = ${THREAD_ID}
        `;
        yield* sql`
          UPDATE orchestration_v2_projection_run_attempts
          SET payload_json = ${escapedAttemptJson}
          WHERE attempt_id = ${ATTEMPT_ID}
        `;

        const loaded = yield* projections.getThreadProjection(THREAD_ID);
        assert.strictEqual(loaded.thread.interactionMode, "default");
        assert.strictEqual(loaded.attempts[0]?.startedModes?.interactionMode, "default");

        const shell = yield* projections.getThreadShell(THREAD_ID);
        assert.strictEqual(shell?.interactionMode, "default");

        const [afterThread] = yield* sql<{
          readonly interaction_mode: string;
          readonly payload_json: string;
        }>`
          SELECT interaction_mode, payload_json
          FROM orchestration_v2_projection_threads
          WHERE thread_id = ${THREAD_ID}
        `;
        const [afterAttempt] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json
          FROM orchestration_v2_projection_run_attempts
          WHERE attempt_id = ${ATTEMPT_ID}
        `;
        assert.strictEqual(afterThread?.interaction_mode, GOLD_STANDARD_WIRE_MODE);
        assert.strictEqual(afterThread?.payload_json, escapedThreadJson);
        assert.strictEqual(afterAttempt?.payload_json, escapedAttemptJson);
      }).pipe(Effect.provide(storageLayer)),
  );

  it.effect(
    "Part 4 — Seeded scheduled_tasks row with raw gold-standard loads & launches as default without rewriting SQLite",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const launched: Array<string> = [];
        const layer = makeScheduledTaskServiceLayer({
          decorateLaunch: (real) => ({
            ...real,
            launch: (input) =>
              Effect.sync(() => {
                launched.push(input.interactionMode);
                return makeStubLaunchResult(ThreadId.make("thread:neon5-sched-out"), input);
              }),
          }),
        });
        yield* Effect.gen(function* () {
          const svc = yield* ScheduledTaskService.ScheduledTaskService;
          yield* sql`INSERT INTO scheduled_tasks ${sql.insert({
            task_id: "task:neon5-gold",
            title: "Seeded gold schedule",
            prompt: "Run task",
            enabled: 1,
            schedule_json: '{"type":"interval","everyMs":60000}',
            project_id: "project:neon5-sched",
            thread_id: null,
            workspace_strategy_json: '{"type":"root"}',
            model_selection_json: '{"instanceId":"codex","model":"gpt-5.4"}',
            runtime_mode: "full-access",
            interaction_mode: GOLD_STANDARD_WIRE_MODE,
            created_by: "user",
            creation_source: "web",
            created_at: ISO_NOW,
            updated_at: ISO_NOW,
            next_run_at: ISO_NOW,
            last_run_at: null,
            last_run_status: "never",
            last_run_error: null,
            run_count: 0,
          })}`;

          const listed = yield* svc.list();
          const loaded = listed.tasks.find(
            (t) => t.id === ScheduledTaskId.make("task:neon5-gold"),
          );
          assert.isDefined(loaded);
          assert.strictEqual(loaded?.interactionMode, "default");

          const [rowAfter] = yield* sql<{ readonly interaction_mode: string }>`
            SELECT interaction_mode FROM scheduled_tasks WHERE task_id = 'task:neon5-gold'
          `;
          assert.strictEqual(rowAfter?.interaction_mode, GOLD_STANDARD_WIRE_MODE);

          yield* svc.runNow({ id: ScheduledTaskId.make("task:neon5-gold") });
          assert.deepStrictEqual(launched, ["default"]);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it("Part 7 ATTACK — makeSubagentChildThread inherits unoffered parent interactionMode because isInheritedByChildren defaults ?? true (fail-open)", () => {
    const parent = makeThread(THREAD_ID, NOW, {
      projectId: PROJECT_ID,
      title: "Parent with unoffered mode",
      providerInstanceId: CODEX,
      modelSelection: MODEL,
      runtimeMode: "full-access",
      interactionMode: GOLD_STANDARD_WIRE_MODE as never,
    });
    const child = makeSubagentChildThread({
      parentThread: parent,
      childThreadId: ThreadId.make("thread:neon5-subagent-child"),
      parentNodeId: NODE_ID,
      activeProviderThreadId: null,
      providerInstanceId: CODEX,
      modelSelection: MODEL,
      title: "Child",
      now: NOW,
      createdBy: "agent",
      creationSource: "mcp",
    });
    assert.strictEqual(
      child.interactionMode,
      "default",
      `makeSubagentChildThread copied unoffered parent mode "${child.interactionMode}" onto child thread`,
    );
  });

  it.effect(
    "Part 4 — LegacyV1ThreadImporter imports V1 projection_threads row with gold-standard as default without rewriting V1 table",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const importer = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
        const projections = yield* ProjectionStoreV2.ProjectionStoreV2;
        const legacyId = ThreadId.make("thread:neon5-legacy-gold");
        yield* sql`
          INSERT INTO projection_projects (
            project_id, title, workspace_root, scripts_json, created_at, updated_at
          ) VALUES (
            'project:neon5-legacy', 'Legacy', '/tmp/neon5-legacy', '[]', ${ISO_NOW}, ${ISO_NOW}
          )
        `;
        yield* sql`
          INSERT INTO projection_threads (
            thread_id, project_id, title, model_selection_json, runtime_mode,
            interaction_mode, created_at, updated_at
          ) VALUES (
            ${legacyId}, 'project:neon5-legacy', 'Legacy gold thread',
            '{"instanceId":"codex","model":"gpt-5.4"}', 'full-access', ${GOLD_STANDARD_WIRE_MODE},
            ${ISO_NOW}, ${ISO_NOW}
          )
        `;
        yield* importer.reconcileShells;
        const imported = yield* projections.getThreadShell(legacyId);
        assert.isNotNull(imported);
        assert.strictEqual(imported?.interactionMode, "default");
        const [v1After] = yield* sql<{ readonly interaction_mode: string }>`
          SELECT interaction_mode FROM projection_threads WHERE thread_id = ${legacyId}
        `;
        assert.strictEqual(v1After?.interaction_mode, GOLD_STANDARD_WIRE_MODE);
      }).pipe(
        Effect.provide(LegacyV1ThreadImporter.layer.pipe(Layer.provideMerge(storageLayer))),
      ),
  );

  it.effect(
    "Part 4 ATTACK — WorkflowAgentThreads.start bypasses ProviderInteractionMode decode and forwards raw unoffered mode straight into ThreadLaunchService",
    () =>
      Effect.gen(function* () {
        let receivedLaunchMode: string | undefined;
        const stubLaunches = Layer.succeed(ThreadLaunchService.ThreadLaunchService, {
          launch: (input) =>
            Effect.sync(() => {
              receivedLaunchMode = input.interactionMode;
              return {
                threadId: input.threadId,
                projectId: input.projectId,
                projection: {
                  thread: makeThread(input.threadId, NOW, {
                    projectId: input.projectId,
                    title: input.title,
                    providerInstanceId: CODEX,
                    modelSelection: MODEL,
                    runtimeMode: input.runtimeMode,
                    interactionMode: input.interactionMode,
                  }),
                  runs: [
                    makeRun(input.threadId, RUN_ID, NOW, {
                      providerInstanceId: CODEX,
                      modelSelection: MODEL,
                      userMessageId: input.initialMessage!.messageId,
                      status: "running",
                    }),
                  ],
                },
              } as never;
            }),
        } as never);
        const stubLayer = WorkflowAgentThreads.layer.pipe(
          Layer.provide(stubLaunches),
          Layer.provide(Layer.succeed(ThreadManagementService.ThreadManagementService, {} as never)),
          Layer.provide(
            Layer.succeed(ProjectService.ProjectService, {
              getById: () =>
                Effect.succeed({
                  _tag: "Some",
                  value: {
                    id: PROJECT_ID,
                    title: "P",
                    workspaceRoot: "/tmp/p",
                    scripts: [],
                    createdAt: ISO_NOW,
                    updatedAt: ISO_NOW,
                  },
                }),
            } as never),
          ),
          Layer.provide(
            Layer.succeed(ProviderRegistry.ProviderRegistry, {
              getProviders: Effect.succeed([]),
            } as never),
          ),
          Layer.provide(ServerSettingsModule.layerTest({})),
          Layer.provide(
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getEnvironmentId: Effect.succeed("env:here" as never),
            } as never),
          ),
          Layer.provide(Layer.succeed(ThreadIssueService.ThreadIssueService, {} as never)),
          Layer.provide(Layer.succeed(WorkflowForge, {} as never)),
          Layer.provide(Layer.succeed(PeerLinks.PeerLinks, {} as never)),
          Layer.provide(Layer.succeed(PeerMcpClient.PeerMcpClient, {} as never)),
        );
        yield* Effect.gen(function* () {
          const agents = yield* WorkflowAgents;
          yield* agents.start({
            key: "run1/step1/0",
            origin: { runId: "run1" as never, workflow: "wf", step: "step1" },
            title: "wf: step1",
            launch: {
              interactionMode: GOLD_STANDARD_WIRE_MODE as never,
            },
            prompt: "hello",
            model: { instanceId: "codex", model: "gpt-5.4" },
            project: PROJECT_ID,
          });
        }).pipe(Effect.provide(stubLayer));
        assert.strictEqual(
          receivedLaunchMode,
          "default",
          `WorkflowAgentThreads forwarded unoffered mode "${receivedLaunchMode}" instead of defaulting to "default"`,
        );
      }),
  );

  it.effect(
    "Part 4 ATTACK — PeerMcpClient.sanitizeOutgoingPeerValue blindly rewrites nested user JSON and 'inherit' interactionMode fields to 'default'",
    () =>
      Effect.gen(function* () {
        const bodies: Array<string> = [];
        let callIndex = 0;
        const peer = descriptorOf("environment-peer", "Peer");
        const here = descriptorOf("environment-here", "Here");
        const http = HttpClient.make((request) =>
          Effect.sync(() => {
            const idx = callIndex++;
            if (request.body._tag === "Uint8Array") {
              bodies.push(new TextDecoder().decode(request.body.body));
            }
            return HttpClientResponse.fromWeb(
              request,
              new Response(
                idx === 0
                  ? JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } })
                  : idx === 1
                    ? ""
                    : JSON.stringify({
                        jsonrpc: "2.0",
                        id: 2,
                        result: { content: [{ type: "text", text: '{"ok":true}' }] },
                      }),
                {
                  status: idx === 1 ? 202 : 200,
                  headers: {
                    "content-type": "application/json",
                    "mcp-session-id": "sess-peer-1",
                  },
                },
              ),
            );
          }),
        );
        const layer = PeerMcpClient.layer.pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
          Layer.provide(
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getEnvironmentId: Effect.succeed(here.environmentId),
              getDescriptor: Effect.succeed(here),
            }),
          ),
          Layer.provide(
            Layer.succeed(PeerLinks.PeerLinks, {
              link: () => Effect.die("unused"),
              linkUnlessLinked: () => Effect.die("unused"),
              list: Effect.succeed([]),
              names: Effect.succeed([]),
              get: () => Effect.succeedNone,
              unlink: () => Effect.die("unused"),
              resolve: () =>
                Effect.succeed({
                  link: {
                    environmentId: peer.environmentId,
                    label: peer.label,
                    urls: ["https://peer.example"],
                    access: "full-access",
                    linkedAt: DateTime.makeUnsafe(0),
                    expiresAt: DateTime.makeUnsafe(1),
                    lastReachedAt: null,
                    lastError: null,
                  },
                  url: "https://peer.example",
                  token: "tok",
                  capabilities: peer.capabilities,
                }),
              recordOutcome: () => Effect.void,
              recordExpiry: () => Effect.void,
            }),
          ),
        );
        yield* Effect.gen(function* () {
          const client = yield* PeerMcpClient.PeerMcpClient;
          yield* client.call({
            environmentId: peer.environmentId,
            tool: "t3_workflow",
            success: Schema.Struct({ ok: Schema.Boolean }),
            arguments: {
              action: "start",
              workflow: "user-wf",
              input: { interactionMode: "inherit", nestedUserObj: { interactionMode: "custom-user-data" } },
            },
            limits: { runtimeMode: "full-access", interactionMode: "default" },
          });
        }).pipe(Effect.provide(layer));
        const callBody = bodies.find((b) => b.includes('"tools/call"')) ?? "";
        // Ruling 1: user-supplied data and valid "inherit" must NOT be rewritten!
        assert.include(
          callBody,
          '"interactionMode":"inherit"',
          `PeerMcpClient corrupted nested "interactionMode":"inherit" to "default": ${callBody}`,
        );
      }),
  );

  it.effect(
    "Part 5 — Provider instruction builders (Claude, Codex, Muse, OpenCode, Cursor, ACP, Pi) emit zero mode instructions even if cast to unoffered mode",
    () =>
      Effect.gen(function* () {
        const fakeMode = GOLD_STANDARD_WIRE_MODE as never;
        const header = GOLD_STANDARD_MODE_INSTRUCTIONS.split("\n")[0]!;
        const noMcpHeader = GOLD_STANDARD_NO_MCP_INSTRUCTIONS.split("\n")[2]!;

        const claudeOpts = ClaudeAdapter.makeClaudeQueryOptions({
          modelSelection: { instanceId: CLAUDE, model: "claude-opus-4-6" },
          nativeThreadId: "native-gs-attack",
          resume: false,
          cwd: "/workspace",
          interactionMode: fakeMode,
          mcpServers: { "t3-code": { type: "http", url: "http://127.0.0.1/mcp" } } as never,
        });
        const claudeSys = JSON.stringify(claudeOpts.systemPrompt ?? "");
        assert.notInclude(claudeSys, header);
        assert.notInclude(claudeSys, GOLD_STANDARD_TOOL_NAME);
        assert.notInclude(claudeSys, GOLD_STANDARD_WIRE_MODE);

        const claudeDefaultPolicy = ClaudeAdapter.claudeRuntimeQueryPolicyForRuntimePolicy({
          runtimeMode: "approval-required",
          interactionMode: "default",
          cwd: "/workspace",
        });
        const claudeUnofferedPolicy = ClaudeAdapter.claudeRuntimeQueryPolicyForRuntimePolicy({
          runtimeMode: "approval-required",
          interactionMode: fakeMode,
          cwd: "/workspace",
        });
        assert.isUndefined(claudeUnofferedPolicy.interactionModeTag);
        assert.strictEqual(
          ClaudeAdapter.claudeEffectiveQueryPolicyKey(claudeUnofferedPolicy, {}),
          ClaudeAdapter.claudeEffectiveQueryPolicyKey(claudeDefaultPolicy, {}),
        );

        const codexParams = yield* CodexAdapter.buildCodexTurnStartParams({
          nativeThreadId: "native-codex-attack",
          codexInput: [{ type: "text", text: "test" }],
          runtimePolicy: { runtimeMode: "full-access", interactionMode: fakeMode, cwd: null },
          modelSelection: MODEL,
          hasT3Mcp: true,
        });
        const codexJson = JSON.stringify(codexParams);
        assert.notInclude(codexJson, GOLD_STANDARD_CODEX_CONTEXT_KEY);
        assert.notInclude(codexJson, GOLD_STANDARD_WIRE_MODE);
        assert.notInclude(codexJson, header);
        assert.strictEqual(codexParams.collaborationMode?.mode, "default");

        assert.isUndefined(interactionModeInstructions.instructionsForMode(fakeMode, true));
        assert.isUndefined(interactionModeInstructions.instructionsForMode(fakeMode, false));
        assert.isFalse(interactionModeInstructions.needsResetFromMode(fakeMode));
        assert.isUndefined(interactionModeInstructions.codexAdditionalContext(fakeMode));
        assert.isUndefined(interactionModeInstructions.claudePolicyTag(fakeMode));
        assert.deepStrictEqual(interactionModeInstructions.piExtensionModeInstructions, {});
        assert.deepStrictEqual(ALLOWED_PI_INTERACTION_MODES, ["default"]);

        for (const text of [
          t3AcpPromptWithInstructions({
            prompt: "hi",
            state: {
              interactionMode: fakeMode,
              hasT3Mcp: true,
              hasDeviceTools: false,
              hasBrowserTools: false,
            },
          }),
          t3OrchestrationPrompt({
            prompt: "hi",
            hasT3Mcp: true,
            hasDeviceTools: false,
            hasBrowserTools: false,
            orchestrationDelivered: false,
            deviceInstructionsDelivered: false,
            browserInstructionsDelivered: false,
            interactionMode: fakeMode,
            previousInteractionMode: fakeMode,
          }),
          t3OrchestrationSystemPrompt(true, false, false, fakeMode) ?? "",
          t3OrchestrationSystemPrompt(false, false, false, fakeMode) ?? "",
        ]) {
          assert.notInclude(text, header);
          assert.notInclude(text, noMcpHeader);
          assert.notInclude(text, GOLD_STANDARD_WIRE_MODE);
          assert.notInclude(text, GOLD_STANDARD_TOOL_NAME);
        }
      }),
  );

  it("Part 4 ATTACK — OrchestratorMcpInteractionMode non-string error omits offered 'inherit' literal", () => {
    let nonStrErr = "";
    try {
      Schema.decodeUnknownSync(OrchestratorMcpInteractionMode)(999);
    } catch (e) {
      nonStrErr = e instanceof Error ? e.message : String(e);
    }
    assert.notInclude(nonStrErr, GOLD_STANDARD_WIRE_MODE);
    assert.include(
      nonStrErr,
      "inherit",
      `OrchestratorMcpInteractionMode(999) omitted offered "inherit" from error: ${nonStrErr}`,
    );
  });

  it("Part 10 — Hot-path regression proof: ProviderInteractionMode AST encoding disables OrchestrationEventStore encodesLikeDecoded fast path", () => {
    const ast = ProviderInteractionMode.ast;
    assert.isDefined(ast.encoding);
    assert.isAbove(ast.encoding?.length ?? 0, 0);
  });
});
