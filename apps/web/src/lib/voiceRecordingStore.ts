import {
  decodePendingDictationRecord,
  transitionPendingDictationRecord,
  type PendingDictationRecord,
  type PendingDictationState,
} from "@t3tools/client-runtime/voice-input";

import { readStoredComposerDrafts, useComposerDraftStore } from "../composerDraftStore";
import { usePromptStashStore } from "../promptStashStore";

// The server deletes pending uploads after a day, and an in-app recording has no original file
// to attach again, so its bytes stay here (too large for the localStorage drafts) until
// no draft or stashed prompt names it.
const DATABASE_NAME = "t3code:voice-recordings";
const DATABASE_VERSION = 2;
const STORE_NAME = "recordings";
export const PENDING_DICTATIONS_STORE = "pending-dictations";
export const PENDING_DICTATION_CHUNKS_STORE = "pending-dictation-chunks";
const SYNC_CHECKPOINT_STORAGE_KEY = "t3code:pending-dictation-checkpoints:v1";
// Another tab may have saved a recording its draft has not persisted yet.
const PRUNE_MIN_AGE_MS = 60 * 60 * 1000;

interface StoredRecording {
  readonly file: File;
  readonly savedAt: number;
}

interface StoredPendingDictationChunk {
  readonly dictationId: string;
  readonly seq: number;
  readonly pcm16: Uint8Array<ArrayBuffer>;
}

interface SyncDictationCheckpoint {
  readonly state?: PendingDictationState | undefined;
  readonly partialText?: string | undefined;
  readonly updatedAtMs: number;
}

let database: Promise<IDBDatabase> | undefined;

export function resetVoiceRecordingStoreForTests(): void {
  const existing = database;
  database = undefined;
  void existing?.then((db) => db.close()).catch(() => undefined);
}

function openDatabase() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.addEventListener("upgradeneeded", () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
      if (!db.objectStoreNames.contains(PENDING_DICTATIONS_STORE)) {
        db.createObjectStore(PENDING_DICTATIONS_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(PENDING_DICTATION_CHUNKS_STORE)) {
        db.createObjectStore(PENDING_DICTATION_CHUNKS_STORE, {
          keyPath: ["dictationId", "seq"],
        });
      }
    });
    request.addEventListener("success", () => {
      const db = request.result;
      const forget = () => {
        database = undefined;
        db.close();
      };
      db.addEventListener("close", forget);
      db.addEventListener("versionchange", forget);
      resolve(db);
    });
    request.addEventListener("error", () => {
      database = undefined;
      reject(request.error);
    });
  }));
}

async function withNamedStore<A>(
  storeName: string,
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => IDBRequest<A> | void,
): Promise<A | undefined> {
  const transaction = (await openDatabase()).transaction(storeName, mode);
  const request = use(transaction.objectStore(storeName));
  await new Promise<void>((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("abort", () => reject(transaction.error));
    transaction.addEventListener("error", () => reject(transaction.error));
  });
  return request?.result;
}

function withStore<A>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => IDBRequest<A> | void,
): Promise<A | undefined> {
  return withNamedStore(STORE_NAME, mode, use);
}

function referencedRecordingNames(): Set<string> {
  const names = new Set<string>();
  for (const draft of Object.values(useComposerDraftStore.getState().draftsByThreadKey)) {
    for (const file of draft.files) names.add(file.name);
  }
  // Other tabs' drafts reach this tab only through storage.
  for (const draft of readStoredComposerDrafts()) {
    for (const file of draft.files ?? []) names.add(file.name);
  }
  for (const entry of usePromptStashStore.getState().entries) {
    for (const file of entry.files ?? []) names.add(file.name);
  }
  return names;
}

async function pruneRecordings(now: number): Promise<void> {
  const keep = referencedRecordingNames();
  await withStore("readwrite", (store) => {
    const request = store.openCursor();
    request.addEventListener("success", () => {
      const cursor = request.result;
      if (!cursor) return;
      const entry = cursor.value as StoredRecording;
      if (!keep.has(String(cursor.key)) && now - entry.savedAt > PRUNE_MIN_AGE_MS) {
        cursor.delete();
      }
      cursor.continue();
    });
  });
}

/** Recording names are unique (`recording-<ms>.wav`), so the name keys the bytes. */
export function saveVoiceRecording(file: File): void {
  if (typeof indexedDB === "undefined") return;
  const now = Date.now();
  const entry: StoredRecording = { file, savedAt: now };
  void withStore("readwrite", (store) => store.put(entry, file.name))
    .then(() => pruneRecordings(now))
    .catch(() => undefined);
}

export async function readVoiceRecording(file: {
  readonly name: string;
  readonly sizeBytes: number;
}): Promise<File | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const entry = (await withStore("readonly", (store) => store.get(file.name))) as
      | StoredRecording
      | undefined;
    return entry?.file instanceof File && entry.file.size === file.sizeBytes ? entry.file : null;
  } catch {
    return null;
  }
}

export function forgetVoiceRecording(name: string): void {
  if (typeof indexedDB === "undefined") return;
  void withStore("readwrite", (store) => store.delete(name)).catch(() => undefined);
}

function readSyncCheckpoints(): Record<string, SyncDictationCheckpoint> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(SYNC_CHECKPOINT_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return parsed as Record<string, SyncDictationCheckpoint>;
  } catch {
    return {};
  }
}

function writeSyncCheckpoints(checkpoints: Record<string, SyncDictationCheckpoint>): void {
  if (typeof localStorage === "undefined") return;
  try {
    if (Object.keys(checkpoints).length === 0) {
      localStorage.removeItem(SYNC_CHECKPOINT_STORAGE_KEY);
    } else {
      localStorage.setItem(SYNC_CHECKPOINT_STORAGE_KEY, JSON.stringify(checkpoints));
    }
  } catch {
    // Ignore storage quota / privacy mode failures.
  }
}

/**
 * Synchronously checkpoints partial transcript and state during `pagehide` / `beforeunload`,
 * where async IndexedDB transactions may not complete before tab teardown.
 */
export function checkpointPendingDictationSync(input: {
  readonly id: string;
  readonly state?: PendingDictationState | undefined;
  readonly partialText?: string | undefined;
  readonly updatedAtMs?: number | undefined;
}): void {
  const checkpoints = readSyncCheckpoints();
  const previous = checkpoints[input.id];
  const trimmedPartial = input.partialText?.trim();
  checkpoints[input.id] = {
    ...(input.state !== undefined
      ? { state: input.state }
      : previous?.state !== undefined
        ? { state: previous.state }
        : {}),
    ...(trimmedPartial
      ? { partialText: trimmedPartial }
      : previous?.partialText
        ? { partialText: previous.partialText }
        : {}),
    updatedAtMs: input.updatedAtMs ?? Date.now(),
  };
  writeSyncCheckpoints(checkpoints);
}

function clearSyncCheckpoint(id: string): void {
  const checkpoints = readSyncCheckpoints();
  if (!(id in checkpoints)) return;
  delete checkpoints[id];
  writeSyncCheckpoints(checkpoints);
}

export async function listPendingDictations(): Promise<ReadonlyArray<PendingDictationRecord>> {
  if (typeof indexedDB === "undefined") return [];
  const rawRecords =
    (await withNamedStore<unknown[]>(PENDING_DICTATIONS_STORE, "readonly", (store) =>
      store.getAll(),
    )) ?? [];
  const checkpoints = readSyncCheckpoints();
  const records: PendingDictationRecord[] = [];
  for (const raw of rawRecords) {
    const decoded = decodePendingDictationRecord(raw);
    if (!decoded) continue;
    const checkpoint = checkpoints[decoded.id];
    if (checkpoint && checkpoint.updatedAtMs >= decoded.updatedAtMs) {
      records.push(
        transitionPendingDictationRecord(decoded, {
          ...(checkpoint.state ? { state: checkpoint.state } : {}),
          ...(checkpoint.partialText ? { partialText: checkpoint.partialText } : {}),
          nowMs: checkpoint.updatedAtMs,
        }),
      );
    } else {
      records.push(decoded);
    }
  }
  return records;
}

export async function putPendingDictation(record: PendingDictationRecord): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await withNamedStore(PENDING_DICTATIONS_STORE, "readwrite", (store) => store.put(record));
}

export async function deletePendingDictation(id: string): Promise<void> {
  clearSyncCheckpoint(id);
  if (typeof indexedDB === "undefined") return;
  await withNamedStore(PENDING_DICTATIONS_STORE, "readwrite", (store) => store.delete(id));
}

export async function appendPendingDictationChunk(
  dictationId: string,
  seq: number,
  pcm16: Uint8Array<ArrayBuffer>,
): Promise<void> {
  if (typeof indexedDB === "undefined" || pcm16.byteLength === 0) return;
  const entry: StoredPendingDictationChunk = { dictationId, seq, pcm16 };
  await withNamedStore(PENDING_DICTATION_CHUNKS_STORE, "readwrite", (store) => store.put(entry));
}

export async function readPendingDictationPcm16(
  dictationId: string,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (typeof indexedDB === "undefined" || typeof IDBKeyRange === "undefined") return null;
  const range = IDBKeyRange.bound([dictationId, 0], [dictationId, Number.MAX_SAFE_INTEGER]);
  const chunks =
    (await withNamedStore<StoredPendingDictationChunk[]>(
      PENDING_DICTATION_CHUNKS_STORE,
      "readonly",
      (store) => store.getAll(range),
    )) ?? [];
  if (chunks.length === 0) return null;
  let totalBytes = 0;
  for (const chunk of chunks) {
    if (chunk.pcm16 instanceof Uint8Array) totalBytes += chunk.pcm16.byteLength;
  }
  if (totalBytes === 0) return null;
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    if (!(chunk.pcm16 instanceof Uint8Array)) continue;
    merged.set(chunk.pcm16, offset);
    offset += chunk.pcm16.byteLength;
  }
  return merged;
}

export async function hasPendingDictationAudio(dictationId: string): Promise<boolean> {
  if (typeof indexedDB === "undefined" || typeof IDBKeyRange === "undefined") return false;
  const range = IDBKeyRange.bound([dictationId, 0], [dictationId, Number.MAX_SAFE_INTEGER]);
  const count =
    (await withNamedStore<number>(PENDING_DICTATION_CHUNKS_STORE, "readonly", (store) =>
      store.count(range),
    )) ?? 0;
  return count > 0;
}

export async function deletePendingDictationAudio(dictationId: string): Promise<void> {
  if (typeof indexedDB === "undefined" || typeof IDBKeyRange === "undefined") return;
  const range = IDBKeyRange.bound([dictationId, 0], [dictationId, Number.MAX_SAFE_INTEGER]);
  await withNamedStore(PENDING_DICTATION_CHUNKS_STORE, "readwrite", (store) => store.delete(range));
}
