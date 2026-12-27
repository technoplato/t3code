import { IsoDateTime, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import {
  GoldStandardError,
  GoldStandardReceipt,
  GoldStandardRunState,
  type CanaryCheck,
  type DecisionRouteVote,
  type GoldStandardIdea,
  type GoldStandardRecordingSlice,
  type GoldStandardRunSummary,
  type GoldStandardThreadRunResult,
  type GoldStandardTier,
  type MetaAuditReport,
  type ScoutReport,
  type TriRouteDecisionVerdict,
  type UnderstandingReading,
} from "@t3tools/contracts/goldStandard";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  createGoldStandardRun,
  decomposeGoldStandardCell,
  evaluateGoldStandardCell,
  GOLD_STANDARD_TIER_LADDER,
  recomposeGoldStandardCell,
  recordGoldStandardIdea,
  recordGoldStandardReceipt,
  recordUnderstandingReading,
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
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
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
}

export interface GoldStandardServiceShape {
  readonly init: (
    scope: McpInvocationScope,
    input: {
      readonly runId?: string | undefined;
      readonly threadId?: ThreadId | undefined;
      readonly rootClaim: string;
      readonly rootSummary?: string | undefined;
      readonly predicateA?: string | undefined;
      readonly predicateB?: string | undefined;
      readonly compositePredicate?: string | undefined;
      readonly maxDepth?: number | null | undefined;
      readonly recordingSlices?: ReadonlyArray<GoldStandardRecordingSlice> | undefined;
      readonly ideas?: ReadonlyArray<GoldStandardIdea> | undefined;
      readonly reset?: boolean | undefined;
    },
  ) => Effect.Effect<GoldStandardStatusResult, OrchestratorMcpFailure>;
  readonly understand: (
    scope: McpInvocationScope,
    input: {
      readonly runId: string;
      readonly scoutReports?: ReadonlyArray<ScoutReport> | undefined;
      readonly summary?: string | undefined;
      readonly ideas?: ReadonlyArray<GoldStandardIdea> | undefined;
    },
  ) => Effect.Effect<GoldStandardUnderstandResult, OrchestratorMcpFailure>;
  readonly evaluate: (
    scope: McpInvocationScope,
    input: {
      readonly runId: string;
      readonly cellId: string;
      readonly summary: string;
      readonly routes?:
        | readonly [DecisionRouteVote, DecisionRouteVote, DecisionRouteVote]
        | undefined;
      readonly evidencePaths?: ReadonlyArray<string> | undefined;
      readonly ideas?: ReadonlyArray<GoldStandardIdea> | undefined;
      readonly receipts?: ReadonlyArray<GoldStandardReceipt> | undefined;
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
      readonly routes?:
        | readonly [DecisionRouteVote, DecisionRouteVote, DecisionRouteVote]
        | undefined;
      readonly evidencePaths?: ReadonlyArray<string> | undefined;
      readonly ideas?: ReadonlyArray<GoldStandardIdea> | undefined;
      readonly receipts?: ReadonlyArray<GoldStandardReceipt> | undefined;
      readonly verifyWitnessThread?: WitnessThreadLookup | undefined;
    },
  ) => Effect.Effect<GoldStandardEvaluateResult, OrchestratorMcpFailure>;
  readonly audit: (
    scope: McpInvocationScope,
    input: {
      readonly runId: string;
      readonly side1Inputs?: ReadonlyArray<string> | undefined;
      readonly side2Inputs?: ReadonlyArray<string> | undefined;
      readonly side1Tiers?: ReadonlyArray<GoldStandardTier> | undefined;
      readonly side2Tiers?: ReadonlyArray<GoldStandardTier> | undefined;
      readonly canary?: CanaryCheck | undefined;
      readonly ideas?: ReadonlyArray<GoldStandardIdea> | undefined;
      readonly receipts?: ReadonlyArray<GoldStandardReceipt> | undefined;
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

export const makeGoldStandardService = Effect.fn("GoldStandardService.make")(function* (
  rootDir: string,
  options?: GoldStandardServiceOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runnerOption = yield* Effect.serviceOption(GoldStandardRunner.GoldStandardRunner);
  const runner = options?.runner ?? Option.getOrUndefined(runnerOption);

  const runs = new Map<string, GoldStandardRunState>();
  const latestRunByThread = new Map<ThreadId, string>();
  const changes = yield* PubSub.sliding<ThreadId>(32);
  let writeSeq = 0;

  const nowIso = Effect.map(DateTime.now, (dt) => IsoDateTime.make(DateTime.formatIso(dt)));
  const filePathFor = (runId: string) => path.join(rootDir, `${safeRunBasename(runId)}.json`);
  const receiptLogPathFor = (runId: string) =>
    path.join(rootDir, `${safeRunBasename(runId)}.receipts.jsonl`);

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
      readonly payload: unknown;
      readonly capturedAt?: IsoDateTime | undefined;
      readonly maxLagSeconds?: number | undefined;
    },
  ) {
    const recordedAt = yield* nowIso;
    const digest = canonicalJsonDigest(input.payload);
    const receiptPath = receiptLogPathFor(state.runId);
    const receipt: GoldStandardReceipt = {
      id: `rcpt:${state.receipts.length + 1}:${input.eventKind}:${digest.slice(0, 8)}`,
      eventKind: input.eventKind,
      label: input.label,
      pathOrUri: receiptPath,
      digest,
      capturedAt: input.capturedAt ?? recordedAt,
      recordedAt,
      maxLagSeconds: input.maxLagSeconds ?? 300,
    };
    yield* fs.makeDirectory(rootDir, { recursive: true }).pipe(
      Effect.andThen(
        fs.writeFileString(receiptPath, `${encodeReceiptLine(receipt)}\n`, { flag: "a" }),
      ),
      Effect.mapError(
        (cause) =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `Could not append Gold Standard receipt for ${state.runId}: ${String(cause)}`,
          }),
      ),
    );
    return recordGoldStandardReceipt(state, receipt, recordedAt);
  });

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
    runs.set(state.runId, state);
    latestRunByThread.set(state.threadId, state.runId);
    yield* PubSub.publish(changes, state.threadId).pipe(Effect.ignore);
  });

  const applyIdeasAndReceipts = (
    state: GoldStandardRunState,
    ideas: ReadonlyArray<GoldStandardIdea> | undefined,
    receipts: ReadonlyArray<GoldStandardReceipt> | undefined,
    now: IsoDateTime,
  ): GoldStandardRunState => {
    let next = state;
    for (const idea of ideas ?? []) {
      next = recordGoldStandardIdea(next, idea, now);
    }
    for (const receipt of receipts ?? []) {
      next = recordGoldStandardReceipt(next, receipt, now);
    }
    return next;
  };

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
        runs.set(decoded.runId, decoded);
        latestRunByThread.set(decoded.threadId, decoded.runId);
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

  const getForThread: GoldStandardServiceShape["getForThread"] = Effect.fn(
    "GoldStandardService.getForThread",
  )(function* (threadId) {
    const cachedRunId = latestRunByThread.get(threadId);
    if (cachedRunId !== undefined) {
      const cached = runs.get(cachedRunId);
      if (cached !== undefined) {
        return { threadId, summary: summarizeGoldStandardRun(cached) };
      }
    }
    const defaultRunId = `gs:${threadId}`;
    const defaultPath = filePathFor(defaultRunId);
    const exists = yield* fs.exists(defaultPath).pipe(Effect.orElseSucceed(() => false));
    if (exists) {
      const loaded = yield* loadRunById(defaultRunId).pipe(
        Effect.mapError((cause) => new GoldStandardError({ message: cause.message })),
      );
      return { threadId, summary: summarizeGoldStandardRun(loaded) };
    }
    // Scan persisted run files once if this thread used a custom runId.
    const dirExists = yield* fs.exists(rootDir).pipe(Effect.orElseSucceed(() => false));
    if (!dirExists) return { threadId, summary: null };
    const entries = yield* fs
      .readDirectory(rootDir)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
    let latest: GoldStandardRunState | null = null;
    for (const entry of entries) {
      if (!entry.endsWith(".json")) continue;
      const raw = yield* fs
        .readFileString(path.join(rootDir, entry))
        .pipe(Effect.orElseSucceed(() => null));
      if (raw === null) continue;
      const decodedOption = decodeRunStateJsonOption(raw);
      if (Option.isNone(decodedOption)) continue;
      const decoded = decodedOption.value;
      runs.set(decoded.runId, decoded);
      if (decoded.threadId === threadId) {
        if (latest === null || decoded.updatedAt > latest.updatedAt) {
          latest = decoded;
        }
      }
    }
    if (latest !== null) {
      latestRunByThread.set(threadId, latest.runId);
    }
    return { threadId, summary: latest ? summarizeGoldStandardRun(latest) : null };
  });

  const subscribeForThread: GoldStandardServiceShape["subscribeForThread"] = (threadId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(getForThread(threadId)),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((changedThreadId) => changedThreadId === threadId),
            Stream.mapEffect(() => getForThread(threadId)),
          ),
        );
      }),
    );

  return GoldStandardService.of({
    init: Effect.fn("GoldStandardService.init")(function* (scope, input) {
      const now = yield* nowIso;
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
      const runId = input.runId ?? `gs:${threadId}`;
      const existingOnDisk = yield* fs
        .exists(filePathFor(runId))
        .pipe(Effect.orElseSucceed(() => false));
      if (runs.has(runId) || existingOnDisk) {
        const prior = yield* loadRunById(runId);
        yield* assertScopeOwnsRun(scope, prior);
        if (input.reset !== true) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Gold Standard run already exists: ${runId}. Pass reset: true to overwrite or choose a distinct runId.`,
          });
        }
      }

      const source =
        runner !== undefined
          ? yield* runner.captureSource(threadId, input.recordingSlices)
          : input.recordingSlices !== undefined && input.recordingSlices.length > 0
            ? {
                threadId,
                messages: [],
                recordingSlices: [...input.recordingSlices],
                sourceDigest: canonicalJsonDigest({ threadId, slices: input.recordingSlices }),
                capturedAt: now,
              }
            : null;

      let run = createGoldStandardRun({
        runId,
        threadId,
        rootClaim: input.rootClaim,
        rootSummary: input.rootSummary,
        predicateA: input.predicateA,
        predicateB: input.predicateB,
        compositePredicate: input.compositePredicate,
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
      });
      yield* persist(run);
      return { run, summary: summarizeGoldStandardRun(run), roster: GOLD_STANDARD_TIER_LADDER };
    }),

    understand: Effect.fn("GoldStandardService.understand")(function* (scope, input) {
      const existing = yield* loadAuthorizedRun(scope, input.runId);
      const now = yield* nowIso;
      const scoutReports =
        input.scoutReports !== undefined
          ? input.scoutReports
          : runner !== undefined
            ? yield* runner.runFastScouts(scope, existing)
            : [];
      const recorded = recordUnderstandingReading(existing, {
        scoutReports,
        summary: input.summary,
        now,
      });
      if (!recorded.ok) {
        return yield* formatMutationError(recorded.error);
      }
      let run = applyIdeasAndReceipts(recorded.value.state, input.ideas, undefined, now);
      run = yield* appendReceipt(run, {
        eventKind: "understand",
        label: `Understanding reading #${recorded.value.reading.readingIndex} (${scoutReports.length} scouts, ${recorded.value.reading.elapsedMs}ms)`,
        payload: recorded.value.reading,
      });
      yield* persist(run);
      return {
        run,
        reading: recorded.value.reading,
        summary: summarizeGoldStandardRun(run),
        roster: GOLD_STANDARD_TIER_LADDER,
      };
    }),

    evaluate: Effect.fn("GoldStandardService.evaluate")(function* (scope, input) {
      const existing = yield* loadAuthorizedRun(scope, input.runId);
      const cell = existing.cells[input.cellId];
      if (cell === undefined) {
        return yield* formatMutationError({ _tag: "CellNotFound", cellId: input.cellId });
      }
      const trimmedSummary = input.summary.trim();
      if (trimmedSummary.length === 0) {
        return yield* formatMutationError({ _tag: "EmptySummary", cellId: input.cellId });
      }
      const candidateSha256 = canonicalJsonDigest({
        cellId: input.cellId,
        summary: trimmedSummary,
        evidencePaths: input.evidencePaths ?? [],
      });
      const sealed = yield* appendReceipt(existing, {
        eventKind: "seal",
        label: `Sealed candidate for ${input.cellId}`,
        payload: { cellId: input.cellId, candidateSha256 },
      });
      const routes =
        input.routes !== undefined
          ? input.routes
          : runner !== undefined
            ? yield* runner.runTriRouteJudges(
                scope,
                sealed,
                cell,
                trimmedSummary,
                input.evidencePaths ?? [],
                candidateSha256,
              )
            : yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: 'Action "evaluate" requires T3 runner or witnessed "routes".',
              });
      yield* verifyRouteWitnesses(sealed.threadId, routes, input.verifyWitnessThread);
      const now = yield* nowIso;
      const prepared = applyIdeasAndReceipts(sealed, input.ideas, input.receipts, now);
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
      });
      yield* persist(withReceipt);
      return {
        run: withReceipt,
        verdict: result.value.verdict,
        summary: summarizeGoldStandardRun(withReceipt),
      };
    }),

    decompose: Effect.fn("GoldStandardService.decompose")(function* (scope, input) {
      const existing = yield* loadAuthorizedRun(scope, input.runId);
      const now = yield* nowIso;
      const result = decomposeGoldStandardCell(existing, {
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
      });
      yield* persist(withReceipt);
      return {
        run: withReceipt,
        childIds: result.value.childIds,
        summary: summarizeGoldStandardRun(withReceipt),
      };
    }),

    recompose: Effect.fn("GoldStandardService.recompose")(function* (scope, input) {
      const existing = yield* loadAuthorizedRun(scope, input.runId);
      const parent = existing.cells[input.cellId];
      if (parent === undefined) {
        return yield* formatMutationError({ _tag: "CellNotFound", cellId: input.cellId });
      }
      const trimmedSummary = input.synthesizedSummary.trim();
      if (trimmedSummary.length === 0) {
        return yield* formatMutationError({ _tag: "EmptySummary", cellId: input.cellId });
      }
      const candidateSha256 = canonicalJsonDigest({
        cellId: input.cellId,
        synthesizedSummary: trimmedSummary,
        evidencePaths: input.evidencePaths ?? [],
      });
      const sealed = yield* appendReceipt(existing, {
        eventKind: "seal",
        label: `Sealed recomposition for ${input.cellId}`,
        payload: { cellId: input.cellId, candidateSha256 },
      });
      const routes =
        input.routes !== undefined
          ? input.routes
          : runner !== undefined
            ? yield* runner.runTriRouteJudges(
                scope,
                sealed,
                parent,
                trimmedSummary,
                input.evidencePaths ?? [],
                candidateSha256,
              )
            : yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: 'Action "recompose" requires T3 runner or witnessed "routes".',
              });
      yield* verifyRouteWitnesses(sealed.threadId, routes, input.verifyWitnessThread);
      const now = yield* nowIso;
      const prepared = applyIdeasAndReceipts(sealed, input.ideas, input.receipts, now);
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
      });
      yield* persist(withReceipt);
      return {
        run: withReceipt,
        verdict: result.value.verdict,
        summary: summarizeGoldStandardRun(withReceipt),
      };
    }),

    audit: Effect.fn("GoldStandardService.audit")(function* (scope, input) {
      const existing = yield* loadAuthorizedRun(scope, input.runId);
      const now = yield* nowIso;
      const prepared = applyIdeasAndReceipts(existing, input.ideas, input.receipts, now);

      const side1Inputs = input.side1Inputs ?? [];
      const side2Inputs = input.side2Inputs ?? [];

      const runnerAudit =
        runner !== undefined
          ? yield* runner.auditChildThreadsAndMetaJudge(scope, prepared, side1Inputs, side2Inputs)
          : null;

      // Never auto-fill fabricated model tiers (B9): use runner-observed child-thread tiers or explicit input only.
      const isolation =
        side1Inputs.length > 0 || side2Inputs.length > 0 || runnerAudit !== null
          ? verifyAuditIsolation({
              side1Inputs,
              side2Inputs,
              side1Tiers: runnerAudit?.side1Tiers ?? input.side1Tiers ?? [],
              side2Tiers: runnerAudit?.side2Tiers ?? input.side2Tiers ?? [],
              childChecks: runnerAudit?.childChecks,
              verifiedFromChildThreads: runnerAudit !== null,
            })
          : undefined;

      const outcome = runAuditOfAuditing(prepared, {
        isolation,
        canary: input.canary,
        metaAuditor: runnerAudit?.metaAuditor,
        now,
      });
      const withReceipt = yield* appendReceipt(outcome.state, {
        eventKind: "audit",
        label: `Meta-audit ${outcome.report.passed ? "PASSED" : "FAILED"} (${outcome.report.violations.length} violations)`,
        payload: outcome.report,
      });
      // Recording the audit's own receipt preserves the metaAudit report it documents.
      const finalized = { ...withReceipt, metaAudit: outcome.report };
      yield* persist(finalized);
      return {
        run: finalized,
        report: outcome.report,
        summary: summarizeGoldStandardRun(finalized),
      };
    }),

    status: Effect.fn("GoldStandardService.status")(function* (scope, input) {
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
