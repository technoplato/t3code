import {
  DICTATION_RECOVERED_MESSAGE,
  createPendingDictationRecord,
  decodePendingDictationRecordJson,
  encodePendingDictationRecordJson,
  recoverPendingDictations,
  transitionPendingDictationRecord,
  type PendingDictationAudioFormat,
  type PendingDictationRecord,
  type PendingDictationStore,
  type RecoverDictationTranscribeResult,
  type VoiceDraftSnapshot,
  type VoiceTranscriber,
  VoiceTranscriptionError,
} from "@t3tools/client-runtime/voice-input";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { Platform } from "react-native";

import { subscribeAppActive } from "../../lib/appState";
import { writeFileAtomically } from "../../lib/atomic-file";
import { whenLaunchSettled } from "../../lib/launchSettled";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  flushComposerDrafts,
  getComposerDraftSnapshot,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { voiceRouteAtom } from "./voiceDestination";
import { readVoiceGrant } from "./voiceGrantStorage";

const PENDING_DICTATIONS_DIRECTORY = "pending-dictations";
const RECOVERY_TOAST_MS = 4_000;
const isVoiceTranscriptionError = Schema.is(VoiceTranscriptionError);

export const dictationRecoveryToastAtom = Atom.make<{ readonly id: number } | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:dictation-recovery-toast"),
);

let toastSequence = 0;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function showDictationRecoveredToast(): void {
  clearTimeout(toastTimer);
  const id = ++toastSequence;
  appAtomRegistry.set(dictationRecoveryToastAtom, { id });
  toastTimer = setTimeout(() => {
    if (appAtomRegistry.get(dictationRecoveryToastAtom)?.id === id) {
      appAtomRegistry.set(dictationRecoveryToastAtom, null);
    }
  }, RECOVERY_TOAST_MS);
}

export function dismissDictationRecoveryToast(): void {
  clearTimeout(toastTimer);
  appAtomRegistry.set(dictationRecoveryToastAtom, null);
}

function manifestFileName(id: string): string {
  return `${encodeURIComponent(id)}.json`;
}

async function getPendingDictationsDirectory() {
  const { Directory, Paths } = await import("expo-file-system");
  const directory = new Directory(Paths.document, PENDING_DICTATIONS_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });
  return directory;
}

async function getManifestFile(id: string) {
  const { File } = await import("expo-file-system");
  return new File(await getPendingDictationsDirectory(), manifestFileName(id));
}

function audioFormatForUri(uri: string): PendingDictationAudioFormat {
  const lower = uri.toLowerCase();
  if (lower.endsWith(".caf")) return "caf-pcm16";
  if (lower.endsWith(".pcm")) return "pcm16";
  if (lower.endsWith(".wav")) return "wav";
  if (lower.endsWith(".m4a")) return "m4a";
  return Platform.OS === "ios" ? "caf-pcm16" : "pcm16";
}

let storeOps: Promise<unknown> = Promise.resolve();

function enqueueStoreOp<T>(operation: () => Promise<T>): Promise<T> {
  const next = storeOps.then(operation, operation);
  storeOps = next.catch(() => undefined);
  return next;
}

export const mobilePendingDictationStore: PendingDictationStore = {
  list: () =>
    enqueueStoreOp(async () => {
      const { File } = await import("expo-file-system");
      const directory = await getPendingDictationsDirectory();
      const records: PendingDictationRecord[] = [];
      for (const entry of directory.list()) {
        if (!(entry instanceof File) || !entry.name.endsWith(".json")) continue;
        try {
          const decoded = decodePendingDictationRecordJson(await entry.text());
          if (decoded) records.push(decoded);
        } catch {
          // Ignore malformed manifest files.
        }
      }
      return records;
    }),
  save: (record) =>
    enqueueStoreOp(async () => {
      const file = await getManifestFile(record.id);
      await writeFileAtomically(file, encodePendingDictationRecordJson(record));
    }),
  remove: (id) =>
    enqueueStoreOp(async () => {
      const file = await getManifestFile(id);
      if (file.exists) file.delete();
    }),
  deleteAudio: async (audioRef) => {
    if (!audioRef.trim()) return;
    try {
      const { File } = await import("expo-file-system");
      const file = new File(audioRef);
      if (file.exists) file.delete();
    } catch {
      // Missing files are already cleaned up.
    }
  },
  hasAudio: async (audioRef) => {
    if (!audioRef.trim()) return false;
    try {
      const { File } = await import("expo-file-system");
      const file = new File(audioRef);
      return file.exists && (file.size ?? 0) > 0;
    } catch {
      return false;
    }
  },
};

export function createMobileDictationTracker() {
  let activeRecord: PendingDictationRecord | null = null;

  return {
    onRecordingStarted: (event: {
      readonly uri: string | null;
      readonly draft: VoiceDraftSnapshot;
      readonly locale: string;
    }) => {
      if (!event.uri) return;
      const record = createPendingDictationRecord({
        id: uuidv4(),
        ownerKey: event.draft.ownerKey,
        draft: event.draft,
        audioRef: event.uri,
        audioFormat: audioFormatForUri(event.uri),
        locale: event.locale,
        state: "recording",
      });
      activeRecord = record;
      void mobilePendingDictationStore.save(record).catch(() => undefined);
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
      void mobilePendingDictationStore.save(updated).catch(() => undefined);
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
            id: uuidv4(),
            ownerKey: event.draft.ownerKey,
            draft: event.draft,
            audioRef: event.uri!,
            audioFormat: audioFormatForUri(event.uri!),
            locale: event.locale,
            partialText: event.partialText,
            state: "pending_transcribe",
          });
      activeRecord = updated;
      void mobilePendingDictationStore.save(updated).catch(() => undefined);
    },
    onCommitComplete: (event: {
      readonly uri: string | null;
      readonly draft: VoiceDraftSnapshot;
    }) => {
      const record = activeRecord;
      activeRecord = null;
      // Clear the manifest ONLY after composer-drafts.json has safely flushed to disk.
      void flushComposerDrafts()
        .catch(() => undefined)
        .then(async () => {
          if (record) {
            await mobilePendingDictationStore.remove(record.id);
          } else if (event.uri) {
            const records = await mobilePendingDictationStore.list();
            for (const entry of records) {
              if (entry.audioRef === event.uri) {
                await mobilePendingDictationStore.remove(entry.id);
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
          void mobilePendingDictationStore.save(updated).catch(() => undefined);
        }
        return;
      }
      activeRecord = null;
      if (record) {
        void mobilePendingDictationStore.remove(record.id).catch(() => undefined);
      } else if (event.uri) {
        void mobilePendingDictationStore
          .list()
          .then(async (records) => {
            for (const entry of records) {
              if (entry.audioRef === event.uri) {
                await mobilePendingDictationStore.remove(entry.id);
              }
            }
          })
          .catch(() => undefined);
      }
    },
  };
}

async function transcribeRecoveredRecord(
  record: PendingDictationRecord,
  signal: AbortSignal,
  readLocalTranscriber: () => VoiceTranscriber | null | "checking",
): Promise<RecoverDictationTranscribeResult> {
  const grant = await readVoiceGrant().catch(() => null);
  let transcriber = null;
  if (grant) {
    transcriber = appAtomRegistry.get(voiceRouteAtom)?.transcriber ?? null;
  } else {
    const local = readLocalTranscriber();
    if (local === "checking") return { kind: "retryable" };
    transcriber = local;
  }
  if (!transcriber) {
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

export async function runMobilePendingDictationRecovery(options: {
  readonly readLocalTranscriber: () => VoiceTranscriber | null | "checking";
  readonly coldStart?: boolean;
}): Promise<void> {
  const existing = await mobilePendingDictationStore.list().catch(() => []);
  if (existing.length === 0) return;

  await waitForComposerDraftsLoaded();
  let notified = false;
  await recoverPendingDictations({
    store: mobilePendingDictationStore,
    coldStart: options.coldStart ?? true,
    transcribe: (record, { signal }) =>
      transcribeRecoveredRecord(record, signal, options.readLocalTranscriber),
    readDraftText: (record) => getComposerDraftSnapshot(record.ownerKey).text,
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

export function installPendingDictationRecovery(
  localTranscriberAtom: Atom.Atom<VoiceTranscriber | null | "checking">,
): () => void {
  let disposed = false;
  const readLocalTranscriber = () => appAtomRegistry.get(localTranscriberAtom);
  void whenLaunchSettled().then(() => {
    if (!disposed) {
      void runMobilePendingDictationRecovery({ readLocalTranscriber, coldStart: true });
    }
  });
  const unsubRoute = appAtomRegistry.subscribe(voiceRouteAtom, (route) => {
    if (!disposed && route?.transcriber) {
      void runMobilePendingDictationRecovery({ readLocalTranscriber, coldStart: false });
    }
  });
  const unsubLocal = appAtomRegistry.subscribe(localTranscriberAtom, (transcriber) => {
    if (!disposed && transcriber && transcriber !== "checking") {
      void runMobilePendingDictationRecovery({ readLocalTranscriber, coldStart: false });
    }
  });
  const unsubActive = subscribeAppActive(() => {
    if (!disposed) {
      void runMobilePendingDictationRecovery({ readLocalTranscriber, coldStart: false });
    }
  });
  return () => {
    disposed = true;
    unsubRoute();
    unsubLocal();
    unsubActive();
  };
}

export { DICTATION_RECOVERED_MESSAGE };
