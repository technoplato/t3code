import { assert, describe, it } from "@effect/vitest";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcMessage from "effect/rpc/RpcMessage";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";

import { withOutputWindow } from "../terminal/OutputProtocol.ts";
import * as UpdateDelayLog from "./UpdateDelayLog.ts";

const tag = ORCHESTRATION_V2_WS_METHODS.subscribeShell;

/** One subscription served through the real output window. An item is the time it happened. */
const connect = Effect.fn("test.connect")(function* (ackWindow: number) {
  const samples: Array<readonly [UpdateDelayLog.UpdateDelaySample["point"], number]> = [];
  const updateDelay = yield* UpdateDelayLog.makeUpdateDelayTracker({
    client: "mobile iOS phone",
    ackWindow,
  }).pipe(
    Effect.provideService(UpdateDelayLog.UpdateDelayLog, {
      record: ({ point, ageMs }) => Effect.sync(() => void samples.push([point, ageMs])),
    }),
  );
  const group = RpcGroup.make(Rpc.make(tag, { success: Schema.Number, stream: true }));
  const updates = yield* Queue.unbounded<number>();
  const responses = yield* Queue.unbounded<RpcMessage.FromServerEncoded>();
  const receive = yield* Deferred.make<Parameters<RpcServer.Protocol["Service"]["run"]>[0]>();
  const protocol = yield* RpcServer.Protocol.make((write) =>
    Effect.gen(function* () {
      yield* Deferred.succeed(receive, write);
      const serialization = yield* RpcSerialization.RpcSerialization;
      return {
        disconnects: yield* Queue.unbounded<number>(),
        send: (_clientId, response) => Queue.offer(responses, response),
        end: () => Effect.void,
        clientIds: Effect.succeed(new Set([0])),
        initialMessage: Effect.succeedNone,
        supportsAck: true,
        supportsTransferables: false,
        supportsSpanPropagation: false,
        supportsNotifications: true,
        codecFor: serialization.codecFor,
      };
    }),
  );
  const server = yield* RpcServer.make(group).pipe(
    Effect.provide(
      group.toLayerHandler(tag, (_payload, { requestId }) =>
        Stream.unwrap(
          Effect.map(UpdateDelayLog.UpdateDelayTracker, ({ measure }) =>
            measure(Stream.fromQueue(updates), {
              channel: "threads",
              requestId: String(requestId),
              occurredAtMs: (occurredAt) => occurredAt,
            }),
          ),
        ),
      ),
    ),
    Effect.provideService(
      RpcServer.Protocol,
      withOutputWindow(protocol, { ackWindow, onClientAck: updateDelay.confirmed }),
    ),
    Effect.provideService(UpdateDelayLog.UpdateDelayTracker, updateDelay),
    Effect.forkScoped,
  );
  const write = yield* Deferred.await(receive);
  yield* TestClock.setTime(10_000);
  yield* write(0, { _tag: "Request", id: "1", tag, payload: null, headers: [] });
  yield* Effect.yieldNow;
  return {
    samples,
    server,
    send: (occurredAt: number) =>
      Queue.offer(updates, occurredAt).pipe(Effect.andThen(Queue.take(responses))),
    ack: write(0, { _tag: "Ack", requestId: RpcMessage.RequestId("1") }),
  };
});

describe("makeUpdateDelayTracker", () => {
  it.effect("calls an update confirmed only when the client itself says so", () =>
    Effect.gen(function* () {
      const { samples, send, ack } = yield* connect(1);
      yield* TestClock.adjust("2 seconds");
      yield* send(11_000);
      // The window lets the server send on at once, which must not count as arrival.
      yield* TestClock.adjust("3 seconds");
      assert.deepStrictEqual(samples, [["sent", 1_000]]);
      yield* ack;
      assert.deepStrictEqual(samples, [
        ["sent", 1_000],
        ["confirmed", 4_000],
      ]);
    }).pipe(Effect.scoped, Effect.provide(RpcSerialization.layerJson)),
  );

  it.effect("times the last update of a batch when the client confirms four at once", () =>
    Effect.gen(function* () {
      const { samples, send, ack } = yield* connect(4);
      for (let update = 0; update < 4; update++) {
        yield* TestClock.adjust("1 second");
        yield* send(11_000 + update * 1_000);
      }
      yield* TestClock.adjust("500 millis");
      yield* ack;
      assert.deepStrictEqual(
        samples.filter(([point]) => point === "confirmed"),
        [["confirmed", 500]],
      );
    }).pipe(Effect.scoped, Effect.provide(RpcSerialization.layerJson)),
  );

  it.effect("leaves out history and reports what a lost connection never confirmed", () =>
    Effect.gen(function* () {
      const { samples, send, server } = yield* connect(1);
      yield* send(9_000);
      assert.deepStrictEqual(samples, []);
      yield* TestClock.adjust("1 second");
      yield* send(11_000);
      yield* TestClock.adjust("60 seconds");
      yield* Fiber.interrupt(server);
      assert.deepStrictEqual(samples, [
        ["sent", 0],
        ["unconfirmed", 60_000],
      ]);
    }).pipe(Effect.scoped, Effect.provide(RpcSerialization.layerJson)),
  );
});

describe("makeUpdateDelayWindows", () => {
  it("closes a window with the first sample after a minute and keeps clients apart", () => {
    const windows = UpdateDelayLog.makeUpdateDelayWindows();
    const sample = (
      client: string,
      point: UpdateDelayLog.UpdateDelaySample["point"],
      ageMs: number,
    ) => ({ channel: "threads" as const, client, point, ageMs });
    assert.deepStrictEqual(windows.add(sample("phone", "confirmed", 100), 0), []);
    assert.deepStrictEqual(windows.add(sample("phone", "unconfirmed", 9_000), 1_000), []);
    assert.deepStrictEqual(windows.add(sample("desktop", "sent", 20), 2_000), []);
    const lines = windows.add(sample("phone", "confirmed", 300), 60_000);
    assert.deepStrictEqual(
      lines.map(({ client, sentMs, confirmedMs, unconfirmedMs }) => ({
        client,
        sent: sentMs.max,
        confirmed: confirmedMs.max,
        unconfirmed: unconfirmedMs.max,
      })),
      [
        { client: "phone", sent: undefined, confirmed: 100, unconfirmed: 9_000 },
        { client: "desktop", sent: 20, confirmed: undefined, unconfirmed: undefined },
      ],
    );
    assert.strictEqual(windows.take(61_000)[0]!.confirmedMs.max, 300);
  });
});
