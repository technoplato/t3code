import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import { resolveTranscriptCommit, type VoiceDraftSnapshot } from "./controller.ts";

export const PENDING_DICTATION_SCHEMA_VERSION = 1 as const;

export const DICTATION_RECOVERED_MESSAGE = msg("Recovered dictation into draft");

export const PendingDictationAudioFormat = Schema.Literals(["caf-pcm16", "pcm16", "wav", "m4a"]);
export type PendingDictationAudioFormat = typeof PendingDictationAudioFormat.Type;

export const PendingDictationState = Schema.Literals([
  "recording",
  "pending_transcribe",
  "transcribing",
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
    // oxlint-disable-next-line effecttsgo/global-date -- Plain non-Effect journal helpers default to wall-clock time.
    updatedAtMs: patch.nowMs ?? Date.now(),
  };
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
  readonly hasAudio?: ((audioRef: string) => Promise<boolean>) | undefined;
}

export type RecoverDictationTranscribeResult =
  | { readonly kind: "transcribed"; readonly text: string }
  | { readonly kind: "empty" }
  | { readonly kind: "retryable"; readonly error?: unknown }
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
  readonly outcomes: ReadonlyArray<PendingDictationRecoveryOutcome>;
}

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
  ) => Promise<boolean> | boolean;
  readonly onRecovered?:
    | ((
        record: PendingDictationRecord,
        info: { readonly text: string; readonly source: "audio" | "partial" },
      ) => void)
    | undefined;
  readonly now?: (() => number) | undefined;
  /** On cold boot (default true), any surviving `recording` or `transcribing` record is from a dead process. */
  readonly coldStart?: boolean | undefined;
  /** When `coldStart` is false, `transcribing` records newer than this are assumed still active in-process. */
  readonly staleTranscribingMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

const DEFAULT_STALE_TRANSCRIBING_MS = 60_000;
const activeRecoveryIds = new Set<string>();

export function resetPendingDictationRecoveryForTests(): void {
  activeRecoveryIds.clear();
}

export async function recoverPendingDictations(
  options: RecoverPendingDictationsOptions,
): Promise<RecoverPendingDictationsSummary> {
  const now = options.now ?? Date.now;
  const coldStart = options.coldStart ?? true;
  const staleTranscribingMs = options.staleTranscribingMs ?? DEFAULT_STALE_TRANSCRIBING_MS;
  const controller = new AbortController();
  const externalSignal = options.signal;
  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort(externalSignal.reason);
    else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const outcomes: PendingDictationRecoveryOutcome[] = [];

  try {
    const records = [...(await options.store.list())].sort(
      (left, right) => left.startedAtMs - right.startedAtMs,
    );

    for (const record of records) {
      if (controller.signal.aborted) break;
      if (activeRecoveryIds.has(record.id)) {
        outcomes.push({ id: record.id, ownerKey: record.ownerKey, status: "skipped" });
        continue;
      }
      if (
        !coldStart &&
        (record.state === "recording" ||
          (record.state === "transcribing" && now() - record.updatedAtMs < staleTranscribingMs))
      ) {
        outcomes.push({ id: record.id, ownerKey: record.ownerKey, status: "skipped" });
        continue;
      }

      activeRecoveryIds.add(record.id);
      try {
        const outcome = await recoverSinglePendingDictation(
          record,
          options,
          controller.signal,
          now,
        );
        outcomes.push(outcome);
      } finally {
        activeRecoveryIds.delete(record.id);
      }
    }
  } finally {
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }

  let recovered = 0;
  let retryable = 0;
  let deferred = 0;
  let discarded = 0;
  let skipped = 0;
  for (const outcome of outcomes) {
    switch (outcome.status) {
      case "recovered":
        recovered += 1;
        break;
      case "retryable":
        retryable += 1;
        break;
      case "deferred":
        deferred += 1;
        break;
      case "discarded":
        discarded += 1;
        break;
      case "skipped":
        skipped += 1;
        break;
    }
  }

  return { recovered, retryable, deferred, discarded, skipped, outcomes };
}

async function recoverSinglePendingDictation(
  record: PendingDictationRecord,
  options: RecoverPendingDictationsOptions,
  signal: AbortSignal,
  now: () => number,
): Promise<PendingDictationRecoveryOutcome> {
  const hasAudio = options.store.hasAudio
    ? await options.store.hasAudio(record.audioRef).catch(() => false)
    : record.audioRef.trim().length > 0;

  if (!hasAudio) {
    return await finishWithoutAudio(record, options, now);
  }

  const transcribingRecord = transitionPendingDictationRecord(record, {
    state: "transcribing",
    nowMs: now(),
  });
  await options.store.save(transcribingRecord).catch(() => undefined);

  let transcription: RecoverDictationTranscribeResult;
  try {
    transcription = await options.transcribe(transcribingRecord, { signal });
  } catch (error) {
    transcription = { kind: "retryable", error };
  }

  if (signal.aborted) {
    await options.store
      .save(
        transitionPendingDictationRecord(transcribingRecord, {
          state: "pending_transcribe",
          nowMs: now(),
        }),
      )
      .catch(() => undefined);
    return { id: record.id, ownerKey: record.ownerKey, status: "deferred" };
  }

  if (transcription.kind === "transcribed") {
    const trimmed = transcription.text.trim();
    if (trimmed.length > 0) {
      const committed = await commitRecoveredText(transcribingRecord, trimmed, options);
      if (committed === "committed") {
        await cleanupRecordAndAudio(options.store, transcribingRecord);
        options.onRecovered?.(transcribingRecord, { text: trimmed, source: "audio" });
        return {
          id: record.id,
          ownerKey: record.ownerKey,
          status: "recovered",
          source: "audio",
          text: trimmed,
        };
      }
      await options.store
        .save(
          transitionPendingDictationRecord(transcribingRecord, {
            state: "pending_transcribe",
            nowMs: now(),
          }),
        )
        .catch(() => undefined);
      return { id: record.id, ownerKey: record.ownerKey, status: "deferred" };
    }
    // Audio decoded to empty speech: fall back to partialText if present, otherwise discard.
    return await finishWithoutAudio(transcribingRecord, options, now);
  }

  if (transcription.kind === "empty" || transcription.kind === "permanent") {
    return await finishWithoutAudio(transcribingRecord, options, now);
  }

  // Retryable (e.g. offline / disconnected environment): keep audio intact and keep record retryable.
  // Surface any uncommitted partialText immediately so the user never loses words while offline.
  const partial = transcribingRecord.partialText?.trim();
  let committedPartial = false;
  let nextRecord = transitionPendingDictationRecord(transcribingRecord, {
    state: "pending_transcribe",
    nowMs: now(),
  });
  if (partial && !transcribingRecord.partialCommittedText) {
    const commitOutcome = await commitRecoveredText(transcribingRecord, partial, options);
    if (commitOutcome === "committed") {
      committedPartial = true;
      nextRecord = transitionPendingDictationRecord(nextRecord, {
        partialCommittedText: partial,
        nowMs: now(),
      });
      options.onRecovered?.(nextRecord, { text: partial, source: "partial" });
    }
  }
  await options.store.save(nextRecord).catch(() => undefined);
  return {
    id: record.id,
    ownerKey: record.ownerKey,
    status: "retryable",
    committedPartial,
  };
}

async function finishWithoutAudio(
  record: PendingDictationRecord,
  options: RecoverPendingDictationsOptions,
  now: () => number,
): Promise<PendingDictationRecoveryOutcome> {
  const partial = record.partialText?.trim();
  if (partial && !record.partialCommittedText) {
    const outcome = await commitRecoveredText(record, partial, options);
    if (outcome === "committed") {
      await cleanupRecordAndAudio(options.store, record);
      options.onRecovered?.(record, { text: partial, source: "partial" });
      return {
        id: record.id,
        ownerKey: record.ownerKey,
        status: "recovered",
        source: "partial",
        text: partial,
      };
    }
    if (outcome === "unavailable") {
      await options.store
        .save(
          transitionPendingDictationRecord(record, {
            state: "pending_transcribe",
            nowMs: now(),
          }),
        )
        .catch(() => undefined);
      return { id: record.id, ownerKey: record.ownerKey, status: "deferred" };
    }
  }
  await cleanupRecordAndAudio(options.store, record);
  return { id: record.id, ownerKey: record.ownerKey, status: "discarded" };
}

async function commitRecoveredText(
  record: PendingDictationRecord,
  transcript: string,
  options: RecoverPendingDictationsOptions,
): Promise<"committed" | "unavailable" | "empty"> {
  const currentText = await options.readDraftText(record);
  if (currentText === null) return "unavailable";
  const merged = mergeRecoveredTranscriptIntoDraft({
    ownerKey: record.ownerKey,
    captured: record.draftSnapshot,
    currentText,
    transcript,
    locale: record.locale,
    partialCommittedText: record.partialCommittedText,
  });
  if (!merged) return "empty";
  const ok = await options.commitDraftText(record, merged.text, merged.selection);
  return ok ? "committed" : "unavailable";
}

async function cleanupRecordAndAudio(
  store: PendingDictationStore,
  record: PendingDictationRecord,
): Promise<void> {
  if (record.audioRef.trim().length > 0) {
    await store.deleteAudio(record.audioRef).catch(() => undefined);
  }
  await store.remove(record.id).catch(() => undefined);
}
