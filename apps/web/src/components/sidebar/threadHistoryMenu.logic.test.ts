import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  matchesThreadHistorySearch,
  resolveThreadHistoryItemPresentation,
} from "./threadHistoryMenu.logic";

function makeShell(overrides: Partial<EnvironmentThreadShell> = {}): EnvironmentThreadShell {
  return {
    environmentId: EnvironmentId.make("env-1"),
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("proj-1"),
    title: "Test thread",
    providerInstanceId: ProviderInstanceId.make("antigravity"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-4-neon",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: ThreadId.make("thread-1"),
    },
    forkedFrom: null,
    linkOrigin: null,
    handoff: null,
    workflowRun: null,
    delegatedFrom: null,
    activeProviderThreadId: null,
    latestRun: {
      runId: RunId.make("run-1"),
      status: "completed",
      startedAt: "2026-12-02T13:55:00.000Z",
      completedAt: "2026-12-02T13:58:00.000Z",
      requestedAt: "2026-12-02T13:55:00.000Z",
      assistantMessageId: null,
    },
    runtime: null,
    latestUserMessageAt: "2026-12-02T13:55:00.000Z",
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 2,
    visibleItemCount: 2,
    createdAt: "2026-12-02T13:50:00.000Z",
    updatedAt: "2026-12-02T13:58:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    lastVisitedAt: "2026-12-02T13:56:00.000Z",
    deletedAt: null,
    source: {
      lastError: null,
      pendingRuntimeRequest: null,
    } as unknown as EnvironmentThreadShell["source"],
    ...overrides,
  };
}

describe("resolveThreadHistoryItemPresentation", () => {
  it("reports Done + Unread with the model summary when a run completed after last visit", () => {
    const presentation = resolveThreadHistoryItemPresentation({
      shell: makeShell(),
      preview: {
        role: "assistant",
        text: "Fixed the post-install Antigravity session check.",
        updatedAt: "2026-12-02T13:58:00.000Z",
      },
      visitedAt: Date.parse("2026-12-02T13:50:00.000Z"),
      localLastVisitedAt: undefined,
      nowIso: "2026-12-02T14:00:00.000Z",
    });

    expect(presentation.status).toEqual({ kind: "done", label: "Done", startedAt: null });
    expect(presentation.readState).toBe("unread");
    expect(presentation.summary).toEqual({
      role: "assistant",
      text: "Fixed the post-install Antigravity session check.",
    });
    expect(presentation.activityTimestamp).toBe("2026-12-02T13:58:00.000Z");
    expect(presentation.showVisitedTime).toBe(true);
  });

  it("reports Done + Read when visited after completion and keeps visited time visible", () => {
    const presentation = resolveThreadHistoryItemPresentation({
      shell: makeShell({ lastVisitedAt: "2026-12-02T13:58:20.000Z" }),
      preview: {
        role: "assistant",
        text: "All tests green.",
        updatedAt: "2026-12-02T13:58:00.000Z",
      },
      visitedAt: Date.parse("2026-12-02T13:58:20.000Z"),
      localLastVisitedAt: undefined,
      nowIso: "2026-12-02T14:00:00.000Z",
    });

    expect(presentation.status).toEqual({ kind: "done", label: "Done", startedAt: null });
    expect(presentation.readState).toBe("read");
    expect(presentation.showVisitedTime).toBe(true);
  });

  it("reports Working with elapsed start time and user prompt summary while running", () => {
    const presentation = resolveThreadHistoryItemPresentation({
      shell: makeShell({
        latestRun: {
          runId: RunId.make("run-2"),
          status: "running",
          startedAt: "2026-12-02T13:59:00.000Z",
          completedAt: null,
          requestedAt: "2026-12-02T13:59:00.000Z",
          assistantMessageId: null,
        },
        runtime: {
          status: "running",
          providerInstanceId: ProviderInstanceId.make("antigravity"),
          providerName: "antigravity",
          activeRunId: RunId.make("run-2"),
          activityStartedAt: "2026-12-02T13:59:00.000Z",
          lastError: null,
          lastErrorClass: null,
          lastErrorCode: null,
          usageLimitResetAt: null,
          updatedAt: "2026-12-02T13:59:00.000Z",
        },
        lastVisitedAt: "2026-12-02T13:59:05.000Z",
      }),
      preview: {
        role: "user",
        text: "Install on iPad and Mac laptop too.",
        updatedAt: "2026-12-02T13:59:00.000Z",
      },
      visitedAt: Date.parse("2026-12-02T13:59:05.000Z"),
      localLastVisitedAt: undefined,
      nowIso: "2026-12-02T14:00:00.000Z",
    });

    expect(presentation.status).toEqual({
      kind: "working",
      label: "Working",
      startedAt: "2026-12-02T13:59:00.000Z",
    });
    expect(presentation.readState).toBeNull();
    expect(presentation.summary).toEqual({
      role: "user",
      text: "Install on iPad and Mac laptop too.",
    });
  });

  it("falls back to shell lastError when a failed thread has no message preview", () => {
    const presentation = resolveThreadHistoryItemPresentation({
      shell: makeShell({
        latestRun: {
          runId: RunId.make("run-3"),
          status: "failed",
          startedAt: "2026-12-02T13:57:00.000Z",
          completedAt: "2026-12-02T13:58:00.000Z",
          requestedAt: "2026-12-02T13:57:00.000Z",
          assistantMessageId: null,
        },
        runtime: {
          status: "failed",
          providerInstanceId: ProviderInstanceId.make("antigravity"),
          providerName: "antigravity",
          activeRunId: null,
          activityStartedAt: null,
          lastError: "Provider session failed to open",
          lastErrorClass: null,
          lastErrorCode: null,
          usageLimitResetAt: null,
          updatedAt: "2026-12-02T13:58:00.000Z",
        },
        lastVisitedAt: "2026-12-02T13:56:00.000Z",
        source: {
          lastError: "Provider session failed to open",
          pendingRuntimeRequest: null,
        } as unknown as EnvironmentThreadShell["source"],
      }),
      preview: undefined,
      visitedAt: Date.parse("2026-12-02T13:56:00.000Z"),
      localLastVisitedAt: undefined,
      nowIso: "2026-12-02T14:00:00.000Z",
    });

    expect(presentation.status).toEqual({ kind: "failed", label: "Failed", startedAt: null });
    expect(presentation.readState).toBe("unread");
    expect(presentation.isSnoozed).toBe(false);
    expect(presentation.summary).toEqual({
      role: "status",
      text: "Provider session failed to open",
    });
  });

  it("reports isSnoozed when the thread is actively snoozed", () => {
    const presentation = resolveThreadHistoryItemPresentation({
      shell: makeShell({
        lastVisitedAt: "2026-12-02T13:59:00.000Z",
        snoozedAt: "2026-12-02T13:59:00.000Z",
        snoozedUntil: "2026-12-02T18:00:00.000Z",
      }),
      preview: undefined,
      visitedAt: Date.parse("2026-12-02T13:59:00.000Z"),
      localLastVisitedAt: undefined,
      nowIso: "2026-12-02T14:00:00.000Z",
    });

    expect(presentation.status).toEqual({ kind: "done", label: "Done", startedAt: null });
    expect(presentation.readState).toBe("read");
    expect(presentation.isSnoozed).toBe(true);
  });

  it("exposes latestUserText, latestAssistantText, branch, and activeActivity only while active", () => {
    const workingPresentation = resolveThreadHistoryItemPresentation({
      shell: makeShell({
        branch: "feat/history-dialog",
        latestRun: {
          runId: RunId.make("run-live"),
          status: "running",
          startedAt: "2026-12-02T13:59:00.000Z",
          completedAt: null,
          requestedAt: "2026-12-02T13:59:00.000Z",
          assistantMessageId: null,
        },
        runtime: {
          status: "running",
          providerInstanceId: ProviderInstanceId.make("antigravity"),
          providerName: "antigravity",
          activeRunId: RunId.make("run-live"),
          activityStartedAt: "2026-12-02T13:59:00.000Z",
          lastError: null,
          lastErrorClass: null,
          lastErrorCode: null,
          usageLimitResetAt: null,
          updatedAt: "2026-12-02T13:59:00.000Z",
        },
      }),
      preview: {
        role: "user",
        text: "Make history front and center on desktop.",
        updatedAt: "2026-12-02T13:59:00.000Z",
        latestUserText: "Make history front and center on desktop.",
        latestAssistantText: "Updating ThreadHistoryMenu into a centered dialog.",
        activeActivity: "Running vp test run ThreadHistoryMenu",
      },
      visitedAt: Date.parse("2026-12-02T13:59:05.000Z"),
      localLastVisitedAt: undefined,
      nowIso: "2026-12-02T14:00:00.000Z",
    });

    expect(workingPresentation.latestUserText).toBe("Make history front and center on desktop.");
    expect(workingPresentation.latestAssistantText).toBe(
      "Updating ThreadHistoryMenu into a centered dialog.",
    );
    expect(workingPresentation.activeActivity).toBe("Running vp test run ThreadHistoryMenu");
    expect(workingPresentation.branch).toBe("feat/history-dialog");

    const donePresentation = resolveThreadHistoryItemPresentation({
      shell: makeShell({ branch: "custom" }),
      preview: {
        role: "assistant",
        text: "All verified.",
        updatedAt: "2026-12-02T13:58:00.000Z",
        latestUserText: "Ship it",
        latestAssistantText: "All verified.",
        activeActivity: "Stale command",
      },
      visitedAt: Date.parse("2026-12-02T13:59:00.000Z"),
      localLastVisitedAt: undefined,
      nowIso: "2026-12-02T14:00:00.000Z",
    });

    expect(donePresentation.latestUserText).toBe("Ship it");
    expect(donePresentation.latestAssistantText).toBe("All verified.");
    expect(donePresentation.activeActivity).toBeNull();
    expect(donePresentation.branch).toBe("custom");
  });

  it.each([
    {
      name: "a quiet run on a read thread",
      runtime: "completed",
      quiet: true,
      result: "13:50",
      readState: "read",
    },
    {
      name: "a quiet run that still waits on work",
      runtime: "idle",
      quiet: true,
      result: "13:50",
      readState: null,
    },
    {
      name: "a quiet run with no result before it",
      runtime: "completed",
      quiet: true,
      result: null,
      readState: "read",
    },
    {
      name: "a quiet run after an unseen message",
      runtime: "completed",
      quiet: true,
      result: "13:54",
      readState: "unread",
    },
    {
      name: "a run that sent a message",
      runtime: "completed",
      quiet: false,
      result: "13:50",
      readState: "unread",
    },
    {
      name: "a run that sent a message and waits on work",
      runtime: "idle",
      quiet: false,
      result: "13:50",
      readState: "unread",
    },
  ] as const)(
    "reads $name as $readState on a captain thread",
    ({ runtime, quiet, result, readState }) => {
      const presentation = resolveThreadHistoryItemPresentation({
        shell: makeShell({
          runtime: {
            status: runtime,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerName: "codex",
            activeRunId: null,
            lastError: null,
            updatedAt: "2026-12-02T13:55:00.000Z",
          },
          latestRun: {
            runId: RunId.make("run-1"),
            status: "completed",
            requestedAt: "2026-12-02T13:54:30.000Z",
            startedAt: "2026-12-02T13:54:30.000Z",
            completedAt: "2026-12-02T13:55:00.000Z",
            assistantMessageId: null,
          },
          lastVisitedAt: "2026-12-02T13:52:00.000Z",
          source: {
            ...makeShell().source,
            pendingRuntimeRequest: null,
            latestRunQuiet: quiet,
            lastResultAt:
              result === null ? null : DateTime.makeUnsafe(`2026-12-02T${result}:00.000Z`),
          },
        }),
        preview: undefined,
        visitedAt: Date.parse("2026-12-02T13:52:00.000Z"),
        localLastVisitedAt: undefined,
        nowIso: "2026-12-02T14:00:00.000Z",
      });
      expect(presentation.readState).toBe(readState);
      expect(presentation.status?.kind).toBe(runtime === "idle" ? "waiting" : "done");
    },
  );

  it("keeps a quiet run whose tool calls were blocked on Needs you until it is opened", () => {
    const kind = (lastVisitedAt: string) =>
      resolveThreadHistoryItemPresentation({
        shell: makeShell({
          lastVisitedAt,
          source: {
            ...makeShell().source,
            latestRunQuiet: true,
            latestRunPermissionDenied: true,
          },
        }),
        preview: undefined,
        visitedAt: Date.parse(lastVisitedAt),
        localLastVisitedAt: undefined,
        nowIso: "2026-12-02T14:00:00.000Z",
      }).status?.kind;
    expect(kind("2026-12-02T13:56:00.000Z")).toBe("action");
    expect(kind("2026-12-02T13:59:00.000Z")).toBe("done");
  });
});

describe("matchesThreadHistorySearch", () => {
  it("matches all whitespace-separated query tokens across thread history fields", () => {
    const fields = [
      "Build iPad multi-window",
      "t3code",
      "feat/ipad-window",
      "Add long-press open in new window",
      "Running xcodebuild",
    ];
    expect(matchesThreadHistorySearch(fields, "")).toBe(true);
    expect(matchesThreadHistorySearch(fields, "ipad window")).toBe(true);
    expect(matchesThreadHistorySearch(fields, "xcodebuild feat/ipad")).toBe(true);
    expect(matchesThreadHistorySearch(fields, "ipad android")).toBe(false);
  });
});
