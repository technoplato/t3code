import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { threadKey } from "./entities.ts";
import {
  deriveUnreadNotificationFromShell,
  deriveUnreadNotifications,
  deriveUnreadNotificationView,
  encodeUnreadNotificationPreviewTargets,
  partitionUnreadNotifications,
  resolveUnreadNotificationDetail,
  sortUnreadNotifications,
  toggleUnreadNotificationStatusFilter,
  unreadNotificationCountSubtitle,
  unreadNotificationVisitedTimestamp,
} from "./unreadNotifications.ts";

const ENV_1 = EnvironmentId.make("env-1");
const T1 = DateTime.makeUnsafe("2026-12-05T12:00:00.000Z");
const T2 = DateTime.makeUnsafe("2026-12-05T12:05:00.000Z");
const T3 = DateTime.makeUnsafe("2026-12-05T12:10:00.000Z");

function makeShell(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const id = overrides.id ?? ThreadId.make("thread-1");
  return {
    id,
    projectId: ProjectId.make("proj-1"),
    title: "Refactor auth",
    providerInstanceId: "codex" as never,
    modelSelection: { instanceId: "codex" as never, model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    linkedPullRequest: null,
    pullRequests: [],
    branchPullRequest: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: id,
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: "run-1" as never,
    activeRunId: null,
    status: "completed",
    pendingRuntimeRequest: null,
    latestVisibleMessage: {
      id: "msg-1" as never,
      role: "assistant",
      text: "  All checks passed.\nReady to review.  ",
      updatedAt: T2,
    },
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: T1,
    updatedAt: T2,
    latestRunRequestedAt: T1,
    latestRunStartedAt: T1,
    latestRunCompletedAt: T2,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: T1,
    deletedAt: null,
    ...overrides,
  };
}

describe("deriveUnreadNotificationFromShell", () => {
  it("keeps a captain's unseen message listed after a quiet wake, and drops it once read", () => {
    const derive = (overrides: Partial<OrchestrationV2ThreadShell>) =>
      deriveUnreadNotificationFromShell({
        environmentId: ENV_1,
        shell: makeShell({
          captain: { promotedAt: "2026-12-05T11:00:00.000Z" },
          latestRunQuiet: true,
          latestRunBackgroundWake: true,
          latestRunCompletedAt: T3,
          lastResultAt: T2,
          ...overrides,
        }),
      });
    expect(derive({ lastVisitedAt: T1 })).toMatchObject({
      kind: "completion",
      timestampMs: DateTime.toEpochMillis(T2),
    });
    expect(derive({ lastVisitedAt: T2 })).toBeNull();
    expect(derive({ lastVisitedAt: T1, lastResultAt: null })).toBeNull();
  });

  it("returns unread completions with normalized preview and deep link, and omits read/archived/settled/unlisted threads", () => {
    const unread = deriveUnreadNotificationFromShell({
      environmentId: ENV_1,
      shell: makeShell(),
      projectTitle: "t3code",
      environmentLabel: "M5 Mac Mini",
    });
    expect(unread).toEqual({
      environmentId: ENV_1,
      threadId: ThreadId.make("thread-1"),
      projectId: ProjectId.make("proj-1"),
      projectKey: "t3code",
      title: "Refactor auth",
      preview: "All checks passed. Ready to review.",
      kind: "completion",
      timestampMs: DateTime.toEpochMillis(T2),
      projectTitle: "t3code",
      environmentLabel: "M5 Mac Mini",
      branch: null,
      lastError: null,
      goalObjective: null,
      backgroundTaskDescription: null,
      pendingRequestKind: null,
      pendingGuestMessageCount: 0,
      deepLink: "/threads/env-1/thread-1",
      canMarkRead: true,
    });

    // Never-visited threads with completed runs are unread too (not just recently visited ones).
    expect(
      deriveUnreadNotificationFromShell({
        environmentId: ENV_1,
        shell: makeShell({ lastVisitedAt: null }),
      })?.kind,
    ).toBe("completion");

    expect(
      deriveUnreadNotificationFromShell({
        environmentId: ENV_1,
        shell: makeShell({ lastVisitedAt: T2 }),
      }),
    ).toBeNull();

    expect(
      deriveUnreadNotificationFromShell({
        environmentId: ENV_1,
        shell: makeShell({ latestRunQuiet: true }),
      }),
    ).toBeNull();

    expect(
      deriveUnreadNotificationFromShell({
        environmentId: ENV_1,
        shell: makeShell({ latestRunStopRequested: true }),
      }),
    ).toBeNull();

    // Structured-output daemons, non-captain agent wakes, and daemon failures do not inflate unread counts.
    expect(
      deriveUnreadNotificationFromShell({
        environmentId: ENV_1,
        shell: makeShell({ latestRunHasOutputSchema: true }),
      }),
    ).toBeNull();

    expect(
      deriveUnreadNotificationFromShell({
        environmentId: ENV_1,
        shell: makeShell({ latestRunAgentTriggered: true }),
      }),
    ).toBeNull();

    expect(
      deriveUnreadNotificationFromShell({
        environmentId: ENV_1,
        shell: makeShell({
          status: "failed",
          createdBy: "agent",
          latestRunHasOutputSchema: true,
        }),
      }),
    ).toBeNull();

    // Captain message_user outcomes still surface as unread completions.
    expect(
      deriveUnreadNotificationFromShell({
        environmentId: ENV_1,
        shell: makeShell({
          captain: { promotedAt: "2026-12-05T12:00:00.000Z" },
          latestRunQuiet: false,
          latestRunAgentTriggered: true,
        }),
      })?.kind,
    ).toBe("completion");

    expect(
      deriveUnreadNotificationFromShell({
        environmentId: ENV_1,
        shell: makeShell({ archivedAt: T3 }),
      }),
    ).toBeNull();

    expect(
      deriveUnreadNotificationFromShell({
        environmentId: ENV_1,
        shell: makeShell({ settledOverride: "settled" }),
      }),
    ).toBeNull();

    expect(
      deriveUnreadNotificationFromShell({
        environmentId: ENV_1,
        shell: makeShell({
          lineage: {
            rootThreadId: ThreadId.make("parent"),
            parentThreadId: ThreadId.make("parent"),
            relationshipToParent: "subagent",
          },
        }),
      }),
    ).toBeNull();

    expect(
      deriveUnreadNotificationFromShell({
        environmentId: ENV_1,
        shell: makeShell({
          lineage: {
            rootThreadId: ThreadId.make("parent"),
            parentThreadId: ThreadId.make("parent"),
            relationshipToParent: null,
            sideChat: true,
          },
        }),
      }),
    ).toBeNull();
  });

  it("classifies pending approvals, input prompts, subagent waits, proposed plans, and failures accurately", () => {
    const approval = deriveUnreadNotificationFromShell({
      environmentId: ENV_1,
      shell: makeShell({
        status: "running",
        pendingRuntimeRequest: { id: "req-1" as never, kind: "command", createdAt: T3 },
      }),
    });
    expect(approval?.kind).toBe("approval");
    expect(approval?.canMarkRead).toBe(false);

    const inputPrompt = deriveUnreadNotificationFromShell({
      environmentId: ENV_1,
      shell: makeShell({
        status: "running",
        pendingRuntimeRequest: { id: "req-2" as never, kind: "user_input", createdAt: T3 },
      }),
    });
    expect(inputPrompt?.kind).toBe("input");
    expect(inputPrompt?.canMarkRead).toBe(false);

    // auth_refresh is handled silently and is not a user approval notification.
    expect(
      deriveUnreadNotificationFromShell({
        environmentId: ENV_1,
        shell: makeShell({
          status: "running",
          pendingRuntimeRequest: { id: "req-auth" as never, kind: "auth_refresh", createdAt: T3 },
        }),
      }),
    ).toBeNull();

    const subagentWait = deriveUnreadNotificationFromShell({
      environmentId: ENV_1,
      shell: makeShell({ status: "running" }),
      pendingSubagentRequest: "user_input",
    });
    expect(subagentWait?.kind).toBe("input");
    expect(subagentWait?.canMarkRead).toBe(false);

    const plan = deriveUnreadNotificationFromShell({
      environmentId: ENV_1,
      shell: makeShell({
        status: "completed",
        lastVisitedAt: T3,
        hasActionableProposedPlan: true,
      }),
    });
    expect(plan?.kind).toBe("plan");
    expect(plan?.canMarkRead).toBe(false);

    const failed = deriveUnreadNotificationFromShell({
      environmentId: ENV_1,
      shell: makeShell({ status: "failed", lastVisitedAt: T1 }),
    });
    expect(failed?.kind).toBe("failure");
    expect(failed?.canMarkRead).toBe(true);
  });

  it("hides snoozed completions while snoozed, but surfaces fresh failures after snoozedAt", () => {
    const snoozedCompletion = deriveUnreadNotificationFromShell({
      environmentId: ENV_1,
      shell: makeShell({
        status: "completed",
        latestRunCompletedAt: T2,
        snoozedAt: T1,
        snoozedUntil: T3,
      }),
      nowMs: DateTime.toEpochMillis(T2),
    });
    expect(snoozedCompletion).toBeNull();

    const freshFailure = deriveUnreadNotificationFromShell({
      environmentId: ENV_1,
      shell: makeShell({
        status: "failed",
        latestRunCompletedAt: T2,
        snoozedAt: T1,
        snoozedUntil: T3,
      }),
      nowMs: DateTime.toEpochMillis(T2),
    });
    expect(freshFailure?.kind).toBe("failure");
  });

  it("sorts pending attention items before completions and newest first within each group", () => {
    const olderCompletion = deriveUnreadNotificationFromShell({
      environmentId: ENV_1,
      shell: makeShell({
        id: ThreadId.make("t-old"),
        title: "Older done",
        latestRunCompletedAt: T2,
      }),
    })!;
    const newerCompletion = deriveUnreadNotificationFromShell({
      environmentId: ENV_1,
      shell: makeShell({
        id: ThreadId.make("t-new"),
        title: "Newer done",
        latestRunCompletedAt: T3,
      }),
    })!;
    const approval = deriveUnreadNotificationFromShell({
      environmentId: ENV_1,
      shell: makeShell({
        id: ThreadId.make("t-approve"),
        title: "Needs approval",
        status: "running",
        pendingRuntimeRequest: { id: "req-1" as never, kind: "command", createdAt: T1 },
      }),
    })!;

    const sorted = sortUnreadNotifications([olderCompletion, newerCompletion, approval]);
    expect(sorted.map((item) => item.threadId)).toEqual([
      ThreadId.make("t-approve"),
      ThreadId.make("t-new"),
      ThreadId.make("t-old"),
    ]);
  });

  it("falls back to localLastVisitedAt only when server lastVisitedAt is undefined, excludes delegated child rows, and partitions cleanly", () => {
    const legacyShell = { ...makeShell({ id: ThreadId.make("t-legacy") }) };
    delete (legacyShell as { lastVisitedAt?: unknown }).lastVisitedAt;

    expect(
      deriveUnreadNotificationFromShell({
        environmentId: ENV_1,
        shell: legacyShell,
        localLastVisitedAt: DateTime.formatIso(T2),
      }),
    ).toBeNull();

    // Server `null` (never visited) is authoritative and ignores stale local timestamps.
    expect(
      deriveUnreadNotificationFromShell({
        environmentId: ENV_1,
        shell: makeShell({ id: ThreadId.make("t-server-null"), lastVisitedAt: null }),
        localLastVisitedAt: DateTime.formatIso(T3),
      })?.kind,
    ).toBe("completion");

    const ENV_2 = EnvironmentId.make("env-2");
    const approvalShell = makeShell({
      id: ThreadId.make("t-approval"),
      status: "running",
      pendingRuntimeRequest: { id: "req-1" as never, kind: "command", createdAt: T3 },
    });
    const delegatedShell = makeShell({ id: ThreadId.make("t-delegated") });
    const completedShell = makeShell({ id: ThreadId.make("t-done") });

    const items = deriveUnreadNotifications({
      threads: [
        {
          environmentId: ENV_1,
          id: approvalShell.id,
          projectId: approvalShell.projectId,
          source: approvalShell,
          pendingSubagentRequest: null,
        },
        {
          environmentId: ENV_1,
          id: delegatedShell.id,
          projectId: delegatedShell.projectId,
          source: delegatedShell,
          pendingSubagentRequest: null,
        },
        {
          environmentId: ENV_2,
          id: completedShell.id,
          projectId: completedShell.projectId,
          source: completedShell,
          pendingSubagentRequest: null,
        },
      ],
      delegatedUnderParent: new Set([
        threadKey({ environmentId: ENV_1, threadId: delegatedShell.id }),
      ]),
      environmentLabelOf: (envId) => (envId === ENV_1 ? "Local" : "Mini"),
      nowMs: DateTime.toEpochMillis(T3),
    });

    expect(items.map((item) => item.threadId)).toEqual([
      ThreadId.make("t-approval"),
      ThreadId.make("t-done"),
    ]);
    const partitioned = partitionUnreadNotifications(items);
    expect(partitioned.attentionItems.map((item) => item.threadId)).toEqual([
      ThreadId.make("t-approval"),
    ]);
    expect(partitioned.completedItems.map((item) => item.threadId)).toEqual([
      ThreadId.make("t-done"),
    ]);
    expect(partitioned.showEnvironmentLabel).toBe(true);
    expect(
      unreadNotificationVisitedTimestamp(DateTime.toEpochMillis(T3), DateTime.toEpochMillis(T1)),
    ).toBe(DateTime.formatIso(T3));
    expect(unreadNotificationCountSubtitle(2)).toBe("2 unread");
    expect(unreadNotificationCountSubtitle(0)).toBe("All caught up");
  });

  it("computes faceted status and project filters and resolves live activity/reply/error details", () => {
    const approval = deriveUnreadNotificationFromShell({
      environmentId: ENV_1,
      shell: makeShell({
        id: ThreadId.make("t-approve"),
        projectId: ProjectId.make("proj-scribe"),
        title: "Voice Triage",
        branch: "feat/triage",
        status: "running",
        latestVisibleMessage: null,
        pendingRuntimeRequest: { id: "req-1" as never, kind: "command", createdAt: T3 },
      }),
      projectTitle: "Scribe",
      environmentLabel: "M5",
    })!;
    const failed = deriveUnreadNotificationFromShell({
      environmentId: ENV_1,
      shell: makeShell({
        id: ThreadId.make("t-fail"),
        projectId: ProjectId.make("proj-t3"),
        title: "Build release",
        status: "failed",
        lastError: "Exit code 1 in swift build",
        latestVisibleMessage: null,
        lastVisitedAt: T1,
      }),
      projectTitle: "t3code",
      environmentLabel: "M5",
    })!;
    const done = deriveUnreadNotificationFromShell({
      environmentId: ENV_1,
      shell: makeShell({
        id: ThreadId.make("t-done"),
        projectId: ProjectId.make("proj-scribe"),
        title: "Finish notes",
        status: "completed",
        latestVisibleMessage: null,
        lastVisitedAt: T1,
      }),
      projectTitle: "Scribe",
      environmentLabel: "M5",
    })!;

    const items = sortUnreadNotifications([done, failed, approval]);

    const initialView = deriveUnreadNotificationView(items);
    expect(initialView.hasProjectFilter).toBe(true);
    expect(initialView.hasActiveFilter).toBe(false);
    expect(initialView.projectChips.map((chip) => [chip.title, chip.count])).toEqual([
      ["Scribe", 2],
      ["t3code", 1],
    ]);
    expect(initialView.statusChips.map((chip) => [chip.key, chip.count])).toEqual([
      ["attention", 1],
      ["approval", 1],
      ["failure", 1],
      ["completion", 1],
    ]);

    const statuses = toggleUnreadNotificationStatusFilter([], "failure");
    const failedOnly = deriveUnreadNotificationView(items, { statuses, projectKey: null });
    expect(failedOnly.filteredItems.map((item) => item.threadId)).toEqual([
      ThreadId.make("t-fail"),
    ]);
    // Project chips reflect faceted counts within the active status filter.
    expect(failedOnly.projectChips.map((chip) => [chip.title, chip.count])).toEqual([
      ["t3code", 1],
      ["Scribe", 0],
    ]);

    const scribeAttention = deriveUnreadNotificationView(items, {
      statuses: ["attention"],
      projectKey: "scribe",
    });
    expect(scribeAttention.filteredItems.map((item) => item.threadId)).toEqual([
      ThreadId.make("t-approve"),
    ]);

    // Stale project filter clears automatically if no unread items belong to it anymore.
    const clearedProject = deriveUnreadNotificationView([done], {
      statuses: [],
      projectKey: "missing-project",
    });
    expect(clearedProject.activeProjectKey).toBeNull();
    expect(clearedProject.filteredItems).toHaveLength(1);

    const approvalDetail = resolveUnreadNotificationDetail(
      approval,
      {
        role: "assistant",
        text: "Running deploy",
        updatedAt: "2026-12-05T12:10:00.000Z" as never,
        activeActivity: "Waiting for shell command approval",
      },
      { showEnvironmentLabel: false },
    );
    expect(approvalDetail.statusLabel).toBe("Approve command");
    expect(approvalDetail.summaryRole).toBe("activity");
    expect(approvalDetail.summaryText).toBe("Now: Waiting for shell command approval");
    expect(approvalDetail.metadataLine).toBe("Approve command · Scribe · feat/triage");

    const failureDetail = resolveUnreadNotificationDetail(
      failed,
      {
        role: "assistant",
        text: "Previous message",
        updatedAt: "2026-12-05T12:05:00.000Z" as never,
        latestAssistantText: "Previous message",
      },
      { showEnvironmentLabel: true },
    );
    expect(failureDetail.summaryRole).toBe("error");
    expect(failureDetail.summaryText).toBe("Exit code 1 in swift build");
    expect(failureDetail.metadataLine).toBe("Thread failed · t3code · M5");

    const doneDetail = resolveUnreadNotificationDetail(
      done,
      {
        role: "assistant",
        text: "Summary landed",
        updatedAt: "2026-12-05T12:05:00.000Z" as never,
        latestAssistantText: "All checks green and ready to install.",
      },
      { showEnvironmentLabel: false },
    );
    expect(doneDetail.summaryRole).toBe("assistant");
    expect(doneDetail.summaryText).toBe("All checks green and ready to install.");

    expect(encodeUnreadNotificationPreviewTargets([])).toBe("");
    expect(encodeUnreadNotificationPreviewTargets([done, approval])).toBe(
      encodeUnreadNotificationPreviewTargets([approval, done]),
    );
  });
});
