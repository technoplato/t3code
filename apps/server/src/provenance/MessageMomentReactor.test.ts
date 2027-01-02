import { assert, describe, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  NodeId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import { HttpsUrl, PROVENANCE_SCHEMA_VERSION } from "@t3tools/contracts/provenance";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as MessageMomentReactor from "./MessageMomentReactor.ts";
import * as ProvenanceStore from "./ProvenanceStore.ts";
import * as TandemLive from "./TandemLive.ts";

const THREAD_ID = ThreadId.make("thread-5205-moments");
const RUN_ID = RunId.make("run-5205-1");
const NODE_ID = NodeId.make("node-5205-1");

let eventSeq = 0;

const nextEventId = (prefix: string) => {
  eventSeq += 1;
  return EventId.make(`evt:${prefix}:${eventSeq}`);
};

const makeSnapshot = (nowMs: number): TandemLive.TandemLiveSnapshot => ({
  schemaVersion: PROVENANCE_SCHEMA_VERSION,
  updatedAtMs: nowMs,
  staleAfterSeconds: 120,
  recordings: [
    {
      recordingId: "3a8fd8c7-c685-40eb-9916-0eeeaf57305f",
      recordingNumber: 657,
      device: "desktop",
      status: "recording",
      startedAt: "2027-01-01T10:19:12.582-05:00",
      updatedAt: "2027-01-02T02:15:59.791-05:00",
      segmentId: "01a2d492-431c-78c9-81dc-65d9bb2bfa10",
      segmentNumber: 187,
      offsetSeconds: 45868.41,
      segmentCreatedAt: "2027-01-01T23:04:43.332-05:00",
      deepLink: HttpsUrl.make(
        "https://og.pisspoursoftware.xyz/recording/3a8fd8c7-c685-40eb-9916-0eeeaf57305f/section/01a2d492-431c-78c9-81dc-65d9bb2bfa10?t=45868.41",
      ),
    },
    {
      recordingId: "d92e9aac-701b-430f-9545-051d0a7d10aa",
      recordingNumber: 655,
      device: "phone",
      status: "live",
      startedAt: "2027-01-01T16:00:00.000-05:00",
      updatedAt: "2027-01-02T02:15:50.000-05:00",
      segmentId: "01a2d492-431c-78c9-81dc-65d9bb2bfa22",
      segmentNumber: 42,
      offsetSeconds: 120.5,
      segmentCreatedAt: "2027-01-02T02:15:40.000-05:00",
      deepLink: HttpsUrl.make(
        "https://og.pisspoursoftware.xyz/recording/d92e9aac-701b-430f-9545-051d0a7d10aa/section/01a2d492-431c-78c9-81dc-65d9bb2bfa22?t=120.5",
      ),
    },
  ],
});

const makeMessageEvent = (
  now: DateTime.Utc,
  overrides: Partial<OrchestrationV2ConversationMessage> & {
    readonly id: MessageId;
    readonly role: "user" | "assistant" | "system";
  },
): OrchestrationV2DomainEvent => ({
  id: nextEventId(overrides.id),
  type: "message.updated",
  threadId: THREAD_ID,
  runId: RUN_ID,
  nodeId: NODE_ID,
  occurredAt: now,
  payload: {
    createdBy: "user",
    creationSource: "web",
    threadId: THREAD_ID,
    runId: RUN_ID,
    nodeId: NODE_ID,
    text: "Hello from Michael",
    attachments: [],
    streaming: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  },
});

const makeMessageUserToolEvent = (
  now: DateTime.Utc,
  input: {
    readonly id: TurnItemId;
    readonly status: "pending" | "running" | "completed" | "failed";
    readonly text: string;
    readonly isError?: boolean;
  },
): OrchestrationV2DomainEvent => ({
  id: nextEventId(`${input.id}:${input.status}`),
  type: "turn-item.updated",
  threadId: THREAD_ID,
  runId: RUN_ID,
  nodeId: NODE_ID,
  occurredAt: now,
  payload: {
    id: input.id,
    threadId: THREAD_ID,
    runId: RUN_ID,
    nodeId: NODE_ID,
    providerThreadId: null,
    providerTurnId: null,
    ordinal: 10,
    parentItemId: null,
    nativeItemRef: null,
    title: null,
    startedAt: now,
    completedAt: input.status === "completed" ? now : null,
    updatedAt: now,
    type: "dynamic_tool",
    status: input.status,
    toolName: "mcp__t3-code__message_user",
    input: { message: input.text },
    output: input.isError
      ? { isError: true, content: [{ type: "text", text: "Not sent." }] }
      : { sentMessage: input.text },
  },
});

const makeTestLayer = (
  tandemLiveLayer: Layer.Layer<TandemLive.TandemLive>,
  domainEvents: Stream.Stream<OrchestrationV2DomainEvent> = Stream.empty,
) => {
  const orchestratorLayer = Layer.succeed(Orchestrator.OrchestratorV2, {
    streamDomainEvents: domainEvents,
  } as unknown as Orchestrator.OrchestratorV2["Service"]);
  return MessageMomentReactor.layer.pipe(
    Layer.provideMerge(ProvenanceStore.layer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(tandemLiveLayer),
    Layer.provide(orchestratorLayer),
  );
};

describe("MessageMomentReactor", () => {
  it.effect(
    "captures all simultaneous ongoing recordings on sent human messages, finished assistant replies, and captain message_user replies",
    () =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const now = DateTime.makeUnsafe(nowMs);
        const live = TandemLive.layerMemory(makeSnapshot(nowMs));

        yield* Effect.gen(function* () {
          const reactor = yield* MessageMomentReactor.MessageMomentReactor;
          const store = yield* ProvenanceStore.ProvenanceStore;

          const userMsgId = MessageId.make("msg-user-1");
          const assistantMsgId = MessageId.make("msg-asst-1");
          const captainItemId = TurnItemId.make("item-captain-reply-1");

          // 1. Sent human user message -> captures BOTH desktop (R657) and phone (R655).
          yield* reactor.handleEvent(
            makeMessageEvent(now, { id: userMsgId, role: "user", text: "Ship #5205" }),
          );

          // 2. Streaming assistant deltas are ignored; final non-streaming message is captured.
          yield* reactor.handleEvent(
            makeMessageEvent(now, {
              id: assistantMsgId,
              role: "assistant",
              text: "Working...",
              streaming: true,
            }),
          );
          const midStream = yield* store.findMomentsByThread({
            threadId: THREAD_ID,
            messageIds: [assistantMsgId],
          });
          assert.deepStrictEqual(midStream, []);

          yield* reactor.handleEvent(
            makeMessageEvent(now, {
              id: assistantMsgId,
              role: "assistant",
              text: "Done shipping #5205.",
              streaming: false,
            }),
          );

          // 3. Captain `message_user` running or errored calls are ignored; completed succeeds.
          yield* reactor.handleEvent(
            makeMessageUserToolEvent(now, {
              id: captainItemId,
              status: "running",
              text: "Captain update",
            }),
          );
          yield* reactor.handleEvent(
            makeMessageUserToolEvent(now, {
              id: TurnItemId.make("item-captain-err"),
              status: "completed",
              text: "Not sent.",
              isError: true,
            }),
          );
          yield* reactor.handleEvent(
            makeMessageUserToolEvent(now, {
              id: captainItemId,
              status: "completed",
              text: "Part B is ready for review.",
            }),
          );

          const all = yield* store.findMomentsByThread({ threadId: THREAD_ID });
          assert.strictEqual(all.length, 6);

          const userMoments = all.filter((m) => m.messageId === userMsgId);
          assert.strictEqual(userMoments.length, 2);
          assert.isTrue(userMoments.every((m) => m.kind === "sent"));
          assert.deepStrictEqual(
            userMoments.map((m) => m.recordingNumber),
            [655, 657],
          );

          const assistantMoments = all.filter((m) => m.messageId === assistantMsgId);
          assert.strictEqual(assistantMoments.length, 2);
          assert.isTrue(assistantMoments.every((m) => m.kind === "received"));

          const captainMoments = all.filter((m) => m.messageId === captainItemId);
          assert.strictEqual(captainMoments.length, 2);
          assert.isTrue(captainMoments.every((m) => m.kind === "received"));
          assert.strictEqual(
            captainMoments[0]?.url,
            "https://og.pisspoursoftware.xyz/recording/d92e9aac-701b-430f-9545-051d0a7d10aa/section/01a2d492-431c-78c9-81dc-65d9bb2bfa22?t=120.5",
          );
        }).pipe(Effect.provide(makeTestLayer(live.layer)));
      }),
  );

  it.effect("ignores automated delegatedCompletion, notification, scheduled, and agent wakes", () =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const now = DateTime.makeUnsafe(nowMs);
      const live = TandemLive.layerMemory(makeSnapshot(nowMs));

      yield* Effect.gen(function* () {
        const reactor = yield* MessageMomentReactor.MessageMomentReactor;
        const store = yield* ProvenanceStore.ProvenanceStore;

        yield* reactor.handleEvent(
          makeMessageEvent(now, {
            id: MessageId.make("msg-wake-delegated"),
            role: "user",
            delegatedCompletion: {
              parentRunId: RUN_ID,
              generation: 1,
              taskIds: [NODE_ID],
            },
          }),
        );
        yield* reactor.handleEvent(
          makeMessageEvent(now, {
            id: MessageId.make("msg-wake-notification"),
            role: "user",
            notification: {
              source: { kind: "system" },
              outcome: "updated",
              summary: "Wake",
            },
          }),
        );
        yield* reactor.handleEvent(
          makeMessageEvent(now, {
            id: MessageId.make("msg-wake-scheduled"),
            role: "user",
            scheduledTaskId: ScheduledTaskId.make("sched-1"),
          }),
        );
        yield* reactor.handleEvent(
          makeMessageEvent(now, {
            id: MessageId.make("msg-wake-agent"),
            role: "user",
            createdBy: "agent",
          }),
        );
        yield* reactor.handleEvent(
          makeMessageEvent(now, {
            id: MessageId.make("msg-empty-assistant"),
            role: "assistant",
            text: "   ",
            streaming: false,
          }),
        );

        const rows = yield* store.findMomentsByThread({ threadId: THREAD_ID });
        assert.deepStrictEqual(rows, []);
      }).pipe(Effect.provide(makeTestLayer(live.layer)));
    }),
  );

  it.effect("is strictly idempotent on replays and preserves the original segment deep link", () =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const now = DateTime.makeUnsafe(nowMs);
      const live = TandemLive.layerMemory(makeSnapshot(nowMs));

      yield* Effect.gen(function* () {
        const reactor = yield* MessageMomentReactor.MessageMomentReactor;
        const store = yield* ProvenanceStore.ProvenanceStore;
        const msgId = MessageId.make("msg-idempotent-1");

        yield* reactor.handleEvent(makeMessageEvent(now, { id: msgId, role: "user" }));

        // Advance Tandem to a later segment and replay the same message event.
        yield* live.setSnapshot({
          schemaVersion: PROVENANCE_SCHEMA_VERSION,
          updatedAtMs: nowMs + 10_000,
          staleAfterSeconds: 120,
          recordings: [
            {
              ...makeSnapshot(nowMs).recordings[0]!,
              segmentId: "later-segment",
              segmentNumber: 999,
              deepLink: HttpsUrl.make(
                "https://og.pisspoursoftware.xyz/recording/3a8fd8c7-c685-40eb-9916-0eeeaf57305f/section/later-segment?t=46000",
              ),
            },
          ],
        });
        yield* reactor.handleEvent(makeMessageEvent(now, { id: msgId, role: "user" }));

        // Even direct duplicate insert into SQLite preserves original row via INSERT OR IGNORE.
        yield* store.insertMessageMoments([
          {
            id: "moment:sent:msg-idempotent-1:dup",
            schemaVersion: PROVENANCE_SCHEMA_VERSION,
            kind: "sent",
            threadId: THREAD_ID,
            messageId: msgId,
            recordingId: "3a8fd8c7-c685-40eb-9916-0eeeaf57305f",
            recordingNumber: 657,
            segmentId: "later-segment",
            segmentNumber: 999,
            offsetSeconds: 46000,
            device: "desktop",
            status: "recording",
            url: HttpsUrl.make(
              "https://og.pisspoursoftware.xyz/recording/3a8fd8c7-c685-40eb-9916-0eeeaf57305f/section/later-segment?t=46000",
            ),
            capturedAt: DateTime.formatIso(now),
          },
        ]);

        const stored = yield* store.findMomentsByThread({
          threadId: THREAD_ID,
          messageIds: [msgId],
        });
        const desktop = stored.find((m) => m.recordingNumber === 657);
        assert.isDefined(desktop);
        assert.strictEqual(desktop?.segmentNumber, 187);
        assert.strictEqual(stored.length, 2);
      }).pipe(Effect.provide(makeTestLayer(live.layer)));
    }),
  );

  it.effect("processes live events from OrchestratorV2.streamDomainEvents via start()", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const now = DateTime.makeUnsafe(nowMs);
        const msgId = MessageId.make("msg-streamed-1");
        const drained = yield* Deferred.make<void>();
        const events = Stream.concat(
          Stream.make(makeMessageEvent(now, { id: msgId, role: "user" })),
          Stream.fromEffect(Deferred.succeed(drained, undefined)).pipe(Stream.drain),
        );
        const live = TandemLive.layerMemory(makeSnapshot(nowMs));

        yield* Effect.gen(function* () {
          const reactor = yield* MessageMomentReactor.MessageMomentReactor;
          const store = yield* ProvenanceStore.ProvenanceStore;
          yield* reactor.start();
          yield* Deferred.await(drained);

          const rows = yield* store.findMomentsByThread({
            threadId: THREAD_ID,
            messageIds: [msgId],
          });
          assert.strictEqual(rows.length, 2);
        }).pipe(Effect.provide(makeTestLayer(live.layer, events)));
      }),
    ),
  );

  it.effect(
    "never stamps live recordings onto imported, handed-off, cleanup, or stale replayed messages",
    () =>
      Effect.gen(function* () {
        const nowMs = Date.parse("2027-01-02T03:00:00.000Z");
        yield* TestClock.setTime(nowMs);
        const now = DateTime.makeUnsafe(nowMs);
        const staleTime = DateTime.makeUnsafe(nowMs - 5 * 60_000);
        const live = TandemLive.layerMemory(makeSnapshot(nowMs));

        yield* Effect.gen(function* () {
          const reactor = yield* MessageMomentReactor.MessageMomentReactor;
          const store = yield* ProvenanceStore.ProvenanceStore;

          // 1. Imported event ID prefixes (legacy migration, thread handoff, agent session import).
          for (const prefix of [
            "migration:v1:msg-1",
            "thread-import:v1:msg-2",
            "agent-session-import:v2:msg-3",
          ]) {
            const base = makeMessageEvent(now, {
              id: MessageId.make(`msg-${prefix}`),
              role: "user",
              text: "Old imported prompt",
            });
            yield* reactor.handleEvent({
              ...base,
              id: EventId.make(prefix),
            });
          }

          // 2. Runless server-created imported user & assistant messages (importedHistory.ts shape).
          yield* reactor.handleEvent(
            makeMessageEvent(now, {
              id: MessageId.make("msg-imported-user"),
              role: "user",
              createdBy: "user",
              creationSource: "server",
              runId: null,
            }),
          );
          yield* reactor.handleEvent(
            makeMessageEvent(now, {
              id: MessageId.make("msg-imported-asst"),
              role: "assistant",
              createdBy: "agent",
              creationSource: "server",
              runId: null,
              streaming: false,
            }),
          );

          // 3. Recovery cleanup events.
          const cleanupEvent = makeMessageEvent(now, {
            id: MessageId.make("msg-cleanup-asst"),
            role: "assistant",
            streaming: false,
          });
          yield* reactor.handleEvent({
            ...cleanupEvent,
            cleanup: true,
          });

          // 4. Stale user message edit / promotion (created 5 minutes ago).
          yield* reactor.handleEvent(
            makeMessageEvent(now, {
              id: MessageId.make("msg-stale-user"),
              role: "user",
              createdAt: staleTime,
              updatedAt: now,
            }),
          );

          // 5. Long-streaming assistant reply that started 5 minutes ago and JUST finished now IS captured!
          const longReplyId = MessageId.make("msg-long-reply-finished-now");
          yield* reactor.handleEvent(
            makeMessageEvent(now, {
              id: longReplyId,
              role: "assistant",
              createdBy: "agent",
              creationSource: "provider",
              createdAt: staleTime,
              updatedAt: now,
              streaming: false,
            }),
          );

          const rows = yield* store.findMomentsByThread({ threadId: THREAD_ID });
          assert.strictEqual(rows.length, 2);
          assert.isTrue(rows.every((r) => r.messageId === longReplyId));
        }).pipe(Effect.provide(makeTestLayer(live.layer)));
      }),
  );

  it.effect(
    "does not attach a different later recording_id when a message event replays after restart",
    () =>
      Effect.gen(function* () {
        const nowMs = Date.parse("2027-01-02T03:10:00.000Z");
        yield* TestClock.setTime(nowMs);
        const now = DateTime.makeUnsafe(nowMs);
        const msgId = MessageId.make("msg-restart-replay");
        const dbLayer = SqlitePersistence.layerMemory;
        const storeLayer = ProvenanceStore.layer.pipe(Layer.provideMerge(dbLayer));
        const live = TandemLive.layerMemory(makeSnapshot(nowMs));
        const orchestratorLayer = Layer.succeed(Orchestrator.OrchestratorV2, {
          streamDomainEvents: Stream.empty,
        } as unknown as Orchestrator.OrchestratorV2["Service"]);

        yield* Effect.gen(function* () {
          const store = yield* ProvenanceStore.ProvenanceStore;

          // First reactor captures R657 + R655.
          yield* MessageMomentReactor.MessageMomentReactor.pipe(
            Effect.flatMap((reactor) =>
              reactor.handleEvent(makeMessageEvent(now, { id: msgId, role: "user" })),
            ),
            Effect.provide(
              MessageMomentReactor.layer.pipe(
                Layer.provide(Layer.succeed(ProvenanceStore.ProvenanceStore, store)),
                Layer.provide(live.layer),
                Layer.provide(orchestratorLayer),
              ),
            ),
          );

          // Simulate restart with a brand-new recording ID and empty in-memory seenKeys.
          yield* live.setSnapshot({
            schemaVersion: PROVENANCE_SCHEMA_VERSION,
            updatedAtMs: nowMs + 5_000,
            staleAfterSeconds: 120,
            recordings: [
              {
                recordingId: "brand-new-recording-after-restart",
                recordingNumber: 701,
                device: "phone",
                status: "recording",
                startedAt: null,
                updatedAt: null,
                segmentId: "seg-new",
                segmentNumber: 1,
                offsetSeconds: 1,
                segmentCreatedAt: null,
                deepLink: HttpsUrl.make(
                  "https://og.pisspoursoftware.xyz/recording/brand-new-recording-after-restart/section/seg-new?t=1",
                ),
              },
            ],
          });

          yield* MessageMomentReactor.MessageMomentReactor.pipe(
            Effect.flatMap((reactor) =>
              reactor.handleEvent(makeMessageEvent(now, { id: msgId, role: "user" })),
            ),
            Effect.provide(
              MessageMomentReactor.layer.pipe(
                Layer.provide(Layer.succeed(ProvenanceStore.ProvenanceStore, store)),
                Layer.provide(live.layer),
                Layer.provide(orchestratorLayer),
              ),
            ),
          );

          const stored = yield* store.findMomentsByThread({
            threadId: THREAD_ID,
            messageIds: [msgId],
          });
          assert.deepStrictEqual(
            stored.map((m) => m.recordingNumber),
            [655, 657],
          );
        }).pipe(Effect.provide(storeLayer));
      }),
  );
});
