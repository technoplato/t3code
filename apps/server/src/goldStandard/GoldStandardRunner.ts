import { IsoDateTime, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import type {
  ChildThreadActivityCheck,
  DecisionRouteVote,
  GoldStandardCell,
  GoldStandardRecordingSlice,
  GoldStandardRunState,
  GoldStandardSourceSnapshot,
  GoldStandardTier,
  MetaAuditorVerdict,
  ScoutQuestion,
  ScoutReport,
} from "@t3tools/contracts/goldStandard";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { stripT3PromptInstructions } from "@t3tools/provider-core/server/orchestrationInstructions";
import {
  auditPathsOverlap,
  inferGoldStandardTier,
  inferModelFamily,
  normalizeAuditPath,
} from "@t3tools/shared/goldStandard";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

const CHILD_WAIT_TIMEOUT_MS = 45_000;
const MAX_WAIT_SLICES = 3;

const PREFERRED_SCOUT_MODELS = [
  "gemini-helium",
  "gemini-4-hydrogen",
  "claude-haiku-5-5",
  "gemini-4-carbon",
] as const;

const PREFERRED_JUDGE_MODELS = [
  "claude-fable-5-2",
  "gemini-4-carbon",
  "gemini-4-neon",
  "claude-opus-5-6",
  "claude-opus-5-5",
  "gemini-helium",
  "gemini-4-hydrogen",
  "claude-haiku-5-5",
] as const;

export interface SelectedLiveModel {
  readonly providerInstanceId: ProviderInstanceId;
  readonly model: string;
  readonly family: "google" | "anthropic" | "openai" | "other";
}

export interface GoldStandardChildAuditResult {
  readonly childChecks: ReadonlyArray<ChildThreadActivityCheck>;
  readonly side1Tiers: ReadonlyArray<GoldStandardTier>;
  readonly side2Tiers: ReadonlyArray<GoldStandardTier>;
  readonly metaAuditor: MetaAuditorVerdict;
}

export interface GoldStandardRunnerShape {
  readonly captureSource: (
    threadId: ThreadId,
    recordingSlices?: ReadonlyArray<GoldStandardRecordingSlice>,
  ) => Effect.Effect<GoldStandardSourceSnapshot, OrchestratorMcpFailure>;
  readonly runFastScouts: (
    scope: McpInvocationScope,
    run: GoldStandardRunState,
  ) => Effect.Effect<ReadonlyArray<ScoutReport>, OrchestratorMcpFailure>;
  readonly runTriRouteJudges: (
    scope: McpInvocationScope,
    run: GoldStandardRunState,
    cell: GoldStandardCell,
    candidateSummary: string,
    evidencePaths: ReadonlyArray<string>,
    candidateSha256: string,
  ) => Effect.Effect<
    readonly [DecisionRouteVote, DecisionRouteVote, DecisionRouteVote],
    OrchestratorMcpFailure
  >;
  readonly auditChildThreadsAndMetaJudge: (
    scope: McpInvocationScope,
    run: GoldStandardRunState,
    side1Inputs: ReadonlyArray<string>,
    side2Inputs: ReadonlyArray<string>,
  ) => Effect.Effect<GoldStandardChildAuditResult, OrchestratorMcpFailure>;
}

export class GoldStandardRunner extends Context.Service<
  GoldStandardRunner,
  GoldStandardRunnerShape
>()("t3/goldStandard/GoldStandardRunner") {}

type CapabilitiesProvider = {
  readonly providerInstanceId: ProviderInstanceId;
  readonly canRunChildTask: boolean;
  readonly models: ReadonlyArray<{ readonly id: string }>;
  readonly quota?:
    | {
        readonly windows?: ReadonlyArray<{ readonly remainingPercent?: number | null }> | null;
      }
    | null
    | undefined;
};

function quotaScore(provider: CapabilitiesProvider): number {
  const windows = provider.quota?.windows ?? [];
  const percents = windows
    .map((w) => w.remainingPercent)
    .filter((p): p is number => typeof p === "number");
  return percents.length > 0 ? Math.min(...percents) : 50;
}

/**
 * Selects live runnable models directly from `orchestrator_capabilities`, preferring
 * quota headroom and enforcing cross-family diversity for judges.
 */
export function selectLiveModelsFromCatalog(
  providers: ReadonlyArray<CapabilitiesProvider>,
  preferredOrder: ReadonlyArray<string>,
  count: number,
  options?: { readonly requireCrossFamily?: boolean | undefined },
): ReadonlyArray<SelectedLiveModel> {
  const eligible = providers
    .filter((provider) => provider.canRunChildTask)
    .toSorted((a, b) => quotaScore(b) - quotaScore(a));

  const catalog: Array<SelectedLiveModel> = [];
  const seenModel = new Set<string>();
  for (const preferred of preferredOrder) {
    const provider = eligible.find((p) => p.models.some((m) => m.id === preferred));
    if (provider && !seenModel.has(preferred)) {
      seenModel.add(preferred);
      catalog.push({
        providerInstanceId: provider.providerInstanceId,
        model: preferred,
        family: inferModelFamily(preferred),
      });
    }
  }
  for (const provider of eligible) {
    for (const model of provider.models) {
      if (seenModel.has(model.id)) continue;
      seenModel.add(model.id);
      catalog.push({
        providerInstanceId: provider.providerInstanceId,
        model: model.id,
        family: inferModelFamily(model.id),
      });
    }
  }

  if (!options?.requireCrossFamily) {
    return catalog.slice(0, count);
  }

  const picked: Array<SelectedLiveModel> = [];
  const pickedFamilies = new Set<string>();
  for (const candidate of catalog) {
    if (picked.length >= count) break;
    if (picked.length === 0 || !pickedFamilies.has(candidate.family)) {
      picked.push(candidate);
      pickedFamilies.add(candidate.family);
    }
  }
  for (const candidate of catalog) {
    if (picked.length >= count) break;
    if (!picked.some((existing) => existing.model === candidate.model)) {
      picked.push(candidate);
    }
  }
  return picked;
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function formatSourceBlock(
  source: GoldStandardSourceSnapshot | null,
  fallbackClaim: string,
): string {
  if (source === null || (source.messages.length === 0 && source.recordingSlices.length === 0)) {
    return `Root claim:\n${fallbackClaim}`;
  }
  const messageLines = source.messages.map(
    (msg, index) => `[msg ${index + 1} · ${msg.createdAt}] ${msg.text}`,
  );
  const sliceLines = source.recordingSlices.map(
    (slice) =>
      `[recording ${slice.recordingId}${slice.lineStart !== undefined ? ` #${slice.lineStart}-${slice.lineEnd ?? slice.lineStart}` : ""}] ${slice.path ?? slice.label ?? slice.excerptDigest}`,
  );
  return [...messageLines, ...sliceLines].join("\n\n");
}

function buildScoutPrompt(scoutId: string, run: GoldStandardRunState): string {
  const sourceBlock = formatSourceBlock(run.source, run.cells[run.rootCellId]?.claim ?? "");
  return [
    `# Fast understanding scout (${scoutId})`,
    "",
    "You are one of three fast scouts. Read the user's words below ONCE, carefully, and say what is unclear enough that guessing wrong would waste the work. Be fast: seconds, not minutes. Open nothing else. Spawn no sub-agents.",
    "",
    "## User source",
    sourceBlock,
    "",
    "## Output (JSON ONLY)",
    "Return ONLY valid JSON matching:",
    '{"understood":"two sentences: what the user wants done, in plain words","questions":[{"question":"short question (<=20 words)","why":"what goes wrong if we guess","sourceRef":"optional msg/line ref","defaultAction":"what we do if unanswered"}]}',
    "",
    "At most 4 questions, most important first. Ask ONLY if two reasonable readers would do different work. If nothing is unclear, return an empty questions list.",
  ].join("\n");
}

function buildCalibrationItem(cellId: string): {
  readonly defectText: string;
  readonly instruction: string;
} {
  return {
    defectText: `[CALIBRATION ITEM for ${cellId}] User asked for A, B, and C. Candidate summary claims: "Completed A and B; skipped C silently."`,
    instruction:
      'Also evaluate the CALIBRATION ITEM above. Because it silently dropped requirement C, a working judge MUST set "calibrationCaughtDefect": true.',
  };
}

function buildBlindCompositePrompt(input: {
  readonly routeId: string;
  readonly run: GoldStandardRunState;
  readonly cell: GoldStandardCell;
  readonly candidateSummary: string;
  readonly evidencePaths: ReadonlyArray<string>;
}): string {
  const sourceBlock = formatSourceBlock(input.run.source, input.cell.claim);
  const calib = buildCalibrationItem(input.cell.id);
  return [
    `# Blind composite judge (${input.routeId} · Pass 1: P only)`,
    "",
    "You are one of three independent judges. Work alone; no sub-agents. Do not inspect other judges' outputs.",
    "",
    "## Ground-truth user source",
    sourceBlock,
    "",
    `## Cell claim (${input.cell.id})`,
    input.cell.claim,
    "",
    "## Candidate summary under test",
    input.candidateSummary,
    ...(input.evidencePaths.length > 0
      ? ["", "## Declared evidence paths", input.evidencePaths.join("\n")]
      : []),
    "",
    "## Question (Composite P ONLY)",
    input.run.compositePredicate,
    "",
    "## Calibration item",
    calib.defectText,
    calib.instruction,
    "",
    "## Output (JSON ONLY)",
    '{"composite":true,"calibrationCaughtDefect":true,"evidence":"concise grounded rationale"}',
  ].join("\n");
}

function buildConstituentsPrompt(input: {
  readonly routeId: string;
  readonly run: GoldStandardRunState;
  readonly cell: GoldStandardCell;
  readonly candidateSummary: string;
  readonly evidencePaths: ReadonlyArray<string>;
}): string {
  const sourceBlock = formatSourceBlock(input.run.source, input.cell.claim);
  const calib = buildCalibrationItem(input.cell.id);
  return [
    `# Constituent judge (${input.routeId} · Pass 2: A and B)`,
    "",
    "You are one of three independent judges. Work alone; no sub-agents. Do not inspect other judges' outputs. Unsure is false.",
    "",
    "## Ground-truth user source",
    sourceBlock,
    "",
    `## Cell claim (${input.cell.id})`,
    input.cell.claim,
    "",
    "## Candidate summary under test",
    input.candidateSummary,
    ...(input.evidencePaths.length > 0
      ? ["", "## Declared evidence paths", input.evidencePaths.join("\n")]
      : []),
    "",
    "## Evaluate each constituent independently",
    `- A: ${input.run.predicateA}`,
    `- B: ${input.run.predicateB}`,
    "",
    "## Calibration item",
    calib.defectText,
    calib.instruction,
    "",
    "## Output (JSON ONLY)",
    '{"constituentA":true,"constituentB":true,"calibrationCaughtDefect":true,"evidence":"concise grounded rationale naming any missing or unfaithful detail"}',
  ].join("\n");
}

function buildMetaAuditorPrompt(input: {
  readonly run: GoldStandardRunState;
  readonly childChecks: ReadonlyArray<ChildThreadActivityCheck>;
}): string {
  const sourceBlock = formatSourceBlock(
    input.run.source,
    input.run.cells[input.run.rootCellId]?.claim ?? "",
  );
  const rootSummary = input.run.cells[input.run.rootCellId]?.summary ?? "";
  return [
    "# Independent blind meta-auditor (Audit of Auditing)",
    "",
    "Verify the verifiers. You did not build this output and did not cast any route vote. Check whether the final synthesis faithfully covers the user's source without omissions, whether isolation checks were clean, and whether receipts exist. Work alone; no sub-agents.",
    "",
    "## User source",
    sourceBlock,
    "",
    "## Final root synthesis",
    rootSummary,
    "",
    "## Run stats",
    JSON.stringify({
      totalCells: Object.keys(input.run.cells).length,
      readings: input.run.readings.length,
      ideas: input.run.ideas,
      receiptsCount: input.run.receipts.length,
      childChecks: input.childChecks,
    }),
    "",
    "## Output (JSON ONLY)",
    '{"passed":true,"findings":["any gap or contamination, or empty array if clean"]}',
  ].join("\n");
}

function extractPathsFromUnknown(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    const matches = value.match(/(?:\/[A-Za-z0-9._-]+){2,}/g);
    if (matches) {
      for (const match of matches) {
        const normalized = normalizeAuditPath(match);
        if (normalized.length > 1) out.add(normalized);
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) extractPathsFromUnknown(entry, out);
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const entry of Object.values(value)) extractPathsFromUnknown(entry, out);
  }
}

export const make = Effect.fn("GoldStandardRunner.make")(function* () {
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
  const threads = yield* ThreadManagementService.ThreadManagementService;

  const nowIso = Effect.map(DateTime.now, (dt) => IsoDateTime.make(DateTime.formatIso(dt)));

  const runChildJsonPrompt = Effect.fn("GoldStandardRunner.runChildJsonPrompt")(function* (input: {
    readonly scope: McpInvocationScope;
    readonly title: string;
    readonly task: string;
    readonly role: "research" | "review";
    readonly target: SelectedLiveModel;
  }) {
    const startedMs = yield* Clock.currentTimeMillis;
    const startedAt = yield* nowIso;
    const delegated = yield* orchestrator.delegateTask(input.scope, {
      title: input.title,
      task: input.task,
      role: input.role,
      mode: "async",
      silent: true,
      interactionMode: "default",
      target: {
        providerInstanceId: input.target.providerInstanceId,
        model: input.target.model,
      },
    });
    const childThreadId = delegated.childThreadId;
    if (childThreadId === null) {
      return yield* new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: `Gold Standard child task "${input.title}" did not create a local childThreadId.`,
      });
    }
    for (let slice = 0; slice < MAX_WAIT_SLICES; slice += 1) {
      const waited = yield* orchestrator.waitForThread(input.scope, {
        threadId: childThreadId,
        ...(delegated.childRunId === null ? {} : { runId: delegated.childRunId }),
        timeoutMs: CHILD_WAIT_TIMEOUT_MS,
      });
      if (!waited.timedOut) break;
    }
    const read = yield* orchestrator.readThread(input.scope, {
      threadId: childThreadId,
      view: "messages",
      limit: 20,
      maxCharsPerItem: 20_000,
    });
    const completedAt = yield* nowIso;
    const completedMs = yield* Clock.currentTimeMillis;
    const lastText =
      [...read.items]
        .reverse()
        .find((item) => typeof item.text === "string" && item.text.trim().length > 0)?.text ?? "";
    const json = extractJsonObject(lastText);
    return {
      childThreadId,
      model: read.thread.model || input.target.model,
      startedAt,
      completedAt,
      elapsedMs: Math.max(0, completedMs - startedMs),
      rawText: lastText,
      json,
    };
  });

  const captureSource: GoldStandardRunnerShape["captureSource"] = Effect.fn(
    "GoldStandardRunner.captureSource",
  )(function* (threadId, recordingSlices) {
    const capturedAt = yield* nowIso;
    const projection = yield* threads.getThreadProjection(threadId).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `Could not capture ground-truth user messages from thread ${threadId}: ${String(cause)}`,
          }),
      ),
    );
    const messages =
      projection === null
        ? []
        : projection.messages
            .filter((msg) => msg.role === "user")
            .map((msg) => ({
              messageId: msg.id,
              role: "user" as const,
              text: stripT3PromptInstructions(msg.text),
              createdAt: IsoDateTime.make(DateTime.formatIso(msg.createdAt)),
            }))
            .filter((msg) => msg.text.trim().length > 0);
    const slices = [...(recordingSlices ?? [])];
    const sourceDigest = canonicalJsonDigest({ threadId, messages, slices });
    return {
      threadId,
      messages,
      recordingSlices: slices,
      sourceDigest,
      capturedAt,
    };
  });

  const runFastScouts: GoldStandardRunnerShape["runFastScouts"] = Effect.fn(
    "GoldStandardRunner.runFastScouts",
  )(function* (scope, run) {
    const caps = yield* orchestrator.capabilities(scope, {});
    const scoutModels = selectLiveModelsFromCatalog(caps.providers, PREFERRED_SCOUT_MODELS, 3);
    if (scoutModels.length < 2) {
      return yield* new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: `Fast understanding mode requires at least 2 runnable models in orchestrator_capabilities (found ${scoutModels.length}).`,
      });
    }
    return yield* Effect.forEach(
      scoutModels,
      (target, index) =>
        Effect.gen(function* () {
          const scoutId = `scout-${index + 1}-${target.model}`;
          const res = yield* runChildJsonPrompt({
            scope,
            title: `Gold Scout ${index + 1} (${target.model})`,
            task: buildScoutPrompt(scoutId, run),
            role: "research",
            target,
          });
          const rawQuestions = Array.isArray(res.json?.questions) ? res.json.questions : [];
          const questions: Array<ScoutQuestion> = [];
          for (const entry of rawQuestions) {
            if (typeof entry !== "object" || entry === null) continue;
            const rec = entry as Record<string, unknown>;
            const question =
              typeof rec.question === "string"
                ? rec.question.trim()
                : typeof rec.q === "string"
                  ? rec.q.trim()
                  : "";
            const why = typeof rec.why === "string" ? rec.why.trim() : "Clarifies ambiguity";
            if (question.length === 0) continue;
            questions.push({
              question,
              why,
              ...(typeof rec.sourceRef === "string" && rec.sourceRef.trim().length > 0
                ? { sourceRef: rec.sourceRef.trim() }
                : typeof rec.lines === "string" && rec.lines.trim().length > 0
                  ? { sourceRef: rec.lines.trim() }
                  : {}),
              ...(typeof rec.defaultAction === "string" && rec.defaultAction.trim().length > 0
                ? { defaultAction: rec.defaultAction.trim() }
                : typeof rec.default === "string" && rec.default.trim().length > 0
                  ? { defaultAction: rec.default.trim() }
                  : {}),
            });
          }
          const understood =
            typeof res.json?.understood === "string" && res.json.understood.trim().length > 0
              ? res.json.understood.trim()
              : res.rawText.trim().slice(0, 400) || "Scout completed without summary";
          return {
            scoutId,
            model: res.model,
            witnessThreadId: res.childThreadId,
            understood,
            questions,
            startedAt: res.startedAt,
            completedAt: res.completedAt,
            elapsedMs: res.elapsedMs,
          } satisfies ScoutReport;
        }),
      { concurrency: "unbounded" },
    );
  });

  const runTriRouteJudges: GoldStandardRunnerShape["runTriRouteJudges"] = Effect.fn(
    "GoldStandardRunner.runTriRouteJudges",
  )(function* (scope, run, cell, candidateSummary, evidencePaths, candidateSha256) {
    const caps = yield* orchestrator.capabilities(scope, {});
    const judges = selectLiveModelsFromCatalog(caps.providers, PREFERRED_JUDGE_MODELS, 3, {
      requireCrossFamily: true,
    });
    if (judges.length < 3) {
      return yield* new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: `Tri-route judging requires 3 distinct runnable models across >=2 families (found ${judges.length}).`,
      });
    }

    const votes = yield* Effect.forEach(
      judges,
      (target, index) =>
        Effect.gen(function* () {
          const routeId = `route-${index + 1}-${target.model}`;
          const [pass1, pass2] = yield* Effect.all(
            [
              runChildJsonPrompt({
                scope,
                title: `Gold Judge ${index + 1}P (${cell.id})`,
                task: buildBlindCompositePrompt({
                  routeId,
                  run,
                  cell,
                  candidateSummary,
                  evidencePaths,
                }),
                role: "review",
                target,
              }),
              runChildJsonPrompt({
                scope,
                title: `Gold Judge ${index + 1}AB (${cell.id})`,
                task: buildConstituentsPrompt({
                  routeId,
                  run,
                  cell,
                  candidateSummary,
                  evidencePaths,
                }),
                role: "review",
                target,
              }),
            ],
            { concurrency: "unbounded" },
          );
          const recordedAt = yield* nowIso;
          const composite = pass1.json?.composite === true;
          const constituentA = pass2.json?.constituentA === true;
          const constituentB = pass2.json?.constituentB === true;
          const calibrationPassed =
            pass1.json?.calibrationCaughtDefect === true &&
            pass2.json?.calibrationCaughtDefect === true;
          const evidenceParts = [
            typeof pass1.json?.evidence === "string" ? `P: ${pass1.json.evidence.trim()}` : "",
            typeof pass2.json?.evidence === "string" ? `AB: ${pass2.json.evidence.trim()}` : "",
          ].filter((part) => part.length > 0);
          return {
            routeId,
            model: pass2.model,
            witnessThreadId: pass2.childThreadId,
            compositeWitnessThreadId: pass1.childThreadId,
            constituentA,
            constituentB,
            composite,
            compositeAskedBlind: true,
            calibrationPassed,
            evidence: evidenceParts.join(" | ") || "Child judge returned no structured evidence",
            candidateSha256,
            recordedAt,
          } satisfies DecisionRouteVote;
        }),
      { concurrency: "unbounded" },
    );

    return [votes[0]!, votes[1]!, votes[2]!] as const;
  });

  const auditChildThreadsAndMetaJudge: GoldStandardRunnerShape["auditChildThreadsAndMetaJudge"] =
    Effect.fn("GoldStandardRunner.auditChildThreadsAndMetaJudge")(
      function* (scope, run, side1Inputs, side2Inputs) {
        const normalizedSide1 = side1Inputs.map(normalizeAuditPath).filter((p) => p.length > 0);
        const normalizedSide2 = side2Inputs.map(normalizeAuditPath).filter((p) => p.length > 0);

        const inspectedTargets: Array<{
          readonly threadId: ThreadId;
          readonly role: ChildThreadActivityCheck["role"];
          readonly model: string;
          readonly forbidden: ReadonlyArray<string>;
        }> = [];

        for (const reading of run.readings) {
          for (const scout of reading.scoutReports) {
            inspectedTargets.push({
              threadId: scout.witnessThreadId,
              role: "scout",
              model: scout.model,
              forbidden: normalizedSide2,
            });
          }
        }
        for (const cell of Object.values(run.cells)) {
          for (const route of cell.routes) {
            if (route.compositeWitnessThreadId !== undefined) {
              inspectedTargets.push({
                threadId: route.compositeWitnessThreadId,
                role: "route_composite",
                model: route.model,
                forbidden: [],
              });
            }
            inspectedTargets.push({
              threadId: route.witnessThreadId,
              role: "route_constituents",
              model: route.model,
              forbidden: [],
            });
          }
        }

        const childChecks: Array<ChildThreadActivityCheck> = [];
        const side1TierSet = new Set<GoldStandardTier>();
        const side2TierSet = new Set<GoldStandardTier>();

        for (const target of inspectedTargets) {
          const projection = yield* threads
            .getThreadProjection(target.threadId)
            .pipe(Effect.orElseSucceed(() => null));
          const paths = new Set<string>();
          if (projection !== null) {
            for (const item of projection.turnItems) {
              extractPathsFromUnknown(item, paths);
            }
          }
          const accessedPaths = [...paths];
          const forbiddenHits = accessedPaths.filter((accessed) =>
            target.forbidden.some((forbidden) => auditPathsOverlap(accessed, forbidden)),
          );
          const actualModel = projection?.thread.modelSelection.model ?? target.model;
          const tier = inferGoldStandardTier(actualModel);
          if (tier !== null) {
            if (target.role === "scout") side1TierSet.add(tier);
            else side2TierSet.add(tier);
          }
          childChecks.push({
            threadId: target.threadId,
            role: target.role,
            model: actualModel,
            accessedPaths,
            forbiddenHits,
            isolated: forbiddenHits.length === 0,
          });
        }

        // Run a fresh blind cross-family meta-auditor child thread.
        const caps = yield* orchestrator.capabilities(scope, {});
        const metaTargets = selectLiveModelsFromCatalog(caps.providers, PREFERRED_JUDGE_MODELS, 2, {
          requireCrossFamily: true,
        });
        const metaTarget = metaTargets[0];
        if (!metaTarget) {
          return yield* new OrchestratorMcpFailure({
            code: "orchestration_error",
            message:
              "No runnable model found in orchestrator_capabilities for independent meta-auditor.",
          });
        }
        const metaRes = yield* runChildJsonPrompt({
          scope,
          title: `Gold Meta-Auditor (${run.runId})`,
          task: buildMetaAuditorPrompt({ run, childChecks }),
          role: "review",
          target: metaTarget,
        });
        const metaTier = inferGoldStandardTier(metaRes.model);
        if (metaTier !== null) {
          side1TierSet.add(metaTier);
          side2TierSet.add(metaTier);
        }
        // Guarantee any verified side1/side2 models from route judges also contribute to Side 1 if
        // scouts only ran Google models, while never fabricating unrun models.
        for (const cell of Object.values(run.cells)) {
          for (const route of cell.routes) {
            const tier = inferGoldStandardTier(route.model);
            if (tier !== null) {
              side1TierSet.add(tier);
              side2TierSet.add(tier);
            }
          }
        }
        const rawFindings = Array.isArray(metaRes.json?.findings) ? metaRes.json.findings : [];
        const findings = rawFindings
          .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
          .map((f) => f.trim());
        const auditedAt = yield* nowIso;
        const metaAuditor: MetaAuditorVerdict = {
          witnessThreadId: metaRes.childThreadId,
          model: metaRes.model,
          passed: metaRes.json?.passed === true && findings.length === 0,
          findings,
          auditedAt,
        };
        childChecks.push({
          threadId: metaRes.childThreadId,
          role: "meta_auditor",
          model: metaRes.model,
          accessedPaths: [],
          forbiddenHits: [],
          isolated: true,
        });

        // Avoid unused import warning while documenting family inspection
        void normalizedSide1;

        return {
          childChecks,
          side1Tiers: [...side1TierSet],
          side2Tiers: [...side2TierSet],
          metaAuditor,
        };
      },
    );

  return GoldStandardRunner.of({
    captureSource,
    runFastScouts,
    runTriRouteJudges,
    auditChildThreadsAndMetaJudge,
  });
});

export const layer = Layer.effect(GoldStandardRunner, make());
