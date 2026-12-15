export type MobilePerfValue = string | number | boolean;

export type MobileThreadOpenSource = "preopen" | "workspace-select" | "other";

export interface MobilePerfRecord {
  readonly timestamp: string;
  readonly name: string;
  readonly durationMs: number;
  readonly attributes: Readonly<Record<string, MobilePerfValue>>;
}

export interface MobilePerfBucketSummary {
  readonly count: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}

export interface MobilePerfInspector {
  readonly events: ReadonlyArray<MobilePerfRecord>;
  readonly summarize: () => Readonly<Record<string, MobilePerfBucketSummary>>;
  readonly clear: () => void;
}

declare global {
  var __T3_MOBILE_PERF__: MobilePerfInspector | undefined;
}

const MAX_RING_EVENTS = 200;
const INTENT_MAX_AGE_MS = 10_000;

interface PendingThreadOpen {
  readonly threadKey: string;
  readonly source: MobileThreadOpenSource;
  readonly startedAtMs: number;
}

const ring: MobilePerfRecord[] = [];
const bootMilestones: Record<string, number> = {};
let bootOriginMs: number | null = null;
let bootPlatform: string | null = null;
let bootIsPad: boolean | null = null;
let bootEmitted = false;
let pendingOpen: PendingThreadOpen | null = null;
let lastVisibleThreadKey: string | null = null;
let hasShownAnyThread = false;

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function roundMs(value: number): number {
  return Math.max(0, Math.round(value * 100) / 100);
}

function percentile(sortedValues: ReadonlyArray<number>, p: number): number {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1),
  );
  return sortedValues[idx] ?? 0;
}

export function summarizeMobilePerfRecords(
  records: ReadonlyArray<MobilePerfRecord>,
): Readonly<Record<string, MobilePerfBucketSummary>> {
  const buckets = new Map<string, number[]>();
  const add = (key: string, durationMs: number) => {
    const list = buckets.get(key);
    if (list) list.push(durationMs);
    else buckets.set(key, [durationMs]);
  };
  for (const record of records) {
    add(record.name, record.durationMs);
    const source = record.attributes["t3.perf.source"];
    if (typeof source === "string" && source.length > 0) {
      add(`${record.name}:${source}`, record.durationMs);
    }
  }
  const summary: Record<string, MobilePerfBucketSummary> = {};
  for (const [key, values] of buckets) {
    values.sort((a, b) => a - b);
    summary[key] = {
      count: values.length,
      p50Ms: roundMs(percentile(values, 50)),
      p95Ms: roundMs(percentile(values, 95)),
      maxMs: roundMs(values[values.length - 1] ?? 0),
    };
  }
  return summary;
}

function ensureInspectorInstalled(): void {
  globalThis.__T3_MOBILE_PERF__ ??= {
    get events() {
      return ring;
    },
    summarize: () => summarizeMobilePerfRecords(ring),
    clear: () => {
      ring.length = 0;
    },
  };
}

function recordPerf(
  name: string,
  durationMs: number,
  rawAttributes: Record<string, MobilePerfValue | null | undefined>,
): void {
  ensureInspectorInstalled();
  const attributes: Record<string, MobilePerfValue> = {
    "t3.perf.duration_ms": roundMs(durationMs),
  };
  for (const [key, value] of Object.entries(rawAttributes)) {
    if (value !== undefined && value !== null) {
      attributes[key] = value;
    }
  }
  ring.push({
    timestamp: new Date().toISOString(),
    name,
    durationMs: roundMs(durationMs),
    attributes,
  });
  if (ring.length > MAX_RING_EVENTS) {
    ring.splice(0, ring.length - MAX_RING_EVENTS);
  }
}

export function getMobilePerfEvents(): ReadonlyArray<MobilePerfRecord> {
  return ring;
}

export function markMobileBootMilestone(
  milestone: "startup-eval" | "catalog-ready" | "early-startup-done" | "splash-hidden",
  details?: {
    readonly platform?: string;
    readonly isPad?: boolean;
  },
): void {
  ensureInspectorInstalled();
  const now = nowMs();
  if (bootOriginMs === null) {
    bootOriginMs = now;
  }
  if (details?.platform !== undefined) bootPlatform = details.platform;
  if (details?.isPad !== undefined) bootIsPad = details.isPad;
  const elapsed = roundMs(now - bootOriginMs);
  if (bootMilestones[milestone] === undefined) {
    bootMilestones[milestone] = elapsed;
  }
  if (milestone === "splash-hidden" && !bootEmitted) {
    bootEmitted = true;
    recordPerf("perf.mobile.app.open", elapsed, {
      "t3.perf.platform": bootPlatform,
      "t3.perf.is_pad": bootIsPad,
      "t3.perf.catalog_ready_ms": bootMilestones["catalog-ready"],
      "t3.perf.early_startup_ms": bootMilestones["early-startup-done"],
      "t3.perf.splash_hidden_ms": elapsed,
    });
  }
}

export function markMobileThreadOpenIntent(
  threadKey: string,
  source: MobileThreadOpenSource,
): void {
  ensureInspectorInstalled();
  pendingOpen = {
    threadKey,
    source,
    startedAtMs: nowMs(),
  };
}

export function markMobileThreadVisible(input: {
  readonly threadKey: string;
  readonly rowCount: number;
}): void {
  ensureInspectorInstalled();
  if (lastVisibleThreadKey === input.threadKey) return;
  lastVisibleThreadKey = input.threadKey;

  const now = nowMs();
  let source: MobileThreadOpenSource = "other";
  let durationMs = 0;
  if (
    pendingOpen !== null &&
    pendingOpen.threadKey === input.threadKey &&
    now - pendingOpen.startedAtMs <= INTENT_MAX_AGE_MS
  ) {
    source = pendingOpen.source;
    durationMs = Math.max(0, now - pendingOpen.startedAtMs);
    pendingOpen = null;
  }
  const isInitial = !hasShownAnyThread;
  hasShownAnyThread = true;

  recordPerf(isInitial ? "perf.mobile.thread.open" : "perf.mobile.thread.switch", durationMs, {
    "t3.perf.source": source,
    "t3.perf.row_count": input.rowCount,
    "t3.perf.platform": bootPlatform,
    "t3.perf.is_pad": bootIsPad,
  });
}

export function __resetMobilePerfTelemetryForTests(): void {
  ring.length = 0;
  for (const key of Object.keys(bootMilestones)) {
    delete bootMilestones[key];
  }
  bootOriginMs = null;
  bootPlatform = null;
  bootIsPad = null;
  bootEmitted = false;
  pendingOpen = null;
  lastVisibleThreadKey = null;
  hasShownAnyThread = false;
}
