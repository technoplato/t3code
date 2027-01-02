import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  DICTATION_RECOVERED_MESSAGE,
  createPendingDictationRecord,
  recoverPendingDictations,
  transitionPendingDictationRecord,
  transcribeCloudPcm,
  transcribeEnvironmentPcm,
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
  resolveComposerDraftKey,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "../composerDraftStore";
import { toastManager } from "../components/ui/toast";
import { getClientSettings } from "../hooks/useSettings";
import {
  appendPendingDictationChunk,
  checkpointPendingDictationSync,
  deletePendingDictation,
  deletePendingDictationAudio,
  hasPendingDictationAudio,
  listPendingDictations,
  putPendingDictation,
  readPendingDictationPcm16,
} from "../lib/voiceRecordingStore";
import { randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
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
}

export interface WebDictationDurabilityHandle {
  readonly persistence: VoiceInputPersistenceHooks;
  readonly onAudioChunk: (chunk: Float32Array<ArrayBuffer>) => void;
  readonly flushNow: () => Promise<void>;
  readonly checkpointForUnloadSync: () => void;
  readonly dispose: () => void;
}

export function createWebDictationDurability(options: {
  readonly isPersistentTarget: () => boolean;
  readonly storage?: Partial<WebDictationDurabilityStorage> | undefined;
}): WebDictationDurabilityHandle {
  const storage: WebDictationDurabilityStorage = {
    appendChunk: options.storage?.appendChunk ?? appendPendingDictationChunk,
    checkpointSync: options.storage?.checkpointSync ?? checkpointPendingDictationSync,
    deleteRecord: options.storage?.deleteRecord ?? deletePendingDictation,
    deleteAudio: options.storage?.deleteAudio ?? deletePendingDictationAudio,
    putRecord: options.storage?.putRecord ?? putPendingDictation,
    flushDrafts: options.storage?.flushDrafts ?? flushComposerDraftStore,
  };
  let activeRecord: PendingDictationRecord | null = null;
  let bufferedFrames: Float32Array<ArrayBuffer>[] = [];
  let nextChunkSeq = 0;
  let flushTimer: ReturnType<typeof setInterval> | null = null;
  let writeChain: Promise<unknown> = Promise.resolve();

  const enqueueWrite = <T>(work: () => Promise<T>): Promise<T> => {
    const next = writeChain.then(work, work);
    writeChain = next.catch(() => undefined);
    return next;
  };

  const stopFlushTimer = () => {
    if (flushTimer !== null) {
      clearInterval(flushTimer);
      flushTimer = null;
    }
  };

  const drainBufferedAudio = (dictationId: string): Promise<void> => {
    if (bufferedFrames.length === 0) return Promise.resolve();
    const frames = bufferedFrames;
    bufferedFrames = [];
    const seq = nextChunkSeq++;
    const pcm16 = encodeSpeechPcm16(concatFloat32Chunks(frames));
    return enqueueWrite(() => storage.appendChunk(dictationId, seq, pcm16)).catch(() => undefined);
  };

  const flushNow = async (): Promise<void> => {
    const current = activeRecord;
    if (current) {
      await drainBufferedAudio(current.id);
    }
    await writeChain.catch(() => undefined);
  };

  const clearRecordAndAudio = (id: string) => {
    void enqueueWrite(async () => {
      await storage.deleteAudio(id).catch(() => undefined);
      await storage.deleteRecord(id).catch(() => undefined);
    });
  };

  return {
    onAudioChunk: (chunk) => {
      if (!activeRecord) return;
      bufferedFrames.push(chunk);
    },
    flushNow,
    checkpointForUnloadSync: () => {
      const current = activeRecord;
      if (!current) return;
      const nowMs = Date.now();
      storage.checkpointSync({
        id: current.id,
        state: "pending_transcribe",
        partialText: current.partialText,
        updatedAtMs: nowMs,
      });
      void drainBufferedAudio(current.id);
      void enqueueWrite(() =>
        storage.putRecord(
          transitionPendingDictationRecord(current, {
            state: "pending_transcribe",
            nowMs,
          }),
        ),
      );
    },
    dispose: () => {
      stopFlushTimer();
      bufferedFrames = [];
      activeRecord = null;
    },
    persistence: {
      onRecordingStarted: ({ draft, locale }) => {
        stopFlushTimer();
        bufferedFrames = [];
        nextChunkSeq = 0;
        if (!options.isPersistentTarget() || !isRecoverableWebOwnerKey(draft.ownerKey)) {
          activeRecord = null;
          return;
        }
        const id = randomUUID();
        const record = createPendingDictationRecord({
          id,
          ownerKey: draft.ownerKey,
          draft,
          audioRef: pendingDictationAudioRef(id),
          audioFormat: "pcm16",
          locale,
          state: "recording",
        });
        activeRecord = record;
        void enqueueWrite(() => storage.putRecord(record));
        flushTimer = setInterval(() => {
          const current = activeRecord;
          if (!current) return;
          void drainBufferedAudio(current.id);
        }, CHUNK_FLUSH_INTERVAL_MS);
      },
      onPartialTranscript: ({ partialText }) => {
        const current = activeRecord;
        if (!current) return;
        const updated = transitionPendingDictationRecord(current, { partialText });
        activeRecord = updated;
        storage.checkpointSync({
          id: updated.id,
          partialText: updated.partialText,
          updatedAtMs: updated.updatedAtMs,
        });
        void enqueueWrite(() => storage.putRecord(updated));
      },
      onRecordingFinalized: ({ locale, partialText }) => {
        stopFlushTimer();
        const current = activeRecord;
        if (!current) return;
        const updated = transitionPendingDictationRecord(current, {
          state: "pending_transcribe",
          locale,
          partialText,
        });
        activeRecord = updated;
        storage.checkpointSync({
          id: updated.id,
          state: "pending_transcribe",
          partialText: updated.partialText,
          updatedAtMs: updated.updatedAtMs,
        });
        void drainBufferedAudio(updated.id);
        void enqueueWrite(() => storage.putRecord(updated));
      },
      onCommitComplete: () => {
        stopFlushTimer();
        const current = activeRecord;
        activeRecord = null;
        bufferedFrames = [];
        storage.flushDrafts();
        if (typeof window !== "undefined") {
          void window.desktopBridge?.flushLocalStorage?.().catch(() => undefined);
        }
        if (current) {
          clearRecordAndAudio(current.id);
        }
      },
      onDiscard: ({ keepForRecovery }) => {
        stopFlushTimer();
        const current = activeRecord;
        if (keepForRecovery && current) {
          const updated = transitionPendingDictationRecord(current, {
            state: "pending_transcribe",
          });
          activeRecord = updated;
          storage.checkpointSync({
            id: updated.id,
            state: "pending_transcribe",
            partialText: updated.partialText,
            updatedAtMs: updated.updatedAtMs,
          });
          void drainBufferedAudio(updated.id);
          void enqueueWrite(() => storage.putRecord(updated));
          return;
        }
        activeRecord = null;
        bufferedFrames = [];
        if (current) {
          clearRecordAndAudio(current.id);
        }
      },
    },
  };
}

export const webPendingDictationStore: PendingDictationStore = {
  list: () => listPendingDictations(),
  save: (record) => putPendingDictation(record),
  remove: (id) => deletePendingDictation(id),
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
  if (!pcm16 || pcm16.byteLength < 2) return { kind: "empty" };

  const choice = readActiveAudioChoice();
  if (!choice || choice === "off") {
    return { kind: "retryable" };
  }

  if (choice.destination.kind === "device") {
    const appleSpeech =
      typeof window !== "undefined" ? window.desktopBridge?.appleSpeech : undefined;
    if (!appleSpeech) return { kind: "retryable" };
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
      return prepared.code === "unsupported-locale" ? { kind: "permanent" } : { kind: "retryable" };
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
    // Environment is still connecting or offline; keep IndexedDB audio intact for automatic retry.
    return { kind: "retryable" };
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
      return { kind: "permanent", error };
    }
    return { kind: "retryable", error };
  }
}

export async function recoverWebPendingDictations(options?: {
  readonly coldStart?: boolean;
}): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const existing = await webPendingDictationStore.list().catch(() => []);
  if (existing.length === 0) return;

  let notified = false;
  await recoverPendingDictations({
    store: webPendingDictationStore,
    coldStart: options?.coldStart ?? true,
    transcribe: (record, { signal }) => transcribeWebPendingRecord(record, signal),
    readDraftText: (record) => {
      const state = useComposerDraftStore.getState();
      const target = composerTargetForOwnerKey(record.ownerKey);
      const key = resolveComposerDraftKey(state, target);
      return key ? (state.draftsByThreadKey[key]?.prompt ?? "") : null;
    },
    commitDraftText: (record, text) => {
      const target = composerTargetForOwnerKey(record.ownerKey);
      useComposerDraftStore.getState().setPrompt(target, text);
      flushComposerDraftStore();
      if (typeof window !== "undefined") {
        void window.desktopBridge?.flushLocalStorage?.().catch(() => undefined);
      }
      return true;
    },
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
