import { describe, expect, it, vi } from "vite-plus/test";

import {
  parseBootstrapPairingUrls,
  redactBootstrapPairingUrl,
  runBootstrapPairing,
} from "./bootstrapPairing.logic";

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

  it("redacts fragments, query strings, and userinfo from logged bootstrap URLs", () => {
    expect(
      redactBootstrapPairingUrl(
        "https://user:pass@t3.pisspoursoftware.xyz/pair?code=1#token=s3cr3t",
      ),
    ).toBe("https://t3.pisspoursoftware.xyz");
    expect(redactBootstrapPairingUrl("http://192.168.68.76:3773#token=secret")).toBe(
      "http://192.168.68.76:3773",
    );
  });

  it("pairs bootstrap URLs sequentially, reports redacted failures, and notifies once when at least one succeeds", async () => {
    const pair = vi
      .fn<(url: string) => Promise<{ readonly ok: boolean; readonly error: string | null }>>()
      .mockResolvedValueOnce({ ok: false, error: "unreachable" })
      .mockRejectedValueOnce(new Error("socket hang up"))
      .mockResolvedValueOnce({ ok: true, error: null });
    const onPaired = vi.fn();
    const onFailure = vi.fn();

    const result = await runBootstrapPairing({
      consumeUrls: () => [
        "http://192.168.68.76:3773#token=secret-one",
        "https://t3.pisspoursoftware.xyz/#token=secret-two",
        "https://scribe.tail91224c.ts.net:3783#token=secret-three",
      ],
      pair,
      onPaired,
      onFailure,
    });

    expect(result).toEqual({
      attempted: 3,
      paired: 1,
      failures: [
        { url: "http://192.168.68.76:3773", error: "unreachable" },
        { url: "https://t3.pisspoursoftware.xyz", error: "socket hang up" },
      ],
    });
    expect(pair).toHaveBeenNthCalledWith(1, "http://192.168.68.76:3773#token=secret-one");
    expect(pair).toHaveBeenNthCalledWith(2, "https://t3.pisspoursoftware.xyz/#token=secret-two");
    expect(pair).toHaveBeenNthCalledWith(
      3,
      "https://scribe.tail91224c.ts.net:3783#token=secret-three",
    );
    expect(onFailure).toHaveBeenCalledTimes(2);
    expect(onFailure).toHaveBeenNthCalledWith(1, {
      url: "http://192.168.68.76:3773",
      error: "unreachable",
    });
    expect(onFailure).toHaveBeenNthCalledWith(2, {
      url: "https://t3.pisspoursoftware.xyz",
      error: "socket hang up",
    });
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
    ).toEqual({ attempted: 0, paired: 0, failures: [] });
    expect(onPaired).not.toHaveBeenCalled();

    expect(
      await runBootstrapPairing({
        consumeUrls: () => ["http://192.168.68.76:3773#token=expired"],
        pair: vi.fn().mockResolvedValue({ ok: false, error: "expired" }),
        onPaired,
      }),
    ).toEqual({
      attempted: 1,
      paired: 0,
      failures: [{ url: "http://192.168.68.76:3773", error: "expired" }],
    });
    expect(onPaired).not.toHaveBeenCalled();
  });
});
