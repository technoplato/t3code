import type { Moment, Provenance, Span } from "@t3tools/contracts/provenance";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";

export const REDACTED_PROVENANCE_THREAD_LINK = "t3-thread://redacted";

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
  const trimmed = candidate?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

export function provenanceLineageLabel(entry: Provenance): string | null {
  if (entry.ancestorChain.length === 0) return null;
  return entry.ancestorChain
    .map((node) => node.title.trim())
    .filter((title) => title.length > 0)
    .join(" → ");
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
