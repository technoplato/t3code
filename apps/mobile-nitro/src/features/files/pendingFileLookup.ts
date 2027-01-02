/**
 * Pure render-readable lookup handoff for `ThreadFile` with effect cleanup and a 30 s fallback TTL.
 */
interface PendingLookupEntry {
  readonly promise: Promise<string | null>;
  readonly timer: ReturnType<typeof setTimeout>;
}

const PENDING_LOOKUP_TTL_MS = 30_000;
const pendingLookups = new Map<string, PendingLookupEntry>();
let sequence = 0;

export function registerPendingFileLookup(lookup: Promise<string | null>): string {
  sequence += 1;
  const id = `pdf-lookup:${sequence}`;
  const timer = setTimeout(() => {
    pendingLookups.delete(id);
  }, PENDING_LOOKUP_TTL_MS);
  pendingLookups.set(id, { promise: lookup, timer });
  return id;
}

export function getPendingFileLookup(id: string): Promise<string | null> | null {
  return pendingLookups.get(id)?.promise ?? null;
}

export function clearPendingFileLookup(id: string): void {
  const entry = pendingLookups.get(id);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingLookups.delete(id);
}
