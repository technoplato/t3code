import { afterEach, describe, expect, it } from "@effect/vitest";
import type { ClientActivityReportInput } from "@t3tools/contracts/background";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import { isUsedInBackground, setBackgroundUse } from "../connection/backgroundUse.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { WsRpcProtocolClient } from "./protocol.ts";
import type * as RpcSession from "./session.ts";
import {
  VOICE_INPUT_HEARTBEAT_INTERVAL_MS,
  createVoiceInputActivityBridge,
  makeBackgroundActivity,
  voiceInputActivityFromState,
} from "./backgroundActivity.ts";

describe("makeBackgroundActivity voiceInput reporting", () => {
  afterEach(() => {
    setBackgroundUse("voice-input", []);
  });

  it.effect(
    "flushes voiceInput transitions immediately (bypassing 250ms debounce), deduplicates unchanged updates, and renews heartbeats while background recording",
    () =>
      Effect.gen(function* () {
        const environmentId = EnvironmentId.make("env-voice-activity");
        const reports: Array<ClientActivityReportInput> = [];
        const target = new PrimaryConnectionTarget({
          environmentId,
          label: "Test environment",
          httpBaseUrl: "https://environment.example.test",
          wsBaseUrl: "wss://environment.example.test",
        });
        const client = {
          [WS_METHODS.serverReportClientActivity]: (input: ClientActivityReportInput) =>
            Effect.sync(() => {
              reports.push(input);
            }),
        } as unknown as WsRpcProtocolClient;
        const rpcSession: RpcSession.RpcSession = {
          client,
          initialConfig: Effect.never,
          subscribeServerConfig: () => Effect.never as never,
          ready: Effect.void,
          probe: Effect.void,
          inboundFrames: Effect.succeed(0),
          awaitingReply: Effect.succeed(false),
          closed: Effect.never,
        };
        const state = yield* SubscriptionRef.make<SupervisorConnectionState>({
          ...AVAILABLE_CONNECTION_STATE,
          desired: true,
          phase: "connected",
          generation: 1,
        });
        const activeSession = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(
          Option.some(rpcSession),
        );
        const prepared = yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
          Option.none(),
        );
        const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
          target,
          state,
          session: activeSession,
          prepared,
          connect: Effect.void,
          disconnect: Effect.void,
          retryNow: Effect.void,
        } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);

        const entries = yield* SubscriptionRef.make(
          new Map([[environmentId, { enabled: true, target }]]),
        );
        const registry = EnvironmentRegistry.EnvironmentRegistry.of({
          entries,
          state: () => SubscriptionRef.get(state),
          stateChanges: () => SubscriptionRef.changes(state),
          run: <A, E, R>(
            _id: EnvironmentId,
            effect: Effect.Effect<A, E, R | EnvironmentSupervisor.EnvironmentSupervisor>,
          ) =>
            Effect.provideService(
              effect,
              EnvironmentSupervisor.EnvironmentSupervisor,
              supervisor,
            ) as Effect.Effect<A, E, Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>>,
        } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);

        let currentAppState = "active";
        const appStateListeners = new Set<(state: string) => void>();
        const voiceBridge = createVoiceInputActivityBridge();

        const activity = makeBackgroundActivity({
          clientKind: "mobile",
          clientId: Effect.succeed("mobile-iphone-test"),
          appState: {
            current: () => currentAppState,
            onChange: (listener) => {
              appStateListeners.add(listener);
              return () => appStateListeners.delete(listener);
            },
          },
          voiceInput: voiceBridge,
        });

        yield* Layer.build(
          activity.layerReporter.pipe(
            Layer.provide(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry)),
          ),
        );

        // Initial foreground heartbeat lands after the 250ms debounce.
        yield* TestClock.adjust("300 millis");
        expect(reports).toHaveLength(1);
        expect(reports[0]?.voiceInput).toBeUndefined();

        // Transition false -> true flushes IMMEDIATELY (within 10ms, well before 250ms debounce).
        voiceBridge.update(
          voiceInputActivityFromState({
            phase: "recording",
            startedAtMs: 123_456,
            ownerKey: "thread:1",
          }),
        );
        yield* TestClock.adjust("10 millis");
        expect(reports).toHaveLength(2);
        expect(reports[1]?.voiceInput).toEqual({
          active: true,
          phase: "recording",
          startedAtMs: 123_456,
          ownerKey: "thread:1",
        });
        expect(isUsedInBackground(environmentId)).toBe(true);

        // Identical updates (e.g. 80ms metering ticks) do NOT emit extra reports.
        voiceBridge.update(
          voiceInputActivityFromState({
            phase: "recording",
            startedAtMs: 123_456,
            ownerKey: "thread:1",
          }),
        );
        yield* TestClock.adjust("50 millis");
        expect(reports).toHaveLength(2);

        // Backgrounding on iOS during active recording sends background state WITH voiceInput
        // and keeps renewing every 20s so the server's 45s dictation lease never expires.
        currentAppState = "background";
        for (const listener of appStateListeners) listener("background");
        yield* TestClock.adjust("10 millis");
        expect(reports).toHaveLength(3);
        expect(reports[2]).toMatchObject({
          appState: "background",
          visible: false,
          voiceInput: { active: true, phase: "recording", ownerKey: "thread:1" },
        });

        yield* TestClock.adjust(`${VOICE_INPUT_HEARTBEAT_INTERVAL_MS} millis`);
        expect(reports.length).toBeGreaterThanOrEqual(4);
        expect(reports.at(-1)?.voiceInput).toMatchObject({ active: true, phase: "recording" });

        // Transition true -> false flushes immediately (bypassing 250ms debounce) and clears background use.
        const countBeforeStop = reports.length;
        voiceBridge.update(voiceInputActivityFromState({ phase: "idle" }));
        yield* TestClock.adjust("10 millis");
        expect(reports).toHaveLength(countBeforeStop + 1);
        expect(reports.at(-1)?.voiceInput).toBeUndefined();
        expect(isUsedInBackground(environmentId)).toBe(false);

        // Dictation that starts 10s before the next 20s tick still renews on that tick.
        const untilTickMs =
          VOICE_INPUT_HEARTBEAT_INTERVAL_MS -
          ((yield* Clock.currentTimeMillis) % VOICE_INPUT_HEARTBEAT_INTERVAL_MS);
        yield* TestClock.adjust(`${untilTickMs + 10_000} millis`);
        const countBeforeRestart = reports.length;
        voiceBridge.update(
          voiceInputActivityFromState({ phase: "recording", ownerKey: "thread:1" }),
        );
        yield* TestClock.adjust("10 millis");
        expect(reports).toHaveLength(countBeforeRestart + 1);
        yield* TestClock.adjust("10 seconds");
        expect(reports).toHaveLength(countBeforeRestart + 2);
        expect(reports.at(-1)?.voiceInput).toMatchObject({ active: true, phase: "recording" });
      }),
  );
});
