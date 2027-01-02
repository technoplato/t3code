import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export const TANDEM_LISTEN_STATE_FILE_NAME = "tandem-listen.json";
export const TANDEM_LISTEN_SCHEMA_VERSION = 1;

export const TandemListenSegmentRef = Schema.Struct({
  recordingId: Schema.NullOr(Schema.String),
  folder: Schema.NullOr(Schema.String),
  device: Schema.NullOr(Schema.String),
  segmentId: Schema.NullOr(Schema.String),
  index: Schema.NullOr(Schema.Int),
  startSeconds: Schema.NullOr(Schema.Number.check(Schema.isFinite())),
  at: Schema.NullOr(IsoDateTime),
  link: Schema.NullOr(Schema.String),
});
export type TandemListenSegmentRef = typeof TandemListenSegmentRef.Type;

export const TandemListenLine = Schema.Struct({
  id: TrimmedNonEmptyString,
  text: TrimmedNonEmptyString,
  speaker: Schema.NullOr(Schema.String),
  recordingId: Schema.NullOr(Schema.String),
  folder: Schema.NullOr(Schema.String),
  device: Schema.NullOr(Schema.String),
  segmentId: Schema.NullOr(Schema.String),
  index: Schema.NullOr(Schema.Int),
  startSeconds: Schema.NullOr(Schema.Number.check(Schema.isFinite())),
  at: IsoDateTime,
  link: Schema.NullOr(Schema.String),
});
export type TandemListenLine = typeof TandemListenLine.Type;

export const TandemListenStatus = Schema.Struct({
  available: Schema.Boolean,
  active: Schema.Boolean,
  threadId: Schema.NullOr(ThreadId),
  startedAt: Schema.NullOr(IsoDateTime),
  startedByClientId: Schema.NullOr(Schema.String),
  recordingIds: Schema.Array(Schema.String),
  firstSegment: Schema.NullOr(TandemListenSegmentRef),
  lastSegment: Schema.NullOr(TandemListenSegmentRef),
  lines: Schema.Array(TandemListenLine),
  autoSend: Schema.Boolean,
});
export type TandemListenStatus = typeof TandemListenStatus.Type;

export const TandemListenDiskSnapshot = Schema.Struct({
  schemaVersion: Schema.Literal(TANDEM_LISTEN_SCHEMA_VERSION),
  updatedAt: IsoDateTime,
  serverPid: Schema.Number.check(Schema.isInt()),
  active: Schema.Boolean,
  threadId: Schema.NullOr(ThreadId),
  startedAt: Schema.NullOr(IsoDateTime),
  startedByClientId: Schema.NullOr(Schema.String),
  recordingIds: Schema.Array(Schema.String),
  lineCount: NonNegativeInt,
});
export type TandemListenDiskSnapshot = typeof TandemListenDiskSnapshot.Type;

export const TandemListenStartInput = Schema.Struct({
  threadId: ThreadId,
  clientId: Schema.optionalKey(TrimmedNonEmptyString),
  autoSend: Schema.optionalKey(Schema.Boolean),
});
export type TandemListenStartInput = typeof TandemListenStartInput.Type;

export const TandemListenStopInput = Schema.Struct({
  threadId: Schema.optionalKey(ThreadId),
  clientId: Schema.optionalKey(TrimmedNonEmptyString),
  send: Schema.optionalKey(Schema.Boolean),
});
export type TandemListenStopInput = typeof TandemListenStopInput.Type;

export const TandemListenStopResult = Schema.Struct({
  stopped: Schema.Boolean,
  sent: Schema.Boolean,
  stopId: Schema.optionalKey(TrimmedNonEmptyString),
  targetClientId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  threadId: Schema.NullOr(ThreadId),
  text: Schema.String,
  lineCount: NonNegativeInt,
  messageId: Schema.NullOr(MessageId),
  runId: Schema.NullOr(RunId),
  firstSegment: Schema.NullOr(TandemListenSegmentRef),
  lastSegment: Schema.NullOr(TandemListenSegmentRef),
});
export type TandemListenStopResult = typeof TandemListenStopResult.Type;

export const TandemListenCancelInput = Schema.Struct({
  threadId: Schema.optionalKey(ThreadId),
});
export type TandemListenCancelInput = typeof TandemListenCancelInput.Type;

export const TandemListenCancelResult = Schema.Struct({
  cancelled: Schema.Boolean,
  threadId: Schema.NullOr(ThreadId),
  discardedLines: NonNegativeInt,
});
export type TandemListenCancelResult = typeof TandemListenCancelResult.Type;

export const TandemListenStatusInput = Schema.Struct({});
export type TandemListenStatusInput = typeof TandemListenStatusInput.Type;

export const TandemListenStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    status: TandemListenStatus,
  }),
  Schema.Struct({
    type: Schema.Literal("line.appended"),
    threadId: ThreadId,
    line: TandemListenLine,
    status: TandemListenStatus,
  }),
  Schema.Struct({
    type: Schema.Literal("line.revised"),
    threadId: ThreadId,
    line: TandemListenLine,
    status: TandemListenStatus,
  }),
  Schema.Struct({
    type: Schema.Literal("session.stopped"),
    result: TandemListenStopResult,
    status: TandemListenStatus,
  }),
  Schema.Struct({
    type: Schema.Literal("session.cancelled"),
    result: TandemListenCancelResult,
    status: TandemListenStatus,
  }),
]);
export type TandemListenStreamEvent = typeof TandemListenStreamEvent.Type;

export class TandemListenError extends Schema.TaggedError<TandemListenError>()(
  "TandemListenError",
  {
    reason: Schema.Literals(["unavailable", "thread-not-found", "not-active", "send-failed"]),
    threadId: Schema.optionalKey(ThreadId),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "unavailable":
        return "Tandem Listen is unavailable on this machine (no live Tandem recording found).";
      case "thread-not-found":
        return "The target thread was not found.";
      case "not-active":
        return "Tandem Listen is not active.";
      case "send-failed":
        return "Failed to send the captured Tandem Listen transcript.";
    }
  }
}
