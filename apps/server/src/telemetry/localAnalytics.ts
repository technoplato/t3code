// oxlint-disable effecttsgo/node-builtin-import -- Local analytics uses node:crypto for timingSafeEqual/tokens and node:os for hostname.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

export const LOCAL_ANALYTICS_INGEST_PATH = "/api/local-analytics/ingest";
export const LOCAL_ANALYTICS_TOKEN_HEADER = "x-t3-local-analytics-token";
export const LOCAL_ANALYTICS_DIR_NAME = "analytics";
export const LOCAL_ANALYTICS_TOKEN_FILE = "local-analytics-token";
export const LOCAL_ANALYTICS_CONFIG_FILE = "local-analytics.json";
export const LOCAL_ANALYTICS_MAX_BODY_BYTES = 256 * 1024;
const MAX_FORWARD_BUFFER = 500;
const FORWARD_BATCH_SIZE = 25;
const FORWARD_TIMEOUT = "5 seconds";
const MAX_SEEN_UUIDS = 10_000;

const TRUTHY = new Set(["true", "yes", "on", "1", "y"]);
const FALSY = new Set(["false", "no", "off", "0", "n"]);
const CI_ENV_VARS = [
  "CI",
  "GITHUB_ACTIONS",
  "GITLAB_CI",
  "CIRCLECI",
  "TRAVIS",
  "BUILDKITE",
  "JENKINS_URL",
] as const;

export const LocalAnalyticsEventRecord = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  uuid: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  event: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  capturedAt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  installId: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))),
  sourceHost: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  source: Schema.Literals(["local", "forwarded"]),
  context: Schema.Record(Schema.String, Schema.String),
  properties: Schema.Record(Schema.String, Schema.Unknown),
});
export type LocalAnalyticsEventRecord = typeof LocalAnalyticsEventRecord.Type;
const encodeLocalAnalyticsRecordJson = Schema.encodeSync(
  Schema.fromJsonString(LocalAnalyticsEventRecord),
);

export const LocalAnalyticsIngestBatch = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  events: Schema.Array(LocalAnalyticsEventRecord).check(Schema.isMaxLength(100)),
});
export type LocalAnalyticsIngestBatch = typeof LocalAnalyticsIngestBatch.Type;

const LocalAnalyticsForwardConfig = Schema.Struct({
  collectorUrl: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  token: Schema.String.check(Schema.isMinLength(16), Schema.isMaxLength(256)),
});
const decodeForwardConfigJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(LocalAnalyticsForwardConfig),
);

export function isUpstreamT3TelemetryHost(rawHost: string): boolean {
  try {
    const hostname = new URL(rawHost).hostname.toLowerCase();
    return hostname === "ingest.t3.codes" || hostname.endsWith(".ingest.t3.codes");
  } catch {
    return false;
  }
}

export function isUpstreamTelemetryAllowed(
  env: Readonly<Record<string, string | undefined>>,
  ingestHost: string,
): boolean {
  if (!isUpstreamT3TelemetryHost(ingestHost)) return true;
  const allow = env.T3CODE_ALLOW_UPSTREAM_TELEMETRY?.trim().toLowerCase() ?? "";
  return TRUTHY.has(allow);
}

export function isLocalAnalyticsEnabled(
  env: Readonly<Record<string, string | undefined>>,
  deniedByPolicy: string | undefined,
): boolean {
  if (deniedByPolicy !== undefined) return false;
  const dnt = env.DO_NOT_TRACK?.trim().toLowerCase() ?? "";
  if (TRUTHY.has(dnt)) return false;
  const explicit = env.T3CODE_LOCAL_ANALYTICS_ENABLED?.trim().toLowerCase() ?? "";
  if (FALSY.has(explicit)) return false;
  if (TRUTHY.has(explicit)) return true;
  const isCi = CI_ENV_VARS.some((name) => {
    const value = env[name]?.trim().toLowerCase();
    return value !== undefined && value !== "" && value !== "false" && value !== "0";
  });
  return !isCi;
}

export function constantTimeTokenEqual(actual: string, expected: string): boolean {
  const actualBytes = Buffer.from(actual, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  if (actualBytes.length !== expectedBytes.length || expectedBytes.length === 0) return false;
  return NodeCrypto.timingSafeEqual(actualBytes, expectedBytes);
}

export function analyticsDayKey(capturedAt: string): string {
  const parsed = DateTime.make(capturedAt);
  if (Option.isNone(parsed)) return "unknown";
  const day = DateTime.formatIso(parsed.value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "unknown";
}

export const ensureLocalAnalyticsToken = Effect.fn("localAnalytics.ensureToken")(function* (
  stateDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tokenPath = path.join(stateDir, LOCAL_ANALYTICS_TOKEN_FILE);
  const existing = yield* fs.readFileString(tokenPath).pipe(
    Effect.map((raw) => raw.trim()),
    Effect.orElseSucceed(() => ""),
  );
  if (existing.length >= 32) return existing;
  const created = NodeCrypto.randomBytes(32).toString("hex");
  yield* fs.makeDirectory(stateDir, { recursive: true }).pipe(Effect.ignore);
  yield* fs.writeFileString(tokenPath, `${created}\n`, { mode: 0o600 }).pipe(Effect.ignore);
  return created;
});

export const verifyLocalAnalyticsToken = Effect.fn("localAnalytics.verifyToken")(function* (
  stateDir: string,
  presentedToken: string | undefined,
): Effect.fn.Return<boolean, never, FileSystem.FileSystem | Path.Path> {
  const candidate = presentedToken?.trim();
  if (!candidate) return false;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const expected = yield* fs.readFileString(path.join(stateDir, LOCAL_ANALYTICS_TOKEN_FILE)).pipe(
    Effect.map((raw) => raw.trim()),
    Effect.orElseSucceed(() => ""),
  );
  if (!expected) return false;
  return constantTimeTokenEqual(candidate, expected);
});

const readForwardConfig = Effect.fn("localAnalytics.readForwardConfig")(function* (
  stateDir: string,
  env: Readonly<Record<string, string | undefined>>,
): Effect.fn.Return<
  { readonly collectorUrl: string; readonly token: string } | undefined,
  never,
  FileSystem.FileSystem | Path.Path
> {
  const envUrl = env.T3CODE_LOCAL_ANALYTICS_COLLECTOR_URL?.trim();
  const envToken = env.T3CODE_LOCAL_ANALYTICS_TOKEN?.trim();
  if (envUrl && envToken) {
    return { collectorUrl: envUrl, token: envToken };
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const raw = yield* fs
    .readFileString(path.join(stateDir, LOCAL_ANALYTICS_CONFIG_FILE))
    .pipe(Effect.orElseSucceed(() => undefined));
  if (!raw) return undefined;
  const parsed = decodeForwardConfigJson(raw);
  if (Option.isNone(parsed)) return undefined;
  return {
    collectorUrl: parsed.value.collectorUrl.trim(),
    token: parsed.value.token.trim(),
  };
});

export interface LocalAnalyticsSink {
  readonly record: (record: LocalAnalyticsEventRecord) => Effect.Effect<void>;
  readonly ingestForwarded: (
    events: ReadonlyArray<LocalAnalyticsEventRecord>,
  ) => Effect.Effect<{ readonly accepted: number; readonly skipped: number }>;
  readonly flush: Effect.Effect<void>;
}

const appendRecordsToDisk = Effect.fn("localAnalytics.appendRecordsToDisk")(function* (
  stateDir: string,
  records: ReadonlyArray<LocalAnalyticsEventRecord>,
) {
  if (records.length === 0) return;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.join(stateDir, LOCAL_ANALYTICS_DIR_NAME);
  yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 });
  const byDay = new Map<string, Array<string>>();
  for (const record of records) {
    const day = analyticsDayKey(record.capturedAt);
    const lines = byDay.get(day);
    const line = encodeLocalAnalyticsRecordJson(record);
    if (lines) {
      lines.push(line);
    } else {
      byDay.set(day, [line]);
    }
  }
  for (const [day, lines] of byDay) {
    const filePath = path.join(dir, `events-${day}.ndjson`);
    yield* fs.writeFileString(filePath, `${lines.join("\n")}\n`, {
      flag: "a",
      mode: 0o600,
    });
  }
});

// Bounded in-memory deduplication set across forwarded batches from remote Macs.
const seenForwardedUuids = new Set<string>();
function claimForwardedUuid(uuid: string): boolean {
  if (seenForwardedUuids.has(uuid)) return false;
  seenForwardedUuids.add(uuid);
  if (seenForwardedUuids.size > MAX_SEEN_UUIDS) {
    const oldest = seenForwardedUuids.values().next().value;
    if (oldest !== undefined) seenForwardedUuids.delete(oldest);
  }
  return true;
}

export const ingestForwardedAnalyticsBatch = Effect.fn("localAnalytics.ingestForwardedBatch")(
  function* (
    stateDir: string,
    events: ReadonlyArray<LocalAnalyticsEventRecord>,
  ): Effect.fn.Return<
    { readonly accepted: number; readonly skipped: number },
    never,
    FileSystem.FileSystem | Path.Path
  > {
    const acceptedRecords: Array<LocalAnalyticsEventRecord> = [];
    let skipped = 0;
    for (const event of events) {
      if (!claimForwardedUuid(event.uuid)) {
        skipped += 1;
        continue;
      }
      acceptedRecords.push({ ...event, source: "forwarded" });
    }
    if (acceptedRecords.length > 0) {
      yield* appendRecordsToDisk(stateDir, acceptedRecords).pipe(Effect.ignore);
    }
    return { accepted: acceptedRecords.length, skipped };
  },
);

export const makeLocalAnalyticsSink = Effect.fn("localAnalytics.makeSink")(function* (input: {
  readonly stateDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly httpClient: HttpClient.HttpClient;
}): Effect.fn.Return<LocalAnalyticsSink, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const writeLock = yield* Semaphore.make(1);
  const forwardLock = yield* Semaphore.make(1);
  const forwardBufferRef = yield* Ref.make<ReadonlyArray<LocalAnalyticsEventRecord>>([]);

  // Provision local collector token on startup so remote Macs (or fleet sync) can authenticate to M5.
  yield* ensureLocalAnalyticsToken(input.stateDir).pipe(Effect.ignore);

  const forwardBatch = Effect.gen(function* () {
    const config = yield* readForwardConfig(input.stateDir, input.env);
    if (!config) {
      yield* Ref.set(forwardBufferRef, []);
      return;
    }
    while (true) {
      const batch = yield* Ref.modify(forwardBufferRef, (current) => {
        if (current.length === 0) return [current, current] as const;
        return [current.slice(0, FORWARD_BATCH_SIZE), current.slice(FORWARD_BATCH_SIZE)] as const;
      });
      if (batch.length === 0) return;
      const sent = yield* HttpClientRequest.post(config.collectorUrl).pipe(
        HttpClientRequest.setHeaders({
          [LOCAL_ANALYTICS_TOKEN_HEADER]: config.token,
        }),
        HttpClientRequest.bodyJson({
          schemaVersion: 2,
          events: batch,
        }),
        Effect.flatMap(input.httpClient.execute),
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.timeout(FORWARD_TIMEOUT),
        Effect.result,
      );
      if (sent._tag === "Failure") {
        // Requeue at the front (bounded) so transient network blips to M5 don't lose remote Mac events.
        yield* Ref.update(forwardBufferRef, (rest) =>
          [...batch, ...rest].slice(-MAX_FORWARD_BUFFER),
        );
        return;
      }
    }
  }).pipe(
    forwardLock.withPermit,
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    Effect.ignore,
  );

  const record = (entry: LocalAnalyticsEventRecord) =>
    writeLock
      .withPermits(1)(appendRecordsToDisk(input.stateDir, [entry]))
      .pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.ignore,
        Effect.andThen(
          Ref.update(forwardBufferRef, (current) => [...current, entry].slice(-MAX_FORWARD_BUFFER)),
        ),
      );

  const ingestForwarded = (events: ReadonlyArray<LocalAnalyticsEventRecord>) =>
    writeLock
      .withPermits(1)(ingestForwardedAnalyticsBatch(input.stateDir, events))
      .pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );

  return {
    record,
    ingestForwarded,
    flush: forwardBatch,
  } satisfies LocalAnalyticsSink;
});

export function localAnalyticsSourceHost(): string {
  return NodeOS.hostname() || "unknown-host";
}
