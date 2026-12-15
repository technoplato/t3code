import * as Effect from "effect/Effect";

import { runtime } from "../lib/runtime";
import * as ClientTracer from "./clientTracer";

export type PerfTelemetryValue = string | number | boolean;

export type ThreadSwitchTrigger =
  | "initial"
  | "sidebar"
  | "history-menu"
  | "command-palette"
  | "recent-switcher"
  | "back-forward"
  | "shortcut"
  | "other";

export type ThreadCacheState = "memory-warm" | "idb-cached" | "cold";

export type ThreadOpeningMode = "end" | "saved-mid-thread" | "last-user-message" | "jump";

export interface PerfTelemetryRecord {
  readonly timestamp: string;
  readonly name: string;
  readonly durationMs: number;
  readonly attributes: Readonly<Record<string, PerfTelemetryValue>>;
}

export interface PerfMetricBucketSummary {
  readonly count: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}

export interface PerfTelemetryInspector {
  readonly events: ReadonlyArray<PerfTelemetryRecord>;
  readonly summarize: () => Readonly<Record<string, PerfMetricBucketSummary>>;
  readonly clear: () => void;
}

declare global {
  interface Window {
    __T3_PERF_TELEMETRY__?: PerfTelemetryInspector;
  }
}

const MAX_RING_EVENTS = 200;
const INTENT_MAX_AGE_MS = 2_000;
const TRANSITION_SETTLE_TIMEOUT_MS = 5_000;

interface SwitchIntent {
  readonly trigger: ThreadSwitchTrigger;
  readonly targetKey: string | null;
  readonly startedAtMs: number;
}

interface ActiveThreadTransition {
  readonly threadKey: string;
  readonly isInitial: boolean;
  readonly trigger: ThreadSwitchTrigger;
  readonly startedAtMs: number;
  readonly routeCommitAtMs: number;
  readonly cacheState: ThreadCacheState;
  dataReadyAtMs: number | null;
  firstPaintAtMs: number | null;
  positionedAtMs: number | null;
  rowCount: number;
  visibleItemCount: number;
  openingMode: ThreadOpeningMode;
  workLogScrollHeight: string;
  toolCallVisibility: string;
  thinkingVisibility: string;
  longTaskCount: number;
  maxLongTaskMs: number;
  fallbackTimer: ReturnType<typeof setTimeout> | null;
  emitted: boolean;
}

interface AppBootState {
  readonly milestones: Record<string, number>;
  surface: "desktop" | "web";
  initialRoute: string | null;
  coldCache: boolean | null;
  shellThreadCount: number | null;
  fallbackTimer: ReturnType<typeof setTimeout> | null;
  emitted: boolean;
}

const APP_BOOT_FALLBACK_TIMEOUT_MS = 10_000;

const ring: PerfTelemetryRecord[] = [];
let pendingIntent: SwitchIntent | null = null;
let activeTransition: ActiveThreadTransition | null = null;
let hasCompletedAnyThread = false;
let longTaskObserverStarted = false;

const appBoot: AppBootState = {
  milestones: {},
  surface: "web",
  initialRoute: null,
  coldCache: null,
  shellThreadCount: null,
  fallbackTimer: null,
  emitted: false,
};

export function getPerfTelemetryEvents(): ReadonlyArray<PerfTelemetryRecord> {
  return ring;
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function roundMs(value: number): number {
  return Math.max(0, Math.round(value * 100) / 100);
}

export function percentile(sortedValues: ReadonlyArray<number>, p: number): number {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1),
  );
  return sortedValues[idx] ?? 0;
}

export function summarizePerfRecords(
  records: ReadonlyArray<PerfTelemetryRecord>,
): Readonly<Record<string, PerfMetricBucketSummary>> {
  const buckets = new Map<string, number[]>();
  const add = (key: string, durationMs: number) => {
    const list = buckets.get(key);
    if (list) list.push(durationMs);
    else buckets.set(key, [durationMs]);
  };
  for (const record of records) {
    add(record.name, record.durationMs);
    const trigger = record.attributes["t3.perf.trigger"];
    if (typeof trigger === "string" && trigger.length > 0) {
      add(`${record.name}:${trigger}`, record.durationMs);
    }
  }
  const summary: Record<string, PerfMetricBucketSummary> = {};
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

function ensureLongTaskObserver(): void {
  if (longTaskObserverStarted || typeof PerformanceObserver === "undefined") return;
  longTaskObserverStarted = true;
  try {
    const supported = PerformanceObserver.supportedEntryTypes;
    if (!Array.isArray(supported) || !supported.includes("longtask")) return;
    const observer = new PerformanceObserver((list) => {
      if (!activeTransition || activeTransition.emitted) return;
      for (const entry of list.getEntries()) {
        if (entry.startTime + entry.duration < activeTransition.startedAtMs) continue;
        activeTransition.longTaskCount += 1;
        if (entry.duration > activeTransition.maxLongTaskMs) {
          activeTransition.maxLongTaskMs = entry.duration;
        }
      }
    });
    observer.observe({ type: "longtask", buffered: false });
  } catch {
    // Some browsers and test environments do not support longtask observation.
  }
}

function ensureInspectorInstalled(): void {
  if (typeof window === "undefined") return;
  window.__T3_PERF_TELEMETRY__ ??= {
    get events() {
      return ring;
    },
    summarize: () => summarizePerfRecords(ring),
    clear: () => {
      ring.length = 0;
    },
  };
}

function emitPerfSpan(
  name: string,
  durationMs: number,
  rawAttributes: Record<string, PerfTelemetryValue | null | undefined>,
): void {
  const attributes: Record<string, PerfTelemetryValue> = {
    "t3.perf.duration_ms": roundMs(durationMs),
  };
  for (const [key, value] of Object.entries(rawAttributes)) {
    if (value !== undefined && value !== null) {
      attributes[key] = value;
    }
  }

  ensureInspectorInstalled();
  ring.push({
    timestamp: new Date().toISOString(),
    name,
    durationMs: roundMs(durationMs),
    attributes,
  });
  if (ring.length > MAX_RING_EVENTS) {
    ring.splice(0, ring.length - MAX_RING_EVENTS);
  }

  if (ClientTracer.hasDelegate()) {
    runtime.runFork(Effect.void.pipe(Effect.withSpan(name, { attributes })));
  }
}

function readEagerScriptStats(): { readonly count: number; readonly decodedBytes: number } {
  if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") {
    return { count: 0, decodedBytes: 0 };
  }
  try {
    let count = 0;
    let decodedBytes = 0;
    for (const entry of performance.getEntriesByType("resource")) {
      const res = entry as PerformanceResourceTiming;
      if (res.initiatorType === "script" || res.name.endsWith(".js")) {
        count += 1;
        decodedBytes += res.decodedBodySize || res.encodedBodySize || 0;
      }
    }
    return { count, decodedBytes };
  } catch {
    return { count: 0, decodedBytes: 0 };
  }
}

function readBootstrapMarkMs(): number | undefined {
  if (typeof performance === "undefined" || typeof performance.getEntriesByName !== "function") {
    return undefined;
  }
  try {
    const entry = performance.getEntriesByName("t3:bootstrap", "mark")[0];
    return entry ? roundMs(entry.startTime) : undefined;
  } catch {
    return undefined;
  }
}

function isThreadPathname(pathname: string | null): boolean {
  if (!pathname) return false;
  const trimmed = pathname.replace(/^\/+|\/+$/g, "");
  if (!trimmed) return false;
  const parts = trimmed.split("/");
  return (
    parts.length >= 2 &&
    parts[0] !== "settings" &&
    parts[0] !== "usage" &&
    parts[0] !== "pull-requests" &&
    parts[0] !== "pair" &&
    parts[0] !== "guest"
  );
}

function emitAppBootSpan(
  at: number,
  reason: "first-thread-paint" | "shell-live" | "timeout",
): void {
  if (appBoot.emitted) return;
  appBoot.emitted = true;
  if (appBoot.fallbackTimer !== null) {
    clearTimeout(appBoot.fallbackTimer);
    appBoot.fallbackTimer = null;
  }
  const scripts = readEagerScriptStats();
  const bootstrapMs = appBoot.milestones.bootstrap ?? readBootstrapMarkMs();
  emitPerfSpan("perf.app.open", at, {
    "t3.perf.surface": appBoot.surface,
    "t3.perf.initial_route": appBoot.initialRoute,
    "t3.perf.cold_cache": appBoot.coldCache,
    "t3.perf.shell_thread_count": appBoot.shellThreadCount,
    "t3.perf.bootstrap_ms": bootstrapMs,
    "t3.perf.main_ms": appBoot.milestones.main,
    "t3.perf.auth_gate_ms": appBoot.milestones["auth-gate-resolved"],
    "t3.perf.react_mount_ms": appBoot.milestones["react-mounted"],
    "t3.perf.shell_cached_ms": appBoot.milestones["shell-cached"],
    "t3.perf.shell_live_ms": appBoot.milestones["shell-live"],
    "t3.perf.first_thread_paint_ms": appBoot.milestones["first-thread-paint"],
    "t3.perf.eager_script_count": scripts.count,
    "t3.perf.eager_script_decoded_bytes": scripts.decodedBytes,
    "t3.perf.boot_complete_reason": reason,
  });
}

export function markAppBootMilestone(
  milestone:
    | "bootstrap"
    | "main"
    | "auth-gate-resolved"
    | "react-mounted"
    | "shell-cached"
    | "shell-live"
    | "first-thread-paint",
  details?: {
    readonly surface?: "desktop" | "web";
    readonly initialRoute?: string;
    readonly coldCache?: boolean;
    readonly shellThreadCount?: number;
  },
): void {
  ensureInspectorInstalled();
  const at = roundMs(nowMs());
  if (appBoot.milestones[milestone] === undefined) {
    appBoot.milestones[milestone] = at;
  }
  if (details?.surface !== undefined) appBoot.surface = details.surface;
  if (details?.initialRoute !== undefined && appBoot.initialRoute === null) {
    appBoot.initialRoute = details.initialRoute;
  }
  if (details?.coldCache !== undefined && appBoot.coldCache === null) {
    appBoot.coldCache = details.coldCache;
  }
  if (details?.shellThreadCount !== undefined) {
    appBoot.shellThreadCount = details.shellThreadCount;
  }

  if (milestone === "main" && !appBoot.emitted && appBoot.fallbackTimer === null) {
    appBoot.fallbackTimer = setTimeout(() => {
      emitAppBootSpan(roundMs(nowMs()), "timeout");
    }, APP_BOOT_FALLBACK_TIMEOUT_MS);
  }

  if (milestone === "first-thread-paint") {
    emitAppBootSpan(at, "first-thread-paint");
  } else if (milestone === "shell-live" && !isThreadPathname(appBoot.initialRoute)) {
    emitAppBootSpan(at, "shell-live");
  }
}

export function markThreadSwitchIntent(
  trigger: ThreadSwitchTrigger,
  targetKey?: string | null,
): void {
  pendingIntent = {
    trigger,
    targetKey: targetKey ?? null,
    startedAtMs: nowMs(),
  };
}

function finalizeTransition(transition: ActiveThreadTransition, reason: "positioned" | "timeout") {
  if (transition.emitted) return;
  transition.emitted = true;
  if (transition.fallbackTimer !== null) {
    clearTimeout(transition.fallbackTimer);
    transition.fallbackTimer = null;
  }
  const endAt =
    transition.positionedAtMs ?? transition.firstPaintAtMs ?? transition.dataReadyAtMs ?? nowMs();
  const totalMs = Math.max(0, endAt - transition.startedAtMs);
  const name = transition.isInitial ? "perf.thread.open" : "perf.thread.switch";
  hasCompletedAnyThread = true;

  emitPerfSpan(name, totalMs, {
    "t3.perf.trigger": transition.trigger,
    "t3.perf.cache_state": transition.cacheState,
    "t3.perf.opening_mode": transition.openingMode,
    "t3.perf.intent_to_route_ms": roundMs(
      Math.max(0, transition.routeCommitAtMs - transition.startedAtMs),
    ),
    "t3.perf.data_ready_ms":
      transition.dataReadyAtMs === null
        ? undefined
        : roundMs(Math.max(0, transition.dataReadyAtMs - transition.startedAtMs)),
    "t3.perf.first_paint_ms":
      transition.firstPaintAtMs === null
        ? undefined
        : roundMs(Math.max(0, transition.firstPaintAtMs - transition.startedAtMs)),
    "t3.perf.scroll_settled_ms":
      transition.positionedAtMs === null
        ? undefined
        : roundMs(Math.max(0, transition.positionedAtMs - transition.startedAtMs)),
    "t3.perf.row_count": transition.rowCount,
    "t3.perf.visible_item_count": transition.visibleItemCount,
    "t3.perf.work_log_scroll_height": transition.workLogScrollHeight,
    "t3.perf.tool_call_visibility": transition.toolCallVisibility,
    "t3.perf.thinking_visibility": transition.thinkingVisibility,
    "t3.perf.long_task_count": transition.longTaskCount,
    "t3.perf.max_long_task_ms": roundMs(transition.maxLongTaskMs),
    "t3.perf.settle_reason": reason,
  });

  if (transition.isInitial) {
    markAppBootMilestone("first-thread-paint");
  }
}

export function beginThreadTransition(input: {
  readonly threadKey: string;
  readonly cacheState: ThreadCacheState;
  readonly openingMode: ThreadOpeningMode;
  readonly rowCount: number;
  readonly visibleItemCount: number;
  readonly workLogScrollHeight: string;
  readonly toolCallVisibility: string;
  readonly thinkingVisibility: string;
}): void {
  ensureInspectorInstalled();
  ensureLongTaskObserver();
  const routeCommitAtMs = nowMs();

  if (
    activeTransition &&
    activeTransition.threadKey === input.threadKey &&
    !activeTransition.emitted
  ) {
    return;
  }
  if (activeTransition && !activeTransition.emitted && activeTransition.fallbackTimer !== null) {
    clearTimeout(activeTransition.fallbackTimer);
  }

  let trigger: ThreadSwitchTrigger = hasCompletedAnyThread ? "other" : "initial";
  let startedAtMs = routeCommitAtMs;
  if (pendingIntent !== null && routeCommitAtMs - pendingIntent.startedAtMs <= INTENT_MAX_AGE_MS) {
    if (pendingIntent.targetKey === null || pendingIntent.targetKey === input.threadKey) {
      trigger = pendingIntent.trigger;
      startedAtMs = pendingIntent.startedAtMs;
      pendingIntent = null;
    }
  }

  const transition: ActiveThreadTransition = {
    threadKey: input.threadKey,
    isInitial: !hasCompletedAnyThread && trigger === "initial",
    trigger,
    startedAtMs,
    routeCommitAtMs,
    cacheState: input.cacheState,
    dataReadyAtMs: input.rowCount > 0 ? routeCommitAtMs : null,
    firstPaintAtMs: null,
    positionedAtMs: null,
    rowCount: input.rowCount,
    visibleItemCount: input.visibleItemCount,
    openingMode: input.openingMode,
    workLogScrollHeight: input.workLogScrollHeight,
    toolCallVisibility: input.toolCallVisibility,
    thinkingVisibility: input.thinkingVisibility,
    longTaskCount: 0,
    maxLongTaskMs: 0,
    fallbackTimer: null,
    emitted: false,
  };
  transition.fallbackTimer = setTimeout(() => {
    if (activeTransition === transition) {
      finalizeTransition(transition, "timeout");
    }
  }, TRANSITION_SETTLE_TIMEOUT_MS);
  activeTransition = transition;
}

export function markThreadTransitionPainted(input: {
  readonly threadKey: string;
  readonly rowCount: number;
  readonly visibleItemCount: number;
  readonly openingMode?: ThreadOpeningMode;
}): void {
  const transition = activeTransition;
  if (!transition || transition.emitted || transition.threadKey !== input.threadKey) return;
  const at = nowMs();
  if (transition.dataReadyAtMs === null && input.rowCount > 0) {
    transition.dataReadyAtMs = at;
  }
  transition.rowCount = Math.max(transition.rowCount, input.rowCount);
  transition.visibleItemCount = Math.max(transition.visibleItemCount, input.visibleItemCount);
  if (input.openingMode !== undefined) {
    transition.openingMode = input.openingMode;
  }
  if (transition.firstPaintAtMs === null && input.rowCount > 0) {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (
          activeTransition === transition &&
          !transition.emitted &&
          transition.firstPaintAtMs === null
        ) {
          transition.firstPaintAtMs = nowMs();
          if (transition.positionedAtMs !== null) {
            finalizeTransition(transition, "positioned");
          }
        }
      });
    } else {
      transition.firstPaintAtMs = at;
    }
  }
}

export function markThreadTransitionPositioned(input: {
  readonly threadKey: string;
  readonly rowCount: number;
  readonly visibleItemCount: number;
}): void {
  const transition = activeTransition;
  if (!transition || transition.emitted || transition.threadKey !== input.threadKey) return;
  const at = nowMs();
  if (transition.dataReadyAtMs === null) {
    transition.dataReadyAtMs = at;
  }
  transition.rowCount = Math.max(transition.rowCount, input.rowCount);
  transition.visibleItemCount = Math.max(transition.visibleItemCount, input.visibleItemCount);
  transition.positionedAtMs = at;
  if (transition.firstPaintAtMs !== null || typeof requestAnimationFrame !== "function") {
    transition.firstPaintAtMs ??= at;
    finalizeTransition(transition, "positioned");
  } else {
    requestAnimationFrame(() => {
      if (activeTransition === transition && !transition.emitted) {
        transition.firstPaintAtMs ??= nowMs();
        finalizeTransition(transition, "positioned");
      }
    });
  }
}

export function __resetPerfTelemetryForTests(): void {
  if (activeTransition?.fallbackTimer != null) {
    clearTimeout(activeTransition.fallbackTimer);
  }
  if (appBoot.fallbackTimer !== null) {
    clearTimeout(appBoot.fallbackTimer);
    appBoot.fallbackTimer = null;
  }
  ring.length = 0;
  pendingIntent = null;
  activeTransition = null;
  hasCompletedAnyThread = false;
  for (const key of Object.keys(appBoot.milestones)) {
    delete appBoot.milestones[key];
  }
  appBoot.surface = "web";
  appBoot.initialRoute = null;
  appBoot.coldCache = null;
  appBoot.shellThreadCount = null;
  appBoot.emitted = false;
}
