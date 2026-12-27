import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveUnreadNotificationFromShell,
  sortUnreadNotifications,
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
      title: "Refactor auth",
      preview: "All checks passed. Ready to review.",
      kind: "completion",
      timestampMs: DateTime.toEpochMillis(T2),
      projectTitle: "t3code",
      environmentLabel: "M5 Mac Mini",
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
});
