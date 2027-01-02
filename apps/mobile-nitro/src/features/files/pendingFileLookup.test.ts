import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { consumePendingFileLookup, registerPendingFileLookup } from "./pendingFileLookup.ts";

describe("pendingFileLookup", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("retains fast-resolved lookups until consumed once by ThreadFileScreen", async () => {
    const resolved = Promise.resolve("/repo/docs/spec.pdf");
    const id = registerPendingFileLookup(resolved);
    // Simulate a fast LAN/cached lookup resolving before ThreadFileScreen mounts.
    await resolved;
    await Promise.resolve();

    const consumed = consumePendingFileLookup(id);
    expect(consumed).toBe(resolved);
    expect(await consumed).toBe("/repo/docs/spec.pdf");
    // Second read returns null (consumed once).
    expect(consumePendingFileLookup(id)).toBeNull();
  });

  it("expires unconsumed lookups after the 30s fallback TTL", () => {
    vi.useFakeTimers();
    const id = registerPendingFileLookup(new Promise(() => {}));
    vi.advanceTimersByTime(29_999);
    expect(consumePendingFileLookup("pdf-lookup:missing")).toBeNull();
    vi.advanceTimersByTime(1);
    expect(consumePendingFileLookup(id)).toBeNull();
  });
});
