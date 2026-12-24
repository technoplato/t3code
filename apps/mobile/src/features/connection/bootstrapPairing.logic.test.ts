import { describe, expect, it, vi } from "vite-plus/test";

import { parseBootstrapPairingUrls, runBootstrapPairing } from "./bootstrapPairing.logic";

describe("bootstrapPairing", () => {
  it("filters non-http(s) values and deduplicates valid pairing URLs", () => {
    expect(
      parseBootstrapPairingUrls([
        "  http://192.168.68.76:3773#token=abc  ",
        "t3code://connections/new?pairingUrl=https://evil.example",
        "not-a-url",
        "",
        "http://192.168.68.76:3773#token=abc",
        "https://scribe.tail91224c.ts.net:3783#token=def",
      ]),
    ).toEqual([
      "http://192.168.68.76:3773#token=abc",
      "https://scribe.tail91224c.ts.net:3783#token=def",
    ]);
  });

  it("pairs bootstrap URLs sequentially and notifies once when at least one succeeds", async () => {
    const pair = vi
      .fn<(url: string) => Promise<{ readonly ok: boolean; readonly error: string | null }>>()
      .mockResolvedValueOnce({ ok: false, error: "unreachable" })
      .mockResolvedValueOnce({ ok: true, error: null });
    const onPaired = vi.fn();

    const result = await runBootstrapPairing({
      consumeUrls: () => [
        "http://192.168.68.76:3773#token=one",
        "https://scribe.tail91224c.ts.net:3783#token=two",
      ],
      pair,
      onPaired,
    });

    expect(result).toEqual({ attempted: 2, paired: 1 });
    expect(pair).toHaveBeenNthCalledWith(1, "http://192.168.68.76:3773#token=one");
    expect(pair).toHaveBeenNthCalledWith(2, "https://scribe.tail91224c.ts.net:3783#token=two");
    expect(onPaired).toHaveBeenCalledTimes(1);
  });

  it("does not navigate when no URLs are present or all pairings fail", async () => {
    const onPaired = vi.fn();
    expect(
      await runBootstrapPairing({
        consumeUrls: () => [],
        pair: vi.fn(),
        onPaired,
      }),
    ).toEqual({ attempted: 0, paired: 0 });
    expect(onPaired).not.toHaveBeenCalled();

    expect(
      await runBootstrapPairing({
        consumeUrls: () => ["http://192.168.68.76:3773#token=expired"],
        pair: vi.fn().mockResolvedValue({ ok: false, error: "expired" }),
        onPaired,
      }),
    ).toEqual({ attempted: 1, paired: 0 });
    expect(onPaired).not.toHaveBeenCalled();
  });
});
