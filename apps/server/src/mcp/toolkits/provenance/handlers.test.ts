import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  HttpsUrl,
  PROVENANCE_SCHEMA_VERSION,
  type MessageMoment,
  type ProvenanceMessageMomentsResult,
} from "@t3tools/contracts/provenance";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProvenanceService from "../../../provenance/ProvenanceService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as ProvenanceHandlers from "./handlers.ts";
import { ProvenanceToolkit } from "./tools.ts";

const ENV_ID = EnvironmentId.make("env-prov-mcp-1");
const OWNER_THREAD = ThreadId.make("thread-owner");
const IDLE_THREAD = ThreadId.make("thread-idle");
const DELETED_THREAD = ThreadId.make("thread-deleted");
const VERIFIER_THREAD = ThreadId.make("thread-sealed-verifier");
const LINKED_THREAD = ThreadId.make("thread-linked-a");
const OTHER_LINK_THREAD = ThreadId.make("thread-linked-b");

const sampleMoment = (threadId: ThreadId): MessageMoment => ({
  id: `moment:sent:m1:${threadId}`,
  schemaVersion: PROVENANCE_SCHEMA_VERSION,
  kind: "sent",
  threadId,
  messageId: "m1",
  recordingId: "rec-657",
  recordingNumber: 657,
  segmentId: "seg-187",
  segmentNumber: 187,
  offsetSeconds: 120,
  device: "desktop",
  status: "recording",
  url: HttpsUrl.make("https://og.pisspoursoftware.xyz/recording/rec-657/section/seg-187?t=120"),
  capturedAt: "2027-01-02T02:16:00.000Z",
});

const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
  [OWNER_THREAD, liveThreadShell(OWNER_THREAD)],
  [IDLE_THREAD, liveThreadShell(IDLE_THREAD, { activeRunId: null })],
  [
    DELETED_THREAD,
    {
      ...liveThreadShell(DELETED_THREAD),
      deletedAt: DateTime.makeUnsafe("2027-01-02T01:00:00.000Z"),
    },
  ],
  [
    VERIFIER_THREAD,
    {
      ...liveThreadShell(VERIFIER_THREAD),
      createdBy: "system",
      creationSource: "server",
      lineage: {
        rootThreadId: OWNER_THREAD,
        parentThreadId: OWNER_THREAD,
        relationshipToParent: "subagent",
      },
    },
  ],
  [
    LINKED_THREAD,
    {
      ...liveThreadShell(LINKED_THREAD),
      linkOrigin: {
        sessionId: "link-session-a",
        label: "Laptop A",
        access: "auto",
      },
    },
  ],
  [
    OTHER_LINK_THREAD,
    {
      ...liveThreadShell(OTHER_LINK_THREAD),
      linkOrigin: {
        sessionId: "link-session-b",
        label: "Laptop B",
        access: "auto",
      },
    },
  ],
]);

const makeThreadManagementLayer = () =>
  Layer.succeed(ThreadManagement.ThreadManagementService, {
    getThreadShell: (id: ThreadId) => Effect.succeed(shells.get(id) ?? null),
  } as unknown as ThreadManagement.ThreadManagementService["Service"]);

const makeHandlerLayer = () => {
  const threadsLayer = makeThreadManagementLayer();
  return McpToolAccess.HandlersLayer.layer(ProvenanceHandlers.layer).pipe(
    Layer.provideMerge(threadsLayer),
    Layer.provide(
      Layer.succeed(ProvenanceService.ProvenanceService, {
        messageMoments: (input: { readonly threadId: ThreadId }) =>
          Effect.succeed({
            schemaVersion: PROVENANCE_SCHEMA_VERSION,
            moments: [sampleMoment(input.threadId)],
          }),
        subscribeMessageMoments: () => Stream.empty,
      } as unknown as ProvenanceService.ProvenanceService["Service"]),
    ),
  );
};

const invokeMoments = (
  scope: McpInvocationContext.McpInvocationScope,
  params: { readonly threadId?: ThreadId; readonly messageIds?: ReadonlyArray<string> },
) =>
  ProvenanceToolkit.pipe(
    Effect.flatMap((toolkit) => toolkit.handle("t3_provenance_moments", params)),
    Stream.unwrap,
    Stream.runCollect,
    Effect.map((chunk) => chunk.at(-1)!),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provide(makeHandlerLayer()),
  );

const expectSuccess = (entry: {
  readonly isFailure: boolean;
  readonly result: unknown;
}): ProvenanceMessageMomentsResult => {
  expect(entry.isFailure).toBe(false);
  return entry.result as ProvenanceMessageMomentsResult;
};

const expectFailure = (entry: {
  readonly isFailure: boolean;
  readonly result: unknown;
}): OrchestratorMcpFailure => {
  expect(entry.isFailure).toBe(true);
  return entry.result as OrchestratorMcpFailure;
};

describe("t3_provenance_moments MCP authorization and bounds", () => {
  it.effect("allows read-only and outside MCP clients with threadId and idle threads", () =>
    Effect.gen(function* () {
      const readOnlyClientScope: McpInvocationContext.McpInvocationScope = {
        environmentId: ENV_ID,
        requestNamespace: "mcp-ro-1",
        thread: undefined,
        client: {
          sessionId: "client-ro",
          label: "Read-Only Client",
          access: "read-only",
        },
        capabilities: new Set(),
        issuedAt: 1,
      };

      const res = expectSuccess(
        yield* invokeMoments(readOnlyClientScope, { threadId: IDLE_THREAD }),
      );
      expect(res.moments).toHaveLength(1);
      expect(res.moments[0]?.threadId).toBe(IDLE_THREAD);

      // Calling outside a thread without `threadId` returns `invalid_request`.
      const missingId = expectFailure(yield* invokeMoments(readOnlyClientScope, {}));
      expect(missingId.code).toBe("invalid_request");

      // Idle/settled thread caller succeeds (not blocked by write-only `liveCaller` gate).
      const idleCallerScope: McpInvocationContext.McpInvocationScope = {
        environmentId: ENV_ID,
        requestNamespace: "thread-idle-session",
        thread: {
          threadId: IDLE_THREAD,
          providerSessionId: "provider-session-idle",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(),
        issuedAt: 1,
      };
      const ownRes = expectSuccess(yield* invokeMoments(idleCallerScope, {}));
      expect(ownRes.moments).toHaveLength(1);
    }),
  );

  it.effect(
    "rejects missing/deleted threads, sealed Gold Standard verifiers, and fenced cross-link reads",
    () =>
      Effect.gen(function* () {
        const threadScope: McpInvocationContext.McpInvocationScope = {
          environmentId: ENV_ID,
          requestNamespace: "thread-owner-session",
          thread: {
            threadId: OWNER_THREAD,
            providerSessionId: "provider-session-owner",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set(),
          issuedAt: 1,
        };

        const missing = expectFailure(
          yield* invokeMoments(threadScope, {
            threadId: ThreadId.make("thread-does-not-exist"),
          }),
        );
        expect(missing.code).toBe("thread_not_found");

        const deleted = expectFailure(
          yield* invokeMoments(threadScope, { threadId: DELETED_THREAD }),
        );
        expect(deleted.code).toBe("thread_not_found");

        const verifier = expectFailure(
          yield* invokeMoments(threadScope, { threadId: VERIFIER_THREAD }),
        );
        expect(verifier.code).toBe("capability_denied");

        const fencedLinkScope: McpInvocationContext.McpInvocationScope = {
          environmentId: ENV_ID,
          requestNamespace: "link-a-session",
          thread: {
            threadId: LINKED_THREAD,
            providerSessionId: "provider-session-link-a",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set(),
          issuedAt: 1,
        };

        // Fenced link can read its own link's thread.
        const ownLink = expectSuccess(
          yield* invokeMoments(fencedLinkScope, { threadId: LINKED_THREAD }),
        );
        expect(ownLink.moments).toHaveLength(1);

        // Fenced link cannot read the owner's thread or another link's thread.
        const crossOwner = expectFailure(
          yield* invokeMoments(fencedLinkScope, { threadId: OWNER_THREAD }),
        );
        expect(crossOwner.code).toBe("capability_denied");

        const crossOtherLink = expectFailure(
          yield* invokeMoments(fencedLinkScope, {
            threadId: OTHER_LINK_THREAD,
          }),
        );
        expect(crossOtherLink.code).toBe("capability_denied");
      }),
  );

  it("enforces the 500-item upper bound on messageIds in tool parameters schema", () => {
    const decodeParams = Schema.decodeUnknownExit(
      ProvenanceToolkit.tools.t3_provenance_moments.parametersSchema,
    );
    const okIds = Array.from({ length: 500 }, (_, index) => `msg-${index}`);
    expect(Exit.isSuccess(decodeParams({ threadId: OWNER_THREAD, messageIds: okIds }))).toBe(true);

    const tooManyIds = Array.from({ length: 501 }, (_, index) => `msg-${index}`);
    expect(Exit.isFailure(decodeParams({ threadId: OWNER_THREAD, messageIds: tooManyIds }))).toBe(
      true,
    );
  });
});
