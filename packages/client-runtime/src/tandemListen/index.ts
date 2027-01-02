import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type {
  TandemListenLine,
  TandemListenStatus,
  TandemListenStreamEvent,
} from "@t3tools/contracts/tandemListen";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "../state/runtime.ts";

export const EMPTY_TANDEM_LISTEN_STATUS: TandemListenStatus = {
  available: false,
  active: false,
  threadId: null,
  startedAt: null,
  startedByClientId: null,
  recordingIds: [],
  firstSegment: null,
  lastSegment: null,
  lines: [],
  autoSend: true,
};

export function createTandemListenEnvironmentAtoms<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
) {
  const statusAtom = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "tandem-listen-status",
    tag: WS_METHODS.tandemListenStatus,
    staleTimeMs: 10_000,
    idleTtlMs: 60_000,
  });

  const eventsAtom = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "tandem-listen-events",
    tag: WS_METHODS.subscribeTandemListen,
    idleTtlMs: 30_000,
  });

  const start = createEnvironmentRpcCommand(runtime, {
    label: "tandem-listen-start",
    tag: WS_METHODS.tandemListenStart,
  });

  const stop = createEnvironmentRpcCommand(runtime, {
    label: "tandem-listen-stop",
    tag: WS_METHODS.tandemListenStop,
  });

  const cancel = createEnvironmentRpcCommand(runtime, {
    label: "tandem-listen-cancel",
    tag: WS_METHODS.tandemListenCancel,
  });

  return {
    statusAtom,
    eventsAtom,
    start,
    stop,
    cancel,
  };
}

export function resolveTandemListenStatus(
  eventResult: AsyncResult.AsyncResult<TandemListenStreamEvent, unknown> | null | undefined,
  statusResult?: AsyncResult.AsyncResult<TandemListenStatus, unknown> | null | undefined,
): TandemListenStatus {
  if (eventResult && AsyncResult.isSuccess(eventResult)) {
    return eventResult.value.status;
  }
  if (statusResult && AsyncResult.isSuccess(statusResult)) {
    return statusResult.value;
  }
  return EMPTY_TANDEM_LISTEN_STATUS;
}

export function formatTandemListenTranscript(lines: ReadonlyArray<TandemListenLine>): string {
  return lines
    .map((line) => line.text.trim())
    .filter((segment) => segment.length > 0)
    .join(" ");
}

export function mergeTandemTranscriptIntoDraft(currentDraft: string, transcript: string): string {
  const cleanTranscript = transcript.trim();
  if (cleanTranscript.length === 0) return currentDraft;
  const trimmedDraft = currentDraft.trimEnd();
  if (trimmedDraft.length === 0) return cleanTranscript;
  const separator = /\s$/.test(currentDraft) ? "" : " ";
  return `${currentDraft}${separator}${cleanTranscript}`;
}

export interface TandemListenThreadViewState {
  readonly available: boolean;
  /** True only when the server has a live Tandem mirror AND the user has not disabled it in Voice settings. */
  readonly visible: boolean;
  readonly listeningHere: boolean;
  readonly listeningElsewhere: boolean;
  readonly activeThreadId: ThreadId | null;
  readonly lines: ReadonlyArray<TandemListenLine>;
  readonly previewText: string;
  readonly lineCount: number;
  readonly lastLine: TandemListenLine | null;
  readonly autoSend: boolean;
}

export function deriveTandemListenThreadState(input: {
  readonly status: TandemListenStatus;
  readonly threadId: ThreadId | null;
  readonly enabled: boolean;
}): TandemListenThreadViewState {
  const { status, threadId, enabled } = input;
  const listeningHere = status.active && threadId !== null && status.threadId === threadId;
  const listeningElsewhere =
    status.active && status.threadId !== null && status.threadId !== threadId;
  const lines = listeningHere ? status.lines : [];
  return {
    available: status.available,
    visible: status.available && enabled && threadId !== null,
    listeningHere,
    listeningElsewhere,
    activeThreadId: status.active ? status.threadId : null,
    lines,
    previewText: formatTandemListenTranscript(lines),
    lineCount: lines.length,
    lastLine: lines.at(-1) ?? null,
    autoSend: status.autoSend,
  };
}

export interface StoppedTandemListenDraft {
  readonly eventKey: string;
  readonly text: string;
}

/**
 * Extracts a one-time composer draft insertion when a Tandem Listen session stops with
 * `sent: false` (user toggled auto-send off or pressed "Edit draft") on the given thread.
 */
export function extractStoppedTandemDraftForThread(
  event: TandemListenStreamEvent | null | undefined,
  threadId: ThreadId | null,
): StoppedTandemListenDraft | null {
  if (
    !event ||
    threadId === null ||
    event.type !== "session.stopped" ||
    !event.result.stopped ||
    event.result.sent ||
    event.result.threadId !== threadId
  ) {
    return null;
  }
  const text = event.result.text.trim();
  if (text.length === 0) return null;
  const segKey =
    event.result.lastSegment?.segmentId ??
    event.result.lastSegment?.at ??
    String(event.result.lineCount);
  return {
    eventKey: `${threadId}:${segKey}:${text.length}:${text.slice(-24)}`,
    text,
  };
}
