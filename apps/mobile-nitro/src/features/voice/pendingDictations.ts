import {
  DICTATION_RECOVERED_MESSAGE,
  createPendingDictationRecord,
  decodePendingDictationJournalJson,
  encodePendingDictationJournalJson,
  recoverPendingDictations,
  transitionPendingDictationRecord,
  type PendingDictationAudioFormat,
  type PendingDictationRecord,
  type PendingDictationStore,
  type RecoverDictationTranscribeResult,
  type VoiceDraftSnapshot,
  VoiceTranscriptionError,
} from "@t3tools/client-runtime/voice-input";
import * as Schema from "effect/Schema";
import { Platform } from "nitro-ui-core";

import { m } from "../../i18n/messages.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { randomUUID, t3Platform } from "../../platform/native.ts";
import { whenLaunchSettled } from "../../platform/startupTrace.ts";
import {
  flushComposerDrafts,
  readComposerDraft,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/composerDrafts.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { getNativeVoice, voiceRouteAtom } from "../../state/voice.ts";
import { showToast } from "../../ui/uikit.ts";
import { readVoiceGrant } from "./voiceGrantStorage.ts";

const JOURNAL_FILE = "pending-dictations.json";
const RECOVERY_TOAST_MS = 4_000;
const isVoiceTranscriptionError = Schema.is(VoiceTranscriptionError);

let journalOps: Promise<unknown> = Promise.resolve();
let recoveryToastTimer: ReturnType<typeof setTimeout> | undefined;
let hideRecoveryToast = () => {};

function enqueueJournalOp<T>(operation: () => Promise<T>): Promise<T> {
  const next = journalOps.then(operation, operation);
  journalOps = next.catch(() => undefined);
  return next;
}

async function readJournalRecords(): Promise<ReadonlyArray<PendingDictationRecord>> {
  const raw = await t3Platform()
    .readDocumentFile(JOURNAL_FILE)
    .catch(() => undefined);
  if (!raw) return [];
  return decodePendingDictationJournalJson(raw);
}

async function writeJournalRecords(records: ReadonlyArray<PendingDictationRecord>): Promise<void> {
  await t3Platform()
    .writeDocumentFile(JOURNAL_FILE, encodePendingDictationJournalJson(records))
    .catch(() => undefined);
}

export const mobileNitroPendingDictationStore: PendingDictationStore = {
  list: () => enqueueJournalOp(readJournalRecords),
  save: (record) =>
    enqueueJournalOp(async () => {
      const existing = await readJournalRecords();
      const next = [...existing.filter((entry) => entry.id !== record.id), record];
      await writeJournalRecords(next);
    }),
  remove: (id) =>
    enqueueJournalOp(async () => {
      const existing = await readJournalRecords();
      const next = existing.filter((entry) => entry.id !== id);
      if (next.length !== existing.length) await writeJournalRecords(next);
    }),
  deleteAudio: async (audioRef) => {
    try {
      getNativeVoice().deleteRecording(audioRef);
    } catch {
      // Missing files are already cleaned up.
    }
  },
  hasAudio: async (audioRef) => {
    if (!audioRef.trim()) return false;
    try {
      const bytes = await getNativeVoice().readRecording(audioRef);
      return bytes.byteLength > 0;
    } catch {
      return false;
    }
  },
};

function defaultAudioFormat(): PendingDictationAudioFormat {
  return Platform.OS === "ios" ? "caf-pcm16" : "pcm16";
}

export function createMobileNitroDictationTracker() {
  let activeRecord: PendingDictationRecord | null = null;

  return {
    onRecordingStarted: (event: {
      readonly uri: string | null;
      readonly draft: VoiceDraftSnapshot;
      readonly locale: string;
    }) => {
      if (!event.uri) return;
      const record = createPendingDictationRecord({
        id: randomUUID(),
        ownerKey: event.draft.ownerKey,
        draft: event.draft,
        audioRef: event.uri,
        audioFormat: defaultAudioFormat(),
        locale: event.locale,
        state: "recording",
      });
      activeRecord = record;
      void mobileNitroPendingDictationStore.save(record);
    },
    onPartialTranscript: (event: {
      readonly uri: string | null;
      readonly draft: VoiceDraftSnapshot;
      readonly partialText: string;
    }) => {
      if (!activeRecord) return;
      if (event.uri && activeRecord.audioRef !== event.uri) return;
      const updated = transitionPendingDictationRecord(activeRecord, {
        partialText: event.partialText,
      });
      activeRecord = updated;
      void mobileNitroPendingDictationStore.save(updated);
    },
    onRecordingFinalized: (event: {
      readonly uri: string | null;
      readonly draft: VoiceDraftSnapshot;
      readonly locale: string;
      readonly partialText?: string;
    }) => {
      const current = activeRecord;
      if (!current && !event.uri) return;
      const updated = current
        ? transitionPendingDictationRecord(current, {
            state: "pending_transcribe",
            audioRef: event.uri ?? current.audioRef,
            locale: event.locale,
            partialText: event.partialText,
          })
        : createPendingDictationRecord({
            id: randomUUID(),
            ownerKey: event.draft.ownerKey,
            draft: event.draft,
            audioRef: event.uri!,
            audioFormat: defaultAudioFormat(),
            locale: event.locale,
            partialText: event.partialText,
            state: "pending_transcribe",
          });
      activeRecord = updated;
      void mobileNitroPendingDictationStore.save(updated);
    },
    onCommitComplete: (event: {
      readonly uri: string | null;
      readonly draft: VoiceDraftSnapshot;
    }) => {
      const record = activeRecord;
      activeRecord = null;
      // Clear the journal entry ONLY after composer-drafts.json has flushed to disk.
      void flushComposerDrafts()
        .catch(() => undefined)
        .then(async () => {
          if (record) {
            await mobileNitroPendingDictationStore.remove(record.id);
          } else if (event.uri) {
            const records = await mobileNitroPendingDictationStore.list();
            for (const entry of records) {
              if (entry.audioRef === event.uri) {
                await mobileNitroPendingDictationStore.remove(entry.id);
              }
            }
          }
        });
    },
    onDiscard: (event: {
      readonly uri: string | null;
      readonly draft: VoiceDraftSnapshot | null;
      readonly keepForRecovery: boolean;
    }) => {
      const record = activeRecord;
      if (event.keepForRecovery) {
        if (record) {
          const updated = transitionPendingDictationRecord(record, {
            state: "pending_transcribe",
            ...(event.uri ? { audioRef: event.uri } : {}),
          });
          activeRecord = updated;
          void mobileNitroPendingDictationStore.save(updated);
        }
        return;
      }
      activeRecord = null;
      if (record) {
        void mobileNitroPendingDictationStore.remove(record.id);
      } else if (event.uri) {
        void mobileNitroPendingDictationStore.list().then(async (records) => {
          for (const entry of records) {
            if (entry.audioRef === event.uri) {
              await mobileNitroPendingDictationStore.remove(entry.id);
            }
          }
        });
      }
    },
  };
}

function showDictationRecoveredToast(): void {
  clearTimeout(recoveryToastTimer);
  hideRecoveryToast();
  hideRecoveryToast = showToast({
    message: m(DICTATION_RECOVERED_MESSAGE),
    actionTitle: "",
    onAction: () => {},
    onDismiss: () => {
      clearTimeout(recoveryToastTimer);
    },
  });
  recoveryToastTimer = setTimeout(() => {
    hideRecoveryToast();
  }, RECOVERY_TOAST_MS);
}

async function transcribeWithOnDeviceSpeech(
  record: PendingDictationRecord,
): Promise<RecoverDictationTranscribeResult> {
  const voice = getNativeVoice();
  const available =
    Platform.OS === "ios"
      ? voice.isAppleSpeechAvailable()
      : await voice.hasOnDeviceSpeech().catch(() => false);
  if (!available) return { kind: "retryable" };

  const candidates = [
    ...(record.locale && record.locale !== "auto" ? [record.locale] : []),
    ...voice.preferredLocales(),
  ];
  let resolvedLocale: string | undefined;
  for (const candidate of new Set(candidates)) {
    try {
      const supported = await voice.prepareAppleSpeech(candidate);
      if (supported !== undefined) {
        resolvedLocale = supported;
        break;
      }
    } catch (error) {
      return { kind: "retryable", error };
    }
  }
  if (!resolvedLocale) return { kind: "permanent" };

  try {
    const text = await voice.transcribeWithAppleSpeech(record.audioRef, resolvedLocale);
    return text.trim().length > 0 ? { kind: "transcribed", text } : { kind: "empty" };
  } catch (error) {
    return { kind: "retryable", error };
  }
}

async function transcribeRecoveredRecord(
  record: PendingDictationRecord,
  signal: AbortSignal,
): Promise<RecoverDictationTranscribeResult> {
  const grant = await readVoiceGrant().catch(() => null);
  if (!grant) {
    return transcribeWithOnDeviceSpeech(record);
  }
  const route = appAtomRegistry.get(voiceRouteAtom);
  const transcriber = route?.transcriber ?? null;
  if (!transcriber) {
    // Granted environment is offline or still connecting; keep audio intact and retry once connected.
    return { kind: "retryable" };
  }
  try {
    const prepared = await transcriber.prepare({ signal });
    const text = await prepared.transcribe(record.audioRef, { signal });
    return text.trim().length > 0 ? { kind: "transcribed", text } : { kind: "empty" };
  } catch (error) {
    if (isVoiceTranscriptionError(error) && error.code === "unsupported-locale") {
      return { kind: "permanent", error };
    }
    return { kind: "retryable", error };
  }
}

export async function runPendingDictationRecovery(options?: {
  readonly coldStart?: boolean;
}): Promise<void> {
  const existing = await mobileNitroPendingDictationStore.list();
  if (existing.length === 0) return;

  await waitForComposerDraftsLoaded();
  let notified = false;
  await recoverPendingDictations({
    store: mobileNitroPendingDictationStore,
    coldStart: options?.coldStart ?? true,
    transcribe: (record, { signal }) => transcribeRecoveredRecord(record, signal),
    readDraftText: (record) => readComposerDraft(record.ownerKey).text,
    commitDraftText: async (record, text) => {
      setComposerDraftText(record.ownerKey, text);
      await flushComposerDrafts();
      return true;
    },
    onRecovered: () => {
      if (notified) return;
      notified = true;
      showDictationRecoveredToast();
    },
  });
}

export function installPendingDictationRecovery(): () => void {
  let disposed = false;
  void whenLaunchSettled().then(() => {
    if (!disposed) void runPendingDictationRecovery({ coldStart: true });
  });
  const unsubRoute = appAtomRegistry.subscribe(voiceRouteAtom, (route) => {
    if (!disposed && route?.transcriber) {
      void runPendingDictationRecovery({ coldStart: false });
    }
  });
  const unsubAppState = onAppStateChange((state) => {
    if (!disposed && state === "active") {
      void runPendingDictationRecovery({ coldStart: false });
    }
  });
  return () => {
    disposed = true;
    unsubRoute();
    unsubAppState();
  };
}
