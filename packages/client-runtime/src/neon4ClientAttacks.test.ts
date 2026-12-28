// Independent client attack suite (neon4, Stage 1) — Point 15 & Point 16 client-side attacks.
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "./connection/model.ts";
import * as EnvironmentSupervisor from "./connection/supervisor.ts";
import { readGoldStandardClientBuildEnabled } from "./goldStandardClientBuildGate.prod.ts";
import * as InteractionMode from "./interactionMode.ts";
import {
  RpcPermissionGuard,
  requestInSession,
  runStreamInSession,
  subscribe,
} from "./rpc/client.ts";
import type { WsRpcProtocolClient } from "./rpc/protocol.ts";
import type * as RpcSession from "./rpc/session.ts";
import { presentThreadShell } from "./state/models.ts";
import { v2ThreadShell } from "./state/orchestrationV2TestFixtures.ts";
import { resumeThread } from "./state/resumeThread.ts";
import { createServerEnvironmentAtoms } from "./state/server.ts";

const ENV_ID = EnvironmentId.make("env:neon4-hostile-server");
const THREAD_ID = ThreadId.make("thread:neon4-hostile-gold");

const TARGET = new PrimaryConnectionTarget({
  environmentId: ENV_ID,
  label: "Hostile Older Server",
  httpBaseUrl: "https://older-server.example.test",
  wsBaseUrl: "wss://older-server.example.test",
});

function makeSession(client: WsRpcProtocolClient): RpcSession.RpcSession {
  return {
    client,
    initialConfig: Effect.never,
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
}

const makeSupervisor = Effect.gen(function* () {
  const state = yield* SubscriptionRef.make<SupervisorConnectionState>(AVAILABLE_CONNECTION_STATE);
  const activeSession = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(
    Option.none(),
  );
  const prepared = yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none());
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state,
    session: activeSession,
    prepared,
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
  return { activeSession, supervisor };
});

class ClassRpcPayload extends Schema.Class<ClassRpcPayload>("ClassRpcPayload")({
  type: Schema.Literal("thread.interaction-mode.set"),
  interactionMode: Schema.String,
}) {}

describe("neon4 Stage 1 client attacks against hostile servers (Points 15 & 16)", () => {
  it("C01: client build constant is private and shipping reader unconditionally returns false", () => {
    assert.strictEqual(
      "GOLD_STANDARD_CLIENT_BUILD_ENABLED" in (InteractionMode as Record<string, unknown>),
      false,
    );
    assert.strictEqual(readGoldStandardClientBuildEnabled(false), false);
  });

  it("C02: hostile servers reporting goldStandardEnabled: true (with or without server build key) show zero controls and zero badges", () => {
    const hostileConfigs = [
      { goldStandardEnabled: true },
      { goldStandardEnabled: true, goldStandardBuildEnabled: true } as unknown as {
        readonly goldStandardEnabled: boolean;
      },
    ];
    for (const settings of hostileConfigs) {
      assert.strictEqual(InteractionMode.isGoldStandardFeatureEnabled(settings), false);
      assert.strictEqual(
        InteractionMode.effectiveThreadInteractionModeForSettings("gold-standard", settings),
        "default",
      );
      assert.strictEqual(
        InteractionMode.resolveUserSendInteractionModeForSettings("gold-standard", settings),
        "default",
      );
      assert.strictEqual(
        InteractionMode.toggleGoldStandardInteractionModeForSettings("default", settings),
        "default",
      );
      assert.strictEqual(
        InteractionMode.toggleGoldStandardInteractionModeForSettings("gold-standard", settings),
        "default",
      );
      // Typed /gold phrase stays plain text with interactionMode default
      assert.deepStrictEqual(
        InteractionMode.resolveGoldStandardPromptSubmissionForSettings({
          text: "/gold",
          currentMode: "gold-standard",
          hasAttachmentsOrContext: false,
          settings,
        }),
        { kind: "send", text: "/gold", interactionMode: "default", modeChanged: false },
      );
      assert.deepStrictEqual(
        InteractionMode.resolveGoldStandardPromptSubmissionForSettings({
          text: "/gold check everything",
          currentMode: "default",
          hasAttachmentsOrContext: false,
          settings,
        }),
        {
          kind: "send",
          text: "/gold check everything",
          interactionMode: "default",
          modeChanged: false,
        },
      );
      // Chat surface, picker controls, slash command item, palette item, menu toggle, badge all off
      const chat = InteractionMode.deriveGoldStandardChatSurface({
        settings,
        interactionMode: "gold-standard",
        onInteractionModeChange: () => {},
        onDesktopToggle: () => true,
      });
      assert.strictEqual(chat.enabled, false);
      assert.strictEqual(chat.interactionMode, "default");
      assert.strictEqual(chat.sendInteractionMode, "default");
      assert.isUndefined(chat.onInteractionModeChange);
      assert.deepStrictEqual(chat.onInteractionModeChangeProp, {});
      assert.deepStrictEqual(chat.handleInteractionModeChangeProp, {});
      assert.deepStrictEqual(chat.desktopToggleProp, {});

      const picker = InteractionMode.deriveGoldStandardPickerControls({
        settings,
        interactionMode: "gold-standard",
        onUpdateInteractionMode: () => {},
        canUpdate: true,
      });
      assert.strictEqual(picker.enabled, false);
      assert.strictEqual(picker.interactionMode, "default");
      assert.strictEqual(picker.showInteractionMode, false);
      assert.deepStrictEqual(picker.onUpdateInteractionModeProp, {});

      assert.deepStrictEqual(
        InteractionMode.deriveGoldStandardSlashCommandItems({
          settings,
          item: { id: "slash:gold" },
        }),
        [],
      );
      assert.deepStrictEqual(
        InteractionMode.deriveGoldStandardCommandPaletteItems({
          toggleGoldStandard: () => true,
          item: { value: "action:toggle-gold-standard" },
        }),
        [],
      );
      let menuChanged = false;
      assert.strictEqual(
        InteractionMode.applyGoldStandardMenuToggle({
          interactionMode: "default",
          onChange: () => {
            menuChanged = true;
          },
        }),
        false,
      );
      assert.strictEqual(menuChanged, false);

      assert.strictEqual(
        InteractionMode.buildGoldStandardStatusBadgeForRun({
          interactionMode: "gold-standard",
          isRunning: false,
          hasAssistantReply: true,
          run: null,
          runStatus: "on",
        }).visible,
        false,
      );
      assert.strictEqual(
        InteractionMode.buildGoldStandardStatusBadgeForSettings({
          interactionMode: "gold-standard",
          isRunning: false,
          hasAssistantReply: true,
          run: null,
          runStatus: "on",
          settings,
        }).visible,
        false,
      );
    }
  });

  it("C03: server atoms stay false and open zero goldStandardThreadRun subscriptions against a hostile server", () => {
    const configAtom = Atom.make<ServerConfig | null>({
      settings: { goldStandardEnabled: true },
    } as unknown as ServerConfig);
    let rpcSubscriptions = 0;
    const baseRuntime = Atom.runtime(Layer.empty);
    const runtime = Object.assign(Object.create(Object.getPrototypeOf(baseRuntime)), baseRuntime, {
      atom: (...args: ReadonlyArray<unknown>) => {
        rpcSubscriptions += 1;
        return (baseRuntime.atom as (...a: ReadonlyArray<unknown>) => unknown)(...args);
      },
    }) as unknown as Parameters<typeof createServerEnvironmentAtoms>[0];
    const serverEnv = createServerEnvironmentAtoms(runtime, {
      initialConfigValueAtom: () => configAtom,
    });
    const registry = AtomRegistry.make();
    assert.strictEqual(registry.get(serverEnv.goldStandardEnabledAtom(ENV_ID)), false);
    const callsBefore = rpcSubscriptions;
    const res = registry.get(
      serverEnv.goldStandardThreadRun({ environmentId: ENV_ID, input: { threadId: THREAD_ID } }),
    );
    assert.strictEqual(rpcSubscriptions, callsBefore);
    assert.strictEqual(AsyncResult.isSuccess(res), true);
    if (AsyncResult.isSuccess(res)) {
      assert.deepStrictEqual(res.value, { threadId: THREAD_ID, status: "off", summary: null });
    }
  });

  it("C04: inbound thread shell from hostile server reporting gold-standard presents as default", () => {
    const presented = presentThreadShell(ENV_ID, {
      ...v2ThreadShell,
      id: THREAD_ID,
      interactionMode: "gold-standard",
    });
    assert.strictEqual(presented.interactionMode, "default");
  });

  it("C05: resumeThread against a hostile server reporting gold-standard sends default, never gold-standard", async () => {
    const sentModes: Array<string> = [];
    const ok = async () => AsyncResult.success(undefined);
    await resumeThread({
      thread: {
        environmentId: ENV_ID,
        id: THREAD_ID,
        runtimeMode: "full-access",
        interactionMode: "gold-standard",
      },
      resumableRunId: "run:stopped-gold" as never,
      queueHeld: false,
      runtimeMode: "full-access",
      interactionMode: "gold-standard",
      goldStandardEnabled: true,
      modelSelection: null,
      messageId: MessageId.make("msg:resume-attack"),
      createdAt: "2026-12-28T00:00:00.000Z",
      setRuntimeMode: ok,
      setInteractionMode: async (req) => {
        sentModes.push(`set:${req.input.interactionMode}`);
        return AsyncResult.success(undefined);
      },
      startTurn: async (req) => {
        sentModes.push(`turn:${req.input.interactionMode}`);
        return AsyncResult.success(undefined);
      },
      resumeQueue: ok,
    });
    assert.deepStrictEqual(sentModes, ["set:default", "turn:default"]);
  });

  it.effect(
    "C06: outbound RPC wire gate strips gold-standard across plain objects, nested arrays, Data.struct, and Schema.Class payloads",
    () =>
      Effect.gen(function* () {
        const { activeSession: activeSessionRef, supervisor } = yield* makeSupervisor;
        const sent: Array<unknown> = [];
        const client = {
          [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (input: unknown) => {
            sent.push(input);
            return Effect.succeed({ ok: true });
          },
          [WS_METHODS.scheduledTasksUpsert]: (input: unknown) => {
            sent.push(input);
            return Effect.succeed({ ok: true });
          },
          [WS_METHODS.cloudInstallRelayClient]: (input: unknown) => {
            sent.push(input);
            return Stream.empty;
          },
          [ORCHESTRATION_V2_WS_METHODS.searchThreadStream]: (input: unknown) => {
            sent.push(input);
            return Stream.make({ ok: true });
          },
        } as unknown as WsRpcProtocolClient;
        const sess = makeSession(client);
        const provide = <A, E>(
          eff: Effect.Effect<A, E, EnvironmentSupervisor.EnvironmentSupervisor>,
        ) =>
          eff.pipe(
            Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
            Effect.provideService(RpcPermissionGuard, { authorize: () => Effect.void }),
          );

        // Plain object (new thread + bootstrap createThread + mode change + schedule)
        yield* requestInSession(sess, ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
          type: "thread.turn.start",
          interactionMode: "gold-standard",
          bootstrap: { createThread: { interactionMode: "gold-standard" } },
        } as never).pipe(provide);
        yield* requestInSession(sess, WS_METHODS.scheduledTasksUpsert, {
          id: "sched:hostile",
          interactionMode: "gold-standard",
        } as never).pipe(provide);
        yield* runStreamInSession(sess, WS_METHODS.cloudInstallRelayClient, {
          interactionMode: "gold-standard",
        } as never).pipe(Stream.runDrain, provide);

        yield* SubscriptionRef.set(activeSessionRef, Option.some(sess));
        yield* subscribe(ORCHESTRATION_V2_WS_METHODS.searchThreadStream, {
          interactionMode: "gold-standard",
        } as never).pipe(
          Stream.take(1),
          Stream.runDrain,
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        );

        // Check plain payloads all sanitized
        for (const payload of sent) {
          assert.isFalse(
            JSON.stringify(payload).includes("gold-standard"),
            `plain RPC leaked gold-standard: ${JSON.stringify(payload)}`,
          );
        }

        // PROBE: non-Object.prototype object (Schema.Class & custom class) through sanitizeGoldStandardRpcInput
        class CustomProtoPayload {
          readonly interactionMode = "gold-standard" as const;
        }
        const customPayload = new CustomProtoPayload();
        const classPayload = new ClassRpcPayload({
          type: "thread.interaction-mode.set",
          interactionMode: "gold-standard",
        });
        const sanitizedCustom = InteractionMode.sanitizeGoldStandardRpcInput(customPayload);
        const sanitizedClass = InteractionMode.sanitizeGoldStandardRpcInput(classPayload);
        yield* Effect.log(
          `[NEON4_RPC_PROTO_PROBE] CustomClass=${JSON.stringify(sanitizedCustom)} Schema.Class=${JSON.stringify(sanitizedClass)}`,
        );
        // Report honestly whether non-plain prototype payloads bypass sanitizeRpcValue:
        assert.strictEqual(sanitizedCustom.interactionMode, "default");
        assert.strictEqual(sanitizedClass.interactionMode, "default");
      }),
  );
});
