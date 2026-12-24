import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRouting from "../provider/ProviderRoutingService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const driver = ProviderDriverKind.make("claudeAgent");
const busyLogin = ProviderInstanceId.make("claude_busy");
const roomyLogin = ProviderInstanceId.make("claude_roomy");
const gateway = ProviderInstanceId.make("claude_gateway");
const modelSelection = { instanceId: busyLogin, model: "claude-opus-5-6" };
const now = DateTime.makeUnsafe("2026-12-23T20:00:00.000Z");

const providerSession = (id: ProviderSessionId, instanceId: ProviderInstanceId) => ({
  id,
  driver,
  providerInstanceId: instanceId,
  status: "ready" as const,
  cwd: "/repo",
  model: modelSelection.model,
  capabilities: ClaudeProviderCapabilities,
  createdAt: now,
  updatedAt: now,
  lastError: null,
});

const makeAdapter = (instanceId: ProviderInstanceId) =>
  ({
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(ClaudeProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
    openSession: (input) =>
      Effect.succeed({
        instanceId,
        driver,
        providerSessionId: input.providerSessionId,
        providerSession: providerSession(input.providerSessionId, instanceId),
        events: Stream.never,
      } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime),
  }) as ProviderAdapter.ProviderAdapter["Service"];

/** A router that always finds more room on the other login. */
const layerRouting = Layer.succeed(ProviderRouting.ProviderRoutingService, {
  resolveModelSelection: (input: ProviderRouting.ResolveModelSelectionInput) =>
    Effect.succeed({
      modelSelection: { ...input.modelSelection, instanceId: roomyLogin },
      routed: true,
      choice: { instanceId: roomyLogin, model: input.modelSelection.model },
    }),
} as unknown as ProviderRouting.ProviderRoutingServiceShape);

const settings = {
  providerInstances: {
    [busyLogin]: { driver, enabled: true },
    [roomyLogin]: { driver, enabled: true },
    [gateway]: { driver, enabled: true, routingTier: "excluded" as const },
  },
  modelRouting: { enabled: true },
};
const layerDatabase = SqlitePersistence.layerMemory;
const layerSettings = ServerSettings.layerTest(settings);
const layerCore = ProviderReplayHarness.layerWithRegistry(
  { name: "joining-message-login" },
  ProviderAdapterRegistry.layerFromAdapters([busyLogin, roomyLogin, gateway].map(makeAdapter)),
  { databaseLayer: layerDatabase, runEffectWorker: false, settings },
);
const layerReceipts = CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase));
const layerTest = Layer.mergeAll(
  layerCore,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  Layer.fresh(ThreadManagementService.layerWithLegacyImporter).pipe(
    Layer.provide(Layer.mergeAll(layerCore, layerReceipts, layerSettings, layerRouting)),
  ),
).pipe(Layer.provideMerge(NodeCrypto.layer));

const projectId = ProjectId.make("project:joining-message-login");

const seedRunningTurn = Effect.fn("seedRunningTurn")(function* (
  scope: string,
  options: { readonly login?: ProviderInstanceId; readonly runStatus?: "starting" } = {},
) {
  const login = options.login ?? busyLogin;
  const selection = { ...modelSelection, instanceId: login };
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const threadId = ThreadId.make(`thread:${scope}`);
  const providerSessionId = ProviderSessionId.make(`session:${scope}`);
  const providerThreadId = ProviderThreadId.make(`provider-thread:${scope}`);
  const providerTurnId = ProviderTurnId.make(`provider-turn:${scope}`);
  const runId = RunId.make(`run:${scope}`);
  const attemptId = RunAttemptId.make(`attempt:${scope}`);
  const rootNodeId = NodeId.make(`node:${scope}`);
  const seeded = (name: string) => ({
    id: EventId.make(`${scope}:${name}`),
    threadId,
    occurredAt: now,
  });

  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${scope}`),
    threadId,
    projectId,
    title: scope,
    modelSelection: selection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* sessions.open({
    threadId,
    providerSessionId,
    modelSelection: selection,
    runtimePolicy: {
      cwd: process.cwd(),
      runtimeMode: "full-access",
      interactionMode: "default",
    },
  });
  yield* projections.apply({
    ...seeded("session"),
    type: "provider-session.attached",
    payload: providerSession(providerSessionId, login),
  });
  yield* projections.apply({
    ...seeded("provider-thread"),
    type: "provider-thread.updated",
    payload: {
      id: providerThreadId,
      driver,
      providerInstanceId: login,
      providerSessionId,
      appThreadId: threadId,
      ownerNodeId: null,
      nativeThreadRef: { driver, nativeId: `native:${scope}`, strength: "strong" },
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
    },
  });
  yield* projections.apply({
    ...seeded("run"),
    type: "run.created",
    payload: {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId: login,
      modelSelection: selection,
      providerThreadId,
      userMessageId: MessageId.make(`message:${scope}`),
      rootNodeId,
      activeAttemptId: attemptId,
      status: options.runStatus ?? "running",
      requestedAt: now,
      startedAt: now,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    },
  });
  yield* projections.apply({
    ...seeded("node"),
    type: "node.updated",
    payload: {
      id: rootNodeId,
      threadId,
      runId,
      parentNodeId: null,
      rootNodeId,
      kind: "root_turn",
      status: "running",
      countsForRun: true,
      providerThreadId,
      providerTurnId,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: now,
      completedAt: null,
    },
  });
  yield* projections.apply({
    ...seeded("attempt"),
    type: "run-attempt.created",
    payload: {
      id: attemptId,
      runId,
      attemptOrdinal: 1,
      rootNodeId,
      providerInstanceId: login,
      providerThreadId,
      providerTurnId,
      reason: "initial",
      status: "running",
      startedAt: now,
      completedAt: null,
    },
  });
  yield* projections.apply({
    ...seeded("turn"),
    type: "provider-turn.updated",
    payload: {
      id: providerTurnId,
      providerThreadId,
      nodeId: rootNodeId,
      runAttemptId: attemptId,
      nativeTurnRef: { driver, nativeId: `turn:${scope}`, strength: "strong" },
      ordinal: 1,
      status: "running",
      startedAt: now,
      completedAt: null,
    },
  });
  return { threadId, runId };
});

/** Queues a message as its own later turn on the given selection. */
const queueMessage = Effect.fn("queueMessage")(function* (
  threadId: ThreadId,
  selection: typeof modelSelection,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`queue:${threadId}`),
    threadId,
    messageId: MessageId.make(`queued:${threadId}`),
    text: "Stop your builds, the Mac is full.",
    attachments: [],
    modelSelection: selection,
    dispatchMode: { type: "queue_after_active" },
    explicitQueue: true,
    createdBy: "agent",
    creationSource: "mcp",
  });
  const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
    (run) => run.status === "queued",
  );
  assert.isDefined(queued);
  return queued!;
});

it.effect.each([{ mode: "auto" as const }, { mode: "steer" as const }])(
  "a $mode message joins the running turn although another login has more room",
  ({ mode }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const { threadId, runId } = yield* seedRunningTurn(`join-${mode}`);

      // The second one matters too: one waiting message used to hold back every later one.
      for (const name of ["first", "second"]) {
        const sent = yield* threads.sendToThread({
          projectId,
          threadId,
          commandId: CommandId.make(`send:${mode}:${name}`),
          messageId: MessageId.make(`sent:${mode}:${name}`),
          text: "Stop your builds, the Mac is full.",
          attachments: [],
          mode,
          createdBy: "agent",
          creationSource: "mcp",
        });
        assert.equal(sent.delivery, "steered");
        assert.equal(sent.run.id, runId);
      }

      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(
        after.runs.map((run) => run.status),
        ["running"],
      );
      assert.equal(after.thread.modelSelection.instanceId, busyLogin);
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each([{ intent: "auto" as const }, { intent: "steer" as const }])(
  "a message typed in an app with $intent delivery joins the running turn too",
  ({ intent }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const { threadId, runId } = yield* seedRunningTurn(`typed-${intent}`);
      const messageId = MessageId.make(`typed:${intent}`);
      // The apps never name the turn: they ask for a start and leave the rest to the server.
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`typed:${intent}`),
        threadId,
        messageId,
        text: "Stop your builds, the Mac is full.",
        attachments: [],
        modelSelection,
        deliveryIntent: intent,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "mobile",
      });
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.lengthOf(after.runs, 1);
      assert.equal(after.messages.find((message) => message.id === messageId)?.runId, runId);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a message the running turn cannot take still goes to the login with more room", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const { threadId } = yield* seedRunningTurn("slash-command");
    const sent = yield* threads.sendToThread({
      projectId,
      threadId,
      commandId: CommandId.make("send:slash-command"),
      messageId: MessageId.make("sent:slash-command"),
      text: "/review",
      attachments: [],
      mode: "auto",
      createdBy: "agent",
      creationSource: "mcp",
    });
    assert.equal(sent.delivery, "queued");
    assert.equal(sent.run.providerInstanceId, roomyLogin);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a message that joins the turn leaves the thread on its own login", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const { threadId, runId } = yield* seedRunningTurn("picked-login");
    const { thread } = yield* orchestrator.getThreadProjection(threadId);
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    yield* projections.apply({
      id: EventId.make("picked-login:switched"),
      type: "thread.provider-switched",
      threadId,
      occurredAt: now,
      payload: {
        ...thread,
        providerInstanceId: roomyLogin,
        modelSelection: { ...modelSelection, instanceId: roomyLogin },
      },
    });
    const sent = yield* threads.sendToThread({
      projectId,
      threadId,
      commandId: CommandId.make("send:picked-login"),
      messageId: MessageId.make("sent:picked-login"),
      text: "Stop your builds, the Mac is full.",
      attachments: [],
      mode: "auto",
      createdBy: "agent",
      creationSource: "mcp",
    });
    assert.equal(sent.delivery, "steered");
    assert.equal(sent.run.id, runId);
    const after = yield* orchestrator.getThreadProjection(threadId);
    assert.equal(after.thread.modelSelection.instanceId, roomyLogin);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a message for a normal login never joins a turn on an excluded gateway", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const { threadId } = yield* seedRunningTurn("gateway", { login: gateway });
    const sent = yield* threads.sendToThread({
      projectId,
      threadId,
      commandId: CommandId.make("send:gateway"),
      messageId: MessageId.make("sent:gateway"),
      text: "Stop your builds, the Mac is full.",
      attachments: [],
      mode: "auto",
      createdBy: "agent",
      creationSource: "mcp",
    });
    assert.equal(sent.delivery, "queued");
    assert.equal(sent.run.providerInstanceId, roomyLogin);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a message for a turn that is still starting waits on the login with more room", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const { threadId, runId } = yield* seedRunningTurn("starting", { runStatus: "starting" });
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("send:starting"),
      threadId,
      messageId: MessageId.make("sent:starting"),
      text: "Stop your builds, the Mac is full.",
      attachments: [],
      modelSelection,
      deliveryIntent: "steer",
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "mobile",
    });
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const waiting = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
      (run) => run.status === "queued",
    );
    assert.equal(waiting?.steerWhenReadyRunId, runId);
    assert.equal(waiting?.providerInstanceId, roomyLogin);

    // Once that turn runs, the message joins it on the turn's own login.
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const target = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
      (run) => run.id === runId,
    )!;
    yield* projections.apply({
      id: EventId.make("starting:running"),
      type: "run.updated",
      threadId,
      occurredAt: now,
      payload: { ...target, status: "running" },
    });
    yield* orchestrator.dispatch({
      type: "queued-message.promote-to-steer",
      commandId: CommandId.make("promote:starting"),
      threadId,
      queuedRunId: waiting!.id,
      targetRunId: runId,
    });
    const after = yield* orchestrator.getThreadProjection(threadId);
    assert.equal(
      after.messages.find((message) => message.id === waiting!.userMessageId)?.runId,
      runId,
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a message that starts its own turn still goes to the login with more room", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const { threadId } = yield* seedRunningTurn("own-turn");
    const sent = yield* threads.sendToThread({
      projectId,
      threadId,
      commandId: CommandId.make("send:own-turn"),
      messageId: MessageId.make("sent:own-turn"),
      text: "Do this next.",
      attachments: [],
      mode: "queue",
      createdBy: "agent",
      creationSource: "mcp",
    });
    assert.equal(sent.delivery, "queued");
    assert.equal(sent.run.providerInstanceId, roomyLogin);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a waiting message on another login of the same model can be sent now", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { threadId, runId } = yield* seedRunningTurn("promote-login");
    const queued = yield* queueMessage(threadId, { ...modelSelection, instanceId: roomyLogin });
    yield* orchestrator.dispatch({
      type: "queued-message.promote-to-steer",
      commandId: CommandId.make("promote:login"),
      threadId,
      queuedRunId: queued.id,
      targetRunId: runId,
    });
    const after = yield* orchestrator.getThreadProjection(threadId);
    assert.equal(after.runs.find((run) => run.id === queued.id)?.status, "cancelled");
    assert.equal(
      after.messages.find((message) => message.id === queued.userMessageId)?.runId,
      runId,
    );
    assert.equal(after.thread.modelSelection.instanceId, busyLogin);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a waiting message that asks for another model keeps waiting", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { threadId, runId } = yield* seedRunningTurn("promote-model");
    const queued = yield* queueMessage(threadId, {
      instanceId: roomyLogin,
      model: "claude-haiku-5-5",
    });
    yield* Effect.flip(
      orchestrator.dispatch({
        type: "queued-message.promote-to-steer",
        commandId: CommandId.make("promote:model"),
        threadId,
        queuedRunId: queued.id,
        targetRunId: runId,
      }),
    );
    const after = yield* orchestrator.getThreadProjection(threadId);
    assert.equal(after.runs.find((run) => run.id === queued.id)?.status, "queued");
  }).pipe(Effect.provide(layerTest)),
);
