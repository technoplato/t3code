import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  VoiceInputController,
  resetVoiceInputGlobalsForTests,
  type VoiceInputState,
} from "./controller.ts";
import type { AudioDestination } from "./destination.ts";
import { createFileDictationTracker } from "./fileDictationTracker.ts";
import {
  pendingDictationFileName,
  recoverPendingDictations,
  resetPendingDictationRecoveryForTests,
  type PendingDictationRecord,
  type RecoverDictationTranscribeResult,
} from "./recovery.ts";
import { VoiceTranscriptionError, type VoiceTranscriber } from "./transcription.ts";

const OWNER = "env:thread";
const URI = "/Documents/pending-dictations/take.caf";

/** The real controller and tracker over an in-memory disk, as both mobile clients wire them. */
function setUp() {
  const files = new Set<string>();
  const manifests = new Map<string, PendingDictationRecord>();
  const log: string[] = [];
  const draft = { text: "", savable: true };
  let state: VoiceInputState = { phase: "idle", error: null, errorAction: null };
  let sequence = 0;
  const onReleased = vi.fn();
  const store = {
    list: async () => [...manifests.values()],
    save: async (record: PendingDictationRecord) => {
      manifests.set(record.id, record);
    },
    remove: async (id: string) => {
      log.push("remove manifest");
      manifests.delete(id);
    },
    deleteAudio: async (audioRef: string) => {
      log.push("delete audio");
      files.delete(audioRef);
    },
    hasAudio: async (audioRef: string) => files.has(audioRef),
  };
  const destination: AudioDestination = { kind: "device" };
  const tracker = createFileDictationTracker({
    store,
    newId: () => `dictation-${++sequence}`,
    audioRefFor: pendingDictationFileName,
    audioFormatFor: () => "caf-pcm16",
    getDestination: () => destination,
    flushDrafts: async () => {
      log.push("flush");
      if (!draft.savable) throw new Error("disk full");
    },
    onReleased,
  });
  const transcribeFile = vi.fn(async () => "ship it");
  const prepare = vi.fn<VoiceTranscriber["prepare"]>(async () => ({
    locale: "en-US",
    transcribe: transcribeFile,
  }));
  const controller = new VoiceInputController({
    retryFailedRecording: true,
    persistence: tracker.persistence,
    recorder: {
      uri: URI,
      prepareToRecordAsync: async () => {
        files.add("take.caf");
      },
      record: () => {},
      stop: async () => {},
    },
    getTranscriber: () => ({ prepare }),
    requestPermission: async () => ({ granted: true, canAskAgain: true }),
    configureRecording: async () => {},
    releaseRecording: async () => {},
    deleteRecording: (uri) => {
      files.delete(pendingDictationFileName(uri));
    },
    readDraft: () => ({
      ownerKey: OWNER,
      text: draft.text,
      selection: { start: draft.text.length, end: draft.text.length },
    }),
    commitDraft: (text) => {
      draft.text = text;
    },
    onStateChange: (next) => {
      state = next;
    },
  });
  const transcribe = vi.fn(
    async (
      _record: PendingDictationRecord,
      _options: { readonly signal: AbortSignal },
    ): Promise<RecoverDictationTranscribeResult> => ({ kind: "transcribed", text: "ship it" }),
  );
  const recover = () =>
    recoverPendingDictations({
      store,
      claim: tracker.claim,
      transcribe,
      readDraftText: () => draft.text,
      commitDraftText: (_record, text) => {
        draft.text = text;
        return draft.savable || "unsaved";
      },
      flushDraft: () => draft.savable,
    });
  return {
    controller,
    draft,
    files,
    log,
    manifests,
    onReleased,
    prepare,
    recover,
    transcribe,
    transcribeFile,
    get state() {
      return state;
    },
  };
}

const failure = (code: VoiceTranscriptionError["code"]) =>
  new VoiceTranscriptionError({ code, message: "No luck" });

describe("createFileDictationTracker", () => {
  beforeEach(() => {
    resetVoiceInputGlobalsForTests();
    resetPendingDictationRecoveryForTests();
  });

  it("saves the draft before it deletes the recording", async () => {
    const t = setUp();
    await t.controller.start();
    expect([...t.manifests.values()]).toMatchObject([
      { audioRef: "take.caf", state: "recording", destination: { kind: "device" } },
    ]);
    await t.controller.stop();
    expect(t.draft.text).toBe("ship it");
    expect(t.log).toEqual(["flush", "delete audio", "remove manifest"]);
    expect(t.files.size + t.manifests.size).toBe(0);
  });

  it("keeps the recording when the draft cannot be saved, and adds the text only once", async () => {
    const t = setUp();
    t.draft.savable = false;
    await t.controller.start();
    await t.controller.stop();
    expect(t.state.phase).toBe("idle");
    expect(t.files.has("take.caf")).toBe(true);
    expect([...t.manifests.values()]).toMatchObject([
      { finalText: "ship it", commitUnconfirmed: true },
    ]);

    await t.recover();
    expect(t.files.has("take.caf")).toBe(true);
    t.draft.savable = true;
    await t.recover();
    expect(t.draft.text).toBe("ship it");
    expect(t.transcribe).not.toHaveBeenCalled();
    expect(t.files.size + t.manifests.size).toBe(0);
  });

  it.each(["recording", "transcribing"] as const)(
    "hands the recording to recovery when the connection drops while %s",
    async (phase) => {
      const t = setUp();
      const upload = Promise.withResolvers<string>();
      if (phase === "transcribing") t.transcribeFile.mockReturnValue(upload.promise);
      await t.controller.start();
      const stopped = phase === "transcribing" ? t.controller.stop() : undefined;
      if (stopped) await vi.waitFor(() => expect(t.transcribeFile).toHaveBeenCalled());
      const interrupted = t.controller.destinationChanged();
      if (stopped) upload.reject(failure("cancelled"));
      await Promise.all([interrupted, stopped]);
      await vi.waitFor(() => expect(t.onReleased).toHaveBeenCalled());

      expect(t.state.errorCode).toBe("interrupted");
      expect(t.files.has("take.caf")).toBe(true);
      await t.recover();
      expect(t.draft.text).toBe("ship it");
      expect(t.files.size + t.manifests.size).toBe(0);
    },
  );

  it("leaves a failed recording to Retry until Retry is given up", async () => {
    const t = setUp();
    t.transcribeFile.mockRejectedValueOnce(failure("transcription-failed"));
    await t.controller.start();
    await t.controller.stop();
    expect(t.state.phase).toBe("error");
    expect((await t.recover()).skipped).toBe(1);
    expect(t.transcribe).not.toHaveBeenCalled();

    await t.controller.start();
    expect(t.draft.text).toBe("ship it");
    expect(t.files.size + t.manifests.size).toBe(0);
  });

  it("prepares the transcriber again when Retry follows a failed preparation", async () => {
    const t = setUp();
    const model = Promise.withResolvers<null>();
    t.prepare.mockResolvedValueOnce({
      locale: "auto",
      start: () => model.promise,
      transcribe: () => Promise.reject(failure("preparation-failed")),
    });
    await t.controller.start();
    const stopped = t.controller.stop();
    model.reject(failure("preparation-failed"));
    await stopped;
    expect(t.state.phase).toBe("error");
    expect(t.files.has("take.caf")).toBe(true);

    await t.controller.start();
    expect(t.prepare).toHaveBeenCalledTimes(2);
    expect(t.draft.text).toBe("ship it");
  });

  it("deletes the recording when the user dismisses the error it left", async () => {
    for (const leave of ["retained", "released"] as const) {
      const t = setUp();
      if (leave === "retained")
        t.transcribeFile.mockRejectedValueOnce(failure("transcription-failed"));
      await t.controller.start();
      await (leave === "retained" ? t.controller.stop() : t.controller.interruptRecording());
      expect(t.files.has("take.caf")).toBe(true);
      t.controller.cancel();
      await vi.waitFor(() => expect(t.files.size + t.manifests.size).toBe(0));
      expect(t.draft.text).toBe("");
    }
  });

  it("gives a new recording the microphone while a saved one is being transcribed", async () => {
    const t = setUp();
    await t.controller.start();
    await t.controller.interruptRecording();
    await vi.waitFor(() => expect(t.onReleased).toHaveBeenCalled());
    t.transcribe.mockImplementationOnce(
      (_record, { signal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        ),
    );
    const recovery = t.recover();
    await vi.waitFor(() => expect(t.transcribe).toHaveBeenCalled());

    await t.controller.start();
    expect(t.state.phase).toBe("recording");
    expect(await recovery).toMatchObject({ busy: true, deferred: 1 });
    expect(t.manifests.get("dictation-1")).toMatchObject({
      state: "pending_transcribe",
      attemptCount: 0,
    });
    await t.controller.stop();
  });
});
