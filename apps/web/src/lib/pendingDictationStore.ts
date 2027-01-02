import {
  decodePendingDictationRecord,
  transitionPendingDictationRecord,
  PENDING_DICTATION_SCHEMA_VERSION,
  PENDING_DICTATION_TTL_MS,
  type PendingDictationRecord,
  type PendingDictationState,
} from "@t3tools/client-runtime/voice-input";

// A database of its own: adding stores to the voice recordings one needs a version upgrade, which
// an older tab can block and an older build could no longer open.
const DATABASE_NAME = "t3code:pending-dictations";
const RECORDS_STORE = "records";
const CHUNKS_STORE = "chunks";
const CHECKPOINTS_KEY = "t3code:pending-dictation-checkpoints:v1";

interface StoredChunk {
  readonly dictationId: string;
  readonly seq: number;
  readonly pcm16: Uint8Array<ArrayBuffer>;
}

type CheckpointFields = {
  readonly state?: PendingDictationState | undefined;
  readonly partialText?: string | undefined;
  readonly finalText?: string | undefined;
  readonly commitUnconfirmed?: boolean | undefined;
};
type Checkpoint = CheckpointFields & { readonly updatedAtMs: number };

let database: Promise<IDBDatabase> | undefined;

export async function resetPendingDictationStoreForTests(): Promise<void> {
  const existing = database;
  database = undefined;
  await existing?.then((db) => db.close()).catch(() => undefined);
}

function openDatabase() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const fail = (error: unknown) => {
      database = undefined;
      reject(error);
    };
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.addEventListener("upgradeneeded", () => {
      request.result.createObjectStore(RECORDS_STORE, { keyPath: "id" });
      request.result.createObjectStore(CHUNKS_STORE, { keyPath: ["dictationId", "seq"] });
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
    request.addEventListener("error", () => fail(request.error));
    request.addEventListener("blocked", () =>
      fail(new DOMException("Another tab holds the dictation database.", "InvalidStateError")),
    );
  }));
}

async function withStore<A>(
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

const chunksOf = (id: string) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);

function readCheckpoints(): Record<string, Checkpoint> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CHECKPOINTS_KEY) ?? "{}");
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, Checkpoint>)
      : {};
  } catch {
    return {};
  }
}

function writeCheckpoints(checkpoints: Record<string, Checkpoint>): void {
  try {
    if (Object.keys(checkpoints).length === 0) localStorage.removeItem(CHECKPOINTS_KEY);
    else localStorage.setItem(CHECKPOINTS_KEY, JSON.stringify(checkpoints));
  } catch {
    // Storage is full or blocked: the IndexedDB record still holds the last saved state.
  }
}

/** Synchronous, for moments an IndexedDB write may not outlive: page teardown and draft commits. */
export function checkpointPendingDictationSync(
  input: CheckpointFields & { readonly id: string; readonly updatedAtMs?: number | undefined },
): void {
  const { id, updatedAtMs = Date.now(), ...fields } = input;
  const checkpoints = readCheckpoints();
  const changed = Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined && value !== ""),
  );
  checkpoints[id] = { ...checkpoints[id], ...changed, updatedAtMs };
  writeCheckpoints(checkpoints);
}

export async function listPendingDictations(): Promise<ReadonlyArray<PendingDictationRecord>> {
  if (typeof indexedDB === "undefined") return [];
  const stored = (await withStore<unknown[]>(RECORDS_STORE, "readonly", (s) => s.getAll())) ?? [];
  const checkpoints = readCheckpoints();
  return stored.flatMap((value) => {
    const record = decodePendingDictationRecord(value);
    if (!record) return [];
    const checkpoint = checkpoints[record.id];
    if (
      !checkpoint ||
      // A committed mark is final: a slower write from before it must not revive the record.
      (checkpoint.state !== "committed" && checkpoint.updatedAtMs < record.updatedAtMs)
    )
      return [record];
    const { updatedAtMs, ...fields } = checkpoint;
    return [transitionPendingDictationRecord(record, { ...fields, nowMs: updatedAtMs })];
  });
}

export async function putPendingDictation(record: PendingDictationRecord): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await withStore(RECORDS_STORE, "readwrite", (store) => store.put(record));
}

export async function deletePendingDictation(id: string): Promise<void> {
  if (typeof indexedDB !== "undefined") {
    await withStore(RECORDS_STORE, "readwrite", (store) => store.delete(id));
  }
  // Last: until the record is gone, the mark is what stops it from being transcribed again.
  const checkpoints = readCheckpoints();
  if (!(id in checkpoints)) return;
  delete checkpoints[id];
  writeCheckpoints(checkpoints);
}

export async function appendPendingDictationChunk(
  dictationId: string,
  seq: number,
  pcm16: Uint8Array<ArrayBuffer>,
): Promise<void> {
  if (typeof indexedDB === "undefined" || pcm16.byteLength === 0) return;
  const entry: StoredChunk = { dictationId, seq, pcm16 };
  await withStore(CHUNKS_STORE, "readwrite", (store) => store.put(entry));
}

export async function readPendingDictationPcm16(id: string): Promise<Uint8Array<ArrayBuffer>> {
  const chunks =
    (await withStore<StoredChunk[]>(CHUNKS_STORE, "readonly", (s) => s.getAll(chunksOf(id)))) ?? [];
  const merged = new Uint8Array(chunks.reduce((total, { pcm16 }) => total + pcm16.byteLength, 0));
  let offset = 0;
  for (const { pcm16 } of chunks) {
    merged.set(pcm16, offset);
    offset += pcm16.byteLength;
  }
  return merged;
}

/** Rejects when the database cannot be read, which says nothing about whether the audio exists. */
export async function hasPendingDictationAudio(id: string): Promise<boolean> {
  return (
    ((await withStore<number>(CHUNKS_STORE, "readonly", (s) => s.count(chunksOf(id)))) ?? 0) > 0
  );
}

export async function deletePendingDictationAudio(id: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await withStore(CHUNKS_STORE, "readwrite", (store) => store.delete(chunksOf(id)));
}

/** Deletes what no later run could use: unreadable records, audio without one, old checkpoints. */
export async function sweepPendingDictationOrphans(now = Date.now()): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const keep = new Set<string>();
  // One transaction, so a recording another tab starts now is either wholly seen or not at all.
  const transaction = (await openDatabase()).transaction(
    [RECORDS_STORE, CHUNKS_STORE],
    "readwrite",
  );
  const finished = new Promise<void>((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("abort", () => reject(transaction.error));
  });
  const records = transaction.objectStore(RECORDS_STORE);
  const chunks = transaction.objectStore(CHUNKS_STORE);
  const listed = records.getAll();
  listed.addEventListener("success", () => {
    for (const value of listed.result as Array<{ id: string; schemaVersion?: unknown }>) {
      const newerBuild = Number(value.schemaVersion) > PENDING_DICTATION_SCHEMA_VERSION;
      if (newerBuild || decodePendingDictationRecord(value)) keep.add(value.id);
      else records.delete(value.id);
    }
    const chunkKeys = chunks.getAllKeys();
    chunkKeys.addEventListener("success", () => {
      const owners = new Set((chunkKeys.result as Array<[string, number]>).map(([id]) => id));
      for (const id of owners) if (!keep.has(id)) chunks.delete(chunksOf(id));
    });
  });
  await finished;
  const checkpoints = readCheckpoints();
  const current = Object.entries(checkpoints).filter(
    ([id, { updatedAtMs }]) => keep.has(id) || now - updatedAtMs < PENDING_DICTATION_TTL_MS,
  );
  if (current.length < Object.keys(checkpoints).length) {
    writeCheckpoints(Object.fromEntries(current));
  }
}

const locks = () => (typeof navigator === "undefined" ? undefined : navigator.locks);
const lockName = (id: string) => `t3code:dictation:${id}`;
const heldHere = new Set<string>();

/**
 * Owns a dictation from its first sample until it is committed or dismissed. The browser drops
 * the lock when the tab closes or crashes, which is what lets another tab recover it.
 */
export function holdPendingDictation(id: string): {
  readonly acquired: Promise<void>;
  readonly release: () => void;
} {
  heldHere.add(id);
  const held = Promise.withResolvers<void>();
  const acquired = Promise.withResolvers<void>();
  const manager = locks();
  if (manager) {
    manager
      .request(lockName(id), () => {
        acquired.resolve();
        return held.promise;
      })
      .catch(() => acquired.resolve());
  } else acquired.resolve();
  return {
    acquired: acquired.promise,
    release: () => {
      heldHere.delete(id);
      held.resolve();
    },
  };
}

/** Takes an abandoned dictation, or null while a tab still owns it. */
export async function claimPendingDictation(id: string): Promise<(() => void) | null> {
  if (heldHere.has(id)) return null;
  const manager = locks();
  // Only insecure origins lack Web Locks, and those cannot use the microphone either.
  if (!manager) return () => {};
  return new Promise((resolve) => {
    manager
      .request(lockName(id), { ifAvailable: true }, (lock) => {
        if (!lock) return resolve(null);
        return new Promise<void>((release) => resolve(release));
      })
      .catch(() => resolve(null));
  });
}
