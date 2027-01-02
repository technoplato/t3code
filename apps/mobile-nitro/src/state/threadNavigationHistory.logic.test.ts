import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadNavigationHistoryEntry } from "@t3tools/contracts/settings";

import {
  decideNitroThreadVisitEffect,
  planNitroThreadHistorySeed,
  planNitroThreadVisitRecord,
  planNitroThreadVisitRemoval,
} from "./threadNavigationHistory.logic.ts";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const ENV_READONLY = EnvironmentId.make("env-readonly");
const PROJECT = ProjectId.make("project-1");
const PROJECT_2 = ProjectId.make("project-2");

const visit = (
  environmentId: EnvironmentId,
  id: string,
  title: string,
  visitedAt: number,
): ThreadNavigationHistoryEntry => ({
  environmentId,
  threadId: ThreadId.make(id),
  projectId: PROJECT,
  title,
  visitedAt,
});

describe("mobile-nitro thread navigation history logic", () => {
  it("records visits locally, seeds empty writable servers, and sends incremental updates", () => {
    const plan = planNitroThreadVisitRecord({
      visit: {
        environmentId: ENV_A,
        threadId: ThreadId.make("current"),
        projectId: PROJECT,
        title: "Current thread",
      },
      now: 500,
      localHistory: [visit(ENV_A, "older", "Older thread", 100)],
      connectedServers: [
        { environmentId: ENV_A, canWrite: true, history: [] },
        {
          environmentId: ENV_B,
          canWrite: true,
          history: [visit(ENV_B, "from-mac", "From Mac", 150)],
        },
        { environmentId: ENV_READONLY, canWrite: false, history: [] },
      ],
    });

    expect(plan.skipped).toBe(false);
    expect(plan.nextLocalHistory.map((entry) => entry.threadId)).toEqual(["current", "older"]);
    expect(plan.serverPatches).toEqual([
      {
        environmentId: ENV_A,
        isSeed: true,
        visits: [
          visit(ENV_A, "current", "Current thread", 500),
          visit(ENV_B, "from-mac", "From Mac", 150),
          visit(ENV_A, "older", "Older thread", 100),
        ],
      },
      {
        environmentId: ENV_B,
        isSeed: false,
        visits: [visit(ENV_A, "current", "Current thread", 500)],
      },
    ]);
  });

  it("skips subagent and delegated-task thread IDs", () => {
    const localHistory = [visit(ENV_A, "older", "Older thread", 100)];
    const connectedServers = [{ environmentId: ENV_A, canWrite: true, history: [] as const }];

    const subagent = planNitroThreadVisitRecord({
      visit: {
        environmentId: ENV_A,
        threadId: ThreadId.make("thread:subagent:worker-1"),
        projectId: PROJECT,
        title: "Worker",
      },
      now: 600,
      localHistory,
      connectedServers,
    });
    const delegated = planNitroThreadVisitRecord({
      visit: {
        environmentId: ENV_A,
        threadId: ThreadId.make("thread:delegated-task:task-1"),
        projectId: PROJECT,
        title: "Delegated",
      },
      now: 600,
      localHistory,
      connectedServers,
    });

    expect(subagent).toEqual({ skipped: true, nextLocalHistory: localHistory, serverPatches: [] });
    expect(delegated).toEqual({ skipped: true, nextLocalHistory: localHistory, serverPatches: [] });
  });

  it("removes deleted threads locally and targets only writable connected servers", () => {
    const plan = planNitroThreadVisitRemoval({
      ref: { environmentId: ENV_A, threadId: ThreadId.make("older") },
      localHistory: [visit(ENV_A, "older", "Older thread", 100)],
      connectedServers: [
        { environmentId: ENV_A, canWrite: true },
        { environmentId: ENV_B, canWrite: true },
        { environmentId: ENV_READONLY, canWrite: false },
      ],
    });

    expect(plan.nextLocalHistory).toEqual([]);
    expect(plan.targetEnvironmentIds).toEqual([ENV_A, ENV_B]);
  });

  it("seeds empty writable servers once per connection generation", () => {
    const targets = [
      { environmentId: ENV_A, generation: 1, canWrite: true, history: [] },
      {
        environmentId: ENV_B,
        generation: 1,
        canWrite: true,
        history: [visit(ENV_B, "from-mac", "From Mac", 200)],
      },
      { environmentId: ENV_READONLY, generation: 1, canWrite: false, history: [] },
    ] as const;

    const firstPass = planNitroThreadHistorySeed({
      localHistory: [visit(ENV_A, "local-1", "Local", 100)],
      targets,
      attemptedGenerations: new Map(),
    });
    expect(firstPass).toEqual([
      {
        environmentId: ENV_A,
        generation: 1,
        visits: [visit(ENV_B, "from-mac", "From Mac", 200), visit(ENV_A, "local-1", "Local", 100)],
      },
    ]);

    const secondPass = planNitroThreadHistorySeed({
      localHistory: [visit(ENV_A, "local-1", "Local", 100)],
      targets,
      attemptedGenerations: new Map([[ENV_A, 1]]),
    });
    expect(secondPass).toEqual([]);
  });

  it("refreshes timestamp on arrival and foreground return, and updates metadata in place", () => {
    const initial = { key: null, shown: false, projectId: undefined, title: undefined };
    const arrived = decideNitroThreadVisitEffect(initial, {
      key: "env-a\u0000t1",
      shown: true,
      projectId: PROJECT,
      title: "Draft title",
    });
    expect(arrived.refreshTimestamp).toBe(true);

    const unchanged = decideNitroThreadVisitEffect(arrived.nextState, {
      key: "env-a\u0000t1",
      shown: true,
      projectId: PROJECT,
      title: "Draft title",
    });
    expect(unchanged.refreshTimestamp).toBeNull();

    const renamed = decideNitroThreadVisitEffect(unchanged.nextState, {
      key: "env-a\u0000t1",
      shown: true,
      projectId: PROJECT_2,
      title: "Final title",
    });
    expect(renamed.refreshTimestamp).toBe(false);

    const backgrounded = decideNitroThreadVisitEffect(renamed.nextState, {
      key: "env-a\u0000t1",
      shown: false,
      projectId: PROJECT_2,
      title: "Final title",
    });
    expect(backgrounded.refreshTimestamp).toBeNull();

    const returned = decideNitroThreadVisitEffect(backgrounded.nextState, {
      key: "env-a\u0000t1",
      shown: true,
      projectId: PROJECT_2,
      title: "Final title",
    });
    expect(returned.refreshTimestamp).toBe(true);
  });
});
