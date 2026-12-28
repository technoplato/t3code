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
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  GOLD_STANDARD_MODE_INSTRUCTIONS,
  GOLD_STANDARD_NO_MCP_INSTRUCTIONS,
  GOLD_STANDARD_RPC_METHODS,
  GOLD_STANDARD_SETTING_KEY,
  GOLD_STANDARD_TOOL_NAME,
  GOLD_STANDARD_WIRE_MODE,
} from "@t3tools/contracts/goldStandardStrings.on";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import { ServerSettings } from "@t3tools/contracts/settings";
import {
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { makeRun, makeThread } from "../../testkit/PersistenceFixtures.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import { interactionModeRuntime } from "../interactionModeRuntime.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import { OrchestratorToolkit } from "../mcp/toolkits/orchestrator/tools.ts";
import * as Tool from "effect/ai/Tool";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { BUILT_IN_DRIVERS } from "../provider/builtInDrivers.ts";

const ISO_NOW = IsoDateTime.make("2026-12-28T00:00:00.000Z");
const NOW = DateTime.makeUnsafe(ISO_NOW);
const CODEX = ProviderInstanceId.make("codex");
const MODEL = { instanceId: CODEX, model: "gpt-5.4" };
const PROJECT_ID = ProjectId.make("project:p3-off-behavior");
const THREAD_ID = ThreadId.make("thread:p3-off-behavior");
const RUN_ID = RunId.make("run:p3-off-behavior");
const NODE_ID = NodeId.make("node:p3-off-behavior");
const ATTEMPT_ID = RunAttemptId.make("attempt:p3-off-behavior");
const PROVIDER_THREAD_ID = ProviderThreadId.make("pt:p3-off-behavior");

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

describe("P3 — Server shipped off-side behavior (no swap)", () => {
  it("codec decodes unoffered modes to default, fails non-strings listing only offered modes, and never encodes unoffered modes", () => {
    const decode = Schema.decodeUnknownSync(ProviderInteractionMode);
    const encode = Schema.encodeUnknownSync(ProviderInteractionMode);
    const jsonCodec = Schema.toCodecJson(ProviderInteractionMode);
    const decodeJson = Schema.decodeUnknownSync(jsonCodec);
    const encodeJson = Schema.encodeUnknownSync(jsonCodec);

    assert.strictEqual(decode("default"), "default");
    assert.strictEqual(decode("plan"), "plan");
    assert.strictEqual(decode(GOLD_STANDARD_WIRE_MODE), "default");
    assert.strictEqual(decode("future-mode-next"), "default");
    assert.strictEqual(decode(JSON.parse('"\\u0067old-standard"')), "default");

    assert.strictEqual(decodeJson("default"), "default");
    assert.strictEqual(decodeJson("plan"), "plan");
    assert.strictEqual(decodeJson(GOLD_STANDARD_WIRE_MODE), "default");
    assert.strictEqual(decodeJson("future-mode-next"), "default");
    assert.strictEqual(decodeJson(JSON.parse('"\\u0067old-standard"')), "default");

    assert.throws(() => encode(GOLD_STANDARD_WIRE_MODE as never));
    assert.throws(() => encodeJson(GOLD_STANDARD_WIRE_MODE as never));

    let errMsg = "";
    try {
      decode(42);
    } catch (error) {
      errMsg = error instanceof Error ? error.message : String(error);
    }
    assert.include(errMsg, "default");
    assert.include(errMsg, "plan");
    assert.notInclude(errMsg, GOLD_STANDARD_WIRE_MODE);

    const schemaText = JSON.stringify(Schema.toJsonSchemaDocument(ProviderInteractionMode));
    assert.include(schemaText, '"default"');
    assert.include(schemaText, '"plan"');
    assert.notInclude(schemaText, GOLD_STANDARD_WIRE_MODE);
  });

  it("schemas omit setting key, mode RPC methods, and wire value from ServerSettings and WsRpcGroup", () => {
    assert.isFalse(Object.hasOwn(ServerSettings.fields, GOLD_STANDARD_SETTING_KEY));
    const wsNames = [...WsRpcGroup.requests.keys(), ...Object.values(WS_METHODS)];
    assert.notInclude(wsNames, GOLD_STANDARD_RPC_METHODS.getForThread);
    assert.notInclude(wsNames, GOLD_STANDARD_RPC_METHODS.subscribeForThread);

    for (const [tag, rpc] of WsRpcGroup.requests) {
      const payloadJson = JSON.stringify(Schema.toJsonSchemaDocument(rpc.payloadSchema));
      assert.notInclude(
        payloadJson,
        GOLD_STANDARD_WIRE_MODE,
        `WS RPC ${tag} payload schema must not advertise unoffered mode`,
      );
      assert.notInclude(
        payloadJson,
        GOLD_STANDARD_SETTING_KEY,
        `WS RPC ${tag} payload schema must not advertise mode setting key`,
      );
    }

    for (const [name, tool] of Object.entries(OrchestratorToolkit.tools)) {
      assert.notStrictEqual(name, GOLD_STANDARD_TOOL_NAME);
      const paramJson = JSON.stringify(Tool.getJsonSchema(tool));
      assert.notInclude(
        paramJson,
        GOLD_STANDARD_WIRE_MODE,
        `MCP tool ${name} parameters schema must not advertise unoffered mode`,
      );
    }
  });

  it("provider instructions emit zero mode instructions across BUILT_IN_DRIVERS and prompt builders", () => {
    assert.isAbove(BUILT_IN_DRIVERS.length, 0);
    const modeValue = GOLD_STANDARD_WIRE_MODE as never;

    const acpWithMcp = t3AcpPromptWithInstructions({
      prompt: "hello",
      state: {
        interactionMode: modeValue,
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    const acpNoMcp = t3AcpPromptWithInstructions({
      prompt: "hello",
      state: {
        interactionMode: modeValue,
        hasT3Mcp: false,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    const orchPrompt = t3OrchestrationPrompt({
      prompt: "hello",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
      orchestrationDelivered: false,
      deviceInstructionsDelivered: false,
      browserInstructionsDelivered: false,
      interactionMode: modeValue,
    });
    const orchSystem = t3OrchestrationSystemPrompt(true, false, false, modeValue) ?? "";
    const orchSystemNoMcp = t3OrchestrationSystemPrompt(false, false, false, modeValue) ?? "";

    const instructionHeader = GOLD_STANDARD_MODE_INSTRUCTIONS.split("\n")[0]!;
    const noMcpLine = GOLD_STANDARD_NO_MCP_INSTRUCTIONS.split("\n")[2]!;
    for (const rendered of [acpWithMcp, acpNoMcp, orchPrompt, orchSystem, orchSystemNoMcp]) {
      assert.notInclude(rendered, instructionHeader);
      assert.notInclude(rendered, noMcpLine);
      assert.notInclude(rendered, GOLD_STANDARD_TOOL_NAME);
    }
  });

  it.effect(
    "stored raw and escaped rows load as default and loading does not rewrite SQLite rows",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const sink = yield* EventSink.EventSinkV2;
        const projections = yield* ProjectionStoreV2.ProjectionStoreV2;
        const eventStore = yield* OrchestrationEventStore.OrchestrationEventStore;

        const baseThread = makeThread(THREAD_ID, NOW, {
          projectId: PROJECT_ID,
          title: "P3 Stored Row Thread",
          providerInstanceId: CODEX,
          modelSelection: MODEL,
          runtimeMode: "full-access",
          interactionMode: "default",
        });
        yield* sink.write({
          events: [
            {
              id: EventId.make("p3:thread"),
              type: "thread.created",
              threadId: THREAD_ID,
              providerInstanceId: CODEX,
              occurredAt: NOW,
              payload: baseThread,
            },
            {
              id: EventId.make("p3:run"),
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
              id: EventId.make("p3:attempt"),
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

        const [origThreadRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${THREAD_ID}
        `;
        const [origEventRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_events WHERE event_id = ${EventId.make("p3:thread")}
        `;
        const [origAttemptEventRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_events WHERE event_id = ${EventId.make("p3:attempt")}
        `;
        const rawThreadJson = origThreadRow!.payload_json.replace(
          '"interactionMode":"default"',
          `"interactionMode":${JSON.stringify(GOLD_STANDARD_WIRE_MODE)}`,
        );
        const escapedEventJson = origEventRow!.payload_json.replace(
          '"interactionMode":"default"',
          '"interactionMode":"\\u0067old-standard"',
        );
        const futureAttemptEventJson = origAttemptEventRow!.payload_json.replace(
          '"interactionMode":"default"',
          '"interactionMode":"future-mode-next"',
        );

        // Plant raw unoffered wire value in thread row, escaped form in thread event, and unknown future mode in attempt event.
        yield* sql`
          UPDATE orchestration_v2_projection_threads
          SET interaction_mode = ${GOLD_STANDARD_WIRE_MODE}, payload_json = ${rawThreadJson}
          WHERE thread_id = ${THREAD_ID}
        `;
        yield* sql`
          UPDATE orchestration_events
          SET payload_json = ${escapedEventJson}
          WHERE event_id = ${EventId.make("p3:thread")}
        `;
        yield* sql`
          UPDATE orchestration_events
          SET payload_json = ${futureAttemptEventJson}
          WHERE event_id = ${EventId.make("p3:attempt")}
        `;

        const loadedProjection = yield* projections.getThreadProjection(THREAD_ID);
        assert.isDefined(loadedProjection);
        assert.strictEqual(loadedProjection?.thread.interactionMode, "default");

        const loadedEvents = yield* Stream.runCollect(
          eventStore.readAgentEvents({ threadId: THREAD_ID }),
        );
        const threadCreated = loadedEvents.find((evt) => evt.event.type === "thread.created");
        assert.isDefined(threadCreated);
        const createdPayload = threadCreated?.event.payload as {
          readonly interactionMode?: string;
        };
        assert.strictEqual(createdPayload.interactionMode, "default");
        const attemptUpdated = loadedEvents.find((evt) => evt.event.type === "run-attempt.updated");
        assert.isDefined(attemptUpdated);
        const attemptPayload = attemptUpdated?.event.payload as {
          readonly startedModes?: { readonly interactionMode?: string };
        };
        assert.strictEqual(attemptPayload.startedModes?.interactionMode, "default");

        // Verify loading did NOT rewrite the raw, escaped, or future rows on disk (Ruling 2 / P3).
        const [afterThreadRow] = yield* sql<{
          readonly interaction_mode: string;
          readonly payload_json: string;
        }>`
          SELECT interaction_mode, payload_json
          FROM orchestration_v2_projection_threads
          WHERE thread_id = ${THREAD_ID}
        `;
        assert.strictEqual(afterThreadRow?.interaction_mode, GOLD_STANDARD_WIRE_MODE);
        assert.strictEqual(afterThreadRow?.payload_json, rawThreadJson);

        const [afterEventRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json
          FROM orchestration_events
          WHERE event_id = ${EventId.make("p3:thread")}
        `;
        assert.strictEqual(afterEventRow?.payload_json, escapedEventJson);

        const [afterAttemptEventRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json
          FROM orchestration_events
          WHERE event_id = ${EventId.make("p3:attempt")}
        `;
        assert.strictEqual(afterAttemptEventRow?.payload_json, futureAttemptEventJson);
      }).pipe(Effect.provide(storageLayer)),
  );

  it("shipped interactionModeRuntime returns Layer.empty and registers zero MCP tools", () => {
    assert.strictEqual(
      interactionModeRuntime.layerMcpTools(McpHttpServer.toolkitRegistration),
      Layer.empty,
    );
  });
});
