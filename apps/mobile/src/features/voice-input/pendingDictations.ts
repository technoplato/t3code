import {
  DICTATION_RECOVERED_MESSAGE,
  VoiceTranscriptionError,
  allowsSavedAudio,
  createFileDictationTracker,
  createPendingDictationRecoveryRunner,
  decodePendingDictationRecordJson,
  encodePendingDictationRecordJson,
  isNewerPendingDictationJson,
  pendingDictationFileName,
  recoverPendingDictations,
  whenVoiceSessionReleased,
  type PendingDictationAudioFormat,
  type PendingDictationRecord,
  type PendingDictationStore,
  type RecoverDictationTranscribeResult,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { Platform } from "react-native";

import { subscribeAppActive } from "../../lib/appState";
import { writeFileAtomically } from "../../lib/atomic-file";
import { whenLaunchSettled } from "../../lib/launchSettled";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import {
  flushComposerDrafts,
  getComposerDraftSnapshot,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { voiceGrantAtom, voiceRouteAtom } from "./voiceDestination";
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

/** Android 11 and older record with Expo's recorder, which keeps its files in another folder. */
const isOutsidePendingDirectory = (ref: string) =>
  ref.includes("/") && !ref.includes(`/${PENDING_DICTATIONS_DIRECTORY}/`);

export const pendingDictationAudioRef = (uri: string) =>
  isOutsidePendingDirectory(uri) ? uri : pendingDictationFileName(uri);

/** Finds the recording in the app's current folder, whatever folder it was saved under. */
async function resolveAudioFile(audioRef: string) {
  const { File } = await import("expo-file-system");
  return isOutsidePendingDirectory(audioRef)
    ? new File(audioRef)
    : new File(await getPendingDictationsDirectory(), pendingDictationFileName(audioRef));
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
        // One unreadable manifest must not hide the other dictations.
        const raw = await entry.text().catch(() => null);
        const decoded = raw === null ? null : decodePendingDictationRecordJson(raw);
        if (decoded) records.push(decoded);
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
    const file = await resolveAudioFile(audioRef);
    if (file.exists) file.delete();
  },
  hasAudio: async (audioRef) => {
    const file = await resolveAudioFile(audioRef);
    return file.exists && (file.size ?? 0) > 0;
  },
};

/** Deletes what no manifest names: recordings cut off before one was saved, and broken files. */
export async function sweepPendingDictationOrphans(): Promise<void> {
  await enqueueStoreOp(async () => {
    const { File } = await import("expo-file-system");
    const directory = await getPendingDictationsDirectory();
    // A recording that is starting has a file before it has a manifest.
    if (whenVoiceSessionReleased()) return;
    const files = directory.list().filter((entry) => entry instanceof File);
    const unused = new Map(files.map((file) => [file.name, file]));
    for (const file of files) {
      if (!file.name.endsWith(".json")) continue;
      const raw = await file.text();
      // Its audio is unknown to this version, so nothing here is safe to delete.
      if (isNewerPendingDictationJson(raw)) return;
      const record = decodePendingDictationRecordJson(raw);
      if (!record) continue;
      unused.delete(file.name);
      unused.delete(pendingDictationFileName(record.audioRef));
    }
    for (const file of unused.values()) if (file.exists) file.delete();
  });
}

let requestRecovery = () => {};

export const mobileDictationTracker = createFileDictationTracker({
  store: mobilePendingDictationStore,
  newId: uuidv4,
  audioRefFor: pendingDictationAudioRef,
  audioFormatFor: audioFormatForUri,
  getDestination: () =>
    appAtomRegistry.get(voiceGrantAtom)?.destination ?? { kind: "device" as const },
  flushDrafts: flushComposerDrafts,
  onReleased: () => requestRecovery(),
});

type ReadLocalTranscriber = () => VoiceTranscriber | null | "checking";

/** The transcriber this recording may use: where it was going to when recorded, or this device. */
async function transcriberFor(
  record: PendingDictationRecord,
  readLocalTranscriber: ReadLocalTranscriber,
): Promise<
  VoiceTranscriber | Extract<RecoverDictationTranscribeResult, { readonly kind: "unavailable" }>
> {
  const destination = (await readVoiceGrant())?.destination;
  if (destination && allowsSavedAudio(record.destination, destination)) {
    const transcriber = appAtomRegistry.get(voiceRouteAtom)?.transcriber;
    if (transcriber) return transcriber;
    const phase = appAtomRegistry.get(
      environmentPresentations.presentationAtom(destination.environmentId),
    )?.connection.phase;
    return {
      kind: "unavailable",
      surfacePartial: phase !== undefined && phase !== "connecting" && phase !== "connected",
    };
  }
  const local = readLocalTranscriber();
  if (local === "checking") return { kind: "unavailable", surfacePartial: false };
  return local ?? { kind: "unavailable", surfacePartial: true };
}

function nativeErrorCode(error: VoiceTranscriptionError): unknown {
  const { cause } = error;
  return typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
}

async function transcribeRecoveredRecord(
  record: PendingDictationRecord,
  signal: AbortSignal,
  readLocalTranscriber: ReadLocalTranscriber,
): Promise<RecoverDictationTranscribeResult> {
  const transcriber = await transcriberFor(record, readLocalTranscriber);
  if ("kind" in transcriber) return transcriber;
  try {
    const file = await resolveAudioFile(record.audioRef);
    const prepared = await transcriber.prepare({ signal });
    const text = await prepared.transcribe(file.uri, { signal });
    return text.trim().length > 0 ? { kind: "transcribed", text } : { kind: "empty" };
  } catch (error) {
    if (isVoiceTranscriptionError(error)) {
      if (error.code === "unsupported-locale") return { kind: "unavailable", surfacePartial: true };
      if (nativeErrorCode(error) === "no-speech") return { kind: "empty" };
    }
    return { kind: "retryable", error };
  }
}

async function runMobileRecoveryPass(
  coldStart: boolean,
  readLocalTranscriber: ReadLocalTranscriber,
) {
  if (coldStart) {
    await sweepPendingDictationOrphans().catch((error) =>
      console.warn("[dictation] could not clean up old recordings", error),
    );
  }
  if ((await mobilePendingDictationStore.list()).length === 0) return null;
  await waitForComposerDraftsLoaded();
  let notified = false;
  return await recoverPendingDictations({
    store: mobilePendingDictationStore,
    claim: mobileDictationTracker.claim,
    transcribe: (record, { signal }) =>
      transcribeRecoveredRecord(record, signal, readLocalTranscriber),
    readDraftText: (record) => getComposerDraftSnapshot(record.ownerKey).text,
    commitDraftText: async (record, text) => {
      setComposerDraftText(record.ownerKey, text);
      await flushComposerDrafts();
      return true;
    },
    flushDraft: async () => {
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
  const readLocalTranscriber = () => appAtomRegistry.get(localTranscriberAtom);
  const runner = createPendingDictationRecoveryRunner(
    ({ coldStart }) => runMobileRecoveryPass(coldStart, readLocalTranscriber),
    (error) => console.warn("[dictation] could not recover saved dictations", error),
  );
  let launched = false;
  const request = () => {
    if (launched) void runner.request();
  };
  requestRecovery = request;
  void whenLaunchSettled().then(() => {
    launched = true;
    request();
  });
  const unsubscribes = [
    appAtomRegistry.subscribe(voiceRouteAtom, (route) => {
      if (route?.transcriber) request();
    }),
    appAtomRegistry.subscribe(localTranscriberAtom, (transcriber) => {
      if (transcriber && transcriber !== "checking") request();
    }),
    subscribeAppActive(request),
  ];
  return () => {
    runner.dispose();
    requestRecovery = () => {};
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

export { DICTATION_RECOVERED_MESSAGE };
