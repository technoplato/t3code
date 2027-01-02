import { threadKey } from "@t3tools/client-runtime/state/entities";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadHistoryPreview } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";

import { buildMobileThreadHistoryRows, buildThreadHistoryMenuItems } from "./threadHistoryMenu";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const projA = ProjectId.make("proj-a");
const projB = ProjectId.make("proj-b");
const thread1 = ThreadId.make("thread-1");
const thread2 = ThreadId.make("thread-2");
const thread3 = ThreadId.make("thread-3");

describe("buildThreadHistoryMenuItems", () => {
  it("returns a disabled empty item when there are no visible history rows", () => {
    const items = buildThreadHistoryMenuItems({
      history: [],
      shells: [],
      hiddenThreadKeys: new Set(),
      hidingAnywhere: false,
      currentThread: null,
      projects: [],
      environmentLabelsById: new Map([[envA, "Mac Mini"]]),
      onSelectThread: vi.fn(),
    });
    expect(items).toHaveLength(1);
    const first = items[0]!;
    expect("items" in first).toBe(false);
    if (!("items" in first)) {
      expect(first.title).toBe("No thread history yet");
      expect(first.disabled).toBe(true);
    }
  });

  it("renders recent threads with live titles, project/environment context, and opens the selected thread", () => {
    const onSelectThread = vi.fn();
    const items = buildThreadHistoryMenuItems({
      history: [
        {
          environmentId: envA,
          threadId: thread1,
          projectId: projA,
          title: "Current",
          visitedAt: 3,
        },
        {
          environmentId: envA,
          threadId: thread2,
          projectId: projA,
          title: "Stale title",
          visitedAt: 2,
        },
        {
          environmentId: envB,
          threadId: thread3,
          projectId: projB,
          title: "Older settled thread",
          visitedAt: 1,
        },
      ],
      shells: [
        {
          environmentId: envA,
          id: thread1,
          projectId: projA,
          title: "Current",
          archivedAt: null,
          deletedAt: null,
          source: { pendingRuntimeRequest: null },
        },
        {
          environmentId: envA,
          id: thread2,
          projectId: projA,
          title: "Live renamed title",
          archivedAt: null,
          deletedAt: null,
          source: { pendingRuntimeRequest: null },
        },
      ],
      hiddenThreadKeys: new Set(),
      hidingAnywhere: false,
      currentThread: { environmentId: envA, threadId: thread1 },
      projects: [
        { environmentId: envA, id: projA, title: "t3code" },
        { environmentId: envB, id: projB, title: "scribe" },
      ],
      environmentLabelsById: new Map([
        [envA, "Mac Mini"],
        [envB, "Studio"],
      ]),
      onSelectThread,
    });

    expect(items).toHaveLength(3);
    const current = items[0]!;
    const first = items[1]!;
    const second = items[2]!;
    expect("items" in current || "items" in first || "items" in second).toBe(false);
    if (!("items" in current) && !("items" in first) && !("items" in second)) {
      expect(current.title).toBe("Current");
      expect(current.disabled).toBe(true);
      expect(current.selected).toBe(true);
      expect(current.subtitle).toBe("Current · t3code · Mac Mini");
      current.onPress();
      expect(onSelectThread).not.toHaveBeenCalled();

      expect(first.title).toBe("Live renamed title");
      expect(first.subtitle).toBe("t3code · Mac Mini");
      expect(second.title).toBe("Older settled thread");
      expect(second.subtitle).toBe("scribe · Studio");

      first.onPress();
      expect(onSelectThread).toHaveBeenCalledWith({ environmentId: envA, threadId: thread2 });
    }
  });

  it("omits environment label when only one environment exists", () => {
    const items = buildThreadHistoryMenuItems({
      history: [
        { environmentId: envA, threadId: thread2, projectId: projA, title: "Task", visitedAt: 1 },
      ],
      shells: [],
      hiddenThreadKeys: new Set(),
      hidingAnywhere: false,
      currentThread: null,
      projects: [{ environmentId: envA, id: projA, title: "t3code" }],
      environmentLabelsById: new Map([[envA, "Mac Mini"]]),
      onSelectThread: vi.fn(),
    });
    const first = items[0]!;
    if (!("items" in first)) {
      expect(first.subtitle).toBe("t3code");
    }
  });

  it("includes status, read/unread state, relative time, and latest preview snippet", () => {
    const nowMs = Date.parse("2026-12-02T14:00:00.000Z");
    const previews = new Map<string, OrchestrationV2ThreadHistoryPreview>([
      [
        threadKey({ environmentId: envA, threadId: thread1 }),
        {
          role: "assistant",
          text: "Browser suppression now verifies the marker line-by-line.",
          updatedAt: "2026-12-02T13:55:00.000Z",
        },
      ],
      [
        threadKey({ environmentId: envA, threadId: thread2 }),
        {
          role: "user",
          text: "Install on iPhone and laptop next.",
          updatedAt: "2026-12-02T13:59:00.000Z",
        },
      ],
    ]);

    const items = buildThreadHistoryMenuItems({
      history: [
        {
          environmentId: envA,
          threadId: thread1,
          projectId: projA,
          title: "Antigravity fix",
          visitedAt: Date.parse("2026-12-02T13:50:00.000Z"),
        },
        {
          environmentId: envA,
          threadId: thread2,
          projectId: projA,
          title: "Deploy everywhere",
          visitedAt: Date.parse("2026-12-02T13:59:10.000Z"),
        },
      ],
      shells: [
        {
          environmentId: envA,
          id: thread1,
          projectId: projA,
          title: "Antigravity fix",
          archivedAt: null,
          deletedAt: null,
          source: { pendingRuntimeRequest: null },
          runtime: null,
          latestRun: {
            runId: RunId.make("run-1"),
            status: "completed",
            startedAt: "2026-12-02T13:52:00.000Z",
            completedAt: "2026-12-02T13:55:00.000Z",
            requestedAt: "2026-12-02T13:52:00.000Z",
            assistantMessageId: null,
          },
          lastVisitedAt: "2026-12-02T13:50:00.000Z",
        },
        {
          environmentId: envA,
          id: thread2,
          projectId: projA,
          title: "Deploy everywhere",
          archivedAt: null,
          deletedAt: null,
          source: { pendingRuntimeRequest: null },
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
          latestRun: {
            runId: RunId.make("run-2"),
            status: "running",
            startedAt: "2026-12-02T13:59:00.000Z",
            completedAt: null,
            requestedAt: "2026-12-02T13:59:00.000Z",
            assistantMessageId: null,
          },
          lastVisitedAt: "2026-12-02T13:59:10.000Z",
        },
      ],
      hiddenThreadKeys: new Set(),
      hidingAnywhere: false,
      currentThread: null,
      projects: [{ environmentId: envA, id: projA, title: "t3code" }],
      environmentLabelsById: new Map([[envA, "Mac Mini"]]),
      previewsByThreadKey: previews,
      nowMs,
      onSelectThread: vi.fn(),
    });

    expect(items).toHaveLength(2);
    const first = items[0]!;
    const second = items[1]!;
    expect("items" in first || "items" in second).toBe(false);
    if (!("items" in first) && !("items" in second)) {
      expect(first.icon).toBe("clock");
      expect(first.subtitle).toBe("Working · 1m · t3code\nYou: Install on iPhone and laptop next.");
      expect(second.icon).toBe("checkmark.circle.fill");
      expect(second.subtitle).toBe(
        "Done · Unread · 5m · t3code\nBrowser suppression now verifies the marker line-by-line.",
      );
    }

    const onOpenFullHistory = vi.fn();
    const withShowAll = buildThreadHistoryMenuItems({
      history: [
        {
          environmentId: envA,
          threadId: thread1,
          projectId: projA,
          title: "Antigravity fix",
          visitedAt: Date.parse("2026-12-02T13:50:00.000Z"),
        },
      ],
      shells: [],
      hiddenThreadKeys: new Set(),
      hidingAnywhere: false,
      currentThread: null,
      projects: [{ environmentId: envA, id: projA, title: "t3code" }],
      environmentLabelsById: new Map([[envA, "Mac Mini"]]),
      nowMs,
      onSelectThread: vi.fn(),
      onOpenFullHistory,
    });
    expect(withShowAll).toHaveLength(2);
    const showAllItem = withShowAll[1]!;
    expect("items" in showAllItem).toBe(false);
    if (!("items" in showAllItem)) {
      expect(showAllItem.title).toBe("Show all");
      showAllItem.onPress();
      expect(onOpenFullHistory).toHaveBeenCalledTimes(1);
    }

    const sheetRows = buildMobileThreadHistoryRows({
      history: [
        {
          environmentId: envA,
          threadId: thread1,
          projectId: projA,
          title: "Antigravity fix",
          visitedAt: Date.parse("2026-12-02T13:50:00.000Z"),
        },
      ],
      shells: [
        {
          environmentId: envA,
          id: thread1,
          projectId: projA,
          title: "Antigravity fix",
          archivedAt: null,
          deletedAt: null,
          source: { pendingRuntimeRequest: null },
          runtime: null,
          latestRun: {
            runId: RunId.make("run-1"),
            status: "completed",
            startedAt: "2026-12-02T13:52:00.000Z",
            completedAt: "2026-12-02T13:55:00.000Z",
            requestedAt: "2026-12-02T13:52:00.000Z",
            assistantMessageId: null,
          },
          lastVisitedAt: "2026-12-02T13:50:00.000Z",
        },
      ],
      hiddenThreadKeys: new Set(),
      hidingAnywhere: false,
      currentThread: null,
      projects: [
        {
          environmentId: envA,
          id: projA,
          title: "t3code",
          workspaceRoot: "/tmp/t3code",
          faviconPath: null,
          projectIcon: null,
        },
      ],
      environmentLabelsById: new Map([
        [envA, "Mac Mini"],
        [envB, "Laptop"],
      ]),
      previewsByThreadKey: previews,
      nowMs,
    });
    expect(sheetRows).toHaveLength(1);
    expect(sheetRows[0]).toMatchObject({
      title: "Antigravity fix",
      context: "t3code · Mac Mini",
      status: { kind: "done", label: "Done" },
      readState: "unread",
      isSnoozed: false,
      summary: {
        role: "assistant",
        text: "Browser suppression now verifies the marker line-by-line.",
      },
      activityTimeLabel: "5m",
      visitedTimeLabel: "10m",
    });

    const snoozedRows = buildMobileThreadHistoryRows({
      history: [
        {
          environmentId: envA,
          threadId: thread1,
          projectId: projA,
          title: "Snoozed thread",
          visitedAt: Date.parse("2026-12-02T13:50:00.000Z"),
        },
      ],
      shells: [
        {
          environmentId: envA,
          id: thread1,
          projectId: projA,
          title: "Snoozed thread",
          archivedAt: null,
          deletedAt: null,
          source: { pendingRuntimeRequest: null },
          runtime: null,
          latestRun: {
            runId: RunId.make("run-1"),
            status: "completed",
            startedAt: "2026-12-02T13:52:00.000Z",
            completedAt: "2026-12-02T13:55:00.000Z",
            requestedAt: "2026-12-02T13:52:00.000Z",
            assistantMessageId: null,
          },
          lastVisitedAt: "2026-12-02T13:56:00.000Z",
          snoozedAt: "2026-12-02T13:57:00.000Z",
          snoozedUntil: "2026-12-02T18:00:00.000Z",
        },
      ],
      hiddenThreadKeys: new Set(),
      hidingAnywhere: false,
      currentThread: null,
      projects: [],
      environmentLabelsById: new Map([[envA, "Mac Mini"]]),
      nowMs,
    });
    expect(snoozedRows[0]).toMatchObject({
      status: { kind: "done", label: "Done" },
      readState: "read",
      isSnoozed: true,
    });

    const richPreviews = new Map<string, OrchestrationV2ThreadHistoryPreview>([
      [
        threadKey({ environmentId: envA, threadId: thread1 }),
        {
          role: "assistant",
          text: "Finished the iPad full-screen history modal layout.",
          latestUserText: "Make the History popover use the whole iPad screen.",
          latestAssistantText: "Finished the iPad full-screen history modal layout.",
          activeActivity: "Read: apps/mobile/src/features/threads/ThreadHistorySheet.tsx",
          updatedAt: "2026-12-02T13:59:00.000Z",
        },
      ],
    ]);
    const richRows = buildMobileThreadHistoryRows({
      history: [
        {
          environmentId: envA,
          threadId: thread1,
          projectId: projA,
          title: "iPad history layout",
          visitedAt: Date.parse("2026-12-02T13:50:00.000Z"),
        },
      ],
      shells: [
        {
          environmentId: envA,
          id: thread1,
          projectId: projA,
          title: "iPad history layout",
          branch: "custom",
          archivedAt: null,
          deletedAt: null,
          source: { pendingRuntimeRequest: null },
          runtime: null,
          latestRun: null,
          modelSelection: {
            instanceId: ProviderInstanceId.make("antigravity"),
            model: "gemini-4-neon",
          },
          providerInstanceHistory: [
            ProviderInstanceId.make("claude_ld"),
            ProviderInstanceId.make("antigravity"),
            ProviderInstanceId.make("claude_ld"),
          ],
        },
      ],
      hiddenThreadKeys: new Set(),
      hidingAnywhere: false,
      currentThread: null,
      projects: [],
      environmentLabelsById: new Map([[envA, "Mac Mini"]]),
      providersByEnvironmentId: new Map([
        [
          envA,
          [
            {
              instanceId: ProviderInstanceId.make("claude_ld"),
              driver: ProviderDriverKind.make("claudeAgent"),
              displayName: "LD Claude",
              accentColor: "#d97757",
            },
            {
              instanceId: ProviderInstanceId.make("antigravity"),
              driver: ProviderDriverKind.make("antigravity"),
              displayName: "Antigravity",
              accentColor: undefined,
            },
          ],
        ],
      ]),
      previewsByThreadKey: richPreviews,
      nowMs,
    });
    expect(richRows[0]).toMatchObject({
      branch: "custom",
      agents: [
        {
          instanceId: ProviderInstanceId.make("claude_ld"),
          driverKind: "claudeAgent",
          displayName: "LD Claude",
          accentColor: "#d97757",
          isCurrent: false,
        },
        {
          instanceId: ProviderInstanceId.make("antigravity"),
          driverKind: "antigravity",
          displayName: "Antigravity",
          isCurrent: true,
        },
      ],
      latestUserText: "Make the History popover use the whole iPad screen.",
      latestAssistantText: "Finished the iPad full-screen history modal layout.",
      activeActivity: "Read: apps/mobile/src/features/threads/ThreadHistorySheet.tsx",
    });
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
      const [row] = buildMobileThreadHistoryRows({
        history: [
          {
            environmentId: envA,
            threadId: thread1,
            projectId: projA,
            title: "Captain",
            visitedAt: Date.parse("2026-12-02T13:52:00.000Z"),
          },
        ],
        shells: [
          {
            environmentId: envA,
            id: thread1,
            projectId: projA,
            title: "Captain",
            archivedAt: null,
            deletedAt: null,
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
              pendingRuntimeRequest: null,
              latestRunQuiet: quiet,
              lastResultAt:
                result === null ? null : DateTime.makeUnsafe(`2026-12-02T${result}:00.000Z`),
            },
          },
        ],
        hiddenThreadKeys: new Set(),
        hidingAnywhere: false,
        currentThread: null,
        projects: [],
        environmentLabelsById: new Map([[envA, "Mac Mini"]]),
        nowMs: Date.parse("2026-12-02T14:00:00.000Z"),
      });
      expect(row?.readState).toBe(readState);
      expect(row?.status?.kind).toBe(runtime === "idle" ? "waiting" : "done");
    },
  );

  it("keeps a quiet run whose tool calls were blocked on Needs you until it is opened", () => {
    const status = (lastVisitedAt: string) =>
      buildMobileThreadHistoryRows({
        history: [
          {
            environmentId: envA,
            threadId: thread1,
            projectId: projA,
            title: "Captain",
            visitedAt: Date.parse(lastVisitedAt),
          },
        ],
        shells: [
          {
            environmentId: envA,
            id: thread1,
            projectId: projA,
            title: "Captain",
            archivedAt: null,
            deletedAt: null,
            runtime: null,
            latestRun: {
              runId: RunId.make("run-1"),
              status: "completed",
              requestedAt: "2026-12-02T13:54:30.000Z",
              startedAt: "2026-12-02T13:54:30.000Z",
              completedAt: "2026-12-02T13:55:00.000Z",
              assistantMessageId: null,
            },
            lastVisitedAt,
            source: {
              pendingRuntimeRequest: null,
              latestRunQuiet: true,
              latestRunPermissionDenied: true,
            },
          },
        ],
        hiddenThreadKeys: new Set(),
        hidingAnywhere: false,
        currentThread: null,
        projects: [],
        environmentLabelsById: new Map([[envA, "Mac Mini"]]),
        nowMs: Date.parse("2026-12-02T14:00:00.000Z"),
      })[0]?.status;
    expect(status("2026-12-02T13:52:00.000Z")).toEqual({ kind: "action", label: "Needs you" });
    expect(status("2026-12-02T13:56:00.000Z")?.kind).toBe("done");
  });
});
