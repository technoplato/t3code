import {
  DICTATION_RECOVERED_MESSAGE,
  PENDING_DICTATIONS_DIRECTORY,
  createFileDictationTracker,
  createFolderDictationStore,
  createPendingDictationRecoveryRunner,
  recoverPendingDictations,
  savedDictationAudioRef,
  transcribeSavedAudio,
  transcribeSavedDictation,
  type PendingDictationAudioFormat,
  type PendingDictationRecord,
  type RecoverDictationTranscribeResult,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";
import * as Atom from "effect/reactivity/Atom";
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

const RECOVERY_TOAST_MS = 4_000;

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

/** A bare name is in the app's current folder; older Android records to another one, by full path. */
async function openFile(name: string) {
  const { Directory, File, Paths } = await import("expo-file-system");
  if (name.includes("/")) return new File(name);
  const directory = new Directory(Paths.document, PENDING_DICTATIONS_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });
  return new File(directory, name);
}

const mobilePendingDictationStore = createFolderDictationStore({
  list: async () => {
    const { Directory, File, Paths } = await import("expo-file-system");
    const directory = new Directory(Paths.document, PENDING_DICTATIONS_DIRECTORY);
    if (!directory.exists) return [];
    return directory.list().flatMap((entry) => (entry instanceof File ? [entry.name] : []));
  },
  read: async (name) => (await openFile(name)).text(),
  write: async (name, contents) => writeFileAtomically(await openFile(name), contents),
  delete: async (name) => {
    const file = await openFile(name);
    if (file.exists) file.delete();
  },
  size: async (name) => {
    const file = await openFile(name);
    return file.exists ? file.size : null;
  },
});

function audioFormatForUri(uri: string): PendingDictationAudioFormat {
  const lower = uri.toLowerCase();
  if (lower.endsWith(".caf")) return "caf-pcm16";
  if (lower.endsWith(".pcm")) return "pcm16";
  if (lower.endsWith(".wav")) return "wav";
  if (lower.endsWith(".m4a")) return "m4a";
  return Platform.OS === "ios" ? "caf-pcm16" : "pcm16";
}

let requestRecovery = () => {};

export const mobileDictationTracker = createFileDictationTracker({
  store: mobilePendingDictationStore,
  newId: uuidv4,
  audioRefFor: savedDictationAudioRef,
  audioFormatFor: audioFormatForUri,
  getDestination: () =>
    appAtomRegistry.get(voiceGrantAtom)?.destination ?? { kind: "device" as const },
  flushDrafts: flushComposerDrafts,
  onReleased: () => requestRecovery(),
});

type ReadLocalTranscriber = () => VoiceTranscriber | null | "checking";

async function transcribeRecoveredRecord(
  record: PendingDictationRecord,
  signal: AbortSignal,
  readLocalTranscriber: ReadLocalTranscriber,
): Promise<RecoverDictationTranscribeResult> {
  const transcribe = async (transcriber: VoiceTranscriber) => {
    const file = await openFile(savedDictationAudioRef(record.audioRef));
    return await transcribeSavedAudio(transcriber, file.uri, signal);
  };
  return await transcribeSavedDictation({
    record,
    current: (await readVoiceGrant())?.destination,
    environment: async (destination) => {
      const transcriber = appAtomRegistry.get(voiceRouteAtom)?.transcriber;
      if (transcriber) return await transcribe(transcriber);
      const phase = appAtomRegistry.get(
        environmentPresentations.presentationAtom(destination.environmentId),
      )?.connection.phase;
      return {
        kind: "unavailable",
        surfacePartial: phase !== undefined && phase !== "connecting" && phase !== "connected",
      };
    },
    device: async () => {
      const local = readLocalTranscriber();
      if (local === "checking") return { kind: "unavailable", surfacePartial: false };
      return local ? await transcribe(local) : { kind: "unavailable", surfacePartial: true };
    },
  });
}

async function runMobileRecoveryPass(
  coldStart: boolean,
  readLocalTranscriber: ReadLocalTranscriber,
) {
  if (coldStart) {
    await mobilePendingDictationStore
      .sweepOrphans()
      .catch((error) => console.warn("[dictation] could not clean up old recordings", error));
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
