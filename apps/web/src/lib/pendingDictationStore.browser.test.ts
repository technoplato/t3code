import {
  PENDING_DICTATION_TTL_MS,
  createPendingDictationRecord,
} from "@t3tools/client-runtime/voice-input";
import { describe, expect, it } from "vite-plus/test";

import {
  appendPendingDictationChunk,
  checkpointPendingDictationSync,
  claimPendingDictation,
  deletePendingDictation,
  hasPendingDictationAudio,
  holdPendingDictation,
  listPendingDictations,
  putPendingDictation,
  readPendingDictationPcm16,
  resetPendingDictationStoreForTests,
  sweepPendingDictationOrphans,
} from "./pendingDictationStore";

const CHECKPOINTS_KEY = "t3code:pending-dictation-checkpoints:v1";

const record = (id: string) =>
  createPendingDictationRecord({
    id,
    ownerKey: "env-1:thread-9",
    draft: { ownerKey: "env-1:thread-9", text: "Existing", selection: { start: 8, end: 8 } },
    audioRef: `idb:${id}`,
    audioFormat: "pcm16",
    locale: "en-US",
    nowMs: 1_000,
  });

async function clearStorage() {
  await resetPendingDictationStoreForTests();
  localStorage.removeItem(CHECKPOINTS_KEY);
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase("t3code:pending-dictations");
    request.addEventListener("success", () => resolve());
    request.addEventListener("error", () => reject(request.error));
  });
}

async function emptyStorage(): Promise<AsyncDisposable> {
  await clearStorage();
  return { [Symbol.asyncDispose]: clearStorage };
}

describe("pendingDictationStore", () => {
  it("keeps dictations in a database of their own, with the audio in order", async () => {
    await using _storage = await emptyStorage();
    await putPendingDictation(record("one"));
    await appendPendingDictationChunk("one", 1, new Uint8Array([3, 4]));
    await appendPendingDictationChunk("one", 0, new Uint8Array([1, 2]));
    await appendPendingDictationChunk("other", 0, new Uint8Array([9, 9]));
    expect([...(await readPendingDictationPcm16("one"))]).toEqual([1, 2, 3, 4]);
    const names = (await indexedDB.databases()).map(({ name }) => name);
    expect(names).toContain("t3code:pending-dictations");
    expect(names).not.toContain("t3code:voice-recordings");
  });

  it("never brings a committed dictation back, however late an older write lands", async () => {
    await using _storage = await emptyStorage();
    await putPendingDictation(record("one"));
    checkpointPendingDictationSync({ id: "one", partialText: "before the close" });
    expect(await listPendingDictations()).toMatchObject([{ partialText: "before the close" }]);

    checkpointPendingDictationSync({ id: "one", state: "committed", updatedAtMs: 2_000 });
    await putPendingDictation({ ...record("one"), state: "transcribing", updatedAtMs: 3_000 });
    expect(await listPendingDictations()).toMatchObject([{ state: "committed" }]);

    await deletePendingDictation("one");
    expect(await listPendingDictations()).toEqual([]);
    expect(localStorage.getItem(CHECKPOINTS_KEY)).toBeNull();
  });

  it("sweeps audio without a record and old checkpoints, and keeps the rest", async () => {
    await using _storage = await emptyStorage();
    await putPendingDictation(record("kept"));
    await appendPendingDictationChunk("kept", 0, new Uint8Array([1, 2]));
    await appendPendingDictationChunk("orphan", 0, new Uint8Array([1, 2]));
    checkpointPendingDictationSync({ id: "kept", partialText: "kept", updatedAtMs: 0 });
    checkpointPendingDictationSync({ id: "orphan", partialText: "old", updatedAtMs: 0 });
    await sweepPendingDictationOrphans(PENDING_DICTATION_TTL_MS);
    expect(await hasPendingDictationAudio("kept")).toBe(true);
    expect(await hasPendingDictationAudio("orphan")).toBe(false);
    expect(Object.keys(JSON.parse(localStorage.getItem(CHECKPOINTS_KEY)!))).toEqual(["kept"]);
  });

  it("lets only one tab own a dictation, and frees it when that tab goes away", async () => {
    await using _storage = await emptyStorage();
    // A same-origin frame is another lock client, like another tab.
    const tab = document.createElement("iframe");
    document.body.append(tab);
    const otherTab = tab.contentWindow!.navigator.locks;
    const acquired = Promise.withResolvers<void>();
    void otherTab
      .request("t3code:dictation:one", () => {
        acquired.resolve();
        return new Promise(() => {});
      })
      .catch(() => {});
    await acquired.promise;
    expect(await claimPendingDictation("one")).toBeNull();

    tab.remove();
    const held = holdPendingDictation("one");
    await held.acquired;
    expect(await claimPendingDictation("one")).toBeNull();
    const seenByOthers = () =>
      navigator.locks.request("t3code:dictation:one", { ifAvailable: true }, (lock) => lock);
    expect(await seenByOthers()).toBeNull();

    held.release();
    await navigator.locks.request("t3code:dictation:one", () => {});
    const release = await claimPendingDictation("one");
    expect(release).not.toBeNull();
    expect(await seenByOthers()).toBeNull();
    release!();
  });
});
