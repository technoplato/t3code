import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  VoiceInputController,
  resetVoiceInputGlobalsForTests,
  type VoiceInputPersistenceHooks,
} from "./controller.ts";
import type { PreparedVoiceTranscription } from "./transcription.ts";
import {
  PENDING_DICTATION_MAX_ATTEMPTS,
  PENDING_DICTATION_SCHEMA_VERSION,
  PENDING_DICTATION_TTL_MS,
  createPendingDictationRecord,
  createPendingDictationRecoveryRunner,
  decodePendingDictationJournalJson,
  decodePendingDictationRecordJson,
  encodePendingDictationJournalJson,
  encodePendingDictationRecordJson,
  markPendingDictationDiscarded,
  mergeRecoveredTranscriptIntoDraft,
  parsePendingDictationOwnerScope,
  pendingDictationFileName,
  recoverPendingDictations,
  resetPendingDictationRecoveryForTests,
  type PendingDictationRecord,
  type PendingDictationStore,
  type RecoverDictationTranscribeResult,
} from "./recovery.ts";

function createMemoryStore(
  initialRecords: ReadonlyArray<PendingDictationRecord> = [],
  initialAudio: ReadonlyArray<string> = [],
) {
  const records = new Map<string, PendingDictationRecord>(
    initialRecords.map((record) => [record.id, record]),
  );
  const audio = new Set<string>(initialAudio);
  const deletedAudio: string[] = [];

  const store: PendingDictationStore = {
    list: async () => [...records.values()],
    save: async (record) => {
      records.set(record.id, record);
    },
    remove: async (id) => {
      records.delete(id);
    },
    deleteAudio: async (audioRef) => {
      deletedAudio.push(audioRef);
      audio.delete(audioRef);
    },
    hasAudio: async (audioRef) => audio.has(audioRef),
  };

  return { store, records, audio, deletedAudio };
}

describe("PendingDictationRecord schema & serialization", () => {
  it("round-trips single records and versioned journals cleanly", () => {
    const record = createPendingDictationRecord({
      id: "rec-1",
      ownerKey: "env-a:thread-42",
      draft: { ownerKey: "env-a:thread-42", text: "Hello world", selection: { start: 5, end: 5 } },
      audioRef: "/Documents/pending-dictations/dictation-1.caf",
      audioFormat: "caf-pcm16",
      locale: "en-US",
      partialText: "partial words",
      nowMs: 1_000,
    });

    expect(record.schemaVersion).toBe(PENDING_DICTATION_SCHEMA_VERSION);
    expect(record.environmentId).toBe("env-a");
    expect(record.threadId).toBe("thread-42");
    expect(record.state).toBe("recording");

    const decodedSingle = decodePendingDictationRecordJson(
      encodePendingDictationRecordJson(record),
    );
    expect(decodedSingle).toEqual(record);

    const decodedJournal = decodePendingDictationJournalJson(
      encodePendingDictationJournalJson([record]),
    );
    expect(decodedJournal).toEqual([record]);
  });

  it("drops corrupt records and rejects unsupported schema versions", () => {
    expect(decodePendingDictationRecordJson('{"schemaVersion":2,"id":"bad"}')).toBeNull();
    expect(decodePendingDictationRecordJson("not-json")).toBeNull();

    const valid = createPendingDictationRecord({
      id: "valid-1",
      ownerKey: "draft-1",
      draft: { ownerKey: "draft-1", text: "", selection: { start: 0, end: 0 } },
      audioRef: "idb:valid-1",
      audioFormat: "pcm16",
      locale: "auto",
      nowMs: 500,
    });
    const mixed = JSON.stringify({
      schemaVersion: 1,
      records: [valid, { schemaVersion: 1, id: "broken", state: "unknown" }],
    });
    expect(decodePendingDictationJournalJson(mixed)).toEqual([valid]);
  });

  it("parses scoped environment and thread keys including queued edit keys", () => {
    expect(parsePendingDictationOwnerScope("env-1:thread-9")).toEqual({
      environmentId: "env-1",
      threadId: "thread-9",
    });
    expect(parsePendingDictationOwnerScope("env-1:thread-9~queued-edit~run-3")).toEqual({
      environmentId: "env-1",
      threadId: "thread-9",
    });
    expect(parsePendingDictationOwnerScope("queued-edit:env-1:thread-9:run-3")).toEqual({
      environmentId: "env-1",
      threadId: "thread-9",
    });
    expect(parsePendingDictationOwnerScope('["citation","x"]')).toEqual({});
  });
});

describe("mergeRecoveredTranscriptIntoDraft", () => {
  it("splices at exact captured cursor when draft is unchanged", () => {
    const merged = mergeRecoveredTranscriptIntoDraft({
      ownerKey: "env:thread",
      captured: { text: "Hello world", selectionStart: 5, selectionEnd: 5 },
      currentText: "Hello world",
      transcript: "brave new",
      locale: "en-US",
    });
    expect(merged).toEqual({
      text: "Hello brave new world",
      selection: { start: 15, end: 15 },
    });
  });

  it("appends safely without overwriting user edits when draft changed", () => {
    const merged = mergeRecoveredTranscriptIntoDraft({
      ownerKey: "env:thread",
      captured: { text: "Hello", selectionStart: 5, selectionEnd: 5 },
      currentText: "User edited this draft completely",
      transcript: "recovered thoughts",
      locale: "en-US",
    });
    expect(merged).toEqual({
      text: "User edited this draft completely recovered thoughts",
      selection: { start: 52, end: 52 },
    });
  });

  it("respects spaceless languages like Japanese when appending to a changed draft", () => {
    const merged = mergeRecoveredTranscriptIntoDraft({
      ownerKey: "env:thread",
      captured: { text: "元", selectionStart: 1, selectionEnd: 1 },
      currentText: "編集済みの下書き",
      transcript: "復元テスト",
      locale: "ja-JP",
    });
    expect(merged).toEqual({
      text: "編集済みの下書き復元テスト",
      selection: { start: 13, end: 13 },
    });
  });
});

describe("recoverPendingDictations", () => {
  beforeEach(() => {
    resetPendingDictationRecoveryForTests();
    resetVoiceInputGlobalsForTests();
  });

  it("recovers a dictation interrupted mid-recording, commits into draft, and deletes audio only after commit", async () => {
    const record = createPendingDictationRecord({
      id: "crash-1",
      ownerKey: "env-1:thread-1",
      draft: { ownerKey: "env-1:thread-1", text: "Notes:", selection: { start: 6, end: 6 } },
      audioRef: "/Documents/pending-dictations/dictation-crash-1.caf",
      audioFormat: "caf-pcm16",
      locale: "en-US",
      state: "recording",
      nowMs: 1_000,
    });
    const { store, records, audio } = createMemoryStore([record], [record.audioRef]);
    const drafts = new Map<string, string>([["env-1:thread-1", "Notes:"]]);
    const recoveredNotices: Array<{ text: string; source: "audio" | "partial" }> = [];
    let audioExistedDuringCommit = false;

    const summary = await recoverPendingDictations({
      store,
      now: () => 5_000,
      transcribe: async () => ({ kind: "transcribed", text: "ship the crash fix" }),
      readDraftText: (entry) => drafts.get(entry.ownerKey) ?? "",
      commitDraftText: (entry, text) => {
        // Audio and journal entry must still exist until commit succeeds.
        audioExistedDuringCommit = audio.has(entry.audioRef) && records.has(entry.id);
        drafts.set(entry.ownerKey, text);
        return true;
      },
      onRecovered: (_entry, info) => {
        recoveredNotices.push(info);
      },
    });

    expect(audioExistedDuringCommit).toBe(true);
    expect(summary.recovered).toBe(1);
    expect(drafts.get("env-1:thread-1")).toBe("Notes: ship the crash fix");
    expect(records.size).toBe(0);
    expect(audio.size).toBe(0);
    expect(recoveredNotices).toEqual([{ text: "ship the crash fix", source: "audio" }]);
  });

  it("recovers surviving reinstall records across pending_transcribe and stale transcribing in chronological order", async () => {
    const older = createPendingDictationRecord({
      id: "rec-older",
      ownerKey: "env-1:thread-2",
      draft: { ownerKey: "env-1:thread-2", text: "", selection: { start: 0, end: 0 } },
      audioRef: "/files/pending-dictations/first.pcm",
      audioFormat: "pcm16",
      locale: "en-US",
      state: "pending_transcribe",
      nowMs: 1_000,
    });
    const newer = createPendingDictationRecord({
      id: "rec-newer",
      ownerKey: "env-1:thread-2",
      draft: { ownerKey: "env-1:thread-2", text: "", selection: { start: 0, end: 0 } },
      audioRef: "/files/pending-dictations/second.pcm",
      audioFormat: "pcm16",
      locale: "en-US",
      state: "transcribing",
      nowMs: 2_000,
    });
    const { store, records, audio } = createMemoryStore(
      [newer, older],
      [older.audioRef, newer.audioRef],
    );
    const drafts = new Map<string, string>([["env-1:thread-2", ""]]);

    const summary = await recoverPendingDictations({
      store,
      now: () => 10_000,
      transcribe: async (entry) => ({
        kind: "transcribed",
        text: entry.id === "rec-older" ? "first sentence." : "second sentence.",
      }),
      readDraftText: (entry) => drafts.get(entry.ownerKey) ?? "",
      commitDraftText: (entry, text) => {
        drafts.set(entry.ownerKey, text);
        return true;
      },
    });

    expect(summary.recovered).toBe(2);
    expect(drafts.get("env-1:thread-2")).toBe("first sentence. second sentence.");
    expect(records.size).toBe(0);
    expect(audio.size).toBe(0);
  });

  it("falls back to partialText while offline without deleting audio, then upgrades in-place once online", async () => {
    const record = createPendingDictationRecord({
      id: "offline-1",
      ownerKey: "env-1:thread-3",
      draft: { ownerKey: "env-1:thread-3", text: "Intro:", selection: { start: 6, end: 6 } },
      audioRef: "idb:offline-1",
      audioFormat: "pcm16",
      locale: "en-US",
      partialText: "rough partial transcript",
      state: "pending_transcribe",
      nowMs: 1_000,
    });
    const { store, records, audio } = createMemoryStore([record], [record.audioRef]);
    const drafts = new Map<string, string>([["env-1:thread-3", "Intro:"]]);

    // Pass 1: offline, so no attempt is made and none is counted.
    const offlineSummary = await recoverPendingDictations({
      store,
      now: () => 2_000,
      transcribe: async () => ({ kind: "unavailable", surfacePartial: true }),
      readDraftText: (entry) => drafts.get(entry.ownerKey) ?? "",
      commitDraftText: (entry, text) => {
        drafts.set(entry.ownerKey, text);
        return true;
      },
    });

    expect(offlineSummary.retryable).toBe(1);
    expect(drafts.get("env-1:thread-3")).toBe("Intro: rough partial transcript");
    expect(audio.has("idb:offline-1")).toBe(true);
    expect(records.get("offline-1")?.state).toBe("pending_transcribe");
    expect(records.get("offline-1")?.partialCommittedText).toBe("rough partial transcript");

    // Pass 2: online again — full audio upgrades the partial in-place without duplicating words.
    const onlineSummary = await recoverPendingDictations({
      store,
      coldStart: false,
      now: () => 5_000,
      transcribe: async () => ({
        kind: "transcribed",
        text: "rough partial transcript with the complete ending",
      }),
      readDraftText: (entry) => drafts.get(entry.ownerKey) ?? "",
      commitDraftText: (entry, text) => {
        drafts.set(entry.ownerKey, text);
        return true;
      },
    });

    expect(onlineSummary.recovered).toBe(1);
    expect(drafts.get("env-1:thread-3")).toBe(
      "Intro: rough partial transcript with the complete ending",
    );
    expect(records.size).toBe(0);
    expect(audio.size).toBe(0);
  });

  it("keeps audio and record intact when draft commit fails", async () => {
    const record = createPendingDictationRecord({
      id: "defer-1",
      ownerKey: "env-1:thread-4",
      draft: { ownerKey: "env-1:thread-4", text: "", selection: { start: 0, end: 0 } },
      audioRef: "idb:defer-1",
      audioFormat: "pcm16",
      locale: "en-US",
      state: "pending_transcribe",
      nowMs: 1_000,
    });
    const { store, records, audio } = createMemoryStore([record], [record.audioRef]);

    const summary = await recoverPendingDictations({
      store,
      now: () => 2_000,
      transcribe: async () => ({ kind: "transcribed", text: "must not be lost" }),
      readDraftText: () => null,
      commitDraftText: () => false,
    });

    expect(summary.deferred).toBe(1);
    expect(records.get("defer-1")?.state).toBe("pending_transcribe");
    expect(audio.has("idb:defer-1")).toBe(true);
  });

  it("is idempotent across concurrent recovery runs", async () => {
    const record = createPendingDictationRecord({
      id: "dup-1",
      ownerKey: "env-1:thread-5",
      draft: { ownerKey: "env-1:thread-5", text: "", selection: { start: 0, end: 0 } },
      audioRef: "idb:dup-1",
      audioFormat: "pcm16",
      locale: "en-US",
      state: "pending_transcribe",
      nowMs: 1_000,
    });
    const { store } = createMemoryStore([record], [record.audioRef]);
    const drafts = new Map<string, string>([["env-1:thread-5", ""]]);
    const release = Promise.withResolvers<RecoverDictationTranscribeResult>();
    const transcribe = vi.fn(() => release.promise);

    const runA = recoverPendingDictations({
      store,
      now: () => 2_000,
      transcribe,
      readDraftText: (entry) => drafts.get(entry.ownerKey) ?? "",
      commitDraftText: (entry, text) => {
        drafts.set(entry.ownerKey, text);
        return true;
      },
    });
    // Wait until runA enters transcribe.
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));

    const runB = recoverPendingDictations({
      store,
      now: () => 2_000,
      transcribe,
      readDraftText: (entry) => drafts.get(entry.ownerKey) ?? "",
      commitDraftText: (entry, text) => {
        drafts.set(entry.ownerKey, text);
        return true;
      },
    });
    const summaryB = await runB;
    release.resolve({ kind: "transcribed", text: "once only" });
    const summaryA = await runA;

    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(summaryA.recovered).toBe(1);
    expect(summaryB.skipped).toBe(1);
    expect(drafts.get("env-1:thread-5")).toBe("once only");
  });

  it("skips active recording and fresh transcribing records on non-cold-start runs", async () => {
    const active = createPendingDictationRecord({
      id: "active-1",
      ownerKey: "env-1:thread-6",
      draft: { ownerKey: "env-1:thread-6", text: "", selection: { start: 0, end: 0 } },
      audioRef: "idb:active-1",
      audioFormat: "pcm16",
      locale: "en-US",
      state: "recording",
      nowMs: 10_000,
    });
    const freshTranscribing = createPendingDictationRecord({
      id: "fresh-1",
      ownerKey: "env-1:thread-6",
      draft: { ownerKey: "env-1:thread-6", text: "", selection: { start: 0, end: 0 } },
      audioRef: "idb:fresh-1",
      audioFormat: "pcm16",
      locale: "en-US",
      state: "transcribing",
      nowMs: 10_000,
    });
    const { store } = createMemoryStore(
      [active, freshTranscribing],
      [active.audioRef, freshTranscribing.audioRef],
    );
    const transcribe = vi.fn(async () => ({ kind: "transcribed" as const, text: "unexpected" }));

    const summary = await recoverPendingDictations({
      store,
      coldStart: false,
      now: () => 20_000,
      staleTranscribingMs: 60_000,
      transcribe,
      readDraftText: () => "",
      commitDraftText: () => true,
    });

    expect(summary.skipped).toBe(2);
    expect(transcribe).not.toHaveBeenCalled();
  });

  const OWNER = "env-1:thread-1";

  function setUp(overrides: Partial<PendingDictationRecord> = {}) {
    const record: PendingDictationRecord = {
      ...createPendingDictationRecord({
        id: "saved",
        ownerKey: OWNER,
        draft: { ownerKey: OWNER, text: "Notes:", selection: { start: 6, end: 6 } },
        audioRef: "saved.caf",
        audioFormat: "caf-pcm16",
        locale: "en-US",
        state: "pending_transcribe",
        nowMs: 0,
      }),
      ...overrides,
    };
    const memory = createMemoryStore([record], [record.audioRef]);
    const draft = { text: "Notes:", savable: true, commits: 0 };
    const transcribe = vi.fn(async (): Promise<RecoverDictationTranscribeResult> => ({
      kind: "transcribed",
      text: "ship it",
    }));
    const recover = (options: Partial<Parameters<typeof recoverPendingDictations>[0]> = {}) =>
      recoverPendingDictations({
        store: memory.store,
        now: () => 1_000,
        transcribe,
        readDraftText: () => draft.text,
        commitDraftText: (_record, text) => {
          draft.text = text;
          draft.commits += 1;
          return draft.savable || "unsaved";
        },
        flushDraft: () => draft.savable,
        ...options,
      });
    return { ...memory, draft, transcribe, recover };
  }

  it("waits longer after each failure, stops after the last attempt, and expires after a week", async () => {
    const { records, audio, transcribe, recover } = setUp();
    transcribe.mockResolvedValue({ kind: "retryable" });
    let now = 1_000;
    const waits: number[] = [];
    for (;;) {
      const { nextAttemptAtMs } = await recover({ now: () => now });
      if (nextAttemptAtMs === null) break;
      await recover({ now: () => nextAttemptAtMs - 1 });
      waits.push(nextAttemptAtMs - now);
      now = nextAttemptAtMs;
    }
    expect(transcribe).toHaveBeenCalledTimes(PENDING_DICTATION_MAX_ATTEMPTS);
    expect(waits.slice(0, 3)).toEqual([60_000, 120_000, 240_000]);

    await recover({ now: () => PENDING_DICTATION_TTL_MS - 1 });
    expect(transcribe).toHaveBeenCalledTimes(PENDING_DICTATION_MAX_ATTEMPTS);
    expect(audio.has("saved.caf")).toBe(true);
    await recover({ now: () => PENDING_DICTATION_TTL_MS });
    expect(records.size + audio.size).toBe(0);
  });

  it("counts the attempt before it starts, so audio that crashes the app runs out of attempts", async () => {
    const { records, recover } = setUp();
    let duringAttempt: number | undefined;
    await recover({
      transcribe: async () => {
        duringAttempt = records.get("saved")?.attemptCount;
        return { kind: "retryable" };
      },
    });
    expect(duringAttempt).toBe(1);
  });

  it("keeps a dictation whose storage could not be read", async () => {
    const { records, audio, store, recover } = setUp();
    const summary = await recover({
      store: { ...store, hasAudio: () => Promise.reject(new Error("storage is locked")) },
    });
    expect(summary.deferred).toBe(1);
    expect(records.size).toBe(1);
    expect(audio.size).toBe(1);
  });

  it("leaves a dictation alone while a live session or another tab owns it", async () => {
    const { records, transcribe, recover } = setUp({ state: "recording" });
    expect((await recover({ claim: async () => null })).skipped).toBe(1);
    expect(transcribe).not.toHaveBeenCalled();
    expect(records.size).toBe(1);

    const release = vi.fn();
    expect((await recover({ claim: async () => release })).recovered).toBe(1);
    expect(release).toHaveBeenCalledOnce();
  });

  it("keeps the recording until the draft is saved, and never inserts the text twice", async () => {
    const { records, audio, draft, transcribe, recover } = setUp();
    draft.savable = false;
    expect((await recover()).deferred).toBe(1);
    expect((await recover()).deferred).toBe(1);
    expect(draft).toMatchObject({ text: "Notes: ship it", commits: 1 });
    expect(audio.has("saved.caf")).toBe(true);
    expect(records.get("saved")?.finalText).toBe("ship it");

    draft.savable = true;
    expect((await recover()).recovered).toBe(1);
    expect(draft).toMatchObject({ text: "Notes: ship it", commits: 1 });
    expect(transcribe).toHaveBeenCalledOnce();
    expect(records.size + audio.size).toBe(0);
  });

  it("inserts the finished text again when the app died before the draft was saved", async () => {
    const { draft, transcribe, recover } = setUp({
      finalText: "ship it",
      commitUnconfirmed: true,
    });
    expect((await recover()).recovered).toBe(1);
    expect(draft.text).toBe("Notes: ship it");
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("only deletes what is left of a committed dictation", async () => {
    const { records, audio, draft, recover } = setUp({ state: "committed", finalText: "ship it" });
    await recover();
    expect(draft.text).toBe("Notes:");
    expect(records.size + audio.size).toBe(0);
  });

  it("does not insert a dictation the user dismissed while it was transcribed", async () => {
    const { records, audio, draft, recover } = setUp();
    const summary = await recover({
      transcribe: async () => {
        markPendingDictationDiscarded("saved");
        return { kind: "transcribed", text: "ship it" };
      },
    });
    expect(summary.discarded).toBe(1);
    expect(draft.text).toBe("Notes:");
    expect(records.size + audio.size).toBe(0);
  });

  it("adds only the new words after the user edited the partial", async () => {
    const { draft, recover } = setUp({
      partialText: "ship the",
      partialCommittedText: "ship the",
      commitUnconfirmed: false,
    });
    draft.text = "Notes: Ship THE";
    await recover({
      transcribe: async () => ({ kind: "transcribed", text: "Ship the crash fix today" }),
    });
    expect(draft.text).toBe("Notes: Ship THE crash fix today");
  });

  it("finds a recording by name after iOS moved the app's folder", () => {
    const legacy =
      "file:///var/mobile/Containers/Data/Application/OLD-UUID/Documents/pending-dictations/dictation-1.caf";
    expect(pendingDictationFileName(legacy)).toBe("dictation-1.caf");
    expect(pendingDictationFileName("dictation-1.caf")).toBe("dictation-1.caf");
  });

  it("runs one pass at a time and shares one follow-up between requests", async () => {
    const passes: string[] = [];
    const settled = Promise.withResolvers<void>();
    const runner = createPendingDictationRecoveryRunner(async ({ coldStart }) => {
      passes.push(coldStart ? "cold" : "warm");
      if (passes.length === 2) settled.resolve();
      return null;
    }, settled.reject);
    await Promise.all([runner.request(), runner.request()]);
    await settled.promise;
    expect(passes).toEqual(["cold", "warm"]);
    runner.dispose();
    await runner.request();
    expect(passes).toHaveLength(2);
  });
});

describe("VoiceInputController durability hooks", () => {
  beforeEach(() => {
    resetVoiceInputGlobalsForTests();
  });

  it("checkpoints on start, partial transcript, finalize, and clears only after commit", async () => {
    const events: string[] = [];
    const persistence: VoiceInputPersistenceHooks = {
      onRecordingStarted: ({ uri, draft }) => events.push(`start:${uri}:${draft.ownerKey}`),
      onPartialTranscript: ({ partialText }) => events.push(`partial:${partialText}`),
      onRecordingFinalized: ({ uri, partialText }) =>
        events.push(`finalized:${uri}:${partialText ?? ""}`),
      onCommitComplete: ({ uri }) => {
        events.push(`commit:${uri}`);
      },
      onDiscard: ({ keepForRecovery }) => events.push(`discard:${keepForRecovery}`),
    };
    const committed: string[] = [];
    const controller = new VoiceInputController({
      recorder: {
        uri: "file:///Documents/pending-dictations/d1.caf",
        prepareToRecordAsync: async () => {},
        record: () => {},
        stop: async () => {},
      },
      getTranscriber: () => ({
        prepare: async (): Promise<PreparedVoiceTranscription> => ({
          locale: "en-US",
          transcribe: async () => "final transcript",
        }),
      }),
      requestPermission: async () => ({ granted: true, canAskAgain: true }),
      configureRecording: async () => {},
      releaseRecording: async () => {},
      deleteRecording: vi.fn(),
      readDraft: () => ({
        ownerKey: "env:thread",
        text: "Draft",
        selection: { start: 5, end: 5 },
      }),
      commitDraft: (text) => {
        committed.push(text);
        events.push(`draft:${text}`);
      },
      onStateChange: () => {},
      persistence,
    });

    await controller.start();
    controller.reportPartialTranscript("final");
    await controller.stop();

    expect(committed).toEqual(["Draft final transcript"]);
    expect(events).toEqual([
      "start:file:///Documents/pending-dictations/d1.caf:env:thread",
      "partial:final",
      "finalized:file:///Documents/pending-dictations/d1.caf:final",
      "draft:Draft final transcript",
      "commit:file:///Documents/pending-dictations/d1.caf",
    ]);
  });

  it("preserves audio file for recovery on unexpected interruption instead of deleting it", async () => {
    const deleteRecording = vi.fn();
    const discards: boolean[] = [];
    const controller = new VoiceInputController({
      recorder: {
        uri: "file:///Documents/pending-dictations/interrupted.caf",
        prepareToRecordAsync: async () => {},
        record: () => {},
        stop: async () => {},
      },
      getTranscriber: () => ({
        prepare: async () => ({
          locale: "en-US",
          transcribe: async () => "text",
        }),
      }),
      requestPermission: async () => ({ granted: true, canAskAgain: true }),
      configureRecording: async () => {},
      releaseRecording: async () => {},
      deleteRecording,
      readDraft: () => ({ ownerKey: "env:thread", text: "", selection: { start: 0, end: 0 } }),
      commitDraft: () => {},
      onStateChange: () => {},
      persistence: {
        onDiscard: ({ keepForRecovery }) => discards.push(keepForRecovery),
      },
    });

    await controller.start();
    await controller.interruptRecording();

    expect(discards).toEqual([true]);
    expect(deleteRecording).not.toHaveBeenCalled();
  });
});
