import { expect, it } from "@effect/vitest";
import { EnvironmentId, EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as Schedules from "../scheduledTasks/ScheduledTaskService.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as Mcp from "./OrchestratorMcpService.ts";
import * as ThreadAccess from "./threadAccess.ts";

const environment = descriptorOf("schedule-test", "Schedule test");

const layerCore = McpToolkitSupport.makeMcpTestBaseLayer({
  prefix: "t3-mcp-schedules-test-",
  name: "mcp-schedules-test",
  environmentDescriptor: environment,
});

const client: McpInvocationScope = {
  environmentId: EnvironmentId.make("schedule-test"),
  requestNamespace: "client",
  thread: undefined,
  client: { sessionId: "client", label: "Test", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-schedules-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-schedules-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const fixture = Effect.gen(function* () {
  const schedules = yield* Schedules.ScheduledTaskService;
  const { task } = yield* schedules.upsert({
    title: "Scheduled review",
    prompt: "Review",
    projectId: ProjectId.make("project"),
    schedule: { type: "interval", everyMs: 60_000 },
    enabled: true,
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
    runtimeMode: "full-access",
    interactionMode: "default",
  });
  return { schedules, id: task.id };
});

it.effect("an MCP edit cannot recreate a concurrently deleted schedule", () =>
  Effect.gen(function* () {
    const { schedules, id } = yield* fixture;
    const editing = Schedules.ScheduledTaskService.of({
      ...schedules,
      list: () => schedules.list().pipe(Effect.tap(() => schedules.delete({ id }))),
    });
    const result = yield* Mcp.OrchestratorMcpService.pipe(
      Effect.flatMap((mcp) =>
        mcp.updateScheduledTask(client, { scheduledTaskId: id, enabled: false }),
      ),
      Effect.provide(Mcp.layer),
      Effect.provideService(Schedules.ScheduledTaskService, editing),
      Effect.result,
    );
    expect((yield* schedules.list()).tasks).toEqual([]);
    expect(result._tag).toBe("Failure");
  }).pipe(Effect.provide(layerCore)),
);

it.effect(
  "allows editing a preexisting gold-standard scheduled task via MCP and downgrades its mode to default while off",
  () =>
    Effect.gen(function* () {
      const { schedules, id } = yield* fixture;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE scheduled_tasks SET interaction_mode = 'gold-standard' WHERE task_id = ${id}`;
      const rawBefore = yield* sql<{ readonly interaction_mode: string }>`
        SELECT interaction_mode FROM scheduled_tasks WHERE task_id = ${id}
      `;
      expect(rawBefore[0]?.interaction_mode).toBe("gold-standard");
      const before = (yield* schedules.list()).tasks.find((task) => task.id === id);
      expect(before?.interactionMode).toBe("default");

      const updated = yield* Mcp.OrchestratorMcpService.pipe(
        Effect.flatMap((mcp) =>
          mcp.updateScheduledTask(client, { scheduledTaskId: id, enabled: false }),
        ),
        Effect.provide(Mcp.layer),
      );
      expect(updated.enabled).toBe(false);
      const rawAfter = yield* sql<{ readonly interaction_mode: string }>`
        SELECT interaction_mode FROM scheduled_tasks WHERE task_id = ${id}
      `;
      expect(rawAfter[0]?.interaction_mode).toBe("default");
      const after = (yield* schedules.list()).tasks.find((task) => task.id === id);
      expect(after?.enabled).toBe(false);
      expect(after?.interactionMode).toBe("default");
    }).pipe(Effect.provide(layerCore)),
);

it.effect(
  "masks preexisting stored gold-standard thread interactionMode to default on MCP thread reads while off",
  () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const projectStore = yield* ProjectStore.ProjectStoreV2;
      const isoNow = "2026-12-27T21:00:00.000Z";
      const now = DateTime.makeUnsafe(isoNow);
      const projectId = ProjectId.make("project");
      yield* projectStore.apply({
        type: "project.created",
        eventId: EventId.make(`seed:project:${projectId}`),
        sequence: 1,
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: isoNow,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          projectId,
          title: "Project",
          workspaceRoot: "/workspace/project",
          defaultModelSelection: null,
          scripts: [],
          createdAt: isoNow,
          updatedAt: isoNow,
        },
      });
      const threadId = ThreadId.make("thread:preexisting-gold-mcp-read");
      yield* sink.write({
        events: [
          {
            id: EventId.make(`${threadId}:created`),
            type: "thread.created",
            threadId,
            occurredAt: now,
            payload: {
              createdBy: "user",
              creationSource: "web",
              id: threadId,
              projectId,
              title: "Stored gold thread",
              providerInstanceId: ProviderInstanceId.make("codex"),
              modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
              runtimeMode: "full-access",
              interactionMode: "gold-standard",
              branch: null,
              worktreePath: null,
              activeProviderThreadId: null,
              lineage: {
                parentThreadId: null,
                relationshipToParent: null,
                rootThreadId: threadId,
              },
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
              archivedAt: null,
              deletedAt: null,
              settledOverride: null,
              settledAt: null,
              lastVisitedAt: null,
            },
          },
        ],
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        UPDATE orchestration_v2_projection_threads
        SET interaction_mode = 'gold-standard',
            payload_json = json_set(payload_json, '$.interactionMode', 'gold-standard')
        WHERE thread_id = ${threadId}
      `;

      const listed = yield* Mcp.OrchestratorMcpService.pipe(
        Effect.flatMap((mcp) => mcp.listThreads(client, { projectId })),
        Effect.provide(Mcp.layer),
      );
      expect(listed.threads.find((row) => row.threadId === threadId)?.interactionMode).toBe(
        "default",
      );

      const read = yield* Mcp.OrchestratorMcpService.pipe(
        Effect.flatMap((mcp) => mcp.readThread(client, { threadId })),
        Effect.provide(Mcp.layer),
      );
      expect(read.thread.interactionMode).toBe("default");

      const configured = yield* McpServer.McpServer.pipe(
        Effect.flatMap((server) =>
          server.callTool({ name: "t3_thread_configure", arguments: { threadId } }),
        ),
        Effect.provideService(McpInvocationContext.McpInvocationContext, client),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
        Effect.provide(
          McpHttpServer.layerThreadToolkit.pipe(
            Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          ),
        ),
      );
      expect(configured.isError).toBe(false);
      expect(configured.structuredContent).toMatchObject({
        threadId,
        interactionMode: "default",
      });
    }).pipe(Effect.provide(layerCore)),
);

it.effect(
  "masks caller gold-standard mode in orchestrator_capabilities, allows schedule_task, and omits gold-standard from refusal text while off",
  () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const projectStore = yield* ProjectStore.ProjectStoreV2;
      const schedules = yield* Schedules.ScheduledTaskService;
      const isoNow = "2026-12-27T21:30:00.000Z";
      const now = DateTime.makeUnsafe(isoNow);
      const projectId = ProjectId.make("project:gold-caller");
      yield* projectStore.apply({
        type: "project.created",
        eventId: EventId.make(`seed:project:${projectId}`),
        sequence: 1,
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: isoNow,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          projectId,
          title: "Gold Caller Project",
          workspaceRoot: "/workspace/gold-caller",
          defaultModelSelection: null,
          scripts: [],
          createdAt: isoNow,
          updatedAt: isoNow,
        },
      });
      const threadId = ThreadId.make("thread:preexisting-gold-caller");
      yield* sink.write({
        events: [
          {
            id: EventId.make(`${threadId}:created`),
            type: "thread.created",
            threadId,
            occurredAt: now,
            payload: {
              createdBy: "user",
              creationSource: "web",
              id: threadId,
              projectId,
              title: "Stored gold caller",
              providerInstanceId: ProviderInstanceId.make("codex"),
              modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
              runtimeMode: "full-access",
              interactionMode: "gold-standard",
              branch: null,
              worktreePath: null,
              activeProviderThreadId: null,
              lineage: {
                parentThreadId: null,
                relationshipToParent: null,
                rootThreadId: threadId,
              },
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
              archivedAt: null,
              deletedAt: null,
              settledOverride: null,
              settledAt: null,
              lastVisitedAt: null,
            },
          },
        ],
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        UPDATE orchestration_v2_projection_threads
        SET interaction_mode = 'gold-standard',
            payload_json = json_set(payload_json, '$.interactionMode', 'gold-standard')
        WHERE thread_id = ${threadId}
      `;

      const threadCaller: McpInvocationScope = {
        environmentId: EnvironmentId.make("schedule-test"),
        requestNamespace: "thread-caller",
        thread: {
          threadId,
          providerSessionId: "session:gold-caller",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };

      const capabilities = yield* Mcp.OrchestratorMcpService.pipe(
        Effect.flatMap((mcp) => mcp.capabilities(threadCaller, {})),
        Effect.provide(Mcp.layer),
      );
      expect(capabilities.interactionMode).toBe("default");

      const scheduled = yield* Mcp.OrchestratorMcpService.pipe(
        Effect.flatMap((mcp) =>
          mcp.scheduleTask(threadCaller, {
            projectId,
            title: "From stored gold thread",
            prompt: "Check status later",
            schedule: { type: "interval", everyMs: 60_000 },
          }),
        ),
        Effect.provide(Mcp.layer),
      );
      const saved = (yield* schedules.list()).tasks.find(
        (task) => task.id === scheduled.scheduledTaskId,
      );
      expect(saved?.interactionMode).toBe("default");

      const refusal = yield* ThreadAccess.assertTargetWithinLimits(
        { runtimeMode: "approval-required", interactionMode: "default" },
        { id: threadId, runtimeMode: "full-access", interactionMode: "gold-standard" },
      ).pipe(Effect.flip);
      expect(refusal.message).not.toContain("gold-standard");
      expect(refusal.message).toContain("full-access/default");

      const limitsRefusal = yield* ThreadAccess.assertTargetWithinLimits(
        { runtimeMode: "approval-required", interactionMode: "gold-standard" },
        { id: threadId, runtimeMode: "full-access", interactionMode: "default" },
      ).pipe(Effect.flip);
      expect(limitsRefusal.message).not.toContain("gold-standard");
      expect(limitsRefusal.message).toContain("approval-required/default");
    }).pipe(Effect.provide(layerCore)),
);
