import { assert, describe, it } from "@effect/vitest";
import {
  NodeId,
  PositiveInt,
  ProjectId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2ThreadProjectionJson,
  OrchestrationV2ThreadShellJson,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Schema from "effect/Schema";

import { makeJsonRowReader } from "./jsonRowReader.ts";

describe("Stage 1 Review 5 — Client-Runtime Hot-Path Regression Attack (neon5)", () => {
  it("Part 10 ATTACK — jsonRowReader fast path misses 100% of cached OrchestrationV2ThreadShellJson rows because ProviderInteractionMode now has ast.encoding", () => {
    const readRow = makeJsonRowReader(
      OrchestrationV2ThreadShellJson,
      Object.fromEntries(
        ([
          "modelSelection",
          "group",
          "tags",
          "opens",
          "pendingBackgroundTasks",
          "providerInstanceHistory",
        ] as const).map((k) => [k, (v: unknown) => v]),
      ),
    );
    const sampleRow = {
      id: ThreadId.make("thread:hotpath"),
      projectId: ProjectId.make("project:hotpath"),
      title: "Hotpath",
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { rootThreadId: "thread:hotpath", parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      latestRunId: null,
      activeRunId: null,
      status: "idle",
      pendingRuntimeRequest: null,
      latestVisibleMessage: null,
      latestUserMessageAt: null,
      activityRunStartedAt: null,
      activityRunStatus: null,
      hasActionableProposedPlan: false,
      itemCount: 0,
      visibleItemCount: 0,
      createdAt: "2026-12-28T00:00:00.000Z",
      updatedAt: "2026-12-28T00:00:00.000Z",
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      unsettledAt: null,
      lastVisitedAt: null,
      titleRegeneration: null,
      deletedAt: null,
    };
    assert.isDefined(
      readRow(sampleRow),
      "makeJsonRowReader(OrchestrationV2ThreadShellJson) returned undefined on a standard default-mode shell row, defeating the startup shell cache fast path!",
    );
  });

  it("Part 10 ATTACK — threadCacheEncoding readTurnTables misses whenever attempts has startedModes because ProviderInteractionMode now has ast.encoding", () => {
    const { attempts, nodes, providerTurns, messages, checkpoints } =
      OrchestrationV2ThreadProjectionJson.fields;
    const readTurnTables = makeJsonRowReader(
      Schema.Struct({ attempts, nodes, providerTurns, messages, checkpoints }),
    );
    const tables = {
      attempts: [
        {
          id: RunAttemptId.make("attempt:hotpath"),
          runId: RunId.make("run:hotpath"),
          attemptOrdinal: PositiveInt.make(1),
          rootNodeId: NodeId.make("node:hotpath"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerThreadId: ProviderThreadId.make("pt:hotpath"),
          providerTurnId: null,
          reason: "initial",
          status: "completed",
          startedAt: "2026-12-28T00:00:00.000Z",
          completedAt: "2026-12-28T00:00:01.000Z",
          startedModes: { runtimeMode: "full-access", interactionMode: "default" },
        },
      ],
      nodes: [],
      providerTurns: [],
      messages: [],
      checkpoints: [],
    };
    assert.isDefined(
      readTurnTables(tables),
      "readTurnTables returned undefined for a normal thread with startedModes, defeating the thread cache fast path across all 5 turn tables!",
    );
  });
});
