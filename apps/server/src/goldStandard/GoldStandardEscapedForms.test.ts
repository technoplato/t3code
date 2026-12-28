// Multi-form JSON escape audit (W-A): every single-letter, full, upper/lower hex, and random escape decodes masked.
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
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { makeRun, makeThread } from "../../testkit/PersistenceFixtures.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { decodePendingTask, encodePendingTask } from "../scheduledTasks/webhookDedupe.ts";

const GOLD = "gold-standard";
const ISO_NOW = IsoDateTime.make("2026-12-28T00:00:00.000Z");
const NOW = DateTime.makeUnsafe(ISO_NOW);
const CODEX = ProviderInstanceId.make("codex");
const MODEL = { instanceId: CODEX, model: "gpt-5.4" };
const PROJECT_ID = ProjectId.make("project:escaped-audit");
const THREAD_ID = ThreadId.make("thread:escaped-audit");
const RUN_ID = RunId.make("run:escaped-audit");
const NODE_ID = NodeId.make("node:escaped-audit");
const ATTEMPT_ID = RunAttemptId.make("attempt:escaped-audit");
const PROVIDER_THREAD_ID = ProviderThreadId.make("pt:escaped-audit");

const hexEscape = (ch: string, upper: boolean): string => {
  const code = ch.charCodeAt(0).toString(16).padStart(4, "0");
  return `\\u${upper ? code.toUpperCase() : code}`;
};

/** Builds single-char, all-char (lower & upper hex), and 40 deterministic PRNG escaped JSON literals. */
const buildEscapedForms = (): ReadonlyArray<string> => {
  const forms: Array<string> = [];
  for (let i = 0; i < GOLD.length; i += 1) {
    forms.push(GOLD.slice(0, i) + hexEscape(GOLD[i]!, false) + GOLD.slice(i + 1));
    forms.push(GOLD.slice(0, i) + hexEscape(GOLD[i]!, true) + GOLD.slice(i + 1));
  }
  forms.push(
    Array.from(GOLD)
      .map((c) => hexEscape(c, false))
      .join(""),
  );
  forms.push(
    Array.from(GOLD)
      .map((c) => hexEscape(c, true))
      .join(""),
  );
  let seed = 0x4313cafe;
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  for (let n = 0; n < 40; n += 1) {
    let out = "";
    let escapedAny = false;
    for (let i = 0; i < GOLD.length; i += 1) {
      const r = nextRand();
      if ((r & 1) === 1 || (i === GOLD.length - 1 && !escapedAny)) {
        out += hexEscape(GOLD[i]!, (r & 2) !== 0);
        escapedAny = true;
      } else {
        out += GOLD[i]!;
      }
    }
    forms.push(out);
  }
  for (const form of forms) {
    assert.strictEqual(JSON.parse(`"${form}"`), GOLD);
    assert.isFalse(form.includes(GOLD));
  }
  return forms;
};

describe("Gold Standard W-A multi-form escaped-JSON decode audit", () => {
  it.effect(
    "masks every single-letter, full, upper/lower hex, and random JSON escape across all stored-mode decoders",
    () => {
      const layerDb = SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer));
      const layerEventStore = OrchestrationEventStore.layer.pipe(Layer.provide(layerDb));
      const layerProjection = ProjectionStoreV2.layer.pipe(
        Layer.provide(NodeCrypto.layer),
        Layer.provide(layerDb),
      );
      const layerEventSink = EventSink.layer.pipe(
        Layer.provide(EventStore.layer.pipe(Layer.provide(layerEventStore))),
        Layer.provide(layerProjection),
      );
      const layerAll = Layer.mergeAll(layerDb, layerEventStore, layerProjection, layerEventSink);

      return Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const sink = yield* EventSink.EventSinkV2;
        const projection = yield* ProjectionStoreV2.ProjectionStoreV2;
        const eventStore = yield* OrchestrationEventStore.OrchestrationEventStore;

        const baseThread = makeThread(THREAD_ID, NOW, {
          projectId: PROJECT_ID,
          title: "Escaped Audit Thread",
          providerInstanceId: CODEX,
          modelSelection: MODEL,
          runtimeMode: "full-access",
          interactionMode: "default",
        });
        yield* sink.write({
          events: [
            {
              id: EventId.make("esc:thread"),
              type: "thread.created",
              threadId: THREAD_ID,
              providerInstanceId: CODEX,
              occurredAt: NOW,
              payload: baseThread,
            },
            {
              id: EventId.make("esc:run"),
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
              id: EventId.make("esc:attempt"),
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

        // Capture clean baseline JSON templates straight from SQLite.
        const [origThreadRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${THREAD_ID}
        `;
        const [origAttemptRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_run_attempts WHERE attempt_id = ${ATTEMPT_ID}
        `;
        const origEventRows = yield* sql<{
          readonly event_id: string;
          readonly payload_json: string;
        }>`
          SELECT event_id, payload_json FROM orchestration_events WHERE stream_id = ${THREAD_ID}
        `;
        const baseTask: ScheduledTask = {
          id: ScheduledTaskId.make("task:esc-audit"),
          title: "Escaped task",
          prompt: "Verify escaped",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId: PROJECT_ID,
          threadId: null,
          threadMode: "new",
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
        const baseTaskJson = yield* encodePendingTask(baseTask);

        const forms = buildEscapedForms();
        assert.strictEqual(forms.length, 68);

        for (const escaped of forms) {
          const escThreadJson = origThreadRow!.payload_json.replace(
            '"interactionMode":"default"',
            `"interactionMode":"${escaped}"`,
          );
          const escAttemptJson = origAttemptRow!.payload_json.replace(
            '"interactionMode":"default"',
            `"interactionMode":"${escaped}"`,
          );
          assert.isFalse(escThreadJson.includes(GOLD));
          assert.isFalse(escAttemptJson.includes(GOLD));

          yield* sql`
            UPDATE orchestration_v2_projection_threads
            SET interaction_mode = 'default', payload_json = ${escThreadJson}
            WHERE thread_id = ${THREAD_ID}
          `;
          yield* sql`
            UPDATE orchestration_v2_projection_run_attempts
            SET payload_json = ${escAttemptJson}
            WHERE attempt_id = ${ATTEMPT_ID}
          `;
          for (const row of origEventRows) {
            const escEventJson = row.payload_json.replaceAll(
              '"interactionMode":"default"',
              `"interactionMode":"${escaped}"`,
            );
            yield* sql`
              UPDATE orchestration_events
              SET payload_json = ${escEventJson}
              WHERE event_id = ${row.event_id}
            `;
          }

          // 1. Thread & run attempt projection reads (decoded value decides, not raw text)
          const proj = yield* projection.getThreadProjection(THREAD_ID);
          assert.isNotNull(proj);
          assert.strictEqual(proj!.thread.interactionMode, "default");
          assert.strictEqual(proj!.runAttempts[0]?.startedModes?.interactionMode, "default");
          assert.isFalse(JSON.stringify(proj).includes(GOLD));

          const shell = yield* projection.getThreadShell(THREAD_ID);
          assert.isNotNull(shell);
          assert.strictEqual(shell!.interactionMode, "default");
          assert.isFalse(JSON.stringify(shell).includes(GOLD));

          const snapshot = yield* projection.getShellSnapshot();
          assert.isFalse(JSON.stringify(snapshot).includes(GOLD));

          // 2. Event store agent & application reads
          const agentEvents = yield* eventStore
            .readAgentEvents({ threadId: THREAD_ID })
            .pipe(Stream.runCollect);
          assert.isAtLeast(agentEvents.length, 3);
          assert.isFalse(JSON.stringify(agentEvents).includes(GOLD));

          const appEvents = yield* eventStore
            .readApplicationEvents({ afterSequence: 0 })
            .pipe(Stream.runCollect);
          assert.isAtLeast(appEvents.length, 3);
          assert.isFalse(JSON.stringify(appEvents).includes(GOLD));

          // 3. Webhook pending task JSON decode
          const escTaskJson = baseTaskJson.replace(
            '"interactionMode":"default"',
            `"interactionMode":"${escaped}"`,
          );
          assert.isFalse(escTaskJson.includes(GOLD));
          const decodedTask = yield* decodePendingTask(escTaskJson);
          assert.strictEqual(decodedTask.interactionMode, "default");
        }
      }).pipe(Effect.provide(layerAll));
    },
  );
});
