import { it } from "@effect/vitest";
import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as ThreadShareService from "./ThreadShareService.ts";

interface MockStore {
  shares: Map<string, Record<string, unknown>>;
  ogCards: Map<string, Record<string, unknown>>;
  grants: Map<string, Record<string, unknown>>;
  messages: Map<string, Record<string, unknown>>;
  signedOut: Array<string>;
}

function decodeRequestBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object") return {};
  if ("body" in body && body.body instanceof Uint8Array) {
    return JSON.parse(new TextDecoder().decode(body.body)) as Record<string, unknown>;
  }
  return {};
}

function makeMockInstantHttpClient() {
  const store: MockStore = {
    shares: new Map(),
    ogCards: new Map(),
    grants: new Map(),
    messages: new Map(),
    signedOut: [],
  };

  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const url = new URL(request.url);
      const body = decodeRequestBody(request.body);

      if (url.pathname === "/admin/refresh_tokens") {
        return HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify({ user: { id: "u-1", refresh_token: "rt-1" } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.pathname === "/admin/sign_out") {
        if (body.email) store.signedOut.push(String(body.email));
        return HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.pathname === "/admin/transact") {
        const steps = Array.isArray(body.steps) ? body.steps : [];
        for (const step of steps) {
          const [op, table, id, data] = step as [string, string, string, Record<string, unknown>];
          const map =
            table === "shares"
              ? store.shares
              : table === "ogCards"
                ? store.ogCards
                : table === "grants"
                  ? store.grants
                  : table === "messages"
                    ? store.messages
                    : null;
          if (!map) continue;
          if (op === "update") {
            map.set(id, { ...map.get(id), id, ...data });
          } else if (op === "delete") {
            map.delete(id);
          } else if (op === "link" && data?.share) {
            map.set(id, { ...map.get(id), id, shareId: data.share });
          }
        }
        return HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify({ "tx-id": 1 }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.pathname === "/admin/query") {
        const q = (body.query ?? {}) as Record<string, { $?: { where?: { threadId?: string } } }>;
        const out: Record<string, unknown> = {};
        if (q.shares) {
          const whereTid = q.shares.$?.where?.threadId;
          out.shares = [...store.shares.values()]
            .filter((s) => !whereTid || s.threadId === whereTid)
            .map((s) => ({
              ...s,
              grants: [...store.grants.values()].filter((g) => g.shareId === s.id),
              messages: [...store.messages.values()].filter((m) => m.shareId === s.id),
              comments: [],
              reactions: [],
              cursors: [],
            }));
        }
        if (q.ogCards) {
          const whereTid = q.ogCards.$?.where?.threadId;
          out.ogCards = [...store.ogCards.values()].filter(
            (c) => !whereTid || c.threadId === whereTid,
          );
        }
        return HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(out), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      // Pre-warm OG art PNG requests hit 127.0.0.1:5340/og/...
      return HttpClientResponse.fromWeb(request, new Response("", { status: 200 }));
    }),
  );

  return { client, store };
}

const TEST_INSTANT_CONFIG_JSON = JSON.stringify({
  apiUrl: "http://instant.test",
  appId: "app-test-1",
  adminToken: "tok-test-1",
  ownerEmail: "halfjew22@gmail.com",
});

describe("ThreadShareService", () => {
  it.effect(
    "publishes scrubbed thread & message shares, enforces client-project public block, updates allowlist, and revokes cleanly",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const mockInstant = makeMockInstantHttpClient();
        const envIdPath = "/virtual/environment-id";

        const threadId = ThreadId.make("thread-share-1");
        const msg1 = MessageId.make("msg-1");
        const msg2 = MessageId.make("msg-2");
        const projectId = ProjectId.make("proj-1");
        let workspaceRoot = "/Users/blackflag/Development/t3code";
        let clientProjects: string | null = JSON.stringify({ names: ["acme"], folders: [] });

        const nowUtc = DateTime.nowUnsafe();
        const sampleMessages: ReadonlyArray<OrchestrationV2ConversationMessage> = [
          {
            id: msg1,
            role: "user",
            text: "Check /Users/blackflag/Development/t3code with sk-ant-api03-secretvalue1234567890",
            attachments: [],
            runId: null,
            streaming: false,
            createdAt: nowUtc,
            updatedAt: nowUtc,
          } as unknown as OrchestrationV2ConversationMessage,
          {
            id: msg2,
            role: "assistant",
            text: "Gate identity, not paths, so public OG cards and Cloudflare Access coexist.",
            attachments: [],
            runId: null,
            streaming: false,
            createdAt: nowUtc,
            updatedAt: nowUtc,
          } as unknown as OrchestrationV2ConversationMessage,
        ];

        const testLayer = ThreadShareService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Path.layer,
              Layer.succeed(HttpClient.HttpClient, mockInstant.client),
              Layer.succeed(ServerConfig.ServerConfig, {
                environmentIdPath: envIdPath,
              } as ServerConfig.ServerConfig["Service"]),
              Layer.succeed(FileSystem.FileSystem, {
                readFileString: (filePath: string) =>
                  filePath === envIdPath
                    ? Effect.succeed("env-test-1")
                    : filePath.endsWith("instant.json")
                      ? Effect.succeed(TEST_INSTANT_CONFIG_JSON)
                      : filePath.endsWith("client-projects.json") && clientProjects !== null
                        ? Effect.succeed(clientProjects)
                        : Effect.fail("file-not-found"),
              } as unknown as FileSystem.FileSystem),
              Layer.succeed(Orchestrator.OrchestratorV2, {
                streamDomainEvents: Stream.empty,
                getThreadRecords: () =>
                  Effect.succeed({
                    thread: {
                      id: threadId,
                      projectId,
                      title: "InstantDB Sharing Design",
                      worktreePath: null,
                      modelSelection: {
                        provider: "claudeAgent",
                        instanceId: "claude_ld",
                        model: "claude-fable-5-2",
                      },
                    },
                    messages: sampleMessages,
                    runs: [],
                  }),
              } as unknown as Orchestrator.OrchestratorV2["Service"]),
              Layer.succeed(ProjectStore.ProjectStoreV2, {
                get: () =>
                  Effect.succeedSome({
                    id: projectId,
                    title: "t3code",
                    workspaceRoot,
                  }),
              } as unknown as ProjectStore.ProjectStoreV2["Service"]),
              Layer.succeed(ServerSettings.ServerSettingsService, {
                getSettings: Effect.fail("skip-llm"),
              } as unknown as ServerSettings.ServerSettingsService["Service"]),
              Layer.succeed(
                TextGeneration.TextGeneration,
                {} as TextGeneration.TextGeneration["Service"],
              ),
            ),
          ),
        );

        return yield* Effect.gen(function* () {
          const svc = yield* ThreadShareService.ThreadShareService;

          // 1. Publish a public message-anchored share
          const published = yield* svc.publish({
            threadId,
            messageId: msg2,
            visibility: "public",
          });
          expect(published.ogUrl).toMatch(
            /^https:\/\/threads\.pisspoursoftware\.xyz\/og\/[a-z0-9]+$/,
          );
          expect(published.directUrl).toBe(
            `https://threads.pisspoursoftware.xyz/t3/${threadId}/${msg2}`,
          );
          expect(published.deepLinkUrl).toBe(
            `t3code://threads/${EnvironmentId.make("env-test-1")}/${threadId}?messageId=${msg2}`,
          );

          // Confirm secrets & home paths were scrubbed before hitting InstantDB
          const storedMsgs = [...mockInstant.store.messages.values()];
          expect(storedMsgs).toHaveLength(2);
          const firstBody = String(storedMsgs.find((m) => m.sourceMessageId === msg1)?.body ?? "");
          expect(firstBody).not.toContain("sk-ant-api03-secretvalue");
          expect(firstBody).not.toContain("/Users/blackflag/");
          expect(firstBody).toContain("~/Development/t3code");

          // 2. Update to cloudflare_users with allowlist & then remove one user
          const updated = yield* svc.update({
            threadId,
            visibility: "cloudflare_users",
            allowedEmails: ["alice@example.com", "bob@example.com"],
            mode: "live",
          });
          expect(updated.share.visibility).toBe("cloudflare_users");
          expect(updated.share.allowedEmails).toEqual(["alice@example.com", "bob@example.com"]);
          expect(updated.share.teaserOnly).toBe(true);

          yield* svc.update({
            threadId,
            allowedEmails: ["alice@example.com"],
          });
          expect(mockInstant.store.signedOut).toContain("bob@example.com");

          // 3. Enforce standing rule: client workspace refuses `public`
          workspaceRoot = "/Users/blackflag/Development/acme/app";
          const blocked = yield* Effect.flip(svc.update({ threadId, visibility: "public" }));
          expect(blocked.reason).toBe("client_project_public_forbidden");

          // Without the private list nobody can say whose project it is, so `public` is refused
          workspaceRoot = "/Users/blackflag/Development/t3code";
          clientProjects = null;
          const unknown = yield* Effect.flip(svc.update({ threadId, visibility: "public" }));
          expect(unknown.reason).toBe("not_configured");
          clientProjects = JSON.stringify({ names: ["acme"], folders: [] });
          const allowed = yield* svc.update({ threadId, visibility: "public" });
          expect(allowed.share.visibility).toBe("public");

          // 4. Revoke deletes share row & tombstones OG cards
          const revoked = yield* svc.revoke({ threadId });
          expect(revoked.revoked).toBe(true);
          expect(mockInstant.store.shares.size).toBe(0);
          expect([...mockInstant.store.ogCards.values()].every((c) => Boolean(c.revokedAt))).toBe(
            true,
          );
        }).pipe(Effect.provide(testLayer));
      }),
  );
});
