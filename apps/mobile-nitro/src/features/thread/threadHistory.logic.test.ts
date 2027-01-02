import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  countThreadHistoryFilterMatches,
  filterThreadHistoryItems,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadHistoryPreview } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  buildNitroHistoryProjectOptions,
  buildNitroThreadHistoryRows,
  matchesNitroHistorySearch,
  nitroHistoryFilterSubject,
  type NitroThreadHistoryShell,
} from "./threadHistory.logic.ts";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const projA = ProjectId.make("proj-a");
const projB = ProjectId.make("proj-b");
const thread1 = ThreadId.make("thread-1");
const thread2 = ThreadId.make("thread-2");
const threadSub = ThreadId.make("thread-sub");
const threadUnvisited = ThreadId.make("thread-unvisited");

describe("buildNitroThreadHistoryRows", () => {
  it("excludes subagents and unvisited shells, features current first, and supports search & faceted filtering", () => {
    const nowMs = Date.parse("2026-12-02T14:00:00.000Z");
    const shells: ReadonlyArray<NitroThreadHistoryShell> = [
      {
        environmentId: envA,
        id: thread1,
        projectId: projA,
        title: "Fix history toolbar",
        branch: "custom",
        archivedAt: null,
        deletedAt: null,
        source: { pendingRuntimeRequest: null },
        runtime: null,
        latestRun: {
          runId: RunId.make("run-1"),
          status: "completed",
          requestedAt: "2026-12-02T13:52:00.000Z",
          startedAt: "2026-12-02T13:52:00.000Z",
          completedAt: "2026-12-02T13:55:00.000Z",
          assistantMessageId: null,
        },
        lastVisitedAt: "2026-12-02T13:50:00.000Z",
      },
      {
        environmentId: envB,
        id: thread2,
        projectId: projB,
        title: "Deploy nitro client",
        archivedAt: null,
        deletedAt: null,
        source: { pendingRuntimeRequest: null },
        runtime: {
          status: "running",
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerName: "codex",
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
          requestedAt: "2026-12-02T13:59:00.000Z",
          startedAt: "2026-12-02T13:59:00.000Z",
          completedAt: null,
          assistantMessageId: null,
        },
        lastVisitedAt: "2026-12-02T13:59:10.000Z",
      },
      {
        environmentId: envA,
        id: threadSub,
        projectId: projA,
        title: "Subagent worker",
        archivedAt: null,
        deletedAt: null,
        source: { pendingRuntimeRequest: null },
        lineage: { relationshipToParent: "subagent" },
      },
      {
        environmentId: envA,
        id: threadUnvisited,
        projectId: projA,
        title: "Never opened thread",
        archivedAt: null,
        deletedAt: null,
        source: { pendingRuntimeRequest: null },
      },
    ];

    const previews = new Map<string, OrchestrationV2ThreadHistoryPreview>([
      [
        threadKey({ environmentId: envA, threadId: thread1 }),
        {
          role: "assistant",
          text: "Pinned History button stays visible in split view.",
          updatedAt: "2026-12-02T13:55:00.000Z",
        },
      ],
    ]);

    const rows = buildNitroThreadHistoryRows({
      history: [
        {
          environmentId: envA,
          threadId: thread1,
          projectId: projA,
          title: "Old title",
          visitedAt: Date.parse("2026-12-02T13:50:00.000Z"),
        },
        {
          environmentId: envB,
          threadId: thread2,
          projectId: projB,
          title: "Deploy nitro client",
          visitedAt: Date.parse("2026-12-02T13:59:00.000Z"),
        },
        {
          environmentId: envA,
          threadId: threadSub,
          projectId: projA,
          title: "Subagent worker",
          visitedAt: Date.parse("2026-12-02T13:59:30.000Z"),
        },
      ],
      shells,
      hiddenThreadKeys: new Set(),
      hidingAnywhere: false,
      currentThread: { environmentId: envA, threadId: thread1 },
      projects: [
        {
          environmentId: envA,
          id: projA,
          title: "t3code",
          workspaceRoot: "/tmp/t3code",
          faviconPath: null,
          projectIcon: null,
        },
        {
          environmentId: envB,
          id: projB,
          title: "tandem",
          workspaceRoot: "/tmp/tandem",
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

    expect(rows.map((row) => row.threadId)).toEqual([thread1, thread2]);
    expect(rows[0]).toMatchObject({
      isCurrent: true,
      title: "Fix history toolbar",
      context: "t3code · Mac Mini",
      branch: "custom",
      status: { kind: "done", label: "Done" },
      readState: "unread",
      summary: "Pinned History button stays visible in split view.",
    });
    expect(rows[1]).toMatchObject({
      isCurrent: false,
      context: "tandem · Laptop",
      status: { kind: "working", label: "Working" },
    });

    expect(buildNitroHistoryProjectOptions(rows).map((opt) => [opt.title, opt.count])).toEqual([
      ["t3code", 1],
      ["tandem", 1],
    ]);

    expect(
      rows.filter((row) => matchesNitroHistorySearch(row, "split view")).map((row) => row.threadId),
    ).toEqual([thread1]);

    expect(countThreadHistoryFilterMatches(rows, [], nitroHistoryFilterSubject)).toEqual({
      total: 2,
      done: 1,
      unread: 1,
      working: 1,
      snoozed: 0,
    });
    expect(
      filterThreadHistoryItems(rows, ["done", "unread"], nitroHistoryFilterSubject).map(
        (row) => row.threadId,
      ),
    ).toEqual([thread1]);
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
      const [row] = buildNitroThreadHistoryRows({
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
      buildNitroThreadHistoryRows({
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
