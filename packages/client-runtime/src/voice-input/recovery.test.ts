import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  VoiceInputController,
  resetVoiceInputGlobalsForTests,
  type VoiceInputPersistenceHooks,
} from "./controller.ts";
import type { PreparedVoiceTranscription } from "./transcription.ts";
import {
  PENDING_DICTATION_SCHEMA_VERSION,
  createPendingDictationRecord,
  decodePendingDictationJournalJson,
  decodePendingDictationRecordJson,
  encodePendingDictationJournalJson,
  encodePendingDictationRecordJson,
  mergeRecoveredTranscriptIntoDraft,
  parsePendingDictationOwnerScope,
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

    // Pass 1: offline / retryable error.
    const offlineSummary = await recoverPendingDictations({
      store,
      now: () => 2_000,
      transcribe: async () => ({ kind: "retryable" }),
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
      onCommitComplete: ({ uri }) => events.push(`commit:${uri}`),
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
