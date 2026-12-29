import * as NodeOS from "node:os";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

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

const encodeGateInput = Schema.encodeSync(Schema.fromJsonString(AnxietyGateInputSchema));
const decodeVerdictOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(AnxietyGateVerdictSchema),
);
const decodeContractErrorOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(AnxietyContractErrorSchema),
);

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
}

const GATE_TIMEOUT = "10 seconds";
const HELPER_TIMEOUT = "5 seconds";
const MAX_OUTPUT_BYTES = 1024 * 1024;

export const makeAnxietyBridge = Effect.fn("AnxietyBridge.make")(function* (
  options?: AnxietyBridgeOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const configuredBin = yield* Config.String("T3CODE_ANXIETY_BIN").pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const envBin = Option.getOrUndefined(configuredBin)?.trim();
  const binPath =
    options?.binPath?.trim() ||
    (envBin && envBin.length > 0
      ? envBin
      : path.join(NodeOS.homedir(), ".local", "bin", "anxiety"));

  const hasBinary = fs.exists(binPath).pipe(Effect.orElseSucceed(() => false));

  const runGate: AnxietyBridgeShape["runGate"] = Effect.fn("AnxietyBridge.runGate")(
    function* (hook, input) {
      if (!(yield* hasBinary)) {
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
      const decodedVerdict = decodeVerdictOption(trimmedStdout);
      if (Option.isSome(decodedVerdict)) {
        const verdict = decodedVerdict.value;
        return {
          exitCode,
          degradedLocal: exitCode === 75 || verdict.gateToken.backendMode === "degraded_local_ydf",
          verdict,
          errorMessage: verdict.violations.length > 0 ? verdict.violations.join("; ") : null,
        };
      }
      const decodedContractError = decodeContractErrorOption(trimmedStdout);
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

  const reopenRun: AnxietyBridgeShape["reopenRun"] = Effect.fn("AnxietyBridge.reopenRun")(
    function* (runId, reason) {
      if (!(yield* hasBinary)) return false;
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
      if (childIds.length < 2 || !(yield* hasBinary)) return false;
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
    if (!(yield* hasBinary)) return false;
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
    reopenRun,
    markMitosis,
    recordFailure,
  });
});

export const layer = Layer.effect(AnxietyBridge, makeAnxietyBridge());

export const layerWithOptions = (options: AnxietyBridgeOptions) =>
  Layer.effect(AnxietyBridge, makeAnxietyBridge(options));
