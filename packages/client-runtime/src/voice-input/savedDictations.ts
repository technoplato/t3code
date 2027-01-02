import type { VoiceTranscriptionDestination } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";

import { whenVoiceSessionReleased } from "./controller.ts";
import { allowsSavedAudio } from "./destination.ts";
import {
  decodePendingDictationJournalJson,
  decodePendingDictationRecordJson,
  encodePendingDictationJournalJson,
  encodePendingDictationRecordJson,
  isNewerPendingDictationJson,
  pendingDictationFileName,
  type PendingDictationRecord,
  type PendingDictationStore,
  type RecoverDictationTranscribeResult,
} from "./recovery.ts";
import {
  VoiceTranscriptionError,
  throwIfVoiceTranscriptionAborted,
  type VoiceTranscriber,
} from "./transcription.ts";

export const PENDING_DICTATIONS_DIRECTORY = "pending-dictations";

export interface SavedDictationStore extends PendingDictationStore {
  /** Deletes recordings no saved dictation names, left by an app killed before it saved one. */
  readonly sweepOrphans: () => Promise<void>;
}

/** One operation at a time, so a save and a sweep never see each other half done. */
function createSerialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(operation: () => Promise<T>): Promise<T> => {
    const next = tail.then(operation, operation);
    tail = next.catch(() => undefined);
    return next;
  };
}

/**
 * What a saved dictation stores for its audio: the bare file name, because iOS moves the app's
 * folder on every reinstall. A recorder that keeps its files in another folder keeps its full path.
 */
export const savedDictationAudioRef = (uri: string): string =>
  uri.includes("/") && !uri.includes(`/${PENDING_DICTATIONS_DIRECTORY}/`)
    ? uri
    : pendingDictationFileName(uri);

/** The app's current recordings folder. A name with a slash is a file outside it. */
export interface DictationFolder {
  readonly list: () => Promise<ReadonlyArray<string>>;
  readonly read: (name: string) => Promise<string>;
  readonly write: (name: string, contents: string) => Promise<void>;
  /** Does nothing when the file is already gone. */
  readonly delete: (name: string) => Promise<void>;
  /** Null when there is no such file. */
  readonly size: (name: string) => Promise<number | null>;
}

const manifestName = (id: string) => `${encodeURIComponent(id)}.json`;

/** Keeps one manifest file per dictation beside its recording. */
export function createFolderDictationStore(folder: DictationFolder): SavedDictationStore {
  const enqueue = createSerialQueue();
  return {
    list: () =>
      enqueue(async () => {
        const records: PendingDictationRecord[] = [];
        for (const name of await folder.list()) {
          if (!name.endsWith(".json")) continue;
          // One unreadable manifest must not hide the other dictations.
          const raw = await folder.read(name).catch(() => null);
          const record = raw === null ? null : decodePendingDictationRecordJson(raw);
          if (record) records.push(record);
        }
        return records;
      }),
    save: (record) =>
      enqueue(() =>
        folder.write(manifestName(record.id), encodePendingDictationRecordJson(record)),
      ),
    remove: (id) => enqueue(() => folder.delete(manifestName(id))),
    deleteAudio: (audioRef) => folder.delete(savedDictationAudioRef(audioRef)),
    hasAudio: async (audioRef) => ((await folder.size(savedDictationAudioRef(audioRef))) ?? 0) > 0,
    sweepOrphans: () =>
      enqueue(async () => {
        // A recording that is starting has a file before it has a manifest.
        if (whenVoiceSessionReleased()) return;
        const names = await folder.list();
        const unused = new Set(names);
        for (const name of names) {
          if (!name.endsWith(".json")) continue;
          const raw = await folder.read(name);
          // Its audio is unknown to this version, so nothing here is safe to delete.
          if (isNewerPendingDictationJson(raw)) return;
          const record = decodePendingDictationRecordJson(raw);
          if (!record) continue;
          unused.delete(name);
          unused.delete(pendingDictationFileName(record.audioRef));
        }
        for (const name of unused) await folder.delete(name);
      }),
  };
}

export interface DictationJournal {
  readonly read: () => Promise<string | null | undefined>;
  readonly write: (contents: string) => Promise<void>;
  /** The names of the recordings that hold audio. */
  readonly listRecordings: () => Promise<ReadonlyArray<string>>;
  readonly deleteRecording: (audioRef: string) => void;
}

/** Keeps every dictation in one journal file, apart from the recordings. */
export function createJournalDictationStore(journal: DictationJournal): SavedDictationStore {
  const enqueue = createSerialQueue();
  /** Rejects when the journal cannot be read, so a save never replaces records it did not see. */
  const readRecords = async (): Promise<ReadonlyArray<PendingDictationRecord>> => {
    const raw = await journal.read();
    if (!raw) return [];
    if (isNewerPendingDictationJson(raw)) {
      throw new Error("Saved dictations were written by a newer version of the app");
    }
    return decodePendingDictationJournalJson(raw);
  };
  const writeRecords = (records: ReadonlyArray<PendingDictationRecord>) =>
    journal.write(encodePendingDictationJournalJson(records));
  return {
    list: () => enqueue(readRecords),
    save: (record) =>
      enqueue(async () => {
        const existing = await readRecords();
        await writeRecords([...existing.filter(({ id }) => id !== record.id), record]);
      }),
    remove: (id) =>
      enqueue(async () => {
        const existing = await readRecords();
        const next = existing.filter((entry) => entry.id !== id);
        if (next.length !== existing.length) await writeRecords(next);
      }),
    deleteAudio: async (audioRef) => journal.deleteRecording(audioRef),
    hasAudio: async (audioRef) =>
      (await journal.listRecordings()).includes(pendingDictationFileName(audioRef)),
    sweepOrphans: () =>
      enqueue(async () => {
        // A recording that is starting has a file before it has a journal entry.
        if (whenVoiceSessionReleased()) return;
        const files = await journal.listRecordings();
        const named = new Set(
          (await readRecords()).map(({ audioRef }) => pendingDictationFileName(audioRef)),
        );
        for (const file of files) if (!named.has(file)) journal.deleteRecording(file);
      }),
  };
}

const isVoiceTranscriptionError = Schema.is(VoiceTranscriptionError);

function nativeErrorCode({ cause }: VoiceTranscriptionError): unknown {
  return typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
}

/**
 * Transcribes a saved recording where it was allowed to go when it was made, or else on this
 * device. Audio recorded for this device never leaves it, whatever is selected now.
 */
export async function transcribeSavedDictation(options: {
  readonly record: PendingDictationRecord;
  readonly current: VoiceTranscriptionDestination | undefined;
  readonly environment: (
    destination: VoiceTranscriptionDestination,
  ) => Promise<RecoverDictationTranscribeResult>;
  readonly device: () => Promise<RecoverDictationTranscribeResult>;
}): Promise<RecoverDictationTranscribeResult> {
  const { record, current } = options;
  try {
    return current && allowsSavedAudio(record.destination, current)
      ? await options.environment(current)
      : await options.device();
  } catch (error) {
    if (isVoiceTranscriptionError(error)) {
      // Its language model may be installed later, so this is not a failed attempt.
      if (error.code === "unsupported-locale") return { kind: "unavailable", surfacePartial: true };
      if (nativeErrorCode(error) === "no-speech") return { kind: "empty" };
    }
    return { kind: "retryable", error };
  }
}

export const savedDictationResult = (text: string): RecoverDictationTranscribeResult =>
  text.trim().length > 0 ? { kind: "transcribed", text } : { kind: "empty" };

export async function transcribeSavedAudio(
  transcriber: VoiceTranscriber,
  uri: string,
  signal: AbortSignal,
): Promise<RecoverDictationTranscribeResult> {
  const prepared = await transcriber.prepare({ signal });
  throwIfVoiceTranscriptionAborted(signal);
  return savedDictationResult(await prepared.transcribe(uri, { signal }));
}
