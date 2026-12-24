import type * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { RotatingFileSink, RotatingFileSinkError } from "@t3tools/shared/logging";

import * as ServerConfig from "../config.ts";

const WINDOW_MS = 60_000;
const MAX_SAMPLES_PER_WINDOW = 5_000;
const LOG_MAX_BYTES = 1024 * 1024;

/** One update's age in ms at one point of its way to a client. */
export interface UpdateDelaySample {
  readonly channel: "threads" | "thread";
  /** What the client says it is, such as `mobile iOS phone`. Never a name or an id. */
  readonly client: string;
  /**
   * `sent`: handed to the connection. `confirmed`: the client said it received it.
   * `unconfirmed`: the connection ended first, so the age is how long it had waited.
   */
  readonly point: "sent" | "confirmed" | "unconfirmed";
  readonly ageMs: number;
}

const noUpdateDelayLog = {
  record: (_sample: UpdateDelaySample): Effect.Effect<void> => Effect.void,
};

export class UpdateDelayLog extends Context.Reference<{
  readonly record: (sample: UpdateDelaySample) => Effect.Effect<void>;
}>("t3/observability/UpdateDelayLog", { defaultValue: () => noUpdateDelayLog }) {}

const spread = (values: ReadonlyArray<number>) => {
  if (values.length === 0) return { count: 0 };
  const sorted = values.toSorted((left, right) => left - right);
  const at = (share: number) =>
    Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]!);
  return { count: values.length, p50: at(0.5), p95: at(0.95), max: at(1) };
};

/** Collects samples and returns finished one-minute windows; it needs no timer of its own. */
export const makeUpdateDelayWindows = () => {
  let startedAt: number | undefined;
  let windows = new Map<string, UpdateDelaySample[]>();
  const take = (now: number) => {
    if (startedAt === undefined) return [];
    const from = DateTime.formatIso(DateTime.makeUnsafe(startedAt));
    const to = DateTime.formatIso(DateTime.makeUnsafe(now));
    const lines = Array.from(windows.values(), (samples) => {
      const ages = (point: UpdateDelaySample["point"]) =>
        spread(samples.flatMap((sample) => (sample.point === point ? sample.ageMs : [])));
      return {
        from,
        to,
        channel: samples[0]!.channel,
        client: samples[0]!.client,
        sentMs: ages("sent"),
        confirmedMs: ages("confirmed"),
        unconfirmedMs: ages("unconfirmed"),
      };
    });
    startedAt = undefined;
    windows = new Map();
    return lines;
  };
  return {
    add: (sample: UpdateDelaySample, now: number) => {
      const finished = startedAt !== undefined && now - startedAt >= WINDOW_MS ? take(now) : [];
      startedAt ??= now;
      const key = `${sample.channel}\0${sample.client}`;
      const samples = windows.get(key);
      if (samples === undefined) windows.set(key, [sample]);
      else if (samples.length < MAX_SAMPLES_PER_WINDOW) samples.push(sample);
      return finished;
    },
    take,
  };
};

interface MeasureOptions<A> {
  readonly channel: UpdateDelaySample["channel"];
  readonly requestId: string;
  readonly occurredAtMs: (item: A) => number | undefined;
}

/** Follows the updates of one connection. Without one, streams pass unmeasured. */
export class UpdateDelayTracker extends Context.Reference<{
  readonly measure: <A, E, R>(
    stream: Stream.Stream<A, E, R>,
    options: MeasureOptions<A>,
  ) => Stream.Stream<A, E, R>;
  readonly confirmed: (requestId: string) => Effect.Effect<void>;
}>("t3/observability/UpdateDelayTracker", {
  defaultValue: () => ({ measure: (stream) => stream, confirmed: () => Effect.void }),
}) {}

/**
 * Measures how late live updates leave for one client and reach it. A client confirms once per
 * `ackWindow` chunks, on receiving the last of them, so only that chunk's arrival is timed.
 * Pulls say nothing about arrival: the output window acknowledges on the client's behalf.
 * It covers receipt, not drawing. History, which is older than the subscription, is left out.
 */
export const makeUpdateDelayTracker = Effect.fn("UpdateDelayLog.makeTracker")(function* (options: {
  readonly client: string;
  readonly ackWindow: number;
}) {
  const { record } = yield* UpdateDelayLog;
  const { client, ackWindow } = options;
  // Per request, the oldest update of each unconfirmed chunk. The output window caps the length.
  const requests = new Map<
    string,
    {
      readonly channel: UpdateDelaySample["channel"];
      readonly chunks: Array<number | undefined>;
    }
  >();
  return UpdateDelayTracker.of({
    measure: <A, E, R>(
      stream: Stream.Stream<A, E, R>,
      { channel, requestId, occurredAtMs }: MeasureOptions<A>,
    ) =>
      Stream.transformPull(stream, (pull, scope) =>
        Effect.gen(function* () {
          const subscribedAt = yield* Clock.currentTimeMillis;
          const chunks: Array<number | undefined> = [];
          requests.set(requestId, { channel, chunks });
          // Untraced: this and `sent` run for every subscription or update of every client.
          const ended = Effect.fnUntraced(function* () {
            requests.delete(requestId);
            const now = yield* Clock.currentTimeMillis;
            for (let last = ackWindow - 1; last < chunks.length; last += ackWindow) {
              const occurredAt = chunks[last];
              if (occurredAt === undefined) continue;
              yield* record({ channel, client, point: "unconfirmed", ageMs: now - occurredAt });
            }
          });
          yield* Scope.addFinalizer(scope, ended());
          const sent = Effect.fnUntraced(function* (items: Arr.NonEmptyReadonlyArray<A>) {
            let oldest: number | undefined;
            for (const item of items) {
              const occurredAt = occurredAtMs(item);
              if (occurredAt === undefined || occurredAt < subscribedAt) continue;
              if (oldest === undefined || occurredAt < oldest) oldest = occurredAt;
            }
            chunks.push(oldest);
            if (oldest === undefined) return;
            const ageMs = (yield* Clock.currentTimeMillis) - oldest;
            yield* record({ channel, client, point: "sent", ageMs });
          });
          return Effect.tap(pull, sent);
        }),
      ),
    // Untraced: it runs for every confirmation of every client.
    confirmed: Effect.fnUntraced(function* (requestId) {
      const request = requests.get(requestId);
      if (request === undefined) return;
      const occurredAt = request.chunks.splice(0, ackWindow)[ackWindow - 1];
      if (occurredAt === undefined) return;
      const ageMs = (yield* Clock.currentTimeMillis) - occurredAt;
      yield* record({ channel: request.channel, client, point: "confirmed", ageMs });
    }),
  });
});

export const layer = Layer.effect(
  UpdateDelayLog,
  Effect.gen(function* () {
    const { serverTracePath } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const filePath = path.join(path.dirname(serverTracePath), "update-delay.ndjson");
    const sink = yield* Effect.try({
      try: () =>
        new RotatingFileSink({
          filePath,
          maxBytes: LOG_MAX_BYTES,
          maxFiles: 2,
          throwOnError: true,
        }),
      catch: (cause) => new RotatingFileSinkError({ operation: "initialize", filePath, cause }),
    }).pipe(
      Effect.catch(() =>
        Effect.logWarning("update delay log unavailable", { filePath }).pipe(Effect.as(undefined)),
      ),
    );
    if (sink === undefined) return noUpdateDelayLog;
    const windows = makeUpdateDelayWindows();
    const write = (lines: ReturnType<typeof windows.take>) =>
      lines.length === 0
        ? Effect.void
        : Effect.try({
            try: () => sink.write(lines.map((line) => `${JSON.stringify(line)}\n`).join("")),
            catch: (cause) => new RotatingFileSinkError({ operation: "write", filePath, cause }),
          }).pipe(Effect.catch(() => Effect.logWarning("update delay log write failed")));
    yield* Effect.addFinalizer(() =>
      Effect.flatMap(Clock.currentTimeMillis, (now) => write(windows.take(now))),
    );
    return UpdateDelayLog.of({
      // Untraced: it runs for every update sent to every client.
      record: Effect.fnUntraced(function* (sample) {
        yield* write(windows.add(sample, yield* Clock.currentTimeMillis));
      }),
    });
  }),
);
