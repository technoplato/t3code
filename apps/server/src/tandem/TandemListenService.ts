// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Spawns the single local tandem/scribe tail process, watches ~/Scribe with fs.watch (zero polling), and writes <stateDir>/tandem-listen.json.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  CommandId,
  MessageId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { FocusedThreadTandemListen } from "@t3tools/contracts/background";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import {
  TANDEM_LISTEN_SCHEMA_VERSION,
  TANDEM_LISTEN_STATE_FILE_NAME,
  TandemListenDiskSnapshot,
  TandemListenError,
  type TandemListenCancelInput,
  type TandemListenCancelResult,
  type TandemListenLine,
  type TandemListenSegmentRef,
  type TandemListenStartInput,
  type TandemListenStatus,
  type TandemListenStopInput,
  type TandemListenStopResult,
  type TandemListenStreamEvent,
} from "@t3tools/contracts/tandemListen";
import {
  buildTandemSegmentLink,
  createTandemRecentUtterance,
  isDuplicateTandemUtterance,
  isTandemSpeakerAllowed,
  matchCaptainThread,
  parseTandemVoiceCommand,
  type TandemCaptainCandidate,
  type TandemRecentUtterance,
} from "@t3tools/shared/tandemVoiceCommands";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ClientViewExport from "../background/ClientViewExport.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as RemoteOpenService from "../remoteOpen/RemoteOpenService.ts";

const STATE_FILE_MODE = 0o600;
const STREAM_PUBSUB_CAPACITY = 128;
const MAX_SESSION_LINES = 500;
const MAX_SESSION_CHARS = 100_000;
const MAX_RECENT_UTTERANCES = 48;
const ECHO_DEDUP_WINDOW_MS = 12_000;
const FS_WATCH_DEBOUNCE_MS = 250;
const RESTART_BACKOFF_INITIAL_MS = 1_500;
const RESTART_BACKOFF_MAX_MS = 30_000;

const encodeDiskSnapshot = Schema.encodeSync(Schema.fromJsonString(TandemListenDiskSnapshot));

export interface TandemTailStreamRecord {
  readonly kind: string;
  readonly recording?: string | undefined;
  readonly folder?: string | undefined;
  readonly device?: string | undefined;
  readonly segmentId?: string | undefined;
  readonly index?: number | undefined;
  readonly startSeconds?: number | undefined;
  readonly speaker?: string | undefined;
  readonly text?: string | undefined;
  readonly at?: string | undefined;
  readonly replay?: boolean | undefined;
  readonly byHim?: boolean | undefined;
  readonly his?: boolean | undefined;
}

export interface TandemTailProcessHandle {
  readonly pid: number | null;
  readonly onLine: (handler: (line: string) => void) => void;
  readonly onExit: (handler: (code: number | null, stderr?: string) => void) => void;
  readonly kill: () => void;
}

export type TandemListenLifecycleEvent =
  | OrchestrationV2DomainEvent
  | {
      readonly type: "thread.archived" | "thread.deleted";
      readonly threadId: ThreadId;
    };

export interface TandemListenDependencies {
  readonly mirrorRoot?: string | undefined;
  readonly tandemBin?: string | undefined;
  readonly checkAvailable?: (() => boolean) | undefined;
  readonly readSelfSpeakerLabels?:
    | ((folderOrRecording: string | undefined) => ReadonlySet<string>)
    | undefined;
  readonly spawnTail?:
    | ((bin: string, args: ReadonlyArray<string>) => TandemTailProcessHandle)
    | undefined;
  readonly enableFsWatch?: boolean | undefined;
  readonly lifecycleEvents?: Stream.Stream<TandemListenLifecycleEvent, never> | undefined;
  readonly writeDiskSnapshot?: ((snapshot: TandemListenDiskSnapshot) => void) | undefined;
}

interface ActiveListenSession {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly startedAt: string;
  readonly startedByClientId: string | null;
  readonly autoSend: boolean;
  readonly recordingIds: Array<string>;
  firstSegment: TandemListenSegmentRef | null;
  lastSegment: TandemListenSegmentRef | null;
  readonly lines: Array<TandemListenLine>;
  totalChars: number;
}

function defaultMirrorRoot(): string {
  return (
    process.env.TANDEM_MIRROR_ROOT?.trim() ||
    process.env.SCRIBE_MIRROR_ROOT?.trim() ||
    NodePath.join(NodeOS.homedir(), "Scribe")
  );
}

function defaultTandemBin(): string {
  const envBin = process.env.TANDEM_BIN?.trim() || process.env.SCRIBE_BIN?.trim();
  if (envBin) return envBin;
  const tandem = NodePath.join(NodeOS.homedir(), ".local", "bin", "tandem");
  if (NodeFS.existsSync(tandem)) return tandem;
  return NodePath.join(NodeOS.homedir(), "Scribe", "bin", "scribe");
}

function isTandemCliBin(binPath: string): boolean {
  return NodePath.basename(binPath).toLowerCase() === "tandem";
}

function buildTailArgs(binPath: string, useDedup: boolean): ReadonlyArray<string> {
  const prefix = isTandemCliBin(binPath) ? ["app", "read", "tail"] : ["tail"];
  return useDedup
    ? [...prefix, "--dedup", "--lines", "0", "--json"]
    : [...prefix, "--recording", "all", "--lines", "0", "--json"];
}

function readJsonFileSafe(filePath: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as unknown;
    return parsed !== null && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractSelfSpeakersFromMeta(meta: Record<string, unknown> | null): ReadonlySet<string> {
  const labels = new Set<string>();
  const speakers = Array.isArray(meta?.speakers) ? meta.speakers : [];
  for (const entry of speakers) {
    if (!entry || typeof entry !== "object") continue;
    const speaker = entry as Record<string, unknown>;
    const label = typeof speaker.label === "string" ? speaker.label.trim() : "";
    if (!label) continue;
    if (speaker.his === true || speaker.guessesHim === true) {
      labels.add(label);
    }
  }
  if (labels.size === 0) {
    const zero = speakers.find(
      (entry): entry is Record<string, unknown> =>
        Boolean(entry) && typeof entry === "object" && (entry as Record<string, unknown>).id === 0,
    );
    if (typeof zero?.label === "string" && zero.label.trim().length > 0) {
      labels.add(zero.label.trim());
    }
  }
  return labels;
}

/**
 * Checks whether a live Tandem mirror recording + CLI binary are present on this host.
 * Returns `false` cleanly on machines without Tandem so clients hide the Listen button.
 */
export function hasLiveTandemMirror(mirrorRoot: string, tandemBin: string): boolean {
  if (!NodeFS.existsSync(tandemBin) || !NodeFS.existsSync(mirrorRoot)) return false;

  const liveDir = NodePath.join(mirrorRoot, "live");
  try {
    const liveEntries = NodeFS.readdirSync(liveDir);
    if (liveEntries.some((name) => !name.startsWith("."))) return true;
  } catch {
    // No live directory yet; fall through to current/recordings check.
  }

  const currentMeta = readJsonFileSafe(NodePath.join(mirrorRoot, "current", "meta.json"));
  if (currentMeta?.state === "live") return true;

  const recordingsDir = NodePath.join(mirrorRoot, "recordings");
  try {
    const entries = NodeFS.readdirSync(recordingsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const meta = readJsonFileSafe(NodePath.join(recordingsDir, entry.name, "meta.json"));
      if (meta?.state === "live") return true;
    }
  } catch {
    // No recordings directory yet.
  }
  return false;
}

function defaultReadSelfSpeakerLabels(
  mirrorRoot: string,
  folderOrRecording: string | undefined,
): ReadonlySet<string> {
  if (folderOrRecording) {
    const directMeta = readJsonFileSafe(
      NodePath.join(mirrorRoot, "recordings", folderOrRecording, "meta.json"),
    );
    if (directMeta) {
      return extractSelfSpeakersFromMeta(directMeta);
    }
  }
  return extractSelfSpeakersFromMeta(
    readJsonFileSafe(NodePath.join(mirrorRoot, "current", "meta.json")),
  );
}

const MAX_STDERR_CHARS = 2_048;

function defaultSpawnTail(binPath: string, args: ReadonlyArray<string>): TandemTailProcessHandle {
  const child = NodeChildProcess.spawn(binPath, [...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let buffer = "";
  let stderrBuffer = "";
  let exitFired = false;
  const lineHandlers: Array<(line: string) => void> = [];
  const exitHandlers: Array<(code: number | null, stderr?: string) => void> = [];

  const fireExit = (code: number | null) => {
    if (exitFired) return;
    exitFired = true;
    const stderr = stderrBuffer.trim();
    for (const handler of exitHandlers) handler(code, stderr);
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
    stderrBuffer = (stderrBuffer + chunk).slice(-MAX_STDERR_CHARS);
  });
  child.on("exit", (code) => fireExit(code));
  child.on("error", (err) => {
    stderrBuffer = (
      stderrBuffer + (err instanceof Error ? `\n${err.message}` : `\n${String(err)}`)
    ).slice(-MAX_STDERR_CHARS);
    fireExit(1);
  });

  return {
    pid: child.pid ?? null,
    onLine: (handler) => {
      lineHandlers.push(handler);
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

function writeTandemListenDiskSnapshotAtomically(
  stateDir: string,
  snapshot: TandemListenDiskSnapshot,
): void {
  const filePath = NodePath.join(stateDir, TANDEM_LISTEN_STATE_FILE_NAME);
  const tmpPath = `${filePath}.tmp.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}`;
  try {
    NodeFS.mkdirSync(stateDir, { recursive: true });
    NodeFS.writeFileSync(tmpPath, `${encodeDiskSnapshot(snapshot)}\n`, {
      encoding: "utf8",
      mode: STATE_FILE_MODE,
    });
    NodeFS.chmodSync(tmpPath, STATE_FILE_MODE);
    NodeFS.renameSync(tmpPath, filePath);
  } catch {
    try {
      NodeFS.rmSync(tmpPath, { force: true });
    } catch {
      // Best-effort cleanup
    }
  }
}

function nonEmptyStringId(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

/** Parses one NDJSON line emitted by `tandem app read tail --recording all --lines 0 --json`. */
export function parseTandemTailStreamLine(raw: string): TandemTailStreamRecord | null {
  try {
    const parsed = JSON.parse(raw) as {
      readonly type?: unknown;
      readonly recording?: unknown;
      readonly folder?: unknown;
      readonly device?: unknown;
      readonly record?: Record<string, unknown>;
    };
    const isEnvelope =
      parsed.type === "record" && parsed.record !== null && typeof parsed.record === "object";
    const rec = isEnvelope
      ? (parsed.record as Record<string, unknown>)
      : typeof (parsed as Record<string, unknown>).kind === "string"
        ? (parsed as Record<string, unknown>)
        : null;
    if (rec === null) return null;

    const kind = typeof rec.kind === "string" ? rec.kind : "";
    if (kind !== "segment.final" && kind !== "segment.revised" && kind !== "speakers") {
      return null;
    }

    const folder = nonEmptyStringId(parsed.folder) ?? nonEmptyStringId(rec.folder);
    const device = nonEmptyStringId(parsed.device) ?? nonEmptyStringId(rec.device);
    const recording =
      nonEmptyStringId(parsed.recording) ?? nonEmptyStringId(rec.recording) ?? folder;
    const segmentId = nonEmptyStringId(rec.segment) ?? nonEmptyStringId(rec.segmentId);
    const text = typeof rec.text === "string" ? rec.text.trim() : undefined;
    if (kind !== "speakers" && (!text || text.length === 0)) {
      return null;
    }

    return {
      kind,
      ...(recording === undefined ? {} : { recording }),
      ...(folder === undefined ? {} : { folder }),
      ...(device === undefined ? {} : { device }),
      ...(segmentId === undefined ? {} : { segmentId }),
      ...(typeof rec.index === "number" && Number.isFinite(rec.index)
        ? { index: Math.trunc(rec.index) }
        : {}),
      ...(typeof rec.start === "number" && Number.isFinite(rec.start)
        ? { startSeconds: rec.start }
        : {}),
      ...(typeof rec.speaker === "string" ? { speaker: rec.speaker } : {}),
      ...(text === undefined ? {} : { text }),
      ...(typeof rec.at === "string" ? { at: rec.at } : {}),
      ...(typeof rec.replay === "boolean" ? { replay: rec.replay } : {}),
      ...(typeof rec.byHim === "boolean" ? { byHim: rec.byHim } : {}),
      ...(typeof rec.his === "boolean" ? { his: rec.his } : {}),
    };
  } catch {
    return null;
  }
}

function segmentRefFromLine(line: TandemListenLine): TandemListenSegmentRef {
  return {
    recordingId: line.recordingId,
    folder: line.folder,
    device: line.device,
    segmentId: line.segmentId,
    index: line.index,
    startSeconds: line.startSeconds,
    at: line.at,
    link: line.link,
  };
}

function formatMessageWithSegmentMetadata(
  text: string,
  firstSegment: TandemListenSegmentRef | null,
  lastSegment: TandemListenSegmentRef | null,
): string {
  const link = firstSegment?.link ?? lastSegment?.link ?? null;
  if (!link) return text;
  const firstIdx = firstSegment?.index;
  const lastIdx = lastSegment?.index;
  const label =
    firstIdx !== null && firstIdx !== undefined && lastIdx !== null && lastIdx !== undefined
      ? firstIdx === lastIdx
        ? `Tandem #${firstIdx}`
        : `Tandem #${firstIdx}–#${lastIdx}`
      : "Tandem";
  return `${text}\n\n[${label}](${link})`;
}

function emptyStatus(available: boolean): TandemListenStatus {
  return {
    available,
    active: false,
    threadId: null,
    startedAt: null,
    startedByClientId: null,
    recordingIds: [],
    firstSegment: null,
    lastSegment: null,
    lines: [],
    autoSend: true,
  };
}

export class TandemListenService extends Context.Reference<{
  readonly start: (
    input: TandemListenStartInput,
  ) => Effect.Effect<TandemListenStatus, TandemListenError>;
  readonly stop: (
    input?: TandemListenStopInput,
  ) => Effect.Effect<TandemListenStopResult, TandemListenError>;
  readonly cancel: (input?: TandemListenCancelInput) => Effect.Effect<TandemListenCancelResult>;
  readonly status: Effect.Effect<TandemListenStatus>;
  readonly streamEvents: Stream.Stream<TandemListenStreamEvent>;
}>("t3/tandem/TandemListenService", {
  defaultValue: () => ({
    start: () => Effect.fail(new TandemListenError({ reason: "unavailable" })),
    stop: () =>
      Effect.succeed({
        stopped: false,
        sent: false,
        threadId: null,
        text: "",
        lineCount: 0,
        messageId: null,
        runId: null,
        firstSegment: null,
        lastSegment: null,
      }),
    cancel: () =>
      Effect.succeed({
        cancelled: false,
        threadId: null,
        discardedLines: 0,
      }),
    status: Effect.succeed(emptyStatus(false)),
    streamEvents: Stream.make({ type: "snapshot", status: emptyStatus(false) }),
  }),
}) {}

function attachMirrorWatchers(mirrorRoot: string, onChange: () => void): Array<NodeFS.FSWatcher> {
  const watchers: Array<NodeFS.FSWatcher> = [];
  if (!NodeFS.existsSync(mirrorRoot)) return watchers;
  for (const watchTarget of [
    mirrorRoot,
    NodePath.join(mirrorRoot, "live"),
    NodePath.join(mirrorRoot, "recordings"),
  ]) {
    if (!NodeFS.existsSync(watchTarget)) continue;
    try {
      const watcher = NodeFS.watch(watchTarget, { persistent: false }, onChange);
      watcher.on("error", () => {});
      watchers.push(watcher);
    } catch {
      // Optional fs watcher; never fatal.
    }
  }
  return watchers;
}

function closeMirrorWatchers(watchers: Array<NodeFS.FSWatcher>): void {
  for (const watcher of watchers.splice(0)) {
    try {
      watcher.close();
    } catch {
      // ignore
    }
  }
}

export const makeWithOptions = Effect.fn("TandemListenService.makeWithOptions")(function* (
  deps: TandemListenDependencies = {},
) {
  const config = yield* ServerConfig.ServerConfig;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const clientViewExport = yield* ClientViewExport.ClientViewExport;
  const remoteOpen = yield* RemoteOpenService.RemoteOpenService;
  const threadsOption = yield* Effect.serviceOption(
    ThreadManagementService.ThreadManagementService,
  );
  const projectStoreOption = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);

  const mirrorRoot = deps.mirrorRoot ?? defaultMirrorRoot();
  const tandemBin = deps.tandemBin ?? defaultTandemBin();
  const checkAvailable = deps.checkAvailable ?? (() => hasLiveTandemMirror(mirrorRoot, tandemBin));
  const readSelfSpeakers =
    deps.readSelfSpeakerLabels ??
    ((folderOrRecording: string | undefined) =>
      defaultReadSelfSpeakerLabels(mirrorRoot, folderOrRecording));
  const spawnTail = deps.spawnTail ?? defaultSpawnTail;
  const writeDisk =
    deps.writeDiskSnapshot ??
    ((snapshot: TandemListenDiskSnapshot) =>
      writeTandemListenDiskSnapshotAtomically(config.stateDir, snapshot));

  const semaphore = yield* Semaphore.make(1);
  const pubSub = yield* PubSub.sliding<TandemListenStreamEvent>(STREAM_PUBSUB_CAPACITY);
  const recordQueue = yield* Queue.unbounded<TandemTailStreamRecord>();
  const availableRef = yield* Ref.make<boolean>(checkAvailable());
  const sessionRef = yield* Ref.make<ActiveListenSession | null>(null);
  const recentUtterancesRef = yield* Ref.make<ReadonlyArray<TandemRecentUtterance>>([]);
  const speakerCache = new Map<string, ReadonlySet<string>>();

  let tailProcess: TandemTailProcessHandle | null = null;
  let dedupSupported = true;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let restartDelayMs = RESTART_BACKOFF_INITIAL_MS;
  let watchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  const fsWatchers: Array<NodeFS.FSWatcher> = [];

  const nowIso = Effect.map(Clock.currentTimeMillis, (ms) =>
    DateTime.formatIso(DateTime.makeUnsafe(Math.max(0, Math.trunc(ms)))),
  );

  const buildStatus = Effect.fnUntraced(function* () {
    const available = yield* Ref.get(availableRef);
    const session = yield* Ref.get(sessionRef);
    if (session === null) {
      return emptyStatus(available);
    }
    return {
      available,
      active: true,
      threadId: session.threadId,
      startedAt: session.startedAt,
      startedByClientId: session.startedByClientId,
      recordingIds: [...session.recordingIds],
      firstSegment: session.firstSegment,
      lastSegment: session.lastSegment,
      lines: [...session.lines],
      autoSend: session.autoSend,
    } satisfies TandemListenStatus;
  });

  const syncPresenceExports = Effect.fn("TandemListenService.syncPresenceExports")(function* () {
    const session = yield* Ref.get(sessionRef);
    const updatedAt = yield* nowIso;
    const focusedState: FocusedThreadTandemListen =
      session === null
        ? { active: false, threadId: null, startedAt: null }
        : { active: true, threadId: session.threadId, startedAt: session.startedAt };
    yield* clientViewExport.setTandemListenState(focusedState).pipe(Effect.ignore);
    writeDisk({
      schemaVersion: TANDEM_LISTEN_SCHEMA_VERSION,
      updatedAt,
      serverPid: process.pid,
      active: session !== null,
      threadId: session?.threadId ?? null,
      startedAt: session?.startedAt ?? null,
      startedByClientId: session?.startedByClientId ?? null,
      recordingIds: session ? [...session.recordingIds] : [],
      lineCount: session?.lines.length ?? 0,
    });
  });

  const publishEvent = (event: TandemListenStreamEvent) =>
    PubSub.publish(pubSub, event).pipe(Effect.asVoid);

  const stopUnlocked = Effect.fn("TandemListenService.stopUnlocked")(function* (
    input?: TandemListenStopInput,
  ): Effect.fn.Return<TandemListenStopResult, TandemListenError> {
    const session = yield* Ref.get(sessionRef);
    if (
      session === null ||
      (input?.threadId !== undefined && input.threadId !== session.threadId)
    ) {
      return {
        stopped: false,
        sent: false,
        threadId: null,
        text: "",
        lineCount: 0,
        messageId: null,
        runId: null,
        firstSegment: null,
        lastSegment: null,
      };
    }

    const text = session.lines
      .map((line) => line.text.trim())
      .filter((segment) => segment.length > 0)
      .join(" ");
    const shouldSend = (input?.send ?? session.autoSend) && text.length > 0;
    const lineCount = session.lines.length;
    const firstSegment = session.firstSegment;
    const lastSegment = session.lastSegment;

    yield* Ref.set(sessionRef, null);
    yield* syncPresenceExports();

    let messageId: MessageId | null = null;
    let runId: TandemListenStopResult["runId"] = null;
    let sent = false;

    if (shouldSend) {
      if (Option.isNone(threadsOption)) {
        const status = yield* buildStatus();
        const result: TandemListenStopResult = {
          stopped: true,
          sent: false,
          threadId: session.threadId,
          text,
          lineCount,
          messageId: null,
          runId: null,
          firstSegment,
          lastSegment,
        };
        yield* publishEvent({ type: "session.stopped", result, status });
        return yield* new TandemListenError({
          reason: "send-failed",
          threadId: session.threadId,
        });
      }

      const projectId =
        session.projectId ??
        (yield* threadsOption.value.getThreadShell(session.threadId).pipe(
          Effect.map((shell) => shell?.projectId ?? null),
          Effect.orElseSucceed(() => null),
        ));
      if (projectId === null) {
        const status = yield* buildStatus();
        const result: TandemListenStopResult = {
          stopped: true,
          sent: false,
          threadId: session.threadId,
          text,
          lineCount,
          messageId: null,
          runId: null,
          firstSegment,
          lastSegment,
        };
        yield* publishEvent({ type: "session.stopped", result, status });
        return yield* new TandemListenError({
          reason: "send-failed",
          threadId: session.threadId,
        });
      }

      const commandId = CommandId.make(NodeCrypto.randomUUID());
      const nextMessageId = MessageId.make(NodeCrypto.randomUUID());
      const messageText = formatMessageWithSegmentMetadata(text, firstSegment, lastSegment);

      const sendResult = yield* threadsOption.value
        .sendToThread({
          projectId,
          commandId,
          threadId: session.threadId,
          messageId: nextMessageId,
          text: messageText,
          attachments: [],
          mode: "auto",
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new TandemListenError({
                reason: "send-failed",
                threadId: session.threadId,
                cause,
              }),
          ),
          Effect.result,
        );

      if (sendResult._tag === "Failure") {
        const status = yield* buildStatus();
        const result: TandemListenStopResult = {
          stopped: true,
          sent: false,
          threadId: session.threadId,
          text,
          lineCount,
          messageId: null,
          runId: null,
          firstSegment,
          lastSegment,
        };
        yield* publishEvent({ type: "session.stopped", result, status });
        return yield* sendResult.failure;
      }

      messageId = sendResult.success.message.id;
      runId = sendResult.success.run.id;
      sent = true;
    }

    const result: TandemListenStopResult = {
      stopped: true,
      sent,
      threadId: session.threadId,
      text,
      lineCount,
      messageId,
      runId,
      firstSegment,
      lastSegment,
    };
    const status = yield* buildStatus();
    yield* publishEvent({ type: "session.stopped", result, status });
    return result;
  });

  const cancelUnlocked = Effect.fn("TandemListenService.cancelUnlocked")(function* (
    input?: TandemListenCancelInput,
  ): Effect.fn.Return<TandemListenCancelResult> {
    const session = yield* Ref.get(sessionRef);
    if (
      session === null ||
      (input?.threadId !== undefined && input.threadId !== session.threadId)
    ) {
      return {
        cancelled: false,
        threadId: null,
        discardedLines: 0,
      };
    }
    const result: TandemListenCancelResult = {
      cancelled: true,
      threadId: session.threadId,
      discardedLines: session.lines.length,
    };
    yield* Ref.set(sessionRef, null);
    yield* syncPresenceExports();
    const status = yield* buildStatus();
    yield* publishEvent({ type: "session.cancelled", result, status });
    return result;
  });

  const startUnlocked = Effect.fn("TandemListenService.startUnlocked")(function* (
    input: TandemListenStartInput,
  ): Effect.fn.Return<TandemListenStatus, TandemListenError> {
    const available = yield* Ref.get(availableRef);
    if (!available) {
      return yield* new TandemListenError({
        reason: "unavailable",
        threadId: input.threadId,
      });
    }
    let projectId: ProjectId | null = null;
    if (Option.isSome(threadsOption)) {
      const shell = yield* threadsOption.value
        .getThreadShell(input.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) {
        return yield* new TandemListenError({
          reason: "thread-not-found",
          threadId: input.threadId,
        });
      }
      projectId = shell.projectId;
    }

    const existing = yield* Ref.get(sessionRef);
    if (existing !== null && existing.threadId !== input.threadId) {
      yield* cancelUnlocked();
    } else if (existing !== null && existing.threadId === input.threadId) {
      return yield* buildStatus();
    }

    const startedAt = yield* nowIso;
    yield* Ref.set(sessionRef, {
      threadId: input.threadId,
      projectId,
      startedAt,
      startedByClientId: input.clientId ?? null,
      autoSend: input.autoSend ?? true,
      recordingIds: [],
      firstSegment: null,
      lastSegment: null,
      lines: [],
      totalChars: 0,
    });
    yield* syncPresenceExports();
    const status = yield* buildStatus();
    yield* publishEvent({ type: "snapshot", status });
    return status;
  });

  const openMatchedCaptainOnFocusedDevice = Effect.fn(
    "TandemListenService.openMatchedCaptainOnFocusedDevice",
  )(function* (captainQuery: string) {
    if (Option.isNone(threadsOption)) return;
    const listed = yield* threadsOption.value
      .listProjectThreads({ includeSubagents: false })
      .pipe(Effect.orElseSucceed(() => []));
    const projectTitles = new Map<string, string>();
    if (Option.isSome(projectStoreOption)) {
      const snapshot = yield* projectStoreOption.value.list().pipe(Effect.orElseSucceed(() => []));
      for (const project of snapshot) {
        projectTitles.set(project.projectId, project.title);
      }
    }

    const candidates: Array<TandemCaptainCandidate & { readonly threadId: ThreadId }> = [];
    for (const entry of listed) {
      if (!entry.isCaptain) {
        continue;
      }
      candidates.push({
        threadId: entry.id,
        title: entry.title,
        projectTitle: projectTitles.get(entry.projectId) ?? null,
        captainKind: entry.captainKind ?? "project",
      });
    }
    const matched = matchCaptainThread(captainQuery, candidates);
    if (matched === null) return;

    const focused = yield* clientViewExport.getFocusedThread.pipe(Effect.orElseSucceed(() => null));
    const focusedClientId =
      focused?.device?.clientId ?? focused?.recentFocused[0]?.device.clientId ?? null;
    const devices = yield* remoteOpen.listDevices.pipe(Effect.orElseSucceed(() => []));
    const targetDevice =
      (focusedClientId !== null
        ? devices.find((device) => device.connectedClientIds.includes(focusedClientId))
        : undefined) ??
      devices.find((device) => device.connected) ??
      devices[0];
    const deviceId =
      targetDevice?.id ?? (focusedClientId !== null ? `client:${focusedClientId}` : null);
    if (deviceId === null) return;

    const environmentId = yield* serverEnvironment.getEnvironmentId;
    yield* remoteOpen
      .openThread({
        deviceId,
        threadId: matched.threadId,
        environmentId,
      })
      .pipe(Effect.ignore);
  });

  const handleParsedRecord = Effect.fn("TandemListenService.handleParsedRecord")(function* (
    record: TandemTailStreamRecord,
  ) {
    const cacheKey = record.folder ?? record.recording ?? "current";
    if (record.kind === "speakers") {
      speakerCache.delete(cacheKey);
      return;
    }

    let selfSpeakers = speakerCache.get(cacheKey);
    if (selfSpeakers === undefined) {
      selfSpeakers = readSelfSpeakers(record.folder ?? record.recording);
      speakerCache.set(cacheKey, selfSpeakers);
    }

    if (
      !isTandemSpeakerAllowed(record, selfSpeakers, {
        allowRevised: true,
      })
    ) {
      return;
    }

    const text = record.text?.trim() ?? "";
    if (text.length === 0) return;

    // In-place revision for an already-captured segment in the active session (never triggers commands).
    if (record.kind === "segment.revised") {
      if (!record.segmentId) return;
      yield* semaphore.withPermits(1)(
        Effect.gen(function* () {
          const session = yield* Ref.get(sessionRef);
          if (session === null) return;
          const targetIndex = session.lines.findIndex(
            (line) =>
              line.segmentId !== null &&
              line.segmentId.toLowerCase() === record.segmentId!.toLowerCase(),
          );
          if (targetIndex === -1) return;
          const existing = session.lines[targetIndex]!;
          if (existing.text === text) return;
          const updated: TandemListenLine = { ...existing, text };
          session.totalChars += text.length - existing.text.length;
          session.lines[targetIndex] = updated;
          const status = yield* buildStatus();
          yield* publishEvent({
            type: "line.revised",
            threadId: session.threadId,
            line: updated,
            status,
          });
        }),
      );
      return;
    }

    // segment.final: deduplicate dual-mic echoes across live recordings.
    const observedAtMs = yield* Clock.currentTimeMillis;
    const candidate = createTandemRecentUtterance({
      text,
      segmentId: record.segmentId,
      recordingId: record.recording,
      device: record.device,
      observedAtMs,
    });
    const duplicate = yield* Ref.modify(recentUtterancesRef, (recent) => {
      if (isDuplicateTandemUtterance(recent, candidate, ECHO_DEDUP_WINDOW_MS)) {
        return [true, recent] as const;
      }
      const pruned = recent.filter((item) => observedAtMs - item.observedAtMs <= 60_000);
      const next = [...pruned, candidate].slice(-MAX_RECENT_UTTERANCES);
      return [false, next] as const;
    });
    if (duplicate) return;

    // Check hands-free voice commands before capturing speech.
    const voiceCommand = parseTandemVoiceCommand(text);
    if (voiceCommand !== null) {
      if (voiceCommand.kind === "listen") {
        const activeSession = yield* Ref.get(sessionRef);
        if (activeSession !== null) return;
        const focused = yield* clientViewExport.getFocusedThread.pipe(
          Effect.orElseSucceed(() => null),
        );
        const localEnvironmentId = yield* serverEnvironment.getEnvironmentId;
        if (
          focused === null ||
          focused.focusedThreadId === null ||
          (!focused.appActive && !focused.visible) ||
          (focused.environmentId !== null && focused.environmentId !== localEnvironmentId)
        ) {
          return;
        }
        yield* semaphore
          .withPermits(1)(
            startUnlocked({
              threadId: focused.focusedThreadId,
              ...(focused.device?.clientId ? { clientId: focused.device.clientId } : {}),
              autoSend: true,
            }),
          )
          .pipe(Effect.ignore);
        return;
      }

      if (voiceCommand.kind === "stop") {
        const activeSession = yield* Ref.get(sessionRef);
        if (activeSession === null) return;
        yield* semaphore.withPermits(1)(stopUnlocked()).pipe(Effect.ignore);
        return;
      }

      if (voiceCommand.kind === "go-to-captain") {
        yield* openMatchedCaptainOnFocusedDevice(voiceCommand.captainQuery);
        return;
      }
    }

    // Append final line to active Listen session if one is open.
    yield* semaphore.withPermits(1)(
      Effect.gen(function* () {
        const session = yield* Ref.get(sessionRef);
        if (session === null) return;
        if (
          session.lines.length >= MAX_SESSION_LINES ||
          session.totalChars + text.length > MAX_SESSION_CHARS
        ) {
          return;
        }
        const at = record.at ?? (yield* nowIso);
        const link = buildTandemSegmentLink({
          recordingId: record.recording,
          segmentId: record.segmentId,
          startSeconds: record.startSeconds,
        });
        const line: TandemListenLine = {
          id: record.segmentId ?? NodeCrypto.randomUUID(),
          text,
          speaker: record.speaker ?? null,
          recordingId: record.recording ?? null,
          folder: record.folder ?? null,
          device: record.device ?? null,
          segmentId: record.segmentId ?? null,
          index: record.index ?? null,
          startSeconds: record.startSeconds ?? null,
          at,
          link,
        };
        session.lines.push(line);
        session.totalChars += text.length;
        if (line.recordingId !== null && !session.recordingIds.includes(line.recordingId)) {
          session.recordingIds.push(line.recordingId);
        }
        const segRef = segmentRefFromLine(line);
        if (session.firstSegment === null) {
          session.firstSegment = segRef;
        }
        session.lastSegment = segRef;
        yield* syncPresenceExports();
        const status = yield* buildStatus();
        yield* publishEvent({
          type: "line.appended",
          threadId: session.threadId,
          line,
          status,
        });
      }),
    );
  });

  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);

  // Process tail records strictly FIFO on one scoped fiber so bursts never reorder or race dedup.
  yield* Stream.fromQueue(recordQueue).pipe(
    Stream.runForEach((record) => handleParsedRecord(record).pipe(Effect.ignore)),
    Effect.forkScoped,
  );

  const stopTailProcess = () => {
    if (restartTimer !== null) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (tailProcess !== null) {
      const proc = tailProcess;
      tailProcess = null;
      proc.kill();
    }
  };

  const ensureTailRunning = () => {
    if (closed || tailProcess !== null) return;
    const spawnedWithDedup = dedupSupported;
    let sawStdoutLine = false;
    const proc = spawnTail(tandemBin, buildTailArgs(tandemBin, spawnedWithDedup));
    tailProcess = proc;
    proc.onLine((rawLine) => {
      sawStdoutLine = true;
      const parsed = parseTandemTailStreamLine(rawLine);
      if (parsed === null) return;
      restartDelayMs = RESTART_BACKOFF_INITIAL_MS;
      Queue.offerUnsafe(recordQueue, parsed);
    });
    proc.onExit((code, stderr) => {
      if (tailProcess === proc) {
        tailProcess = null;
      }
      if (closed) return;
      // Graceful fallback if an older tandem/scribe binary rejects `--dedup`: immediately respawn
      // with `--recording all --lines 0 --json` and rely on local cross-mic echo dedup.
      const rejectedDedup =
        spawnedWithDedup &&
        !sawStdoutLine &&
        code !== 0 &&
        (stderr === undefined ||
          stderr.length === 0 ||
          /dedup|unknown|invalid|unrecognized|flag|option/i.test(stderr));
      if (rejectedDedup) {
        dedupSupported = false;
        if (checkAvailable()) {
          ensureTailRunning();
        }
        return;
      }
      const stillAvailable = checkAvailable();
      runFork(
        Effect.gen(function* () {
          const changed = yield* Ref.modify(
            availableRef,
            (cur) => [cur !== stillAvailable, stillAvailable] as const,
          );
          if (changed) {
            const status = yield* buildStatus();
            yield* publishEvent({ type: "snapshot", status });
          }
        }).pipe(Effect.ignore),
      );
      if (!stillAvailable) return;
      const delay = restartDelayMs;
      restartDelayMs = Math.min(RESTART_BACKOFF_MAX_MS, restartDelayMs * 2);
      restartTimer = setTimeout(() => {
        restartTimer = null;
        if (!closed && checkAvailable()) {
          ensureTailRunning();
        }
      }, delay);
    });
  };

  const reconcileAvailability = () => {
    if (closed) return;
    const nextAvailable = checkAvailable();
    if (nextAvailable) {
      ensureTailRunning();
    } else {
      stopTailProcess();
    }
    runFork(
      Effect.gen(function* () {
        const changed = yield* Ref.modify(
          availableRef,
          (cur) => [cur !== nextAvailable, nextAvailable] as const,
        );
        if (changed) {
          const status = yield* buildStatus();
          yield* publishEvent({ type: "snapshot", status });
        }
      }).pipe(Effect.ignore),
    );
  };

  // Start single shared tail stream immediately when a live Tandem mirror is already available.
  if (yield* Ref.get(availableRef)) {
    ensureTailRunning();
  }

  // Event-driven filesystem watch (zero polling!) for Tandem recording start/stop availability.
  if (deps.enableFsWatch !== false) {
    const scheduleReconcile = () => {
      if (closed) return;
      if (watchDebounceTimer !== null) clearTimeout(watchDebounceTimer);
      watchDebounceTimer = setTimeout(() => {
        watchDebounceTimer = null;
        reconcileAvailability();
      }, FS_WATCH_DEBOUNCE_MS);
    };
    fsWatchers.push(...attachMirrorWatchers(mirrorRoot, scheduleReconcile));
  }

  // Write clean initial disk snapshot at startup.
  yield* syncPresenceExports();

  // Auto-cancel active Listen if the listening thread is archived or deleted.
  const lifecycleEvents =
    deps.lifecycleEvents ??
    (Option.isSome(threadsOption) && typeof threadsOption.value.streamReactorEvents === "function"
      ? threadsOption.value.streamReactorEvents("lifecycle").pipe(Stream.catch(() => Stream.empty))
      : undefined);
  if (lifecycleEvents !== undefined) {
    yield* Effect.forkScoped(
      Stream.runForEach(lifecycleEvents, (event) => {
        if (event.type !== "thread.archived" && event.type !== "thread.deleted") {
          return Effect.void;
        }
        return semaphore
          .withPermits(1)(cancelUnlocked({ threadId: event.threadId }))
          .pipe(Effect.asVoid);
      }).pipe(Effect.ignore),
    );
  }

  // Clean teardown on server shutdown.
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      closed = true;
      if (watchDebounceTimer !== null) {
        clearTimeout(watchDebounceTimer);
        watchDebounceTimer = null;
      }
      closeMirrorWatchers(fsWatchers);
      stopTailProcess();
      yield* Ref.set(sessionRef, null);
      yield* syncPresenceExports();
    }).pipe(Effect.ignore),
  );

  const start = Effect.fn("TandemListenService.start")((input: TandemListenStartInput) =>
    semaphore.withPermits(1)(startUnlocked(input)),
  );

  const stop = Effect.fn("TandemListenService.stop")((input?: TandemListenStopInput) =>
    semaphore.withPermits(1)(stopUnlocked(input)),
  );

  const cancel = Effect.fn("TandemListenService.cancel")((input?: TandemListenCancelInput) =>
    semaphore.withPermits(1)(cancelUnlocked(input)),
  );

  const status = buildStatus();

  const streamEvents: Stream.Stream<TandemListenStreamEvent> = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(pubSub);
      const initial = yield* buildStatus();
      const initialEvent: TandemListenStreamEvent = { type: "snapshot", status: initial };
      return Stream.concat(Stream.make(initialEvent), Stream.fromSubscription(subscription));
    }),
  );

  return TandemListenService.of({
    start,
    stop,
    cancel,
    status,
    streamEvents,
  });
});

export const layer = Layer.effect(TandemListenService, makeWithOptions());
