/**
 * Ephemeral in-memory handoff for relative file lookups started before pushing `ThreadFile`,
 * so PDFs open at 0 ms with filename/loading UI instead of stalling silently on the thread screen.
 *
 * Entries remain until consumed by `ThreadFileScreen` (or until a 30 s fallback TTL expires),
 * so fast LAN/cached lookups that resolve before `ThreadFileScreen` mounts are never lost.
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

export function consumePendingFileLookup(id: string): Promise<string | null> | null {
  const entry = pendingLookups.get(id);
  if (!entry) return null;
  clearTimeout(entry.timer);
  pendingLookups.delete(id);
  return entry.promise;
}
