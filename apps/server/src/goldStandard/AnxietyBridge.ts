import * as NodeOS from "node:os";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DecisionNodeScale,
  DecisionNodeVerdict,
  DecisionNodeVisibility,
  type DecisionNodeOutcome,
} from "@t3tools/contracts/goldStandard";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ProcessRunner from "../processRunner.ts";

export type AnxietyGateHook = "intake" | "understand" | "evaluate" | "audit";

export const AnxietyExternalArtifactSchema = Schema.Struct({
  label: Schema.String,
  pathOrUri: Schema.String,
});
export type AnxietyExternalArtifact = typeof AnxietyExternalArtifactSchema.Type;

export const AnxietyGateVerdictSchema = Schema.Struct({
  schemaVersion: Schema.Number,
  ok: Schema.Boolean,
  verdict: Schema.Literals(["pass", "block", "mitosis"]),
  anxietyRunId: Schema.String,
  milestone: Schema.String,
  hook: Schema.String,
  gateToken: Schema.Struct({
    milestone: Schema.String,
    tokenSha256: Schema.String,
    priorTokenSha256: Schema.NullOr(Schema.String),
    backendMode: Schema.String,
  }),
  elapsedMs: Schema.Number,
  creditsUsd: Schema.Number,
  domains: Schema.Array(Schema.String),
  projectSlug: Schema.String,
  thermostat: Schema.Struct({
    engine_mode: Schema.String,
    p_misinterpretation: Schema.Number,
    expected_blast_radius: Schema.Number,
    actionability_kappa: Schema.Number,
    anxiety_signal: Schema.Number,
    joy_signal: Schema.Number,
    balance_score: Schema.Number,
    regime: Schema.String,
    recommended_action: Schema.String,
    epistemic_alarm: Schema.Boolean,
    joy_override_applied: Schema.Boolean,
  }),
  memoryHits: Schema.Array(
    Schema.Struct({
      memoryId: Schema.NullOr(Schema.String),
      taxonomyId: Schema.NullOr(Schema.String),
      score: Schema.Number,
      title: Schema.NullOr(Schema.String),
    }),
  ),
  activeChecks: Schema.Array(
    Schema.Struct({
      check_id: Schema.String,
      title: Schema.String,
      taxonomy_id: Schema.String,
      tier: Schema.String,
      expected_latency_ms: Schema.Number,
      predicate: Schema.String,
    }),
  ),
  fractalDepthReached: Schema.Number,
  violations: Schema.Array(Schema.String),
  anxietySketchAscii: Schema.String,
  joySketchAscii: Schema.String,
  mainScreenAscii77: Schema.String,
  externalArtifacts: Schema.Array(AnxietyExternalArtifactSchema),
});
export type AnxietyGateVerdict = typeof AnxietyGateVerdictSchema.Type;

const AnxietyContractErrorSchema = Schema.Struct({
  schemaVersion: Schema.optional(Schema.Number),
  ok: Schema.Literal(false),
  verdict: Schema.optional(Schema.String),
  errorCode: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
});

const AnxietyDryRunResponseSchema = Schema.Struct({
  schemaVersion: Schema.optional(Schema.Number),
  ok: Schema.Literal(true),
  status: Schema.Literal("dry_run"),
});

const SAFE_GIT_REVISION_RE = /^[A-Za-z0-9._/~^+-]+$/;

/** Validates a git commit or revision range to prevent git option/flag injection. */
export function isSafeGitRevision(value: string): boolean {
  if (value.length === 0 || value.length > 256) return false;
  if (value.startsWith("-") || /(?:^|\.\.)-/.test(value)) return false;
  return SAFE_GIT_REVISION_RE.test(value);
}

export type WorkspaceRegularFilesResult =
  | { readonly ok: true; readonly relativeFiles: ReadonlyArray<string> }
  | { readonly ok: false; readonly rejectedPath: string; readonly reason: string };

/** Resolves and verifies that every file is an existing regular file contained inside workspaceRoot. */
export const validateWorkspaceRegularFiles = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  workspaceRoot: string,
  files: ReadonlyArray<string>,
): Effect.fn.Return<WorkspaceRegularFilesResult> {
  if (files.length === 0) {
    return { ok: true, relativeFiles: [] };
  }
  const resolvedRoot = path.resolve(workspaceRoot);
  const realRoot = yield* fs.realPath(resolvedRoot).pipe(Effect.orElseSucceed(() => null));
  if (realRoot === null) {
    return {
      ok: false,
      rejectedPath: workspaceRoot,
      reason: "workspace root does not exist",
    };
  }
  const relativeFiles: Array<string> = [];
  const seen = new Set<string>();
  for (const rawFile of files) {
    const trimmed = rawFile.trim();
    if (trimmed.length === 0 || trimmed.includes("\0")) {
      return {
        ok: false,
        rejectedPath: rawFile,
        reason: "file path is empty or invalid",
      };
    }
    const candidate = path.resolve(realRoot, trimmed);
    const realCandidate = yield* fs.realPath(candidate).pipe(Effect.orElseSucceed(() => null));
    if (realCandidate === null) {
      return {
        ok: false,
        rejectedPath: rawFile,
        reason: "file does not exist",
      };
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
      return {
        ok: false,
        rejectedPath: rawFile,
        reason: "file escapes workspace root",
      };
    }
    const info = yield* fs.stat(realCandidate).pipe(Effect.orElseSucceed(() => null));
    if (info === null || info.type !== "File") {
      return {
        ok: false,
        rejectedPath: rawFile,
        reason: "path is not a regular file",
      };
    }
    if (!seen.has(rel)) {
      seen.add(rel);
      relativeFiles.push(rel);
    }
  }
  return { ok: true, relativeFiles };
});

const AnxietyGateInputSchema = Schema.Struct({
  runId: Schema.String,
  threadId: Schema.String,
  workspaceRoot: Schema.String,
  rootClaim: Schema.String,
  summary: Schema.optional(Schema.String),
  source: Schema.optional(
    Schema.Struct({
      sourceDigest: Schema.String,
      messages: Schema.Array(Schema.Struct({ text: Schema.String })),
    }),
  ),
  ideas: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        quote: Schema.optional(Schema.String),
      }),
    ),
  ),
  candidateSha256: Schema.optional(Schema.String),
  side1Inputs: Schema.optional(Schema.Array(Schema.String)),
  side2Inputs: Schema.optional(Schema.Array(Schema.String)),
});

const DecisionNodeInputSchema = Schema.Struct({
  nodeId: Schema.optional(Schema.String),
  parentNodeId: Schema.optional(Schema.NullOr(Schema.String)),
  scale: DecisionNodeScale,
  parentContract: Schema.optional(Schema.String),
  declaredIntent: Schema.optional(Schema.String),
  artifactContext: Schema.optional(Schema.String),
  filesEvaluated: Schema.optional(Schema.Array(Schema.String)),
  staged: Schema.optional(Schema.Boolean),
  commit: Schema.optional(Schema.String),
  range: Schema.optional(Schema.String),
  files: Schema.optional(Schema.Array(Schema.String)),
  childVerdicts: Schema.optional(Schema.Array(DecisionNodeVerdict)),
  declaredRisks: Schema.optional(Schema.Array(Schema.String)),
  domains: Schema.optional(Schema.Array(Schema.String)),
  projectSlug: Schema.optional(Schema.String),
  workspaceRoot: Schema.optional(Schema.String),
  runId: Schema.optional(Schema.String),
  threadId: Schema.optional(Schema.String),
  visibility: Schema.optional(DecisionNodeVisibility),
});

const encodeGateInput = Schema.encodeSync(Schema.fromJsonString(AnxietyGateInputSchema));
const encodeNodeInput = Schema.encodeSync(Schema.fromJsonString(DecisionNodeInputSchema));
const decodeVerdictOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(AnxietyGateVerdictSchema),
);
const decodeNodeVerdictOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(DecisionNodeVerdict),
);
const decodeContractErrorOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(AnxietyContractErrorSchema),
);
const decodeDryRunOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(AnxietyDryRunResponseSchema),
);

function decodeLastJsonLine<A>(
  raw: string,
  decode: (input: string) => Option.Option<A>,
): Option.Option<A> {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return Option.none();
  const direct = decode(trimmed);
  if (Option.isSome(direct)) return direct;
  const lines = trimmed.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim() ?? "";
    if (!line.startsWith("{")) continue;
    const candidate = decode(line);
    if (Option.isSome(candidate)) return candidate;
  }
  return Option.none();
}

export interface AnxietyGateInput {
  readonly runId: string;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string;
  readonly rootClaim: string;
  readonly summary?: string | undefined;
  readonly source?:
    | {
        readonly sourceDigest: string;
        readonly messages: ReadonlyArray<{ readonly text: string }>;
      }
    | undefined;
  readonly ideas?:
    | ReadonlyArray<{ readonly id: string; readonly quote?: string | undefined }>
    | undefined;
  readonly candidateSha256?: string | undefined;
  readonly side1Inputs?: ReadonlyArray<string> | undefined;
  readonly side2Inputs?: ReadonlyArray<string> | undefined;
}

export interface DecisionNodeInput {
  readonly nodeId?: string | undefined;
  readonly parentNodeId?: string | null | undefined;
  readonly scale: DecisionNodeScale;
  readonly parentContract?: string | undefined;
  readonly declaredIntent?: string | undefined;
  readonly artifactContext?: string | undefined;
  readonly filesEvaluated?: ReadonlyArray<string> | undefined;
  readonly staged?: boolean | undefined;
  readonly commit?: string | undefined;
  readonly range?: string | undefined;
  readonly files?: ReadonlyArray<string> | undefined;
  readonly childVerdicts?: ReadonlyArray<DecisionNodeVerdict> | undefined;
  readonly declaredRisks?: ReadonlyArray<string> | undefined;
  readonly domains?: ReadonlyArray<string> | undefined;
  readonly projectSlug?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly runId?: string | undefined;
  readonly threadId?: ThreadId | undefined;
  readonly visibility?: DecisionNodeVisibility | undefined;
}

export interface DecisionNodeEvalResult {
  readonly exitCode: number;
  readonly outcome: DecisionNodeOutcome | "contract_error";
  readonly degradedLocal: boolean;
  readonly verdict: DecisionNodeVerdict | null;
  readonly errorMessage: string | null;
}

export interface AnxietyGateResult {
  readonly exitCode: number;
  readonly degradedLocal: boolean;
  readonly verdict: AnxietyGateVerdict | null;
  readonly errorMessage: string | null;
}

export interface AnxietyMemoryRecordInput {
  readonly scope: "project" | "domain" | "global";
  readonly key: string;
  readonly taxonomy: string;
  readonly title: string;
  readonly cause: string;
  readonly fix: string;
  readonly link?: string | undefined;
}

export interface AnxietyBridgeShape {
  readonly runGate: (
    hook: AnxietyGateHook,
    input: AnxietyGateInput,
  ) => Effect.Effect<AnxietyGateResult | null>;
  readonly evaluateNode: (input: DecisionNodeInput) => Effect.Effect<DecisionNodeEvalResult | null>;
  readonly reopenRun: (runId: string, reason: string) => Effect.Effect<boolean>;
  readonly markMitosis: (runId: string, childIds: ReadonlyArray<string>) => Effect.Effect<boolean>;
  readonly recordFailure: (input: AnxietyMemoryRecordInput) => Effect.Effect<boolean>;
}

export class AnxietyBridge extends Context.Service<AnxietyBridge, AnxietyBridgeShape>()(
  "t3/goldStandard/AnxietyBridge",
) {}

export interface AnxietyBridgeOptions {
  readonly binPath?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  /** Test-only toggle appending `--dry-run` to `anxiety decide node` so real-CLI tests spend $0. */
  readonly dryRunNode?: boolean | undefined;
}

const GATE_TIMEOUT = "10 seconds";
const NODE_EVAL_TIMEOUT = "15 seconds";
const HELPER_TIMEOUT = "5 seconds";
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_CONCURRENT_NODE_EVALS = 4;

export const makeAnxietyBridge = Effect.fn("AnxietyBridge.make")(function* (
  options?: AnxietyBridgeOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const nodeEvalSemaphore = yield* Semaphore.make(MAX_CONCURRENT_NODE_EVALS);

  const configuredT3Bin = yield* Config.String("T3CODE_ANXIETY_BIN").pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const configuredAnxietyBin = yield* Config.String("ANXIETY_BIN").pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const configuredPathEnv = yield* Config.String("PATH").pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const pathDelimiter = path.sep === "\\" ? ";" : ":";

  const resolveBinPath = Effect.fnUntraced(function* (): Effect.fn.Return<string | null> {
    // Explicit override (used by tests to pin a specific binary or test missing-binary fallback).
    const explicitBin = options?.binPath?.trim();
    if (explicitBin && explicitBin.length > 0) {
      return (yield* fs.exists(explicitBin).pipe(Effect.orElseSucceed(() => false)))
        ? explicitBin
        : null;
    }

    const candidates: Array<string> = [];
    const envT3Bin =
      options?.env?.T3CODE_ANXIETY_BIN?.trim() || Option.getOrUndefined(configuredT3Bin)?.trim();
    if (envT3Bin && envT3Bin.length > 0) candidates.push(envT3Bin);

    const envAnxietyBin =
      options?.env?.ANXIETY_BIN?.trim() || Option.getOrUndefined(configuredAnxietyBin)?.trim();
    if (envAnxietyBin && envAnxietyBin.length > 0) candidates.push(envAnxietyBin);

    const pathEnv = options?.env?.PATH ?? Option.getOrUndefined(configuredPathEnv) ?? "";
    for (const dir of pathEnv.split(pathDelimiter)) {
      const trimmedDir = dir.trim();
      if (trimmedDir.length === 0) continue;
      candidates.push(path.join(trimmedDir, "anxiety"));
    }

    candidates.push(path.join(NodeOS.homedir(), ".local", "bin", "anxiety"));

    const seen = new Set<string>();
    for (const candidate of candidates) {
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
        return candidate;
      }
    }
    return null;
  });

  const runGate: AnxietyBridgeShape["runGate"] = Effect.fn("AnxietyBridge.runGate")(
    function* (hook, input) {
      const binPath = yield* resolveBinPath();
      if (binPath === null) {
        return null;
      }
      const output = yield* processRunner
        .run({
          command: binPath,
          args: ["gate", hook, "--json"],
          cwd: input.workspaceRoot,
          stdin: encodeGateInput(input),
          ...(options?.env !== undefined ? { env: options.env } : {}),
          timeout: GATE_TIMEOUT,
          timeoutBehavior: "timedOutResult",
          outputMode: "truncate",
          maxOutputBytes: MAX_OUTPUT_BYTES,
        })
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Anxiety gate subprocess failed", {
              hook,
              runId: input.runId,
              error: error.message,
            }).pipe(Effect.as(null)),
          ),
        );
      if (output === null || output.timedOut || output.code === null) {
        return null;
      }
      const exitCode = Number(output.code);
      const trimmedStdout = output.stdout.trim();
      const decodedVerdict = decodeLastJsonLine(trimmedStdout, decodeVerdictOption);
      if (Option.isSome(decodedVerdict)) {
        const verdict = decodedVerdict.value;
        return {
          exitCode,
          degradedLocal: exitCode === 75 || verdict.gateToken.backendMode === "degraded_local_ydf",
          verdict,
          errorMessage: verdict.violations.length > 0 ? verdict.violations.join("; ") : null,
        };
      }
      const decodedContractError = decodeLastJsonLine(trimmedStdout, decodeContractErrorOption);
      const errorMessage = Option.isSome(decodedContractError)
        ? [decodedContractError.value.errorCode, decodedContractError.value.message]
            .filter((part): part is string => typeof part === "string" && part.length > 0)
            .join(": ")
        : output.stderr.trim() || trimmedStdout.slice(0, 400) || `anxiety exited ${exitCode}`;

      return {
        exitCode,
        degradedLocal: exitCode === 75,
        verdict: null,
        errorMessage,
      };
    },
  );

  const evaluateNode: AnxietyBridgeShape["evaluateNode"] = Effect.fn("AnxietyBridge.evaluateNode")(
    function* (input) {
      if (input.commit !== undefined && !isSafeGitRevision(input.commit)) {
        return {
          exitCode: 4,
          outcome: "contract_error" as const,
          degradedLocal: false,
          verdict: null,
          errorMessage: `Invalid git commit reference: ${input.commit}`,
        };
      }
      if (input.range !== undefined && !isSafeGitRevision(input.range)) {
        return {
          exitCode: 4,
          outcome: "contract_error" as const,
          degradedLocal: false,
          verdict: null,
          errorMessage: `Invalid git range reference: ${input.range}`,
        };
      }
      let sanitizedFiles: ReadonlyArray<string> | undefined = input.files;
      if (input.files !== undefined && input.files.length > 0) {
        if (!input.workspaceRoot) {
          return {
            exitCode: 4,
            outcome: "contract_error" as const,
            degradedLocal: false,
            verdict: null,
            errorMessage: "workspaceRoot is required when evaluating explicit files.",
          };
        }
        const fileCheck = yield* validateWorkspaceRegularFiles(
          fs,
          path,
          input.workspaceRoot,
          input.files,
        );
        if (!fileCheck.ok) {
          return {
            exitCode: 4,
            outcome: "contract_error" as const,
            degradedLocal: false,
            verdict: null,
            errorMessage: `Invalid file path "${fileCheck.rejectedPath}": ${fileCheck.reason}`,
          };
        }
        sanitizedFiles = fileCheck.relativeFiles;
      }

      const binPath = yield* resolveBinPath();
      if (binPath === null) {
        return null;
      }
      const visibility = input.visibility ?? "invisible";
      const args = [
        "decide",
        "node",
        ...(visibility === "invisible" ? ["--invisible"] : []),
        "--json",
        "--strict",
        "--require-online",
        ...(options?.dryRunNode === true ? ["--dry-run"] : []),
      ];
      const payload = encodeNodeInput({
        ...input,
        ...(sanitizedFiles !== undefined ? { files: sanitizedFiles } : {}),
        visibility,
      });

      const output = yield* nodeEvalSemaphore.withPermits(1)(
        processRunner
          .run({
            command: binPath,
            args,
            ...(input.workspaceRoot ? { cwd: input.workspaceRoot } : {}),
            stdin: payload,
            ...(options?.env !== undefined ? { env: options.env } : {}),
            timeout: NODE_EVAL_TIMEOUT,
            timeoutBehavior: "timedOutResult",
            outputMode: "truncate",
            maxOutputBytes: MAX_OUTPUT_BYTES,
          })
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("Anxiety decide node subprocess failed", {
                scale: input.scale,
                nodeId: input.nodeId,
                runId: input.runId,
                error: error.message,
              }).pipe(Effect.as(null)),
            ),
          ),
      );
      if (output === null || output.timedOut || output.code === null) {
        return null;
      }

      const exitCode = Number(output.code);
      const trimmedStdout = output.stdout.trim();
      const decodedVerdict = decodeLastJsonLine(trimmedStdout, decodeNodeVerdictOption);
      if (Option.isSome(decodedVerdict)) {
        const verdict = decodedVerdict.value;
        const outcome: DecisionNodeOutcome =
          exitCode === 75
            ? "offline"
            : exitCode === 2
              ? "block"
              : exitCode === 3
                ? "unproved"
                : verdict.verdict;
        const degradedLocal =
          exitCode === 75 ||
          verdict.degradedLocal ||
          verdict.backendMode === "degraded_local_ydf" ||
          outcome === "offline";
        const errorMessage =
          outcome === "pass"
            ? null
            : verdict.userNotice?.trim() ||
              verdict.blockingReasons.filter((reason) => reason.trim().length > 0).join("; ") ||
              null;
        return {
          exitCode,
          outcome,
          degradedLocal,
          verdict,
          errorMessage,
        };
      }

      if (options?.dryRunNode === true && exitCode === 0) {
        const decodedDryRun = decodeLastJsonLine(trimmedStdout, decodeDryRunOption);
        if (Option.isSome(decodedDryRun)) {
          return {
            exitCode: 0,
            outcome: "pass" as const,
            degradedLocal: false,
            verdict: null,
            errorMessage: null,
          };
        }
      }

      const decodedContractError = decodeLastJsonLine(trimmedStdout, decodeContractErrorOption);
      const errorMessage = Option.isSome(decodedContractError)
        ? [decodedContractError.value.errorCode, decodedContractError.value.message]
            .filter((part): part is string => typeof part === "string" && part.length > 0)
            .join(": ")
        : output.stderr.trim() ||
          trimmedStdout.slice(0, 400) ||
          (exitCode === 0
            ? "anxiety decide node exited 0 without a valid DecisionNodeVerdict JSON payload"
            : `anxiety decide node exited ${exitCode}`);

      const outcome: DecisionNodeEvalResult["outcome"] =
        exitCode === 75
          ? "offline"
          : exitCode === 2
            ? "block"
            : exitCode === 3
              ? "unproved"
              : "contract_error";

      return {
        exitCode,
        outcome,
        degradedLocal: exitCode === 75,
        verdict: null,
        errorMessage,
      };
    },
  );

  const reopenRun: AnxietyBridgeShape["reopenRun"] = Effect.fn("AnxietyBridge.reopenRun")(
    function* (runId, reason) {
      const binPath = yield* resolveBinPath();
      if (binPath === null) return false;
      const output = yield* processRunner
        .run({
          command: binPath,
          args: ["state", "reopen", "--run", runId, "--reason", reason, "--json"],
          ...(options?.env !== undefined ? { env: options.env } : {}),
          timeout: HELPER_TIMEOUT,
          timeoutBehavior: "timedOutResult",
          outputMode: "truncate",
          maxOutputBytes: 64 * 1024,
        })
        .pipe(Effect.orElseSucceed(() => null));
      return output !== null && !output.timedOut && output.code === 0;
    },
  );

  const markMitosis: AnxietyBridgeShape["markMitosis"] = Effect.fn("AnxietyBridge.markMitosis")(
    function* (runId, childIds) {
      if (childIds.length < 2) return false;
      const binPath = yield* resolveBinPath();
      if (binPath === null) return false;
      const output = yield* processRunner
        .run({
          command: binPath,
          args: ["state", "mitosis", "--run", runId, "--children", childIds.join(","), "--json"],
          ...(options?.env !== undefined ? { env: options.env } : {}),
          timeout: HELPER_TIMEOUT,
          timeoutBehavior: "timedOutResult",
          outputMode: "truncate",
          maxOutputBytes: 64 * 1024,
        })
        .pipe(Effect.orElseSucceed(() => null));
      return output !== null && !output.timedOut && output.code === 0;
    },
  );

  const recordFailure: AnxietyBridgeShape["recordFailure"] = Effect.fn(
    "AnxietyBridge.recordFailure",
  )(function* (input) {
    const binPath = yield* resolveBinPath();
    if (binPath === null) return false;
    const args = [
      "memory",
      "record",
      "--scope",
      input.scope,
      "--key",
      input.key,
      "--taxonomy",
      input.taxonomy,
      "--title",
      input.title.slice(0, 140),
      "--cause",
      input.cause.slice(0, 320),
      "--fix",
      input.fix.slice(0, 320),
      ...(input.link ? ["--link", input.link] : []),
    ];
    const output = yield* processRunner
      .run({
        command: binPath,
        args,
        ...(options?.env !== undefined ? { env: options.env } : {}),
        timeout: HELPER_TIMEOUT,
        timeoutBehavior: "timedOutResult",
        outputMode: "truncate",
        maxOutputBytes: 64 * 1024,
      })
      .pipe(Effect.orElseSucceed(() => null));
    return output !== null && !output.timedOut && output.code === 0;
  });

  return AnxietyBridge.of({
    runGate,
    evaluateNode,
    reopenRun,
    markMitosis,
    recordFailure,
  });
});

export const layer = Layer.effect(AnxietyBridge, makeAnxietyBridge());

export const layerWithOptions = (options: AnxietyBridgeOptions) =>
  Layer.effect(AnxietyBridge, makeAnxietyBridge(options));
