import {
  HttpsUrl,
  PROVENANCE_SCHEMA_VERSION,
  TandemRecordingStatus,
} from "@t3tools/contracts/provenance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

const PARTIAL_READ_RETRY_DELAY = Duration.millis(30);

const RawLiveRecordingSchema = Schema.Struct({
  recordingId: Schema.String,
  recordingNumber: Schema.optional(Schema.NullOr(Schema.Number)),
  device: Schema.optional(Schema.NullOr(Schema.String)),
  status: TandemRecordingStatus,
  startedAt: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAt: Schema.optional(Schema.NullOr(Schema.String)),
  segmentId: Schema.optional(Schema.NullOr(Schema.String)),
  segmentNumber: Schema.optional(Schema.NullOr(Schema.Number)),
  offsetSeconds: Schema.optional(Schema.NullOr(Schema.Number)),
  segmentCreatedAt: Schema.optional(Schema.NullOr(Schema.String)),
  deepLink: Schema.optional(Schema.NullOr(Schema.String)),
  recordingLink: Schema.optional(Schema.NullOr(Schema.String)),
});

const RawLiveSnapshotSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PROVENANCE_SCHEMA_VERSION),
  updatedAt: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAtMs: Schema.Number,
  staleAfterSeconds: Schema.Number,
  recordings: Schema.Array(RawLiveRecordingSchema),
});

const decodeRawLiveSnapshot = Schema.decodeUnknownOption(
  Schema.fromJsonString(RawLiveSnapshotSchema),
);
const decodeHttpsUrl = Schema.decodeUnknownOption(HttpsUrl);

export interface TandemLiveRecording {
  readonly recordingId: string;
  readonly recordingNumber: number | null;
  readonly device: string | null;
  readonly status: TandemRecordingStatus;
  readonly startedAt: string | null;
  readonly updatedAt: string | null;
  readonly segmentId: string | null;
  readonly segmentNumber: number | null;
  readonly offsetSeconds: number | null;
  readonly segmentCreatedAt: string | null;
  readonly deepLink: HttpsUrl;
}

export interface TandemLiveSnapshot {
  readonly schemaVersion: typeof PROVENANCE_SCHEMA_VERSION;
  readonly updatedAtMs: number;
  readonly staleAfterSeconds: number;
  readonly recordings: ReadonlyArray<TandemLiveRecording>;
}

function toNullableNonNegativeInt(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.trunc(value);
  return rounded >= 0 && rounded === value ? rounded : null;
}

function toNullableNonNegativeNumber(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function toNullableTrimmedString(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Parses and validates the `#5204` `~/Scribe/live.json` payload (`schemaVersion: 1`).
 * Each recording's URL resolves `deepLink ?? recordingLink` and is strictly validated
 * against `HttpsUrl`; invalid or non-`https:` recordings are dropped cleanly.
 */
export function decodeTandemLiveSnapshot(rawJson: string): TandemLiveSnapshot | null {
  const decoded = decodeRawLiveSnapshot(rawJson);
  if (decoded._tag === "None") return null;
  const snap = decoded.value;
  if (
    !Number.isFinite(snap.updatedAtMs) ||
    !Number.isFinite(snap.staleAfterSeconds) ||
    snap.staleAfterSeconds <= 0
  ) {
    return null;
  }

  const recordings: TandemLiveRecording[] = [];
  const seenIds = new Set<string>();
  for (const item of snap.recordings) {
    const recordingId = item.recordingId.trim();
    if (recordingId.length === 0 || seenIds.has(recordingId)) continue;
    const candidateUrl =
      toNullableTrimmedString(item.deepLink) ?? toNullableTrimmedString(item.recordingLink);
    if (candidateUrl === null) continue;
    const validatedUrl = decodeHttpsUrl(candidateUrl);
    if (validatedUrl._tag === "None") continue;
    seenIds.add(recordingId);
    recordings.push({
      recordingId,
      recordingNumber: toNullableNonNegativeInt(item.recordingNumber),
      device: toNullableTrimmedString(item.device),
      status: item.status,
      startedAt: toNullableTrimmedString(item.startedAt),
      updatedAt: toNullableTrimmedString(item.updatedAt),
      segmentId: toNullableTrimmedString(item.segmentId),
      segmentNumber: toNullableNonNegativeInt(item.segmentNumber),
      offsetSeconds: toNullableNonNegativeNumber(item.offsetSeconds),
      segmentCreatedAt: toNullableTrimmedString(item.segmentCreatedAt),
      deepLink: validatedUrl.value,
    });
  }

  return {
    schemaVersion: snap.schemaVersion,
    updatedAtMs: snap.updatedAtMs,
    staleAfterSeconds: snap.staleAfterSeconds,
    recordings,
  };
}

/**
 * O(1) in-memory cache of ongoing Tandem recordings backed by a parent-directory watch on
 * `~/Scribe/live.json`. `currentRecordings` performs zero disk I/O and enforces `staleAfterSeconds`.
 */
export class TandemLive extends Context.Service<
  TandemLive,
  {
    /** Pure O(1) in-memory read of all currently live, non-stale Tandem recordings. */
    readonly currentRecordings: Effect.Effect<ReadonlyArray<TandemLiveRecording>>;
    /** Re-reads `live.json` from disk immediately (useful in tests and recovery). */
    readonly refresh: Effect.Effect<void>;
    /** Stream of decoded snapshot transitions (reactive updates without polling). */
    readonly changes: Stream.Stream<TandemLiveSnapshot | null>;
  }
>()("t3/provenance/TandemLive") {}

export interface TandemLiveOptions {
  readonly liveJsonPath?: string | undefined;
}

const resolveLiveJsonPath = Effect.fnUntraced(function* (override?: string) {
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const configured = override?.trim() || env.TANDEM_LIVE_PATH?.trim();
  if (configured && configured.length > 0) {
    return path.resolve(configured);
  }
  return path.join(home, "Scribe", "live.json");
});

const readLiveSnapshotFromDisk = (
  fileSystem: FileSystem.FileSystem,
  liveJsonPath: string,
): Effect.Effect<
  | { readonly _tag: "ok"; readonly snapshot: TandemLiveSnapshot }
  | { readonly _tag: "missing" }
  | { readonly _tag: "invalid" }
> =>
  fileSystem.readFileString(liveJsonPath).pipe(
    Effect.map((content) => {
      const parsed = decodeTandemLiveSnapshot(content);
      return parsed !== null
        ? ({ _tag: "ok", snapshot: parsed } as const)
        : ({ _tag: "invalid" } as const);
    }),
    Effect.catch((error) => {
      const reasonTag =
        typeof error === "object" && error !== null && "reason" in error
          ? (error as { readonly reason?: { readonly _tag?: string } }).reason?._tag
          : undefined;
      if (reasonTag === "NotFound") {
        return Effect.succeed({ _tag: "missing" } as const);
      }
      return Effect.succeed({ _tag: "missing" } as const);
    }),
  );

const make = Effect.fn("TandemLive.make")(function* (options?: TandemLiveOptions) {
  const fileSystem = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const liveJsonPath = yield* resolveLiveJsonPath(options?.liveJsonPath);
  const parentDir = pathService.dirname(liveJsonPath);
  const fileName = pathService.basename(liveJsonPath);
  const resolvedFilePath = pathService.resolve(liveJsonPath);
  const resolvedParentDir = pathService.resolve(parentDir);

  const snapshotRef = yield* SubscriptionRef.make<TandemLiveSnapshot | null>(null);

  const reloadOnce = Effect.gen(function* () {
    const first = yield* readLiveSnapshotFromDisk(fileSystem, liveJsonPath);
    if (first._tag === "ok") {
      yield* SubscriptionRef.set(snapshotRef, first.snapshot);
      return;
    }
    if (first._tag === "missing") {
      yield* SubscriptionRef.set(snapshotRef, null);
      return;
    }
    // Transient partial-read tolerance: retry once briefly before dropping invalid data.
    yield* Effect.sleep(PARTIAL_READ_RETRY_DELAY);
    const second = yield* readLiveSnapshotFromDisk(fileSystem, liveJsonPath);
    if (second._tag === "ok") {
      yield* SubscriptionRef.set(snapshotRef, second.snapshot);
    } else if (second._tag === "missing") {
      yield* SubscriptionRef.set(snapshotRef, null);
    }
  });

  // Initial read on startup; silently returns empty on non-mirror hosts with no ~/Scribe/live.json.
  yield* reloadOnce;

  // Watch the parent directory (never the live.json inode, since every update atomically renames).
  const parentExists = yield* fileSystem.exists(parentDir).pipe(Effect.orElseSucceed(() => false));

  if (parentExists) {
    const ready = yield* Deferred.make<void>();
    const markReady = () => Deferred.doneUnsafe(ready, Exit.void);

    const watchStream = fileSystem.watch(parentDir, { onReady: markReady }).pipe(
      Stream.filter((event) => {
        const eventResolved = pathService.resolve(parentDir, event.path);
        return (
          event.path === fileName ||
          event.path === liveJsonPath ||
          eventResolved === resolvedFilePath ||
          eventResolved === resolvedParentDir
        );
      }),
      Stream.ensuring(Effect.sync(markReady)),
    );

    yield* Effect.forkScoped(
      Stream.runForEach(watchStream, () => reloadOnce).pipe(Effect.ignoreCause),
    );

    // Wait until the OS directory watcher is attached, then re-read once to close any startup race.
    yield* Deferred.await(ready);
    yield* reloadOnce;
  }

  const currentRecordings: TandemLive["Service"]["currentRecordings"] = Effect.gen(function* () {
    const snapshot = yield* SubscriptionRef.get(snapshotRef);
    if (snapshot === null || snapshot.recordings.length === 0) return [];
    const nowMs = yield* Clock.currentTimeMillis;
    if (nowMs - snapshot.updatedAtMs > snapshot.staleAfterSeconds * 1000) {
      return [];
    }
    return snapshot.recordings;
  });

  return TandemLive.of({
    currentRecordings,
    refresh: reloadOnce,
    changes: SubscriptionRef.changes(snapshotRef),
  });
});

export const layer = Layer.effect(TandemLive, make());

export const layerWithOptions = (options: TandemLiveOptions) =>
  Layer.effect(TandemLive, make(options));

export const layerMemory = (
  initial: TandemLiveSnapshot | null = null,
): {
  readonly layer: Layer.Layer<TandemLive>;
  readonly setSnapshot: (snapshot: TandemLiveSnapshot | null) => Effect.Effect<void>;
} => {
  const ref = Ref.makeUnsafe<TandemLiveSnapshot | null>(initial);
  const serviceLayer = Layer.succeed(
    TandemLive,
    TandemLive.of({
      currentRecordings: Effect.gen(function* () {
        const snapshot = yield* Ref.get(ref);
        if (snapshot === null || snapshot.recordings.length === 0) return [];
        const nowMs = yield* Clock.currentTimeMillis;
        if (nowMs - snapshot.updatedAtMs > snapshot.staleAfterSeconds * 1000) {
          return [];
        }
        return snapshot.recordings;
      }),
      refresh: Effect.void,
      changes: Stream.empty,
    }),
  );
  return {
    layer: serviceLayer,
    setSnapshot: (snapshot) => Ref.set(ref, snapshot),
  };
};
