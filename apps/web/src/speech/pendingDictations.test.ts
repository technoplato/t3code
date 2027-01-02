import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { PendingDictationRecord } from "@t3tools/client-runtime/voice-input";

import {
  createWebDictationDurability,
  isRecoverableWebOwnerKey,
  pcm16ToFloat32Bytes,
  type WebDictationDurabilityStorage,
} from "./pendingDictations";

function createInMemoryDurabilityStorage() {
  const records = new Map<string, PendingDictationRecord>();
  const chunks = new Map<string, Array<{ seq: number; bytes: Uint8Array<ArrayBuffer> }>>();
  const checkpoints: Array<Parameters<WebDictationDurabilityStorage["checkpointSync"]>[0]> = [];
  let flushDraftsCount = 0;
  const held = new Set<string>();
  const disk = { draftsSavable: true, chunksWritable: true };

  const storage: WebDictationDurabilityStorage = {
    putRecord: async (record) => {
      records.set(record.id, record);
    },
    hold: (id) => {
      held.add(id);
      return { acquired: Promise.resolve(), release: () => void held.delete(id) };
    },
    appendChunk: async (dictationId, seq, bytes) => {
      if (!disk.chunksWritable) throw new Error("quota exceeded");
      const list = chunks.get(dictationId) ?? [];
      list.push({ seq, bytes });
      chunks.set(dictationId, list);
    },
    checkpointSync: (checkpoint) => {
      checkpoints.push(checkpoint);
    },
    deleteRecord: async (id) => {
      records.delete(id);
    },
    deleteAudio: async (id) => {
      chunks.delete(id);
    },
    flushDrafts: () => {
      flushDraftsCount += 1;
      return disk.draftsSavable;
    },
  };

  return {
    storage,
    records,
    chunks,
    checkpoints,
    held,
    disk,
    get flushDraftsCount() {
      return flushDraftsCount;
    },
  };
}

describe("web dictation durability", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("identifies recoverable composer draft keys and skips ephemeral editors", () => {
    expect(isRecoverableWebOwnerKey("env-1:thread-1")).toBe(true);
    expect(isRecoverableWebOwnerKey("draft-123")).toBe(true);
    expect(isRecoverableWebOwnerKey('["citation","env-1:thread-1"]')).toBe(false);
    expect(isRecoverableWebOwnerKey("question-attachment-env-1-1")).toBe(false);
    expect(isRecoverableWebOwnerKey("")).toBe(false);
  });

  it("converts PCM16 bytes back into Float32 PCM bytes accurately", () => {
    const pcm16 = new Int16Array([0, 16_384, -16_384, -32_768]);
    const floatBytes = pcm16ToFloat32Bytes(new Uint8Array(pcm16.buffer));
    const floats = new Float32Array(floatBytes.buffer);
    expect(floats[0]).toBeCloseTo(0, 4);
    expect(floats[1]).toBeCloseTo(0.5, 4);
    expect(floats[2]).toBeCloseTo(-0.5, 4);
    expect(floats[3]).toBeCloseTo(-1, 4);
  });

  it("flushes PCM16 chunks periodically and checkpoints synchronously on unload", async () => {
    vi.useFakeTimers();
    const memory = createInMemoryDurabilityStorage();
    const handle = createWebDictationDurability({
      isPersistentTarget: () => true,
      storage: memory.storage,
    });

    handle.persistence.onRecordingStarted?.({
      uri: null,
      draft: { ownerKey: "env-1:thread-1", text: "Hello", selection: { start: 5, end: 5 } },
      locale: "en-US",
    });
    handle.onAudioChunk(new Float32Array([0.5, -0.5]));
    vi.advanceTimersByTime(1_500);
    await handle.flushNow();

    expect(memory.records.size).toBe(1);
    const [dictationId] = memory.records.keys();
    expect(dictationId).toBeDefined();
    expect(memory.chunks.get(dictationId!)?.length).toBe(1);

    handle.persistence.onPartialTranscript?.({
      uri: null,
      draft: { ownerKey: "env-1:thread-1", text: "Hello", selection: { start: 5, end: 5 } },
      partialText: "streaming words",
    });
    handle.onAudioChunk(new Float32Array([0.25, -0.25]));
    handle.checkpointForUnloadSync();
    await handle.flushNow();

    expect(memory.checkpoints.at(-1)).toMatchObject({
      id: dictationId,
      state: "pending_transcribe",
      partialText: "streaming words",
    });
    expect(memory.chunks.get(dictationId!)?.length).toBe(2);

    handle.persistence.onCommitComplete?.({
      uri: null,
      draft: { ownerKey: "env-1:thread-1", text: "Hello", selection: { start: 5, end: 5 } },
      transcript: "streaming words",
    });
    // Synchronous, so a tab closed right now does not insert the words again next time.
    expect(memory.checkpoints.at(-1)).toMatchObject({ id: dictationId, state: "committed" });
    await handle.flushNow();

    expect(memory.flushDraftsCount).toBe(1);
    expect(memory.chunks.size).toBe(0);
    expect(memory.records.size).toBe(0);
    handle.dispose();
  });

  const draft = { ownerKey: "env-1:thread-1", text: "", selection: { start: 0, end: 0 } };

  function record(onReleased = vi.fn()) {
    vi.useFakeTimers();
    const memory = createInMemoryDurabilityStorage();
    const handle = createWebDictationDurability({
      isPersistentTarget: () => true,
      getDestination: () => ({ kind: "device" }),
      onReleased,
      storage: memory.storage,
    });
    handle.persistence.onRecordingStarted?.({ uri: null, draft, locale: "en-US" });
    handle.onAudioChunk(new Float32Array([0.5, -0.5]));
    return { memory, handle, onReleased };
  }

  it("owns the dictation through an error with Retry, and gives it up with the tab", async () => {
    const { memory, handle, onReleased } = record();
    handle.persistence.onDiscard?.({ uri: null, draft, keepForRecovery: true, retained: true });
    await handle.flushNow();
    expect(memory.held.size).toBe(1);
    handle.dispose();
    await vi.waitFor(() => expect(onReleased).toHaveBeenCalledOnce());
    expect(memory.held.size).toBe(0);
    expect(memory.records.size).toBe(1);
    expect(memory.chunks.size).toBe(1);
  });

  it("deletes a released dictation when the user dismisses its error", async () => {
    const { memory, handle } = record();
    handle.persistence.onDiscard?.({ uri: null, draft, keepForRecovery: true, retained: false });
    await vi.waitFor(() => expect(memory.held.size).toBe(0));
    expect(memory.records.size).toBe(1);
    handle.persistence.onDiscard?.({ uri: null, draft, keepForRecovery: false, retained: false });
    await handle.flushNow();
    expect(memory.records.size + memory.chunks.size).toBe(0);
  });

  it("keeps the recording when the draft could not be saved", async () => {
    const { memory, handle, onReleased } = record();
    memory.disk.draftsSavable = false;
    expect(
      handle.persistence.onCommitComplete?.({ uri: null, draft, transcript: "ship it" }),
    ).toBe(false);
    await vi.waitFor(() => expect(onReleased).toHaveBeenCalledOnce());
    expect([...memory.records.values()]).toMatchObject([
      { finalText: "ship it", commitUnconfirmed: true, destination: { kind: "device" } },
    ]);
  });

  it("writes audio that could not be saved again, in order", async () => {
    const { memory, handle } = record();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    memory.disk.chunksWritable = false;
    await handle.flushNow();
    expect(memory.chunks.size).toBe(0);
    memory.disk.chunksWritable = true;
    handle.onAudioChunk(new Float32Array([0.25]));
    await handle.flushNow();
    expect([...memory.chunks.values()][0]?.map(({ seq }) => seq)).toEqual([0, 1]);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
    handle.dispose();
  });
});
