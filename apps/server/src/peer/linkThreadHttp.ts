import { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2GetTurnItemResult,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadStreamItem,
} from "@t3tools/contracts/orchestrationV2";
import {
  PEER_LINK_THREAD_HISTORY_ROUTE,
  PEER_LINK_THREAD_ITEM_ROUTE,
  PEER_LINK_THREAD_STREAM_ROUTE,
} from "@t3tools/contracts/peerLink";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { eventStreamResponse } from "../eventStreamResponse.ts";
import * as GoldStandardGate from "../goldStandard/GoldStandardGate.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { subscribeOrchestrationV2Thread } from "../ws.ts";
import { linkedSnapshotHash } from "./linkedSnapshotHash.ts";

/** How soon an open stream ends after its link is revoked here. */
const ACCESS_RECHECK_INTERVAL = Duration.seconds(30);
const NO_STORE = { "cache-control": "no-store" };

// The owner's thread types hold DateTime values; the JSON codec writes them as strings.
const encodeStreamItem = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(OrchestrationV2ThreadStreamItem)),
);
const encodeHistoryPage = Schema.encodeEffect(Schema.toCodecJson(OrchestrationV2ThreadHistoryPage));
const encodeItem = Schema.encodeEffect(Schema.toCodecJson(OrchestrationV2GetTurnItemResult));

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

/**
 * Admits a peer link's session, as `/mcp` does: no browser origin, the link's own bearer, and no
 * managed policy turning links off here. Every access level may read, as each reads through `/mcp`.
 */
const admitLink = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.origin !== undefined) return refusal(403, "origin_not_allowed");
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const settings = yield* ServerSettings.ServerSettingsService;
  // Verifying renews the link's session, as each `/mcp` call does.
  const verify = auth.authenticateMcpClient(request).pipe(Effect.option);
  const client = yield* verify;
  if (client._tag === "None") return refusal(401, "unauthorized");
  if (!client.value.peerLink) return refusal(403, "not_a_link_session");
  if (settings.managedPolicy?.limits?.linkedEnvironments === false) {
    return refusal(403, "linked_environments_off");
  }
  const params = new URLSearchParams(request.url.split("?", 2)[1] ?? "");
  const threadId = params.get("thread");
  if (!threadId) return refusal(400, "invalid_request");
  const threads = yield* ThreadManagement.ThreadManagementService;
  const shell = yield* threads.getThreadShell(ThreadId.make(threadId)).pipe(Effect.option);
  if (shell._tag === "None") return refusal(500, "thread_read_failed");
  if (shell.value === null || shell.value.deletedAt !== null) {
    return refusal(404, "thread_not_found");
  }
  return {
    threadId: shell.value.id,
    params,
    linkExpiresAt: client.value.linkExpiresAt,
    /** Completes once the link's session no longer admits it. */
    revoked: verify.pipe(
      Effect.repeat({
        schedule: Schedule.spaced(ACCESS_RECHECK_INTERVAL),
        until: (current) => current._tag === "None",
      }),
    ),
  };
});

const withLinkExpiry = (
  response: HttpServerResponse.HttpServerResponse,
  linkExpiresAt: DateTime.Utc | undefined,
) =>
  linkExpiresAt === undefined
    ? response
    : HttpServerResponse.setHeader(
        response,
        McpInvocationContext.LINK_EXPIRES_AT_HEADER,
        DateTime.formatIso(linkExpiresAt),
      );

const maskLinkedThreadStreamItem = (
  item: typeof OrchestrationV2ThreadStreamItem.Type,
): typeof OrchestrationV2ThreadStreamItem.Type => {
  if (item.kind === "snapshot") {
    const thread =
      item.projection.thread.interactionMode === "gold-standard"
        ? { ...item.projection.thread, interactionMode: "default" as const }
        : item.projection.thread;
    let attemptsChanged = false;
    const attempts = item.projection.attempts.map((attempt) => {
      if (attempt.startedModes?.interactionMode !== "gold-standard") return attempt;
      attemptsChanged = true;
      return {
        ...attempt,
        startedModes: { ...attempt.startedModes, interactionMode: "default" as const },
      };
    });
    if (thread === item.projection.thread && !attemptsChanged) return item;
    return {
      ...item,
      projection: {
        ...item.projection,
        thread,
        attempts: attemptsChanged ? attempts : item.projection.attempts,
      },
    };
  }
  if (item.kind === "event") {
    const payload = item.event.payload as {
      readonly interactionMode?: unknown;
      readonly startedModes?: { readonly interactionMode?: unknown };
    };
    if (payload.interactionMode === "gold-standard") {
      return {
        ...item,
        event: {
          ...item.event,
          payload: { ...payload, interactionMode: "default" as const },
        } as typeof item.event,
      };
    }
    if (
      item.event.type === "run-attempt.updated" &&
      item.event.payload.startedModes?.interactionMode === "gold-standard"
    ) {
      return {
        ...item,
        event: {
          ...item.event,
          payload: {
            ...item.event.payload,
            startedModes: {
              ...item.event.payload.startedModes,
              interactionMode: "default" as const,
            },
          },
        },
      };
    }
  }
  return item;
};

// The owner's thread subscription with a bounded snapshot: the same items, in the same order.
const streamRoute = HttpRouter.add(
  "GET",
  PEER_LINK_THREAD_STREAM_ROUTE,
  Effect.gen(function* () {
    const admitted = yield* admitLink;
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    const settings = yield* ServerSettings.ServerSettingsService;
    const isGoldStandardEnabled = yield* GoldStandardGate.makeGoldStandardGate(
      Option.some(settings),
    );
    const goldEnabled = yield* isGoldStandardEnabled;
    const ifSnapshotMatches = admitted.params.get("ifSnapshotMatches");
    const items = yield* subscribeOrchestrationV2Thread({
      threadId: admitted.threadId,
      acceptBoundedSnapshot: true,
      ...(admitted.params.get("compactTurnItems") === "1" ? { acceptCompactTurnItems: true } : {}),
      ...(admitted.params.get("dedupeBodies") === "1" ? { acceptDedupedBodies: true } : {}),
      ...(admitted.params.get("compactIds") === "1" ? { acceptCompactIds: true } : {}),
      ...(admitted.params.get("textDeltas") === "1" ? { acceptTextDeltas: true } : {}),
      ...(admitted.params.get("compactItemBodies") === "1"
        ? { acceptCompactItemBodies: true }
        : {}),
    }).pipe(Effect.option);
    if (items._tag === "None") return refusal(500, "thread_read_failed");
    return withLinkExpiry(
      eventStreamResponse(
        items.value.pipe(
          Stream.map((item) => (goldEnabled ? item : maskLinkedThreadStreamItem(item))),
          // A failed read closes the response; the linking environment reports it and reconnects.
          Stream.catchCause(() => Stream.empty),
          Stream.interruptWhen(admitted.revoked),
        ),
        (item) => {
          if (!ifSnapshotMatches || item.kind !== "snapshot") return encodeStreamItem(item);
          // Compare after the owner's normal projection, compaction and delta seeding.
          return encodeStreamItem(item).pipe(
            Effect.filterOrElse(
              (json) => linkedSnapshotHash(json) !== ifSnapshotMatches,
              () => encodeStreamItem({ kind: "synchronized" }),
            ),
          );
        },
      ),
      admitted.linkExpiresAt,
    );
  }),
);

const historyRoute = HttpRouter.add(
  "GET",
  PEER_LINK_THREAD_HISTORY_ROUTE,
  Effect.gen(function* () {
    const admitted = yield* admitLink;
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    const cursor = admitted.params.get("cursor");
    if (!cursor) return refusal(400, "invalid_request");
    const threads = yield* ThreadManagement.ThreadManagementService;
    const compactIds = admitted.params.get("compactIds") === "1";
    const body = yield* threads.getThreadHistoryPage(admitted.threadId, cursor).pipe(
      Effect.map((page) => (compactIds ? { ...page, idTable: true as const } : page)),
      Effect.flatMap(encodeHistoryPage),
      Effect.option,
    );
    if (body._tag === "None") return refusal(500, "thread_read_failed");
    return withLinkExpiry(
      HttpServerResponse.jsonUnsafe(body.value, { headers: NO_STORE }),
      admitted.linkExpiresAt,
    );
  }),
);

const itemRoute = HttpRouter.add(
  "GET",
  PEER_LINK_THREAD_ITEM_ROUTE,
  Effect.gen(function* () {
    const admitted = yield* admitLink;
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    const itemId = admitted.params.get("item");
    if (!itemId) return refusal(400, "invalid_request");
    const threads = yield* ThreadManagement.ThreadManagementService;
    const body = yield* threads
      .getTurnItem({ threadId: admitted.threadId, itemId: TurnItemId.make(itemId) })
      .pipe(Effect.flatMap(encodeItem), Effect.option);
    if (body._tag === "None") return refusal(500, "thread_read_failed");
    return withLinkExpiry(
      HttpServerResponse.jsonUnsafe(body.value, { headers: NO_STORE }),
      admitted.linkExpiresAt,
    );
  }),
);

/** What an environment serves of its threads to the environments linked to it. */
export const layer = Layer.mergeAll(streamRoute, historyRoute, itemRoute);
