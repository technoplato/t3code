export const REASONING_MIN_DURATION_MS = 1_000;
export const REASONING_GAP_THRESHOLD_MS = 30_000;

export interface ReasoningTimelineInput {
  readonly startedAtMs: number | null;
  readonly completedAtMs: number | null;
  /** Optional fallback timestamp (e.g. `updatedAt`) used for display clock only when `startedAtMs` is absent. */
  readonly fallbackAtMs?: number | null;
  readonly live: boolean;
}

export interface ReasoningThoughtMeta {
  /** Wall-clock timestamp (epoch ms) to display with seconds, or null if unknown. */
  readonly clockAtMs: number | null;
  /** Completed duration in ms (>= 1000ms), or null while live, missing, skewed, or sub-second. */
  readonly durationMs: number | null;
  /** Pause from previous completed thought to this thought's start (>= 30s), or null. */
  readonly gapBeforeMs: number | null;
  /** Whether this thought is actively streaming / in progress. */
  readonly live: boolean;
}

function toValidEpochMs(ms: number | null | undefined): number | null {
  return typeof ms === "number" && Number.isFinite(ms) ? ms : null;
}

export function parseReasoningTimestampMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Derives quiet per-thought clock, duration, and pacing-gap metadata for a sequence
 * of reasoning items (single or consecutive). Pure epoch-ms math; clients own formatting.
 */
export function deriveReasoningThoughtMeta(
  thoughts: ReadonlyArray<ReasoningTimelineInput>,
): ReadonlyArray<ReasoningThoughtMeta> {
  return thoughts.map((thought, index) => {
    const startedAtMs = toValidEpochMs(thought.startedAtMs);
    const completedAtMs = toValidEpochMs(thought.completedAtMs);
    const fallbackAtMs = toValidEpochMs(thought.fallbackAtMs);
    const clockAtMs = startedAtMs ?? fallbackAtMs;

    let durationMs: number | null = null;
    if (!thought.live && startedAtMs !== null && completedAtMs !== null) {
      const elapsed = completedAtMs - startedAtMs;
      if (elapsed >= REASONING_MIN_DURATION_MS) {
        durationMs = elapsed;
      }
    }

    let gapBeforeMs: number | null = null;
    if (index > 0 && startedAtMs !== null) {
      const previous = thoughts[index - 1]!;
      const previousCompletedAtMs = toValidEpochMs(previous.completedAtMs);
      if (!previous.live && previousCompletedAtMs !== null) {
        const gap = startedAtMs - previousCompletedAtMs;
        if (gap >= REASONING_GAP_THRESHOLD_MS) {
          gapBeforeMs = gap;
        }
      }
    }

    return {
      clockAtMs,
      durationMs,
      gapBeforeMs,
      live: thought.live,
    };
  });
}
