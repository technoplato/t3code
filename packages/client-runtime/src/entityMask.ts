import {
  containsLiteralRedacted,
  entityEmojiMask,
  replaceLiteralRedacted,
  type EntityEmojiMask,
  type EntityEmojiMaskOptions,
  type ReplaceLiteralRedactedOptions,
} from "@t3tools/shared/entityEmojiMask";

export interface EntityMaskToneColors {
  readonly background: string;
  readonly border: string;
  readonly tint: string;
}

export interface EntityMaskPresentation extends EntityEmojiMask {
  readonly light: EntityMaskToneColors;
  readonly dark: EntityMaskToneColors;
}

export type EntityMaskBadgeSize = "xs" | "sm" | "md";

export interface EntityMaskChipMetrics {
  readonly diameter: number;
  readonly fontSize: number;
  readonly overlap: number;
  readonly step: number;
  readonly radius: number;
  readonly stackWidth: number;
}

const MOBILE_CHIP_BASE = {
  xs: { diameter: 18, fontSize: 10.5, overlap: 6 },
  sm: { diameter: 22, fontSize: 13, overlap: 7 },
  md: { diameter: 26, fontSize: 15, overlap: 8 },
} as const;

/** Shared Dynamic Type geometry for overlapping 3-emoji stacks on `apps/mobile` and `apps/mobile-nitro`. */
export function resolveEntityMaskChipMetrics(
  size: EntityMaskBadgeSize,
  fontScale: number,
): EntityMaskChipMetrics {
  const clampedScale = Math.min(Math.max(Number.isFinite(fontScale) ? fontScale : 1, 0.9), 1.35);
  const spec = MOBILE_CHIP_BASE[size];
  const diameter = Math.round(spec.diameter * clampedScale);
  const fontSize = Math.round(spec.fontSize * clampedScale);
  const overlap = Math.round(spec.overlap * clampedScale);
  const step = diameter - overlap;
  return {
    diameter,
    fontSize,
    overlap,
    step,
    radius: Math.round(diameter / 2),
    stackWidth: diameter + step * 2,
  };
}

const FALLBACK_ENTITY_KEY = "masked-entity";
const CLIENT_MASK_SALT_STORAGE_KEY = "t3code:entity-mask-salt:v1";

let cachedClientMaskSalt: string | null = null;

function generateClientMaskSaltHex(): string {
  const bytes = new Uint8Array(32);
  const cryptoApi = (
    globalThis as {
      readonly crypto?: { readonly getRandomValues?: (buffer: Uint8Array) => Uint8Array };
    }
  ).crypto;
  if (!cryptoApi?.getRandomValues) {
    throw new Error("crypto.getRandomValues is required when masking without an explicit salt");
  }
  cryptoApi.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

interface MinimalKeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getLocalStorage(): MinimalKeyValueStorage | null {
  try {
    const storage = (globalThis as { readonly localStorage?: MinimalKeyValueStorage }).localStorage;
    return storage && typeof storage.getItem === "function" && typeof storage.setItem === "function"
      ? storage
      : null;
  } catch {
    return null;
  }
}

/**
 * Returns a per-install (localStorage-persisted when available) or per-session CSPRNG 256-bit
 * salt so unkeyed client UI masks cannot be brute-forced from screenshots against a public key.
 */
function resolveClientMaskSalt(): string {
  if (cachedClientMaskSalt !== null) {
    return cachedClientMaskSalt;
  }
  const storage = getLocalStorage();
  if (storage !== null) {
    try {
      const stored = storage.getItem(CLIENT_MASK_SALT_STORAGE_KEY)?.trim() ?? "";
      if (/^[0-9a-f]{32,}$/i.test(stored)) {
        cachedClientMaskSalt = stored;
        return stored;
      }
    } catch {
      // Fall through to ephemeral CSPRNG salt when storage access is blocked.
    }
  }
  const generated = generateClientMaskSaltHex();
  cachedClientMaskSalt = generated;
  if (storage !== null) {
    try {
      storage.setItem(CLIENT_MASK_SALT_STORAGE_KEY, generated);
    } catch {
      // Storage may be read-only or full; keep the session CSPRNG salt in memory.
    }
  }
  return generated;
}

function withClientDefaultSalt<T extends EntityEmojiMaskOptions>(options: T): T {
  const hasExplicitKey =
    options.secretKey !== undefined ||
    (options.salt !== undefined &&
      (typeof options.salt === "string" ? options.salt.length > 0 : options.salt.length > 0));
  if (hasExplicitKey) {
    return options;
  }
  return {
    ...options,
    salt: resolveClientMaskSalt(),
  };
}

/**
 * Shared non-rendering presentation model for the overlapping 3-emoji avatar stack across Web,
 * Desktop, `apps/mobile`, and `apps/mobile-nitro`.
 */
export function entityMaskPresentation(
  entityKey: string | null | undefined,
  options: EntityEmojiMaskOptions = {},
): EntityMaskPresentation {
  const normalized = entityKey?.trim() ?? "";
  const mask = entityEmojiMask(
    normalized.length > 0 ? normalized : FALLBACK_ENTITY_KEY,
    withClientDefaultSalt(options),
  );
  const { hue } = mask;
  return {
    ...mask,
    light: {
      background: `hsl(${hue}, 45%, 93%)`,
      border: `hsl(${hue}, 38%, 80%)`,
      tint: `hsl(${hue}, 48%, 34%)`,
    },
    dark: {
      background: `hsl(${hue}, 30%, 22%)`,
      border: `hsl(${hue}, 32%, 34%)`,
      tint: `hsl(${hue}, 55%, 78%)`,
    },
  };
}

/**
 * Replaces any literal `REDACTED` / `[redacted-*]` / `<redacted>` tokens in user-facing UI text
 * (error banners, update alerts, provenance strings) with deterministic 3-emoji stacks.
 * Fast-paths unchanged strings with zero allocations.
 */
export function maskDisplayText(text: string, options: ReplaceLiteralRedactedOptions = {}): string {
  if (text.length === 0 || !containsLiteralRedacted(text, options)) {
    return text;
  }
  return replaceLiteralRedacted(text, withClientDefaultSalt(options));
}
