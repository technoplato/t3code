import type {
  MessageMoment,
  Moment,
  Provenance,
  ProvenanceMessageMomentsStreamEvent,
  Span,
} from "@t3tools/contracts/provenance";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";

import { maskDisplayText } from "./entityMask.ts";

export const REDACTED_PROVENANCE_THREAD_LINK = "t3-thread://redacted";

export function isRedactedProvenanceValue(value: string | null | undefined): boolean {
  const trimmed = value?.trim().toLowerCase() ?? "";
  return (
    trimmed === "<redacted>" ||
    trimmed === "redacted" ||
    trimmed === REDACTED_PROVENANCE_THREAD_LINK ||
    trimmed.startsWith(`${REDACTED_PROVENANCE_THREAD_LINK}/`)
  );
}

/** Deterministic mask seed for scrubbed provenance entries (commit SHA or entry ID). */
export function provenanceMaskSeed(entry: Provenance): string {
  const sha = entry.commitSha?.trim() ?? "";
  if (sha.length > 0 && !isRedactedProvenanceValue(sha)) return sha;
  return entry.id.trim() || "provenance";
}

/** Formats provenance text for UI so literal `<redacted>` / `[REDACTED]` sentinels never display. */
export function formatProvenanceDisplayText(
  value: string | null | undefined,
  seed?: string,
): string | null {
  const trimmed = value?.trim() ?? "";
  if (trimmed.length === 0) return null;
  return maskDisplayText(trimmed, {
    scope: seed ? `provenance:${seed}` : "provenance",
  });
}

export function normalizeProvenancePath(value: string): string {
  let normalized = value.trim().replaceAll("\\", "/");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  while (normalized.startsWith("/")) {
    normalized = normalized.slice(1);
  }
  return normalized;
}

/**
 * Validates external URLs attached to provenance moments (such as Tandem recordings).
 * Strictly permits `https:` URLs only; rejects `javascript:`, `file:`, `http:`, `data:`, etc.
 */
export function safeProvenanceExternalUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export interface SafeProvenanceMoment {
  readonly moment: Moment;
  readonly safeUrl: string;
  readonly key: string;
}

export function safeProvenanceMoments(
  entry: Provenance,
  maxCount = 3,
): ReadonlyArray<SafeProvenanceMoment> {
  const safe: SafeProvenanceMoment[] = [];
  for (const [index, moment] of entry.tandemMoments.entries()) {
    const safeUrl = safeProvenanceExternalUrl(moment.url);
    if (safeUrl === null) continue;
    safe.push({
      moment,
      safeUrl,
      key: `${moment.url}:${index}`,
    });
    if (safe.length >= maxCount) break;
  }
  return safe;
}

export function shortProvenanceSha(sha: string | null | undefined): string | null {
  const trimmed = sha?.trim() ?? "";
  return trimmed.length > 0 ? trimmed.slice(0, 7) : null;
}

export function formatProvenanceSpanRange(span: Span): string | null {
  if (span.startLine <= 0) return null;
  if (span.startLine === span.endLine) return `L${span.startLine}`;
  return `L${span.startLine}–${span.endLine}`;
}

export function collectProvenanceFileSpans(
  entry: Provenance,
  relativePath?: string,
): ReadonlyArray<Span> {
  if (relativePath === undefined || relativePath.trim().length === 0) {
    return entry.fileRanges;
  }
  const normalizedTarget = normalizeProvenancePath(relativePath);
  const exact = entry.fileRanges.filter(
    (span) => normalizeProvenancePath(span.path) === normalizedTarget,
  );
  return exact.length > 0 ? exact : entry.fileRanges;
}

export function formatProvenanceSummarySpans(
  spans: ReadonlyArray<Span>,
  maxSpans = 3,
): string | null {
  const labels = spans
    .map(formatProvenanceSpanRange)
    .filter((label): label is string => label !== null);
  if (labels.length === 0) return null;
  const shown = labels.slice(0, maxSpans).join(", ");
  return labels.length > maxSpans ? `${shown} +${labels.length - maxSpans}` : shown;
}

export function formatProvenanceTimestamp(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${minutes}:${pad(secs)}`;
}

export function provenancePrimaryPrompt(entry: Provenance): string | null {
  const candidate = entry.prompts[0]?.text ?? entry.promptText;
  return formatProvenanceDisplayText(candidate, provenanceMaskSeed(entry));
}

export function provenanceLineageLabel(entry: Provenance): string | null {
  if (entry.ancestorChain.length === 0) return null;
  const seed = provenanceMaskSeed(entry);
  const parts = entry.ancestorChain
    .map((node) => formatProvenanceDisplayText(node.title, seed))
    .filter((title): title is string => title !== null);
  return parts.length > 0 ? parts.join(" → ") : null;
}

export interface ParsedProvenanceThreadTarget {
  readonly environmentId: string | null;
  readonly threadId: string;
}

/**
 * Resolves a provenance thread link into `{ environmentId, threadId }`.
 * Returns `null` for redacted/scrubbed entries so clients render them non-clickable.
 */
export function parseProvenanceThreadTarget(
  link: string,
  fallbackEnvironmentId: string,
  fallbackThreadId: string,
): ParsedProvenanceThreadTarget | null {
  const trimmed = link.trim();
  const fallbackTrimmed = fallbackThreadId.trim();
  if (
    trimmed.length === 0 ||
    trimmed.toLowerCase() === REDACTED_PROVENANCE_THREAD_LINK ||
    trimmed.toLowerCase().startsWith(`${REDACTED_PROVENANCE_THREAD_LINK}/`) ||
    fallbackTrimmed.toLowerCase() === "redacted"
  ) {
    return null;
  }
  const parsed = parseThreadLinkHref(trimmed);
  if (parsed !== null) {
    return {
      environmentId: parsed.environmentId ?? fallbackEnvironmentId,
      threadId: parsed.threadId,
    };
  }
  if (fallbackTrimmed.length === 0) return null;
  return {
    environmentId: fallbackEnvironmentId,
    threadId: fallbackTrimmed,
  };
}

export interface SafeMessageMoment {
  readonly moment: MessageMoment;
  readonly safeUrl: string;
  readonly label: string;
  readonly key: string;
}

export const EMPTY_MESSAGE_MOMENTS_MAP: ReadonlyMap<
  string,
  ReadonlyArray<SafeMessageMoment>
> = new Map();

/**
 * Compact label for an ongoing Tandem recording chip on a sent/received message,
 * e.g. `R657 #187 · desktop` or `R655 · phone` (when captured before the first spoken line).
 */
export function formatMessageMomentChipLabel(moment: MessageMoment): string {
  const recPart = moment.recordingNumber !== null ? `R${moment.recordingNumber}` : null;
  const segPart = moment.segmentNumber !== null ? `#${moment.segmentNumber}` : null;
  const primary = [recPart, segPart].filter(Boolean).join(" ");
  const devicePart = moment.device?.trim() || null;
  const combined = [primary || null, devicePart].filter(Boolean).join(" · ");
  if (combined.length > 0) return combined;
  if (moment.offsetSeconds !== null) {
    return formatProvenanceTimestamp(moment.offsetSeconds);
  }
  return moment.recordingId.slice(0, 8);
}

function compareSafeMessageMoments(left: SafeMessageMoment, right: SafeMessageMoment): number {
  const leftNum = left.moment.recordingNumber ?? Number.MAX_SAFE_INTEGER;
  const rightNum = right.moment.recordingNumber ?? Number.MAX_SAFE_INTEGER;
  if (leftNum !== rightNum) return leftNum - rightNum;
  const leftDevice = left.moment.device ?? "";
  const rightDevice = right.moment.device ?? "";
  if (leftDevice !== rightDevice) return leftDevice.localeCompare(rightDevice);
  return left.moment.recordingId.localeCompare(right.moment.recordingId);
}

function areMessageMomentMapsEqual(
  left: ReadonlyMap<string, ReadonlyArray<SafeMessageMoment>>,
  right: ReadonlyMap<string, ReadonlyArray<SafeMessageMoment>>,
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [messageId, leftList] of left.entries()) {
    const rightList = right.get(messageId);
    if (!rightList || leftList.length !== rightList.length) return false;
    for (let index = 0; index < leftList.length; index += 1) {
      if (leftList[index]!.key !== rightList[index]!.key) return false;
    }
  }
  return true;
}

/**
 * Validates URLs strictly (`https:` only), deduplicates, orders deterministically, and groups
 * captured `MessageMoment` rows by `messageId` so Web, Desktop, Mobile, and Mobile-Nitro share
 * one pure projection over `provenance.messageMoments`.
 */
export function groupMessageMomentsByMessageId(
  moments: ReadonlyArray<MessageMoment> | null | undefined,
): ReadonlyMap<string, ReadonlyArray<SafeMessageMoment>> {
  if (!moments || moments.length === 0) return EMPTY_MESSAGE_MOMENTS_MAP;

  const byMessage = new Map<string, SafeMessageMoment[]>();
  const seen = new Set<string>();

  for (const moment of moments) {
    const safeUrl = safeProvenanceExternalUrl(moment.url);
    if (safeUrl === null) continue;
    const dedupeKey = `${moment.messageId}:${moment.recordingId}:${safeUrl}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const list = byMessage.get(moment.messageId) ?? [];
    list.push({
      moment,
      safeUrl,
      label: formatMessageMomentChipLabel(moment),
      key: `${moment.id}:${safeUrl}`,
    });
    byMessage.set(moment.messageId, list);
  }

  for (const list of byMessage.values()) {
    list.sort(compareSafeMessageMoments);
  }

  return byMessage.size > 0 ? byMessage : EMPTY_MESSAGE_MOMENTS_MAP;
}

/**
 * Incrementally merges newly captured `MessageMoment` rows into an existing per-thread map.
 * Returns `prev` untouched when no valid unseen moment is added so subscribers keep referential
 * stability and skip redundant list/chip re-renders.
 */
export function mergeMessageMomentsMap(
  prev: ReadonlyMap<string, ReadonlyArray<SafeMessageMoment>>,
  incoming: ReadonlyArray<MessageMoment> | null | undefined,
): ReadonlyMap<string, ReadonlyArray<SafeMessageMoment>> {
  if (!incoming || incoming.length === 0) return prev;

  let next: Map<string, SafeMessageMoment[]> | null = null;
  const touchedMessageIds = new Set<string>();

  for (const moment of incoming) {
    const safeUrl = safeProvenanceExternalUrl(moment.url);
    if (safeUrl === null) continue;

    const existing = next !== null ? next.get(moment.messageId) : prev.get(moment.messageId);
    if (
      existing !== undefined &&
      existing.some(
        (entry) => entry.moment.recordingId === moment.recordingId && entry.safeUrl === safeUrl,
      )
    ) {
      continue;
    }

    if (next === null) {
      next = new Map();
      for (const [messageId, entries] of prev.entries()) {
        next.set(messageId, [...entries]);
      }
    }

    const list = next.get(moment.messageId) ?? [];
    list.push({
      moment,
      safeUrl,
      label: formatMessageMomentChipLabel(moment),
      key: `${moment.id}:${safeUrl}`,
    });
    next.set(moment.messageId, list);
    touchedMessageIds.add(moment.messageId);
  }

  if (next === null) return prev;

  for (const messageId of touchedMessageIds) {
    const list = next.get(messageId);
    if (list) {
      list.sort(compareSafeMessageMoments);
    }
  }

  return next;
}

/**
 * Folds a `provenance.subscribeMessageMoments` stream event (`snapshot` or `delta`) into the
 * thread's persistent per-message moments map without blanking existing chips or allocating on
 * no-op reconnects/duplicates.
 */
export function applyMessageMomentsStreamEvent(
  prev: ReadonlyMap<string, ReadonlyArray<SafeMessageMoment>>,
  event: ProvenanceMessageMomentsStreamEvent,
): ReadonlyMap<string, ReadonlyArray<SafeMessageMoment>> {
  if (event.kind === "snapshot") {
    const next = groupMessageMomentsByMessageId(event.moments);
    return areMessageMomentMapsEqual(prev, next) ? prev : next;
  }
  return mergeMessageMomentsMap(prev, event.moments);
}

const MAX_MESSAGE_MOMENT_QUERY_IDS = 500;

/**
 * Collects unique, bounded message/sent-message IDs for an open thread's single batched
 * `provenance.messageMoments` RPC query (omitting still-streaming assistant replies so no
 * extra RPCs fire during token streaming).
 */
export function collectSettledMomentMessageIds(
  candidates: ReadonlyArray<{
    readonly id: string;
    readonly streaming?: boolean | undefined;
    readonly pending?: boolean | undefined;
  }>,
): ReadonlyArray<string> {
  const unique: string[] = [];
  const seen = new Set<string>();
  // Walk from newest to oldest when capping at 500 so recent messages always stay covered.
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const candidate = candidates[index]!;
    if (candidate.streaming || candidate.pending) continue;
    const trimmed = candidate.id.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
    if (unique.length >= MAX_MESSAGE_MOMENT_QUERY_IDS) break;
  }
  unique.reverse();
  return unique;
}
