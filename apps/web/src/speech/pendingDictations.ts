import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  DICTATION_RECOVERED_MESSAGE,
  createPendingDictationRecord,
  createPendingDictationRecoveryRunner,
  allowsSavedAudio,
  markPendingDictationDelivered,
  markPendingDictationDiscarded,
  recoverPendingDictations,
  transitionPendingDictationRecord,
  transcribeCloudPcm,
  transcribeEnvironmentPcm,
  type AudioDestination,
  type PendingDictationRecord,
  type PendingDictationStore,
  type RecoverDictationTranscribeResult,
  type VoiceInputPersistenceHooks,
  VoiceTranscriptionError,
} from "@t3tools/client-runtime/voice-input";
import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  type SpeechTranscriptionOptions,
} from "@t3tools/contracts/speech";
import { encodeSpeechPcm16 } from "@t3tools/shared/speech";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { getMessages } from "gt-react";

import {
  DraftId,
  flushComposerDraftStore,
  readComposerDraftPrompt,
  resolveLiveComposerDraftTarget,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "../composerDraftStore";
import { toastManager } from "../components/ui/toast";
import { getClientSettings } from "../hooks/useSettings";
import {
  appendPendingDictationChunk,
  checkpointPendingDictationSync,
  claimPendingDictation,
  deletePendingDictation,
  deletePendingDictationAudio,
  hasPendingDictationAudio,
  holdPendingDictation,
  listPendingDictations,
  putPendingDictation,
  readPendingDictationPcm16,
  sweepPendingDictationOrphans,
} from "../lib/pendingDictationStore";
import { randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironmentThreadRefs, readThreadShell } from "../state/entities";
import { environmentPresentations } from "../state/presentation";
import { environmentSession } from "../state/session";
import { readAppleSpeechLocales, resolveAppleSpeechLocale } from "./appleSpeech";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";
import { bindAudioGrant, readActiveAudioChoice } from "./voiceConsent";

const AUDIO_REF_PREFIX = "idb:";
const CHUNK_FLUSH_INTERVAL_MS = 1_500;
const isVoiceTranscriptionError = Schema.is(VoiceTranscriptionError);

export function pendingDictationAudioRef(id: string): string {
  return `${AUDIO_REF_PREFIX}${id}`;
}

export function pendingDictationIdFromAudioRef(audioRef: string): string | null {
  return audioRef.startsWith(AUDIO_REF_PREFIX)
    ? audioRef.slice(AUDIO_REF_PREFIX.length) || null
    : null;
}

/** Only persisted composer thread/draft keys can be restored into `useComposerDraftStore` after relaunch. */
export function isRecoverableWebOwnerKey(ownerKey: string): boolean {
  const trimmed = ownerKey.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) return false;
  if (trimmed.startsWith("question-attachment-") || trimmed.startsWith("question:")) return false;
  return true;
}

/** Expands 16-bit signed little-endian PCM into Float32 PCM bytes for Apple Speech / legacy servers. */
export function pcm16ToFloat32Bytes(pcm16: Uint8Array): Uint8Array<ArrayBuffer> {
  const sampleCount = Math.floor(pcm16.byteLength / 2);
  const floats = new Float32Array(sampleCount);
  const view = new DataView(pcm16.buffer, pcm16.byteOffset, sampleCount * 2);
  for (let index = 0; index < sampleCount; index += 1) {
    floats[index] = view.getInt16(index * 2, true) / 32_768;
  }
  return new Uint8Array(floats.buffer);
}

function composerTargetForOwnerKey(ownerKey: string): ComposerThreadTarget {
  return parseScopedThreadKey(ownerKey) ?? DraftId.make(ownerKey);
}

function concatFloat32Chunks(chunks: readonly Float32Array[]): Float32Array<ArrayBuffer> {
  let totalLength = 0;
  for (const chunk of chunks) totalLength += chunk.length;
  const combined = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.length;
  }
  return combined;
}

export interface WebDictationDurabilityStorage {
  readonly appendChunk: typeof appendPendingDictationChunk;
  readonly checkpointSync: typeof checkpointPendingDictationSync;
  readonly deleteRecord: typeof deletePendingDictation;
  readonly deleteAudio: typeof deletePendingDictationAudio;
  readonly putRecord: typeof putPendingDictation;
  readonly flushDrafts: typeof flushComposerDraftStore;
  readonly hold: typeof holdPendingDictation;
}

export interface WebDictationDurabilityHandle {
  readonly persistence: VoiceInputPersistenceHooks;
  readonly onAudioChunk: (chunk: Float32Array<ArrayBuffer>) => void;
  readonly flushNow: () => Promise<void>;
  readonly checkpointForUnloadSync: () => void;
  readonly dispose: () => void;
}

const flushDesktopStorage = () =>
  typeof window === "undefined"
    ? undefined
    : window.desktopBridge?.flushLocalStorage?.().catch(() => undefined);

export function createWebDictationDurability(options: {
  readonly isPersistentTarget: () => boolean;
  readonly getDestination?: (() => AudioDestination | undefined) | undefined;
  /** A dictation this session gave up is ready for recovery. */
  readonly onReleased?: (() => void) | undefined;
  readonly storage?: Partial<WebDictationDurabilityStorage> | undefined;
}): WebDictationDurabilityHandle {
  const storage: WebDictationDurabilityStorage = {
    appendChunk: appendPendingDictationChunk,
    checkpointSync: checkpointPendingDictationSync,
    deleteRecord: deletePendingDictation,
    deleteAudio: deletePendingDictationAudio,
    putRecord: putPendingDictation,
    flushDrafts: flushComposerDraftStore,
    hold: holdPendingDictation,
    ...options.storage,
  };
  let activeRecord: PendingDictationRecord | null = null;
  let hold: ReturnType<typeof holdPendingDictation> | null = null;
  // Recovery owns this one now, but dismissing the error it left still deletes it.
  let releasedId: string | null = null;
  let bufferedFrames: Float32Array<ArrayBuffer>[] = [];
  let unsavedChunks: Array<{ readonly seq: number; readonly pcm16: Uint8Array<ArrayBuffer> }> = [];
  let nextChunkSeq = 0;
  let partialUnsaved = false;
  let warned = false;
  let flushTimer: ReturnType<typeof setInterval> | null = null;
  let writeChain: Promise<unknown> = Promise.resolve();

  const enqueueWrite = (work: () => Promise<unknown>): Promise<boolean> => {
    const next = writeChain.then(work).then(
      () => true,
      (error: unknown) => {
        if (!warned) console.warn("[dictation] could not save the recording for recovery", error);
        warned = true;
        return false;
      },
    );
    writeChain = next;
    return next;
  };

  const stopFlushTimer = () => {
    if (flushTimer !== null) clearInterval(flushTimer);
    flushTimer = null;
  };

  const drainBufferedAudio = (dictationId: string): void => {
    if (bufferedFrames.length > 0) {
      const pcm16 = encodeSpeechPcm16(concatFloat32Chunks(bufferedFrames));
      bufferedFrames = [];
      unsavedChunks.push({ seq: nextChunkSeq++, pcm16 });
    }
    const chunks = unsavedChunks;
    unsavedChunks = [];
    for (const chunk of chunks) {
      void enqueueWrite(() => storage.appendChunk(dictationId, chunk.seq, chunk.pcm16)).then(
        (saved) => {
          // Retried with the next flush under the same number, so the order holds.
          if (!saved && activeRecord?.id === dictationId) unsavedChunks.push(chunk);
        },
      );
    }
  };

  const checkpoint = (record: PendingDictationRecord) =>
    storage.checkpointSync({
      id: record.id,
      state: record.state,
      partialText: record.partialText,
      finalText: record.finalText,
      commitUnconfirmed: record.commitUnconfirmed,
      updatedAtMs: record.updatedAtMs,
    });

  const savePartial = () => {
    const current = activeRecord;
    if (!current || !partialUnsaved) return;
    partialUnsaved = false;
    checkpoint(current);
    void enqueueWrite(() => storage.putRecord(current));
  };

  const save = (record: PendingDictationRecord) => {
    partialUnsaved = false;
    checkpoint(record);
    drainBufferedAudio(record.id);
    void enqueueWrite(() => storage.putRecord(record));
  };

  /** Ends this session's ownership once every queued write has landed. */
  const letGo = () => {
    const held = hold;
    hold = null;
    activeRecord = null;
    return writeChain.then(() => held?.release());
  };

  const deleteDictation = (id: string) => {
    // Before the async deletes, so a tab closed now deletes the rest next time.
    storage.checkpointSync({ id, state: "committed" });
    void enqueueWrite(async () => {
      await storage.deleteAudio(id);
      await storage.deleteRecord(id);
    });
  };

  return {
    onAudioChunk: (chunk) => {
      if (activeRecord) bufferedFrames.push(chunk);
    },
    flushNow: async () => {
      if (activeRecord) drainBufferedAudio(activeRecord.id);
      await writeChain;
    },
    checkpointForUnloadSync: () => {
      if (!activeRecord) return;
      save(transitionPendingDictationRecord(activeRecord, { state: "pending_transcribe" }));
    },
    dispose: () => {
      stopFlushTimer();
      bufferedFrames = [];
      if (activeRecord) void letGo().then(options.onReleased);
    },
    persistence: {
      storesAudio: true,
      onRecordingStarted: ({ draft, locale }) => {
        stopFlushTimer();
        bufferedFrames = [];
        unsavedChunks = [];
        nextChunkSeq = 0;
        partialUnsaved = false;
        warned = false;
        releasedId = null;
        activeRecord = null;
        if (!options.isPersistentTarget() || !isRecoverableWebOwnerKey(draft.ownerKey)) return;
        const id = randomUUID();
        const record = createPendingDictationRecord({
          id,
          ownerKey: draft.ownerKey,
          draft,
          audioRef: pendingDictationAudioRef(id),
          audioFormat: "pcm16",
          locale,
          destination: options.getDestination?.(),
          state: "recording",
        });
        activeRecord = record;
        const held = storage.hold(id);
        hold = held;
        // No other tab may see the record before this one owns it.
        void enqueueWrite(() => held.acquired.then(() => storage.putRecord(record)));
        flushTimer = setInterval(() => {
          savePartial();
          if (activeRecord) drainBufferedAudio(activeRecord.id);
        }, CHUNK_FLUSH_INTERVAL_MS);
      },
      onPartialTranscript: ({ partialText }) => {
        if (!activeRecord) return;
        activeRecord = transitionPendingDictationRecord(activeRecord, { partialText });
        partialUnsaved = true;
      },
      onRecordingFinalized: ({ locale, partialText }) => {
        stopFlushTimer();
        if (!activeRecord) return;
        activeRecord = transitionPendingDictationRecord(activeRecord, {
          state: "pending_transcribe",
          locale,
          partialText,
        });
        save(activeRecord);
      },
      onCommitComplete: ({ transcript }) => {
        stopFlushTimer();
        const current = activeRecord;
        bufferedFrames = [];
        if (!current) {
          storage.flushDrafts();
          void flushDesktopStorage();
          return true;
        }
        const committing = transitionPendingDictationRecord(current, {
          state: "pending_transcribe",
          finalText: transcript,
          commitUnconfirmed: true,
        });
        checkpoint(committing);
        markPendingDictationDelivered(current.id);
        const saved = storage.flushDrafts();
        if (saved) deleteDictation(current.id);
        else void enqueueWrite(() => storage.putRecord(committing));
        void flushDesktopStorage();
        void letGo().then(() => {
          if (!saved) options.onReleased?.();
        });
        return saved;
      },
      onDiscard: ({ keepForRecovery, retained }) => {
        stopFlushTimer();
        if (keepForRecovery) {
          if (!activeRecord) return;
          activeRecord = transitionPendingDictationRecord(activeRecord, {
            state: "pending_transcribe",
          });
          save(activeRecord);
          if (retained) return;
          releasedId = activeRecord.id;
          void letGo().then(options.onReleased);
          return;
        }
        const id = activeRecord?.id ?? releasedId;
        releasedId = null;
        bufferedFrames = [];
        if (id === null) return;
        markPendingDictationDiscarded(id);
        deleteDictation(id);
        void letGo();
      },
    },
  };
}

export const webPendingDictationStore: PendingDictationStore = {
  list: listPendingDictations,
  save: async (record) => {
    checkpointPendingDictationSync({
      id: record.id,
      state: record.state,
      finalText: record.finalText,
      commitUnconfirmed: record.commitUnconfirmed,
      updatedAtMs: record.updatedAtMs,
    });
    await putPendingDictation(record);
  },
  remove: deletePendingDictation,
  deleteAudio: async (audioRef) => {
    const id = pendingDictationIdFromAudioRef(audioRef);
    if (id) await deletePendingDictationAudio(id);
  },
  hasAudio: async (audioRef) => {
    const id = pendingDictationIdFromAudioRef(audioRef);
    return id ? hasPendingDictationAudio(id) : false;
  },
};

function recoveryTranscriptionOptions(): SpeechTranscriptionOptions {
  const settings = getClientSettings();
  return {
    ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
    speechLanguage: settings.speechLanguage,
    speechTranslateToEnglish: settings.speechTranslateToEnglish,
    speechCustomWords: settings.speechCustomWords,
    speechRemoveFillerWords: settings.speechRemoveFillerWords,
    speechSilenceFiltering: settings.speechSilenceFiltering,
  };
}

async function transcribeWebPendingRecord(
  record: PendingDictationRecord,
  signal: AbortSignal,
): Promise<RecoverDictationTranscribeResult> {
  const id = pendingDictationIdFromAudioRef(record.audioRef);
  if (!id) return { kind: "empty" };
  const pcm16 = await readPendingDictationPcm16(id);
  if (pcm16.byteLength < 2) return { kind: "permanent" };

  const choice = readActiveAudioChoice();
  if (!choice || choice === "off" || !allowsSavedAudio(record.destination, choice.destination)) {
    return { kind: "unavailable", surfacePartial: true };
  }

  if (choice.destination.kind === "device") {
    const appleSpeech =
      typeof window !== "undefined" ? window.desktopBridge?.appleSpeech : undefined;
    if (!appleSpeech) return { kind: "unavailable", surfacePartial: true };
    let available = readAppleSpeechLocales();
    if (available.length === 0) {
      available = await appleSpeech.supportedLocales().catch(() => []);
    }
    const system = window.desktopBridge?.getPreferredSystemLanguages?.() ?? [];
    const targetLocale =
      resolveAppleSpeechLocale(
        available,
        record.locale && record.locale !== "auto"
          ? record.locale
          : getClientSettings().speechLanguage,
        system,
      ) ?? navigator.language;
    const prepared = await appleSpeech.prepare(targetLocale).catch(() => null);
    if (!prepared) return { kind: "retryable" };
    if (!prepared.ok) {
      return prepared.code === "unsupported-locale"
        ? { kind: "unavailable", surfacePartial: true }
        : { kind: "retryable" };
    }
    const result = await appleSpeech
      .transcribe({ locale: prepared.value, pcm: pcm16ToFloat32Bytes(pcm16) })
      .catch(() => null);
    if (!result || !result.ok) return { kind: "retryable" };
    return result.value.trim().length > 0
      ? { kind: "transcribed", text: result.value }
      : { kind: "empty" };
  }

  const destination = choice.destination;
  const prepared = Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(destination.environmentId)),
  );
  if (!prepared) {
    const phase = appAtomRegistry.get(
      environmentPresentations.presentationAtom(destination.environmentId),
    )?.connection.phase;
    return {
      kind: "unavailable",
      surfacePartial: phase !== undefined && phase !== "connecting" && phase !== "connected",
    };
  }
  const hasConsent = bindAudioGrant(choice.id);
  const options = recoveryTranscriptionOptions();
  const payload = prepared.descriptor?.capabilities.voicePcm16
    ? { s16le: pcm16 }
    : pcm16ToFloat32Bytes(pcm16);

  try {
    const result = await runEnvironmentSpeech(
      destination.kind === "cloud"
        ? transcribeCloudPcm(
            prepared,
            destination.provider,
            payload,
            options,
            hasConsent,
            destination.provider === "openrouter" ? destination.model : undefined,
          )
        : transcribeEnvironmentPcm(prepared, payload, options, hasConsent),
      { signal },
    );
    return result.text.trim().length > 0
      ? { kind: "transcribed", text: result.text }
      : { kind: "empty" };
  } catch (error) {
    if (isVoiceTranscriptionError(error) && error.code === "unsupported-locale") {
      return { kind: "unavailable", surfacePartial: true };
    }
    return { kind: "retryable", error };
  }
}

/** Where the recovered text goes now, or null when no screen would ever show it. */
function liveDraftTarget(record: PendingDictationRecord): ComposerThreadTarget | null {
  const target = resolveLiveComposerDraftTarget(composerTargetForOwnerKey(record.ownerKey));
  if (target === null || typeof target === "string" || readThreadShell(target)) return target;
  // Other threads of this environment are loaded and this one is not among them: it was deleted.
  return readEnvironmentThreadRefs(target.environmentId).length > 0 ? null : target;
}

async function runWebRecoveryPass({ coldStart }: { readonly coldStart: boolean }) {
  if (typeof indexedDB === "undefined") return null;
  if (coldStart) await sweepPendingDictationOrphans().catch(() => undefined);
  let notified = false;
  return await recoverPendingDictations({
    store: webPendingDictationStore,
    claim: claimPendingDictation,
    transcribe: (record, { signal }) => transcribeWebPendingRecord(record, signal),
    readDraftText: (record) => {
      const target = liveDraftTarget(record);
      return target === null ? null : readComposerDraftPrompt(target);
    },
    commitDraftText: async (record, text) => {
      const target = liveDraftTarget(record);
      if (target === null) return false;
      useComposerDraftStore.getState().setPrompt(target, text);
      const saved = flushComposerDraftStore();
      await flushDesktopStorage();
      return saved || "unsaved";
    },
    flushDraft: flushComposerDraftStore,
    onRecovered: () => {
      if (notified) return;
      notified = true;
      void getMessages()
        .then((m) => {
          toastManager.add({
            type: "info",
            title: m(DICTATION_RECOVERED_MESSAGE),
          });
        })
        .catch(() => undefined);
    },
  });
}

const webRecovery = createPendingDictationRecoveryRunner(runWebRecoveryPass, (error) =>
  console.warn("[dictation] could not recover saved dictations", error),
);

/** Recovers saved dictations, sharing one pass between callers that ask at the same time. */
export const requestWebDictationRecovery = webRecovery.request;
