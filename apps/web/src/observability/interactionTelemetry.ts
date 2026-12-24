import * as Effect from "effect/Effect";

import { runtime } from "../lib/runtime";
import * as ClientTracer from "./clientTracer";

export type InteractionTelemetryValue = string | number | boolean;

export interface InteractionTelemetryEvent {
  readonly timestamp: string;
  readonly name: string;
  readonly attributes: Readonly<Record<string, InteractionTelemetryValue>>;
}

declare global {
  interface Window {
    __T3_INTERACTION_TELEMETRY__?: InteractionTelemetryEvent[];
  }
}

const MAX_RING_BUFFER_EVENTS = 120;

/**
 * Compact, privacy-safe descriptor for a DOM element involved in focus/keyboard routing
 * (never includes element text content or user input values).
 */
export function describeElementForTelemetry(target: EventTarget | null | undefined): string {
  if (target === null || target === undefined) return "null";
  if (target === window) return "window";
  if (target === document) return "document";
  if (!(target instanceof Element)) return "non-element";
  const tag = target.tagName.toLowerCase();
  const role = target.getAttribute("role");
  const slot = target.getAttribute("data-slot");
  const isHistoryMenu = target.hasAttribute("data-thread-history-menu");
  const isContentEditable =
    target instanceof HTMLElement &&
    (target.isContentEditable || target.getAttribute("contenteditable") === "true");
  const parts: string[] = [tag];
  if (role) parts.push(`[role=${role}]`);
  if (slot) parts.push(`[slot=${slot}]`);
  if (isHistoryMenu) parts.push("[thread-history-menu]");
  if (isContentEditable) parts.push("[contenteditable]");
  return parts.join("");
}

/**
 * Records a lightweight interaction diagnostic event:
 * 1. Appends to a bounded in-memory ring buffer (`window.__T3_INTERACTION_TELEMETRY__`) for live inspection.
 * 2. When client OTLP tracing is active, emits an Effect span exported to the server's `server.trace.ndjson`.
 */
export function recordInteractionTelemetry(
  name: string,
  rawAttributes: Record<string, InteractionTelemetryValue | null | undefined>,
): void {
  const attributes: Record<string, InteractionTelemetryValue> = {};
  for (const [key, value] of Object.entries(rawAttributes)) {
    if (value !== undefined && value !== null) {
      attributes[key] = value;
    }
  }

  if (typeof window !== "undefined") {
    const buffer = (window.__T3_INTERACTION_TELEMETRY__ ??= []);
    buffer.push({
      timestamp: new Date().toISOString(),
      name,
      attributes,
    });
    if (buffer.length > MAX_RING_BUFFER_EVENTS) {
      buffer.splice(0, buffer.length - MAX_RING_BUFFER_EVENTS);
    }
  }

  if (ClientTracer.hasDelegate()) {
    runtime.runFork(Effect.void.pipe(Effect.withSpan(name, { attributes })));
  }
}
