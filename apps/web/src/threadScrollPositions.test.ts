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
  localStorageMap: new Map<string, string>(),
  serverPositions: new Map<EnvironmentId, ThreadScrollPositionEntry[]>(),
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

vi.mock("./hooks/useLocalStorage", () => ({
  readLocalStorageValue: vi.fn((key: string, fallback: unknown) => {
    const raw = state.localStorageMap.get(key);
    return raw ? (JSON.parse(raw) as unknown) : fallback;
  }),
  writeLocalStorageValue: vi.fn(
    (key: string, updater: (current: unknown) => unknown, fallback: unknown) => {
      const raw = state.localStorageMap.get(key);
      const current = raw ? (JSON.parse(raw) as unknown) : fallback;
      const next = updater(current);
      state.localStorageMap.set(key, JSON.stringify(next));
      return next;
    },
  ),
  subscribeLocalStorageKey: vi.fn(() => () => {}),
}));

vi.mock("./state/presentation", () => ({
  environmentSummaries: {
    connectedEnvironmentIdsAtom: "connected-environment-ids",
  },
}));

vi.mock("./state/server", () => ({
  serverEnvironment: {
    settingsValueAtom: (environmentId: EnvironmentId) => `server-settings:${environmentId}`,
    updateSettings: updateSettingsToken,
  },
}));

vi.mock("./state/session", () => ({
  environmentSession: {
    sessionStateAtom: (environmentId: EnvironmentId) => `session-state:${environmentId}`,
  },
  readEnvironmentScope: (environmentId: EnvironmentId, scope: string) =>
    scope === AuthSettingsWriteScope && state.writableIds.has(environmentId),
  sessionHasScope: () => false,
}));

vi.mock("./connection/catalog", () => ({
  environmentCatalog: {
    catalogValueAtom: "catalog-value",
    stateAtom: (environmentId: EnvironmentId) => `catalog-state:${environmentId}`,
  },
}));

vi.mock("./rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: (atom: unknown) => {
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
  readMergedThreadScrollPosition,
  recordThreadScrollPosition,
  removeThreadScrollPosition,
  THREAD_SCROLL_POSITIONS_STORAGE_KEY,
} from "./threadScrollPositions";

describe("web thread scroll position sync", () => {
  beforeEach(() => {
    state.connectedIds = [ENV_A, ENV_B, ENV_READONLY];
    state.writableIds = new Set([ENV_A, ENV_B]);
    state.localStorageMap.clear();
    state.localStorageMap.set(
      THREAD_SCROLL_POSITIONS_STORAGE_KEY,
      JSON.stringify([
        {
          environmentId: ENV_A,
          threadId: ThreadId.make("older"),
          atEnd: false,
          itemId: "msg-1",
          from: 0.2,
          updatedAt: 100,
        },
      ]),
    );
    state.serverPositions = new Map([
      [ENV_A, []],
      [
        ENV_B,
        [
          {
            environmentId: ENV_B,
            threadId: ThreadId.make("from-iphone"),
            atEnd: false,
            itemId: "msg-7",
            from: 0.55,
            updatedAt: 350,
          },
        ],
      ],
      [ENV_READONLY, []],
    ]);
    state.commandCalls = [];
  });

  it("writes to localStorage, merges connected servers, and seeds empty writable servers", () => {
    const threadId = ThreadId.make("active");
    recordThreadScrollPosition({
      environmentId: ENV_A,
      threadId,
      atEnd: false,
      itemId: "msg-12",
      from: 0.35,
      updatedAt: 500,
    });

    expect(readMergedThreadScrollPosition({ environmentId: ENV_A, threadId })).toEqual({
      environmentId: ENV_A,
      threadId,
      atEnd: false,
      itemId: "msg-12",
      from: 0.35,
      updatedAt: 500,
    });
    expect(
      readMergedThreadScrollPosition({
        environmentId: ENV_B,
        threadId: ThreadId.make("from-iphone"),
      }),
    ).toMatchObject({ itemId: "msg-7", from: 0.55, updatedAt: 350 });

    const serverCalls = state.commandCalls.filter((call) => call.command === updateSettingsToken);
    expect(
      serverCalls.map((call) => (call.input as { environmentId: EnvironmentId }).environmentId),
    ).toEqual([ENV_A, ENV_B]);
    const envAPatch = (
      serverCalls[0]!.input as {
        input: { patch: { recordThreadScrollPositions: ThreadScrollPositionEntry[] } };
      }
    ).input.patch.recordThreadScrollPositions;
    expect(envAPatch.map((entry) => entry.threadId)).toContain(ThreadId.make("from-iphone"));
    expect(envAPatch.map((entry) => entry.threadId)).toContain(threadId);
  });

  it("skips duplicate writes and broadcasts removals", () => {
    const threadId = ThreadId.make("from-iphone");
    recordThreadScrollPosition({
      environmentId: ENV_B,
      threadId,
      atEnd: false,
      itemId: "msg-7",
      from: 0.55,
      updatedAt: 400,
    });
    expect(state.commandCalls).toHaveLength(0);

    using _now = vi.spyOn(Date, "now").mockReturnValue(600);
    removeThreadScrollPosition({ environmentId: ENV_B, threadId });
    expect(readMergedThreadScrollPosition({ environmentId: ENV_B, threadId })).toBeNull();
    expect(state.commandCalls).toHaveLength(2);
  });
});
