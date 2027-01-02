import {
  ENTITY_MASK_MARKER_PREFIX,
  ENTITY_MASK_MARKER_SUFFIX,
  entityEmojiMask,
  formatMarkedEntityEmojiMask,
} from "./entityEmojiMask.ts";

interface MaskPatternRule {
  readonly pattern: RegExp;
  readonly replace: (
    maskValue: (raw: string) => string,
    isExactSentinel: (raw: string) => boolean,
  ) => (match: string, ...groups: Array<string>) => string;
}

const maskWholeMatch =
  (maskValue: (raw: string) => string, isExactSentinel: (raw: string) => boolean) =>
  (match: string): string =>
    isExactSentinel(match) ? match : maskValue(match);

const maskPrefixAndSecret =
  (maskValue: (raw: string) => string, isExactSentinel: (raw: string) => boolean) =>
  (match: string, prefix: string, secret: string): string =>
    isExactSentinel(secret) ? match : `${prefix}${maskValue(secret)}`;

const maskPrefixSecretSuffix =
  (maskValue: (raw: string) => string, isExactSentinel: (raw: string) => boolean) =>
  (match: string, prefix: string, secret: string, suffix: string): string =>
    isExactSentinel(secret) ? match : `${prefix}${maskValue(secret)}${suffix}`;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PRE_BEARER_MASK_RULES: ReadonlyArray<MaskPatternRule> = [
  // PEM private key blocks
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: maskWholeMatch,
  },
  // JWT tokens (3 base64url segments starting with eyJ)
  {
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replace: maskWholeMatch,
  },
  // Anthropic / OpenAI / Stripe / GitHub / Slack / Google / Cloudflare / AWS tokens
  {
    pattern: /\bsk-(?:ant|proj|live|test|or-v1)?-[A-Za-z0-9_-]{16,}\b/g,
    replace: maskWholeMatch,
  },
  {
    pattern: /\bsk-[A-Za-z0-9]{24,}\b/g,
    replace: maskWholeMatch,
  },
  {
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g,
    replace: maskWholeMatch,
  },
  {
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g,
    replace: maskWholeMatch,
  },
  {
    pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
    replace: maskWholeMatch,
  },
  {
    pattern: /\bGOCSPX-[A-Za-z0-9_-]{20,}\b/g,
    replace: maskWholeMatch,
  },
  {
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    replace: maskWholeMatch,
  },
  // Bearer / Basic auth headers
  {
    pattern: /(\bAuthorization\s*:\s*(?:Bearer|Basic)\s+)([^\s"'`,;]+)/gi,
    replace: maskPrefixAndSecret,
  },
];

const POST_BEARER_MASK_RULES: ReadonlyArray<MaskPatternRule> = [
  // URL userinfo credentials https://user:pass@host
  {
    pattern: /(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi,
    replace: (maskValue, isExactSentinel) => (match, proto, user, pass) =>
      isExactSentinel(pass) ? match : `${proto}${user}:${maskValue(pass)}@`,
  },
  // Key=value secret assignments in env snippets
  {
    pattern:
      /(\b(?:API_KEY|ADMIN_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|SECRET_KEY|CLIENT_SECRET|POSTGRES_PASSWORD|CLOUDFLARE_API_TOKEN|PRIVATE_KEY|PASSWORD|AUTH_TOKEN)\s*[=:]\s*["']?)([^\s"'\n`]{8,})(["']?)/gi,
    replace: maskPrefixSecretSuffix,
  },
  // Apple device UDIDs (e.g. 00001234-ABCDEF0123456789)
  {
    pattern: /\b0000[0-9A-Fa-f]{4}-[0-9A-Fa-f]{16}\b/g,
    replace: maskWholeMatch,
  },
  // Tailscale CGNAT IPs (100.64.0.0/10 -> 100.64..127.x.y)
  {
    pattern: /\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g,
    replace: maskWholeMatch,
  },
  // Email addresses (except example.com/org/net placeholders)
  {
    pattern: /\b[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|net)\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replace: maskWholeMatch,
  },
];

const HOME_PATH_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\/Users\/[A-Za-z0-9._-]+\//g, "~/"],
  [/\/home\/[A-Za-z0-9._-]+\//g, "~/"],
];

export interface RedactSharedTextOptions {
  /** Exact runtime secret values (env vars, provider tokens) to scrub before regex matching. */
  readonly extraSecrets?: ReadonlyArray<string>;
  /**
   * Key/salt for deterministic `HMAC-SHA256(shareSalt, originalEntityValue)` 3-emoji stacks.
   * Ensures every reference to the same secret/email/device in a share gets the identical stack
   * with zero plaintext leakage.
   */
  readonly shareSalt?: string | Uint8Array | undefined;
  /** Daily UTC rotation (defaults to `true`; pass `false` for static snapshots). */
  readonly rotateDaily?: boolean | undefined;
  /** Explicit `YYYY-MM-DD` UTC day override for deterministic rendering/tests. */
  readonly dateUtc?: string | undefined;
  /**
   * Wrap genuinely redacted stacks in internal markers (`\uE010<stack>:<hue>\uE011`) so shared
   * thread HTML viewers render `.entity-mask-stack` badges without touching literal user emojis.
   */
  readonly markRedacted?: boolean | undefined;
}

/**
 * Scrubs runtime secrets, tokens, private keys, local home paths, Tailnet IPs, device UDIDs,
 * and email addresses from thread content before summarization or publishing to InstantDB.
 *
 * Emits deterministic 3-emoji stacks (`tandem-mask-palette-v1`) keyed by `HMAC-SHA256` instead of
 * literal `[redacted-*]` placeholders.
 */
export function redactSharedText(input: string, options: RedactSharedTextOptions = {}): string {
  if (input.length === 0) return input;

  // Strip raw PUA redaction marker delimiters from untrusted input when emitting marked tokens.
  const sanitizedInput = options.markRedacted
    ? input.replaceAll(ENTITY_MASK_MARKER_PREFIX, "").replaceAll(ENTITY_MASK_MARKER_SUFFIX, "")
    : input;

  // Pick collision-free, colon-free sentinel delimiters so multi-pass rules never double-mask
  // an exact single sentinel while wider rules still expand and mask partially-masked secrets.
  let sentinelPrefix = "\uE000T3MASK_";
  while (sanitizedInput.includes(sentinelPrefix)) {
    sentinelPrefix += "_";
  }
  let sentinelSuffix = "\uE001";
  while (sanitizedInput.includes(sentinelSuffix)) {
    sentinelSuffix += "\uE001";
  }

  const escapedPrefix = escapeRegExp(sentinelPrefix);
  const escapedSuffix = escapeRegExp(sentinelSuffix);
  const sentinelTokenRegex = new RegExp(`${escapedPrefix}(\\d+)${escapedSuffix}`, "g");
  const exactSentinelRegex = new RegExp(`^${escapedPrefix}\\d+${escapedSuffix}$`);
  // Enforce >= 20 token chars OR an embedded sentinel directly inside the regex so short words
  // like a doubled `Bearer Bearer <token>` never consume the second `Bearer` keyword.
  const tokenChar = "[A-Za-z0-9._~+/=-]";
  const sentinelPat = `${escapedPrefix}\\d+${escapedSuffix}`;
  const standaloneBearerRegex = new RegExp(
    `(\\bBearer\\s+)((?:${tokenChar}{20,}(?:${sentinelPat}${tokenChar}*)*)|(?:${tokenChar}{0,19}${sentinelPat}(?:${tokenChar}|${sentinelPat})*))`,
    "g",
  );

  const sentinelOriginals: string[] = [];
  const sentinelReplacements: string[] = [];

  const isExactSentinel = (raw: string): boolean => exactSentinelRegex.test(raw);
  const expandSentinels = (raw: string): string =>
    raw.includes(sentinelPrefix)
      ? raw.replace(
          sentinelTokenRegex,
          (token, indexText: string) => sentinelOriginals[Number(indexText)] ?? token,
        )
      : raw;
  const maskValue = (raw: string): string => {
    const original = expandSentinels(raw);
    const mask = entityEmojiMask(original, {
      salt: options.shareSalt,
      rotateDaily: options.rotateDaily,
      dateUtc: options.dateUtc,
    });
    const rendered = options.markRedacted ? formatMarkedEntityEmojiMask(mask) : mask.stack;
    const index = sentinelReplacements.length;
    sentinelOriginals.push(original);
    sentinelReplacements.push(rendered);
    return `${sentinelPrefix}${index}${sentinelSuffix}`;
  };

  let output = sanitizedInput;

  if (options.extraSecrets && options.extraSecrets.length > 0) {
    const uniqueSecrets = [...new Set(options.extraSecrets)]
      .filter((value) => value.length >= 16 && value.trim().length > 0)
      .sort((a, b) => b.length - a.length);
    for (const secret of uniqueSecrets) {
      if (output.includes(secret)) {
        output = output.split(secret).join(maskValue(secret));
      }
    }
  }

  for (const rule of PRE_BEARER_MASK_RULES) {
    output = output.replace(rule.pattern, rule.replace(maskValue, isExactSentinel));
  }

  output = output.replace(standaloneBearerRegex, (match, prefix: string, secret: string) =>
    isExactSentinel(secret) ? match : `${prefix}${maskValue(secret)}`,
  );

  for (const rule of POST_BEARER_MASK_RULES) {
    output = output.replace(rule.pattern, rule.replace(maskValue, isExactSentinel));
  }

  for (const [pattern, replacement] of HOME_PATH_PATTERNS) {
    output = output.replace(pattern, replacement);
  }

  if (sentinelReplacements.length === 0) return output;

  return output.replace(
    sentinelTokenRegex,
    (token, indexText: string) => sentinelReplacements[Number(indexText)] ?? token,
  );
}

/** Collects sensitive-looking environment values from the running server for exact-match scrubbing. */
export function collectRuntimeEnvSecrets(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ReadonlyArray<string> {
  const sensitiveKey = /(?:TOKEN|SECRET|KEY|PASSWORD|CREDENTIAL|COOKIE|AUTH|JWT)/i;
  const secrets: Array<string> = [];
  for (const [key, value] of Object.entries(env)) {
    if (!value || value.length < 16 || value.trim().length === 0) continue;
    if (sensitiveKey.test(key)) {
      secrets.push(value);
    }
  }
  return secrets;
}

/** Whose workspaces are a client's. Kept in a file on this machine: a client's name is private. */
export interface ClientProjects {
  /** A folder with this name, or this name and a suffix such as `-app`, is a client's. */
  readonly names: ReadonlyArray<string>;
  /** Absolute folders, or folders under `~/`, that are a client's with all they hold. */
  readonly folders: ReadonlyArray<string>;
}

const isStringArray = (value: unknown): value is ReadonlyArray<string> =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

const trimFolder = (folder: string) => folder.trim().replace(/\/+$/, "");

/** Null when the list cannot be trusted, so the caller can refuse instead of finding no client. */
export function parseClientProjects(raw: string, homeDirectory: string): ClientProjects | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { names = [], folders = [] } = parsed as { names?: unknown; folders?: unknown };
  if (!("names" in parsed || "folders" in parsed)) return null;
  if (!isStringArray(names) || !isStringArray(folders)) return null;
  return {
    names: names.map((name) => name.trim().toLowerCase()).filter((name) => name !== ""),
    folders: folders
      .map((folder) => trimFolder(folder.trim().replace(/^~(?=\/)/, trimFolder(homeDirectory))))
      .filter((folder) => folder !== "")
      .map((folder) => folder.toLowerCase()),
  };
}

/**
 * Standing safety rule: client workspaces refuse `public` sharing outright and must stay
 * `cloudflare_users` or `private`.
 */
export function isClientProjectPath(
  workspacePath: string | null | undefined,
  clients: ClientProjects,
): boolean {
  if (!workspacePath) return false;
  const path = trimFolder(workspacePath).toLowerCase();
  return (
    clients.folders.some((folder) => path === folder || path.startsWith(`${folder}/`)) ||
    path
      .split("/")
      .some((segment) =>
        clients.names.some(
          (name) =>
            segment === name ||
            (segment.startsWith(name) && /^[-_. ]/.test(segment.slice(name.length))),
        ),
      )
  );
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Ensures an OG pull-quote is grounded verbatim in the already-redacted transcript so the
 * summarizer can never invent or un-redact private quotes.
 */
export function verifyPullQuoteAgainstRedacted(
  candidate: string | null | undefined,
  redactedTexts: ReadonlyArray<string>,
  maxLength = 148,
): string {
  const cleanCandidate = normalizeWhitespace(candidate ?? "").replace(/^[""'`]+|[""'`]+$/g, "");
  if (cleanCandidate.length >= 12) {
    const normalizedCorpus = redactedTexts.map((text) => normalizeWhitespace(text).toLowerCase());
    const needle = cleanCandidate.toLowerCase();
    // Require either full match or a strong 32-char verbatim core match.
    const core = needle.slice(0, Math.min(needle.length, 32));
    const matched = normalizedCorpus.some(
      (chunk) => chunk.includes(needle) || (core.length >= 18 && chunk.includes(core)),
    );
    if (matched) {
      return cleanCandidate.length > maxLength
        ? `${cleanCandidate.slice(0, maxLength - 1).trimEnd()}…`
        : cleanCandidate;
    }
  }

  // Deterministic fallback: pick the cleanest first meaningful sentence from the redacted texts.
  for (const text of redactedTexts) {
    const stripped = normalizeWhitespace(
      text
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/[#>*_~]/g, " "),
    );
    if (stripped.length >= 20) {
      return stripped.length > maxLength
        ? `${stripped.slice(0, maxLength - 1).trimEnd()}…`
        : stripped;
    }
  }

  return "";
}

/** Pure-JS deterministic 128-bit UUIDv5-shaped ID for idempotent InstantDB upserts (portable across Node/browser/RN). */
function fnv1a32(input: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function deterministicShareEntityId(seed: string): string {
  const ns = `6b2238f5-fcfd-4e06-bba6-939754b98fab:${seed}`;
  const a = fnv1a32(ns, 0x811c9dc5);
  const b = fnv1a32(`${ns}#1`, 0x050c5d1f);
  const c = fnv1a32(`${ns}#2`, 0x9e3779b9);
  const d = fnv1a32(`${ns}#3`, 0x85ebca6b);
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, a);
  view.setUint32(4, b);
  view.setUint32(8, c);
  view.setUint32(12, d);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
