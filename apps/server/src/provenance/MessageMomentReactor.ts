import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import {
  PROVENANCE_SCHEMA_VERSION,
  type MessageMoment,
  type MomentKind,
} from "@t3tools/contracts/provenance";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import * as ProvenanceStore from "./ProvenanceStore.ts";
import * as TandemLive from "./TandemLive.ts";

const MAX_SEEN_KEYS = 4096;

interface MomentCaptureTarget {
  readonly kind: MomentKind;
  readonly threadId: ThreadId;
  readonly messageId: string;
}

/**
 * Maps committed domain events to moment capture targets: human user sends (excluding automated
 * wakes), finished non-empty assistant replies, and completed `message_user` captain replies.
 */
export function extractMomentCaptureTarget(
  event: OrchestrationV2DomainEvent,
): MomentCaptureTarget | null {
  if (event.type === "message.updated") {
    const message = event.payload;
    if (message.role === "user") {
      if (
        message.createdBy !== "user" ||
        message.delegatedCompletion !== undefined ||
        message.notification !== undefined ||
        message.idleCompaction !== undefined ||
        message.scheduledTaskId !== undefined
      ) {
        return null;
      }
      if (message.text.trim().length === 0 && message.attachments.length === 0) {
        return null;
      }
      return {
        kind: "sent",
        threadId: event.threadId,
        messageId: message.id,
      };
    }

    if (message.role === "assistant") {
      if (message.streaming) return null;
      if (message.text.trim().length === 0 && message.attachments.length === 0) {
        return null;
      }
      return {
        kind: "received",
        threadId: event.threadId,
        messageId: message.id,
      };
    }

    return null;
  }

  if (
    event.type === "turn-item.updated" &&
    event.payload.type === "dynamic_tool" &&
    event.payload.status === "completed"
  ) {
    const sentText = sentMessageFromToolItem(event.payload);
    if (sentText === undefined || sentText.trim().length === 0) {
      return null;
    }
    return {
      kind: "received",
      threadId: event.threadId,
      messageId: event.payload.id,
    };
  }

  return null;
}

/**
 * Non-blocking post-commit reactor subscribing to `OrchestratorV2.streamDomainEvents` (`forkParked`)
 * so every sent human message, finished assistant reply, and captain `message_user` reply records
 * all ongoing Tandem recordings from `TandemLive`'s O(1) in-memory cache with zero added latency
 * on `message.dispatch`, streaming, or turn execution (`#5205`).
 */
export class MessageMomentReactor extends Context.Service<
  MessageMomentReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handleEvent: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/provenance/MessageMomentReactor") {}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const tandemLive = yield* TandemLive.TandemLive;
  const store = yield* ProvenanceStore.ProvenanceStore;

  const seenKeys = new Set<string>();

  const rememberSeen = (key: string): boolean => {
    if (seenKeys.has(key)) return false;
    seenKeys.add(key);
    if (seenKeys.size > MAX_SEEN_KEYS) {
      const oldest = seenKeys.values().next().value;
      if (oldest !== undefined) {
        seenKeys.delete(oldest);
      }
    }
    return true;
  };

  const handleEvent: MessageMomentReactor["Service"]["handleEvent"] = Effect.fnUntraced(
    function* (event) {
      const target = extractMomentCaptureTarget(event);
      if (target === null) return;

      const dedupeKey = `${target.kind}:${target.messageId}`;
      if (seenKeys.has(dedupeKey)) return;

      // Pure O(1) in-memory read (0 disk I/O, 0 forks).
      const liveRecordings = yield* tandemLive.currentRecordings;
      if (liveRecordings.length === 0) {
        rememberSeen(dedupeKey);
        return;
      }

      const capturedAt = DateTime.formatIso(yield* DateTime.now);
      const rows: MessageMoment[] = liveRecordings.map((recording) => ({
        id: `moment:${target.kind}:${target.messageId}:${recording.recordingId}`,
        schemaVersion: PROVENANCE_SCHEMA_VERSION,
        kind: target.kind,
        threadId: target.threadId,
        messageId: target.messageId,
        recordingId: recording.recordingId,
        recordingNumber: recording.recordingNumber,
        segmentId: recording.segmentId,
        segmentNumber: recording.segmentNumber,
        offsetSeconds: recording.offsetSeconds,
        device: recording.device,
        status: recording.status,
        url: recording.deepLink,
        capturedAt,
      }));

      yield* store.insertMessageMoments(rows);
      rememberSeen(dedupeKey);
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("MessageMomentReactor failed to record message moments", {
            threadId: event.threadId,
            eventType: event.type,
            cause,
          }),
        ),
      ),
  );

  const start: MessageMomentReactor["Service"]["start"] = Effect.fn("MessageMomentReactor.start")(
    function* () {
      yield* forkParked(
        Stream.runForEach(orchestrator.streamDomainEvents, handleEvent).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("MessageMomentReactor domain event stream failed", { cause }),
          ),
        ),
      );
    },
  );

  return MessageMomentReactor.of({
    start,
    handleEvent,
  });
});

export const layer = Layer.effect(MessageMomentReactor, make);
