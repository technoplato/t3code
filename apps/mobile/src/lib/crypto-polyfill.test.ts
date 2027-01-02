import * as NodeCrypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  installMobileCryptoPolyfill,
  type MobileCryptoPolyfillSource,
} from "./crypto-polyfill-installer";

const nodeCsprngSource: MobileCryptoPolyfillSource = {
  getRandomValues: <T extends ArrayBufferView>(typedArray: T): T => {
    NodeCrypto.randomFillSync(
      new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength),
    );
    return typedArray;
  },
  randomUUID: () => NodeCrypto.randomUUID(),
};

describe("mobile crypto-polyfill", () => {
  const originalCryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");

  afterEach(() => {
    if (originalCryptoDescriptor) {
      Object.defineProperty(globalThis, "crypto", originalCryptoDescriptor);
    }
    vi.resetModules();
  });

  it("installs getRandomValues on an undefined or partial global crypto target", () => {
    const emptyTarget: { crypto?: unknown } = { crypto: undefined };
    installMobileCryptoPolyfill(emptyTarget, nodeCsprngSource);
    const installed = emptyTarget.crypto as {
      getRandomValues: <T extends ArrayBufferView | null>(arr: T) => T;
      randomUUID: () => string;
    };
    expect(typeof installed.getRandomValues).toBe("function");
    expect(typeof installed.randomUUID).toBe("function");

    const bytes = new Uint8Array(32);
    expect(installed.getRandomValues(bytes)).toBe(bytes);
    expect(bytes.some((byte) => byte !== 0)).toBe(true);

    const view = new DataView(new ArrayBuffer(16));
    expect(installed.getRandomValues(view)).toBe(view);
    expect(new Uint8Array(view.buffer).some((byte) => byte !== 0)).toBe(true);
    expect(installed.getRandomValues(null)).toBeNull();

    const partialTarget: { crypto?: Record<string, unknown> } = {
      crypto: { customProp: "kept" },
    };
    installMobileCryptoPolyfill(partialTarget, nodeCsprngSource);
    expect(partialTarget.crypto?.customProp).toBe("kept");
    expect(typeof partialTarget.crypto?.getRandomValues).toBe("function");
  });

  it("allows unkeyed entityEmojiMask, entityMaskPresentation, and replaceLiteralRedacted to succeed after polyfilling missing globalThis.crypto", async () => {
    vi.resetModules();
    Object.defineProperty(globalThis, "crypto", {
      value: undefined,
      writable: true,
      configurable: true,
    });

    const sharedWithoutCrypto = await import("@t3tools/shared/entityEmojiMask");
    const runtimeWithoutCrypto = await import("@t3tools/client-runtime/entity-mask");

    expect(() =>
      sharedWithoutCrypto.entityEmojiMask("alice@example.com", { dateUtc: "2027-01-02" }),
    ).toThrow(/crypto\.getRandomValues/);
    expect(() =>
      runtimeWithoutCrypto.entityMaskPresentation("alice@example.com", { dateUtc: "2027-01-02" }),
    ).toThrow(/crypto\.getRandomValues/);

    installMobileCryptoPolyfill(globalThis, nodeCsprngSource);
    expect(typeof globalThis.crypto?.getRandomValues).toBe("function");

    const masked = sharedWithoutCrypto.entityEmojiMask("alice@example.com", {
      dateUtc: "2027-01-02",
    });
    expect(masked.emojis).toHaveLength(3);
    expect(new Set(masked.emojis).size).toBe(3);

    const presented = runtimeWithoutCrypto.entityMaskPresentation("alice@example.com", {
      dateUtc: "2027-01-02",
    });
    expect(presented.emojis).toHaveLength(3);

    const replaced = sharedWithoutCrypto.replaceLiteralRedacted("Token [REDACTED] failed", {
      scope: "mobile-error",
    });
    expect(replaced).not.toMatch(/REDACTED/u);
    expect(replaced).toContain("Token ");
  });
});
