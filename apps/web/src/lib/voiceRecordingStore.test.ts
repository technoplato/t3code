import { createPendingDictationRecord } from "@t3tools/client-runtime/voice-input";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  PENDING_DICTATION_CHUNKS_STORE,
  PENDING_DICTATIONS_STORE,
  appendPendingDictationChunk,
  checkpointPendingDictationSync,
  deletePendingDictation,
  deletePendingDictationAudio,
  hasPendingDictationAudio,
  listPendingDictations,
  putPendingDictation,
  readPendingDictationPcm16,
  resetVoiceRecordingStoreForTests,
} from "./voiceRecordingStore";

interface FakeRange {
  readonly lower: [string, number];
  readonly upper: [string, number];
}

function createFakeIndexedDb(
  initialVersion = 1,
  existingStores: ReadonlyArray<string> = ["recordings"],
) {
  let currentVersion = initialVersion;
  const stores = new Map<string, Map<string, unknown>>();
  for (const name of existingStores) stores.set(name, new Map());

  const encodeKey = (key: unknown): string =>
    Array.isArray(key) ? `${String(key[0])}\u0000${String(key[1]).padStart(12, "0")}` : String(key);

  const inRange = (encoded: string, rawKey: unknown, range?: FakeRange): boolean => {
    if (!range) return true;
    if (!Array.isArray(rawKey)) return false;
    const [id, seq] = rawKey as [string, number];
    return id === range.lower[0] && seq >= range.lower[1] && seq <= range.upper[1];
  };

  const makeStoreHandle = (storeName: string, tx: EventTarget) => {
    const map = stores.get(storeName);
    if (!map) throw new Error(`Missing object store ${storeName}`);

    const keyForValue = (value: unknown, explicitKey?: unknown): unknown => {
      if (explicitKey !== undefined) return explicitKey;
      if (storeName === PENDING_DICTATIONS_STORE) {
        return (value as { id: string }).id;
      }
      if (storeName === PENDING_DICTATION_CHUNKS_STORE) {
        const entry = value as { dictationId: string; seq: number };
        return [entry.dictationId, entry.seq];
      }
      return explicitKey;
    };

    const rawKeys = new Map<string, unknown>();
    const makeRequest = <T>(compute: () => T): IDBRequest<T> => {
      const req = new EventTarget() as IDBRequest<T>;
      const result = compute();
      Object.defineProperty(req, "result", { value: result });
      queueMicrotask(() => {
        req.dispatchEvent(new Event("success"));
        tx.dispatchEvent(new Event("complete"));
      });
      return req;
    };

    return {
      put: (value: unknown, key?: unknown) =>
        makeRequest(() => {
          const k = keyForValue(value, key);
          const enc = encodeKey(k);
          map.set(enc, value);
          rawKeys.set(enc, k);
          return k;
        }),
      get: (key: unknown) => makeRequest(() => map.get(encodeKey(key))),
      getAll: (range?: FakeRange) =>
        makeRequest(() => {
          const entries = [...map.entries()].toSorted(([a], [b]) => a.localeCompare(b));
          return entries
            .filter(([enc, value]) => inRange(enc, rawKeys.get(enc) ?? keyForValue(value), range))
            .map(([, value]) => value);
        }),
      count: (range?: FakeRange) =>
        makeRequest(() => {
          let count = 0;
          for (const [enc, value] of map.entries()) {
            if (inRange(enc, rawKeys.get(enc) ?? keyForValue(value), range)) count += 1;
          }
          return count;
        }),
      delete: (target: unknown) =>
        makeRequest(() => {
          if (
            typeof target === "object" &&
            target !== null &&
            "lower" in target &&
            "upper" in target
          ) {
            const range = target as FakeRange;
            for (const [enc, value] of map.entries()) {
              if (inRange(enc, rawKeys.get(enc) ?? keyForValue(value), range)) {
                map.delete(enc);
                rawKeys.delete(enc);
              }
            }
          } else {
            const enc = encodeKey(target);
            map.delete(enc);
            rawKeys.delete(enc);
          }
          return undefined;
        }),
    };
  };

  const db = Object.assign(new EventTarget(), {
    objectStoreNames: {
      contains: (name: string) => stores.has(name),
    },
    createObjectStore: (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
    },
    transaction: (storeName: string) => {
      const tx = new EventTarget();
      return Object.assign(tx, {
        objectStore: () => makeStoreHandle(storeName, tx),
      });
    },
    close: () => {},
  });

  const open = (_name: string, version: number) => {
    const req = new EventTarget();
    Object.defineProperty(req, "result", { value: db });
    queueMicrotask(() => {
      if (version > currentVersion) {
        currentVersion = version;
        req.dispatchEvent(new Event("upgradeneeded"));
      }
      req.dispatchEvent(new Event("success"));
    });
    return req;
  };

  return {
    stores,
    indexedDB: { open },
    IDBKeyRange: {
      bound: (lower: [string, number], upper: [string, number]): FakeRange => ({ lower, upper }),
    },
  };
}

describe("voiceRecordingStore v2 pending dictations", () => {
  afterEach(() => {
    resetVoiceRecordingStoreForTests();
    vi.unstubAllGlobals();
  });

  it("upgrades v1 recordings DB to v2 and preserves existing stores alongside pending-dictations", async () => {
    const fake = createFakeIndexedDb(1, ["recordings"]);
    fake.stores.get("recordings")!.set("existing.wav", { savedAt: 100 });
    const storageMap = new Map<string, string>();
    vi.stubGlobal("indexedDB", fake.indexedDB);
    vi.stubGlobal("IDBKeyRange", fake.IDBKeyRange);
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => storageMap.set(k, v),
      removeItem: (k: string) => storageMap.delete(k),
    });

    const record = createPendingDictationRecord({
      id: "web-rec-1",
      ownerKey: "env-1:thread-9",
      draft: { ownerKey: "env-1:thread-9", text: "Existing", selection: { start: 8, end: 8 } },
      audioRef: "idb:web-rec-1",
      audioFormat: "pcm16",
      locale: "en-US",
      nowMs: 1_000,
    });

    await putPendingDictation(record);
    expect(fake.stores.has("recordings")).toBe(true);
    expect(fake.stores.get("recordings")!.has("existing.wav")).toBe(true);
    expect(fake.stores.has(PENDING_DICTATIONS_STORE)).toBe(true);
    expect(fake.stores.has(PENDING_DICTATION_CHUNKS_STORE)).toBe(true);

    // Append ordered PCM16 chunks and verify exact concatenation.
    await appendPendingDictationChunk("web-rec-1", 0, new Uint8Array([1, 2, 3, 4]));
    await appendPendingDictationChunk("web-rec-1", 1, new Uint8Array([5, 6, 7, 8]));
    expect(await hasPendingDictationAudio("web-rec-1")).toBe(true);
    expect(Array.from((await readPendingDictationPcm16("web-rec-1")) ?? [])).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);

    // Synchronous pagehide checkpoint merges newer partialText & pending_transcribe state on boot.
    checkpointPendingDictationSync({
      id: "web-rec-1",
      state: "pending_transcribe",
      partialText: "tail words captured before close",
      updatedAtMs: 2_500,
    });
    const listed = await listPendingDictations();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.state).toBe("pending_transcribe");
    expect(listed[0]?.partialText).toBe("tail words captured before close");

    // Cleanup removes audio chunks, IDB record, and localStorage checkpoint.
    await deletePendingDictationAudio("web-rec-1");
    await deletePendingDictation("web-rec-1");
    expect(await hasPendingDictationAudio("web-rec-1")).toBe(false);
    expect(await listPendingDictations()).toEqual([]);
    expect(storageMap.size).toBe(0);
  });
});
