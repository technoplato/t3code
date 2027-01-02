import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  clearPendingFileLookup,
  getPendingFileLookup,
  registerPendingFileLookup,
} from "./pendingFileLookup.ts";

describe("pendingFileLookup", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads fast-resolved lookups purely (StrictMode-safe) until cleared by effect", async () => {
    const resolved = Promise.resolve("/repo/docs/spec.pdf");
    const id = registerPendingFileLookup(resolved);
    // Simulate a fast LAN/cached lookup resolving before ThreadFileScreen mounts.
    await resolved;
    await Promise.resolve();

    // Repeated pure reads (as in React StrictMode double render) return the same promise.
    expect(getPendingFileLookup(id)).toBe(resolved);
    expect(getPendingFileLookup(id)).toBe(resolved);
    expect(await getPendingFileLookup(id)).toBe("/repo/docs/spec.pdf");

    clearPendingFileLookup(id);
    expect(getPendingFileLookup(id)).toBeNull();
  });

  it("expires unconsumed lookups after the 30s fallback TTL", () => {
    vi.useFakeTimers();
    const id = registerPendingFileLookup(new Promise(() => {}));
    vi.advanceTimersByTime(29_999);
    expect(getPendingFileLookup(id)).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(getPendingFileLookup(id)).toBeNull();
  });
});
