import { IsoDateTime, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import {
  GOLD_STANDARD_DISABLED_NOTICE,
  GoldStandardError,
  GoldStandardReceipt,
  GoldStandardRunState,
  type DecisionRouteVote,
  type GoldStandardExternalArtifactInput,
  type GoldStandardIdea,
  type GoldStandardRecordingRef,
  type GoldStandardRunSummary,
  type GoldStandardThreadRunResult,
  type MetaAuditReport,
  type TriRouteDecisionVerdict,
  type UnderstandingReading,
} from "@t3tools/contracts/goldStandard";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  computeAuditTargetDigest,
  computeChildrenDigest,
  createGoldStandardRun,
  decomposeGoldStandardCell,
  DEFAULT_MAX_RECEIPT_LAG_SECONDS,
  deriveCanaryFromRun,
  evaluateGoldStandardCell,
  GOLD_STANDARD_TIER_LADDER,
  recomposeGoldStandardCell,
  recordGoldStandardIdea,
  recordGoldStandardReceipt,
  recordUnderstandingReading,
  reopenCellsForSourceChange,
  runAuditOfAuditing,
  summarizeGoldStandardRun,
  verifyAuditIsolation,
  type GoldStandardMutationError,
  type GoldStandardTierSpec,
} from "@t3tools/shared/goldStandard";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GoldStandardGate from "./GoldStandardGate.ts";
import * as GoldStandardRunner from "./GoldStandardRunner.ts";

const decodeRunStateJson = Schema.decodeUnknownSync(Schema.fromJsonString(GoldStandardRunState));
const decodeRunStateJsonOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(GoldStandardRunState),
);
const encodeRunStateJson = Schema.encodeSync(fromJsonStringPretty(GoldStandardRunState));
const encodeReceiptLine = Schema.encodeSync(Schema.fromJsonString(GoldStandardReceipt));

/** Collision-free filename: human-readable slug paired with canonical digest of exact runId. */
export function safeRunBasename(runId: string): string {
  const slug = runId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 48) || "run";
  const digest = canonicalJsonDigest(runId);
  return `${slug}-${digest}`;
}

function formatMutationError(error: GoldStandardMutationError): OrchestratorMcpFailure {
  switch (error._tag) {
    case "CellNotFound":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Gold Standard cell not found: ${error.cellId}`,
      });
    case "EmptySummary":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Cell ${error.cellId} requires a non-empty summary before evaluation or recomposition.`,
      });
    case "CellAlreadyVerified":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Cell ${error.cellId} is already verified and cannot be modified or decomposed.`,
      });
    case "CellRequiresDecomposition":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Cell ${error.cellId} failed evaluation into mitosis; decompose it into >= 2 child cells before retrying.`,
      });
    case "CellHasChildren":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Cell ${error.cellId} has child cells; verify all children and use recompose instead of evaluate.`,
      });
    case "MaxDepthExceeded":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Cell ${error.cellId} reached max decomposition depth (${error.maxDepth}).`,
      });
    case "InsufficientSplit":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Decomposing ${error.cellId} requires at least 2 child cells (received ${error.childCount}).`,
      });
    case "DuplicateChildId":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Decomposing ${error.cellId} failed: child cell id "${error.duplicateId}" already exists or is duplicated.`,
      });
    case "UncoveredParentIdeas":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Decomposing ${error.cellId} dropped parent ideas: ${error.missingIdeaIds.join(", ")}.`,
      });
    case "InsufficientScouts":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Fast understanding mode requires at least 2 independent scouts (received ${error.scoutCount}).`,
      });
    case "ChildrenNotVerified":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Cannot recompose ${error.cellId}; unverified children: ${error.unverifiedChildren.join(", ")}.`,
      });
    case "NoChildrenToRecompose":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Cell ${error.cellId} has no child cells to recompose; use evaluate instead.`,
      });
    case "DuplicateReceiptId":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Gold Standard receipts are append-only and cannot overwrite existing receipt id "${error.receiptId}".`,
      });
    case "DuplicateCandidateSummary":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Cannot re-submit an identical candidate summary for ${error.cellId} after it already failed verification.`,
      });
    case "RecomposeRequiresDecomposition":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Recomposition of ${error.cellId} already failed for the current children; decompose further and verify new children before recomposing again.`,
      });
  }
}

export interface GoldStandardStatusResult {
  readonly run: GoldStandardRunState;
  readonly summary: GoldStandardRunSummary;
  readonly roster: ReadonlyArray<GoldStandardTierSpec>;
}

export interface GoldStandardUnderstandResult {
  readonly run: GoldStandardRunState;
  readonly reading: UnderstandingReading;
  readonly summary: GoldStandardRunSummary;
  readonly roster: ReadonlyArray<GoldStandardTierSpec>;
}

export interface GoldStandardEvaluateResult {
  readonly run: GoldStandardRunState;
  readonly verdict: TriRouteDecisionVerdict;
  readonly summary: GoldStandardRunSummary;
}

export interface GoldStandardDecomposeResult {
  readonly run: GoldStandardRunState;
  readonly childIds: ReadonlyArray<string>;
  readonly summary: GoldStandardRunSummary;
}

export interface GoldStandardAuditResult {
  readonly run: GoldStandardRunState;
  readonly report: MetaAuditReport;
  readonly summary: GoldStandardRunSummary;
}

export interface WitnessThreadRecord {
  readonly threadId: ThreadId;
  readonly model: string;
}

export type WitnessThreadLookup = (
  threadId: ThreadId,
) => Effect.Effect<WitnessThreadRecord | null, OrchestratorMcpFailure>;

export interface GoldStandardServiceOptions {
  readonly verifyWitnessThread?: WitnessThreadLookup | undefined;
  readonly runner?: GoldStandardRunner.GoldStandardRunnerShape | undefined;
  readonly maxReceiptLagSeconds?: number | undefined;
}

export interface GoldStandardServiceShape {
  readonly init: (
    scope: McpInvocationScope,
    input: {
      readonly runId?: string | undefined;
      readonly threadId?: ThreadId | undefined;
      readonly rootClaim: string;
      readonly rootSummary?: string | undefined;
      readonly maxDepth?: number | null | undefined;
      readonly recordingRefs?: ReadonlyArray<GoldStandardRecordingRef> | undefined;
      readonly ideas?: ReadonlyArray<GoldStandardIdea> | undefined;
    },
  ) => Effect.Effect<GoldStandardStatusResult, OrchestratorMcpFailure>;
  readonly understand: (
    scope: McpInvocationScope,
    input: {
      readonly runId: string;
      readonly summary?: string | undefined;
      readonly recordingRefs?: ReadonlyArray<GoldStandardRecordingRef> | undefined;
      readonly ideas?: ReadonlyArray<GoldStandardIdea> | undefined;
    },
  ) => Effect.Effect<GoldStandardUnderstandResult, OrchestratorMcpFailure>;
  readonly evaluate: (
    scope: McpInvocationScope,
    input: {
      readonly runId: string;
      readonly cellId: string;
      readonly summary: string;
      readonly evidencePaths?: ReadonlyArray<string> | undefined;
      readonly ideas?: ReadonlyArray<GoldStandardIdea> | undefined;
      readonly externalArtifacts?: ReadonlyArray<GoldStandardExternalArtifactInput> | undefined;
      readonly verifyWitnessThread?: WitnessThreadLookup | undefined;
    },
  ) => Effect.Effect<GoldStandardEvaluateResult, OrchestratorMcpFailure>;
  readonly decompose: (
    scope: McpInvocationScope,
    input: {
      readonly runId: string;
      readonly cellId: string;
      readonly children: ReadonlyArray<{
        readonly id?: string | undefined;
        readonly claim: string;
        readonly summary?: string | undefined;
        readonly coveredIdeaIds?: ReadonlyArray<string> | undefined;
      }>;
    },
  ) => Effect.Effect<GoldStandardDecomposeResult, OrchestratorMcpFailure>;
  readonly recompose: (
    scope: McpInvocationScope,
    input: {
      readonly runId: string;
      readonly cellId: string;
      readonly synthesizedSummary: string;
      readonly evidencePaths?: ReadonlyArray<string> | undefined;
      readonly ideas?: ReadonlyArray<GoldStandardIdea> | undefined;
      readonly externalArtifacts?: ReadonlyArray<GoldStandardExternalArtifactInput> | undefined;
      readonly verifyWitnessThread?: WitnessThreadLookup | undefined;
    },
  ) => Effect.Effect<GoldStandardEvaluateResult, OrchestratorMcpFailure>;
  readonly audit: (
    scope: McpInvocationScope,
    input: {
      readonly runId: string;
      readonly side1Inputs?: ReadonlyArray<string> | undefined;
      readonly side2Inputs?: ReadonlyArray<string> | undefined;
      readonly ideas?: ReadonlyArray<GoldStandardIdea> | undefined;
      readonly externalArtifacts?: ReadonlyArray<GoldStandardExternalArtifactInput> | undefined;
    },
  ) => Effect.Effect<GoldStandardAuditResult, OrchestratorMcpFailure>;
  readonly status: (
    scope: McpInvocationScope,
    input: { readonly runId: string },
  ) => Effect.Effect<GoldStandardStatusResult, OrchestratorMcpFailure>;
  readonly getForThread: (
    threadId: ThreadId,
  ) => Effect.Effect<GoldStandardThreadRunResult, GoldStandardError>;
  readonly subscribeForThread: (
    threadId: ThreadId,
  ) => Stream.Stream<GoldStandardThreadRunResult, GoldStandardError>;
}

export class GoldStandardService extends Context.Service<
  GoldStandardService,
  GoldStandardServiceShape
>()("t3/goldStandard/GoldStandardService") {}

const sha256BytesHex = Effect.fnUntraced(function* (bytes: Uint8Array) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = yield* Effect.promise(() => globalThis.crypto.subtle.digest("SHA-256", copy));
  return Hex.encode(new Uint8Array(digest));
});

function sanitizeReceiptLabel(raw: string): string {
  return raw
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 240);
}

export const makeGoldStandardService = Effect.fn("GoldStandardService.make")(function* (
  rootDir: string,
  options?: GoldStandardServiceOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runnerOption = yield* Effect.serviceOption(GoldStandardRunner.GoldStandardRunner);
  const settingsOption = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const runner = options?.runner ?? Option.getOrUndefined(runnerOption);
  const maxReceiptLagSeconds = Math.max(
    1,
    options?.maxReceiptLagSeconds ?? DEFAULT_MAX_RECEIPT_LAG_SECONDS,
  );

  const buildEnabled = yield* GoldStandardGate.isGoldStandardBuildEnabled;
  const isGoldStandardEnabled = yield* GoldStandardGate.makeGoldStandardGate(settingsOption);

  const requireGoldStandardEnabled: Effect.Effect<void, OrchestratorMcpFailure> = Effect.flatMap(
    isGoldStandardEnabled,
    (enabled) =>
      enabled
        ? Effect.void
        : Effect.fail(
            new OrchestratorMcpFailure({
              code: "capability_denied",
              message: GOLD_STANDARD_DISABLED_NOTICE,
            }),
          ),
  );

  const runs = new Map<string, GoldStandardRunState>();
  const runsByThread = new Map<ThreadId, Set<string>>();
  const threadLocks = new Map<ThreadId, Semaphore.Semaphore>();
  const indexLock = yield* Semaphore.make(1);
  let diskIndexLoaded = false;

  const changes = yield* PubSub.sliding<ThreadId>(32);
  let writeSeq = 0;

  const nowIso = Effect.map(DateTime.now, (dt) => IsoDateTime.make(DateTime.formatIso(dt)));
  const filePathFor = (runId: string) => path.join(rootDir, `${safeRunBasename(runId)}.json`);
  const receiptLogPathFor = (runId: string) =>
    path.join(rootDir, `${safeRunBasename(runId)}.receipts.jsonl`);

  const indexRunInMemory = (state: GoldStandardRunState) => {
    runs.set(state.runId, state);
    let ids = runsByThread.get(state.threadId);
    if (ids === undefined) {
      ids = new Set<string>();
      runsByThread.set(state.threadId, ids);
    }
    ids.add(state.runId);
  };

  /** Loads all persisted runs ONCE per service boot so non-Gold threads pay O(1) lookup (N10). */
  const ensureDiskIndexLoaded = indexLock.withPermits(1)(
    Effect.gen(function* () {
      if (diskIndexLoaded) return;
      const dirExists = yield* fs.exists(rootDir).pipe(Effect.orElseSucceed(() => false));
      if (!dirExists) {
        diskIndexLoaded = true;
        return;
      }
      const entries = yield* fs
        .readDirectory(rootDir)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
      for (const entry of entries) {
        if (!entry.endsWith(".json")) continue;
        const raw = yield* fs
          .readFileString(path.join(rootDir, entry))
          .pipe(Effect.orElseSucceed(() => null));
        if (raw === null) continue;
        const decodedOption = decodeRunStateJsonOption(raw);
        if (Option.isNone(decodedOption)) continue;
        indexRunInMemory(decodedOption.value);
      }
      diskIndexLoaded = true;
    }),
  );

  const withThreadLock = Effect.fnUntraced(function* <A, E, R>(
    threadId: ThreadId,
    effect: Effect.Effect<A, E, R>,
  ) {
    let sem = threadLocks.get(threadId);
    if (sem === undefined) {
      sem = yield* Semaphore.make(1);
      threadLocks.set(threadId, sem);
    }
    return yield* sem.withPermits(1)(effect);
  });

  const requireRunner = (
    action: string,
  ): Effect.Effect<GoldStandardRunner.GoldStandardRunnerShape, OrchestratorMcpFailure> =>
    runner !== undefined
      ? Effect.succeed(runner)
      : Effect.fail(
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `Action "${action}" requires T3's GoldStandardRunner; caller-supplied votes or scouts are disabled.`,
          }),
        );

  const assertScopeOwnsRun = (
    scope: McpInvocationScope,
    run: GoldStandardRunState,
  ): Effect.Effect<void, OrchestratorMcpFailure> => {
    if (scope.thread !== undefined && scope.thread.threadId !== run.threadId) {
      return Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message: `Gold Standard run "${run.runId}" belongs to thread ${run.threadId}; thread ${scope.thread.threadId} cannot read or mutate it.`,
        }),
      );
    }
    return Effect.void;
  };

  const appendReceipt = Effect.fn("GoldStandardService.appendReceipt")(function* (
    state: GoldStandardRunState,
    input: {
      readonly eventKind: GoldStandardReceipt["eventKind"];
      readonly label: string;
      readonly pathOrUri?: string | undefined;
      readonly payload: unknown;
      readonly capturedAt: IsoDateTime;
      readonly digestOverride?: string | undefined;
      readonly enforceLagOnAppend?: boolean | undefined;
    },
  ) {
    const recordedAt = yield* nowIso;
    const capturedMs = Date.parse(input.capturedAt);
    const recordedMs = Date.parse(recordedAt);
    const lagMs = recordedMs - capturedMs;
    if (
      input.enforceLagOnAppend !== false &&
      (!Number.isFinite(capturedMs) ||
        !Number.isFinite(recordedMs) ||
        lagMs < 0 ||
        lagMs > maxReceiptLagSeconds * 1000)
    ) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Receipt "${input.label}" rejected as stale or future-dated (capturedAt=${input.capturedAt}, recordedAt=${recordedAt}, maxLagSeconds=${maxReceiptLagSeconds}).`,
      });
    }

    const digest = input.digestOverride ?? canonicalJsonDigest(input.payload);
    const receiptPath = input.pathOrUri ?? receiptLogPathFor(state.runId);
    const seq = state.receipts.length + 1;
    const receipt: GoldStandardReceipt = {
      id: `rcpt:${seq}:${input.eventKind}:${digest.slice(0, 8)}`,
      eventKind: input.eventKind,
      label: sanitizeReceiptLabel(input.label) || input.eventKind,
      pathOrUri: receiptPath,
      digest,
      capturedAt: input.capturedAt,
      recordedAt,
      maxLagSeconds: maxReceiptLagSeconds,
    };
    yield* fs.makeDirectory(rootDir, { recursive: true }).pipe(
      Effect.andThen(
        fs.writeFileString(receiptLogPathFor(state.runId), `${encodeReceiptLine(receipt)}\n`, {
          flag: "a",
        }),
      ),
      Effect.mapError(
        (cause) =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `Could not append Gold Standard receipt for ${state.runId}: ${String(cause)}`,
          }),
      ),
    );
    const recorded = recordGoldStandardReceipt(state, receipt, recordedAt);
    if (!recorded.ok) {
      return yield* formatMutationError(recorded.error);
    }
    return recorded.value;
  });

  /**
   * Verifies every external artifact directly on disk (N6): must exist as a regular file,
   * uses real OS `mtime` as `capturedAt`, and computes real SHA-256 of the file's bytes.
   */
  const appendExternalArtifacts = Effect.fn("GoldStandardService.appendExternalArtifacts")(
    function* (
      state: GoldStandardRunState,
      artifacts: ReadonlyArray<GoldStandardExternalArtifactInput> | undefined,
    ) {
      let next = state;
      for (const artifact of artifacts ?? []) {
        const info = yield* fs.stat(artifact.pathOrUri).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `External artifact file does not exist or cannot be stat'd (${artifact.pathOrUri}): ${String(cause)}`,
              }),
          ),
        );
        if (info.type !== "File") {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `External artifact path is not a regular file: ${artifact.pathOrUri}`,
          });
        }
        const mtime = Option.getOrUndefined(info.mtime);
        if (mtime === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `External artifact file has no readable modification time: ${artifact.pathOrUri}`,
          });
        }
        const bytes = yield* fs.readFile(artifact.pathOrUri).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `Could not read external artifact bytes (${artifact.pathOrUri}): ${String(cause)}`,
              }),
          ),
        );
        const digest = yield* sha256BytesHex(bytes);
        const capturedAt = IsoDateTime.make(mtime.toISOString());
        next = yield* appendReceipt(next, {
          eventKind: "external",
          label: artifact.label,
          pathOrUri: artifact.pathOrUri,
          payload: { pathOrUri: artifact.pathOrUri, size: bytes.byteLength },
          capturedAt,
          digestOverride: digest,
          enforceLagOnAppend: true,
        });
      }
      return next;
    },
  );

  /** Writes atomically to disk FIRST; updates in-memory cache ONLY after rename succeeds (B17). */
  const persist = Effect.fn("GoldStandardService.persist")(function* (state: GoldStandardRunState) {
    const target = filePathFor(state.runId);
    writeSeq += 1;
    const tmp = `${target}.${writeSeq}.tmp`;
    yield* fs.makeDirectory(rootDir, { recursive: true }).pipe(
      Effect.andThen(fs.writeFileString(tmp, `${encodeRunStateJson(state)}\n`)),
      Effect.andThen(fs.rename(tmp, target)),
      Effect.mapError(
        (cause) =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `Could not persist Gold Standard run ${state.runId}: ${String(cause)}`,
          }),
      ),
    );
    indexRunInMemory(state);
    yield* PubSub.publish(changes, state.threadId).pipe(Effect.ignore);
  });

  const applyIdeas = (
    state: GoldStandardRunState,
    ideas: ReadonlyArray<GoldStandardIdea> | undefined,
    now: IsoDateTime,
  ): GoldStandardRunState => {
    let next = state;
    for (const idea of ideas ?? []) {
      next = recordGoldStandardIdea(next, idea, now);
    }
    return next;
  };

  /**
   * Refreshes pinned human user messages (and any new Scribe slices) before every step (N5),
   * reopening previously verified cells cleanly when Michael adds new words (T7).
   */
  const refreshRunSource = Effect.fn("GoldStandardService.refreshRunSource")(function* (
    activeRunner: GoldStandardRunner.GoldStandardRunnerShape,
    state: GoldStandardRunState,
    recordingRefs?: ReadonlyArray<GoldStandardRecordingRef>,
  ) {
    const refreshed = yield* activeRunner.captureSource(
      state.threadId,
      recordingRefs,
      state.source?.recordingSlices,
    );
    if (
      state.source !== null &&
      refreshed.sourceDigest === state.source.sourceDigest &&
      (recordingRefs === undefined || recordingRefs.length === 0)
    ) {
      return state;
    }
    const reopened = reopenCellsForSourceChange(state, refreshed, refreshed.capturedAt);
    return yield* appendReceipt(reopened, {
      eventKind: "source_changed",
      label: `Source updated (${refreshed.messages.length} human msgs, ${refreshed.recordingSlices.length} slices)`,
      payload: {
        previousDigest: state.source?.sourceDigest ?? null,
        nextDigest: refreshed.sourceDigest,
      },
      capturedAt: refreshed.capturedAt,
      enforceLagOnAppend: false,
    });
  });

  const verifyRouteWitnesses = Effect.fn("GoldStandardService.verifyRouteWitnesses")(function* (
    runThreadId: ThreadId,
    routes: readonly [DecisionRouteVote, DecisionRouteVote, DecisionRouteVote],
    lookupOverride?: WitnessThreadLookup,
  ) {
    const lookup = lookupOverride ?? options?.verifyWitnessThread;
    for (const route of routes) {
      if (route.witnessThreadId === runThreadId) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Route ${route.routeId} cannot self-witness using the run's own thread (${runThreadId}).`,
        });
      }
      if (route.compositeWitnessThreadId === runThreadId) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Route ${route.routeId} blind composite thread cannot be the run's own thread (${runThreadId}).`,
        });
      }
      if (lookup === undefined) continue;
      const witness = yield* lookup(route.witnessThreadId);
      if (witness === null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Witness thread not found for route ${route.routeId}: ${route.witnessThreadId}`,
        });
      }
      if (witness.model !== route.model) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Witness thread ${route.witnessThreadId} ran model "${witness.model}", not claimed "${route.model}" on route ${route.routeId}.`,
        });
      }
      if (route.compositeWitnessThreadId !== undefined) {
        const compositeWitness = yield* lookup(route.compositeWitnessThreadId);
        if (compositeWitness === null) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Blind composite witness thread not found for route ${route.routeId}: ${route.compositeWitnessThreadId}`,
          });
        }
      }
    }
  });

  const loadRunById = Effect.fn("GoldStandardService.loadRunById")(function* (
    runId: string,
  ): Effect.fn.Return<GoldStandardRunState, OrchestratorMcpFailure> {
    const cached = runs.get(runId);
    if (cached !== undefined) return cached;
    const diskPath = filePathFor(runId);
    const exists = yield* fs.exists(diskPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Gold Standard run not found: ${runId}`,
      });
    }
    const raw = yield* fs.readFileString(diskPath).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `Could not read Gold Standard run ${runId}: ${String(cause)}`,
          }),
      ),
    );
    return yield* Effect.try({
      try: () => {
        const decoded = decodeRunStateJson(raw);
        indexRunInMemory(decoded);
        return decoded;
      },
      catch: (cause) =>
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Could not decode Gold Standard run ${runId}: ${String(cause)}`,
        }),
    });
  });

  const loadAuthorizedRun = Effect.fn("GoldStandardService.loadAuthorizedRun")(function* (
    scope: McpInvocationScope,
    runId: string,
  ) {
    const run = yield* loadRunById(runId);
    yield* assertScopeOwnsRun(scope, run);
    return run;
  });

  /**
   * Surfaces any unverified run on a thread first (so a failed run can never be hidden
   * behind another runId), otherwise the most recently updated verified run.
   */
  const selectActiveRunForThread = (threadId: ThreadId): GoldStandardRunState | null => {
    const ids = runsByThread.get(threadId);
    if (ids === undefined || ids.size === 0) return null;
    let latestUnverified: GoldStandardRunState | null = null;
    let latestVerified: GoldStandardRunState | null = null;
    for (const id of ids) {
      const candidate = runs.get(id);
      if (candidate === undefined) continue;
      const isVerified = candidate.phase === "verified" && candidate.metaAudit?.passed === true;
      if (!isVerified) {
        if (latestUnverified === null || candidate.updatedAt > latestUnverified.updatedAt) {
          latestUnverified = candidate;
        }
      } else if (latestVerified === null || candidate.updatedAt > latestVerified.updatedAt) {
        latestVerified = candidate;
      }
    }
    return latestUnverified ?? latestVerified;
  };

  const getForThread: GoldStandardServiceShape["getForThread"] = Effect.fn(
    "GoldStandardService.getForThread",
  )(function* (threadId) {
    if (!(yield* isGoldStandardEnabled)) {
      return { threadId, status: "off" as const, summary: null };
    }
    yield* ensureDiskIndexLoaded;
    const active = selectActiveRunForThread(threadId);
    if (active === null) return { threadId, status: "on" as const, summary: null };
    const summary = summarizeGoldStandardRun(active);
    // T7: If Michael sent a newer human message after verification, immediately mark unverified!
    if (summary.verified && runner !== undefined) {
      const liveSource = yield* runner
        .captureSource(threadId, undefined, active.source?.recordingSlices)
        .pipe(Effect.orElseSucceed(() => null));
      if (
        liveSource !== null &&
        active.source !== null &&
        liveSource.sourceDigest !== active.source.sourceDigest
      ) {
        return {
          threadId,
          status: "on" as const,
          summary: {
            ...summary,
            phase: "executing",
            verified: false,
            violations: [
              "New user message arrived after verification; re-verification required.",
              ...summary.violations,
            ],
          },
        };
      }
    }
    return { threadId, status: "on" as const, summary };
  });

  const subscribeForThread: GoldStandardServiceShape["subscribeForThread"] = (threadId) => {
    if (!buildEnabled) {
      return Stream.make({ threadId, status: "off" as const, summary: null });
    }
    return Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        const runUpdates = Stream.fromSubscription(subscription).pipe(
          Stream.filter((changedThreadId) => changedThreadId === threadId),
          Stream.as(undefined),
        );
        const settingUpdates = Option.isSome(settingsOption)
          ? settingsOption.value.streamChanges.pipe(Stream.as(undefined))
          : Stream.empty;
        return Stream.concat(
          Stream.fromEffect(getForThread(threadId)),
          Stream.merge(runUpdates, settingUpdates).pipe(
            Stream.mapEffect(() => getForThread(threadId)),
          ),
        ).pipe(
          Stream.changesWith(
            (left, right) =>
              left.status === right.status &&
              left.summary?.runId === right.summary?.runId &&
              left.summary?.phase === right.summary?.phase &&
              left.summary?.verified === right.summary?.verified &&
              left.summary?.updatedAt === right.summary?.updatedAt,
          ),
        );
      }),
    );
  };

  return GoldStandardService.of({
    init: Effect.fn("GoldStandardService.init")(function* (scope, input) {
      yield* requireGoldStandardEnabled;
      if (
        scope.thread !== undefined &&
        input.threadId !== undefined &&
        input.threadId !== scope.thread.threadId
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: `Thread ${scope.thread.threadId} cannot initialize a Gold Standard run for another thread (${input.threadId}).`,
        });
      }
      const threadId = scope.thread?.threadId ?? input.threadId;
      if (threadId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: 'Action "init" requires "threadId" when called outside a thread.',
        });
      }

      return yield* withThreadLock(
        threadId,
        Effect.gen(function* () {
          yield* ensureDiskIndexLoaded;
          const runId = input.runId ?? `gs:${threadId}`;
          const existingOnDisk = yield* fs
            .exists(filePathFor(runId))
            .pipe(Effect.orElseSucceed(() => false));
          if (runs.has(runId) || existingOnDisk) {
            const prior = yield* loadRunById(runId);
            yield* assertScopeOwnsRun(scope, prior);
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `Gold Standard run "${runId}" already exists and is append-only (reset is disabled).`,
            });
          }

          const activeOnThread = selectActiveRunForThread(threadId);
          if (
            activeOnThread !== null &&
            !(activeOnThread.phase === "verified" && activeOnThread.metaAudit?.passed === true)
          ) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `Thread ${threadId} already has an unverified Gold Standard run ("${activeOnThread.runId}", phase=${activeOnThread.phase}). Resolve and verify it before starting another run.`,
            });
          }

          const stepStartedAt = yield* nowIso;
          const source =
            runner !== undefined
              ? yield* runner.captureSource(threadId, input.recordingRefs)
              : null;

          const now = yield* nowIso;
          let run = createGoldStandardRun({
            runId,
            threadId,
            rootClaim: input.rootClaim,
            rootSummary: input.rootSummary,
            maxDepth: input.maxDepth,
            source,
            ideas: input.ideas,
            now,
          });
          run = yield* appendReceipt(run, {
            eventKind: "init",
            label: `Initialized run ${runId}`,
            payload: {
              runId,
              threadId,
              rootClaim: input.rootClaim,
              sourceDigest: source?.sourceDigest,
            },
            capturedAt: stepStartedAt,
            enforceLagOnAppend: false,
          });
          yield* persist(run);
          return {
            run,
            summary: summarizeGoldStandardRun(run),
            roster: GOLD_STANDARD_TIER_LADDER,
          };
        }),
      );
    }),

    understand: Effect.fn("GoldStandardService.understand")(function* (scope, input) {
      yield* requireGoldStandardEnabled;
      const initial = yield* loadAuthorizedRun(scope, input.runId);
      return yield* withThreadLock(
        initial.threadId,
        Effect.gen(function* () {
          const activeRunner = yield* requireRunner("understand");
          const stepStartedAt = yield* nowIso;
          const existing = yield* loadAuthorizedRun(scope, input.runId);
          const refreshed = yield* refreshRunSource(activeRunner, existing, input.recordingRefs);
          const scoutReports = yield* activeRunner.runFastScouts(scope, refreshed);
          const now = yield* nowIso;
          const recorded = recordUnderstandingReading(refreshed, {
            scoutReports,
            summary: input.summary,
            now,
          });
          if (!recorded.ok) {
            return yield* formatMutationError(recorded.error);
          }
          let run = applyIdeas(recorded.value.state, input.ideas, now);
          run = yield* appendReceipt(run, {
            eventKind: "understand",
            label: `Understanding reading #${recorded.value.reading.readingIndex} (${scoutReports.length} scouts, ${recorded.value.reading.elapsedMs}ms)`,
            payload: recorded.value.reading,
            capturedAt: stepStartedAt,
            enforceLagOnAppend: false,
          });
          yield* persist(run);
          return {
            run,
            reading: recorded.value.reading,
            summary: summarizeGoldStandardRun(run),
            roster: GOLD_STANDARD_TIER_LADDER,
          };
        }),
      );
    }),

    evaluate: Effect.fn("GoldStandardService.evaluate")(function* (scope, input) {
      yield* requireGoldStandardEnabled;
      const initial = yield* loadAuthorizedRun(scope, input.runId);
      return yield* withThreadLock(
        initial.threadId,
        Effect.gen(function* () {
          const activeRunner = yield* requireRunner("evaluate");
          const stepStartedAt = yield* nowIso;
          const existing = yield* loadAuthorizedRun(scope, input.runId);
          // Refresh source FIRST so newly arrived user messages unlock stale verified cells (T7).
          const refreshed = yield* refreshRunSource(activeRunner, existing);
          const cell = refreshed.cells[input.cellId];
          if (cell === undefined) {
            return yield* formatMutationError({ _tag: "CellNotFound", cellId: input.cellId });
          }
          const trimmedSummary = input.summary.trim();
          if (trimmedSummary.length === 0) {
            return yield* formatMutationError({ _tag: "EmptySummary", cellId: input.cellId });
          }
          if (cell.status === "verified") {
            return yield* formatMutationError({
              _tag: "CellAlreadyVerified",
              cellId: input.cellId,
            });
          }
          if (cell.childrenIds.length > 0) {
            return yield* formatMutationError({ _tag: "CellHasChildren", cellId: input.cellId });
          }
          if (cell.status === "mitosis") {
            return yield* formatMutationError({
              _tag: "CellRequiresDecomposition",
              cellId: input.cellId,
            });
          }

          // Validate real external files on disk BEFORE sealing or spawning judges (N6).
          const withArtifacts = yield* appendExternalArtifacts(refreshed, input.externalArtifacts);

          const candidateSha256 = canonicalJsonDigest({
            cellId: input.cellId,
            summary: trimmedSummary,
            evidencePaths: input.evidencePaths ?? [],
          });
          const sealed = yield* appendReceipt(withArtifacts, {
            eventKind: "seal",
            label: `Sealed candidate for ${input.cellId}`,
            payload: { cellId: input.cellId, candidateSha256 },
            capturedAt: stepStartedAt,
            enforceLagOnAppend: false,
          });
          // T4c: Persist the seal BEFORE running judges so an aborted call leaves a record.
          yield* persist(sealed);

          const routes = yield* activeRunner.runTriRouteJudges(
            scope,
            sealed,
            cell,
            trimmedSummary,
            input.evidencePaths ?? [],
            candidateSha256,
          );
          yield* verifyRouteWitnesses(sealed.threadId, routes, input.verifyWitnessThread);
          const now = yield* nowIso;
          const prepared = applyIdeas(sealed, input.ideas, now);
          const result = evaluateGoldStandardCell(prepared, {
            cellId: input.cellId,
            summary: trimmedSummary,
            decisionInput: {
              predicateA: prepared.predicateA,
              predicateB: prepared.predicateB,
              compositePredicate: prepared.compositePredicate,
              routes,
            },
            evidencePaths: input.evidencePaths,
            now,
          });
          if (!result.ok) {
            return yield* formatMutationError(result.error);
          }
          const withReceipt = yield* appendReceipt(result.value.state, {
            eventKind: "evaluate",
            label: `Evaluated ${input.cellId}: ${result.value.verdict._tag}`,
            payload: { cellId: input.cellId, verdict: result.value.verdict, candidateSha256 },
            capturedAt: stepStartedAt,
            enforceLagOnAppend: false,
          });
          yield* persist(withReceipt);
          return {
            run: withReceipt,
            verdict: result.value.verdict,
            summary: summarizeGoldStandardRun(withReceipt),
          };
        }),
      );
    }),

    decompose: Effect.fn("GoldStandardService.decompose")(function* (scope, input) {
      yield* requireGoldStandardEnabled;
      const initial = yield* loadAuthorizedRun(scope, input.runId);
      return yield* withThreadLock(
        initial.threadId,
        Effect.gen(function* () {
          const stepStartedAt = yield* nowIso;
          const existing = yield* loadAuthorizedRun(scope, input.runId);
          const refreshed =
            runner !== undefined ? yield* refreshRunSource(runner, existing) : existing;
          const now = yield* nowIso;
          const result = decomposeGoldStandardCell(refreshed, {
            cellId: input.cellId,
            children: input.children,
            now,
          });
          if (!result.ok) {
            return yield* formatMutationError(result.error);
          }
          const withReceipt = yield* appendReceipt(result.value.state, {
            eventKind: "decompose",
            label: `Decomposed ${input.cellId} into ${result.value.childIds.length} children`,
            payload: { cellId: input.cellId, childIds: result.value.childIds },
            capturedAt: stepStartedAt,
            enforceLagOnAppend: false,
          });
          yield* persist(withReceipt);
          return {
            run: withReceipt,
            childIds: result.value.childIds,
            summary: summarizeGoldStandardRun(withReceipt),
          };
        }),
      );
    }),

    recompose: Effect.fn("GoldStandardService.recompose")(function* (scope, input) {
      yield* requireGoldStandardEnabled;
      const initial = yield* loadAuthorizedRun(scope, input.runId);
      return yield* withThreadLock(
        initial.threadId,
        Effect.gen(function* () {
          const activeRunner = yield* requireRunner("recompose");
          const stepStartedAt = yield* nowIso;
          const existing = yield* loadAuthorizedRun(scope, input.runId);
          const refreshed = yield* refreshRunSource(activeRunner, existing);
          const parent = refreshed.cells[input.cellId];
          if (parent === undefined) {
            return yield* formatMutationError({ _tag: "CellNotFound", cellId: input.cellId });
          }
          const trimmedSummary = input.synthesizedSummary.trim();
          if (trimmedSummary.length === 0) {
            return yield* formatMutationError({ _tag: "EmptySummary", cellId: input.cellId });
          }
          if (parent.status === "verified") {
            return yield* formatMutationError({
              _tag: "CellAlreadyVerified",
              cellId: input.cellId,
            });
          }
          if (parent.childrenIds.length === 0) {
            return yield* formatMutationError({
              _tag: "NoChildrenToRecompose",
              cellId: input.cellId,
            });
          }
          const unverifiedChildren = parent.childrenIds.filter(
            (childId) => refreshed.cells[childId]?.status !== "verified",
          );
          if (unverifiedChildren.length > 0) {
            return yield* formatMutationError({
              _tag: "ChildrenNotVerified",
              cellId: input.cellId,
              unverifiedChildren,
            });
          }
          const childrenDigest = computeChildrenDigest(refreshed, parent);
          if (
            parent.status === "mitosis" &&
            parent.lastRecomposeChildrenDigest !== undefined &&
            parent.lastRecomposeChildrenDigest === childrenDigest
          ) {
            return yield* formatMutationError({
              _tag: "RecomposeRequiresDecomposition",
              cellId: input.cellId,
            });
          }

          const candidateSha256 = canonicalJsonDigest({
            cellId: input.cellId,
            synthesizedSummary: trimmedSummary,
            evidencePaths: input.evidencePaths ?? [],
          });
          if (
            parent.history.some(
              (attempt) =>
                attempt.verdict._tag === "MitosisRequired" &&
                (attempt.candidateSha256 === candidateSha256 ||
                  attempt.summary.trim() === trimmedSummary),
            )
          ) {
            return yield* formatMutationError({
              _tag: "DuplicateCandidateSummary",
              cellId: input.cellId,
            });
          }

          const withArtifacts = yield* appendExternalArtifacts(refreshed, input.externalArtifacts);

          const sealed = yield* appendReceipt(withArtifacts, {
            eventKind: "seal",
            label: `Sealed recomposition for ${input.cellId}`,
            payload: { cellId: input.cellId, candidateSha256 },
            capturedAt: stepStartedAt,
            enforceLagOnAppend: false,
          });
          yield* persist(sealed);

          const routes = yield* activeRunner.runTriRouteJudges(
            scope,
            sealed,
            parent,
            trimmedSummary,
            input.evidencePaths ?? [],
            candidateSha256,
          );
          yield* verifyRouteWitnesses(sealed.threadId, routes, input.verifyWitnessThread);
          const now = yield* nowIso;
          const prepared = applyIdeas(sealed, input.ideas, now);
          const result = recomposeGoldStandardCell(prepared, {
            cellId: input.cellId,
            synthesizedSummary: trimmedSummary,
            decisionInput: {
              predicateA: prepared.predicateA,
              predicateB: prepared.predicateB,
              compositePredicate: prepared.compositePredicate,
              routes,
            },
            evidencePaths: input.evidencePaths,
            now,
          });
          if (!result.ok) {
            return yield* formatMutationError(result.error);
          }
          const withReceipt = yield* appendReceipt(result.value.state, {
            eventKind: "recompose",
            label: `Recomposed ${input.cellId}: ${result.value.verdict._tag}`,
            payload: { cellId: input.cellId, verdict: result.value.verdict, candidateSha256 },
            capturedAt: stepStartedAt,
            enforceLagOnAppend: false,
          });
          yield* persist(withReceipt);
          return {
            run: withReceipt,
            verdict: result.value.verdict,
            summary: summarizeGoldStandardRun(withReceipt),
          };
        }),
      );
    }),

    audit: Effect.fn("GoldStandardService.audit")(function* (scope, input) {
      yield* requireGoldStandardEnabled;
      const initial = yield* loadAuthorizedRun(scope, input.runId);
      return yield* withThreadLock(
        initial.threadId,
        Effect.gen(function* () {
          const activeRunner = yield* requireRunner("audit");
          const stepStartedAt = yield* nowIso;
          const existing = yield* loadAuthorizedRun(scope, input.runId);
          const refreshed = yield* refreshRunSource(activeRunner, existing);
          const withArtifacts = yield* appendExternalArtifacts(refreshed, input.externalArtifacts);
          const now = yield* nowIso;
          const prepared = applyIdeas(withArtifacts, input.ideas, now);

          // T4a: Refuse re-rolling meta-audit on the exact same run state after a prior failure!
          const targetDigest = computeAuditTargetDigest(prepared);
          if (
            prepared.lastFailedAuditTargetDigest !== null &&
            prepared.lastFailedAuditTargetDigest === targetDigest
          ) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message:
                "Meta-audit already rejected this exact run state; address the violations and update/re-verify cells before auditing again.",
            });
          }

          const side1Inputs = input.side1Inputs ?? [];
          const side2Inputs = input.side2Inputs ?? [];

          const runnerAudit = yield* activeRunner.auditChildThreadsAndMetaJudge(
            scope,
            prepared,
            side1Inputs,
            side2Inputs,
          );

          const hasRealChildVerification =
            runnerAudit.childChecks.length > 0 &&
            runnerAudit.childChecks.every(
              (check) => check.isolated && check.forbiddenHits.length === 0,
            );

          const isolation = verifyAuditIsolation({
            side1Inputs,
            side2Inputs,
            side1Tiers: runnerAudit.side1Tiers,
            side2Tiers: runnerAudit.side2Tiers,
            side1Models: runnerAudit.side1Models,
            side2Models: runnerAudit.side2Models,
            childSide1Paths: runnerAudit.childSide1Paths,
            childSide2Paths: runnerAudit.childSide2Paths,
            childChecks: runnerAudit.childChecks,
            verifiedFromChildThreads: hasRealChildVerification,
          });

          const outcome = runAuditOfAuditing(prepared, {
            isolation,
            canary: deriveCanaryFromRun(prepared) ?? undefined,
            metaAuditor: runnerAudit.metaAuditor,
            maxAllowedLagSeconds: maxReceiptLagSeconds,
            now,
          });
          const withReceipt = yield* appendReceipt(outcome.state, {
            eventKind: "audit",
            label: `Meta-audit ${outcome.report.passed ? "PASSED" : "FAILED"} (${outcome.report.violations.length} violations)`,
            payload: outcome.report,
            capturedAt: stepStartedAt,
            enforceLagOnAppend: false,
          });
          const finalized = {
            ...withReceipt,
            metaAudit: outcome.report,
            metaAuditHistory: outcome.state.metaAuditHistory,
            lastFailedAuditTargetDigest: outcome.state.lastFailedAuditTargetDigest,
          };
          yield* persist(finalized);
          return {
            run: finalized,
            report: outcome.report,
            summary: summarizeGoldStandardRun(finalized),
          };
        }),
      );
    }),

    status: Effect.fn("GoldStandardService.status")(function* (scope, input) {
      yield* requireGoldStandardEnabled;
      const run = yield* loadAuthorizedRun(scope, input.runId);
      return { run, summary: summarizeGoldStandardRun(run), roster: GOLD_STANDARD_TIER_LADDER };
    }),

    getForThread,
    subscribeForThread,
  });
});

export const layerForDirectory = (rootDir: string, options?: GoldStandardServiceOptions) =>
  Layer.effect(GoldStandardService, makeGoldStandardService(rootDir, options));

export const layer = Layer.effect(
  GoldStandardService,
  Effect.gen(function* () {
    const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    const path = yield* Path.Path;
    const baseDir = Option.match(config, {
      // Never fall back to live ~/.t3-custom when ServerConfig is absent (B17).
      onNone: () => path.join("/tmp", "t3code-gold-standard-ephemeral"),
      onSome: (resolved) => path.join(resolved.stateDir, "gold-standard"),
    });
    return yield* makeGoldStandardService(baseDir);
  }),
);
