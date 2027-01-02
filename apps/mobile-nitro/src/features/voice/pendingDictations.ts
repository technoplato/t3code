import {
  DICTATION_RECOVERED_MESSAGE,
  VoiceTranscriptionError,
  allowsSavedAudio,
  createFileDictationTracker,
  createPendingDictationRecoveryRunner,
  decodePendingDictationJournalJson,
  encodePendingDictationJournalJson,
  isNewerPendingDictationJson,
  pendingDictationFileName,
  recoverPendingDictations,
  throwIfVoiceTranscriptionAborted,
  whenVoiceSessionReleased,
  type PendingDictationRecord,
  type PendingDictationStore,
  type RecoverDictationTranscribeResult,
} from "@t3tools/client-runtime/voice-input";
import * as Schema from "effect/Schema";
import { Platform } from "nitro-ui-core";

import { m } from "../../i18n/messages.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { randomUUID, t3Platform } from "../../platform/native.ts";
import { whenLaunchSettled } from "../../platform/startupTrace.ts";
import { saveComposerDraftsNow, waitForComposerDraftsLoaded } from "../../state/composerDrafts.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { getNativeVoice, voiceGrantAtom, voiceRouteAtom } from "../../state/voice.ts";
import { showToast } from "../../ui/uikit.ts";
import { commitLiveDraftText, readLiveDraftText } from "../thread/draftLoaders.ts";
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

/** Rejects when the journal cannot be read, so a save never replaces records it did not see. */
async function readJournalRecords(): Promise<ReadonlyArray<PendingDictationRecord>> {
  const raw = await t3Platform().readDocumentFile(JOURNAL_FILE);
  if (!raw) return [];
  if (isNewerPendingDictationJson(raw)) {
    throw new Error("Saved dictations were written by a newer version of the app");
  }
  return decodePendingDictationJournalJson(raw);
}

const writeJournalRecords = (records: ReadonlyArray<PendingDictationRecord>): Promise<void> =>
  t3Platform().writeDocumentFile(JOURNAL_FILE, encodePendingDictationJournalJson(records));

export const nitroPendingDictationStore: PendingDictationStore = {
  list: () => enqueueJournalOp(readJournalRecords),
  save: (record) =>
    enqueueJournalOp(async () => {
      const existing = await readJournalRecords();
      await writeJournalRecords([...existing.filter((entry) => entry.id !== record.id), record]);
    }),
  remove: (id) =>
    enqueueJournalOp(async () => {
      const existing = await readJournalRecords();
      const next = existing.filter((entry) => entry.id !== id);
      if (next.length !== existing.length) await writeJournalRecords(next);
    }),
  deleteAudio: async (audioRef) => getNativeVoice().deleteRecording(audioRef),
  hasAudio: async (audioRef) =>
    (await getNativeVoice().listRecordings()).includes(pendingDictationFileName(audioRef)),
};

/** Deletes recordings the journal does not name, left by an app killed before it saved one. */
export async function sweepPendingDictationOrphans(): Promise<void> {
  await enqueueJournalOp(async () => {
    // A recording that is starting has a file before it has a journal entry.
    if (whenVoiceSessionReleased()) return;
    const files = await getNativeVoice().listRecordings();
    const records = await readJournalRecords();
    const named = new Set(records.map((record) => pendingDictationFileName(record.audioRef)));
    for (const file of files) if (!named.has(file)) getNativeVoice().deleteRecording(file);
  });
}

let requestRecovery = () => {};

export const nitroDictationTracker = createFileDictationTracker({
  store: nitroPendingDictationStore,
  newId: randomUUID,
  // The native side finds the recording in the app's current folder by this name.
  audioRefFor: pendingDictationFileName,
  audioFormatFor: () => (Platform.OS === "ios" ? "caf-pcm16" : "pcm16"),
  getDestination: () =>
    appAtomRegistry.get(voiceGrantAtom)?.destination ?? { kind: "device" as const },
  flushDrafts: saveComposerDraftsNow,
  onReleased: () => requestRecovery(),
});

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

async function transcribeOnDevice(
  record: PendingDictationRecord,
  signal: AbortSignal,
): Promise<RecoverDictationTranscribeResult> {
  const voice = getNativeVoice();
  if (!(await voice.hasOnDeviceSpeech())) return { kind: "unavailable", surfacePartial: true };
  const candidates = new Set([
    ...(record.locale && record.locale !== "auto" ? [record.locale] : []),
    ...voice.preferredLocales(),
  ]);
  for (const candidate of candidates) {
    const locale = await voice.prepareAppleSpeech(candidate);
    throwIfVoiceTranscriptionAborted(signal);
    if (locale === undefined) continue;
    const text = await voice.transcribeWithAppleSpeech(record.audioRef, locale);
    return text.trim().length > 0 ? { kind: "transcribed", text } : { kind: "empty" };
  }
  return { kind: "unavailable", surfacePartial: true };
}

async function transcribeRecoveredRecord(
  record: PendingDictationRecord,
  signal: AbortSignal,
): Promise<RecoverDictationTranscribeResult> {
  try {
    const destination = (await readVoiceGrant())?.destination;
    if (!destination || !allowsSavedAudio(record.destination, destination)) {
      return await transcribeOnDevice(record, signal);
    }
    const transcriber = appAtomRegistry.get(voiceRouteAtom)?.transcriber;
    if (!transcriber) {
      const phase = appAtomRegistry.get(
        environmentPresentations.presentationAtom(destination.environmentId),
      )?.connection.phase;
      return {
        kind: "unavailable",
        surfacePartial: phase !== undefined && phase !== "connecting" && phase !== "connected",
      };
    }
    const prepared = await transcriber.prepare({ signal });
    const text = await prepared.transcribe(record.audioRef, { signal });
    return text.trim().length > 0 ? { kind: "transcribed", text } : { kind: "empty" };
  } catch (error) {
    return isVoiceTranscriptionError(error) && error.code === "unsupported-locale"
      ? { kind: "unavailable", surfacePartial: true }
      : { kind: "retryable", error };
  }
}

async function runRecoveryPass({ coldStart }: { readonly coldStart: boolean }) {
  if (coldStart) {
    await sweepPendingDictationOrphans().catch((error) =>
      console.warn("[dictation] could not clean up old recordings", error),
    );
  }
  if ((await nitroPendingDictationStore.list()).length === 0) return null;
  await waitForComposerDraftsLoaded();
  let notified = false;
  const flushDraft = async () => {
    await saveComposerDraftsNow();
    return true;
  };
  return await recoverPendingDictations({
    store: nitroPendingDictationStore,
    claim: nitroDictationTracker.claim,
    transcribe: (record, { signal }) => transcribeRecoveredRecord(record, signal),
    readDraftText: (record) => readLiveDraftText(record.ownerKey),
    commitDraftText: (record, text, selection) => {
      commitLiveDraftText(record.ownerKey, text, selection);
      return flushDraft();
    },
    flushDraft,
    onRecovered: () => {
      if (notified) return;
      notified = true;
      showDictationRecoveredToast();
    },
  });
}

export function installPendingDictationRecovery(): () => void {
  const runner = createPendingDictationRecoveryRunner(runRecoveryPass, (error) =>
    console.warn("[dictation] could not recover saved dictations", error),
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
  const unsubscribeRoute = appAtomRegistry.subscribe(voiceRouteAtom, (route) => {
    if (route?.transcriber) request();
  });
  const unsubscribeAppState = onAppStateChange((state) => {
    if (state === "active") request();
  });
  return () => {
    runner.dispose();
    requestRecovery = () => {};
    unsubscribeRoute();
    unsubscribeAppState();
  };
}
