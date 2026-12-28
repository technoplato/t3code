import { assert, describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { GOLD_STANDARD_INTERACTION_MODE } from "@t3tools/contracts/interactionModes.on";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makeSubagentChildThread } from "@t3tools/provider-core/server/subagentProjection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { resolveInteractionMode } from "../mcp/delegatedTaskModes.ts";
import { assertBroadestAccess, assertFullAccess } from "../mcp/threadAccess.ts";
import * as ClaudeAdapter from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";

const bareId = ThreadId.make("5d0b4a3e-8c1f-4a52-9d37-2f6c7e1b9a04");
const client: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:gold-on-side"),
  requestNamespace: "client:gold-on-side",
  thread: undefined,
  client: {
    sessionId: "gold-on-side",
    label: "Claude Code",
    access: "full-access",
  },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

describe("Gold Standard on-side server seam behavior (#4313)", () => {
  it("never copies parent interactionMode gold-standard onto a subagent child thread", () => {
    const parentThreadId = ThreadId.make("thread:subagent-gold-parent");
    const parentProviderInstanceId = ProviderInstanceId.make("codex");
    const parentModelSelection: ModelSelection = {
      instanceId: parentProviderInstanceId,
      model: "gpt-5.4",
    };
    const now = DateTime.makeUnsafe("2026-07-24T09:00:00.000Z");
    const parent: OrchestrationV2AppThread = {
      createdBy: "user",
      creationSource: "web",
      id: parentThreadId,
      projectId: ProjectId.make("project:subagent-gold"),
      title: "Gold parent",
      providerInstanceId: parentProviderInstanceId,
      modelSelection: parentModelSelection,
      runtimeMode: "full-access",
      interactionMode: GOLD_STANDARD_INTERACTION_MODE,
      branch: "feature/source",
      worktreePath: "/tmp/source-worktree",
      activeProviderThreadId: ProviderThreadId.make("provider-thread:gold-parent"),
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: parentThreadId,
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      deletedAt: null,
      historyOrigin: "v1_import",
    };
    const child = makeSubagentChildThread({
      parentThread: parent,
      childThreadId: ThreadId.make("thread:subagent-child-gold"),
      parentNodeId: NodeId.make("node:delegated-task-gold"),
      activeProviderThreadId: null,
      providerInstanceId: parentProviderInstanceId,
      modelSelection: parentModelSelection,
      title: "Child of gold parent",
      now,
      createdBy: "agent",
      creationSource: "mcp",
    });
    assert.strictEqual(child.interactionMode, "default");
  });

  it.effect(
    "grants full-access and project commands to gold-standard mode and resolves delegation defaults",
    () =>
      Effect.gen(function* () {
        const goldCaller = {
          scope: client,
          caller: liveThreadShell(bareId, {
            runtimeMode: "full-access",
            interactionMode: GOLD_STANDARD_INTERACTION_MODE,
          }),
          limits: {
            runtimeMode: "full-access" as const,
            interactionMode: GOLD_STANDARD_INTERACTION_MODE,
          },
        };
        yield* assertFullAccess(goldCaller, "gold must have full access");
        yield* assertBroadestAccess(goldCaller, "run gold-standard workflows");
        expect(
          TaskFolders.projectCommandsForAgent(
            undefined,
            { runtimeMode: "full-access", interactionMode: GOLD_STANDARD_INTERACTION_MODE },
            undefined,
          ),
        ).toBe("permitted");
        expect(yield* resolveInteractionMode(GOLD_STANDARD_INTERACTION_MODE, undefined)).toBe(
          "default",
        );
        expect(yield* resolveInteractionMode(GOLD_STANDARD_INTERACTION_MODE, "inherit")).toBe(
          "default",
        );
        expect(
          yield* resolveInteractionMode(
            GOLD_STANDARD_INTERACTION_MODE,
            GOLD_STANDARD_INTERACTION_MODE,
          ),
        ).toBe(GOLD_STANDARD_INTERACTION_MODE);
      }),
  );

  it("distinguishes Claude effective query policy key for gold-standard mode", () => {
    const basePolicy = ClaudeAdapter.claudeRuntimeQueryPolicyForRuntimePolicy(
      ProviderAdapter.ProviderAdapterRuntimePolicy.make({
        runtimeMode: "approval-required",
        interactionMode: "default",
        cwd: "/workspace",
      }),
    );
    const goldPolicy = ClaudeAdapter.claudeRuntimeQueryPolicyForRuntimePolicy(
      ProviderAdapter.ProviderAdapterRuntimePolicy.make({
        runtimeMode: "approval-required",
        interactionMode: GOLD_STANDARD_INTERACTION_MODE,
        cwd: "/workspace",
      }),
    );
    const baseKey = ClaudeAdapter.claudeEffectiveQueryPolicyKey(basePolicy, {});
    const goldKey = ClaudeAdapter.claudeEffectiveQueryPolicyKey(goldPolicy, {});
    assert.notEqual(goldKey, baseKey);
  });
});
