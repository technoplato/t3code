import {
  DICTATION_RECOVERED_MESSAGE,
  createFileDictationTracker,
  createJournalDictationStore,
  createPendingDictationRecoveryRunner,
  pendingDictationFileName,
  recoverPendingDictations,
  savedDictationResult,
  throwIfVoiceTranscriptionAborted,
  transcribeSavedAudio,
  transcribeSavedDictation,
  type PendingDictationRecord,
  type RecoverDictationTranscribeResult,
} from "@t3tools/client-runtime/voice-input";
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

let recoveryToastTimer: ReturnType<typeof setTimeout> | undefined;
let hideRecoveryToast = () => {};

const nitroPendingDictationStore = createJournalDictationStore({
  read: () => t3Platform().readDocumentFile(JOURNAL_FILE),
  write: (contents) => t3Platform().writeDocumentFile(JOURNAL_FILE, contents),
  listRecordings: () => getNativeVoice().listRecordings(),
  deleteRecording: (audioRef) => getNativeVoice().deleteRecording(audioRef),
});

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
    return savedDictationResult(text);
  }
  return { kind: "unavailable", surfacePartial: true };
}

async function transcribeRecoveredRecord(
  record: PendingDictationRecord,
  signal: AbortSignal,
): Promise<RecoverDictationTranscribeResult> {
  return await transcribeSavedDictation({
    record,
    current: (await readVoiceGrant())?.destination,
    environment: async (destination) => {
      const transcriber = appAtomRegistry.get(voiceRouteAtom)?.transcriber;
      if (transcriber) return await transcribeSavedAudio(transcriber, record.audioRef, signal);
      const phase = appAtomRegistry.get(
        environmentPresentations.presentationAtom(destination.environmentId),
      )?.connection.phase;
      return {
        kind: "unavailable",
        surfacePartial: phase !== undefined && phase !== "connecting" && phase !== "connected",
      };
    },
    device: () => transcribeOnDevice(record, signal),
  });
}

async function runRecoveryPass({ coldStart }: { readonly coldStart: boolean }) {
  if (coldStart) {
    await nitroPendingDictationStore
      .sweepOrphans()
      .catch((error) => console.warn("[dictation] could not clean up old recordings", error));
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
