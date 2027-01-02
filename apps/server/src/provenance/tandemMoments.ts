import type { Moment } from "@t3tools/contracts/provenance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const TANDEM_RECORDING_ORIGIN = "https://og.pisspoursoftware.xyz";
const DEFAULT_LOOKBACK_MS = 120_000;
const DEFAULT_AFTER_GRACE_MS = 15_000;
const MAX_CANDIDATE_FOLDERS = 30;
const MAX_MOMENTS_PER_RECORDING = 4;
const MAX_TOTAL_MOMENTS = 8;
const MAX_EXCERPT_CHARS = 260;
const MOMENT_CLUSTER_GAP_SEC = 18;
const MAX_TRANSCRIPT_READ_BYTES = 512 * 1024;
const BINARY_SEARCH_PROBE_BYTES = 64 * 1024;
const MAX_BINARY_SEARCH_PROBES = 8;
const FILE_READ_CHUNK_BYTES = 65_536;

const RecordingMetaSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.optional(Schema.NullOr(Schema.String)),
  startedAt: Schema.optional(Schema.NullOr(Schema.String)),
  startedAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  updatedAt: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  closedAt: Schema.optional(Schema.NullOr(Schema.String)),
  closedAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  durationSeconds: Schema.optional(Schema.NullOr(Schema.Number)),
});

const TranscriptLineSchema = Schema.Struct({
  id: Schema.optional(Schema.NullOr(Schema.String)),
  start: Schema.optional(Schema.NullOr(Schema.Number)),
  end: Schema.optional(Schema.NullOr(Schema.Number)),
  at: Schema.optional(Schema.NullOr(Schema.String)),
  atMs: Schema.optional(Schema.NullOr(Schema.Number)),
  text: Schema.optional(Schema.NullOr(Schema.String)),
  his: Schema.optional(Schema.NullOr(Schema.Boolean)),
  speaker: Schema.optional(Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))),
  speakerLabel: Schema.optional(Schema.NullOr(Schema.String)),
  isFinal: Schema.optional(Schema.NullOr(Schema.Boolean)),
});

const decodeMeta = Schema.decodeUnknownOption(Schema.fromJsonString(RecordingMetaSchema));
const decodeTranscriptLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(TranscriptLineSchema),
);

export interface TandemMomentLookupInput {
  readonly windowStartMs: number;
  readonly windowEndMs: number;
  readonly recordingsDir?: string | undefined;
  readonly lookbackMs?: number | undefined;
  readonly afterGraceMs?: number | undefined;
}

function parseTimestampMs(
  numericMs: number | null | undefined,
  iso: string | null | undefined,
): number | null {
  if (typeof numericMs === "number" && Number.isFinite(numericMs)) {
    return numericMs;
  }
  if (typeof iso === "string" && iso.trim().length > 0) {
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function buildTandemRecordingUrl(
  recordingId: string,
  timestampSec: number,
  sectionId?: string,
): string {
  const sec = Math.max(0, Math.round(timestampSec * 100) / 100);
  const formattedSec = Number.isInteger(sec) ? String(sec) : sec.toFixed(2).replace(/0$/, "");
  if (sectionId && sectionId.trim().length > 0) {
    return `${TANDEM_RECORDING_ORIGIN}/recording/${encodeURIComponent(recordingId)}/section/${encodeURIComponent(sectionId)}?t=${formattedSec}`;
  }
  return `${TANDEM_RECORDING_ORIGIN}/recording/${encodeURIComponent(recordingId)}?t=${formattedSec}`;
}

function truncateExcerpt(text: string): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= MAX_EXCERPT_CHARS) return compact;
  return `${compact.slice(0, MAX_EXCERPT_CHARS - 1).trimEnd()}…`;
}

function folderDatePrefixMs(folderName: string): number | null {
  const match = /\b(\d{4}-\d{2}-\d{2})\b/.exec(folderName);
  if (!match) return null;
  const parsed = Date.parse(`${match[1]}T00:00:00Z`);
  return Number.isFinite(parsed) ? parsed : null;
}

function isPrimarySpeakerSegment(line: typeof TranscriptLineSchema.Type): boolean {
  if (line.his === true) return true;
  if (line.his === false) return false;
  const label = line.speakerLabel?.trim() ?? "";
  if (label === "🎩" || label.toLowerCase() === "me" || label.toLowerCase() === "user") {
    return true;
  }
  if (typeof line.speaker === "string") {
    const speaker = line.speaker.trim();
    if (speaker === "🎩" || speaker.toLowerCase() === "me" || speaker.toLowerCase() === "user") {
      return true;
    }
  }
  return false;
}

function extractLineTimestampMs(
  line: typeof TranscriptLineSchema.Type,
  recStartMs: number,
): number {
  const startSec =
    typeof line.start === "number" && Number.isFinite(line.start) && line.start >= 0
      ? line.start
      : 0;
  return parseTimestampMs(line.atMs, line.at) ?? Math.round(recStartMs + startSec * 1000);
}

function firstTimestampInSlice(
  slice: string,
  recStartMs: number,
  skipPartialFirstLine: boolean,
): number | null {
  const lines = slice.split(/\r?\n/);
  const startIdx = skipPartialFirstLine ? 1 : 0;
  for (let index = startIdx; index < lines.length; index += 1) {
    const trimmed = lines[index]?.trim() ?? "";
    if (trimmed.length === 0) continue;
    const decoded = decodeTranscriptLine(trimmed);
    if (decoded._tag === "Some") {
      return extractLineTimestampMs(decoded.value, recStartMs);
    }
  }
  return null;
}

const readFileChunkUtf8 = Effect.fnUntraced(function* (
  file: FileSystem.File,
  offset: number,
  length: number,
) {
  yield* file.seek(BigInt(offset), "start");
  const chunks: Uint8Array[] = [];
  let remaining = length;
  while (remaining > 0) {
    const toRead = Math.min(remaining, FILE_READ_CHUNK_BYTES);
    const chunk = yield* file.readAlloc(toRead);
    if (Option.isNone(chunk) || chunk.value.byteLength === 0) break;
    chunks.push(chunk.value);
    remaining -= chunk.value.byteLength;
  }
  const totalBytes = chunks.reduce((sum, item) => sum + item.byteLength, 0);
  const merged = new Uint8Array(totalBytes);
  let cursor = 0;
  for (const item of chunks) {
    merged.set(item, cursor);
    cursor += item.byteLength;
  }
  return new TextDecoder().decode(merged);
});

/**
 * Bounded Effect FileSystem read of `transcript.jsonl` so multi-megabyte live recordings never
 * stall the server: reads the tail window first and probes at most 8 times for older timestamps.
 */
const readBoundedTranscriptSlice = Effect.fn("Provenance.readBoundedTranscriptSlice")(function* (
  transcriptPath: string,
  recStartMs: number,
  startMs: number,
  endMs: number,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fileSystem.open(transcriptPath, { flag: "r" });
      const info = yield* file.stat;
      const fileSize = Number(info.size);
      if (!Number.isFinite(fileSize) || fileSize <= 0) return "";
      if (fileSize <= MAX_TRANSCRIPT_READ_BYTES) {
        return yield* readFileChunkUtf8(file, 0, fileSize);
      }

      const tailOffset = fileSize - MAX_TRANSCRIPT_READ_BYTES;
      const tailText = yield* readFileChunkUtf8(file, tailOffset, MAX_TRANSCRIPT_READ_BYTES);
      const tailFirstTs = firstTimestampInSlice(tailText, recStartMs, true);
      if (tailFirstTs === null || tailFirstTs <= startMs) {
        const firstNewline = tailText.indexOf("\n");
        return firstNewline === -1 ? tailText : tailText.slice(firstNewline + 1);
      }
      if (tailFirstTs <= endMs) {
        const backOffset = Math.max(0, tailOffset - MAX_TRANSCRIPT_READ_BYTES / 2);
        const windowLen = Math.min(MAX_TRANSCRIPT_READ_BYTES, fileSize - backOffset);
        const text = yield* readFileChunkUtf8(file, backOffset, windowLen);
        if (backOffset === 0) return text;
        const nl = text.indexOf("\n");
        return nl === -1 ? text : text.slice(nl + 1);
      }

      let low = 0;
      let high = tailOffset;
      for (
        let probe = 0;
        probe < MAX_BINARY_SEARCH_PROBES && high - low > MAX_TRANSCRIPT_READ_BYTES / 2;
        probe += 1
      ) {
        const mid = Math.floor((low + high) / 2);
        const probeLen = Math.min(BINARY_SEARCH_PROBE_BYTES, fileSize - mid);
        const probeText = yield* readFileChunkUtf8(file, mid, probeLen);
        const probeTs = firstTimestampInSlice(probeText, recStartMs, mid > 0);
        if (probeTs === null) break;
        if (probeTs < startMs) {
          low = mid;
        } else {
          high = mid;
        }
      }

      const finalOffset = Math.max(0, low);
      const finalLen = Math.min(MAX_TRANSCRIPT_READ_BYTES, fileSize - finalOffset);
      const finalText = yield* readFileChunkUtf8(file, finalOffset, finalLen);
      if (finalOffset === 0) return finalText;
      const firstNewline = finalText.indexOf("\n");
      return firstNewline === -1 ? finalText : finalText.slice(firstNewline + 1);
    }),
  ).pipe(Effect.orElseSucceed(() => null));
});

interface ParsedSegment {
  readonly sectionId: string | undefined;
  readonly timestampSec: number;
  readonly atMs: number;
  readonly text: string;
  readonly speaker: string | undefined;
}

function parseMatchingSegments(
  transcriptJsonl: string,
  recStartMs: number,
  startMs: number,
  endMs: number,
): ReadonlyArray<ParsedSegment> {
  const segments: ParsedSegment[] = [];
  for (const rawLine of transcriptJsonl.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;
    const decoded = decodeTranscriptLine(trimmed);
    if (decoded._tag === "None") continue;
    const line = decoded.value;
    if (line.isFinal === false) continue;
    if (!isPrimarySpeakerSegment(line)) continue;
    const text = line.text?.trim() ?? "";
    if (text.length === 0) continue;
    const startSec =
      typeof line.start === "number" && Number.isFinite(line.start) && line.start >= 0
        ? line.start
        : 0;
    const atMs = extractLineTimestampMs(line, recStartMs);
    if (atMs < startMs || atMs > endMs) continue;
    const sectionId = line.id?.trim() || undefined;
    const speaker =
      line.speakerLabel?.trim() ||
      (typeof line.speaker === "string" ? line.speaker.trim() : undefined) ||
      undefined;
    segments.push({ sectionId, timestampSec: startSec, atMs, text, speaker });
  }
  return segments.toSorted((left, right) => left.atMs - right.atMs);
}

function clusterSegmentsToMoments(
  recordingId: string,
  title: string | undefined,
  segments: ReadonlyArray<ParsedSegment>,
): ReadonlyArray<Moment> {
  if (segments.length === 0) return [];
  const clusters: Array<{
    sectionId: string | undefined;
    timestampSec: number;
    lastTimestampSec: number;
    speaker: string | undefined;
    texts: string[];
  }> = [];

  for (const segment of segments) {
    const prev = clusters.at(-1);
    if (
      prev !== undefined &&
      segment.timestampSec - prev.lastTimestampSec <= MOMENT_CLUSTER_GAP_SEC &&
      prev.texts.join(" ").length < MAX_EXCERPT_CHARS
    ) {
      prev.texts.push(segment.text);
      prev.lastTimestampSec = segment.timestampSec;
    } else {
      clusters.push({
        sectionId: segment.sectionId,
        timestampSec: segment.timestampSec,
        lastTimestampSec: segment.timestampSec,
        speaker: segment.speaker,
        texts: [segment.text],
      });
    }
  }

  return clusters.slice(-MAX_MOMENTS_PER_RECORDING).map((cluster) => {
    const timestampSec = Math.max(0, Math.round(cluster.timestampSec * 100) / 100);
    return {
      recordingId,
      ...(title ? { title } : {}),
      ...(cluster.sectionId ? { sectionId: cluster.sectionId } : {}),
      timestampSec,
      url: buildTandemRecordingUrl(recordingId, timestampSec, cluster.sectionId),
      excerpt: truncateExcerpt(cluster.texts.join(" ")),
      ...(cluster.speaker ? { speaker: cluster.speaker } : {}),
    };
  });
}

const resolveCandidateRecordingsDirs = Effect.fnUntraced(function* (override?: string) {
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  if (override !== undefined && override.trim().length > 0) {
    return [override.trim()];
  }
  const candidates = [
    env.TANDEM_RECORDINGS_DIR?.trim(),
    env.SCRIBE_RECORDINGS_DIR?.trim(),
    path.join(home, "Tandem", "recordings"),
    path.join(home, "Scribe", "recordings"),
  ].filter((value): value is string => value !== undefined && value.length > 0);
  return Array.from(new Set(candidates));
});

/**
 * Read-only lookup of speaker-filtered (`his: true` / `🎩`) Tandem speech moments overlapping
 * `[windowStartMs - lookback, windowEndMs + grace]`. Returns `[]` when no matching speech exists.
 */
export const findTandemMoments = Effect.fn("Provenance.findTandemMoments")(function* (
  input: TandemMomentLookupInput,
): Effect.fn.Return<ReadonlyArray<Moment>, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const lookbackMs = input.lookbackMs ?? DEFAULT_LOOKBACK_MS;
  const afterGraceMs = input.afterGraceMs ?? DEFAULT_AFTER_GRACE_MS;
  const startMs = Math.min(input.windowStartMs, input.windowEndMs) - lookbackMs;
  const endMs = Math.max(input.windowStartMs, input.windowEndMs) + afterGraceMs;
  const dayMarginMs = 36 * 60 * 60 * 1000;

  const candidateDirs = yield* resolveCandidateRecordingsDirs(input.recordingsDir);
  let recordingsDir: string | null = null;
  for (const candidate of candidateDirs) {
    const exists = yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false));
    if (exists) {
      recordingsDir = candidate;
      break;
    }
  }
  if (recordingsDir === null) return [];

  const folderNames = yield* fileSystem
    .readDirectory(recordingsDir)
    .pipe(Effect.orElseSucceed(() => [] as string[]));
  if (folderNames.length === 0) return [];

  const datedMatches = folderNames.filter((name) => {
    const dateMs = folderDatePrefixMs(name);
    if (dateMs === null) return true;
    return dateMs >= startMs - dayMarginMs && dateMs <= endMs + dayMarginMs;
  });
  const candidates = datedMatches
    .toSorted((left, right) => right.localeCompare(left))
    .slice(0, MAX_CANDIDATE_FOLDERS);

  const moments: Moment[] = [];
  for (const folder of candidates) {
    if (moments.length >= MAX_TOTAL_MOMENTS) break;
    const folderPath = path.join(recordingsDir, folder);
    const metaRaw = yield* fileSystem
      .readFileString(path.join(folderPath, "meta.json"))
      .pipe(Effect.orElseSucceed(() => null));
    if (metaRaw === null) continue;
    const decodedMeta = decodeMeta(metaRaw);
    if (decodedMeta._tag === "None") continue;
    const meta = decodedMeta.value;
    const recordingId = meta.id.trim();
    if (recordingId.length === 0) continue;

    const recStartMs = parseTimestampMs(meta.startedAtMs, meta.startedAt);
    if (recStartMs === null) continue;
    const durationMs =
      typeof meta.durationSeconds === "number" && Number.isFinite(meta.durationSeconds)
        ? meta.durationSeconds * 1000
        : 0;
    const recEndMs = Math.max(
      recStartMs + durationMs,
      parseTimestampMs(meta.closedAtMs, meta.closedAt) ??
        parseTimestampMs(meta.updatedAtMs, meta.updatedAt) ??
        recStartMs + durationMs,
    );

    if (recEndMs < startMs || recStartMs > endMs) continue;

    const title = meta.title?.trim() || undefined;
    const transcriptPath = path.join(folderPath, "transcript.jsonl");
    const transcriptSlice = yield* readBoundedTranscriptSlice(
      transcriptPath,
      recStartMs,
      startMs,
      endMs,
    );
    if (transcriptSlice === null || transcriptSlice.length === 0) continue;

    const matchedSegments = parseMatchingSegments(transcriptSlice, recStartMs, startMs, endMs);
    if (matchedSegments.length === 0) continue;

    const recordingMoments = clusterSegmentsToMoments(recordingId, title, matchedSegments);
    for (const moment of recordingMoments) {
      if (moments.length >= MAX_TOTAL_MOMENTS) break;
      moments.push(moment);
    }
  }

  return moments;
});
