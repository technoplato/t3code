import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const ENV_READONLY = EnvironmentId.make("env-readonly");
const PROJECT = ProjectId.make("project-1");

const state = vi.hoisted(() => ({
  connectedIds: [] as EnvironmentId[],
  writableIds: new Set<EnvironmentId>(),
  localHistory: [] as Array<{
    environmentId: EnvironmentId;
    threadId: ThreadId;
    projectId: ProjectId;
    title: string;
    visitedAt: number;
  }>,
  serverHistories: new Map<
    EnvironmentId,
    Array<{
      environmentId: EnvironmentId;
      threadId: ThreadId;
      projectId: ProjectId;
      title: string;
      visitedAt: number;
    }>
  >(),
  commandCalls: [] as Array<{ command: unknown; input: unknown; options: unknown }>,
}));

const saveMobilePreferencesToken = vi.hoisted(() => ({ label: "saveMobilePreferences" }));
const updateSettingsToken = vi.hoisted(() => ({ label: "updateSettings" }));

vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  runAtomCommand: vi.fn(
    (_registry: unknown, command: unknown, input: unknown, options: unknown) => {
      state.commandCalls.push({ command, input, options });
      return Promise.resolve(AsyncResult.success(undefined));
    },
  ),
}));

vi.mock("./preferences", () => ({
  mobilePreferencesAtom: "mobile-preferences",
  saveMobilePreferences: saveMobilePreferencesToken,
}));

vi.mock("./presentation", () => ({
  connectedEnvironmentIdsAtom: "connected-environment-ids",
}));

vi.mock("./server", () => ({
  serverEnvironment: {
    settingsValueAtom: (environmentId: EnvironmentId) => `server-settings:${environmentId}`,
    updateSettings: updateSettingsToken,
  },
}));

vi.mock("./session", () => ({
  environmentSession: {
    sessionStateAtom: (environmentId: EnvironmentId) => `session-state:${environmentId}`,
  },
  readEnvironmentScope: (environmentId: EnvironmentId, scope: string) =>
    scope === AuthSettingsWriteScope && state.writableIds.has(environmentId),
  sessionHasScope: () => false,
}));

vi.mock("../connection/catalog", () => ({
  environmentCatalog: {
    catalogValueAtom: "catalog-value",
    stateAtom: (environmentId: EnvironmentId) => `catalog-state:${environmentId}`,
  },
}));

vi.mock("./atom-registry", () => ({
  appAtomRegistry: {
    get: (atom: unknown) => {
      if (atom === "mobile-preferences") {
        return AsyncResult.success({ threadNavigationHistory: state.localHistory });
      }
      if (atom === "connected-environment-ids") {
        return state.connectedIds;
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

import { recordMobileThreadVisit, removeMobileThreadVisit } from "./thread-navigation-history";

describe("mobile thread navigation history sync", () => {
  beforeEach(() => {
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
    state.commandCalls = [];
  });

  it("persists visits via runAtomCommand and syncs across all connected writable servers", () => {
    using _now = vi.spyOn(Date, "now").mockReturnValue(500);

    recordMobileThreadVisit({
      environmentId: ENV_A,
      threadId: ThreadId.make("current"),
      projectId: PROJECT,
      title: "Current thread",
    });

    const saveCall = state.commandCalls.find((call) => call.command === saveMobilePreferencesToken);
    expect(saveCall).toBeDefined();
    const transformed = (
      saveCall!.input as {
        transform: (current: { threadNavigationHistory?: typeof state.localHistory }) => {
          threadNavigationHistory: typeof state.localHistory;
        };
      }
    ).transform({ threadNavigationHistory: state.localHistory });
    expect(transformed.threadNavigationHistory.map((entry) => entry.threadId)).toEqual([
      "current",
      "older",
    ]);

    const syncCalls = state.commandCalls.filter((call) => call.command === updateSettingsToken);
    expect(syncCalls).toEqual([
      {
        command: updateSettingsToken,
        // ENV_A had empty history, so it is seeded with merged local + other connected servers.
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
        // ENV_B already has history, so it receives only the newly recorded entry.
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

  it("removes deleted threads locally via runAtomCommand and across all connected writable servers", () => {
    const ref = { environmentId: ENV_A, threadId: ThreadId.make("older") };
    removeMobileThreadVisit(ref);

    const saveCall = state.commandCalls.find((call) => call.command === saveMobilePreferencesToken);
    expect(saveCall).toBeDefined();
    const transformed = (
      saveCall!.input as {
        transform: (current: { threadNavigationHistory?: typeof state.localHistory }) => {
          threadNavigationHistory: typeof state.localHistory;
        };
      }
    ).transform({ threadNavigationHistory: state.localHistory });
    expect(transformed.threadNavigationHistory).toEqual([]);

    const syncCalls = state.commandCalls.filter((call) => call.command === updateSettingsToken);
    expect(syncCalls).toEqual([
      {
        command: updateSettingsToken,
        input: {
          environmentId: ENV_A,
          input: { patch: { removeThreadNavigationVisit: ref } },
        },
        options: { reportFailure: false },
      },
      {
        command: updateSettingsToken,
        input: {
          environmentId: ENV_B,
          input: { patch: { removeThreadNavigationVisit: ref } },
        },
        options: { reportFailure: false },
      },
    ]);
  });
});
