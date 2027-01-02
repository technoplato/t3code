/**
 * Ephemeral in-memory handoff for relative file lookups started before pushing `ThreadFile`,
 * so PDFs open at 0 ms with filename/loading UI instead of stalling silently on the thread screen.
 */
const pendingLookups = new Map<string, Promise<string | null>>();
let sequence = 0;

export function registerPendingFileLookup(lookup: Promise<string | null>): string {
  sequence += 1;
  const id = `pdf-lookup:${sequence}`;
  pendingLookups.set(id, lookup);
  void lookup.finally(() => {
    if (pendingLookups.get(id) === lookup) {
      pendingLookups.delete(id);
    }
  });
  return id;
}

export function getPendingFileLookup(id: string): Promise<string | null> | null {
  return pendingLookups.get(id) ?? null;
}
