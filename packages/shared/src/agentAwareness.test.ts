import { describe, expect, it } from "@effect/vitest";

import {
  type EnvironmentId,
  type ThreadId,
  RuntimeRequestId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { Project } from "@t3tools/contracts/project";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";

import {
  buildDirectLiveActivityAggregate,
  isAutomatedQuietCompletion,
  projectThreadAwarenessV2,
  subagentUserWait,
} from "./agentAwareness.ts";

const NOW = "2026-05-22T12:00:00.000Z";

const project = {
  title: "t3code",
} satisfies Pick<Project, "title">;

describe("projectThreadAwarenessV2", () => {
  const updatedAt = DateTime.makeUnsafe(NOW);
  const v2Thread = (
    overrides: Partial<
      Pick<
        OrchestrationV2ThreadShell,
        | "activityRunStatus"
        | "captain"
        | "delegatedFrom"
        | "latestRunAgentTriggered"
        | "latestRunBackgroundWake"
        | "latestRunHasOutputSchema"
        | "latestRunQuiet"
        | "latestRunStopRequested"
        | "status"
        | "pendingBackgroundTasks"
        | "pendingRuntimeRequest"
        | "lineage"
        | "settledOverride"
      >
    > = {},
  ) => ({
    id: "thread-2" as ThreadId,
    lineage: {
      rootThreadId: "thread-2" as ThreadId,
      parentThreadId: null,
      relationshipToParent: null,
    },
    title: "Integrate orchestration",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    status: "running" as const,
    pendingRuntimeRequest: null,
    settledOverride: null,
    updatedAt,
    ...overrides,
  });

  it.each([
    ["holds a wake run", true, [{ taskId: "watch", kind: "monitor" as const }], "running"],
    [
      "completes a run the user started",
      false,
      [{ taskId: "watch", kind: "monitor" as const }],
      "completed",
    ],
  ] as const)("%s while a monitor wakes the thread", (_, latestRunBackgroundWake, tasks, phase) => {
    expect(
      projectThreadAwarenessV2({
        environmentId: "env-1" as EnvironmentId,
        project,
        thread: v2Thread({
          status: "completed",
          latestRunBackgroundWake,
          pendingBackgroundTasks: [...tasks],
        }),
      })?.phase,
    ).toBe(phase);
  });

  it.each([
    ["running", "subagent"],
    ["running", "side chat"],
    ["running", "hidden"],
  ] as const)("does not publish %s %s activity", (status, kind) => {
    expect(
      projectThreadAwarenessV2({
        environmentId: "env-1" as EnvironmentId,
        project,
        thread: v2Thread({
          status,
          lineage:
            kind === "hidden"
              ? {
                  rootThreadId: "hidden-root" as ThreadId,
                  parentThreadId: null,
                  relationshipToParent: null,
                  hidden: true,
                }
              : {
                  rootThreadId: "parent" as ThreadId,
                  parentThreadId: "parent" as ThreadId,
                  ...(kind === "subagent"
                    ? { relationshipToParent: "subagent" }
                    : { relationshipToParent: "fork", sideChat: true }),
                },
        }),
      }),
    ).toBeNull();
  });

  it("never surfaces user waits from hidden subagent threads", () => {
    expect(
      subagentUserWait({
        creationSource: "mcp",
        ...v2Thread({
          activityRunStatus: "running",
          lineage: {
            rootThreadId: "hidden-root" as ThreadId,
            parentThreadId: "hidden-root" as ThreadId,
            relationshipToParent: "subagent",
            hidden: true,
          },
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("hidden-approval"),
            kind: "command",
            createdAt: updatedAt,
            blocking: true,
          },
        }),
      }),
    ).toBeNull();
  });

  it("lets a side chat's wait on the user reach its parent, but not its own cards", () => {
    const sideChat = (overrides: Parameters<typeof v2Thread>[0]) =>
      subagentUserWait({
        creationSource: "web",
        ...v2Thread({
          lineage: {
            rootThreadId: "parent" as ThreadId,
            parentThreadId: "parent" as ThreadId,
            relationshipToParent: "fork",
            sideChat: true,
          },
          ...overrides,
        }),
      });
    expect(
      sideChat({
        status: "completed",
        pendingBackgroundTasks: [
          { taskId: "login", kind: "command", awaited: true, needsUserAction: true },
        ],
      }),
    ).toEqual({ id: "background:login", waitsForInput: true });
    expect(
      sideChat({
        activityRunStatus: "running",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("side-chat-approval"),
          kind: "command",
          createdAt: updatedAt,
          blocking: true,
        },
      }),
    ).toBeNull();
  });

  it("keeps what outlives a subagent's run waiting on the user after that run ends", () => {
    const finishedChild = (userOnly: boolean, runningSubagentCount?: number) =>
      subagentUserWait({
        creationSource: "mcp",
        ...v2Thread({
          status: "completed",
          activityRunStatus: null,
          lineage: {
            rootThreadId: "parent" as ThreadId,
            parentThreadId: "parent" as ThreadId,
            relationshipToParent: "subagent",
          },
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("request-link-card"),
            kind: runningSubagentCount === undefined ? "user_input" : "command",
            createdAt: updatedAt,
            userOnly,
          },
        }),
        ...(runningSubagentCount === undefined ? {} : { runningSubagentCount }),
      });
    expect(finishedChild(true)).toEqual({ id: "request-link-card", waitsForInput: true });
    // An ordinary question from a finished subagent still does not reach the user.
    expect(finishedChild(false)).toBeNull();
    // Its background agent can still wait for an approval.
    expect(finishedChild(false, 1)).toEqual({ id: "request-link-card", waitsForInput: false });
    expect(finishedChild(false, 0)).toBeNull();
  });

  it("still reports outcomes for threads stored with a null delegatedFrom", () => {
    expect(
      projectThreadAwarenessV2({
        environmentId: "env-1" as EnvironmentId,
        project,
        // MCP-launched threads store `delegatedFrom: null` at runtime.
        thread: { ...v2Thread({ status: "completed" }), delegatedFrom: null as never },
      })?.phase,
    ).toBe("completed");
  });

  it.each([
    ["completed", "completed", false],
    ["monitor-held", "completed", true],
  ] as const)("removes settled %s work", (_, status, latestRunBackgroundWake) => {
    expect(
      projectThreadAwarenessV2({
        environmentId: "env-1" as EnvironmentId,
        project,
        thread: v2Thread({
          status,
          settledOverride: "settled",
          latestRunBackgroundWake,
          pendingBackgroundTasks: [{ taskId: "watch", kind: "monitor" }],
        }),
      }),
    ).toBeNull();
  });

  it.each(["starting", "running", "waiting"] as const)(
    "keeps settled %s work visible",
    (status) => {
      expect(
        projectThreadAwarenessV2({
          environmentId: "env-1" as EnvironmentId,
          project,
          thread: v2Thread({ status, settledOverride: "settled" }),
        }),
      ).toMatchObject({ phase: status === "starting" ? "starting" : "running" });
    },
  );

  it.each(["user_input", "command"] as const)(
    "keeps a settled terminal thread with a pending %s request",
    (kind) => {
      expect(
        projectThreadAwarenessV2({
          environmentId: "env-1" as EnvironmentId,
          project,
          thread: v2Thread({
            status: "completed",
            settledOverride: "settled",
            pendingRuntimeRequest: {
              id: RuntimeRequestId.make("request-settled"),
              kind,
              createdAt: updatedAt,
            },
          }),
        }),
      ).toMatchObject({
        phase: kind === "user_input" ? "waiting_for_input" : "waiting_for_approval",
      });
    },
  );

  it.each([
    ["only a dev server", "completed", [{ taskId: "dev", kind: "command" }]],
    [
      "a command the agent waits on",
      "running",
      [{ taskId: "tests", kind: "command", awaited: true }],
    ],
    [
      "a sign-in only the user can approve",
      "waiting_for_input",
      [{ taskId: "login", kind: "command", awaited: true, needsUserAction: true }],
    ],
    [
      "a dev server and a subagent",
      "running",
      [
        { taskId: "dev", kind: "command" },
        { taskId: "review", kind: "subagent" },
      ],
    ],
  ] as const)("reports a completed run waiting on %s as %s", (_case, phase, tasks) => {
    expect(
      projectThreadAwarenessV2({
        environmentId: "env-1" as EnvironmentId,
        project,
        thread: v2Thread({ status: "completed", pendingBackgroundTasks: tasks }),
      }),
    ).toMatchObject({ phase });
  });

  it("reports an async question as input while the run keeps working", () => {
    const input = {
      environmentId: "env-1" as EnvironmentId,
      project,
      thread: v2Thread({
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("request-async"),
          kind: "user_input",
          createdAt: updatedAt,
          blocking: false,
        },
      }),
    };
    expect(projectThreadAwarenessV2(input)).toMatchObject({
      phase: "waiting_for_input",
      headline: "Waiting for input",
    });
  });

  it("does not present authentication refreshes or dynamic tool calls as user approvals", () => {
    for (const kind of ["auth_refresh", "dynamic_tool_call"] as const) {
      expect(
        projectThreadAwarenessV2({
          environmentId: "env-1" as EnvironmentId,
          project,
          thread: v2Thread({
            pendingRuntimeRequest: {
              id: RuntimeRequestId.make(`request-${kind}`),
              kind,
              createdAt: updatedAt,
            },
          }),
        }),
      ).toMatchObject({ phase: "running", headline: "Agent is working" });
    }
  });

  it("suppresses completed outputSchema daemons, non-captain agent-triggered turns, quiet captains, and background wakes while keeping human and captain message_user completions", () => {
    const envId = "env-1" as EnvironmentId;
    const captain = {
      promotedAt: NOW,
      status: "active",
    };

    expect(isAutomatedQuietCompletion({ latestRunStopRequested: true })).toBe(true);
    expect(isAutomatedQuietCompletion({ latestRunQuiet: true })).toBe(true);
    expect(isAutomatedQuietCompletion({ latestRunHasOutputSchema: true })).toBe(true);
    expect(
      isAutomatedQuietCompletion({
        delegatedFrom: {
          environmentId: envId,
          threadId: "parent" as ThreadId,
          title: "Parent thread",
        },
      }),
    ).toBe(true);
    expect(isAutomatedQuietCompletion({ latestRunAgentTriggered: true })).toBe(true);
    expect(isAutomatedQuietCompletion({ latestRunBackgroundWake: true })).toBe(true);
    expect(
      isAutomatedQuietCompletion({
        pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
      }),
    ).toBe(true);
    expect(isAutomatedQuietCompletion({})).toBe(false);
    expect(
      isAutomatedQuietCompletion({
        captain,
        latestRunQuiet: false,
        latestRunAgentTriggered: true,
      }),
    ).toBe(false);

    // Output-schema daemon suppressed on completed
    expect(
      projectThreadAwarenessV2({
        environmentId: envId,
        project,
        thread: v2Thread({ status: "completed", latestRunHasOutputSchema: true }),
      }),
    ).toBeNull();

    // Non-captain agent-triggered turn suppressed on completed
    expect(
      projectThreadAwarenessV2({
        environmentId: envId,
        project,
        thread: v2Thread({ status: "completed", latestRunAgentTriggered: true }),
      }),
    ).toBeNull();

    // Delegated-completion synthesis, replying scheduled task, and user-steered runs
    // have latestRunAgentTriggered: false and latestRunQuiet: false, so they stay announced.
    expect(
      projectThreadAwarenessV2({
        environmentId: envId,
        project,
        thread: v2Thread({
          status: "completed",
          latestRunAgentTriggered: false,
          latestRunQuiet: false,
          latestRunHasOutputSchema: false,
        }),
      })?.phase,
    ).toBe("completed");

    // Captain turn that called message_user (latestRunQuiet: false) still publishes completed
    expect(
      projectThreadAwarenessV2({
        environmentId: envId,
        project,
        thread: v2Thread({
          status: "completed",
          captain,
          latestRunQuiet: false,
          latestRunAgentTriggered: true,
        }),
      })?.phase,
    ).toBe("completed");
  });
});

describe("buildDirectLiveActivityAggregate", () => {
  const nowMs = Date.parse("2026-05-22T12:05:00.000Z");
  const recentUtc = DateTime.makeUnsafe("2026-05-22T12:03:00.000Z");
  const olderUtc = DateTime.makeUnsafe("2026-05-22T11:30:00.000Z");
  const visitedAfterUtc = DateTime.makeUnsafe("2026-05-22T12:04:00.000Z");

  const makeThread = (
    id: string,
    overrides: Partial<
      Parameters<typeof buildDirectLiveActivityAggregate>[0]["items"][number]["thread"]
    > = {},
  ) => ({
    id: id as ThreadId,
    lineage: {
      rootThreadId: id as ThreadId,
      parentThreadId: null,
      relationshipToParent: null,
    },
    title: `Task ${id}`,
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    status: "running" as const,
    pendingRuntimeRequest: null,
    settledOverride: null,
    updatedAt: recentUtc,
    archivedAt: null,
    deletedAt: null,
    hasActionableProposedPlan: false,
    lastVisitedAt: null,
    latestRunCompletedAt: null,
    snoozedAt: null,
    snoozedUntil: null,
    ...overrides,
  });

  it("orders attention > failed > working > recent unread completed and excludes read/stale/settled completions", () => {
    const aggregate = buildDirectLiveActivityAggregate({
      nowMs,
      urlScheme: "xyz.pisspoursoftware.harness.t3",
      items: [
        {
          environmentId: "env-1" as EnvironmentId,
          projectTitle: "t3code",
          thread: makeThread("done-unread", {
            status: "completed",
            latestRunCompletedAt: recentUtc,
          }),
        },
        {
          environmentId: "env-1" as EnvironmentId,
          projectTitle: "t3code",
          thread: makeThread("done-read", {
            status: "completed",
            latestRunCompletedAt: recentUtc,
            lastVisitedAt: visitedAfterUtc,
          }),
        },
        {
          environmentId: "env-1" as EnvironmentId,
          projectTitle: "t3code",
          thread: makeThread("done-stale", {
            status: "completed",
            latestRunCompletedAt: olderUtc,
            updatedAt: olderUtc,
          }),
        },
        {
          environmentId: "env-1" as EnvironmentId,
          projectTitle: "t3code",
          thread: makeThread("working-1", { status: "running" }),
        },
        {
          environmentId: "env-1" as EnvironmentId,
          projectTitle: "t3code",
          thread: makeThread("failed-unread", {
            status: "failed",
            latestRunCompletedAt: recentUtc,
          }),
        },
        {
          environmentId: "env-1" as EnvironmentId,
          projectTitle: "t3code",
          thread: makeThread("approval-1", {
            pendingRuntimeRequest: {
              id: RuntimeRequestId.make("req-1"),
              kind: "command",
              createdAt: recentUtc,
            },
          }),
        },
        {
          environmentId: "env-1" as EnvironmentId,
          projectTitle: "t3code",
          thread: makeThread("plan-1", {
            status: "completed",
            hasActionableProposedPlan: true,
            latestRunCompletedAt: recentUtc,
          }),
        },
      ],
    });

    expect(aggregate.urlScheme).toBe("xyz.pisspoursoftware.harness.t3");
    expect(aggregate.activeCount).toBe(3);
    expect(aggregate.subtitle).toBe("2 agents need attention");
    expect(aggregate.activities.map((row) => [row.threadId, row.phase, row.status])).toEqual([
      ["approval-1", "waiting_for_approval", "Approval"],
      ["plan-1", "waiting_for_input", "Input"],
      ["failed-unread", "failed", "Failed"],
      ["working-1", "running", "Working"],
      ["done-unread", "completed", "Done"],
    ]);
  });

  const aggregateSignature = (aggregate: ReturnType<typeof buildDirectLiveActivityAggregate>) =>
    JSON.stringify({
      activeCount: aggregate.activeCount,
      subtitle: aggregate.subtitle,
      activities: aggregate.activities.map((row) => [
        row.threadId,
        row.phase,
        row.status,
        row.threadTitle,
        row.projectTitle,
      ]),
    });

  it("keeps running row order and signature stable when running threads advance updatedAt", () => {
    const envId = "env-1" as EnvironmentId;
    const startedEarlier = DateTime.makeUnsafe("2026-05-22T12:00:00.000Z");
    const startedLater = DateTime.makeUnsafe("2026-05-22T12:01:00.000Z");
    const step1 = DateTime.makeUnsafe("2026-05-22T12:02:00.000Z");
    const step2 = DateTime.makeUnsafe("2026-05-22T12:04:30.000Z");

    const before = buildDirectLiveActivityAggregate({
      nowMs,
      items: [
        {
          environmentId: envId,
          projectTitle: "t3code",
          thread: makeThread("run-a", {
            activityRunStartedAt: startedEarlier,
            latestRunStartedAt: startedEarlier,
            updatedAt: step1,
          }),
        },
        {
          environmentId: envId,
          projectTitle: "t3code",
          thread: makeThread("run-b", {
            activityRunStartedAt: startedLater,
            latestRunStartedAt: startedLater,
            updatedAt: step1,
          }),
        },
      ],
    });

    // Older-started run-a emits a newer step; order and signature must not change.
    const after = buildDirectLiveActivityAggregate({
      nowMs,
      items: [
        {
          environmentId: envId,
          projectTitle: "t3code",
          thread: makeThread("run-a", {
            activityRunStartedAt: startedEarlier,
            latestRunStartedAt: startedEarlier,
            updatedAt: step2,
          }),
        },
        {
          environmentId: envId,
          projectTitle: "t3code",
          thread: makeThread("run-b", {
            activityRunStartedAt: startedLater,
            latestRunStartedAt: startedLater,
            updatedAt: step1,
          }),
        },
      ],
    });

    expect(before.activities.map((r) => r.threadId)).toEqual(["run-b", "run-a"]);
    expect(after.activities.map((r) => r.threadId)).toEqual(["run-b", "run-a"]);
    expect(aggregateSignature(after)).toBe(aggregateSignature(before));
  });

  it("still changes signature when a thread starts, waits, fails, or finishes", () => {
    const envId = "env-1" as EnvironmentId;
    const t0 = DateTime.makeUnsafe("2026-05-22T12:00:00.000Z");
    const t1 = DateTime.makeUnsafe("2026-05-22T12:01:00.000Z");
    const t2 = DateTime.makeUnsafe("2026-05-22T12:02:00.000Z");
    const t3 = DateTime.makeUnsafe("2026-05-22T12:03:00.000Z");

    const baseItems = [
      {
        environmentId: envId,
        projectTitle: "t3code",
        thread: makeThread("run-a", { activityRunStartedAt: t0, updatedAt: t1 }),
      },
      {
        environmentId: envId,
        projectTitle: "t3code",
        thread: makeThread("run-b", { activityRunStartedAt: t1, updatedAt: t1 }),
      },
    ];
    const baseSig = aggregateSignature(
      buildDirectLiveActivityAggregate({ nowMs, items: baseItems }),
    );

    // 1. A third thread starts.
    const startedSig = aggregateSignature(
      buildDirectLiveActivityAggregate({
        nowMs,
        items: [
          ...baseItems,
          {
            environmentId: envId,
            projectTitle: "t3code",
            thread: makeThread("run-c", {
              status: "starting",
              activityRunStartedAt: t2,
              updatedAt: t2,
            }),
          },
        ],
      }),
    );
    expect(startedSig).not.toBe(baseSig);

    // 2. A running thread waits for approval.
    const waitingAgg = buildDirectLiveActivityAggregate({
      nowMs,
      items: [
        {
          environmentId: envId,
          projectTitle: "t3code",
          thread: makeThread("run-a", {
            activityRunStartedAt: t0,
            updatedAt: t2,
            pendingRuntimeRequest: {
              id: RuntimeRequestId.make("req-wait"),
              kind: "command",
              createdAt: t2,
            },
          }),
        },
        baseItems[1]!,
      ],
    });
    expect(waitingAgg.activities[0]?.threadId).toBe("run-a");
    expect(aggregateSignature(waitingAgg)).not.toBe(baseSig);

    // 3. A running thread fails.
    const failedAgg = buildDirectLiveActivityAggregate({
      nowMs,
      items: [
        {
          environmentId: envId,
          projectTitle: "t3code",
          thread: makeThread("run-a", {
            status: "failed",
            latestRunCompletedAt: t2,
            updatedAt: t2,
          }),
        },
        baseItems[1]!,
      ],
    });
    expect(failedAgg.activities[0]?.threadId).toBe("run-a");
    expect(aggregateSignature(failedAgg)).not.toBe(baseSig);

    // 4. A running thread finishes.
    const finishedAgg = buildDirectLiveActivityAggregate({
      nowMs,
      items: [
        {
          environmentId: envId,
          projectTitle: "t3code",
          thread: makeThread("run-a", {
            status: "completed",
            latestRunCompletedAt: t3,
            updatedAt: t3,
          }),
        },
        baseItems[1]!,
      ],
    });
    expect(finishedAgg.activeCount).toBe(1);
    expect(aggregateSignature(finishedAgg)).not.toBe(baseSig);
  });

  it("keeps the same five visible rows when more than five running threads only advance updatedAt", () => {
    const envId = "env-1" as EnvironmentId;
    const mk = (index: number, updatedSec: number) => ({
      environmentId: envId,
      projectTitle: "t3code",
      thread: makeThread(`run-${index}`, {
        activityRunStartedAt: DateTime.makeUnsafe(`2026-05-22T12:00:0${index}.000Z`),
        updatedAt: DateTime.makeUnsafe(
          `2026-05-22T12:03:${String(updatedSec).padStart(2, "0")}.000Z`,
        ),
      }),
    });

    const initial = buildDirectLiveActivityAggregate({
      nowMs,
      items: [mk(1, 10), mk(2, 10), mk(3, 10), mk(4, 10), mk(5, 10), mk(6, 10), mk(7, 10)],
    });

    // Hidden threads run-1 and run-2 plus older visible run-3 step most recently.
    const afterSteps = buildDirectLiveActivityAggregate({
      nowMs,
      items: [mk(1, 59), mk(2, 58), mk(3, 57), mk(4, 10), mk(5, 10), mk(6, 10), mk(7, 10)],
    });

    expect(initial.activeCount).toBe(7);
    expect(initial.activities.map((r) => r.threadId)).toEqual([
      "run-7",
      "run-6",
      "run-5",
      "run-4",
      "run-3",
    ]);
    expect(afterSteps.activities.map((r) => r.threadId)).toEqual([
      "run-7",
      "run-6",
      "run-5",
      "run-4",
      "run-3",
    ]);
    expect(aggregateSignature(afterSteps)).toBe(aggregateSignature(initial));
  });
});
