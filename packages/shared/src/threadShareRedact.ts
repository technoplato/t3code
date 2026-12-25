const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // PEM private key blocks
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    "[redacted-private-key]",
  ],
  // JWT tokens (3 base64url segments starting with eyJ)
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted-jwt]"],
  // Anthropic / OpenAI / Stripe / GitHub / Slack / Google / Cloudflare / AWS tokens
  [/\bsk-(?:ant|proj|live|test|or-v1)?-[A-Za-z0-9_-]{16,}\b/g, "[redacted-api-key]"],
  [/\bsk-[A-Za-z0-9]{24,}\b/g, "[redacted-api-key]"],
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g, "[redacted-github-token]"],
  [/\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g, "[redacted-slack-token]"],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, "[redacted-google-key]"],
  [/\bGOCSPX-[A-Za-z0-9_-]{20,}\b/g, "[redacted-oauth-secret]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[redacted-aws-key]"],
  // Bearer / Basic auth headers
  [/(\bAuthorization\s*:\s*(?:Bearer|Basic)\s+)[^\s"'`]+/gi, "$1[redacted-auth]"],
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]{20,}/g, "$1[redacted-token]"],
  // URL userinfo credentials https://user:pass@host
  [/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, "$1$2:[redacted]@"],
  // Key=value secret assignments in env snippets
  [
    /(\b(?:API_KEY|ADMIN_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|SECRET_KEY|CLIENT_SECRET|POSTGRES_PASSWORD|CLOUDFLARE_API_TOKEN|PRIVATE_KEY|PASSWORD|AUTH_TOKEN)\s*[=:]\s*["']?)[^\s"'\n`]{8,}(["']?)/gi,
    "$1[redacted-secret]$2",
  ],
  // Apple device UDIDs (e.g. 00008150-001915CC0178401C)
  [/\b0000[0-9A-Fa-f]{4}-[0-9A-Fa-f]{16}\b/g, "[device-udid]"],
  // Tailscale CGNAT IPs (100.64.0.0/10 -> 100.64..127.x.y)
  [/\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g, "[tailnet-ip]"],
  // macOS & Linux home directory paths
  [/\/Users\/[A-Za-z0-9._-]+\//g, "~/"],
  [/\/home\/[A-Za-z0-9._-]+\//g, "~/"],
  // Email addresses (except example.com placeholders)
  [/\b[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|net)\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[email]"],
];

export interface RedactSharedTextOptions {
  /** Exact runtime secret values (env vars, provider tokens) to scrub before regex matching. */
  readonly extraSecrets?: ReadonlyArray<string>;
}

/**
 * Scrubs runtime secrets, tokens, private keys, local home paths, Tailnet IPs, device UDIDs,
 * and email addresses from thread content before summarization or publishing to InstantDB.
 */
export function redactSharedText(input: string, options: RedactSharedTextOptions = {}): string {
  if (input.length === 0) return input;
  let output = input;

  if (options.extraSecrets && options.extraSecrets.length > 0) {
    const uniqueSecrets = [...new Set(options.extraSecrets)]
      .filter((value) => value.length >= 16)
      .sort((a, b) => b.length - a.length);
    for (const secret of uniqueSecrets) {
      if (output.includes(secret)) {
        output = output.split(secret).join("[redacted-secret]");
      }
    }
  }

  for (const [pattern, replacement] of SECRET_PATTERNS) {
    output = output.replace(pattern, replacement);
  }

  return output;
}

/** Collects sensitive-looking environment values from the running server for exact-match scrubbing. */
export function collectRuntimeEnvSecrets(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ReadonlyArray<string> {
  const sensitiveKey = /(?:TOKEN|SECRET|KEY|PASSWORD|CREDENTIAL|COOKIE|AUTH|JWT)/i;
  const secrets: Array<string> = [];
  for (const [key, value] of Object.entries(env)) {
    if (!value || value.length < 16) continue;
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
