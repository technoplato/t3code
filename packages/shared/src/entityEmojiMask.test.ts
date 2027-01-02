import { describe, expect, it } from "vite-plus/test";

import {
  bytesToLowerHex,
  canonicalizeEntityKey,
  containsLiteralRedacted,
  decodeMaskKeyMaterial,
  encodeUtf8,
  entityEmojiMask,
  findLiteralRedacted,
  formatMarkedEntityEmojiMask,
  hmacSha256Bytes,
  renderEntityEmojiMaskHtml,
  renderMarkedEntityMasksInEscapedHtml,
  replaceLiteralRedacted,
  sha256Bytes,
  stripEntityMaskMarkers,
  TANDEM_MASK_PALETTE_SHA256,
  TANDEM_MASK_PALETTE_V1,
  TANDEM_MASK_PALETTE_VERSION,
  TANDEM_MASK_PUBLIC_VECTOR_KEY,
} from "./entityEmojiMask.ts";

/**
 * Exact golden reference vectors for `tandem-mask-palette-v1` (verified against `emoji_mask.py`).
 */
const PYTHON_REFERENCE_VECTORS = [
  {
    entity: "person-alpha",
    canonical: "person-alpha",
    day: "2027-01-04",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "89ca8b0f39a04abf7caadd3133c9d0dcbf46844da2c7bf35c7b0d469d1fda1dd",
    emojis: ["🎲", "🛸", "🌸"] as const,
    stack: "🎲🛸🌸",
    hue: 141,
  },
  {
    entity: "  Person-Alpha  ",
    canonical: "person-alpha",
    day: "2027-01-04",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "89ca8b0f39a04abf7caadd3133c9d0dcbf46844da2c7bf35c7b0d469d1fda1dd",
    emojis: ["🎲", "🛸", "🌸"] as const,
    stack: "🎲🛸🌸",
    hue: 141,
  },
  {
    entity: "person-alpha",
    canonical: "person-alpha",
    day: "2027-01-05",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "50485df054c38b8cf2526ff33210757966159e299e97296d28bded1cb8923542",
    emojis: ["🍔", "📌", "🍁"] as const,
    stack: "🍔📌🍁",
    hue: 58,
  },
  {
    entity: "Professor X",
    canonical: "professor x",
    day: "2027-01-04",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "765a8d206f44e9a3a1fae2a17d2302ab4437345a879131f0e03b1479365045a0",
    emojis: ["🍱", "🍇", "🐘"] as const,
    stack: "🍱🍇🐘",
    hue: 352,
  },
  {
    entity: "Professor X",
    canonical: "professor x",
    day: "2027-01-05",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "6a1113566b059bd99fa2f2f6d7d055ef89a85afec3038f85c73ef2309b3d8afc",
    emojis: ["📓", "🦩", "🍔"] as const,
    stack: "📓🦩🍔",
    hue: 332,
  },
  {
    entity: "Professor X",
    canonical: "professor x",
    day: "2027-01-06",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "82ca92a84d73a2e14acd3098c0712433e63f2cda1ba2e441acec38e948a4881a",
    emojis: ["🛸", "🍐", "🥐"] as const,
    stack: "🛸🍐🥐",
    hue: 330,
  },
  {
    entity: "person-\t\nalpha",
    canonical: "person- alpha",
    day: "2027-01-04",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "9a48ad4f4d55bc47ac532e2b9d6afca730b86ef8b9e807461d1877425bf48ecd",
    emojis: ["🌿", "🐊", "📚"] as const,
    stack: "🌿🐊📚",
    hue: 245,
  },
  {
    entity: "Cafe\u0301  User",
    canonical: "café user",
    day: "2027-01-04",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "d9c3bd5747407450ef21dae88f2d87ed151c9fddf69c86caabb52e395c212ed0",
    emojis: ["🌺", "🐋", "🍙"] as const,
    stack: "🌺🐋🍙",
    hue: 24,
  },
  {
    entity: "Caf\u00e9 user",
    canonical: "café user",
    day: "2027-01-04",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "d9c3bd5747407450ef21dae88f2d87ed151c9fddf69c86caabb52e395c212ed0",
    emojis: ["🌺", "🐋", "🍙"] as const,
    stack: "🌺🐋🍙",
    hue: 24,
  },
  {
    entity: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456",
    canonical: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456",
    day: "2027-01-02",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "270160568fabe789a7c5af86e7c733d27a4eddd5768e735778c22fbfb74b622a",
    emojis: ["🧇", "🌊", "🧁"] as const,
    stack: "🧇🌊🧁",
    hue: 290,
  },
  {
    entity: "user@acme.example",
    canonical: "user@acme.example",
    day: "2027-01-02",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "588aaad59522347efe1db9fc863287ba7bbc0ed77c6172fd60bd23bac19c91ce",
    emojis: ["🧄", "🎧", "🏅"] as const,
    stack: "🧄🎧🏅",
    hue: 6,
  },
  {
    entity: "100.64.0.42",
    canonical: "100.64.0.42",
    day: "2027-01-02",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "2474075b8611d5a19b452509b658054cf4a5a128f83cc6a254079595bd97e2e8",
    emojis: ["🍲", "🍇", "🍃"] as const,
    stack: "🍲🍇🍃",
    hue: 152,
  },
  {
    entity: "00001234-ABCDEF0123456789",
    canonical: "00001234-abcdef0123456789",
    day: "2027-01-02",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "2844555ea9f29aeac36c701a0d1a3fb5a0593531b1a328fee48229372709c881",
    emojis: ["🚒", "🔦", "🌱"] as const,
    stack: "🚒🔦🌱",
    hue: 321,
  },
  {
    entity: "octocat",
    canonical: "octocat",
    day: "2027-01-02",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "0f19ed26552c456b2abcd1950696171ce8aac2d43e7735e20861cb9aaae8e49c",
    emojis: ["🍊", "🦆", "🎱"] as const,
    stack: "🍊🦆🎱",
    hue: 348,
  },
  {
    entity: "octocat",
    canonical: "octocat",
    day: "2027-01-03",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "24cadcc92ce9d4fae6e32cad804a02507654dd125685b846ad8d91aec3f722a2",
    emojis: ["🎉", "🧸", "🦃"] as const,
    stack: "🎉🧸🦃",
    hue: 266,
  },
  {
    entity: "octocat",
    canonical: "octocat",
    day: "2028-02-29",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "197efa1186ffaabf2d47f71e89271a92373f4bc60fadb30c46425a691f608607",
    emojis: ["🎲", "🪑", "🦁"] as const,
    stack: "🎲🪑🦁",
    hue: 239,
  },
  {
    entity: "0000000000000000",
    canonical: "0000000000000000",
    day: "2027-01-02",
    keyUtf8: "0123456789abcdef0123456789abcdef",
    hmacSha256: "a010c866da0743364b072be8f86a7e9937f8a5036d5ad2429668ac5bf961cae9",
    emojis: ["🐘", "🚁", "🗼"] as const,
    stack: "🐘🚁🗼",
    hue: 353,
  },
  {
    entity: "emoji-test-🦖",
    canonical: "emoji-test-🦖",
    day: "2027-01-02",
    keyUtf8: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    hmacSha256: "d94a3914dd23106d9a6f1b088175d9403ee41ca81a38d8d06049d5c130427c82",
    emojis: ["🍌", "🦘", "🐊"] as const,
    stack: "🍌🦘🐊",
    hue: 58,
  },
  {
    entity: "x".repeat(120),
    canonical: "x".repeat(120),
    day: "2027-01-02",
    keyUtf8: "k".repeat(80),
    hmacSha256: "81e632cb3a13eb06e1d305250574d957e3ae21be3dd725642d06b980608a505f",
    emojis: ["🐊", "🍗", "🔥"] as const,
    stack: "🐊🍗🔥",
    hue: 23,
  },
] as const;

describe("entityEmojiMask", () => {
  it("matches tandem-mask-palette-v1 exact 256-emoji order and SHA-256 fingerprint", () => {
    expect(TANDEM_MASK_PALETTE_V1).toHaveLength(256);
    expect(new Set(TANDEM_MASK_PALETTE_V1).size).toBe(256);
    for (const emoji of TANDEM_MASK_PALETTE_V1) {
      expect(Array.from(emoji)).toHaveLength(1);
      expect(emoji.normalize("NFC")).toBe(emoji);
    }
    const sha256Hex = bytesToLowerHex(sha256Bytes(encodeUtf8(TANDEM_MASK_PALETTE_V1.join("\n"))));
    expect(sha256Hex).toBe(TANDEM_MASK_PALETTE_SHA256);
  });

  it("matches emoji_mask.py bit-for-bit across all reference vectors (HMAC, emojis, stack, hue)", () => {
    for (const vector of PYTHON_REFERENCE_VECTORS) {
      const canonical = canonicalizeEntityKey(vector.entity);
      expect(canonical).toBe(vector.canonical);

      const digestHex = bytesToLowerHex(
        hmacSha256Bytes(encodeUtf8(vector.keyUtf8), encodeUtf8(`${vector.day}:${canonical}`)),
      );
      expect(digestHex).toBe(vector.hmacSha256);

      const masked = entityEmojiMask(vector.entity, {
        secretKey: vector.keyUtf8,
        dateUtc: vector.day,
      });
      expect(masked).toEqual({
        emojis: vector.emojis,
        stack: vector.stack,
        hue: vector.hue,
        paletteVersion: TANDEM_MASK_PALETTE_VERSION,
        dateUtc: vector.day,
      });
      expect(new Set(masked.emojis).size).toBe(3);

      // Passing the same key via `salt` (>= 16 bytes) matches identically.
      const viaSalt = entityEmojiMask(vector.entity, {
        salt: vector.keyUtf8,
        dateUtc: vector.day,
      });
      expect(viaSalt).toEqual(masked);
    }
  });

  it("enables daily UTC rotation by default, rolls over cleanly at UTC midnight, and supports static mode", () => {
    const beforeMidnight = entityEmojiMask("octocat", {
      secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      now: Date.UTC(2027, 0, 2, 23, 59, 59, 999),
    });
    const afterMidnight = entityEmojiMask("octocat", {
      secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      now: Date.UTC(2027, 0, 3, 0, 0, 0, 0),
    });

    expect(beforeMidnight.dateUtc).toBe("2027-01-02");
    expect(beforeMidnight.stack).toBe("🍊🦆🎱");
    expect(beforeMidnight.hue).toBe(348);

    expect(afterMidnight.dateUtc).toBe("2027-01-03");
    expect(afterMidnight.stack).toBe("🎉🧸🦃");
    expect(afterMidnight.hue).toBe(266);

    const staticDay1 = entityEmojiMask("octocat", {
      secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      rotateDaily: false,
      now: Date.UTC(2027, 0, 2, 12, 0, 0),
    });
    const staticDay2 = entityEmojiMask("octocat", {
      secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      rotateDaily: false,
      now: Date.UTC(2027, 5, 19, 12, 0, 0),
    });
    expect(staticDay1.dateUtc).toBeNull();
    expect(staticDay1).toEqual(staticDay2);
    expect(new Set(staticDay1.emojis).size).toBe(3);
  });

  it("validates dates, keys, and empty entity keys cleanly", () => {
    expect(() => entityEmojiMask("   ")).toThrow(RangeError);
    expect(() => entityEmojiMask("alice", { dateUtc: "2027-02-30" })).toThrow(RangeError);
    expect(() => entityEmojiMask("alice", { dateUtc: "not-a-date" })).toThrow(RangeError);
    expect(() => entityEmojiMask("alice", { secretKey: "too-short" })).toThrow(RangeError);
    expect(decodeMaskKeyMaterial("0123456789abcdef0123456789abcdef")).toHaveLength(16);
    expect(decodeMaskKeyMaterial("sixteen-byte-key")).toHaveLength(16);
    expect(() => decodeMaskKeyMaterial("short")).toThrow(RangeError);
  });

  it("detects and replaces legacy REDACTED placeholders without touching normal lowercase prose", () => {
    expect(containsLiteralRedacted("Handled redacted errors cleanly")).toBe(false);
    expect(containsLiteralRedacted("Token [REDACTED] failed")).toBe(true);
    expect(containsLiteralRedacted("URL [REDACTED_URL] failed")).toBe(true);
    expect(containsLiteralRedacted("Header [redacted credential]")).toBe(true);
    expect(containsLiteralRedacted("Path <redacted>")).toBe(true);
    expect(containsLiteralRedacted("Legacy [redacted-api-key]")).toBe(true);
    expect(containsLiteralRedacted("Legacy [email]", { includeSharePlaceholders: true })).toBe(
      true,
    );

    const hits = findLiteralRedacted("Line 1 [REDACTED]\nLine 2 [redacted URL] <redacted>");
    expect(hits).toEqual([
      { line: 1, token: "[REDACTED]" },
      { line: 2, token: "[redacted URL]" },
      { line: 2, token: "<redacted>" },
    ]);

    const replaced = replaceLiteralRedacted(
      "Entity [REDACTED — Professor X] saw [REDACTED] and [redacted URL] and <redacted>",
      {
        secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
        dateUtc: "2027-01-04",
        scope: "error",
      },
    );
    expect(replaced).toContain("Entity 🍱🍇🐘 saw ");
    expect(containsLiteralRedacted(replaced)).toBe(false);
    expect(replaced).not.toMatch(/redacted/iu);

    const html = renderEntityEmojiMaskHtml(
      entityEmojiMask("Professor X", {
        secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
        dateUtc: "2027-01-04",
      }),
      { size: 24, includeStyle: true },
    );
    expect(html).toContain('class="entity-mask-stack"');
    expect(html).toContain("--mask-hue:352;--mask-size:24px");
    expect(html).toContain("🍱");
    expect(html).toContain("🍇");
    expect(html).toContain("🐘");
    expect(html).not.toMatch(/REDACTED/u);
    expect(html).not.toContain("Professor X");
  });

  it("uses a non-public CSPRNG fallback key for unkeyed calls and avoids false shared identity across legacy placeholders", () => {
    const firstUnkeyed = entityEmojiMask("alice@example.com", { dateUtc: "2027-01-02" });
    const secondUnkeyed = entityEmojiMask("alice@example.com", { dateUtc: "2027-01-02" });
    expect(firstUnkeyed).toEqual(secondUnkeyed);

    const withRetiredDefault = entityEmojiMask("alice@example.com", {
      secretKey: "tandem-code-entity-mask-key-v1",
      dateUtc: "2027-01-02",
    });
    expect(firstUnkeyed.stack).not.toBe(withRetiredDefault.stack);

    const openAiError = replaceLiteralRedacted("openai key=[REDACTED]", {
      secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      dateUtc: "2027-01-04",
      scope: "provider-error",
    });
    const githubError = replaceLiteralRedacted("github token=[REDACTED]", {
      secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      dateUtc: "2027-01-04",
      scope: "provider-error",
    });
    const openAiMask = openAiError.slice("openai key=".length);
    const githubMask = githubError.slice("github token=".length);
    expect(openAiMask).not.toBe(githubMask);

    // Same string stays deterministic across re-renders; multiple slots in one string stay distinct.
    expect(
      replaceLiteralRedacted("openai key=[REDACTED]", {
        secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
        dateUtc: "2027-01-04",
        scope: "provider-error",
      }),
    ).toBe(openAiError);

    const twoSlots = replaceLiteralRedacted("first=[REDACTED] second=[REDACTED]", {
      secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      dateUtc: "2027-01-04",
      scope: "provider-error",
    });
    const parts = twoSlots.split(" ");
    expect(parts[0]!.slice("first=".length)).not.toBe(parts[1]!.slice("second=".length));
  });

  it("upgrades only explicitly marked redacted stacks in escaped HTML while preserving literal user emojis", () => {
    const masked = entityEmojiMask("Professor X", {
      secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      dateUtc: "2027-01-04",
    });
    const marked = formatMarkedEntityEmojiMask(masked);
    const escaped = `Token ${marked} inside <code>${marked}</code> and Shipped 🚀🎉🔥`;
    const rendered = renderMarkedEntityMasksInEscapedHtml(escaped, { size: 20 });

    expect(rendered).toContain('class="entity-mask-stack"');
    expect(rendered).toContain(`--mask-hue:${masked.hue};--mask-size:20px`);
    expect(rendered).toContain('aria-label="Masked item"');
    expect(rendered).toContain('class="entity-mask-badge"');
    expect(rendered).toContain(`<code>${masked.stack}</code>`);
    expect(rendered).toContain("and Shipped 🚀🎉🔥");
    expect(rendered.match(/entity-mask-stack/gu)).toHaveLength(1);
    expect(stripEntityMaskMarkers(`Prefix ${marked} Shipped 🚀🎉🔥`)).toBe(
      `Prefix ${masked.stack} Shipped 🚀🎉🔥`,
    );
  });
});
