import { IsoDateTime, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  GOLD_STANDARD_DISABLED_NOTICE,
  GoldStandardError,
  GoldStandardReceipt,
  GoldStandardRunState,
  type DecisionNodeRollup,
  type DecisionNodeScale,
  type DecisionNodeVerdict,
  type DecisionRouteVote,
  type GoldStandardExternalArtifactInput,
  type GoldStandardIdea,
  type GoldStandardRecordingRef,
  type GoldStandardRunSummary,
  type GoldStandardThreadRunResult,
  type GoldStandardVisibilityMode,
  type MetaAuditReport,
  type TriRouteDecisionVerdict,
  type UnderstandingReading,
} from "@t3tools/contracts/goldStandard";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  beginCellEvaluationAttempt,
  canonicalJsonString,
  canonicalSha256,
  computeAuditTargetDigest,
  computeChildrenDigest,
  createGoldStandardRun,
  decomposeGoldStandardCell,
  DEFAULT_MAX_RECEIPT_LAG_SECONDS,
  deriveCanaryFromRun,
  finalizeCellEvaluationAttempt,
  findUnresolvedBlockingNodeVerdicts,
  formatBlockingNodeReason,
  GOLD_STANDARD_TIER_LADDER,
  recordDecisionNodeVerdict,
  recordGoldStandardIdea,
  recordGoldStandardReceipt,
  recordUnderstandingReading,
  reopenCellsForSourceChange,
  rollupDecisionNodeVerdicts,
  runAuditOfAuditing,
  summarizeGoldStandardRun,
  verifyAuditIsolation,
  type GoldStandardMutationError,
  type GoldStandardTierSpec,
} from "@t3tools/shared/goldStandard";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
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
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AnxietyBridge from "./AnxietyBridge.ts";
import * as GoldStandardRunner from "./GoldStandardRunner.ts";

const SealedRunEnvelopeSchema = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  state: GoldStandardRunState,
  sealHmac: Schema.String,
});

const decodeSealedEnvelope = Schema.decodeUnknownOption(
  Schema.fromJsonString(SealedRunEnvelopeSchema),
);
const encodeSealedEnvelope = Schema.encodeSync(fromJsonStringPretty(SealedRunEnvelopeSchema));
const encodeReceiptLine = Schema.encodeSync(Schema.fromJsonString(GoldStandardReceipt));
const decodeReceiptLineOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(GoldStandardReceipt),
);

/** Collision-free filename: human-readable slug paired with SHA-256 prefix of exact runId. */
export function safeRunBasename(runId: string): string {
  const slug = runId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 48) || "run";
  const digest = canonicalSha256(runId).slice(0, 16);
  return `${slug}-${digest}`;
}

function formatMutationError(error: GoldStandardMutationError): OrchestratorMcpFailure {
  switch (error._tag) {
    case "UnderstandingRequired":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message:
          'Fast understanding scouts must run first (action "understand") before evaluating candidate work.',
      });
    case "OpenQuestionsPending":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Open clarifying question(s) await user reply before evaluation: ${error.questions.join("; ")}`,
      });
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
    case "TrivialDecomposition":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Trivial decomposition rejected for ${error.cellId}: ${error.detail}`,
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

export interface GoldStandardEvaluateNodeResult {
  readonly run: GoldStandardRunState;
  readonly summary: GoldStandardRunSummary;
  readonly nodeVerdict: DecisionNodeVerdict | null;
  readonly nodeRollup: DecisionNodeRollup | null;
  readonly nodeExitCode: number | null;
  readonly nodeDegradedLocal: boolean;
  readonly agentRemediation: string | null;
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
  readonly anxiety?: AnxietyBridge.AnxietyBridgeShape | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly maxReceiptLagSeconds?: number | undefined;
  /** Explicit override for unit tests; production derives exclusively from ServerSettings.goldStandardEnabled. */
  readonly enabled?: boolean | undefined;
  readonly sealSecret?: string | undefined;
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
      readonly visibility?: GoldStandardVisibilityMode | undefined;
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
  readonly evaluateNode: (
    scope: McpInvocationScope,
    input: {
      readonly runId: string;
      readonly scale: DecisionNodeScale;
      readonly nodeId?: string | undefined;
      readonly parentNodeId?: string | null | undefined;
      readonly parentContract?: string | undefined;
      readonly declaredIntent?: string | undefined;
      readonly artifactContext?: string | undefined;
      readonly staged?: boolean | undefined;
      readonly commit?: string | undefined;
      readonly range?: string | undefined;
      readonly files?: ReadonlyArray<string> | undefined;
      readonly declaredRisks?: ReadonlyArray<string> | undefined;
      readonly visibility?: GoldStandardVisibilityMode | undefined;
    },
  ) => Effect.Effect<GoldStandardEvaluateNodeResult, OrchestratorMcpFailure>;
  /** Non-blocking milestone-scale check fired on checkpoint.captured for active gold-standard runs. */
  readonly evaluateActiveMilestoneNode: (input: {
    readonly threadId: ThreadId;
    readonly checkpointId: string;
    readonly runId?: string | null | undefined;
    readonly workspaceRoot: string;
    readonly files: ReadonlyArray<string>;
    readonly deletedFiles?: ReadonlyArray<string> | undefined;
    readonly declaredIntent?: string | undefined;
  }) => Effect.Effect<DecisionNodeVerdict | null>;
  /** Non-blocking commit-scale check fired after commits when an active gold-standard run exists. */
  readonly evaluateActiveCommitNode: (input: {
    readonly cwd: string;
    readonly commitSha: string;
    readonly subject: string;
    readonly threadId?: ThreadId | undefined;
    readonly branch?: string | null | undefined;
  }) => Effect.Effect<DecisionNodeVerdict | null>;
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

const hmacSha256Hex = Effect.fnUntraced(function* (secretHex: string, payload: string) {
  const encoder = new TextEncoder();
  const keyBytes = encoder.encode(secretHex);
  const dataBytes = encoder.encode(payload);
  const key = yield* Effect.promise(() =>
    globalThis.crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
    ]),
  );
  const sig = yield* Effect.promise(() => globalThis.crypto.subtle.sign("HMAC", key, dataBytes));
  return Hex.encode(new Uint8Array(sig));
});

function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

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
  const anxietyOption = yield* Effect.serviceOption(AnxietyBridge.AnxietyBridge);
  const settingsOption = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const configOption = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const threadManagementOption = yield* Effect.serviceOption(
    ThreadManagementService.ThreadManagementService,
  );
  const runner = options?.runner ?? Option.getOrUndefined(runnerOption);
  const anxiety = options?.anxiety ?? Option.getOrUndefined(anxietyOption);
  const defaultWorkspaceRoot =
    options?.workspaceRoot ??
    Option.match(configOption, {
      onNone: () => process.cwd(),
      onSome: (cfg) => cfg.cwd,
    });
  const maxReceiptLagSeconds = Math.max(
    1,
    options?.maxReceiptLagSeconds ?? DEFAULT_MAX_RECEIPT_LAG_SECONDS,
  );

  const resolveWorkspaceRoot = Effect.fnUntraced(function* (threadId: ThreadId) {
    if (options?.workspaceRoot !== undefined) return options.workspaceRoot;
    if (Option.isSome(threadManagementOption)) {
      const projection = yield* threadManagementOption.value
        .getThreadProjection(threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (projection?.thread.worktreePath) {
        return projection.thread.worktreePath;
      }
    }
    return defaultWorkspaceRoot;
  });

  const projectSlugForWorkspace = (workspaceRoot: string): string =>
    path
      .basename(workspaceRoot)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_") || "t3code";

  const buildAnxietyGateInput = (
    run: GoldStandardRunState,
    workspaceRoot: string,
    extras?: {
      readonly summary?: string | undefined;
      readonly candidateSha256?: string | undefined;
      readonly side1Inputs?: ReadonlyArray<string> | undefined;
      readonly side2Inputs?: ReadonlyArray<string> | undefined;
    },
  ): AnxietyBridge.AnxietyGateInput => ({
    runId: run.runId,
    threadId: run.threadId,
    workspaceRoot,
    rootClaim: run.cells[run.rootCellId]?.claim ?? run.runId,
    ...(extras?.summary !== undefined ? { summary: extras.summary } : {}),
    ...(run.source !== null
      ? {
          source: {
            sourceDigest: run.source.sourceDigest,
            messages: run.source.messages.map((m) => ({ text: m.text })),
          },
        }
      : {}),
    ideas: run.ideas.map((idea) => ({ id: idea.id, quote: idea.quote })),
    ...(extras?.candidateSha256 !== undefined ? { candidateSha256: extras.candidateSha256 } : {}),
    ...(extras?.side1Inputs !== undefined ? { side1Inputs: extras.side1Inputs } : {}),
    ...(extras?.side2Inputs !== undefined ? { side2Inputs: extras.side2Inputs } : {}),
  });

  /** Collects Anxiety's side-1 plan/sketch/intake/evaluate/node artifact paths directly from receipts (survives restart). */
  const collectAnxietySide1Paths = (run: GoldStandardRunState): ReadonlyArray<string> => [
    ...new Set(
      run.receipts
        .filter(
          (receipt) =>
            receipt.eventKind === "external" &&
            (receipt.label.startsWith("anxiety:intake:") ||
              receipt.label.startsWith("anxiety:understand:") ||
              receipt.label.startsWith("anxiety:sketches:") ||
              receipt.label.startsWith("anxiety:evaluate:") ||
              receipt.label.startsWith("anxiety:node:")),
        )
        .map((receipt) => receipt.pathOrUri),
    ),
  ];

  const buildParentContract = (run: GoldStandardRunState): string => {
    const parts: Array<string> = [];
    const rootClaim = run.cells[run.rootCellId]?.claim?.trim();
    if (rootClaim) parts.push(`Root claim: ${rootClaim}`);
    const userMessages = run.source?.messages.map((m) => m.text.trim()).filter((t) => t.length > 0);
    if (userMessages && userMessages.length > 0) {
      parts.push(`Pinned user source:\n${userMessages.join("\n")}`);
    }
    const recordingLines = run.source?.recordingSlices.flatMap((slice) => slice.lines) ?? [];
    if (recordingLines.length > 0) {
      parts.push(`Pinned recording lines:\n${recordingLines.slice(0, 60).join("\n")}`);
    }
    if (run.ideas.length > 0) {
      parts.push(`Tracked ideas:\n${run.ideas.map((idea) => `- ${idea.quote}`).join("\n")}`);
    }
    return parts.join("\n\n").slice(0, 12_000) || run.runId;
  };

  const selectChildNodeVerdicts = (
    run: GoldStandardRunState,
    scale: DecisionNodeScale,
  ): ReadonlyArray<DecisionNodeVerdict> => {
    const verdicts = run.nodeVerdicts ?? [];
    if (scale === "commit" || verdicts.length === 0) return [];
    if (scale === "milestone") {
      return verdicts.filter((v) => v.scale === "commit");
    }
    let lastMilestoneIdx = -1;
    for (let i = verdicts.length - 1; i >= 0; i -= 1) {
      if (verdicts[i]?.scale === "milestone") {
        lastMilestoneIdx = i;
        break;
      }
    }
    const unresolvedBlockingCommitIds = new Set(
      findUnresolvedBlockingNodeVerdicts(run)
        .filter((v) => v.scale === "commit")
        .map((v) => v.nodeId),
    );
    return verdicts.filter((v, idx) => {
      if (v.scale === "milestone") return true;
      if (v.scale !== "commit") return false;
      return (
        lastMilestoneIdx === -1 ||
        idx > lastMilestoneIdx ||
        unresolvedBlockingCommitIds.has(v.nodeId)
      );
    });
  };

  const isNodeEvalBlocking = (res: AnxietyBridge.DecisionNodeEvalResult | null): boolean =>
    res !== null &&
    (res.exitCode === 2 ||
      res.exitCode === 3 ||
      res.outcome === "block" ||
      res.outcome === "unproved");

  const normalizeNodeVerdictWithRollup = (
    verdict: DecisionNodeVerdict,
    childVerdicts: ReadonlyArray<DecisionNodeVerdict>,
  ): DecisionNodeVerdict => {
    if (verdict.rollup !== null || childVerdicts.length === 0) return verdict;
    return {
      ...verdict,
      rollup: rollupDecisionNodeVerdicts(childVerdicts),
    };
  };

  const formatNodeEvalViolations = (
    res: AnxietyBridge.DecisionNodeEvalResult,
    fallback: string,
  ): ReadonlyArray<string> => {
    const explicit = res.verdict?.blockingReasons.filter((v) => v.trim().length > 0) ?? [];
    if (explicit.length > 0) return explicit;
    if (res.verdict?.agentRemediation && res.verdict.agentRemediation.trim().length > 0) {
      return [res.verdict.agentRemediation.trim()];
    }
    if (res.errorMessage && res.errorMessage.trim().length > 0) {
      return [res.errorMessage.trim()];
    }
    return [fallback];
  };

  const isAnxietyBlocking = (res: AnxietyBridge.AnxietyGateResult | null): boolean =>
    res !== null &&
    (res.exitCode === 2 ||
      res.exitCode === 3 ||
      res.verdict?.verdict === "block" ||
      res.verdict?.verdict === "mitosis");

  const isAnxietyAuditFailed = (res: AnxietyBridge.AnxietyGateResult | null): boolean =>
    res !== null && (res.exitCode === 2 || res.exitCode === 4 || res.verdict?.verdict === "block");

  const taxonomyForMitosisReason = (
    reason: string,
    anxietyResult: AnxietyBridge.AnxietyGateResult | null,
  ): string => {
    const checkTaxonomy = anxietyResult?.verdict?.activeChecks[0]?.taxonomy_id;
    if (reason === "anxiety_gate_blocked" && checkTaxonomy) {
      return checkTaxonomy;
    }
    if (reason === "constituent_false" || reason === "route_disagreement") {
      return "F3.1";
    }
    if (reason === "calibration_failed" || reason === "composite_mismatch") {
      return "F6.1";
    }
    return "F8.1";
  };

  const formatAnxietyViolations = (
    res: AnxietyBridge.AnxietyGateResult,
    fallback: string,
  ): ReadonlyArray<string> => {
    const explicit = res.verdict?.violations.filter((v) => v.trim().length > 0) ?? [];
    if (explicit.length > 0) return explicit;
    if (res.errorMessage && res.errorMessage.trim().length > 0) {
      return [res.errorMessage.trim()];
    }
    const regime = res.verdict?.thermostat.regime;
    const action = res.verdict?.thermostat.recommended_action;
    if (regime || action) {
      return [`${fallback} (regime=${regime ?? "unknown"}, action=${action ?? "block"})`];
    }
    return [fallback];
  };

  // On by default unless server setting `goldStandardEnabled` is explicitly false.
  const isGoldStandardEnabled =
    options?.enabled !== undefined
      ? Effect.succeed(options.enabled)
      : Option.isSome(settingsOption)
        ? settingsOption.value.getSettings.pipe(
            Effect.map((settings) => settings.goldStandardEnabled !== false),
            Effect.orElseSucceed(() => true),
          )
        : Effect.succeed(true);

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
  const threadLock = yield* KeyedLock.make<ThreadId>();
  const inFlightNodeEvaluations = new Set<string>();
  const indexLock = yield* Semaphore.make(1);
  let diskIndexLoaded = false;

  const changes = yield* PubSub.sliding<ThreadId>(32);
  let writeSeq = 0;

  const nowIso = Effect.map(DateTime.now, (dt) => IsoDateTime.make(DateTime.formatIso(dt)));
  const filePathFor = (runId: string) => path.join(rootDir, `${safeRunBasename(runId)}.json`);
  const receiptLogPathFor = (runId: string) =>
    path.join(rootDir, `${safeRunBasename(runId)}.receipts.jsonl`);
  const sealKeyPath = path.join(rootDir, ".gold-standard-seal.key");
  let cachedSealSecret: string | null = options?.sealSecret ?? null;

  /** Loads or creates the per-server 256-bit HMAC seal key (F1). */
  const getSealSecret = Effect.fnUntraced(function* () {
    if (cachedSealSecret !== null) return cachedSealSecret;
    const existing = yield* fs.readFileString(sealKeyPath).pipe(Effect.orElseSucceed(() => null));
    if (existing !== null && existing.trim().length >= 32) {
      cachedSealSecret = existing.trim();
      return cachedSealSecret;
    }
    const generated = yield* Effect.sync(() => {
      const bytes = new Uint8Array(32);
      globalThis.crypto.getRandomValues(bytes);
      return Hex.encode(bytes);
    });
    yield* fs
      .makeDirectory(rootDir, { recursive: true })
      .pipe(
        Effect.andThen(fs.writeFileString(sealKeyPath, `${generated}\n`, { mode: 0o600 })),
        Effect.ignore,
      );
    cachedSealSecret = generated;
    return generated;
  });

  const computeStateSeal = Effect.fnUntraced(function* (state: GoldStandardRunState) {
    const secret = yield* getSealSecret();
    return yield* hmacSha256Hex(secret, canonicalJsonString(state));
  });

  /**
   * Re-verifies a persisted run claiming `verified` directly against `.receipts.jsonl`,
   * structural `runAuditOfAuditing`, and live witness threads in ThreadManagementService (F1).
   */
  const reverifyPersistedRunState = Effect.fn("GoldStandardService.reverifyPersistedRunState")(
    function* (state: GoldStandardRunState) {
      if (state.phase !== "verified" && state.metaAudit?.passed !== true) {
        return state;
      }
      const integrityViolations: Array<string> = [];

      // 1. Check append-only .receipts.jsonl matches every receipt in state.
      const receiptLogRaw = yield* fs
        .readFileString(receiptLogPathFor(state.runId))
        .pipe(Effect.orElseSucceed(() => null));
      if (receiptLogRaw === null) {
        integrityViolations.push("Missing append-only .receipts.jsonl ledger on disk.");
      } else {
        const loggedReceipts = new Map<string, string>();
        for (const line of receiptLogRaw.split("\n")) {
          const trimmed = line.trim();
          if (trimmed.length === 0) continue;
          const decoded = decodeReceiptLineOption(trimmed);
          if (Option.isSome(decoded)) {
            loggedReceipts.set(decoded.value.id, decoded.value.digest);
          }
        }
        for (const rcpt of state.receipts) {
          if (loggedReceipts.get(rcpt.id) !== rcpt.digest) {
            integrityViolations.push(
              `Receipt ${rcpt.id} does not match append-only .receipts.jsonl digest.`,
            );
          }
        }
      }

      // 2. Recompute structural audit directly from recorded cells, routes, readings, and receipts.
      const now = yield* nowIso;
      const recomputed = runAuditOfAuditing(state, {
        maxAllowedLagSeconds: maxReceiptLagSeconds,
        now,
      });
      if (!recomputed.report.passed) {
        integrityViolations.push(...recomputed.report.violations);
      }

      // 3. Re-verify every scout, judge, and meta-auditor witness thread against server store.
      if (runner?.verifyPersistedRunWitnesses !== undefined) {
        const witnessCheck = yield* runner.verifyPersistedRunWitnesses(state);
        if (!witnessCheck.valid) {
          integrityViolations.push(...witnessCheck.reasons);
        }
      }

      if (integrityViolations.length === 0) {
        return state;
      }
      const failedReport: MetaAuditReport = {
        ...recomputed.report,
        passed: false,
        violations: [...new Set(integrityViolations)],
      };
      return {
        ...state,
        phase: "meta_auditing" as const,
        metaAudit: failedReport,
      };
    },
  );

  const decodeAndVerifyEnvelope = Effect.fn("GoldStandardService.decodeAndVerifyEnvelope")(
    function* (raw: string): Effect.fn.Return<GoldStandardRunState | null> {
      const envelopeOption = decodeSealedEnvelope(raw);
      if (Option.isNone(envelopeOption)) {
        return null;
      }
      const envelope = envelopeOption.value;
      const expectedSeal = yield* computeStateSeal(envelope.state);
      if (!constantTimeHexEqual(envelope.sealHmac, expectedSeal)) {
        return null;
      }
      return yield* reverifyPersistedRunState(envelope.state);
    },
  );

  const indexRunInMemory = (state: GoldStandardRunState) => {
    runs.set(state.runId, state);
    let ids = runsByThread.get(state.threadId);
    if (ids === undefined) {
      ids = new Set<string>();
      runsByThread.set(state.threadId, ids);
    }
    ids.add(state.runId);
  };

  /** Loads all server-sealed runs ONCE per service boot so forged/tampered files are rejected (F1/N10). */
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
        const verified = yield* decodeAndVerifyEnvelope(raw);
        if (verified === null) continue;
        indexRunInMemory(verified);
      }
      diskIndexLoaded = true;
    }),
  );

  const withThreadLock = <A, E, R>(
    threadId: ThreadId,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> => threadLock.withLock(threadId, effect);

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

    const digest = input.digestOverride ?? canonicalSha256(input.payload);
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

  /** Writes HMAC-signed envelope atomically to disk FIRST; updates cache ONLY after rename succeeds (F1/B17). */
  const persist = Effect.fn("GoldStandardService.persist")(function* (
    state: GoldStandardRunState,
    persistOptions?: { readonly silent?: boolean | undefined },
  ) {
    const target = filePathFor(state.runId);
    const sealHmac = yield* computeStateSeal(state);
    const encoded = encodeSealedEnvelope({ schemaVersion: 2, state, sealHmac });
    writeSeq += 1;
    const tmp = `${target}.${writeSeq}.tmp`;
    yield* fs.makeDirectory(rootDir, { recursive: true }).pipe(
      Effect.andThen(fs.writeFileString(tmp, `${encoded}\n`)),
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
    if (persistOptions?.silent !== true) {
      yield* PubSub.publish(changes, state.threadId).pipe(Effect.ignore);
    }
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
    const captureStartedAt = yield* nowIso;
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
    const reopened = reopenCellsForSourceChange(state, refreshed, captureStartedAt);
    if (
      anxiety !== undefined &&
      state.source !== null &&
      refreshed.sourceDigest !== state.source.sourceDigest
    ) {
      yield* anxiety.reopenRun(state.runId, "source_changed").pipe(Effect.ignore);
    }
    return yield* appendReceipt(reopened, {
      eventKind: "source_changed",
      label: `Source updated (${refreshed.messages.length} source msgs, ${refreshed.recordingSlices.length} slices)`,
      payload: {
        previousDigest: state.source?.sourceDigest ?? null,
        nextDigest: refreshed.sourceDigest,
      },
      capturedAt: captureStartedAt,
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
    const verified = yield* decodeAndVerifyEnvelope(raw);
    if (verified === null) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Gold Standard run "${runId}" failed server seal integrity verification (unsealed or modified outside T3).`,
      });
    }
    indexRunInMemory(verified);
    return verified;
  });

  const loadAuthorizedRun = Effect.fn("GoldStandardService.loadAuthorizedRun")(function* (
    scope: McpInvocationScope,
    runId: string,
  ) {
    const run = yield* loadRunById(runId);
    yield* assertScopeOwnsRun(scope, run);
    return run;
  });

  const isRunVerified = (run: GoldStandardRunState): boolean =>
    run.phase === "verified" && run.metaAudit?.passed === true;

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
      if (!isRunVerified(candidate)) {
        if (latestUnverified === null || candidate.updatedAt > latestUnverified.updatedAt) {
          latestUnverified = candidate;
        }
      } else if (latestVerified === null || candidate.updatedAt > latestVerified.updatedAt) {
        latestVerified = candidate;
      }
    }
    return latestUnverified ?? latestVerified;
  };

  /** Returns only an active unverified run on the thread so background hooks never touch verified runs. */
  const selectUnverifiedRunForThread = (threadId: ThreadId): GoldStandardRunState | null => {
    const ids = runsByThread.get(threadId);
    if (ids === undefined || ids.size === 0) return null;
    let latestUnverified: GoldStandardRunState | null = null;
    for (const id of ids) {
      const candidate = runs.get(id);
      if (candidate === undefined || isRunVerified(candidate)) continue;
      if (latestUnverified === null || candidate.updatedAt > latestUnverified.updatedAt) {
        latestUnverified = candidate;
      }
    }
    return latestUnverified;
  };

  const isThreadActiveGoldStandard = Effect.fnUntraced(function* (threadId: ThreadId) {
    if (Option.isNone(threadManagementOption)) return true;
    const shell = yield* threadManagementOption.value
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    return shell !== null && shell.deletedAt === null && shell.interactionMode === "gold-standard";
  });

  const canonicalizeWorkspacePath = Effect.fnUntraced(function* (rawPath: string) {
    const resolved = path.resolve(rawPath);
    return yield* fs.realPath(resolved).pipe(Effect.orElseSucceed(() => resolved));
  });

  /** Finds an active unverified Gold Standard run matching a workspace directory when threadId is absent. */
  const selectActiveRunForWorkspace = Effect.fnUntraced(function* (cwd: string) {
    const unverifiedCandidates: Array<GoldStandardRunState> = [];
    for (const candidate of runs.values()) {
      if (!isRunVerified(candidate)) {
        unverifiedCandidates.push(candidate);
      }
    }
    if (unverifiedCandidates.length === 0) return null;
    const targetRealPath = yield* canonicalizeWorkspacePath(cwd);
    let latest: GoldStandardRunState | null = null;
    for (const candidate of unverifiedCandidates) {
      if (!(yield* isThreadActiveGoldStandard(candidate.threadId))) continue;
      const candidateRoot = yield* resolveWorkspaceRoot(candidate.threadId);
      const candidateRealPath = yield* canonicalizeWorkspacePath(candidateRoot);
      if (candidateRealPath !== targetRealPath) continue;
      if (latest === null || candidate.updatedAt > latest.updatedAt) {
        latest = candidate;
      }
    }
    return latest;
  });

  /** Records a DecisionNodeVerdict, its anxiety:node:* external artifacts, and a node_eval receipt. */
  const recordNodeVerdictOnRun = Effect.fn("GoldStandardService.recordNodeVerdictOnRun")(function* (
    state: GoldStandardRunState,
    verdict: DecisionNodeVerdict,
    childVerdicts: ReadonlyArray<DecisionNodeVerdict>,
    stepStartedAt: IsoDateTime,
    options?: { readonly includeExternalArtifacts?: boolean | undefined },
  ) {
    const normalized = normalizeNodeVerdictWithRollup(verdict, childVerdicts);
    const now = yield* nowIso;
    let next = recordDecisionNodeVerdict(state, normalized, now);
    if (options?.includeExternalArtifacts !== false && normalized.externalArtifacts.length > 0) {
      next = yield* appendExternalArtifacts(next, normalized.externalArtifacts).pipe(
        Effect.orElseSucceed(() => next),
      );
    }
    next = yield* appendReceipt(next, {
      eventKind: "node_eval",
      label: `DecisionNode ${normalized.scale}:${normalized.nodeId} (${normalized.verdict})`,
      payload: {
        nodeId: normalized.nodeId,
        scale: normalized.scale,
        verdict: normalized.verdict,
        sha256: normalized.sha256,
        passProb: normalized.combined.passProb,
      },
      capturedAt: stepStartedAt,
      enforceLagOnAppend: false,
    });
    return { state: next, verdict: normalized };
  });

  /** Computes live summary, immediately marking unverified if newer human messages arrived (F3/T7). */
  const summarizeWithLiveSourceCheck = Effect.fn(
    "GoldStandardService.summarizeWithLiveSourceCheck",
  )(function* (active: GoldStandardRunState): Effect.fn.Return<GoldStandardRunSummary> {
    const summary = summarizeGoldStandardRun(active);
    if (summary.verified && runner !== undefined) {
      const liveSource = yield* runner
        .captureSource(active.threadId, undefined, active.source?.recordingSlices)
        .pipe(Effect.orElseSucceed(() => null));
      if (
        liveSource !== null &&
        active.source !== null &&
        liveSource.sourceDigest !== active.source.sourceDigest
      ) {
        return {
          ...summary,
          phase: "executing" as const,
          verified: false,
          violations: [
            "New user message arrived after verification; re-verification required.",
            ...summary.violations,
          ],
        };
      }
    }
    return summary;
  });

  const getForThread: GoldStandardServiceShape["getForThread"] = Effect.fn(
    "GoldStandardService.getForThread",
  )(function* (threadId) {
    if (!(yield* isGoldStandardEnabled)) {
      return { threadId, status: "off" as const, summary: null };
    }
    yield* ensureDiskIndexLoaded;
    const active = selectActiveRunForThread(threadId);
    if (active === null) return { threadId, status: "on" as const, summary: null };
    const summary = yield* summarizeWithLiveSourceCheck(active);
    return { threadId, status: "on" as const, summary };
  });

  const subscribeForThread: GoldStandardServiceShape["subscribeForThread"] = (threadId) =>
    Stream.unwrap(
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
        );
      }),
    );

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
            visibility: input.visibility,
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
          if (anxiety !== undefined) {
            const workspaceRoot = yield* resolveWorkspaceRoot(threadId);
            const intakeResult = yield* anxiety.runGate(
              "intake",
              buildAnxietyGateInput(run, workspaceRoot),
            );
            const intakeArtifacts = intakeResult?.verdict?.externalArtifacts ?? [];
            if (intakeArtifacts.length > 0) {
              run = yield* appendExternalArtifacts(run, intakeArtifacts).pipe(
                Effect.orElseSucceed(() => run),
              );
            }
          }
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
          const sourceChanged =
            existing.source !== null &&
            refreshed.source !== null &&
            existing.source.sourceDigest !== refreshed.source.sourceDigest;
          const shouldRunAnxietyUnderstand =
            anxiety !== undefined && (existing.readings.length === 0 || sourceChanged);
          const workspaceRoot = shouldRunAnxietyUnderstand
            ? yield* resolveWorkspaceRoot(refreshed.threadId)
            : defaultWorkspaceRoot;
          const [scoutReports, anxietyUnderstand] = yield* Effect.all(
            [
              activeRunner.runFastScouts(scope, refreshed),
              shouldRunAnxietyUnderstand
                ? anxiety.runGate(
                    "understand",
                    buildAnxietyGateInput(refreshed, workspaceRoot, {
                      summary: input.summary,
                    }),
                  )
                : Effect.succeed(null),
            ],
            { concurrency: "unbounded" },
          );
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
          const understandArtifacts = anxietyUnderstand?.verdict?.externalArtifacts ?? [];
          if (understandArtifacts.length > 0) {
            run = yield* appendExternalArtifacts(run, understandArtifacts).pipe(
              Effect.orElseSucceed(() => run),
            );
          }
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
          // F12: Fast understanding scouts MUST run before evaluation, and open questions block evaluation.
          if (refreshed.readings.length === 0) {
            return yield* formatMutationError({ _tag: "UnderstandingRequired" });
          }
          const openQuestions = refreshed.openQuestions ?? [];
          if (openQuestions.length > 0) {
            return yield* formatMutationError({
              _tag: "OpenQuestionsPending",
              questions: openQuestions.map((q) => q.question),
            });
          }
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

          // F8: Verify declared evidencePaths actually exist on disk.
          for (const evPath of input.evidencePaths ?? []) {
            const exists = yield* fs.exists(evPath).pipe(Effect.orElseSucceed(() => false));
            if (!exists) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `Declared evidence path does not exist on disk: ${evPath}`,
              });
            }
          }

          // Validate real external files on disk BEFORE sealing or spawning judges (N6/F8).
          const withArtifacts = yield* appendExternalArtifacts(refreshed, input.externalArtifacts);

          const candidateSha256 = canonicalSha256({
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
          // F7c (A17): Write-ahead mitosis attempt persisted BEFORE spawning judges so any
          // interruption or crash leaves a recorded attempt and blocks direct retry.
          const began = beginCellEvaluationAttempt(sealed, {
            cellId: input.cellId,
            summary: trimmedSummary,
            candidateSha256,
            evidencePaths: input.evidencePaths,
            now: stepStartedAt,
          });
          if (!began.ok) {
            return yield* formatMutationError(began.error);
          }
          yield* persist(began.value.state);

          const workspaceRoot =
            anxiety !== undefined
              ? yield* resolveWorkspaceRoot(began.value.state.threadId)
              : defaultWorkspaceRoot;
          const evalNodeScale: DecisionNodeScale =
            input.cellId === began.value.state.rootCellId ? "plan" : "milestone";
          const evalChildVerdicts = selectChildNodeVerdicts(began.value.state, evalNodeScale);
          const [routes, anxietyEval, nodeEval] = yield* Effect.all(
            [
              activeRunner.runTriRouteJudges(
                scope,
                began.value.state,
                cell,
                trimmedSummary,
                input.evidencePaths ?? [],
                candidateSha256,
              ),
              anxiety !== undefined
                ? anxiety.runGate(
                    "evaluate",
                    buildAnxietyGateInput(began.value.state, workspaceRoot, {
                      summary: trimmedSummary,
                      candidateSha256,
                    }),
                  )
                : Effect.succeed(null),
              anxiety !== undefined
                ? anxiety.evaluateNode({
                    nodeId: `${evalNodeScale}:${input.cellId}:a${began.value.attemptNumber}`,
                    parentNodeId: cell.parentId,
                    scale: evalNodeScale,
                    parentContract: buildParentContract(began.value.state),
                    declaredIntent: `${cell.claim}\n\n${trimmedSummary}`,
                    artifactContext: [
                      trimmedSummary,
                      ...(input.evidencePaths ?? []).map((p) => `evidence: ${p}`),
                    ].join("\n"),
                    filesEvaluated: input.evidencePaths ?? [],
                    childVerdicts: evalChildVerdicts,
                    workspaceRoot,
                    runId: began.value.state.runId,
                    threadId: began.value.state.threadId,
                    visibility: began.value.state.visibility ?? "invisible",
                  })
                : Effect.succeed(null),
            ],
            { concurrency: "unbounded" },
          );
          yield* verifyRouteWitnesses(
            began.value.state.threadId,
            routes,
            input.verifyWitnessThread,
          );
          const now = yield* nowIso;
          let prepared = applyIdeas(began.value.state, input.ideas, now);
          const evalArtifacts = anxietyEval?.verdict?.externalArtifacts ?? [];
          if (evalArtifacts.length > 0) {
            prepared = yield* appendExternalArtifacts(prepared, evalArtifacts).pipe(
              Effect.orElseSucceed(() => prepared),
            );
          }
          if (nodeEval?.verdict != null) {
            const recordedNode = yield* recordNodeVerdictOnRun(
              prepared,
              nodeEval.verdict,
              evalChildVerdicts,
              stepStartedAt,
            );
            prepared = recordedNode.state;
          }
          const result = finalizeCellEvaluationAttempt(prepared, {
            cellId: input.cellId,
            attemptNumber: began.value.attemptNumber,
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
          let finalState = result.value.state;
          let finalVerdict = result.value.verdict;
          const gateBlocked = isAnxietyBlocking(anxietyEval) && anxietyEval !== null;
          const nodeBlocked = isNodeEvalBlocking(nodeEval) && nodeEval !== null;
          if (gateBlocked || nodeBlocked) {
            const gateViolations = gateBlocked
              ? formatAnxietyViolations(anxietyEval, "Anxiety evaluate gate blocked verification")
              : [];
            const nodeViolations = nodeBlocked
              ? formatNodeEvalViolations(nodeEval, "DecisionNode evaluation blocked verification")
              : [];
            const allViolations = [...gateViolations, ...nodeViolations];
            const existingRoutes =
              finalVerdict._tag === "MitosisRequired" ? finalVerdict.failingRoutes : [];
            const extraRoutes = [
              ...(gateBlocked ? ["anxiety:main-screen"] : []),
              ...(nodeBlocked ? ["anxiety:decision-node"] : []),
            ];
            const forcedVerdict: TriRouteDecisionVerdict = {
              _tag: "MitosisRequired",
              reason: "anxiety_gate_blocked",
              failingRoutes: [...new Set([...existingRoutes, ...extraRoutes])],
              detail:
                finalVerdict._tag === "MitosisRequired"
                  ? `${finalVerdict.detail} | Anxiety gate: ${allViolations.join("; ")}`
                  : `Anxiety gate blocked evaluation: ${allViolations.join("; ")}`,
            };
            const targetCell = finalState.cells[input.cellId];
            if (targetCell !== undefined) {
              const updatedHistory = targetCell.history.map((attempt) =>
                attempt.attemptNumber === began.value.attemptNumber
                  ? { ...attempt, verdict: forcedVerdict }
                  : attempt,
              );
              finalState = {
                ...finalState,
                phase: "decomposing",
                cells: {
                  ...finalState.cells,
                  [input.cellId]: {
                    ...targetCell,
                    status: "mitosis",
                    decision: forcedVerdict,
                    history: updatedHistory,
                  },
                },
                metaAudit: null,
                updatedAt: now,
              };
            }
            finalVerdict = forcedVerdict;
          }
          if (anxiety !== undefined && finalVerdict._tag === "MitosisRequired") {
            yield* anxiety
              .recordFailure({
                scope: "project",
                key: projectSlugForWorkspace(workspaceRoot),
                taxonomy: taxonomyForMitosisReason(finalVerdict.reason, anxietyEval),
                title: `Gold Standard mitosis on ${input.cellId} (${finalVerdict.reason})`,
                cause: finalVerdict.detail,
                fix: "Decompose failing cell into >= 2 smaller sub-claims and verify every requirement against source.",
                link: `t3-thread://v2/${scope.environmentId}/${finalState.threadId}`,
              })
              .pipe(Effect.ignore);
          }
          const withReceipt = yield* appendReceipt(finalState, {
            eventKind: "evaluate",
            label: `Evaluated ${input.cellId}: ${finalVerdict._tag}`,
            payload: { cellId: input.cellId, verdict: finalVerdict, candidateSha256 },
            capturedAt: stepStartedAt,
            enforceLagOnAppend: false,
          });
          yield* persist(withReceipt);
          return {
            run: withReceipt,
            verdict: finalVerdict,
            summary: summarizeGoldStandardRun(withReceipt),
          };
        }),
      );
    }),

    evaluateNode: Effect.fn("GoldStandardService.evaluateNode")(function* (scope, input) {
      yield* requireGoldStandardEnabled;
      if (input.commit !== undefined && !AnxietyBridge.isSafeGitRevision(input.commit)) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Invalid git commit reference "${input.commit}": must be a valid non-flag git revision.`,
        });
      }
      if (input.range !== undefined && !AnxietyBridge.isSafeGitRevision(input.range)) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Invalid git range reference "${input.range}": must be a valid non-flag git revision range.`,
        });
      }
      const initial = yield* loadAuthorizedRun(scope, input.runId);
      return yield* withThreadLock(
        initial.threadId,
        Effect.gen(function* () {
          const stepStartedAt = yield* nowIso;
          const existing = yield* loadAuthorizedRun(scope, input.runId);
          const workspaceRoot = yield* resolveWorkspaceRoot(existing.threadId);
          let validatedFiles: ReadonlyArray<string> | undefined;
          if (input.files !== undefined && input.files.length > 0) {
            const fileCheck = yield* AnxietyBridge.validateWorkspaceRegularFiles(
              fs,
              path,
              workspaceRoot,
              input.files,
            );
            if (!fileCheck.ok) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `Invalid file path "${fileCheck.rejectedPath}": ${fileCheck.reason}.`,
              });
            }
            validatedFiles = fileCheck.relativeFiles;
          }
          if (anxiety === undefined) {
            const existingVerdicts = existing.nodeVerdicts ?? [];
            return {
              run: existing,
              summary: summarizeGoldStandardRun(existing),
              nodeVerdict: null,
              nodeRollup: rollupDecisionNodeVerdicts(existingVerdicts),
              nodeExitCode: null,
              nodeDegradedLocal: true,
              agentRemediation: null,
            };
          }
          const childVerdicts = selectChildNodeVerdicts(existing, input.scale);
          const visibility = input.visibility ?? existing.visibility ?? "invisible";
          const nodeId =
            input.nodeId?.trim() ||
            `${input.scale}:${input.commit ? input.commit.slice(0, 12) : `n${(existing.nodeVerdicts?.length ?? 0) + 1}`}`;
          const nodeResult = yield* anxiety.evaluateNode({
            nodeId,
            parentNodeId: input.parentNodeId ?? null,
            scale: input.scale,
            parentContract: input.parentContract ?? buildParentContract(existing),
            declaredIntent:
              input.declaredIntent ?? existing.cells[existing.rootCellId]?.claim ?? existing.runId,
            ...(input.artifactContext !== undefined
              ? { artifactContext: input.artifactContext }
              : {}),
            ...(input.staged !== undefined ? { staged: input.staged } : {}),
            ...(input.commit !== undefined ? { commit: input.commit } : {}),
            ...(input.range !== undefined ? { range: input.range } : {}),
            ...(validatedFiles !== undefined ? { files: validatedFiles } : {}),
            ...(input.declaredRisks !== undefined ? { declaredRisks: input.declaredRisks } : {}),
            childVerdicts,
            workspaceRoot,
            runId: existing.runId,
            threadId: existing.threadId,
            visibility,
          });
          if (nodeResult === null) {
            const existingVerdicts = existing.nodeVerdicts ?? [];
            return {
              run: existing,
              summary: summarizeGoldStandardRun(existing),
              nodeVerdict: null,
              nodeRollup: rollupDecisionNodeVerdicts(existingVerdicts),
              nodeExitCode: null,
              nodeDegradedLocal: true,
              agentRemediation: null,
            };
          }
          let nextRun = existing;
          let recordedVerdict: DecisionNodeVerdict | null = null;
          if (nodeResult.verdict !== null) {
            const recorded = yield* recordNodeVerdictOnRun(
              existing,
              nodeResult.verdict,
              childVerdicts,
              stepStartedAt,
            );
            nextRun = recorded.state;
            recordedVerdict = recorded.verdict;
          }
          if (isNodeEvalBlocking(nodeResult)) {
            const violations = formatNodeEvalViolations(
              nodeResult,
              `DecisionNode ${input.scale} check blocked`,
            );
            const firstTaxonomy =
              recordedVerdict?.questions.failureOccurred.manifestedHazards[0]?.taxonomyId ??
              recordedVerdict?.questions.failureModesPresent.activeHazards[0]?.taxonomyId ??
              "F3.1";
            yield* anxiety
              .recordFailure({
                scope: "project",
                key: projectSlugForWorkspace(workspaceRoot),
                taxonomy: firstTaxonomy,
                title: `DecisionNode ${input.scale} ${nodeResult.outcome} on ${nodeId}`,
                cause: violations.join("; "),
                fix:
                  recordedVerdict?.agentRemediation ??
                  "Fix the flagged mismatch/hazard or split into finer child nodes.",
                link: `t3-thread://v2/${scope.environmentId}/${existing.threadId}`,
              })
              .pipe(Effect.ignore);
          }
          const prevSummary = summarizeGoldStandardRun(existing);
          const nextSummary = summarizeGoldStandardRun(nextRun);
          const isInvisibleSilent =
            nextSummary.invisible === true &&
            prevSummary.blockingNodeReason === null &&
            nextSummary.blockingNodeReason === null &&
            !isNodeEvalBlocking(nodeResult);
          if (nextRun !== existing) {
            yield* persist(nextRun, { silent: isInvisibleSilent });
          }
          return {
            run: nextRun,
            summary: nextSummary,
            nodeVerdict: recordedVerdict,
            nodeRollup:
              recordedVerdict?.rollup ?? rollupDecisionNodeVerdicts(nextRun.nodeVerdicts ?? []),
            nodeExitCode: nodeResult.exitCode,
            nodeDegradedLocal: nodeResult.degradedLocal,
            agentRemediation: recordedVerdict?.agentRemediation ?? null,
          };
        }),
      );
    }),

    evaluateActiveMilestoneNode: Effect.fn("GoldStandardService.evaluateActiveMilestoneNode")(
      function* (input) {
        if (!(yield* isGoldStandardEnabled) || anxiety === undefined) return null;
        yield* ensureDiskIndexLoaded;
        if (!(yield* isThreadActiveGoldStandard(input.threadId))) return null;
        const active = selectUnverifiedRunForThread(input.threadId);
        if (active === null) return null;
        const nodeId = `milestone:${input.checkpointId}`;
        const inflightKey = `${active.runId}:${nodeId}`;
        if (
          inFlightNodeEvaluations.has(inflightKey) ||
          (active.nodeVerdicts ?? []).some((v) => v.nodeId === nodeId)
        ) {
          return null;
        }
        inFlightNodeEvaluations.add(inflightKey);
        return yield* Effect.gen(function* () {
          const resolvedRoot = path.resolve(input.workspaceRoot);
          const realRoot = yield* fs.realPath(resolvedRoot).pipe(Effect.orElseSucceed(() => null));
          const existingFiles: Array<string> = [];
          const missingOrDeletedFiles: Array<string> = [...(input.deletedFiles ?? [])];
          const seenExisting = new Set<string>();
          const seenDeleted = new Set<string>(missingOrDeletedFiles);

          if (realRoot !== null) {
            for (const rawFile of input.files) {
              const trimmed = rawFile.trim();
              if (trimmed.length === 0 || trimmed.includes("\0")) continue;
              const candidate = path.resolve(realRoot, trimmed);
              const realCandidate = yield* fs
                .realPath(candidate)
                .pipe(Effect.orElseSucceed(() => null));
              if (realCandidate === null) {
                if (!seenDeleted.has(trimmed)) {
                  seenDeleted.add(trimmed);
                  missingOrDeletedFiles.push(trimmed);
                }
                continue;
              }
              const rel = path.relative(realRoot, realCandidate);
              if (
                rel.length === 0 ||
                rel === "." ||
                rel === ".." ||
                rel.startsWith(`..${path.sep}`) ||
                rel.startsWith("../") ||
                path.isAbsolute(rel)
              ) {
                continue;
              }
              const info = yield* fs.stat(realCandidate).pipe(Effect.orElseSucceed(() => null));
              if (info !== null && info.type === "File" && !seenExisting.has(rel)) {
                seenExisting.add(rel);
                existingFiles.push(rel);
              }
            }
          }

          if (existingFiles.length === 0 && missingOrDeletedFiles.length === 0) {
            return null;
          }

          const deletedSummary =
            missingOrDeletedFiles.length > 0
              ? `Deleted files in checkpoint:\n${missingOrDeletedFiles.map((f) => `- ${f}`).join("\n")}`
              : undefined;
          const stepStartedAt = yield* nowIso;
          const snapshotChildren = selectChildNodeVerdicts(active, "milestone");
          const nodeResult = yield* anxiety.evaluateNode({
            nodeId,
            parentNodeId: active.rootCellId,
            scale: "milestone",
            parentContract: buildParentContract(active),
            declaredIntent:
              input.declaredIntent?.trim() ||
              active.cells[active.rootCellId]?.claim ||
              `Checkpoint ${input.checkpointId}`,
            ...(existingFiles.length > 0 ? { files: existingFiles } : {}),
            ...(deletedSummary !== undefined ? { artifactContext: deletedSummary } : {}),
            filesEvaluated: [...existingFiles, ...missingOrDeletedFiles],
            childVerdicts: snapshotChildren,
            workspaceRoot: input.workspaceRoot,
            runId: active.runId,
            threadId: active.threadId,
            visibility: active.visibility ?? "invisible",
          });
          if (nodeResult === null || nodeResult.verdict === null) return null;

          return yield* withThreadLock(
            active.threadId,
            Effect.gen(function* () {
              const current = runs.get(active.runId);
              if (
                current === undefined ||
                isRunVerified(current) ||
                (current.nodeVerdicts ?? []).some((v) => v.nodeId === nodeId)
              ) {
                return null;
              }
              const latestChildren = selectChildNodeVerdicts(current, "milestone");
              const recorded = yield* recordNodeVerdictOnRun(
                current,
                nodeResult.verdict!,
                latestChildren,
                stepStartedAt,
              );
              const prevSummary = summarizeGoldStandardRun(current);
              const nextSummary = summarizeGoldStandardRun(recorded.state);
              const isInvisibleSilent =
                nextSummary.invisible === true &&
                prevSummary.blockingNodeReason === null &&
                nextSummary.blockingNodeReason === null &&
                !isNodeEvalBlocking(nodeResult);
              yield* persist(recorded.state, { silent: isInvisibleSilent });
              return recorded.verdict;
            }),
          );
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Background milestone DecisionNode evaluation failed", {
              threadId: input.threadId,
              checkpointId: input.checkpointId,
              cause,
            }).pipe(Effect.as(null)),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              inFlightNodeEvaluations.delete(inflightKey);
            }),
          ),
        );
      },
    ),

    evaluateActiveCommitNode: Effect.fn("GoldStandardService.evaluateActiveCommitNode")(
      function* (input) {
        if (!(yield* isGoldStandardEnabled) || anxiety === undefined) return null;
        if (!AnxietyBridge.isSafeGitRevision(input.commitSha)) return null;
        yield* ensureDiskIndexLoaded;
        const active =
          input.threadId !== undefined
            ? (yield* isThreadActiveGoldStandard(input.threadId))
              ? selectUnverifiedRunForThread(input.threadId)
              : null
            : yield* selectActiveRunForWorkspace(input.cwd);
        if (active === null) return null;
        const nodeId = `commit:${input.commitSha.slice(0, 12)}`;
        const inflightKey = `${active.runId}:${nodeId}`;
        if (
          inFlightNodeEvaluations.has(inflightKey) ||
          (active.nodeVerdicts ?? []).some((v) => v.nodeId === nodeId)
        ) {
          return null;
        }
        inFlightNodeEvaluations.add(inflightKey);
        return yield* Effect.gen(function* () {
          const stepStartedAt = yield* nowIso;
          const nodeResult = yield* anxiety.evaluateNode({
            nodeId,
            parentNodeId: active.rootCellId,
            scale: "commit",
            parentContract: buildParentContract(active),
            declaredIntent: input.subject.trim() || `Commit ${input.commitSha.slice(0, 12)}`,
            commit: input.commitSha,
            workspaceRoot: input.cwd,
            runId: active.runId,
            threadId: active.threadId,
            visibility: active.visibility ?? "invisible",
          });
          if (nodeResult === null || nodeResult.verdict === null) return null;

          return yield* withThreadLock(
            active.threadId,
            Effect.gen(function* () {
              const current = runs.get(active.runId);
              if (
                current === undefined ||
                isRunVerified(current) ||
                (current.nodeVerdicts ?? []).some((v) => v.nodeId === nodeId)
              ) {
                return null;
              }
              const recorded = yield* recordNodeVerdictOnRun(
                current,
                nodeResult.verdict!,
                [],
                stepStartedAt,
              );
              const prevSummary = summarizeGoldStandardRun(current);
              const nextSummary = summarizeGoldStandardRun(recorded.state);
              const isInvisibleSilent =
                nextSummary.invisible === true &&
                prevSummary.blockingNodeReason === null &&
                nextSummary.blockingNodeReason === null &&
                !isNodeEvalBlocking(nodeResult);
              yield* persist(recorded.state, { silent: isInvisibleSilent });
              return recorded.verdict;
            }),
          );
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Background commit DecisionNode evaluation failed", {
              cwd: input.cwd,
              commitSha: input.commitSha,
              threadId: input.threadId,
              cause,
            }).pipe(Effect.as(null)),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              inFlightNodeEvaluations.delete(inflightKey);
            }),
          ),
        );
      },
    ),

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
          if (anxiety !== undefined) {
            yield* anxiety.markMitosis(input.runId, result.value.childIds).pipe(Effect.ignore);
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

          const candidateSha256 = canonicalSha256({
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

          for (const evPath of input.evidencePaths ?? []) {
            const exists = yield* fs.exists(evPath).pipe(Effect.orElseSucceed(() => false));
            if (!exists) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `Declared evidence path does not exist on disk: ${evPath}`,
              });
            }
          }

          const withArtifacts = yield* appendExternalArtifacts(refreshed, input.externalArtifacts);

          const sealed = yield* appendReceipt(withArtifacts, {
            eventKind: "seal",
            label: `Sealed recomposition for ${input.cellId}`,
            payload: { cellId: input.cellId, candidateSha256 },
            capturedAt: stepStartedAt,
            enforceLagOnAppend: false,
          });
          const began = beginCellEvaluationAttempt(sealed, {
            cellId: input.cellId,
            summary: trimmedSummary,
            candidateSha256,
            evidencePaths: input.evidencePaths,
            lastRecomposeChildrenDigest: childrenDigest,
            now: stepStartedAt,
          });
          if (!began.ok) {
            return yield* formatMutationError(began.error);
          }
          yield* persist(began.value.state);

          const workspaceRoot =
            anxiety !== undefined
              ? yield* resolveWorkspaceRoot(began.value.state.threadId)
              : defaultWorkspaceRoot;
          const recomposeNodeScale: DecisionNodeScale =
            input.cellId === began.value.state.rootCellId ? "plan" : "milestone";
          const recomposeChildVerdicts = selectChildNodeVerdicts(
            began.value.state,
            recomposeNodeScale,
          );
          const [routes, anxietyEval, nodeEval] = yield* Effect.all(
            [
              activeRunner.runTriRouteJudges(
                scope,
                began.value.state,
                parent,
                trimmedSummary,
                input.evidencePaths ?? [],
                candidateSha256,
              ),
              anxiety !== undefined
                ? anxiety.runGate(
                    "evaluate",
                    buildAnxietyGateInput(began.value.state, workspaceRoot, {
                      summary: trimmedSummary,
                      candidateSha256,
                    }),
                  )
                : Effect.succeed(null),
              anxiety !== undefined
                ? anxiety.evaluateNode({
                    nodeId: `${recomposeNodeScale}:${input.cellId}:r${began.value.attemptNumber}`,
                    parentNodeId: parent.parentId,
                    scale: recomposeNodeScale,
                    parentContract: buildParentContract(began.value.state),
                    declaredIntent: `${parent.claim}\n\n${trimmedSummary}`,
                    artifactContext: [
                      trimmedSummary,
                      ...(input.evidencePaths ?? []).map((p) => `evidence: ${p}`),
                    ].join("\n"),
                    filesEvaluated: input.evidencePaths ?? [],
                    childVerdicts: recomposeChildVerdicts,
                    workspaceRoot,
                    runId: began.value.state.runId,
                    threadId: began.value.state.threadId,
                    visibility: began.value.state.visibility ?? "invisible",
                  })
                : Effect.succeed(null),
            ],
            { concurrency: "unbounded" },
          );
          yield* verifyRouteWitnesses(
            began.value.state.threadId,
            routes,
            input.verifyWitnessThread,
          );
          const now = yield* nowIso;
          let prepared = applyIdeas(began.value.state, input.ideas, now);
          const evalArtifacts = anxietyEval?.verdict?.externalArtifacts ?? [];
          if (evalArtifacts.length > 0) {
            prepared = yield* appendExternalArtifacts(prepared, evalArtifacts).pipe(
              Effect.orElseSucceed(() => prepared),
            );
          }
          if (nodeEval?.verdict != null) {
            const recordedNode = yield* recordNodeVerdictOnRun(
              prepared,
              nodeEval.verdict,
              recomposeChildVerdicts,
              stepStartedAt,
            );
            prepared = recordedNode.state;
          }
          const result = finalizeCellEvaluationAttempt(prepared, {
            cellId: input.cellId,
            attemptNumber: began.value.attemptNumber,
            summary: trimmedSummary,
            decisionInput: {
              predicateA: prepared.predicateA,
              predicateB: prepared.predicateB,
              compositePredicate: prepared.compositePredicate,
              routes,
            },
            evidencePaths: input.evidencePaths,
            lastRecomposeChildrenDigest: childrenDigest,
            now,
          });
          if (!result.ok) {
            return yield* formatMutationError(result.error);
          }
          let finalState = result.value.state;
          let finalVerdict = result.value.verdict;
          const gateBlocked = isAnxietyBlocking(anxietyEval) && anxietyEval !== null;
          const nodeBlocked = isNodeEvalBlocking(nodeEval) && nodeEval !== null;
          if (gateBlocked || nodeBlocked) {
            const gateViolations = gateBlocked
              ? formatAnxietyViolations(anxietyEval, "Anxiety recompose gate blocked verification")
              : [];
            const nodeViolations = nodeBlocked
              ? formatNodeEvalViolations(
                  nodeEval,
                  "DecisionNode recompose evaluation blocked verification",
                )
              : [];
            const allViolations = [...gateViolations, ...nodeViolations];
            const existingRoutes =
              finalVerdict._tag === "MitosisRequired" ? finalVerdict.failingRoutes : [];
            const extraRoutes = [
              ...(gateBlocked ? ["anxiety:main-screen"] : []),
              ...(nodeBlocked ? ["anxiety:decision-node"] : []),
            ];
            const forcedVerdict: TriRouteDecisionVerdict = {
              _tag: "MitosisRequired",
              reason: "anxiety_gate_blocked",
              failingRoutes: [...new Set([...existingRoutes, ...extraRoutes])],
              detail:
                finalVerdict._tag === "MitosisRequired"
                  ? `${finalVerdict.detail} | Anxiety gate: ${allViolations.join("; ")}`
                  : `Anxiety gate blocked recomposition: ${allViolations.join("; ")}`,
            };
            const targetCell = finalState.cells[input.cellId];
            if (targetCell !== undefined) {
              const updatedHistory = targetCell.history.map((attempt) =>
                attempt.attemptNumber === began.value.attemptNumber
                  ? { ...attempt, verdict: forcedVerdict }
                  : attempt,
              );
              finalState = {
                ...finalState,
                phase: "decomposing",
                cells: {
                  ...finalState.cells,
                  [input.cellId]: {
                    ...targetCell,
                    status: "mitosis",
                    decision: forcedVerdict,
                    history: updatedHistory,
                  },
                },
                metaAudit: null,
                updatedAt: now,
              };
            }
            finalVerdict = forcedVerdict;
          }
          if (anxiety !== undefined && finalVerdict._tag === "MitosisRequired") {
            yield* anxiety
              .recordFailure({
                scope: "project",
                key: projectSlugForWorkspace(workspaceRoot),
                taxonomy: taxonomyForMitosisReason(finalVerdict.reason, anxietyEval),
                title: `Gold Standard recompose mitosis on ${input.cellId} (${finalVerdict.reason})`,
                cause: finalVerdict.detail,
                fix: "Decompose and re-verify child cells before recomposing.",
                link: `t3-thread://v2/${scope.environmentId}/${finalState.threadId}`,
              })
              .pipe(Effect.ignore);
          }
          const withReceipt = yield* appendReceipt(finalState, {
            eventKind: "recompose",
            label: `Recomposed ${input.cellId}: ${finalVerdict._tag}`,
            payload: { cellId: input.cellId, verdict: finalVerdict, candidateSha256 },
            capturedAt: stepStartedAt,
            enforceLagOnAppend: false,
          });
          yield* persist(withReceipt);
          return {
            run: withReceipt,
            verdict: finalVerdict,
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
          // Strict side1/side2 isolation law: Anxiety's intake/understand/sketches/evaluate files
          // belong strictly to side1Inputs (never side2Inputs).
          const anxietySide1Paths = collectAnxietySide1Paths(prepared);
          const effectiveSide1Inputs = [...new Set([...side1Inputs, ...anxietySide1Paths])];

          // F8: Declared side1Inputs / side2Inputs cannot be invented nonexistent paths.
          const missingSidePaths: Array<string> = [];
          for (const declaredPath of [...side1Inputs, ...side2Inputs]) {
            const exists = yield* fs.exists(declaredPath).pipe(Effect.orElseSucceed(() => false));
            if (!exists) missingSidePaths.push(declaredPath);
          }

          const runnerAudit = yield* activeRunner.auditChildThreadsAndMetaJudge(
            scope,
            prepared,
            effectiveSide1Inputs,
            side2Inputs,
          );

          const hasRealChildVerification =
            runnerAudit.childChecks.length > 0 &&
            runnerAudit.childChecks.every(
              (check) => check.isolated && check.forbiddenHits.length === 0,
            );

          const rawIsolation = verifyAuditIsolation({
            side1Inputs: effectiveSide1Inputs,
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
          const isolation =
            missingSidePaths.length === 0
              ? rawIsolation
              : {
                  ...rawIsolation,
                  disjoint: false,
                  overlappingInputs: [
                    ...rawIsolation.overlappingInputs,
                    ...missingSidePaths.map((p) => `missing_declared_path:${p}`),
                  ],
                };

          const outcome = runAuditOfAuditing(prepared, {
            isolation,
            canary: deriveCanaryFromRun(prepared) ?? undefined,
            metaAuditor: runnerAudit.metaAuditor,
            maxAllowedLagSeconds: maxReceiptLagSeconds,
            now,
          });

          const workspaceRoot =
            anxiety !== undefined
              ? yield* resolveWorkspaceRoot(prepared.threadId)
              : defaultWorkspaceRoot;
          const auditChildVerdicts = selectChildNodeVerdicts(prepared, "plan");
          const [anxietyAudit, planNodeEval] = yield* Effect.all(
            [
              anxiety !== undefined
                ? anxiety.runGate(
                    "audit",
                    buildAnxietyGateInput(prepared, workspaceRoot, {
                      side1Inputs: [
                        ...new Set([...effectiveSide1Inputs, ...runnerAudit.childSide1Paths]),
                      ],
                      side2Inputs: [...new Set([...side2Inputs, ...runnerAudit.childSide2Paths])],
                    }),
                  )
                : Effect.succeed(null),
              anxiety !== undefined
                ? anxiety.evaluateNode({
                    nodeId: `plan:${prepared.runId}:audit`,
                    parentNodeId: null,
                    scale: "plan",
                    parentContract: buildParentContract(prepared),
                    declaredIntent:
                      `${prepared.cells[prepared.rootCellId]?.claim ?? prepared.runId}\n\n${prepared.cells[prepared.rootCellId]?.summary ?? ""}`.trim(),
                    artifactContext: prepared.cells[prepared.rootCellId]?.summary ?? "",
                    childVerdicts: auditChildVerdicts,
                    workspaceRoot,
                    runId: prepared.runId,
                    threadId: prepared.threadId,
                    visibility: prepared.visibility ?? "invisible",
                  })
                : Effect.succeed(null),
            ],
            { concurrency: "unbounded" },
          );

          let finalReport = outcome.report;
          let finalPhase = outcome.state.phase;
          let finalHistory = outcome.state.metaAuditHistory;

          const extraAuditViolations: Array<string> = [];
          if (isAnxietyAuditFailed(anxietyAudit) && anxietyAudit !== null) {
            extraAuditViolations.push(
              ...formatAnxietyViolations(anxietyAudit, "Anxiety audit gate blocked verification"),
            );
          }
          if (isNodeEvalBlocking(planNodeEval) && planNodeEval !== null) {
            extraAuditViolations.push(
              planNodeEval.verdict !== null
                ? formatBlockingNodeReason(planNodeEval.verdict)
                : "Plan-scale verification check blocked verification.",
            );
          } else if (
            planNodeEval === null ||
            planNodeEval.outcome !== "pass" ||
            planNodeEval.verdict === null
          ) {
            const unresolvedNodes = findUnresolvedBlockingNodeVerdicts(prepared);
            for (const unresolved of unresolvedNodes) {
              extraAuditViolations.push(
                `Unresolved ${unresolved.scale} check: ${formatBlockingNodeReason(unresolved)}`,
              );
            }
          }

          if (extraAuditViolations.length > 0) {
            finalReport = {
              ...outcome.report,
              passed: false,
              violations: [...new Set([...outcome.report.violations, ...extraAuditViolations])],
            };
            finalPhase = "meta_auditing";
            finalHistory = [...outcome.state.metaAuditHistory.slice(0, -1), finalReport];
          }

          if (anxiety !== undefined && !finalReport.passed) {
            yield* anxiety
              .recordFailure({
                scope: "project",
                key: projectSlugForWorkspace(workspaceRoot),
                taxonomy: "F6.1",
                title: `Gold Standard meta-audit failed on ${prepared.runId}`,
                cause: finalReport.violations.slice(0, 3).join("; ") || "Meta-audit failed",
                fix: "Resolve every reported audit violation before re-auditing.",
                link: `t3-thread://v2/${scope.environmentId}/${prepared.threadId}`,
              })
              .pipe(Effect.ignore);
          }

          // Append audit.json and plan node verdict strictly AFTER verifyAuditIsolation completes.
          let stateAfterAudit = outcome.state;
          if (planNodeEval?.verdict != null) {
            const recordedPlanNode = yield* recordNodeVerdictOnRun(
              stateAfterAudit,
              planNodeEval.verdict,
              auditChildVerdicts,
              stepStartedAt,
            );
            stateAfterAudit = recordedPlanNode.state;
          }
          const auditArtifacts = anxietyAudit?.verdict?.externalArtifacts ?? [];
          if (auditArtifacts.length > 0 && !isAnxietyAuditFailed(anxietyAudit)) {
            stateAfterAudit = yield* appendExternalArtifacts(stateAfterAudit, auditArtifacts).pipe(
              Effect.orElseSucceed(() => stateAfterAudit),
            );
          }

          const withReceipt = yield* appendReceipt(stateAfterAudit, {
            eventKind: "audit",
            label: `Meta-audit ${finalReport.passed ? "PASSED" : "FAILED"} (${finalReport.violations.length} violations)`,
            payload: finalReport,
            capturedAt: stepStartedAt,
            enforceLagOnAppend: false,
          });
          const finalized = {
            ...withReceipt,
            phase: finalPhase,
            metaAudit: finalReport,
            metaAuditHistory: finalHistory,
            lastFailedAuditTargetDigest: finalReport.passed
              ? null
              : computeAuditTargetDigest(withReceipt),
          };
          yield* persist(finalized);
          return {
            run: finalized,
            report: finalReport,
            summary: summarizeGoldStandardRun(finalized),
          };
        }),
      );
    }),

    status: Effect.fn("GoldStandardService.status")(function* (scope, input) {
      yield* requireGoldStandardEnabled;
      const run = yield* loadAuthorizedRun(scope, input.runId);
      const summary = yield* summarizeWithLiveSourceCheck(run);
      return { run, summary, roster: GOLD_STANDARD_TIER_LADDER };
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
