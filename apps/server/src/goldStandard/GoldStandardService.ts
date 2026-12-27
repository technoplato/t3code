// oxlint-disable effecttsgo/node-builtin-import -- Persists Gold Standard reaction receipts as local JSON files under the server state directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { IsoDateTime, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  GoldStandardRunState,
  type CanaryCheck,
  type ChemicalElement,
  type DecisionRouteVote,
  type GoldStandardIdea,
  type GoldStandardReceipt,
  type MetaAuditReport,
  type TriRouteDecisionVerdict,
} from "@t3tools/contracts/goldStandard";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  createGoldStandardRun,
  decomposeGoldStandardCell,
  evaluateGoldStandardCell,
  GOLD_STANDARD_CHEMICAL_ROSTER,
  recomposeGoldStandardCell,
  recordGoldStandardIdea,
  recordGoldStandardReceipt,
  recordUnderstandingConsensus,
  runAuditOfAuditing,
  verifyAuditIsolation,
  type ChemicalRoleSpec,
  type GoldStandardMutationError,
} from "@t3tools/shared/goldStandard";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";

const decodeRunStateJson = Schema.decodeUnknownSync(Schema.fromJsonString(GoldStandardRunState));
const encodeRunStateJson = Schema.encodeSync(fromJsonStringPretty(GoldStandardRunState));

function safeRunFilename(runId: string): string {
  return `${runId.replace(/[^a-zA-Z0-9._-]/g, "_")}.json`;
}

function formatMutationError(error: GoldStandardMutationError): OrchestratorMcpFailure {
  switch (error._tag) {
    case "CellNotFound":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Gold Standard cell not found: ${error.cellId}`,
      });
    case "CellAlreadyVerified":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Cell ${error.cellId} is already verified and cannot be decomposed.`,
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
  readonly roster: ReadonlyArray<ChemicalRoleSpec>;
}

export interface GoldStandardEvaluateResult {
  readonly run: GoldStandardRunState;
  readonly verdict: TriRouteDecisionVerdict;
}

export interface GoldStandardDecomposeResult {
  readonly run: GoldStandardRunState;
  readonly childIds: ReadonlyArray<string>;
}

export interface GoldStandardAuditResult {
  readonly run: GoldStandardRunState;
  readonly report: MetaAuditReport;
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
      readonly maxDepth?: number | undefined;
      readonly ideas?: ReadonlyArray<GoldStandardIdea> | undefined;
      readonly reset?: boolean | undefined;
    },
  ) => Effect.Effect<GoldStandardStatusResult, OrchestratorMcpFailure>;
  readonly understand: (
    scope: McpInvocationScope,
    input: {
      readonly runId: string;
      readonly scoutModels: ReadonlyArray<string>;
      readonly questions: ReadonlyArray<string>;
      readonly summary: string;
      readonly ideas?: ReadonlyArray<GoldStandardIdea> | undefined;
    },
  ) => Effect.Effect<GoldStandardStatusResult, OrchestratorMcpFailure>;
  readonly evaluate: (
    scope: McpInvocationScope,
    input: {
      readonly runId: string;
      readonly cellId: string;
      readonly summary: string;
      readonly routes: readonly [DecisionRouteVote, DecisionRouteVote, DecisionRouteVote];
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
      }>;
    },
  ) => Effect.Effect<GoldStandardDecomposeResult, OrchestratorMcpFailure>;
  readonly recompose: (
    scope: McpInvocationScope,
    input: {
      readonly runId: string;
      readonly cellId: string;
      readonly synthesizedSummary: string;
      readonly routes: readonly [DecisionRouteVote, DecisionRouteVote, DecisionRouteVote];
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
      readonly side1Elements?: ReadonlyArray<ChemicalElement> | undefined;
      readonly side2Elements?: ReadonlyArray<ChemicalElement> | undefined;
      readonly canary?: CanaryCheck | undefined;
      readonly ideas?: ReadonlyArray<GoldStandardIdea> | undefined;
      readonly receipts?: ReadonlyArray<GoldStandardReceipt> | undefined;
    },
  ) => Effect.Effect<GoldStandardAuditResult, OrchestratorMcpFailure>;
  readonly status: (
    scope: McpInvocationScope,
    input: { readonly runId: string },
  ) => Effect.Effect<GoldStandardStatusResult, OrchestratorMcpFailure>;
}

export class GoldStandardService extends Context.Service<
  GoldStandardService,
  GoldStandardServiceShape
>()("t3/goldStandard/GoldStandardService") {}

export function makeGoldStandardService(
  rootDir: string,
  options?: GoldStandardServiceOptions,
): GoldStandardServiceShape {
  const runs = new Map<string, GoldStandardRunState>();
  let writeSeq = 0;

  const nowIso = Effect.map(DateTime.now, (dt) => IsoDateTime.make(DateTime.formatIso(dt)));

  const filePathFor = (runId: string) => NodePath.join(rootDir, safeRunFilename(runId));

  const persist = Effect.fn("GoldStandardService.persist")(function* (state: GoldStandardRunState) {
    yield* Effect.sync(() => {
      runs.set(state.runId, state);
      NodeFS.mkdirSync(rootDir, { recursive: true });
      const target = filePathFor(state.runId);
      writeSeq += 1;
      const tmp = `${target}.${process.pid}.${writeSeq}.tmp`;
      NodeFS.writeFileSync(tmp, `${encodeRunStateJson(state)}\n`, "utf8");
      NodeFS.renameSync(tmp, target);
    });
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
      if (route.witnessThreadId === undefined) continue;
      if (route.witnessThreadId === runThreadId) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Route ${route.routeId} cannot self-witness using the run's own thread (${runThreadId}).`,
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
    }
  });

  const loadRun = Effect.fn("GoldStandardService.loadRun")(function* (
    runId: string,
  ): Effect.fn.Return<GoldStandardRunState, OrchestratorMcpFailure> {
    const cached = runs.get(runId);
    if (cached !== undefined) return cached;
    const diskPath = filePathFor(runId);
    if (!NodeFS.existsSync(diskPath)) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Gold Standard run not found: ${runId}`,
      });
    }
    return yield* Effect.try({
      try: () => {
        const decoded = decodeRunStateJson(NodeFS.readFileSync(diskPath, "utf8"));
        runs.set(decoded.runId, decoded);
        return decoded;
      },
      catch: (cause) =>
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Could not decode Gold Standard run ${runId}: ${String(cause)}`,
        }),
    });
  });

  return {
    init: Effect.fn("GoldStandardService.init")(function* (scope, input) {
      const now = yield* nowIso;
      const threadId = input.threadId ?? scope.thread?.threadId;
      if (threadId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: 'Action "init" requires "threadId" when called outside a thread.',
        });
      }
      const runId = input.runId ?? `gs:${threadId}`;
      if (input.reset !== true && (runs.has(runId) || NodeFS.existsSync(filePathFor(runId)))) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Gold Standard run already exists: ${runId}. Pass reset: true to overwrite or choose a distinct runId.`,
        });
      }
      let run = createGoldStandardRun({
        runId,
        threadId,
        rootClaim: input.rootClaim,
        rootSummary: input.rootSummary,
        predicateA: input.predicateA,
        predicateB: input.predicateB,
        compositePredicate: input.compositePredicate,
        maxDepth: input.maxDepth,
        now,
      });
      run = applyIdeasAndReceipts(run, input.ideas, undefined, now);
      yield* persist(run);
      return { run, roster: GOLD_STANDARD_CHEMICAL_ROSTER };
    }),

    understand: Effect.fn("GoldStandardService.understand")(function* (_scope, input) {
      const existing = yield* loadRun(input.runId);
      const now = yield* nowIso;
      let run = recordUnderstandingConsensus(
        existing,
        {
          scoutModels: [...input.scoutModels],
          questions: [...input.questions],
          summary: input.summary,
          recordedAt: now,
        },
        now,
      );
      run = applyIdeasAndReceipts(run, input.ideas, undefined, now);
      yield* persist(run);
      return { run, roster: GOLD_STANDARD_CHEMICAL_ROSTER };
    }),

    evaluate: Effect.fn("GoldStandardService.evaluate")(function* (_scope, input) {
      const existing = yield* loadRun(input.runId);
      yield* verifyRouteWitnesses(existing.threadId, input.routes, input.verifyWitnessThread);
      const now = yield* nowIso;
      const prepared = applyIdeasAndReceipts(existing, input.ideas, input.receipts, now);
      const result = evaluateGoldStandardCell(prepared, {
        cellId: input.cellId,
        summary: input.summary,
        decisionInput: {
          predicateA: prepared.predicateA,
          predicateB: prepared.predicateB,
          compositePredicate: prepared.compositePredicate,
          routes: input.routes,
        },
        evidencePaths: input.evidencePaths,
        now,
      });
      if (!result.ok) {
        return yield* formatMutationError(result.error);
      }
      yield* persist(result.value.state);
      return { run: result.value.state, verdict: result.value.verdict };
    }),

    decompose: Effect.fn("GoldStandardService.decompose")(function* (_scope, input) {
      const existing = yield* loadRun(input.runId);
      const now = yield* nowIso;
      const result = decomposeGoldStandardCell(existing, {
        cellId: input.cellId,
        children: input.children,
        now,
      });
      if (!result.ok) {
        return yield* formatMutationError(result.error);
      }
      yield* persist(result.value.state);
      return { run: result.value.state, childIds: result.value.childIds };
    }),

    recompose: Effect.fn("GoldStandardService.recompose")(function* (_scope, input) {
      const existing = yield* loadRun(input.runId);
      yield* verifyRouteWitnesses(existing.threadId, input.routes, input.verifyWitnessThread);
      const now = yield* nowIso;
      const prepared = applyIdeasAndReceipts(existing, input.ideas, input.receipts, now);
      const result = recomposeGoldStandardCell(prepared, {
        cellId: input.cellId,
        synthesizedSummary: input.synthesizedSummary,
        decisionInput: {
          predicateA: prepared.predicateA,
          predicateB: prepared.predicateB,
          compositePredicate: prepared.compositePredicate,
          routes: input.routes,
        },
        evidencePaths: input.evidencePaths,
        now,
      });
      if (!result.ok) {
        return yield* formatMutationError(result.error);
      }
      yield* persist(result.value.state);
      return { run: result.value.state, verdict: result.value.verdict };
    }),

    audit: Effect.fn("GoldStandardService.audit")(function* (_scope, input) {
      const existing = yield* loadRun(input.runId);
      const now = yield* nowIso;
      const prepared = applyIdeasAndReceipts(existing, input.ideas, input.receipts, now);
      const isolation =
        input.side1Inputs !== undefined && input.side2Inputs !== undefined
          ? verifyAuditIsolation({
              side1Inputs: input.side1Inputs,
              side2Inputs: input.side2Inputs,
              side1Elements: input.side1Elements ?? ["Fable", "C", "Ne", "H"],
              side2Elements: input.side2Elements ?? ["Fable", "C", "Ne"],
            })
          : undefined;
      const outcome = runAuditOfAuditing(prepared, {
        isolation,
        canary: input.canary,
        now,
      });
      yield* persist(outcome.state);
      return { run: outcome.state, report: outcome.report };
    }),

    status: Effect.fn("GoldStandardService.status")(function* (_scope, input) {
      const run = yield* loadRun(input.runId);
      return { run, roster: GOLD_STANDARD_CHEMICAL_ROSTER };
    }),
  };
}

export const layerForDirectory = (rootDir: string) =>
  Layer.succeed(GoldStandardService, makeGoldStandardService(rootDir));

export const layer = Layer.effect(
  GoldStandardService,
  Effect.gen(function* () {
    const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    const baseDir = Option.match(config, {
      onNone: () => NodePath.join(NodeOS.homedir(), ".t3-custom", "gold-standard"),
      onSome: (resolved) => NodePath.join(resolved.stateDir, "gold-standard"),
    });
    return makeGoldStandardService(baseDir);
  }),
);
