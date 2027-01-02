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
  const checkpoints: Array<{
    readonly id: string;
    readonly state?: PendingDictationRecord["state"];
    readonly partialText?: string;
    readonly updatedAtMs: number;
  }> = [];
  let flushDraftsCount = 0;

  const storage: WebDictationDurabilityStorage = {
    putRecord: async (record) => {
      records.set(record.id, record);
    },
    appendChunk: async (dictationId, seq, bytes) => {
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
    },
  };

  return {
    storage,
    records,
    chunks,
    checkpoints,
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
    });
    await handle.flushNow();

    expect(memory.flushDraftsCount).toBe(1);
    expect(memory.chunks.size).toBe(0);
    expect(memory.records.size).toBe(0);
    handle.dispose();
  });
});
