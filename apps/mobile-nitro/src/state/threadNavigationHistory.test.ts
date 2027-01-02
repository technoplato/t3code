import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadNavigationHistoryEntry } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const ENV_READONLY = EnvironmentId.make("env-readonly");
const PROJECT = ProjectId.make("project-1");

const state = vi.hoisted(() => ({
  connectedIds: [] as EnvironmentId[],
  writableIds: new Set<EnvironmentId>(),
  localHistory: [] as ThreadNavigationHistoryEntry[],
  serverHistories: new Map<EnvironmentId, ThreadNavigationHistoryEntry[]>(),
  savedPatches: [] as Array<Record<string, unknown>>,
  commandCalls: [] as Array<{ command: unknown; input: unknown; options: unknown }>,
}));

const updateSettingsToken = vi.hoisted(() => ({ label: "updateSettings" }));

vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  runAtomCommand: vi.fn(
    (_registry: unknown, command: unknown, input: unknown, options: unknown) => {
      state.commandCalls.push({ command, input, options });
      return Promise.resolve(AsyncResult.success(undefined));
    },
  ),
}));

vi.mock("./preferences.ts", () => ({
  preferencesAtom: "preferences-atom",
  readPreferences: () => ({ threadNavigationHistory: state.localHistory }),
  savePreferences: vi.fn((patch: Record<string, unknown>) => {
    state.savedPatches.push(patch);
    if (Array.isArray(patch.threadNavigationHistory)) {
      state.localHistory = patch.threadNavigationHistory as ThreadNavigationHistoryEntry[];
    }
    return Promise.resolve();
  }),
}));

vi.mock("./environments.ts", () => ({
  environmentCatalog: {
    catalogValueAtom: "catalog-value",
    stateAtom: (environmentId: EnvironmentId) => `catalog-state:${environmentId}`,
  },
  environmentPresentations: {
    presentationsAtom: "presentations-atom",
  },
}));

vi.mock("./server.ts", () => ({
  environmentSession: {
    sessionStateAtom: (environmentId: EnvironmentId) => `session-state:${environmentId}`,
  },
  serverEnvironment: {
    settingsValueAtom: (environmentId: EnvironmentId) => `server-settings:${environmentId}`,
    updateSettings: updateSettingsToken,
  },
  readEnvironmentScope: (environmentId: EnvironmentId, scope: string) =>
    scope === AuthSettingsWriteScope && state.writableIds.has(environmentId),
  sessionHasScope: () => false,
}));

vi.mock("./registry.ts", () => ({
  appAtomRegistry: {
    get: (atom: unknown) => {
      if (atom === "presentations-atom") {
        return new Map(
          state.connectedIds.map((id) => [id, { connection: { phase: "connected" } }]),
        );
      }
      if (typeof atom === "string" && atom.startsWith("server-settings:")) {
        const environmentId = atom.slice("server-settings:".length) as EnvironmentId;
        const history = state.serverHistories.get(environmentId);
        return history === undefined ? null : { threadNavigationHistory: history };
      }
      return null;
    },
    subscribe: vi.fn(() => () => {}),
  },
}));

import {
  recordNitroThreadVisit,
  removeNitroThreadVisit,
  resetNitroThreadNavigationHistoryForTests,
} from "./threadNavigationHistory.ts";

describe("mobile-nitro thread navigation history sync", () => {
  beforeEach(() => {
    resetNitroThreadNavigationHistoryForTests();
    state.connectedIds = [ENV_A, ENV_B, ENV_READONLY];
    state.writableIds = new Set([ENV_A, ENV_B]);
    state.localHistory = [
      {
        environmentId: ENV_A,
        threadId: ThreadId.make("older"),
        projectId: PROJECT,
        title: "Older thread",
        visitedAt: 100,
      },
    ];
    state.serverHistories = new Map([
      [ENV_A, []],
      [
        ENV_B,
        [
          {
            environmentId: ENV_B,
            threadId: ThreadId.make("from-mac"),
            projectId: PROJECT,
            title: "From Mac",
            visitedAt: 150,
          },
        ],
      ],
      [ENV_READONLY, []],
    ]);
    state.savedPatches = [];
    state.commandCalls = [];
  });

  it("persists visits to preferences and syncs across connected writable servers (seeding empty ones)", () => {
    using _now = vi.spyOn(Date, "now").mockReturnValue(500);

    recordNitroThreadVisit({
      environmentId: ENV_A,
      threadId: ThreadId.make("current"),
      projectId: PROJECT,
      title: "Current thread",
    });

    expect(state.localHistory.map((entry) => entry.threadId)).toEqual(["current", "older"]);
    expect(state.commandCalls).toEqual([
      {
        command: updateSettingsToken,
        input: {
          environmentId: ENV_A,
          input: {
            patch: {
              recordThreadNavigationVisits: [
                {
                  environmentId: ENV_A,
                  threadId: ThreadId.make("current"),
                  projectId: PROJECT,
                  title: "Current thread",
                  visitedAt: 500,
                },
                {
                  environmentId: ENV_B,
                  threadId: ThreadId.make("from-mac"),
                  projectId: PROJECT,
                  title: "From Mac",
                  visitedAt: 150,
                },
                {
                  environmentId: ENV_A,
                  threadId: ThreadId.make("older"),
                  projectId: PROJECT,
                  title: "Older thread",
                  visitedAt: 100,
                },
              ],
            },
          },
        },
        options: { reportFailure: false },
      },
      {
        command: updateSettingsToken,
        input: {
          environmentId: ENV_B,
          input: {
            patch: {
              recordThreadNavigationVisits: [
                {
                  environmentId: ENV_A,
                  threadId: ThreadId.make("current"),
                  projectId: PROJECT,
                  title: "Current thread",
                  visitedAt: 500,
                },
              ],
            },
          },
        },
        options: { reportFailure: false },
      },
    ]);
  });

  it("never records subagent or delegated-task thread IDs", () => {
    recordNitroThreadVisit({
      environmentId: ENV_A,
      threadId: ThreadId.make("thread:subagent:worker-1"),
      projectId: PROJECT,
      title: "Worker",
    });
    recordNitroThreadVisit({
      environmentId: ENV_A,
      threadId: ThreadId.make("thread:delegated-task:task-1"),
      projectId: PROJECT,
      title: "Delegated",
    });

    expect(state.savedPatches).toEqual([]);
    expect(state.commandCalls).toEqual([]);
  });

  it("removes deleted threads locally and across all connected writable servers", () => {
    const ref = { environmentId: ENV_A, threadId: ThreadId.make("older") };
    removeNitroThreadVisit(ref);

    expect(state.localHistory).toEqual([]);
    expect(state.commandCalls).toEqual([
      {
        command: updateSettingsToken,
        input: { environmentId: ENV_A, input: { patch: { removeThreadNavigationVisit: ref } } },
        options: { reportFailure: false },
      },
      {
        command: updateSettingsToken,
        input: { environmentId: ENV_B, input: { patch: { removeThreadNavigationVisit: ref } } },
        options: { reportFailure: false },
      },
    ]);
  });
});
