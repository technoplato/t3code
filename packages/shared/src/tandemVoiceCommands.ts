export interface TandemSpeakerRecord {
  readonly kind?: string | undefined;
  readonly speaker?: string | undefined;
  readonly replay?: boolean | undefined;
  readonly byHim?: boolean | undefined;
  readonly his?: boolean | undefined;
}

export type TandemVoiceCommand =
  | {
      readonly kind: "listen";
      readonly heard: string;
    }
  | {
      readonly kind: "stop";
      readonly heard: string;
    }
  | {
      readonly kind: "go-to-captain";
      readonly captainQuery: string;
      readonly heard: string;
    };

export interface TandemCaptainCandidate {
  readonly threadId: string;
  readonly title: string;
  readonly projectTitle?: string | null | undefined;
  readonly captainKind?: "chief" | "project" | null | undefined;
}

export interface TandemRecentUtterance {
  readonly text: string;
  readonly normalizedText: string;
  readonly tokens: ReadonlyArray<string>;
  readonly segmentId?: string | undefined;
  readonly recordingId?: string | undefined;
  readonly device?: string | undefined;
  readonly observedAtMs: number;
}

const DEFAULT_ECHO_DEDUP_WINDOW_MS = 12_000;
const MAX_CAPTAIN_QUERY_LENGTH = 48;
const MAX_CAPTAIN_QUERY_WORDS = 5;

const SELF_SPEAKER_ALIASES = new Set(["michael", "me", "you", "🧢", "🎩"]);

const LEADING_CAPTAIN_NAV_RE =
  /^(?:(?:ok(?:ay)?|hey|please)[,.\s]+)?(?:go\s+to|switch\s+to)\s+(?:(?:uh|um)[,.\s]+)?(?:the\s+)?captain\s+(.+)$/i;

function normalizeWhitespace(value: string): string {
  return value
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function stripSurroundingPunctuation(value: string): string {
  return value.replace(/^[\s"'.,!?;:…-]+|[\s"'.,!?;:…-]+$/g, "").trim();
}

/**
 * Strict self-speaker filter: rejects replays, system audio, unlabeled lines, and generic
 * `speaker N` labels unless explicitly authorized via `record.his === true`, `selfSpeakerLabels`
 * from `meta.json`, or `allowUnlabeledFallback` (solo <=1 non-system speaker recordings only).
 */
export function isTandemSpeakerAllowed(
  record: TandemSpeakerRecord | null | undefined,
  selfSpeakerLabels?: ReadonlySet<string> | ReadonlyArray<string> | string | null,
  options?: {
    readonly allowRevised?: boolean | undefined;
    readonly allowUnlabeledFallback?: boolean | undefined;
  },
): boolean {
  if (!record) return false;
  const kind = record.kind;
  if (kind !== "segment.final" && !(options?.allowRevised === true && kind === "segment.revised")) {
    return false;
  }
  if (record.replay === true) return false;
  if (record.byHim === false || record.his === false) return false;

  const rawSpeaker = typeof record.speaker === "string" ? record.speaker.trim() : "";
  if (/^system\s+audio/i.test(rawSpeaker)) return false;
  if (record.his === true) return true;
  if (rawSpeaker.length === 0) {
    return options?.allowUnlabeledFallback === true;
  }

  const lower = rawSpeaker.toLowerCase();
  if (SELF_SPEAKER_ALIASES.has(lower) || SELF_SPEAKER_ALIASES.has(rawSpeaker)) {
    return true;
  }
  if (selfSpeakerLabels) {
    const labels =
      typeof selfSpeakerLabels === "string" ? [selfSpeakerLabels] : [...selfSpeakerLabels];
    for (const label of labels) {
      const normalized = label.trim().toLowerCase();
      if (normalized.length > 0 && lower === normalized) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Parses hands-free Tandem voice commands: `"listen"`/`"stop"` only match as the entire spoken
 * line, and `"go to captain <name>"` requires a concise target so normal speech never misfires.
 */
export function parseTandemVoiceCommand(rawText: string): TandemVoiceCommand | null {
  const normalized = normalizeWhitespace(rawText);
  if (normalized.length === 0) return null;

  const stripped = stripSurroundingPunctuation(normalized);
  if (stripped.length === 0) return null;
  const lower = stripped.toLowerCase();

  if (lower === "listen") {
    return { kind: "listen", heard: normalized };
  }
  if (lower === "stop") {
    return { kind: "stop", heard: normalized };
  }

  const navMatch = LEADING_CAPTAIN_NAV_RE.exec(stripped);
  if (navMatch?.[1]) {
    const rawTarget = stripSurroundingPunctuation(
      navMatch[1].replace(/^(?:(?:uh|um)[,.\s]+)+/i, "").replace(/\s+(?:please|now|thread)$/i, ""),
    );
    if (rawTarget.length === 0 || rawTarget.length > MAX_CAPTAIN_QUERY_LENGTH) {
      return null;
    }
    const wordCount = rawTarget.split(/\s+/).filter(Boolean).length;
    if (wordCount === 0 || wordCount > MAX_CAPTAIN_QUERY_WORDS) {
      return null;
    }
    return {
      kind: "go-to-captain",
      captainQuery: rawTarget,
      heard: normalized,
    };
  }

  return null;
}

function normalizeCaptainToken(value: string): string {
  return value
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/\b(?:tee|tea|t)\s+three\b/g, "t3")
    .replace(/\bt[\s-]+3\b/g, "t3")
    .replace(/\bt3\s*code\b/g, "t3code")
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripCaptainPrefix(normalized: string): string {
  return normalized.replace(/^(?:the\s+)?captain\s+/, "").trim();
}

function isChiefCaptainQuery(normalizedQuery: string): boolean {
  return (
    normalizedQuery === "of captains" ||
    normalizedQuery === "of all captains" ||
    normalizedQuery === "chief" ||
    normalizedQuery === "chief of captains" ||
    normalizedQuery === "captains"
  );
}

/**
 * Matches a spoken captain query (e.g. `"Silvia"`, `"Tandem"`, `"T3"`, `"of captains"`) against
 * active server captain threads. Returns `null` when nothing matches unambiguously.
 */
export function matchCaptainThread<T extends TandemCaptainCandidate>(
  rawQuery: string,
  candidates: ReadonlyArray<T>,
): T | null {
  const normalizedQuery = stripCaptainPrefix(normalizeCaptainToken(rawQuery));
  if (normalizedQuery.length === 0 || candidates.length === 0) return null;

  if (isChiefCaptainQuery(normalizedQuery)) {
    const chief = candidates.find((candidate) => candidate.captainKind === "chief");
    if (chief) return chief;
  }

  const queryAliases = new Set<string>([normalizedQuery]);
  if (normalizedQuery === "t3") queryAliases.add("t3code");
  if (normalizedQuery === "t3code") queryAliases.add("t3");
  if (normalizedQuery === "scribe") queryAliases.add("tandem");

  let best: T | null = null;
  let bestScore = 0;
  let tied = false;

  for (const candidate of candidates) {
    const rawTitle = normalizeCaptainToken(candidate.title);
    const strippedTitle = stripCaptainPrefix(rawTitle);
    const rawProject = candidate.projectTitle ? normalizeCaptainToken(candidate.projectTitle) : "";
    const strippedProject = stripCaptainPrefix(rawProject);

    const exactForms = new Set(
      [rawTitle, strippedTitle, rawProject, strippedProject].filter((entry) => entry.length > 0),
    );
    const titleWords = new Set(strippedTitle.split(" ").filter(Boolean));
    const projectWords = new Set(strippedProject.split(" ").filter(Boolean));

    let score = 0;
    for (const query of queryAliases) {
      const isDirectQuery = query === normalizedQuery;
      const aliasPenalty = isDirectQuery ? 0 : 5;
      if (exactForms.has(query)) {
        score = Math.max(score, 100 - aliasPenalty);
        continue;
      }
      if (
        (strippedTitle.length > 0 && strippedTitle.startsWith(`${query} `)) ||
        (strippedProject.length > 0 && strippedProject.startsWith(`${query} `))
      ) {
        score = Math.max(score, 85 - aliasPenalty);
        continue;
      }
      if (titleWords.has(query) || projectWords.has(query)) {
        score = Math.max(score, 75 - aliasPenalty);
        continue;
      }
      if (
        query.length >= 3 &&
        ((strippedTitle.length > 0 && strippedTitle.includes(query)) ||
          (strippedProject.length > 0 && strippedProject.includes(query)))
      ) {
        score = Math.max(score, 55 - aliasPenalty);
      }
    }

    if (score === 0) continue;
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
      tied = false;
    } else if (score === bestScore) {
      tied = true;
    }
  }

  return best !== null && !tied ? best : null;
}

/** Canonical form for comparing potential dual-mic duplicate utterances. */
export function normalizeTandemDedupText(text: string): string {
  return normalizeWhitespace(text)
    .toLowerCase()
    .replace(/[^a-z0-9'\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function createTandemRecentUtterance(input: {
  readonly text: string;
  readonly segmentId?: string | undefined;
  readonly recordingId?: string | undefined;
  readonly device?: string | undefined;
  readonly observedAtMs: number;
}): TandemRecentUtterance {
  const normalizedText = normalizeTandemDedupText(input.text);
  return {
    text: input.text,
    normalizedText,
    tokens: normalizedText.length > 0 ? normalizedText.split(" ") : [],
    ...(input.segmentId === undefined ? {} : { segmentId: input.segmentId }),
    ...(input.recordingId === undefined ? {} : { recordingId: input.recordingId }),
    ...(input.device === undefined ? {} : { device: input.device }),
    observedAtMs: input.observedAtMs,
  };
}

function tokenOverlapRatio(a: ReadonlyArray<string>, b: ReadonlyArray<string>): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let shared = 0;
  for (const token of setA) {
    if (setB.has(token)) shared += 1;
  }
  const minSize = Math.min(setA.size, setB.size);
  return minSize === 0 ? 0 : shared / minSize;
}

/**
 * Returns true when `candidate` is a duplicate of a recent utterance — either the exact same
 * segment ID or a dual-mic echo of the same spoken sentence from another live recording/device
 * within `windowMs`.
 */
export function isDuplicateTandemUtterance(
  recent: ReadonlyArray<TandemRecentUtterance>,
  candidate: TandemRecentUtterance,
  windowMs = DEFAULT_ECHO_DEDUP_WINDOW_MS,
): boolean {
  if (candidate.normalizedText.length === 0) return false;
  for (let index = recent.length - 1; index >= 0; index -= 1) {
    const prior = recent[index];
    if (!prior) continue;
    if (
      candidate.segmentId !== undefined &&
      prior.segmentId !== undefined &&
      candidate.segmentId.toLowerCase() === prior.segmentId.toLowerCase()
    ) {
      return true;
    }
    const deltaMs = Math.abs(candidate.observedAtMs - prior.observedAtMs);
    if (deltaMs > windowMs) continue;

    const differentRecording =
      candidate.recordingId !== undefined &&
      prior.recordingId !== undefined &&
      candidate.recordingId !== prior.recordingId;
    const differentDevice =
      candidate.device !== undefined &&
      prior.device !== undefined &&
      candidate.device !== prior.device;
    const isCrossSource = differentRecording || differentDevice;

    if (candidate.normalizedText === prior.normalizedText) {
      // Identical spoken sentence from another mic within the window, or rapid exact replay within 2s.
      if (isCrossSource || deltaMs <= 2_000) {
        return true;
      }
      continue;
    }

    if (isCrossSource && candidate.tokens.length >= 3 && prior.tokens.length >= 3) {
      const lengthRatio =
        Math.min(candidate.tokens.length, prior.tokens.length) /
        Math.max(candidate.tokens.length, prior.tokens.length);
      if (lengthRatio >= 0.65 && tokenOverlapRatio(candidate.tokens, prior.tokens) >= 0.85) {
        return true;
      }
    }
  }
  return false;
}

/** Builds a canonical Tandem recording segment deep link when recording + segment IDs are known. */
export function buildTandemSegmentLink(input: {
  readonly recordingId?: string | undefined;
  readonly segmentId?: string | undefined;
  readonly startSeconds?: number | undefined;
  readonly baseUrl?: string | undefined;
}): string | null {
  const recordingId = input.recordingId?.trim();
  if (!recordingId) return null;
  const base = (input.baseUrl ?? "https://og.pisspoursoftware.xyz").replace(/\/+$/, "");
  const segmentId = input.segmentId?.trim();
  const timeSuffix =
    typeof input.startSeconds === "number" && Number.isFinite(input.startSeconds)
      ? `?t=${Math.max(0, input.startSeconds).toFixed(2)}`
      : "";
  if (segmentId) {
    return `${base}/recording/${encodeURIComponent(recordingId)}/section/${encodeURIComponent(segmentId)}${timeSuffix}`;
  }
  return `${base}/recording/${encodeURIComponent(recordingId)}${timeSuffix}`;
}
