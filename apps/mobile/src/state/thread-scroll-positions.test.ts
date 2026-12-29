import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadScrollPositionEntry } from "@t3tools/client-runtime/state/thread-scroll-position";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const ENV_READONLY = EnvironmentId.make("env-readonly");

const state = vi.hoisted(() => ({
  connectedIds: [] as EnvironmentId[],
  writableIds: new Set<EnvironmentId>(),
  localPositions: [] as ThreadScrollPositionEntry[],
  serverPositions: new Map<EnvironmentId, ThreadScrollPositionEntry[]>(),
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
        return AsyncResult.success({ threadScrollPositions: state.localPositions });
      }
      if (atom === "connected-environment-ids") {
        return state.connectedIds;
      }
      if (typeof atom === "string" && atom.startsWith("server-settings:")) {
        const environmentId = atom.slice("server-settings:".length) as EnvironmentId;
        const positions = state.serverPositions.get(environmentId);
        return positions === undefined ? null : { threadScrollPositions: positions };
      }
      return null;
    },
    subscribe: vi.fn(() => () => {}),
  },
}));

import {
  readMergedMobileThreadScrollPosition,
  recordMobileThreadScrollPosition,
  removeMobileThreadScrollPosition,
} from "./thread-scroll-positions";

describe("mobile thread scroll position sync", () => {
  beforeEach(() => {
    state.connectedIds = [ENV_A, ENV_B, ENV_READONLY];
    state.writableIds = new Set([ENV_A, ENV_B]);
    state.localPositions = [
      {
        environmentId: ENV_A,
        threadId: ThreadId.make("older"),
        atEnd: false,
        itemId: "msg-1",
        from: 0.25,
        updatedAt: 100,
      },
    ];
    state.serverPositions = new Map([
      [ENV_A, []],
      [
        ENV_B,
        [
          {
            environmentId: ENV_B,
            threadId: ThreadId.make("from-mac"),
            atEnd: false,
            itemId: "msg-9",
            from: 0.6,
            updatedAt: 300,
          },
        ],
      ],
      [ENV_READONLY, []],
    ]);
    state.commandCalls = [];
  });

  it("persists positions locally, updates optimistic reads, and syncs across writable servers", () => {
    const currentId = ThreadId.make("current");
    recordMobileThreadScrollPosition({
      environmentId: ENV_A,
      threadId: currentId,
      atEnd: false,
      itemId: "msg-42",
      from: 0.45,
      updatedAt: 500,
    });

    // Immediately readable via optimistic mirror before AsyncStorage finishes.
    expect(
      readMergedMobileThreadScrollPosition({ environmentId: ENV_A, threadId: currentId }),
    ).toEqual({
      environmentId: ENV_A,
      threadId: currentId,
      atEnd: false,
      itemId: "msg-42",
      from: 0.45,
      updatedAt: 500,
    });

    // Also reads newer cross-device positions from connected servers.
    expect(
      readMergedMobileThreadScrollPosition({
        environmentId: ENV_B,
        threadId: ThreadId.make("from-mac"),
      }),
    ).toMatchObject({ itemId: "msg-9", from: 0.6, updatedAt: 300 });

    const saveCall = state.commandCalls.find((call) => call.command === saveMobilePreferencesToken);
    expect(saveCall).toBeDefined();
    const transformed = (
      saveCall!.input as {
        transform: (current: { threadScrollPositions?: ThreadScrollPositionEntry[] }) => {
          threadScrollPositions: ThreadScrollPositionEntry[];
        };
      }
    ).transform({ threadScrollPositions: state.localPositions });
    expect(transformed.threadScrollPositions.map((entry) => entry.threadId)).toEqual([
      currentId,
      ThreadId.make("older"),
    ]);

    const serverCalls = state.commandCalls.filter((call) => call.command === updateSettingsToken);
    expect(
      serverCalls.map((call) => (call.input as { environmentId: EnvironmentId }).environmentId),
    ).toEqual([ENV_A, ENV_B]);
    // Empty server ENV_A gets seeded with merged local + server entries; ENV_B gets the single entry.
    const envAPatch = (
      serverCalls[0]!.input as {
        input: { patch: { recordThreadScrollPositions: ThreadScrollPositionEntry[] } };
      }
    ).input.patch.recordThreadScrollPositions;
    expect(envAPatch.map((entry) => entry.threadId)).toContain(ThreadId.make("from-mac"));
    expect(envAPatch.map((entry) => entry.threadId)).toContain(currentId);

    const envBPatch = (
      serverCalls[1]!.input as {
        input: { patch: { recordThreadScrollPositions: ThreadScrollPositionEntry[] } };
      }
    ).input.patch.recordThreadScrollPositions;
    expect(envBPatch).toHaveLength(1);
    expect(envBPatch[0]?.threadId).toBe(currentId);
  });

  it("skips duplicate writes for the same scroll target and propagates removals", () => {
    const threadId = ThreadId.make("from-mac");
    recordMobileThreadScrollPosition({
      environmentId: ENV_B,
      threadId,
      atEnd: false,
      itemId: "msg-9",
      from: 0.6,
      updatedAt: 400,
    });
    expect(state.commandCalls).toHaveLength(0);

    using _now = vi.spyOn(Date, "now").mockReturnValue(600);
    removeMobileThreadScrollPosition({ environmentId: ENV_B, threadId });
    expect(readMergedMobileThreadScrollPosition({ environmentId: ENV_B, threadId })).toBeNull();
    const removeCalls = state.commandCalls.filter((call) => call.command === updateSettingsToken);
    expect(removeCalls).toHaveLength(2);
    expect(
      (removeCalls[0]!.input as { input: { patch: { removeThreadScrollPosition: unknown } } }).input
        .patch.removeThreadScrollPosition,
    ).toEqual({ environmentId: ENV_B, threadId });
  });
});
