/**
 * Deterministic, daily-rotating 3-emoji entity mask engine (`tandem-mask-palette-v1`).
 *
 * Pure TypeScript (zero `node:crypto` or host-specific imports) so Node servers,
 * Web/Desktop browsers, `apps/mobile` Hermes, and `apps/mobile-nitro` Hermes produce
 * bit-for-bit identical 3-emoji avatar stacks and accent hues matching `emoji_mask.py`.
 */

export const TANDEM_MASK_PALETTE_VERSION = "tandem-mask-palette-v1" as const;

/**
 * 256 single-codepoint, NFC, Emoji_Presentation=Yes, neutral, friendly emojis.
 * Exact order and membership of `tandem-mask-palette-v1`.
 */
export const TANDEM_MASK_PALETTE_V1 = [
  // Animals (66)
  "🦖",
  "🦕",
  "🐢",
  "🦎",
  "🐍",
  "🐸",
  "🐊",
  "🐋",
  "🐬",
  "🐟",
  "🐠",
  "🐡",
  "🦈",
  "🐙",
  "🦑",
  "🦐",
  "🦀",
  "🦞",
  "🐌",
  "🦋",
  "🐛",
  "🐝",
  "🐞",
  "🦗",
  "🦜",
  "🦚",
  "🦩",
  "🦢",
  "🦉",
  "🦅",
  "🦆",
  "🐧",
  "🐥",
  "🐓",
  "🦃",
  "🦇",
  "🐺",
  "🦊",
  "🦝",
  "🐱",
  "🐶",
  "🐻",
  "🦁",
  "🐯",
  "🐴",
  "🦄",
  "🦓",
  "🦌",
  "🐮",
  "🐷",
  "🐑",
  "🐐",
  "🐪",
  "🦒",
  "🐘",
  "🦏",
  "🦛",
  "🐭",
  "🐰",
  "🦔",
  "🐨",
  "🐼",
  "🦘",
  "🦡",
  "🦥",
  "🦦",
  // Nature, plants, weather, space (38)
  "🌵",
  "🌲",
  "🌳",
  "🌴",
  "🌱",
  "🌿",
  "🍀",
  "🍁",
  "🍃",
  "🍄",
  "🌾",
  "💐",
  "🌷",
  "🌹",
  "🌺",
  "🌸",
  "🌼",
  "🌻",
  "🌕",
  "🌙",
  "🌟",
  "💫",
  "🌈",
  "🌊",
  "💧",
  "🔥",
  "🌋",
  "🗻",
  "🌍",
  "🪐",
  "🌀",
  "🌌",
  "🐚",
  "🐾",
  "🌰",
  "🥜",
  "🎍",
  "🎐",
  // Food & drink (64)
  "🥚",
  "🍎",
  "🍐",
  "🍊",
  "🍋",
  "🍌",
  "🍉",
  "🍇",
  "🍓",
  "🍈",
  "🍒",
  "🥭",
  "🍍",
  "🥥",
  "🥝",
  "🍅",
  "🥑",
  "🥦",
  "🥬",
  "🥒",
  "🌽",
  "🥕",
  "🧄",
  "🧅",
  "🥔",
  "🍠",
  "🥐",
  "🥯",
  "🍞",
  "🥖",
  "🥨",
  "🧀",
  "🥞",
  "🧇",
  "🥓",
  "🍗",
  "🍔",
  "🍟",
  "🍕",
  "🌭",
  "🥪",
  "🌮",
  "🍝",
  "🧆",
  "🍿",
  "🍩",
  "🍪",
  "🎂",
  "🍫",
  "🧁",
  "🥧",
  "🍯",
  "🍵",
  "🧃",
  "🧊",
  "🧈",
  "🍜",
  "🍲",
  "🍣",
  "🍱",
  "🍭",
  "🍤",
  "🍙",
  "🍦",
  // Sports, games, music, craft, science, objects (56)
  "🏀",
  "🏈",
  "🎾",
  "🏐",
  "🏉",
  "🥏",
  "🎱",
  "🪀",
  "🏓",
  "🏸",
  "🏒",
  "🧮",
  "🏏",
  "🥅",
  "🪁",
  "🎣",
  "🥋",
  "🛹",
  "🛷",
  "🥌",
  "🎯",
  "🎳",
  "🎮",
  "🎲",
  "🧩",
  "🧸",
  "🎭",
  "🎨",
  "🧵",
  "🧶",
  "🎸",
  "🎹",
  "🎺",
  "🎻",
  "🥁",
  "🎷",
  "🪕",
  "🎤",
  "🎧",
  "📻",
  "🎬",
  "📷",
  "🔭",
  "🔬",
  "🧭",
  "💡",
  "🔦",
  "🏮",
  "📚",
  "📓",
  "📌",
  "📎",
  "📏",
  "🔑",
  "🧲",
  "🧰",
  // Travel, places, vehicles, treasures (32)
  "🚀",
  "🛸",
  "🚁",
  "🛶",
  "🚤",
  "🚢",
  "🚂",
  "🧳",
  "🪑",
  "🚌",
  "🚒",
  "🚕",
  "🚜",
  "🚲",
  "🛴",
  "🛵",
  "🏠",
  "🏰",
  "🗼",
  "🗽",
  "🎡",
  "🎢",
  "🎠",
  "💎",
  "👑",
  "🎈",
  "🎉",
  "🎏",
  "🏆",
  "🏅",
  "🔮",
  "🎁",
] as const;

export const TANDEM_MASK_PALETTE_SHA256 =
  "3e354609688d5d3f196248803ffd2fdc782d58bd770c1b600eb8052e55451b7b" as const;

/** Public, non-secret key for cross-language parity test vectors only. */
export const TANDEM_MASK_PUBLIC_VECTOR_KEY = "tandem-records-test-vector-key-v1" as const;

/** Lazily-initialized per-process CSPRNG fallback key when callers omit an explicit key or salt. */
let ephemeralMaskKeyBytes: Uint8Array | null = null;

function generateRandomMaskKeyBytes(): Uint8Array {
  const bytes = new Uint8Array(32);
  const cryptoApi = (
    globalThis as {
      readonly crypto?: { readonly getRandomValues?: (buffer: Uint8Array) => Uint8Array };
    }
  ).crypto;
  if (!cryptoApi?.getRandomValues) {
    throw new Error("crypto.getRandomValues is required when masking without an explicit key");
  }
  cryptoApi.getRandomValues(bytes);
  return bytes;
}

function getEphemeralMaskKeyBytes(): Uint8Array {
  if (ephemeralMaskKeyBytes === null) {
    ephemeralMaskKeyBytes = generateRandomMaskKeyBytes();
  }
  return ephemeralMaskKeyBytes;
}

const ISO_DAY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const HEX_KEY_REGEX = /^[0-9a-fA-F]{32,}$/;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Pure-TS UTF-8 encoder (surrogate-pair safe across Node, browsers, and Hermes). */
export function encodeUtf8(value: string): Uint8Array {
  const bytes: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const codePoint = value.codePointAt(index);
    if (codePoint === undefined) continue;
    if (codePoint > 0xffff) {
      index += 1;
    }
    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >>> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >>> 12),
        0x80 | ((codePoint >>> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >>> 18),
        0x80 | ((codePoint >>> 12) & 0x3f),
        0x80 | ((codePoint >>> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

/** Pure-TS FIPS 180-4 SHA-256 returning 32 raw bytes. */
export function sha256Bytes(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8;
  const paddedLength = (((data.length + 9 + 63) / 64) | 0) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(data);
  padded[data.length] = 0x80;

  const view = new DataView(padded.buffer);
  const hiBits = Math.floor(bitLen / 0x100000000);
  const loBits = bitLen >>> 0;
  view.setUint32(paddedLength - 8, hiBits, false);
  view.setUint32(paddedLength - 4, loBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15]!;
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const w2 = w[i - 2]!;
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

/** Pure-TS RFC-2104 HMAC-SHA256 returning 32 raw bytes. */
export function hmacSha256Bytes(key: Uint8Array, message: Uint8Array): Uint8Array {
  const blockSize = 64;
  const normalizedKey = key.length > blockSize ? sha256Bytes(key) : key;
  const keyBlock = new Uint8Array(blockSize);
  keyBlock.set(normalizedKey);

  const innerInput = new Uint8Array(blockSize + message.length);
  const outerInput = new Uint8Array(blockSize + 32);
  for (let i = 0; i < blockSize; i += 1) {
    const k = keyBlock[i]!;
    innerInput[i] = k ^ 0x36;
    outerInput[i] = k ^ 0x5c;
  }
  innerInput.set(message, blockSize);
  outerInput.set(sha256Bytes(innerInput), blockSize);
  return sha256Bytes(outerInput);
}

export function bytesToLowerHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * Decodes key file material matching `emoji_mask.py._decode_key_material`:
 * even-length hex (>=32 hex chars) decodes to raw bytes; otherwise UTF-8 (>=16 bytes).
 */
export function decodeMaskKeyMaterial(text: string): Uint8Array {
  const cleaned = text.trim();
  if (HEX_KEY_REGEX.test(cleaned) && cleaned.length % 2 === 0) {
    const out = new Uint8Array(cleaned.length / 2);
    for (let i = 0; i < out.length; i += 1) {
      out[i] = Number.parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }
  const raw = encodeUtf8(cleaned);
  if (raw.length < 16) {
    throw new RangeError("secret key material must decode to at least 16 bytes");
  }
  return raw;
}

/**
 * Normalizes an entity identifier deterministically before HMAC hashing:
 * Unicode NFC, strip leading/trailing whitespace, collapse internal whitespace to single spaces,
 * and lowercase (exact parity with `emoji_mask.py.canonicalize_entity_id`).
 */
export function canonicalizeEntityKey(entityKey: string): string {
  const normalized = entityKey.normalize("NFC");
  const collapsed = normalized.trim().replace(/\s+/gu, " ").toLowerCase();
  if (collapsed.length === 0) {
    throw new RangeError("entityKey must be non-empty");
  }
  return collapsed;
}

function utcDateFromEpochMs(epochMs: number): string {
  const days = Math.floor(epochMs / 86_400_000);
  const z = days + 719_468;
  const era = Math.floor((z >= 0 ? z : z - 146_096) / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  const year = y + (month <= 2 ? 1 : 0);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Formats an epoch ms timestamp or `Date` as a UTC `YYYY-MM-DD` calendar date string. */
export function formatUtcDateString(now?: number | Date): string {
  // oxlint-disable-next-line effecttsgo/global-date -- Standalone pure utility defaults daily rotation to wall-clock UTC day.
  const epochMs = now === undefined ? Date.now() : typeof now === "number" ? now : now.getTime();
  if (!Number.isFinite(epochMs)) {
    throw new RangeError("Invalid timestamp for UTC date formatting");
  }
  return utcDateFromEpochMs(epochMs);
}

/** Validates a calendar-legal `YYYY-MM-DD` date string (rejects e.g. `2027-02-30`). */
export function validateUtcDateString(dateUtc: string): string {
  const match = ISO_DAY_REGEX.exec(dateUtc);
  if (!match) {
    throw new RangeError(`dateUtc must be YYYY-MM-DD, got ${JSON.stringify(dateUtc)}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const maxDay =
    month === 2
      ? isLeap
        ? 29
        : 28
      : month === 4 || month === 6 || month === 9 || month === 11
        ? 30
        : 31;
  if (month < 1 || month > 12 || day < 1 || day > maxDay) {
    throw new RangeError(`dateUtc is not a valid calendar date: ${JSON.stringify(dateUtc)}`);
  }
  return dateUtc;
}

function readUint64BigEndianMod(bytes: Uint8Array, offset: number, modulus: number): number {
  let remainder = 0;
  for (let i = 0; i < 8; i += 1) {
    remainder = (remainder * 256 + bytes[offset + i]!) % modulus;
  }
  return remainder;
}

function resolveKeyBytes(options: EntityEmojiMaskOptions): Uint8Array {
  if (options.secretKey !== undefined) {
    const raw =
      typeof options.secretKey === "string" ? encodeUtf8(options.secretKey) : options.secretKey;
    if (raw.length < 16) {
      throw new RangeError("secretKey must be at least 16 bytes");
    }
    return raw;
  }
  if (options.salt !== undefined) {
    const raw = typeof options.salt === "string" ? encodeUtf8(options.salt) : options.salt;
    if (raw.length === 0) {
      return getEphemeralMaskKeyBytes();
    }
    if (raw.length >= 16) {
      return raw;
    }
    const prefix = encodeUtf8("tandem-mask-salt-v1:");
    const combined = new Uint8Array(prefix.length + raw.length);
    combined.set(prefix);
    combined.set(raw, prefix.length);
    return sha256Bytes(combined);
  }
  return getEphemeralMaskKeyBytes();
}

export interface EntityEmojiMaskOptions {
  /**
   * Secret key bytes or UTF-8 string matching `emoji_mask.py`'s `secret_key` (must be >= 16 bytes).
   * Takes precedence over `salt`.
   */
  readonly secretKey?: string | Uint8Array | undefined;
  /**
   * Optional domain/share salt (UTF-8 string or bytes). Values >= 16 bytes are used verbatim as
   * the HMAC key (exact parity with `secretKey`); shorter non-empty salts are domain-hashed via SHA-256.
   */
  readonly salt?: string | Uint8Array | undefined;
  /**
   * Enable daily UTC rotation (defaults to `true`).
   * When `false`, `dateUtc` is `null` and masks stay constant across calendar days.
   */
  readonly rotateDaily?: boolean | undefined;
  /** Explicit UTC `YYYY-MM-DD` day override (only used when `rotateDaily !== false`). */
  readonly dateUtc?: string | undefined;
  /** Clock timestamp (ms or Date) used to derive the UTC day when `dateUtc` is omitted. */
  readonly now?: number | Date | undefined;
}

export interface EntityEmojiMask {
  readonly emojis: readonly [string, string, string];
  readonly stack: string;
  readonly hue: number;
  readonly paletteVersion: typeof TANDEM_MASK_PALETTE_VERSION;
  readonly dateUtc: string | null;
}

/**
 * Deterministically masks an entity identifier into 3 distinct emojis without replacement plus
 * a deterministic accent hue (`0..359`), matching `emoji_mask.py` bit-for-bit.
 */
export function entityEmojiMask(
  entityKey: string,
  options: EntityEmojiMaskOptions = {},
): EntityEmojiMask {
  const canonical = canonicalizeEntityKey(entityKey);
  const rotateDaily = options.rotateDaily !== false;
  const dateUtc = rotateDaily
    ? options.dateUtc !== undefined
      ? validateUtcDateString(options.dateUtc)
      : formatUtcDateString(options.now)
    : null;
  const keyBytes = resolveKeyBytes(options);
  const prefix = dateUtc ?? "static";
  const messageBytes = encodeUtf8(`${prefix}:${canonical}`);
  const digest = hmacSha256Bytes(keyBytes, messageBytes);

  const paletteSize = TANDEM_MASK_PALETTE_V1.length;
  const i0 = readUint64BigEndianMod(digest, 0, paletteSize);
  const r1 = readUint64BigEndianMod(digest, 8, paletteSize - 1);
  const i1 = r1 + (r1 >= i0 ? 1 : 0);
  const r2 = readUint64BigEndianMod(digest, 16, paletteSize - 2);
  const lo = i0 < i1 ? i0 : i1;
  const hi = i0 < i1 ? i1 : i0;
  let i2 = r2;
  if (i2 >= lo) i2 += 1;
  if (i2 >= hi) i2 += 1;
  const hue = readUint64BigEndianMod(digest, 24, 360);

  const e0 = TANDEM_MASK_PALETTE_V1[i0]!;
  const e1 = TANDEM_MASK_PALETTE_V1[i1]!;
  const e2 = TANDEM_MASK_PALETTE_V1[i2]!;

  return {
    emojis: [e0, e1, e2] as const,
    stack: `${e0}${e1}${e2}`,
    hue,
    paletteVersion: TANDEM_MASK_PALETTE_VERSION,
    dateUtc,
  };
}

// oxlint-disable-next-line t3code/no-em-dash-copy -- Matches incoming legacy placeholder delimiters; emits zero em dashes.
const REDACTED_BRACKET_TOKEN_SOURCE = String.raw`\[REDACTED(?:[\s_\u2014\u2013:-][^\]]+)?\]`;

/** Matches literal redacted placeholders (`[REDACTED]`, `[redacted-*]`, `<redacted>`) without matching lowercase prose. */
const LITERAL_REDACTED_TOKEN_SOURCE =
  REDACTED_BRACKET_TOKEN_SOURCE +
  String.raw`|\[redacted(?:[\s_-][A-Za-z0-9 _-]+)?\]` +
  String.raw`|<redacted>|<REDACTED>` +
  String.raw`|\bREDACTED\b`;

const SHARE_LEGACY_PLACEHOLDER_SOURCE = `${LITERAL_REDACTED_TOKEN_SOURCE}|\\[device-udid\\]|\\[tailnet-ip\\]|\\[email\\]`;

const LITERAL_REDACTED_DETECT_RE = new RegExp(LITERAL_REDACTED_TOKEN_SOURCE, "u");
const SHARE_LEGACY_DETECT_RE = new RegExp(SHARE_LEGACY_PLACEHOLDER_SOURCE, "u");
const REDACTED_HINT_RE = /^\[REDACTED\s*[\u2014\u2013:-]\s*([^\]]+)\]$/u;

export function containsLiteralRedacted(
  text: string,
  options: { readonly includeSharePlaceholders?: boolean | undefined } = {},
): boolean {
  const regex = options.includeSharePlaceholders
    ? SHARE_LEGACY_DETECT_RE
    : LITERAL_REDACTED_DETECT_RE;
  return regex.test(text);
}

export function findLiteralRedacted(
  text: string,
  options: { readonly includeSharePlaceholders?: boolean | undefined } = {},
): ReadonlyArray<{ readonly line: number; readonly token: string }> {
  const source = options.includeSharePlaceholders
    ? SHARE_LEGACY_PLACEHOLDER_SOURCE
    : LITERAL_REDACTED_TOKEN_SOURCE;
  const hits: Array<{ readonly line: number; readonly token: string }> = [];
  const lines = text.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const matcher = new RegExp(source, "gu");
    for (const match of lines[index]!.matchAll(matcher)) {
      hits.push({ line: index + 1, token: match[0] });
    }
  }
  return hits;
}

export interface ReplaceLiteralRedactedOptions extends EntityEmojiMaskOptions {
  /** Scope namespace for unnamed placeholder slots (defaults to `"display"`). */
  readonly scope?: string | undefined;
  /** Also replace legacy shared-thread `[device-udid]`, `[tailnet-ip]`, and `[email]` placeholders. */
  readonly includeSharePlaceholders?: boolean | undefined;
  /** Render each masked placeholder as an overlapping HTML avatar stack instead of compact emoji text. */
  readonly asHtml?: boolean | undefined;
  /**
   * Wrap each masked placeholder in an explicit internal marker (`\uE010<stack>:<hue>\uE011`) so
   * HTML viewers upgrade only genuinely redacted masks into `.entity-mask-stack` badges without
   * altering literal user emojis.
   */
  readonly markRedacted?: boolean | undefined;
  /** Avatar chip diameter in px when `asHtml: true` (12..96, default 24). */
  readonly size?: number | undefined;
}

/** Internal Private Use Area delimiters marking genuinely redacted 3-emoji stacks + accent hue. */
export const ENTITY_MASK_MARKER_PREFIX = "\uE010";
export const ENTITY_MASK_MARKER_SUFFIX = "\uE011";

const MARKED_ENTITY_MASK_RE = /\uE010([^\uE010\uE011:]+):(\d{1,3})\uE011/gu;

/** Encodes a genuinely redacted `EntityEmojiMask` with its exact accent hue for downstream HTML viewers. */
export function formatMarkedEntityEmojiMask(mask: EntityEmojiMask): string {
  return `${ENTITY_MASK_MARKER_PREFIX}${mask.stack}:${mask.hue}${ENTITY_MASK_MARKER_SUFFIX}`;
}

/**
 * Replaces literal `REDACTED` / `[redacted-*]` / `<redacted>` display tokens with deterministic
 * 3-emoji stacks so literal `"REDACTED"` never appears in UI or shared HTML/Markdown.
 */
export function replaceLiteralRedacted(
  text: string,
  options: ReplaceLiteralRedactedOptions = {},
): string {
  if (text.length === 0 || !containsLiteralRedacted(text, options)) {
    return text;
  }
  const source = options.includeSharePlaceholders
    ? SHARE_LEGACY_PLACEHOLDER_SOURCE
    : LITERAL_REDACTED_TOKEN_SOURCE;
  const matcher = new RegExp(source, "gu");
  const scope = options.scope?.trim() || "display";
  const textContextHash = bytesToLowerHex(sha256Bytes(encodeUtf8(text))).slice(0, 16);
  let counter = 0;

  return text.replace(matcher, (token, offset: number) => {
    counter += 1;
    const hintMatch = REDACTED_HINT_RE.exec(token);
    const entityKey =
      hintMatch?.[1] && hintMatch[1].trim().length > 0
        ? hintMatch[1].trim()
        : `${scope}:${textContextHash}:${token}:${offset}:${counter}`;
    const mask = entityEmojiMask(entityKey, options);
    if (options.asHtml) {
      return renderEntityEmojiMaskHtml(mask, { size: options.size });
    }
    return options.markRedacted ? formatMarkedEntityEmojiMask(mask) : mask.stack;
  });
}

/** Reusable Light/Dark CSS for overlapping 3-emoji avatar stacks in standalone HTML viewers. */
export const ENTITY_EMOJI_MASK_CSS =
  ".entity-mask-stack{" +
  "display:inline-flex;align-items:center;vertical-align:middle;" +
  "line-height:1;user-select:none}" +
  ".entity-mask-badge{" +
  "display:inline-flex;align-items:center;justify-content:center;" +
  "width:var(--mask-size,24px);height:var(--mask-size,24px);" +
  "font-size:calc(var(--mask-size,24px)*0.62);border-radius:9999px;" +
  "background:hsl(var(--mask-hue,210),45%,93%);" +
  "border:2px solid var(--surface,#ffffff);" +
  "box-shadow:0 1px 2px rgba(0,0,0,0.08);position:relative}" +
  ".entity-mask-badge:nth-child(1){z-index:3}" +
  ".entity-mask-badge:nth-child(2){z-index:2;margin-left:-0.38em}" +
  ".entity-mask-badge:nth-child(3){z-index:1;margin-left:-0.38em}" +
  "@media (prefers-color-scheme:dark){" +
  ".entity-mask-badge{" +
  "background:hsl(var(--mask-hue,210),30%,22%);" +
  "border-color:var(--surface,#1e1c19)}}";

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Renders an overlapping 3-emoji avatar stack HTML snippet matching `emoji_mask.py.EmojiMask.to_html`. */
export function renderEntityEmojiMaskHtml(
  mask: EntityEmojiMask,
  options: {
    readonly size?: number | undefined;
    readonly includeStyle?: boolean | undefined;
    readonly ariaLabel?: string | undefined;
  } = {},
): string {
  const size = options.size ?? 24;
  if (!Number.isInteger(size) || size < 12 || size > 96) {
    throw new RangeError(`size must be an integer between 12 and 96 px, got ${size}`);
  }
  const ariaLabel = options.ariaLabel ?? "Masked entity";
  const badges = mask.emojis
    .map((emoji) => `<span class="entity-mask-badge" aria-hidden="true">${emoji}</span>`)
    .join("");
  const stack =
    `<span class="entity-mask-stack" role="img" ` +
    `aria-label="${escapeHtmlAttr(ariaLabel)}" ` +
    `style="--mask-hue:${mask.hue};--mask-size:${size}px">` +
    `${badges}</span>`;
  return options.includeStyle ? `<style>${ENTITY_EMOJI_MASK_CSS}</style>${stack}` : stack;
}

let paletteIndexMap: ReadonlyMap<string, number> | null = null;

function getPaletteIndexMap(): ReadonlyMap<string, number> {
  if (paletteIndexMap === null) {
    const map = new Map<string, number>();
    for (let index = 0; index < TANDEM_MASK_PALETTE_V1.length; index += 1) {
      map.set(TANDEM_MASK_PALETTE_V1[index]!, index);
    }
    paletteIndexMap = map;
  }
  return paletteIndexMap;
}

function parseValidatedMarkedMask(
  stackText: string,
  hueText: string,
  indexMap: ReadonlyMap<string, number>,
): EntityEmojiMask | null {
  const hue = Number(hueText);
  if (!Number.isInteger(hue) || hue < 0 || hue > 359) return null;
  const chars = Array.from(stackText);
  if (chars.length !== 3) return null;
  const e0 = chars[0]!;
  const e1 = chars[1]!;
  const e2 = chars[2]!;
  const i0 = indexMap.get(e0);
  const i1 = indexMap.get(e1);
  const i2 = indexMap.get(e2);
  if (i0 === undefined || i1 === undefined || i2 === undefined) return null;
  if (i0 === i1 || i0 === i2 || i1 === i2) return null;
  return {
    emojis: [e0, e1, e2] as const,
    stack: `${e0}${e1}${e2}`,
    hue,
    paletteVersion: TANDEM_MASK_PALETTE_VERSION,
    dateUtc: null,
  };
}

/** Strips internal redaction markers back to compact 3-emoji stacks for meta tags, SVG art, and plain text. */
export function stripEntityMaskMarkers(text: string): string {
  if (!text.includes(ENTITY_MASK_MARKER_PREFIX)) return text;
  const indexMap = getPaletteIndexMap();
  return text.replace(MARKED_ENTITY_MASK_RE, (full, stackText: string, hueText: string) => {
    const parsed = parseValidatedMarkedMask(stackText, hueText, indexMap);
    return parsed ? parsed.stack : full;
  });
}

/**
 * Upgrades only explicitly marked redacted stacks (`\uE010<e0><e1><e2>:<hue>\uE011`) inside
 * already-escaped HTML into overlapping `.entity-mask-stack` badges (stripping markers to plain
 * emoji stacks inside `<code>`/`<pre>` and leaving ordinary user emojis untouched).
 */
export function renderMarkedEntityMasksInEscapedHtml(
  escapedHtml: string,
  options: {
    readonly size?: number | undefined;
    readonly ariaLabel?: string | undefined;
  } = {},
): string {
  if (escapedHtml.length === 0 || !escapedHtml.includes(ENTITY_MASK_MARKER_PREFIX)) {
    return escapedHtml;
  }
  const indexMap = getPaletteIndexMap();
  const segments = escapedHtml.split(/(<[^>]+>)/g);
  let codeDepth = 0;

  return segments
    .map((segment) => {
      if (segment.length === 0) return segment;
      if (segment.startsWith("<")) {
        if (/^<(?:code|pre)\b/i.test(segment)) {
          codeDepth += 1;
        } else if (/^<\/(?:code|pre)\b/i.test(segment)) {
          codeDepth = Math.max(0, codeDepth - 1);
        }
        return segment;
      }
      if (!segment.includes(ENTITY_MASK_MARKER_PREFIX)) return segment;
      return segment.replace(MARKED_ENTITY_MASK_RE, (full, stackText: string, hueText: string) => {
        const parsed = parseValidatedMarkedMask(stackText, hueText, indexMap);
        if (!parsed) return full;
        if (codeDepth > 0) return parsed.stack;
        return renderEntityEmojiMaskHtml(parsed, {
          size: options.size,
          ariaLabel: options.ariaLabel ?? "Masked item",
        });
      });
    })
    .join("");
}
