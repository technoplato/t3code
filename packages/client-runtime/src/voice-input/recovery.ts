import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import {
  resolveTranscriptCommit,
  runBackgroundTranscription,
  whenVoiceSessionReleased,
  type VoiceDraftSnapshot,
} from "./controller.ts";
import { AudioDestination } from "./destination.ts";

export const PENDING_DICTATION_SCHEMA_VERSION = 1 as const;

/** Recovery gives up on a dictation this long after it was recorded. */
export const PENDING_DICTATION_TTL_MS = 7 * 24 * 60 * 60 * 1_000;
export const PENDING_DICTATION_MAX_ATTEMPTS = 10;
const RETRY_BASE_MS = 60_000;

export const DICTATION_RECOVERED_MESSAGE = msg("Recovered dictation into draft");

export const PendingDictationAudioFormat = Schema.Literals(["caf-pcm16", "pcm16", "wav", "m4a"]);
export type PendingDictationAudioFormat = typeof PendingDictationAudioFormat.Type;

export const PendingDictationState = Schema.Literals([
  "recording",
  "pending_transcribe",
  "transcribing",
  // The draft is saved or the dictation was discarded: only deleting what is left remains.
  "committed",
]);
export type PendingDictationState = typeof PendingDictationState.Type;

export const PendingDictationDraftSnapshot = Schema.Struct({
  text: Schema.String,
  selectionStart: Schema.optionalKey(Schema.Number),
  selectionEnd: Schema.optionalKey(Schema.Number),
});
export type PendingDictationDraftSnapshot = typeof PendingDictationDraftSnapshot.Type;

export const PendingDictationRecord = Schema.Struct({
  schemaVersion: Schema.Literal(PENDING_DICTATION_SCHEMA_VERSION),
  id: Schema.String,
  ownerKey: Schema.String,
  threadId: Schema.optionalKey(Schema.String),
  environmentId: Schema.optionalKey(Schema.String),
  draftSnapshot: PendingDictationDraftSnapshot,
  audioRef: Schema.String,
  audioFormat: PendingDictationAudioFormat,
  locale: Schema.String,
  partialText: Schema.optionalKey(Schema.String),
  /**
   * Partial transcript already written into the draft while offline so a subsequent
   * full audio recovery can upgrade it in place without duplicating words.
   */
  partialCommittedText: Schema.optionalKey(Schema.String),
  /** The finished transcript, so a failed draft save never transcribes the audio again. */
  finalText: Schema.optionalKey(Schema.String),
  /** `finalText` or `partialCommittedText` went to the draft, but the draft's save is unconfirmed. */
  commitUnconfirmed: Schema.optionalKey(Schema.Boolean),
  /** Where this audio was allowed to go when it was recorded. Recovery never sends it elsewhere. */
  destination: Schema.optionalKey(AudioDestination),
  attemptCount: Schema.optionalKey(Schema.Number),
  nextAttemptAtMs: Schema.optionalKey(Schema.Number),
  state: PendingDictationState,
  startedAtMs: Schema.Number,
  updatedAtMs: Schema.Number,
});
export type PendingDictationRecord = typeof PendingDictationRecord.Type;

export const PendingDictationJournal = Schema.Struct({
  schemaVersion: Schema.Literal(PENDING_DICTATION_SCHEMA_VERSION),
  records: Schema.Array(PendingDictationRecord),
});
export type PendingDictationJournal = typeof PendingDictationJournal.Type;

const decodeRecordOption = Schema.decodeUnknownOption(PendingDictationRecord);
const decodeRecordJsonOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(PendingDictationRecord),
);
const encodeRecordJsonSync = Schema.encodeUnknownSync(
  Schema.fromJsonString(PendingDictationRecord),
);
const decodeJournalJsonOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(PendingDictationJournal),
);
const encodeJournalJsonSync = Schema.encodeUnknownSync(
  Schema.fromJsonString(PendingDictationJournal),
);

export function decodePendingDictationRecord(value: unknown): PendingDictationRecord | null {
  const decoded = decodeRecordOption(value);
  return decoded._tag === "Some" ? decoded.value : null;
}

export function decodePendingDictationRecordJson(raw: string): PendingDictationRecord | null {
  const decoded = decodeRecordJsonOption(raw);
  return decoded._tag === "Some" ? decoded.value : null;
}

/** Written by a newer app version: a downgraded app must neither overwrite nor delete it. */
export function isNewerPendingDictationJson(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      "schemaVersion" in parsed &&
      typeof parsed.schemaVersion === "number" &&
      parsed.schemaVersion > PENDING_DICTATION_SCHEMA_VERSION
    );
  } catch {
    return false;
  }
}

export function encodePendingDictationRecordJson(record: PendingDictationRecord): string {
  return encodeRecordJsonSync(record);
}

export function decodePendingDictationJournalJson(
  raw: string,
): ReadonlyArray<PendingDictationRecord> {
  const decoded = decodeJournalJsonOption(raw);
  if (decoded._tag === "Some") return decoded.value.records;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "records" in parsed &&
      Array.isArray(parsed.records)
    ) {
      return parsed.records.flatMap((entry) => {
        const valid = decodePendingDictationRecord(entry);
        return valid ? [valid] : [];
      });
    }
  } catch {
    // Corrupted journal file is treated as empty rather than crashing startup.
  }
  return [];
}

export function encodePendingDictationJournalJson(
  records: ReadonlyArray<PendingDictationRecord>,
): string {
  return encodeJournalJsonSync({
    schemaVersion: PENDING_DICTATION_SCHEMA_VERSION,
    records: [...records],
  });
}

/** Extracts `environmentId` and `threadId` from scoped keys (`envId:threadId`) when present. */
export function parsePendingDictationOwnerScope(ownerKey: string): {
  readonly environmentId?: string;
  readonly threadId?: string;
} {
  const trimmed = ownerKey.trim();
  if (!trimmed || trimmed.startsWith("[") || trimmed.startsWith("{")) return {};
  const withoutQueuedSuffix = trimmed.includes("~queued-edit~")
    ? trimmed.slice(0, trimmed.indexOf("~queued-edit~"))
    : trimmed.startsWith("queued-edit:")
      ? trimmed.slice("queued-edit:".length, trimmed.lastIndexOf(":"))
      : trimmed;
  const separator = withoutQueuedSuffix.indexOf(":");
  if (separator <= 0 || separator >= withoutQueuedSuffix.length - 1) return {};
  const environmentId = withoutQueuedSuffix.slice(0, separator);
  const threadId = withoutQueuedSuffix.slice(separator + 1);
  if (!environmentId || !threadId || threadId.includes(":")) return {};
  return { environmentId, threadId };
}

export function createPendingDictationRecord(input: {
  readonly id: string;
  readonly ownerKey: string;
  readonly threadId?: string | undefined;
  readonly environmentId?: string | undefined;
  readonly draft: VoiceDraftSnapshot;
  readonly audioRef: string;
  readonly audioFormat: PendingDictationAudioFormat;
  readonly locale: string;
  readonly partialText?: string | undefined;
  readonly destination?: AudioDestination | undefined;
  readonly state?: PendingDictationState | undefined;
  readonly nowMs?: number | undefined;
}): PendingDictationRecord {
  // oxlint-disable-next-line effecttsgo/global-date -- Plain non-Effect journal helpers default to wall-clock time.
  const nowMs = input.nowMs ?? Date.now();
  const inferred = parsePendingDictationOwnerScope(input.ownerKey);
  const environmentId = input.environmentId ?? inferred.environmentId;
  const threadId = input.threadId ?? inferred.threadId;
  const trimmedPartial = input.partialText?.trim();
  return {
    schemaVersion: PENDING_DICTATION_SCHEMA_VERSION,
    id: input.id,
    ownerKey: input.ownerKey,
    ...(threadId === undefined ? {} : { threadId }),
    ...(environmentId === undefined ? {} : { environmentId }),
    draftSnapshot: {
      text: input.draft.text,
      selectionStart: input.draft.selection.start,
      selectionEnd: input.draft.selection.end,
    },
    audioRef: input.audioRef,
    audioFormat: input.audioFormat,
    locale: input.locale || "auto",
    ...(trimmedPartial ? { partialText: trimmedPartial } : {}),
    ...(input.destination === undefined ? {} : { destination: input.destination }),
    state: input.state ?? "recording",
    startedAtMs: nowMs,
    updatedAtMs: nowMs,
  };
}

export function transitionPendingDictationRecord(
  record: PendingDictationRecord,
  patch: {
    readonly state?: PendingDictationState | undefined;
    readonly audioRef?: string | undefined;
    readonly locale?: string | undefined;
    readonly partialText?: string | undefined;
    readonly partialCommittedText?: string | undefined;
    readonly finalText?: string | undefined;
    readonly commitUnconfirmed?: boolean | undefined;
    readonly attemptCount?: number | undefined;
    readonly nextAttemptAtMs?: number | undefined;
    readonly nowMs?: number | undefined;
  },
): PendingDictationRecord {
  const partialText =
    patch.partialText !== undefined ? patch.partialText.trim() || undefined : record.partialText;
  const partialCommittedText =
    patch.partialCommittedText !== undefined
      ? patch.partialCommittedText.trim() || undefined
      : record.partialCommittedText;
  return {
    ...record,
    ...(patch.state === undefined ? {} : { state: patch.state }),
    ...(patch.audioRef === undefined ? {} : { audioRef: patch.audioRef }),
    ...(patch.locale === undefined ? {} : { locale: patch.locale || record.locale }),
    ...(partialText === undefined ? {} : { partialText }),
    ...(partialCommittedText === undefined ? {} : { partialCommittedText }),
    ...(patch.finalText === undefined ? {} : { finalText: patch.finalText }),
    ...(patch.commitUnconfirmed === undefined
      ? {}
      : { commitUnconfirmed: patch.commitUnconfirmed }),
    ...(patch.attemptCount === undefined ? {} : { attemptCount: patch.attemptCount }),
    ...(patch.nextAttemptAtMs === undefined ? {} : { nextAttemptAtMs: patch.nextAttemptAtMs }),
    // oxlint-disable-next-line effecttsgo/global-date -- Plain non-Effect journal helpers default to wall-clock time.
    updatedAtMs: patch.nowMs ?? Date.now(),
  };
}

/**
 * The file name of a saved recording. iOS moves the app's container on every reinstall, so a
 * stored absolute path goes stale while the file itself survives.
 */
export function pendingDictationFileName(audioRef: string): string {
  return audioRef.slice(audioRef.lastIndexOf("/") + 1);
}

const normalizeWord = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");

/** What `transcript` adds to a partial the draft already received, or all of it if they differ. */
function transcriptAfterPartial(partial: string, transcript: string): string {
  if (transcript.startsWith(partial)) return transcript.slice(partial.length).trim();
  const heard = partial.split(/\s+/).map(normalizeWord).filter(Boolean);
  const words = transcript.split(/\s+/);
  const matches = heard.filter((word, index) => word === normalizeWord(words[index] ?? "")).length;
  return heard.length > 0 && matches * 2 >= heard.length
    ? words.slice(heard.length).join(" ")
    : transcript;
}

export function mergeRecoveredTranscriptIntoDraft(input: {
  readonly ownerKey: string;
  readonly captured: PendingDictationDraftSnapshot;
  readonly currentText: string;
  readonly transcript: string;
  readonly locale: string;
  readonly partialCommittedText?: string | undefined;
}): {
  readonly text: string;
  readonly selection: { readonly start: number; readonly end: number };
} | null {
  const trimmed = input.transcript.trim();
  if (trimmed.length === 0) return null;

  // If offline fallback previously committed a partial transcript and full audio transcription
  // now succeeded, upgrade that exact slice in place so words are never duplicated.
  const committedPartial = input.partialCommittedText?.trim();
  if (committedPartial && committedPartial.length > 0) {
    const index = input.currentText.lastIndexOf(committedPartial);
    if (index !== -1) {
      const nextText =
        input.currentText.slice(0, index) +
        trimmed +
        input.currentText.slice(index + committedPartial.length);
      const cursor = index + trimmed.length;
      return { text: nextText, selection: { start: cursor, end: cursor } };
    }
  }

  if (input.currentText === input.captured.text) {
    const start = clampIndex(
      input.captured.selectionStart ?? input.captured.text.length,
      input.captured.text.length,
    );
    const end = clampIndex(input.captured.selectionEnd ?? start, input.captured.text.length);
    const selection = { start: Math.min(start, end), end: Math.max(start, end) };
    const snapshot: VoiceDraftSnapshot = {
      ownerKey: input.ownerKey,
      text: input.captured.text,
      selection,
    };
    const result = resolveTranscriptCommit(snapshot, snapshot, trimmed, input.locale);
    if (result.kind === "commit") {
      return { text: result.text, selection: result.selection };
    }
    return null;
  }

  // Draft changed since recording began: never overwrite or discard user text.
  // Append safely at the end of the current draft, respecting script/word boundaries.
  if (input.currentText.length === 0) {
    return { text: trimmed, selection: { start: trimmed.length, end: trimmed.length } };
  }
  const endPos = input.currentText.length;
  const endSnapshot: VoiceDraftSnapshot = {
    ownerKey: input.ownerKey,
    text: input.currentText,
    selection: { start: endPos, end: endPos },
  };
  const result = resolveTranscriptCommit(endSnapshot, endSnapshot, trimmed, input.locale);
  if (result.kind === "commit") {
    return { text: result.text, selection: result.selection };
  }
  const separator = /\s$/.test(input.currentText) ? "" : " ";
  const text = `${input.currentText}${separator}${trimmed}`;
  return { text, selection: { start: text.length, end: text.length } };
}

function clampIndex(value: number, max: number): number {
  if (!Number.isFinite(value)) return max;
  return Math.max(0, Math.min(Math.trunc(value), max));
}

export interface PendingDictationStore {
  readonly list: () => Promise<ReadonlyArray<PendingDictationRecord>>;
  readonly save: (record: PendingDictationRecord) => Promise<void>;
  readonly remove: (id: string) => Promise<void>;
  readonly deleteAudio: (audioRef: string) => Promise<void>;
  /** Rejects when storage could not be read. Only a confirmed `false` means the audio is gone. */
  readonly hasAudio?: ((audioRef: string) => Promise<boolean>) | undefined;
}

export type RecoverDictationTranscribeResult =
  | { readonly kind: "transcribed"; readonly text: string }
  | { readonly kind: "empty" }
  /** A real attempt failed: counts toward the retry limit. */
  | { readonly kind: "retryable"; readonly error?: unknown }
  /**
   * The recording's own destination cannot be used now, so no attempt was made. `surfacePartial`
   * is false while that may change within moments, such as a connection still opening.
   */
  | { readonly kind: "unavailable"; readonly surfacePartial: boolean }
  /** The audio itself is unreadable. */
  | { readonly kind: "permanent"; readonly error?: unknown };

export type PendingDictationRecoveryOutcome =
  | {
      readonly id: string;
      readonly ownerKey: string;
      readonly status: "recovered";
      readonly source: "audio" | "partial";
      readonly text: string;
    }
  | {
      readonly id: string;
      readonly ownerKey: string;
      readonly status: "retryable";
      readonly committedPartial: boolean;
    }
  | {
      readonly id: string;
      readonly ownerKey: string;
      readonly status: "deferred" | "discarded" | "skipped";
    };

export interface RecoverPendingDictationsSummary {
  readonly recovered: number;
  readonly retryable: number;
  readonly deferred: number;
  readonly discarded: number;
  readonly skipped: number;
  /** A live recording has the microphone or the transcriber, so the rest waits for it. */
  readonly busy: boolean;
  /** When the earliest record waiting out a failed attempt is due. */
  readonly nextAttemptAtMs: number | null;
  readonly outcomes: ReadonlyArray<PendingDictationRecoveryOutcome>;
}

/** True once the draft is saved, `"unsaved"` when only memory has the text, false if it was refused. */
export type RecoveredDraftCommit = boolean | "unsaved";

export interface RecoverPendingDictationsOptions {
  readonly store: PendingDictationStore;
  readonly transcribe: (
    record: PendingDictationRecord,
    options: { readonly signal: AbortSignal },
  ) => Promise<RecoverDictationTranscribeResult>;
  readonly readDraftText: (
    record: PendingDictationRecord,
  ) => Promise<string | null> | string | null;
  readonly commitDraftText: (
    record: PendingDictationRecord,
    text: string,
    selection: { readonly start: number; readonly end: number },
  ) => Promise<RecoveredDraftCommit> | RecoveredDraftCommit;
  /** Saves drafts that already hold the recovered text. Resolves false when the save failed. */
  readonly flushDraft?: (() => Promise<boolean> | boolean) | undefined;
  /**
   * Takes sole ownership of a record, or null while a live session or another tab owns it. With
   * this set, every record that can be claimed is from a session that ended.
   */
  readonly claim?: ((id: string) => Promise<(() => void) | null>) | undefined;
  readonly onRecovered?:
    | ((
        record: PendingDictationRecord,
        info: { readonly text: string; readonly source: "audio" | "partial" },
      ) => void)
    | undefined;
  readonly now?: (() => number) | undefined;
  /** Without `claim`: on cold boot (default true), surviving records are from a dead process. */
  readonly coldStart?: boolean | undefined;
  /** Without `claim`: on later runs, `transcribing` records newer than this are still active. */
  readonly staleTranscribingMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

const DEFAULT_STALE_TRANSCRIBING_MS = 60_000;
const activeRecoveryIds = new Set<string>();
const discardedIds = new Set<string>();
const deliveredIds = new Set<string>();

export function resetPendingDictationRecoveryForTests(): void {
  activeRecoveryIds.clear();
  discardedIds.clear();
  deliveredIds.clear();
}

/** The user dismissed this dictation: a recovery already transcribing it must not insert it. */
export function markPendingDictationDiscarded(id: string): void {
  discardedIds.add(id);
}

/**
 * This process put the transcript into the draft. If the draft no longer holds it, the user
 * edited or sent it, so it is not inserted again.
 */
export function markPendingDictationDelivered(id: string): void {
  deliveredIds.add(id);
}

const summarize = (
  outcomes: ReadonlyArray<PendingDictationRecoveryOutcome>,
  busy: boolean,
  nextAttemptAtMs: number | null,
): RecoverPendingDictationsSummary => {
  const count = (status: PendingDictationRecoveryOutcome["status"]) =>
    outcomes.filter((outcome) => outcome.status === status).length;
  return {
    recovered: count("recovered"),
    retryable: count("retryable"),
    deferred: count("deferred"),
    discarded: count("discarded"),
    skipped: count("skipped"),
    busy,
    nextAttemptAtMs,
    outcomes,
  };
};

export async function recoverPendingDictations(
  options: RecoverPendingDictationsOptions,
): Promise<RecoverPendingDictationsSummary> {
  const now = options.now ?? Date.now;
  const coldStart = options.coldStart ?? true;
  const staleTranscribingMs = options.staleTranscribingMs ?? DEFAULT_STALE_TRANSCRIBING_MS;
  const signal = options.signal ?? new AbortController().signal;
  const outcomes: PendingDictationRecoveryOutcome[] = [];
  let busy = false;
  let nextAttemptAtMs: number | null = null;

  const records = [...(await options.store.list())].sort(
    (left, right) => left.startedAtMs - right.startedAtMs,
  );
  for (const listed of records) {
    if (signal.aborted || busy) break;
    const { id, ownerKey } = listed;
    const skip = () => outcomes.push({ id, ownerKey, status: "skipped" });
    if (activeRecoveryIds.has(id)) {
      skip();
      continue;
    }
    if (
      !options.claim &&
      !coldStart &&
      (listed.state === "recording" ||
        (listed.state === "transcribing" && now() - listed.updatedAtMs < staleTranscribingMs))
    ) {
      skip();
      continue;
    }

    activeRecoveryIds.add(id);
    let release: (() => void) | null = null;
    try {
      if (options.claim) {
        release = await options.claim(id);
        if (!release) {
          skip();
          continue;
        }
      }
      // Its owner may have finished it between the listing and the claim.
      const record = (await options.store.list()).find((entry) => entry.id === id);
      if (!record) {
        skip();
        continue;
      }
      const result = await recoverSinglePendingDictation(record, options, signal, now);
      outcomes.push(result.outcome);
      busy = result.busy ?? false;
      const due = result.nextAttemptAtMs;
      if (due !== undefined && (nextAttemptAtMs === null || due < nextAttemptAtMs)) {
        nextAttemptAtMs = due;
      }
    } finally {
      release?.();
      activeRecoveryIds.delete(id);
    }
  }
  return summarize(outcomes, busy, nextAttemptAtMs);
}

type SingleRecovery = {
  readonly outcome: PendingDictationRecoveryOutcome;
  readonly busy?: boolean;
  readonly nextAttemptAtMs?: number;
};

async function recoverSinglePendingDictation(
  record: PendingDictationRecord,
  options: RecoverPendingDictationsOptions,
  signal: AbortSignal,
  now: () => number,
): Promise<SingleRecovery> {
  const { id, ownerKey } = record;
  const { store } = options;
  const save = (next: PendingDictationRecord) => store.save(next).catch(() => undefined);
  const deferred: SingleRecovery = { outcome: { id, ownerKey, status: "deferred" } };

  if (record.state === "committed" || discardedIds.has(id)) {
    await cleanupRecordAndAudio(store, record, now);
    return { outcome: { id, ownerKey, status: "discarded" } };
  }
  if (now() - record.startedAtMs >= PENDING_DICTATION_TTL_MS) {
    return { outcome: await finishExpired(record, options, now) };
  }
  if (record.finalText !== undefined) {
    return { outcome: await deliverFinalText(record, record.finalText, options, now) };
  }

  let hasAudio = record.audioRef.trim().length > 0;
  if (hasAudio && store.hasAudio) {
    try {
      hasAudio = await store.hasAudio(record.audioRef);
    } catch {
      return deferred;
    }
  }
  if (!hasAudio) return { outcome: await finishWithoutAudio(record, options, now) };

  const attempts = record.attemptCount ?? 0;
  if (attempts >= PENDING_DICTATION_MAX_ATTEMPTS) return deferred;
  if (record.nextAttemptAtMs !== undefined && record.nextAttemptAtMs > now()) {
    return { ...deferred, nextAttemptAtMs: record.nextAttemptAtMs };
  }

  // Counted before the attempt, so audio that crashes the app cannot crash it on every launch.
  const transcribing = transitionPendingDictationRecord(record, {
    state: "transcribing",
    attemptCount: attempts + 1,
    nowMs: now(),
  });
  let started = false;
  const attempt = await runBackgroundTranscription(async (attemptSignal) => {
    started = true;
    await save(transcribing);
    try {
      return await options.transcribe(transcribing, { signal: attemptSignal });
    } catch (error) {
      return { kind: "retryable", error } as const;
    }
  }, signal);
  const waiting = transitionPendingDictationRecord(transcribing, {
    state: "pending_transcribe",
    attemptCount: attempts,
    nowMs: now(),
  });
  if (discardedIds.has(id)) {
    await cleanupRecordAndAudio(store, record, now);
    return { outcome: { id, ownerKey, status: "discarded" } };
  }
  if (attempt === null) {
    if (started) await save(waiting);
    return { ...deferred, busy: !signal.aborted };
  }

  switch (attempt.kind) {
    case "transcribed": {
      const text = attempt.text.trim();
      if (text.length === 0) {
        return { outcome: await finishWithoutAudio(transcribing, options, now) };
      }
      return { outcome: await deliverFinalText(transcribing, text, options, now) };
    }
    case "empty":
    case "permanent":
      return { outcome: await finishWithoutAudio(transcribing, options, now) };
    case "unavailable": {
      if (!attempt.surfacePartial) {
        await save(waiting);
        return deferred;
      }
      const partial = await surfacePartial(waiting, options, now);
      await save(partial.record);
      return {
        outcome: { id, ownerKey, status: "retryable", committedPartial: partial.committed },
      };
    }
    case "retryable": {
      const attemptCount = attempts + 1;
      const nextAttemptAtMs = now() + RETRY_BASE_MS * 2 ** attempts;
      const partial = await surfacePartial(waiting, options, now);
      await save(
        transitionPendingDictationRecord(partial.record, {
          attemptCount,
          nextAttemptAtMs,
          nowMs: now(),
        }),
      );
      return {
        outcome: { id, ownerKey, status: "retryable", committedPartial: partial.committed },
        ...(attemptCount < PENDING_DICTATION_MAX_ATTEMPTS ? { nextAttemptAtMs } : {}),
      };
    }
  }
}

/** Gives the draft the live partial once, while the full transcript has to wait. */
async function surfacePartial(
  record: PendingDictationRecord,
  options: RecoverPendingDictationsOptions,
  now: () => number,
): Promise<{ readonly record: PendingDictationRecord; readonly committed: boolean }> {
  const partial = record.partialText?.trim();
  if (!partial || record.partialCommittedText) return { record, committed: false };
  const pending = transitionPendingDictationRecord(record, {
    partialCommittedText: partial,
    commitUnconfirmed: true,
    nowMs: now(),
  });
  await options.store.save(pending).catch(() => undefined);
  const result = await insertIntoDraft(record, partial, options);
  if (result === "refused" || result === "empty") return { record, committed: false };
  deliveredIds.add(record.id);
  options.onRecovered?.(record, { text: partial, source: "partial" });
  return {
    record: transitionPendingDictationRecord(pending, {
      commitUnconfirmed: result === "unsaved",
      nowMs: now(),
    }),
    committed: true,
  };
}

/** Puts the finished transcript into the draft and deletes the recording only once that is saved. */
async function deliverFinalText(
  record: PendingDictationRecord,
  transcript: string,
  options: RecoverPendingDictationsOptions,
  now: () => number,
  source: "audio" | "partial" = "audio",
): Promise<PendingDictationRecoveryOutcome> {
  const { id, ownerKey } = record;
  const { store } = options;
  const waiting = transitionPendingDictationRecord(record, {
    state: "pending_transcribe",
    finalText: transcript,
    nowMs: now(),
  });
  const handedOver = record.finalText !== undefined && record.commitUnconfirmed === true;
  const deferUndelivered = async (): Promise<PendingDictationRecoveryOutcome> => {
    await store
      .save(
        transitionPendingDictationRecord(waiting, { commitUnconfirmed: handedOver, nowMs: now() }),
      )
      .catch(() => undefined);
    return { id, ownerKey, status: "deferred" };
  };
  const currentText = await options.readDraftText(record);
  if (currentText === null) return await deferUndelivered();
  if (handedOver && (currentText.includes(transcript) || deliveredIds.has(id))) {
    if (!(await flushDraft(options))) return { id, ownerKey, status: "deferred" };
    await cleanupRecordAndAudio(store, record, now);
    return { id, ownerKey, status: "recovered", source, text: transcript };
  }

  const partial = record.partialCommittedText;
  // The draft lost its partial after saving it, so the user edited or sent those words.
  const partialEdited =
    partial !== undefined &&
    !currentText.includes(partial) &&
    (record.commitUnconfirmed !== true || deliveredIds.has(id));
  const text = partialEdited ? transcriptAfterPartial(partial, transcript) : transcript;
  if (text.length > 0) {
    await store
      .save(transitionPendingDictationRecord(waiting, { commitUnconfirmed: true, nowMs: now() }))
      .catch(() => undefined);
    const result = await insertIntoDraft(record, text, options);
    if (result === "refused") return await deferUndelivered();
    if (result === "unsaved") {
      deliveredIds.add(id);
      return { id, ownerKey, status: "deferred" };
    }
  }
  await cleanupRecordAndAudio(store, record, now);
  options.onRecovered?.(record, { text: transcript, source });
  return { id, ownerKey, status: "recovered", source, text: transcript };
}

/** The audio has nothing more to give: whatever was heard live is all there is. */
async function finishWithoutAudio(
  record: PendingDictationRecord,
  options: RecoverPendingDictationsOptions,
  now: () => number,
): Promise<PendingDictationRecoveryOutcome> {
  const partial = record.partialText?.trim();
  if (partial && !record.partialCommittedText) {
    return await deliverFinalText(record, partial, options, now, "partial");
  }
  await cleanupRecordAndAudio(options.store, record, now);
  return { id: record.id, ownerKey: record.ownerKey, status: "discarded" };
}

async function finishExpired(
  record: PendingDictationRecord,
  options: RecoverPendingDictationsOptions,
  now: () => number,
): Promise<PendingDictationRecoveryOutcome> {
  const outcome =
    record.finalText === undefined
      ? await finishWithoutAudio(record, options, now)
      : await deliverFinalText(record, record.finalText, options, now);
  if (outcome.status !== "deferred") return outcome;
  await cleanupRecordAndAudio(options.store, record, now);
  return { id: record.id, ownerKey: record.ownerKey, status: "discarded" };
}

async function insertIntoDraft(
  record: PendingDictationRecord,
  transcript: string,
  options: RecoverPendingDictationsOptions,
): Promise<"saved" | "unsaved" | "refused" | "empty"> {
  const currentText = await options.readDraftText(record);
  if (currentText === null) return "refused";
  const merged = mergeRecoveredTranscriptIntoDraft({
    ownerKey: record.ownerKey,
    captured: record.draftSnapshot,
    currentText,
    transcript,
    locale: record.locale,
    partialCommittedText: record.partialCommittedText,
  });
  if (!merged) return "empty";
  try {
    const result = await options.commitDraftText(record, merged.text, merged.selection);
    return result === true ? "saved" : result === false ? "refused" : "unsaved";
  } catch {
    return "unsaved";
  }
}

async function flushDraft(options: RecoverPendingDictationsOptions): Promise<boolean> {
  try {
    return (await options.flushDraft?.()) ?? true;
  } catch {
    return false;
  }
}

/** Marks the record first, so a crash partway leaves a deletion to finish, not a transcript to add. */
async function cleanupRecordAndAudio(
  store: PendingDictationStore,
  record: PendingDictationRecord,
  now: () => number,
): Promise<void> {
  await store
    .save(transitionPendingDictationRecord(record, { state: "committed", nowMs: now() }))
    .catch(() => undefined);
  try {
    if (record.audioRef.trim().length > 0) await store.deleteAudio(record.audioRef);
    await store.remove(record.id);
  } catch {
    // The record stays marked as committed, so the next run deletes what is left.
  }
}

/**
 * Runs recovery one pass at a time: requests during a pass share one follow-up pass, and a pass
 * that stopped for a live recording or a backoff resumes when that ends.
 */
export function createPendingDictationRecoveryRunner(
  recover: (pass: {
    readonly coldStart: boolean;
  }) => Promise<RecoverPendingDictationsSummary | null>,
  onError: (error: unknown) => void,
): { readonly request: () => Promise<void>; readonly dispose: () => void } {
  let coldStart = true;
  let running: Promise<void> | null = null;
  let requested = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const runPasses = async () => {
    while (requested && !disposed) {
      requested = false;
      clearTimeout(timer);
      const summary = await recover({ coldStart });
      coldStart = false;
      if (!summary || disposed) continue;
      if (summary.busy) void whenVoiceSessionReleased()?.then(request);
      if (summary.nextAttemptAtMs !== null) {
        // oxlint-disable-next-line effecttsgo/global-date -- Plain non-Effect scheduling reads wall-clock time.
        const delay = Math.max(1_000, summary.nextAttemptAtMs - Date.now());
        // oxlint-disable-next-line effecttsgo/global-timers -- Clients call this outside an Effect runtime.
        timer = setTimeout(() => void request(), delay);
      }
    }
  };
  const request = (): Promise<void> => {
    requested = true;
    running ??= runPasses()
      .catch(onError)
      .finally(() => {
        running = null;
        // Asked for after the last pass looked.
        if (requested && !disposed) void request();
      });
    return running;
  };
  return {
    request,
    dispose: () => {
      disposed = true;
      clearTimeout(timer);
    },
  };
}
