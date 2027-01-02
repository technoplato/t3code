import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { resetVoiceInputGlobalsForTests } from "./controller.ts";
import type { AudioDestination } from "./destination.ts";
import { createPendingDictationRecord, type PendingDictationRecord } from "./recovery.ts";
import {
  createFolderDictationStore,
  createJournalDictationStore,
  savedDictationAudioRef,
  transcribeSavedDictation,
} from "./savedDictations.ts";
import { VoiceTranscriptionError } from "./transcription.ts";

const OLD_CONTAINER = "file:///containers/OLD/Documents/pending-dictations";
const environment = { kind: "environment", environmentId: EnvironmentId.make("env") } as const;

const record = (id: string, audioRef = `${id}.caf`, destination?: AudioDestination) =>
  createPendingDictationRecord({
    id,
    ownerKey: "env:thread",
    draft: { ownerKey: "env:thread", text: "", selection: { start: 0, end: 0 } },
    audioRef,
    audioFormat: "caf-pcm16",
    locale: "en-US",
    destination,
  });

/** What is on disk survives a reinstall; the folder's path does not. */
function folderStore(files: Map<string, string>) {
  return createFolderDictationStore({
    list: async () => [...files.keys()],
    read: async (name) => files.get(name)!,
    write: async (name, contents) => void files.set(name, contents),
    delete: async (name) => void files.delete(name),
    size: async (name) => files.get(name)?.length ?? null,
  });
}

beforeEach(resetVoiceInputGlobalsForTests);

describe("createFolderDictationStore", () => {
  it.each([`${OLD_CONTAINER}/take.caf`, "take.caf"])(
    "finds and deletes %s after a reinstall moved the app's folder",
    async (audioRef) => {
      const files = new Map([["take.caf", "audio"]]);
      await folderStore(files).save(record("take", audioRef));

      const reinstalled = folderStore(files);
      const [found] = await reinstalled.list();
      expect(await reinstalled.hasAudio?.(found!.audioRef)).toBe(true);
      await reinstalled.sweepOrphans();
      expect([...files.keys()].toSorted()).toEqual(["take.caf", "take.json"]);
      await reinstalled.deleteAudio(found!.audioRef);
      await reinstalled.remove(found!.id);
      expect(files.size).toBe(0);
    },
  );

  it("saves a full path only for a recorder that keeps its files elsewhere", () => {
    expect(savedDictationAudioRef(`${OLD_CONTAINER}/take.caf`)).toBe("take.caf");
    expect(savedDictationAudioRef("file:///cache/Audio/take.m4a")).toBe(
      "file:///cache/Audio/take.m4a",
    );
  });

  it("sweeps what no dictation names, unless a newer app version saved one", async () => {
    const files = new Map([
      ["take.caf", "audio"],
      ["orphan.caf", "audio"],
      ["take.json.3.tmp", "{"],
      ["broken.json", "{"],
      ["newer.json", JSON.stringify({ schemaVersion: 2 })],
    ]);
    const store = folderStore(files);
    await store.save(record("take"));
    await store.sweepOrphans();
    expect(files.size).toBe(6);

    files.delete("newer.json");
    await store.sweepOrphans();
    expect([...files.keys()].toSorted()).toEqual(["take.caf", "take.json"]);
  });
});

describe("createJournalDictationStore", () => {
  it("replaces nothing it could not read, and sweeps by name after a reinstall", async () => {
    const disk = { journal: "", readable: true, recordings: new Set(["take.caf", "orphan.caf"]) };
    const store = createJournalDictationStore({
      read: async () => {
        if (!disk.readable) throw new Error("locked");
        return disk.journal;
      },
      write: async (contents) => {
        disk.journal = contents;
      },
      listRecordings: async () => [...disk.recordings],
      deleteRecording: (audioRef) => void disk.recordings.delete(audioRef),
    });
    await store.save(record("take", `${OLD_CONTAINER}/take.caf`));
    const saved = disk.journal;

    disk.readable = false;
    await expect(store.save(record("next"))).rejects.toThrow("locked");
    await expect(store.sweepOrphans()).rejects.toThrow("locked");
    expect(disk.journal).toBe(saved);
    expect(disk.recordings.size).toBe(2);

    disk.readable = true;
    await store.sweepOrphans();
    expect([...disk.recordings]).toEqual(["take.caf"]);
    await store.save(record("next"));
    expect((await store.list()).map(({ id }) => id)).toEqual(["take", "next"]);

    disk.journal = JSON.stringify({ schemaVersion: 2, records: [] });
    await expect(store.save(record("last"))).rejects.toThrow("newer version");
  });
});

describe("transcribeSavedDictation", () => {
  const run = (
    saved: PendingDictationRecord,
    device = async () => ({ kind: "empty" }) as const,
  ) => {
    const upload = vi.fn(async () => ({ kind: "transcribed", text: "uploaded" }) as const);
    return {
      upload,
      result: transcribeSavedDictation({
        record: saved,
        current: environment,
        environment: upload,
        device,
      }),
    };
  };

  it("uploads only a recording made for that same destination", async () => {
    const allowed = run(record("take", "take.caf", environment));
    expect(await allowed.result).toEqual({ kind: "transcribed", text: "uploaded" });

    const other = { ...environment, environmentId: EnvironmentId.make("other") };
    for (const destination of [{ kind: "device" } as const, other, undefined]) {
      const kept = run(record("take", "take.caf", destination));
      expect(await kept.result).toEqual({ kind: "empty" });
      expect(kept.upload).not.toHaveBeenCalled();
    }
  });

  it("does not count a missing language model as a failed attempt", async () => {
    const failing = (code: VoiceTranscriptionError["code"]) =>
      run(record("take"), () =>
        Promise.reject(new VoiceTranscriptionError({ code, message: "No luck" })),
      ).result;
    expect(await failing("unsupported-locale")).toMatchObject({ kind: "unavailable" });
    expect(await failing("transcription-failed")).toMatchObject({ kind: "retryable" });
  });
});
