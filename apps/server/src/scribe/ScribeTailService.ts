// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- Spawns the local tandem/scribe tail process and coalesces speech batches on wall-clock timers.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  CaptainKind,
  OrchestrationV2DomainEvent,
  ThreadCaptain,
} from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

export const DEFAULT_SCRIBE_TAIL_MODEL = "gemini-4-hydrogen";
const DEFAULT_SCRIBE_HEARTBEAT_SECONDS = 0;
const DEFAULT_BATCH_QUIET_MS = 4_000;
const DEFAULT_BATCH_MAX_WAIT_MS = 20_000;
const CHILD_WAIT_SLICE_MS = 45_000;
const MAX_CHILD_WAIT_SLICES = 4;

export const SCRIBE_TAIL_HELP_GUIDE = `# t3_scribe_tail: Progressive Disclosure Guide

Zero-spam live Tandem (formerly Scribe) recording watcher for ALL T3 providers (Anthropic, Antigravity, Codex, Pi).

## How it works (0 tokens while quiet, zero ack spam in Thread A)
1. Tandem's mirror (\`com.scribe.mirror\`) deterministically writes finalized segments to \`~/Scribe/current/events.jsonl\` (0 tokens).
2. T3's local server spawns one OS child process (\`tandem app read tail --lines 0 --json\`, falling back to \`scribe tail --lines 0 --json\`), burning 0 LLM calls while nobody is speaking.
3. Only when new speech lands (coalesced over a 4 s pause and single-flight drained while the watcher is busy), T3 sends a **silent** batch to a dedicated non-waking child subagent thread running **Gemini 4 Hydrogen** (\`${DEFAULT_SCRIBE_TAIL_MODEL}\` minimum, never Flash).
4. All tailing, filtering, and \`ack\` replies stay silently inside that child thread (zero \`Tandem Tail ack\` timeline cards, zero \`delegated tasks finished\` wakes, zero empty \`…\` turns in Thread A). The child wakes Thread A via \`t3_thread_send\` only when something genuinely matters.

## Actions
- \`start\`: Start watching (optional \`context\`, \`flags\`, \`logTo\`, \`recording\`: \`"current" | "all" | "<number|id>"\`, \`heartbeatSeconds\`, \`model\`).
  Omit \`context\` to let the subagent follow along, infer what Michael wants, and adapt dynamically.
  \`recording: "all"\` tails every live Tandem recording across devices (at most one active \`"all"\` watcher per server).
  \`heartbeatSeconds\` defaults to \`0\` (off) so active speech never sends unsolicited heartbeat pings.
- \`update\`: Dynamically adapt \`context\`, \`flags\` (topics/keywords to flag), \`logTo\` (e.g. \`issues:#3238\`, \`handoff\`, \`decisions\`), or \`heartbeatSeconds\` mid-recording without restarting.
- \`status\`: Inspect active watcher, child thread link, model, flags, log destinations, and batch count.
- \`stop\`: Kill the local tail process and cancel the child subagent.
- \`help\`: Return this guide.

## Common things Michael asks for while tailing
- Filing/updating Tandem issues (\`issues\`) with verbatim quotes + \`--said R:A-B\`
- Flagging specific topics or decisions as they come up in conversation
- Running quick background research/lookups without interrupting the main conversation
- Passive riffing on software architecture, DEA/Foldkit, or UI ideas
- Optional heartbeat during active speech only when \`heartbeatSeconds > 0\` is explicitly requested
`;

const DISALLOWED_LOW_TIER_PATTERNS = [/flash/i, /haiku/i, /mini$/i, /nano$/i];

/** Michael's model floor: Gemini 4 Hydrogen (`gemini-4-hydrogen`) minimum — never Flash. */
export function isModelAtOrAboveHydrogen(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized) return false;
  return !DISALLOWED_LOW_TIER_PATTERNS.some((pattern) => pattern.test(normalized));
}

export interface ScribeTailRecord {
  readonly kind: string;
  readonly recording?: string | undefined;
  readonly folder?: string | undefined;
  readonly device?: string | undefined;
  readonly index?: number | undefined;
  readonly speaker?: string | undefined;
  readonly text?: string | undefined;
  readonly at?: string | undefined;
  readonly offset?: number | undefined;
}

export interface ScribeTailAdaptiveState {
  readonly context: string | null;
  readonly flags: ReadonlyArray<string>;
  readonly logTo: ReadonlyArray<string>;
  readonly heartbeatSeconds: number;
}

export interface ScribeTailStartInput {
  readonly threadId?: ThreadId | undefined;
  readonly context?: string | undefined;
  readonly flags?: ReadonlyArray<string> | undefined;
  readonly logTo?: ReadonlyArray<string> | undefined;
  readonly recording?: string | undefined;
  readonly heartbeatSeconds?: number | undefined;
  readonly model?: string | undefined;
}

export interface ScribeTailUpdateInput {
  readonly threadId?: ThreadId | undefined;
  readonly context?: string | undefined;
  readonly flags?: ReadonlyArray<string> | undefined;
  readonly logTo?: ReadonlyArray<string> | undefined;
  readonly heartbeatSeconds?: number | undefined;
}

export interface ScribeTailStatusResult {
  readonly active: boolean;
  readonly threadId: ThreadId;
  readonly childThreadId: ThreadId | null;
  readonly childThreadLink: string | null;
  readonly taskId: NodeId | null;
  readonly recording: string | null;
  readonly model: string | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly context: string | null;
  readonly flags: ReadonlyArray<string>;
  readonly logTo: ReadonlyArray<string>;
  readonly heartbeatSeconds: number;
  readonly batchesDelivered: number;
  readonly lastSpeechAt: string | null;
  readonly watcherPid: number | null;
  readonly lastError?: string | null | undefined;
}

export interface ScribeTailHelpResult {
  readonly guide: string;
}

export interface ScribeTailStopResult {
  readonly stopped: boolean;
  readonly threadId: ThreadId;
  readonly childThreadId: ThreadId | null;
}

export interface ScribeTailProcessHandle {
  readonly pid: number | null;
  readonly onLine: (handler: (line: string) => void) => void;
  readonly onStderr?: ((handler: (chunk: string) => void) => void) | undefined;
  readonly onExit: (handler: (code: number | null, stderr?: string) => void) => void;
  readonly kill: () => void;
}

export type ScribeTailLifecycleEvent =
  | OrchestrationV2DomainEvent
  | {
      readonly type: "thread.archived" | "thread.deleted";
      readonly threadId: ThreadId;
    }
  | {
      readonly type: "thread.tool-overrides-updated";
      readonly threadId: ThreadId;
      readonly payload: { readonly captain?: ThreadCaptain | null | undefined };
    };

export interface ScribeTailDependencies {
  readonly scribeBin?: string;
  readonly spawnTail?: (scribeBin: string, args: ReadonlyArray<string>) => ScribeTailProcessHandle;
  readonly syncCliContext?: (
    scribeBin: string,
    name: string,
    state: ScribeTailAdaptiveState,
  ) => void;
  readonly resolveThreadCaptainKind?: (threadId: ThreadId) => Effect.Effect<CaptainKind | null>;
  readonly lifecycleEvents?: Stream.Stream<ScribeTailLifecycleEvent, never>;
  readonly batchQuietMs?: number;
  readonly batchMaxWaitMs?: number;
}

function defaultTandemBin(): string {
  return NodePath.join(NodeOS.homedir(), ".local", "bin", "tandem");
}

function defaultScribeBin(): string {
  return NodePath.join(NodeOS.homedir(), "Scribe", "bin", "scribe");
}

function isTandemCliBin(binPath: string): boolean {
  return NodePath.basename(binPath).toLowerCase() === "tandem";
}

function tailSubcommandPrefix(binPath: string): ReadonlyArray<string> {
  return isTandemCliBin(binPath) ? ["app", "read", "tail"] : ["tail"];
}

function resolveDefaultTailBin(): string {
  const tandemBin = defaultTandemBin();
  return NodeFS.existsSync(tandemBin) ? tandemBin : defaultScribeBin();
}

const MAX_STDERR_CHARS = 4_096;

function defaultSpawnTail(scribeBin: string, args: ReadonlyArray<string>): ScribeTailProcessHandle {
  const child = NodeChildProcess.spawn(scribeBin, [...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let buffer = "";
  let stderrBuffer = "";
  let exitFired = false;
  const lineHandlers: Array<(line: string) => void> = [];
  const stderrHandlers: Array<(chunk: string) => void> = [];
  const exitHandlers: Array<(code: number | null, stderr?: string) => void> = [];

  const appendStderr = (chunk: string) => {
    if (!chunk) return;
    stderrBuffer = (stderrBuffer + chunk).slice(-MAX_STDERR_CHARS);
    for (const handler of stderrHandlers) handler(chunk);
  };

  const fireExit = (code: number | null) => {
    if (exitFired) return;
    exitFired = true;
    const stderrText = stderrBuffer.trim();
    for (const handler of exitHandlers) handler(code, stderrText);
  };

  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buffer += chunk;
    let nl = buffer.indexOf("\n");
    while (nl !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line.length > 0) {
        for (const handler of lineHandlers) handler(line);
      }
      nl = buffer.indexOf("\n");
    }
  });
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    appendStderr(chunk);
  });
  child.on("exit", (code) => {
    fireExit(code);
  });
  child.on("error", (err) => {
    appendStderr(err instanceof Error ? `\n${err.message}` : `\n${String(err)}`);
    fireExit(1);
  });

  return {
    pid: child.pid ?? null,
    onLine: (handler) => {
      lineHandlers.push(handler);
    },
    onStderr: (handler) => {
      stderrHandlers.push(handler);
    },
    onExit: (handler) => {
      exitHandlers.push(handler);
    },
    kill: () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // already exited
      }
    },
  };
}

function defaultSyncCliContext(
  scribeBin: string,
  name: string,
  state: ScribeTailAdaptiveState,
): void {
  if (!NodeFS.existsSync(scribeBin)) return;
  const args = [
    ...tailSubcommandPrefix(scribeBin),
    "context",
    "set",
    "--name",
    name,
    "--heartbeat",
    String(state.heartbeatSeconds),
    ...(state.context ? ["--context", state.context] : []),
    ...state.flags.flatMap((flag) => ["--flag", flag]),
    ...state.logTo.flatMap((dest) => ["--log", dest]),
  ];
  try {
    const child = NodeChildProcess.spawn(scribeBin, args, { stdio: "ignore" });
    child.unref();
  } catch {
    // non-fatal sync
  }
}

export function selectHydrogenProvider(
  capabilities: {
    readonly providers: ReadonlyArray<{
      readonly providerInstanceId: ProviderInstanceId;
      readonly driverKind: string;
      readonly canRunChildTask: boolean;
      readonly models: ReadonlyArray<{ readonly id: string }>;
      readonly quota?:
        | {
            readonly windows?: ReadonlyArray<{ readonly remainingPercent?: number | null }> | null;
          }
        | null
        | undefined;
    }>;
  },
  requestedModel?: string,
): { readonly providerInstanceId: ProviderInstanceId; readonly model: string } | null {
  const model = requestedModel?.trim() || DEFAULT_SCRIBE_TAIL_MODEL;
  const eligible = capabilities.providers.filter((provider) => {
    if (!provider.canRunChildTask) return false;
    if (provider.driverKind !== "antigravity" && requestedModel === undefined) return false;
    return provider.models.some((m) => m.id === model);
  });
  if (eligible.length === 0) return null;
  const score = (provider: (typeof eligible)[number]): number => {
    const windows = provider.quota?.windows ?? [];
    if (windows.length === 0) return 50;
    const percents = windows
      .map((w) => w.remainingPercent)
      .filter((p): p is number => typeof p === "number");
    return percents.length > 0 ? Math.min(...percents) : 50;
  };
  const best = [...eligible].sort((a, b) => score(b) - score(a))[0];
  return best ? { providerInstanceId: best.providerInstanceId, model } : null;
}

export function buildScribeTailSubagentPrompt(input: {
  readonly parentThreadId: ThreadId;
  readonly recording: string;
  readonly state: ScribeTailAdaptiveState;
}): string {
  const isAllRecordings = input.recording === "all";
  const heartbeatLine =
    input.state.heartbeatSeconds > 0
      ? `- Active-speech heartbeat: every ~${input.state.heartbeatSeconds}s during active conversation if you haven't woken the parent thread.`
      : "- Active-speech heartbeat: disabled (do NOT send periodic 'still listening' pings to the parent thread).";
  const wakeTrigger =
    input.state.heartbeatSeconds > 0
      ? "ONLY for asks, flagged topics, decisions, bugs, tasks, developing conceptual/architectural threads, or the explicitly requested active heartbeat."
      : "ONLY for genuine asks, flagged topics, decisions, bugs, tasks, or actionable feedback relevant to the parent thread. Never send periodic heartbeats or 'still listening' pings.";
  const watchingLine = isAllRecordings
    ? "- T3's local backend is already running a 0-token `tandem app read tail --recording all` (or legacy `scribe tail --recording all`) process across all live Tandem recordings (each speech line carries `[rec:<id>]`)."
    : "- T3's local backend is already running a 0-token `tandem app read tail` (or legacy `scribe tail`) process watching `~/Scribe/current/events.jsonl` (or the requested recording).";
  const citationRule = isAllRecordings
    ? "2. Every update sent to the parent thread MUST include: verbatim quote, speaker, recording ID + segment `[rec:<id>] #A–#B`, and timestamp/age."
    : "2. Every update sent to the parent thread MUST include: verbatim quote, speaker, segment `#A–#B` (plus recording ID when tagged), and timestamp/age.";
  const lines = [
    `You are the dedicated Tandem Live Tail silent filter subagent for parent thread \`${input.parentThreadId}\` (recording: \`${input.recording}\`).`,
    "",
    "How speech reaches you (0 tokens while quiet, silent in Thread A):",
    watchingLine,
    ...(isAllRecordings
      ? [
          "- Cross-mic & dictation deduplication: multiple live devices (e.g. Mac, phone, Vision Pro) may record the same utterance simultaneously, or capture words just dictated directly into T3 chat. Deduplicate overlapping cross-mic transcripts of the same thought into one ask, and ignore pure echoes of direct T3 dictation.",
        ]
      : []),
    "- Do NOT run polling loops or `scribe capture next`. New speech batches will be delivered silently to this child thread whenever someone speaks.",
    "- Reply briefly (`ack`) in this child thread after processing each batch. Your `ack` stays strictly private in this child thread and never wakes or notifies the parent thread.",
    "",
    "Current adaptive context:",
    `- Focus/context: ${input.state.context ?? "(adaptive default: follow along, infer what Michael wants done, and adapt dynamically as he describes what he wants)"}`,
    `- Dynamic flags to highlight: ${input.state.flags.length > 0 ? input.state.flags.join(", ") : "(none yet; add dynamically if Michael says to watch/flag something)"}`,
    `- Logging destinations: ${input.state.logTo.length > 0 ? input.state.logTo.join(", ") : "(none set; use standard Tandem issues/decisions when asked)"}`,
    heartbeatLine,
    "",
    "Rules:",
    `1. Stay completely quiet on trivial filler and unrelated conversation; wake the parent thread via \`t3_thread_send({ threadId: "${input.parentThreadId}", mode: "auto", message: "..." })\` ${wakeTrigger} Wait for a complete thought rather than firing rapid-fire single-line fragments.`,
    citationRule,
    "3. Dynamic adaptation & standing rules: if Michael speaks a new standing rule, behavioral transform, watch/flag topic, verbosity change, or logging destination aloud (e.g., 'translate all my asks into Pig Latin before doing them', 'flag dark mode', 'log decisions to #3238'), immediately persist it via `t3_scribe_tail({ action: \"update\", threadId: \"" +
      input.parentThreadId +
      '", context: "...", flags: [...], logTo: [...] })`, AND explicitly carry any active standing rule/transform inside every wake message sent to the parent thread so the parent executes under that rule.',
    '4. Progressive disclosure: call `t3_scribe_tail({ action: "help" })` or `/Users/blackflag/.local/bin/tandem app read tail guide` (legacy: `/Users/blackflag/Scribe/bin/scribe tail guide`) if you need full examples or logging conventions.',
  ];
  return lines.join("\n");
}

function extractFolderNumber(folder: string | undefined): string | undefined {
  if (!folder) return undefined;
  const trimmed = folder.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return /_(\d+)$/.exec(trimmed)?.[1];
  }
  const leading = /^R?(\d+)(?:\s|$|-)/i.exec(trimmed)?.[1];
  if (leading !== undefined) return leading;
  return /_(\d+)$/.exec(trimmed)?.[1];
}

function formatRecordSourceTag(record: ScribeTailRecord, includeRecordingTag: boolean): string {
  const folderNumber = extractFolderNumber(record.folder);
  const device = record.device;
  const folderMatchesRecording =
    folderNumber !== undefined &&
    (record.recording === folderNumber || record.recording?.toUpperCase() === `R${folderNumber}`);
  const sourceDetail =
    folderNumber !== undefined && device !== undefined
      ? `R${folderNumber}/${device}`
      : device !== undefined
        ? device
        : folderNumber !== undefined && !folderMatchesRecording
          ? `R${folderNumber}`
          : undefined;
  if (includeRecordingTag && record.recording) {
    return sourceDetail !== undefined
      ? `[rec:${record.recording} · ${sourceDetail}] `
      : `[rec:${record.recording}] `;
  }
  if (sourceDetail !== undefined && (includeRecordingTag || device !== undefined)) {
    return `[rec:${sourceDetail}] `;
  }
  return "";
}

export function formatSpeechBatchMessage(
  records: ReadonlyArray<ScribeTailRecord>,
  state: ScribeTailAdaptiveState,
  options?: { readonly recording?: string | undefined },
): string {
  const distinctRecordings = new Set(
    records.flatMap((record) => (record.recording ? [record.recording] : [])),
  );
  const distinctDevices = new Set(
    records.flatMap((record) => (record.device ? [record.device] : [])),
  );
  const includeRecordingTag =
    options?.recording === "all" || distinctRecordings.size > 1 || distinctDevices.size > 1;
  const speechLines = records.map((record) => {
    const recTag = formatRecordSourceTag(record, includeRecordingTag);
    const idx = record.index !== undefined ? `#${record.index}` : `[${record.kind}]`;
    const time = typeof record.at === "string" ? record.at.slice(11, 19) : "--:--:--";
    const speaker = record.speaker ? `[${record.speaker}] ` : "";
    return `${recTag}${idx} ${time} ${speaker}${record.text ?? ""}`.trim();
  });
  const header = [
    `[tandem-tail batch · ${records.length} line${records.length === 1 ? "" : "s"}${options?.recording === "all" ? " · recording:all" : ""}]`,
    ...(state.context ? [`Active context/rules: ${state.context}`] : []),
    ...(state.flags.length > 0 ? [`Active flags: ${state.flags.join(", ")}`] : []),
    ...(state.logTo.length > 0 ? [`Log targets: ${state.logTo.join(", ")}`] : []),
  ];
  return `${header.join("\n")}\n\n${speechLines.join("\n")}`;
}

export function createBatchCoalescer<T>(options: {
  readonly quietMs: number;
  readonly maxWaitMs: number;
  readonly onFlush: (batch: ReadonlyArray<T>) => void;
}) {
  let pending: Array<T> = [];
  let quietTimer: ReturnType<typeof setTimeout> | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimers = () => {
    if (quietTimer !== null) {
      clearTimeout(quietTimer);
      quietTimer = null;
    }
    if (maxTimer !== null) {
      clearTimeout(maxTimer);
      maxTimer = null;
    }
  };

  const flush = () => {
    clearTimers();
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    options.onFlush(batch);
  };

  const push = (item: T) => {
    pending.push(item);
    if (quietTimer !== null) clearTimeout(quietTimer);
    quietTimer = setTimeout(flush, options.quietMs);
    if (maxTimer === null) {
      maxTimer = setTimeout(flush, options.maxWaitMs);
    }
  };

  const dispose = () => {
    clearTimers();
    pending = [];
  };

  return { push, flush, dispose };
}

interface ActiveWatcher {
  readonly threadId: ThreadId;
  readonly childThreadId: ThreadId;
  readonly childThreadLink: string;
  readonly taskId: NodeId;
  readonly recording: string;
  readonly model: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly scope: McpInvocationScope;
  readonly process: ScribeTailProcessHandle;
  readonly coalescer: ReturnType<typeof createBatchCoalescer<ScribeTailRecord>>;
  startedCaptainKind: CaptainKind | null;
  state: ScribeTailAdaptiveState;
  batchesDelivered: number;
  lastSpeechAt: string | null;
}

export interface ScribeTailServiceShape {
  readonly help: () => Effect.Effect<ScribeTailHelpResult>;
  readonly start: (
    scope: McpInvocationScope,
    input: ScribeTailStartInput,
  ) => Effect.Effect<ScribeTailStatusResult, OrchestratorMcpFailure>;
  readonly update: (
    scope: McpInvocationScope,
    input: ScribeTailUpdateInput,
  ) => Effect.Effect<ScribeTailStatusResult, OrchestratorMcpFailure>;
  readonly status: (
    scope: McpInvocationScope,
    threadId?: ThreadId,
  ) => Effect.Effect<ScribeTailStatusResult, OrchestratorMcpFailure>;
  readonly stop: (
    scope: McpInvocationScope,
    threadId?: ThreadId,
  ) => Effect.Effect<ScribeTailStopResult, OrchestratorMcpFailure>;
}

export class ScribeTailService extends Context.Service<ScribeTailService, ScribeTailServiceShape>()(
  "t3/scribe/ScribeTailService",
) {}

function nonEmptyRecordId(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

export function parseTailStreamLine(raw: string): ScribeTailRecord | null {
  try {
    const parsed = JSON.parse(raw) as {
      readonly type?: unknown;
      readonly recording?: unknown;
      readonly folder?: unknown;
      readonly device?: unknown;
      readonly record?: Record<string, unknown>;
    };
    if (parsed.type !== "record" || !parsed.record || typeof parsed.record !== "object") {
      return null;
    }
    const rec = parsed.record;
    const kind = typeof rec.kind === "string" ? rec.kind : "unknown";
    if (kind !== "segment.final" && kind !== "segment.revised" && kind !== "thread") {
      return null;
    }
    const text =
      typeof rec.text === "string" ? rec.text : typeof rec.prompt === "string" ? rec.prompt : "";
    if (!text.trim()) return null;
    const folder = nonEmptyRecordId(parsed.folder) ?? nonEmptyRecordId(rec.folder);
    const device = nonEmptyRecordId(parsed.device) ?? nonEmptyRecordId(rec.device);
    const recording =
      nonEmptyRecordId(parsed.recording) ?? nonEmptyRecordId(rec.recording) ?? folder;
    return {
      kind,
      ...(recording === undefined ? {} : { recording }),
      ...(folder === undefined ? {} : { folder }),
      ...(device === undefined ? {} : { device }),
      index: typeof rec.index === "number" ? rec.index : undefined,
      speaker: typeof rec.speaker === "string" ? rec.speaker : undefined,
      text: text.trim(),
      at: typeof rec.at === "string" ? rec.at : undefined,
      offset: typeof rec.offset === "number" ? rec.offset : undefined,
    };
  } catch {
    return null;
  }
}

function formatTailExitMessage(recording: string, code: number | null, stderr: string): string {
  const detail = stderr.trim();
  return detail.length > 0
    ? `Tandem tail process for recording "${recording}" exited early (code ${code ?? "unknown"}): ${detail}`
    : `Tandem tail process for recording "${recording}" exited early (code ${code ?? "unknown"}).`;
}

function dedupeList(items: ReadonlyArray<string> | undefined): ReadonlyArray<string> {
  if (!items) return [];
  const out: Array<string> = [];
  const seen = new Set<string>();
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export const make = Effect.fn("ScribeTailService.make")(function* (
  deps: ScribeTailDependencies = {},
) {
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
  const threadManagement = yield* Effect.serviceOption(
    ThreadManagementService.ThreadManagementService,
  );

  const scribeBin = deps.scribeBin ?? resolveDefaultTailBin();
  const spawnTail = deps.spawnTail ?? defaultSpawnTail;
  const syncCliContext = deps.syncCliContext ?? defaultSyncCliContext;
  const batchQuietMs = deps.batchQuietMs ?? DEFAULT_BATCH_QUIET_MS;
  const batchMaxWaitMs = deps.batchMaxWaitMs ?? DEFAULT_BATCH_MAX_WAIT_MS;

  const watchers = new Map<ThreadId, ActiveWatcher>();
  const lastErrors = new Map<ThreadId, string>();
  let allRecordingOwner: ThreadId | null = null;

  const releaseAllRecordingOwner = (threadId: ThreadId) => {
    if (allRecordingOwner === threadId) {
      allRecordingOwner = null;
    }
  };

  const teardownWatcher = (watcher: ActiveWatcher) => {
    watcher.coalescer.dispose();
    watcher.process.kill();
    if (watchers.get(watcher.threadId) === watcher) {
      watchers.delete(watcher.threadId);
    }
    if (watcher.recording === "all") {
      releaseAllRecordingOwner(watcher.threadId);
    }
  };

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const watcher of Array.from(watchers.values())) {
        teardownWatcher(watcher);
      }
      allRecordingOwner = null;
    }),
  );

  const lifecycleEvents =
    deps.lifecycleEvents ??
    (Option.isSome(threadManagement) &&
    typeof threadManagement.value.streamReactorEvents === "function"
      ? threadManagement.value
          .streamReactorEvents("lifecycle")
          .pipe(Stream.catch(() => Stream.empty))
      : undefined);

  if (lifecycleEvents !== undefined) {
    yield* Effect.forkScoped(
      Stream.runForEach(lifecycleEvents, (event) => {
        if (event.type === "thread.tool-overrides-updated") {
          const watcher = watchers.get(event.threadId);
          if (watcher === undefined || watcher.startedCaptainKind === null) {
            return Effect.void;
          }
          const nextCaptain = event.payload.captain ?? null;
          const demotedFromCaptain = nextCaptain === null;
          const downgradedChiefAllWatcher =
            watcher.startedCaptainKind === "chief" &&
            watcher.recording === "all" &&
            nextCaptain?.kind !== "chief";
          if (!demotedFromCaptain && !downgradedChiefAllWatcher) {
            watcher.startedCaptainKind = nextCaptain.kind ?? "project";
            return Effect.void;
          }
          const reason = demotedFromCaptain
            ? "Captain demoted"
            : "Chief of captains downgraded while tailing all recordings";
          return Effect.sync(() => teardownWatcher(watcher)).pipe(
            Effect.andThen(
              orchestrator
                .cancelTask(watcher.scope, { taskId: watcher.taskId, reason })
                .pipe(Effect.ignore),
            ),
          );
        }
        if (event.type !== "thread.archived" && event.type !== "thread.deleted") {
          return Effect.void;
        }
        const matching = [...watchers.values()].filter(
          (watcher) =>
            watcher.threadId === event.threadId || watcher.childThreadId === event.threadId,
        );
        if (matching.length === 0) return Effect.void;
        const reason = `Thread ${event.type === "thread.archived" ? "archived" : "deleted"}`;
        return Effect.forEach(
          matching,
          (watcher) =>
            Effect.sync(() => teardownWatcher(watcher)).pipe(
              Effect.andThen(
                orchestrator
                  .cancelTask(watcher.scope, { taskId: watcher.taskId, reason })
                  .pipe(Effect.ignore),
              ),
            ),
          { discard: true },
        );
      }).pipe(Effect.ignore),
    );
  }

  const readStartedCaptainKind = (
    scope: McpInvocationScope,
    threadId: ThreadId,
  ): Effect.Effect<CaptainKind | null> => {
    if (deps.resolveThreadCaptainKind !== undefined) {
      return deps.resolveThreadCaptainKind(threadId);
    }
    if (
      Option.isSome(threadManagement) &&
      typeof threadManagement.value.getThreadShell === "function"
    ) {
      return threadManagement.value.getThreadShell(threadId).pipe(
        Effect.map((shell) =>
          shell !== null && shell.captain != null ? (shell.captain.kind ?? "project") : null,
        ),
        Effect.orElseSucceed(() => null),
      );
    }
    if (typeof orchestrator.readThread === "function") {
      return orchestrator.readThread(scope, { threadId, limit: 1, runLimit: 1 }).pipe(
        Effect.map((detail) =>
          detail.thread.captain === true ? (detail.thread.captainKind ?? "project") : null,
        ),
        Effect.orElseSucceed(() => null),
      );
    }
    return Effect.succeed(scope.capabilities?.has("captain") === true ? "project" : null);
  };

  const resolveThreadId = (
    scope: McpInvocationScope,
    explicit?: ThreadId,
  ): Effect.Effect<ThreadId, OrchestratorMcpFailure> => {
    const resolved = explicit ?? scope.thread?.threadId;
    if (!resolved) {
      return Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Pass `threadId` when calling `t3_scribe_tail` outside a thread.",
        }),
      );
    }
    return Effect.succeed(resolved);
  };

  const statusOf = (threadId: ThreadId, watcher?: ActiveWatcher): ScribeTailStatusResult => {
    const lastError = lastErrors.get(threadId);
    return watcher
      ? {
          active: true,
          threadId,
          childThreadId: watcher.childThreadId,
          childThreadLink: watcher.childThreadLink,
          taskId: watcher.taskId,
          recording: watcher.recording,
          model: watcher.model,
          providerInstanceId: watcher.providerInstanceId,
          context: watcher.state.context,
          flags: watcher.state.flags,
          logTo: watcher.state.logTo,
          heartbeatSeconds: watcher.state.heartbeatSeconds,
          batchesDelivered: watcher.batchesDelivered,
          lastSpeechAt: watcher.lastSpeechAt,
          watcherPid: watcher.process.pid,
          ...(lastError === undefined ? {} : { lastError }),
        }
      : {
          active: false,
          threadId,
          childThreadId: null,
          childThreadLink: null,
          taskId: null,
          recording: null,
          model: null,
          providerInstanceId: null,
          context: null,
          flags: [],
          logTo: [],
          heartbeatSeconds: DEFAULT_SCRIBE_HEARTBEAT_SECONDS,
          batchesDelivered: 0,
          lastSpeechAt: null,
          watcherPid: null,
          ...(lastError === undefined ? {} : { lastError }),
        };
  };

  const help: ScribeTailServiceShape["help"] = () =>
    Effect.succeed({ guide: SCRIBE_TAIL_HELP_GUIDE });

  const start: ScribeTailServiceShape["start"] = Effect.fn("ScribeTailService.start")(
    function* (scope, input) {
      const threadId = yield* resolveThreadId(scope, input.threadId);
      const requestedModel = input.model?.trim() || DEFAULT_SCRIBE_TAIL_MODEL;
      if (!isModelAtOrAboveHydrogen(requestedModel)) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Model "${requestedModel}" is below the Gemini 4 Hydrogen floor. Use "${DEFAULT_SCRIBE_TAIL_MODEL}" or higher (never Flash).`,
        });
      }

      const recording = input.recording?.trim() || "current";
      if (recording === "all") {
        const otherAllOwner =
          allRecordingOwner !== null && allRecordingOwner !== threadId
            ? allRecordingOwner
            : [...watchers.values()].find(
                (candidate) => candidate.recording === "all" && candidate.threadId !== threadId,
              )?.threadId;
        if (otherAllOwner !== undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Another thread ("${otherAllOwner}") already has an active Tandem tail watcher with recording "all". Stop that watcher first or pass a specific recording.`,
          });
        }
      }

      const existing = watchers.get(threadId);
      if (existing) {
        teardownWatcher(existing);
        yield* orchestrator
          .cancelTask(existing.scope, {
            taskId: existing.taskId,
            reason: "Restarting Tandem live tail watcher",
          })
          .pipe(Effect.ignore);
      }

      lastErrors.delete(threadId);
      if (recording === "all") {
        allRecordingOwner = threadId;
      }

      let proc: ScribeTailProcessHandle | null = null;
      let watcherRef: ActiveWatcher | undefined;

      return yield* Effect.gen(function* () {
        const startedCaptainKind = yield* readStartedCaptainKind(scope, threadId);
        const caps = yield* orchestrator.capabilities(scope, {
          search: requestedModel.includes("hydrogen") ? "hydrogen" : requestedModel,
        });
        const chosen = selectHydrogenProvider(caps, requestedModel);
        if (!chosen) {
          return yield* new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `No active child-capable provider found for "${requestedModel}". Ensure Antigravity (${DEFAULT_SCRIBE_TAIL_MODEL}) is enabled and authenticated.`,
          });
        }

        const state: ScribeTailAdaptiveState = {
          context: input.context?.trim() || null,
          flags: dedupeList(input.flags),
          logTo: dedupeList(input.logTo),
          heartbeatSeconds:
            input.heartbeatSeconds !== undefined && input.heartbeatSeconds >= 0
              ? Math.trunc(input.heartbeatSeconds)
              : DEFAULT_SCRIBE_HEARTBEAT_SECONDS,
        };

        const contextName = `t3-${String(threadId).slice(0, 12)}`;
        syncCliContext(scribeBin, contextName, state);

        const tailArgs = [
          ...tailSubcommandPrefix(scribeBin),
          "--recording",
          recording,
          "--lines",
          "0",
          "--json",
        ];
        const tailProcess = spawnTail(scribeBin, tailArgs);
        proc = tailProcess;
        let capturedStderr = "";
        let earlyExit: { readonly code: number | null; readonly stderr: string } | null = null;
        let watcherReady = false;
        const earlyRecords: Array<ScribeTailRecord> = [];
        let watcherCoalescerRef: ReturnType<typeof createBatchCoalescer<ScribeTailRecord>> | null =
          null;

        const context = yield* Effect.context<never>();
        const runFork = Effect.runForkWith(context);

        tailProcess.onStderr?.((chunk) => {
          capturedStderr = (capturedStderr + chunk).slice(-MAX_STDERR_CHARS);
        });
        tailProcess.onLine((line) => {
          const record = parseTailStreamLine(line);
          if (record === null) return;
          if (watcherCoalescerRef !== null) {
            watcherCoalescerRef.push(record);
          } else {
            earlyRecords.push(record);
          }
        });
        tailProcess.onExit((code, exitStderr) => {
          const stderr = (exitStderr ?? capturedStderr).trim();
          if (!watcherReady) {
            earlyExit = { code, stderr };
            return;
          }
          const active = watcherRef;
          if (active !== undefined && watchers.get(threadId) === active) {
            teardownWatcher(active);
            if (stderr.length > 0 || (code !== null && code !== 0)) {
              lastErrors.set(threadId, formatTailExitMessage(recording, code, stderr));
            }
            runFork(
              orchestrator
                .cancelTask(active.scope, {
                  taskId: active.taskId,
                  reason: "Tandem tail process exited",
                })
                .pipe(Effect.ignore),
            );
          }
        });

        yield* Effect.yieldNow;
        const preDelegateExit = earlyExit as {
          readonly code: number | null;
          readonly stderr: string;
        } | null;
        if (preDelegateExit !== null) {
          tailProcess.kill();
          const msg = formatTailExitMessage(
            recording,
            preDelegateExit.code,
            preDelegateExit.stderr,
          );
          lastErrors.set(threadId, msg);
          return yield* new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: msg,
          });
        }

        const delegated = yield* orchestrator.delegateTask(scope, {
          title: `Tandem Tail (${recording})`,
          task: buildScribeTailSubagentPrompt({ parentThreadId: threadId, recording, state }),
          mode: "async",
          silent: true,
          target: {
            providerInstanceId: chosen.providerInstanceId,
            model: chosen.model,
          },
        });

        yield* Effect.yieldNow;
        const postDelegateExit = earlyExit as {
          readonly code: number | null;
          readonly stderr: string;
        } | null;
        if (postDelegateExit !== null) {
          tailProcess.kill();
          yield* orchestrator
            .cancelTask(scope, {
              taskId: delegated.taskId,
              reason: "Tandem tail process exited during startup",
            })
            .pipe(Effect.ignore);
          const msg = formatTailExitMessage(
            recording,
            postDelegateExit.code,
            postDelegateExit.stderr,
          );
          lastErrors.set(threadId, msg);
          return yield* new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: msg,
          });
        }

        const childThreadId = delegated.childThreadId;
        if (!childThreadId) {
          tailProcess.kill();
          return yield* new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "Delegated Tandem tail subagent did not return a childThreadId.",
          });
        }
        const childThreadLink = delegated.link ?? String(childThreadId);

        let inFlight = false;
        let disposed = false;
        const buffered: Array<ScribeTailRecord> = [];
        const coalescer = createBatchCoalescer<ScribeTailRecord>({
          quietMs: batchQuietMs,
          maxWaitMs: batchMaxWaitMs,
          onFlush: (batch) => {
            buffered.push(...batch);
            drain();
          },
        });

        const drain = () => {
          if (disposed || inFlight || buffered.length === 0) return;
          const current = watcherRef;
          if (!current || watchers.get(threadId) !== current) return;
          const batch = buffered.splice(0);
          inFlight = true;
          current.batchesDelivered += 1;
          const last = batch[batch.length - 1];
          current.lastSpeechAt = last?.at ?? new Date().toISOString();
          const message = formatSpeechBatchMessage(batch, current.state, {
            recording: current.recording,
          });
          runFork(
            Effect.gen(function* () {
              const sent = yield* orchestrator
                .sendToThread(current.scope, {
                  threadId: current.childThreadId,
                  mode: "auto",
                  message,
                  silent: true,
                })
                .pipe(
                  Effect.catch((error) => {
                    if (
                      error._tag === "OrchestratorMcpFailure" &&
                      (error.code === "thread_not_found" || error.code === "thread_not_sendable")
                    ) {
                      teardownWatcher(current);
                    }
                    return Effect.undefined;
                  }),
                );
              if (
                sent?.runId === undefined ||
                disposed ||
                watchers.get(threadId) !== current ||
                typeof orchestrator.waitForThread !== "function"
              ) {
                return;
              }
              for (let slice = 0; slice < MAX_CHILD_WAIT_SLICES; slice += 1) {
                if (disposed || watchers.get(threadId) !== current) return;
                const waited = yield* orchestrator
                  .waitForThread(current.scope, {
                    threadId: current.childThreadId,
                    runId: sent.runId,
                    timeoutMs: CHILD_WAIT_SLICE_MS,
                  })
                  .pipe(Effect.orElseSucceed(() => undefined));
                if (waited === undefined || !waited.timedOut) return;
              }
            }).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  inFlight = false;
                  if (!disposed && watchers.get(threadId) === current && buffered.length > 0) {
                    for (const pending of buffered.splice(0)) {
                      coalescer.push(pending);
                    }
                  }
                }),
              ),
              Effect.ignore,
            ),
          );
        };

        const watcherCoalescer: ReturnType<typeof createBatchCoalescer<ScribeTailRecord>> = {
          push: (item) => {
            if (disposed) return;
            if (inFlight) {
              buffered.push(item);
              return;
            }
            coalescer.push(item);
          },
          flush: () => {
            coalescer.flush();
            drain();
          },
          dispose: () => {
            disposed = true;
            buffered.length = 0;
            coalescer.dispose();
          },
        };

        const watcher: ActiveWatcher = {
          threadId,
          childThreadId,
          childThreadLink,
          taskId: delegated.taskId,
          recording,
          model: chosen.model,
          providerInstanceId: chosen.providerInstanceId,
          scope,
          process: tailProcess,
          coalescer: watcherCoalescer,
          startedCaptainKind,
          state,
          batchesDelivered: 0,
          lastSpeechAt: null,
        };
        watcherRef = watcher;
        watcherCoalescerRef = watcherCoalescer;
        watcherReady = true;
        watchers.set(threadId, watcher);
        for (const pendingRecord of earlyRecords.splice(0)) {
          watcherCoalescer.push(pendingRecord);
        }

        return statusOf(threadId, watcher);
      }).pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            if (watcherRef === undefined || watchers.get(threadId) !== watcherRef) {
              proc?.kill();
            }
            if (recording === "all" && watchers.get(threadId)?.recording !== "all") {
              releaseAllRecordingOwner(threadId);
            }
          }),
        ),
      );
    },
  );

  const update: ScribeTailServiceShape["update"] = Effect.fn("ScribeTailService.update")(
    function* (scope, input) {
      const threadId = yield* resolveThreadId(scope, input.threadId);
      const watcher = watchers.get(threadId);
      if (!watcher) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `No active Tandem tail watcher on thread "${threadId}". Call action "start" first.`,
        });
      }
      const nextState: ScribeTailAdaptiveState = {
        context: input.context !== undefined ? input.context.trim() || null : watcher.state.context,
        flags: input.flags !== undefined ? dedupeList(input.flags) : watcher.state.flags,
        logTo: input.logTo !== undefined ? dedupeList(input.logTo) : watcher.state.logTo,
        heartbeatSeconds:
          input.heartbeatSeconds !== undefined && input.heartbeatSeconds >= 0
            ? Math.trunc(input.heartbeatSeconds)
            : watcher.state.heartbeatSeconds,
      };
      watcher.state = nextState;

      const contextName = `t3-${String(threadId).slice(0, 12)}`;
      syncCliContext(scribeBin, contextName, nextState);

      yield* orchestrator
        .sendToThread(scope, {
          threadId: watcher.childThreadId,
          mode: "auto",
          silent: true,
          message: [
            "[tandem-tail adaptive context updated]",
            `- Focus/context: ${nextState.context ?? "(adaptive default)"}`,
            `- Flags: ${nextState.flags.length > 0 ? nextState.flags.join(", ") : "(none)"}`,
            `- Log targets: ${nextState.logTo.length > 0 ? nextState.logTo.join(", ") : "(none)"}`,
            `- Heartbeat: ${nextState.heartbeatSeconds > 0 ? `${nextState.heartbeatSeconds}s` : "off"}`,
          ].join("\n"),
        })
        .pipe(Effect.ignore);

      return statusOf(threadId, watcher);
    },
  );

  const status: ScribeTailServiceShape["status"] = Effect.fn("ScribeTailService.status")(
    function* (scope, explicitThreadId) {
      const threadId = yield* resolveThreadId(scope, explicitThreadId);
      return statusOf(threadId, watchers.get(threadId));
    },
  );

  const stop: ScribeTailServiceShape["stop"] = Effect.fn("ScribeTailService.stop")(
    function* (scope, explicitThreadId) {
      const threadId = yield* resolveThreadId(scope, explicitThreadId);
      const watcher = watchers.get(threadId);
      lastErrors.delete(threadId);
      if (!watcher) {
        return { stopped: false, threadId, childThreadId: null };
      }
      teardownWatcher(watcher);
      yield* orchestrator
        .cancelTask(scope, {
          taskId: watcher.taskId,
          reason: "Stopped Tandem live tail watcher",
        })
        .pipe(Effect.ignore);
      return { stopped: true, threadId, childThreadId: watcher.childThreadId };
    },
  );

  return ScribeTailService.of({ help, start, update, status, stop });
});

export const layer = Layer.effect(ScribeTailService, make());
