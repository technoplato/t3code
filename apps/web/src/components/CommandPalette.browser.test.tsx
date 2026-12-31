import "~/index.css";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { CurrentThreadPaletteRemoteDevice } from "@t3tools/client-runtime/state/thread-command-palette-actions";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadHistoryPreview } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { useCommandPaletteStore } from "../commandPaletteStore";
import { LAST_USED_PROJECT_STORAGE_KEY } from "../hooks/useHandleNewThread";
import { removeLocalStorageItem } from "../hooks/useLocalStorage";
import { makeThreadFixture } from "../test-fixtures";
import { useThreadThinkingStore } from "../threadThinkingStore";
import { useThreadToolCallStore } from "../threadToolCallStore";
import type { Project, Thread } from "../types";
import { CommandPalette } from "./CommandPaletteHost";
import { filterCommandPaletteGroups } from "./CommandPalette.logic";

const entities = vi.hoisted(() => ({
  projects: [] as ReadonlyArray<Project>,
  threads: [] as ReadonlyArray<Thread>,
  activeThread: undefined as Thread | undefined,
  activeThreadProjection: null as unknown,
  canOperate: false,
  writableKeybindings: false,
  primaryCaptainKeybindings: true as boolean | undefined,
  secondaryCaptainKeybindings: false,
  upsertKeybinding: vi.fn<(...args: ReadonlyArray<unknown>) => Promise<unknown>>(async () =>
    AsyncResult.success(undefined),
  ),
  removeKeybinding: vi.fn<(...args: ReadonlyArray<unknown>) => Promise<unknown>>(async () =>
    AsyncResult.success(undefined),
  ),
  remoteOpenDevices: [] as ReadonlyArray<CurrentThreadPaletteRemoteDevice>,
  openThreadOnDevice: vi.fn<(...args: ReadonlyArray<unknown>) => Promise<unknown>>(async () =>
    AsyncResult.success({
      ok: true,
      deviceId: "iphone",
      deviceLabel: "iPhone",
      transport: "websocket",
      detail: "Opened on iPhone",
    }),
  ),
  delegatedUnderParent: new Set<string>() as ReadonlySet<string>,
  historyPreviews: {} as Record<string, OrchestrationV2ThreadHistoryPreview>,
  handleNewThread: vi.fn(async () => undefined),
  forkFromRun: vi.fn<(...args: ReadonlyArray<unknown>) => Promise<unknown>>(async () => null),
  visitThread: vi.fn<(...args: ReadonlyArray<unknown>) => Promise<unknown>>(async () => null),
  waitForThreadShell: null as ((...args: ReadonlyArray<unknown>) => Promise<boolean>) | null,
  preloadThreadPullRequestsPanel: vi.fn(),
  popOutThread: vi.fn(),
}));
// Only the desktop app has thread windows.
vi.mock("../threadPopoutStore", async (original) => ({
  ...(await original<typeof import("../threadPopoutStore")>()),
  threadPopoutsSupported: true,
}));
vi.mock("../threadPopoutActions", async (original) => ({
  ...(await original<typeof import("../threadPopoutActions")>()),
  popOutThread: entities.popOutThread,
}));
vi.mock("./CommandPalette.logic", { spy: true });
vi.mock("./chat/rightPanelSurfacePreload", async (original) => ({
  ...(await original<typeof import("./chat/rightPanelSurfacePreload")>()),
  preloadThreadPullRequestsPanel: entities.preloadThreadPullRequestsPanel,
}));
vi.mock("../state/environments", async (original) => {
  const actual = await original<typeof import("../state/environments")>();
  return {
    ...actual,
    useEnvironments: () => {
      const real = actual.useEnvironments();
      return entities.writableKeybindings
        ? {
            ...real,
            environments: [
              {
                environmentId: EnvironmentId.make("local"),
                label: "Local",
                pinned: false,
                entry: { target: { _tag: "PrimaryConnectionTarget" } },
                connection: { phase: "connected" },
                serverConfig: {
                  ...(entities.primaryCaptainKeybindings !== undefined
                    ? { captainKeybindings: entities.primaryCaptainKeybindings }
                    : {}),
                  keybindings: [],
                  environment: { capabilities: {}, platform: { machine: "laptop" } },
                  settings: {},
                },
              } as never,
              ...(entities.secondaryCaptainKeybindings
                ? [
                    {
                      environmentId: EnvironmentId.make("secondary"),
                      label: "Secondary",
                      pinned: false,
                      entry: { target: { _tag: "RemoteConnectionTarget" } },
                      connection: { phase: "connected" },
                      serverConfig: {
                        captainKeybindings: true,
                        keybindings: [],
                        environment: { capabilities: {}, platform: { machine: "desktop" } },
                        settings: {},
                      },
                    } as never,
                  ]
                : []),
            ],
          }
        : real;
    },
  };
});
vi.mock("../state/session", async (original) => {
  const actual = await original<typeof import("../state/session")>();
  return {
    ...actual,
    useEnvironmentScope: (
      environmentId: Parameters<typeof actual.useEnvironmentScope>[0],
      scope: Parameters<typeof actual.useEnvironmentScope>[1],
    ) =>
      entities.canOperate ||
      entities.writableKeybindings ||
      actual.useEnvironmentScope(environmentId, scope),
    readEnvironmentScope: (
      environmentId: Parameters<typeof actual.readEnvironmentScope>[0],
      scope: Parameters<typeof actual.readEnvironmentScope>[1],
    ) =>
      entities.canOperate ||
      entities.writableKeybindings ||
      actual.readEnvironmentScope(environmentId, scope),
  };
});
vi.mock("../state/server", async (original) => {
  const actual = await original<typeof import("../state/server")>();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const { THREAD_JUMP_KEYBINDING_COMMANDS } = await import("@t3tools/contracts/keybindings");
  // The default jump bindings are desktop-only; these hold in the browser too.
  const jumpBindings = compileResolvedKeybindingsConfig([
    { key: "mod+k", command: "commandPalette.toggle" },
    {
      key: "mod+shift+1",
      command: "captain.open.11111111-1111-4111-8111-111111111111",
      when: "!terminalFocus",
    },
    ...THREAD_JUMP_KEYBINDING_COMMANDS.map((command, index) => ({
      key: `mod+${index + 1}`,
      command,
    })),
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(jumpBindings) };
});
vi.mock("../hooks/useHandleNewThread", async (original) => {
  const actual = await original<typeof import("../hooks/useHandleNewThread")>();
  return {
    ...actual,
    useHandleNewThread: () => ({
      ...actual.useHandleNewThread(),
      activeThread: entities.activeThread,
      handleNewThread: entities.handleNewThread,
    }),
  };
});
vi.mock("../state/entities", async (original) => {
  const actual = await original<typeof import("../state/entities")>();
  return {
    ...actual,
    useProjects: () => entities.projects,
    useVisibleThreadShells: () => entities.threads,
    usePaletteThreadShells: () => entities.threads,
    readVisibleThreadShells: () => entities.threads,
    useServerConfigs: () =>
      new Map([[EnvironmentId.make("local"), { environment: { capabilities: {} }, settings: {} }]]),
    useDelegatedUnderParent: () => entities.delegatedUnderParent,
    useThreadProjection: (ref: Parameters<typeof actual.useThreadProjection>[0]) =>
      entities.activeThreadProjection !== null
        ? (entities.activeThreadProjection as ReturnType<typeof actual.useThreadProjection>)
        : actual.useThreadProjection(ref),
    waitForThreadShell: (
      ref: Parameters<typeof actual.waitForThreadShell>[0],
      timeoutMs?: number,
    ) =>
      entities.waitForThreadShell !== null
        ? entities.waitForThreadShell(ref, timeoutMs)
        : actual.waitForThreadShell(ref, timeoutMs),
  };
});
vi.mock("../state/orchestration", async (original) => {
  const actual = await original<typeof import("../state/orchestration")>();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    orchestrationEnvironment: {
      ...actual.orchestrationEnvironment,
      threadHistoryPreviews: () => Atom.make(() => AsyncResult.success(entities.historyPreviews)),
    },
  };
});
vi.mock("../state/remoteOpen", async (original) => {
  const actual = await original<typeof import("../state/remoteOpen")>();
  return {
    ...actual,
    useRemoteOpenDevices: () => entities.remoteOpenDevices,
  };
});
vi.mock("../state/use-atom-command", async (original) => {
  const actual = await original<typeof import("../state/use-atom-command")>();
  const { serverEnvironment } = await import("../state/server");
  const { threadEnvironment } = await import("../state/threads");
  const { remoteOpenEnvironment } = await import("../state/remoteOpen");
  return {
    ...actual,
    useAtomCommand: ((command: unknown, options: unknown) =>
      command === threadEnvironment.forkFromRun
        ? entities.forkFromRun
        : command === threadEnvironment.visit
          ? entities.visitThread
          : command === remoteOpenEnvironment.openThread
            ? entities.openThreadOnDevice
            : command === serverEnvironment.upsertKeybinding
              ? entities.upsertKeybinding
              : command === serverEnvironment.removeKeybinding
                ? entities.removeKeybinding
                : actual.useAtomCommand(
                    command as never,
                    options as never,
                  )) as typeof actual.useAtomCommand,
  };
});

function setup(state: Partial<typeof entities> = {}) {
  // Earlier browser test files share this origin's localStorage; a remembered project
  // that is not listed here hides the default "New thread in <project>" row.
  removeLocalStorageItem(LAST_USED_PROJECT_STORAGE_KEY);
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  entities.projects = state.projects ?? [];
  entities.threads = state.threads ?? [];
  entities.activeThread = state.activeThread;
  entities.activeThreadProjection = state.activeThreadProjection ?? null;
  entities.canOperate = state.canOperate ?? false;
  entities.writableKeybindings = state.writableKeybindings ?? false;
  entities.primaryCaptainKeybindings =
    "primaryCaptainKeybindings" in state ? state.primaryCaptainKeybindings : true;
  entities.secondaryCaptainKeybindings = state.secondaryCaptainKeybindings ?? false;
  entities.upsertKeybinding.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  entities.removeKeybinding.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  entities.remoteOpenDevices = state.remoteOpenDevices ?? [];
  entities.openThreadOnDevice.mockReset().mockImplementation(async (call) => {
    const deviceId = (call as { input: { deviceId: string } }).input.deviceId;
    const match = entities.remoteOpenDevices.find((d) => d.id === deviceId);
    return AsyncResult.success({
      ok: true,
      deviceId,
      deviceLabel: match?.label ?? deviceId,
      transport: "websocket",
      detail: `Opened on ${match?.label ?? deviceId}`,
    });
  });
  entities.delegatedUnderParent = state.delegatedUnderParent ?? new Set();
  entities.historyPreviews = state.historyPreviews ?? {};
  entities.handleNewThread.mockClear();
  entities.forkFromRun.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  entities.visitThread.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  entities.waitForThreadShell = state.waitForThreadShell ?? null;
  entities.preloadThreadPullRequestsPanel.mockClear();
  entities.popOutThread.mockClear();
}

function setupThreadWithLinkedPullRequest() {
  const thread = makeThreadFixture({
    environmentId: EnvironmentId.make("local"),
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/app",
        number: 1,
        url: "https://github.com/acme/app/pull/1",
        source: "manual",
        linkedAt: "2026-03-01T00:00:00.000Z",
        snapshot: null,
        stack: null,
      },
    ],
  });
  setup({ threads: [thread], activeThread: thread });
}

function makeProject(title: string): Project {
  return {
    id: ProjectId.make(title),
    environmentId: EnvironmentId.make("local"),
    title,
    workspaceRoot: `/work/${title}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-03-01T00:00:00.000Z",
    updatedAt: "2026-03-01T00:00:00.000Z",
    scripts: [],
  };
}

/** Newest first, so `alpha N` is the Nth search result. */
function makeSearchableThreads(count: number) {
  return Array.from({ length: count }, (_, index) =>
    makeThreadFixture({
      id: ThreadId.make(`alpha-${index}`),
      environmentId: EnvironmentId.make("local"),
      title: `alpha ${index}`,
      updatedAt: new Date(Date.UTC(2026, 2, 1, 0, count - index)).toISOString(),
    }),
  );
}

describe("CommandPalette open intents", () => {
  it("opens a searched project's latest listed thread, not a newer subagent, delegated task, or parked thread", async () => {
    const environmentId = EnvironmentId.make("local");
    const projectId = ProjectId.make("acme");
    const parentId = ThreadId.make("parent");
    const delegatedId = ThreadId.make("delegated");
    setup({
      projects: [
        {
          id: projectId,
          environmentId,
          title: "Acme",
          workspaceRoot: "/work/acme",
          repositoryIdentity: null,
          defaultModelSelection: null,
          createdAt: "2026-03-01T00:00:00.000Z",
          updatedAt: "2026-03-01T00:00:00.000Z",
          scripts: [],
        },
      ],
      threads: [
        makeThreadFixture({
          id: parentId,
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-02T00:00:00.000Z",
        }),
        makeThreadFixture({
          id: ThreadId.make("subagent"),
          environmentId,
          projectId,
          updatedAt: "2026-03-03T00:00:00.000Z",
          lineage: {
            rootThreadId: parentId,
            parentThreadId: parentId,
            relationshipToParent: "subagent",
          },
        }),
        makeThreadFixture({
          id: delegatedId,
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-04T00:00:00.000Z",
          delegatedFrom: {
            environmentId,
            threadId: parentId,
            title: "Parent",
          },
        }),
        makeThreadFixture({
          id: ThreadId.make("settled"),
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-05T00:00:00.000Z",
          settledOverride: "settled",
        }),
        makeThreadFixture({
          id: ThreadId.make("snoozed"),
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-06T00:00:00.000Z",
          snoozedUntil: "2999-01-01T00:00:00.000Z",
        }),
      ],
    });
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "Acme" });
    await page.getByRole("option", { name: /Acme/ }).first().click();

    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/local/parent"));
  });

  it("numbers filtered New thread in... rows from 1 and jumps to them", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    setup({ projects: [makeProject("server"), makeProject("lima")] });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ open: "new-thread-in" });
    await userEvent.fill(page.getByPlaceholder("Search..."), "li");
    await expect.element(page.getByRole("option", { name: /server/ })).not.toBeInTheDocument();
    await expect.element(page.getByRole("option", { name: /lima/ })).toMatchTextContent("Ctrl1");
    await userEvent.keyboard("{Control>}1{/Control}");

    await vi.waitFor(() =>
      expect(entities.handleNewThread).toHaveBeenCalledWith({
        environmentId: EnvironmentId.make("local"),
        projectId: ProjectId.make("lima"),
      }),
    );
  });

  it("exposes current-thread Thinking and Tool calls submenus and root search actions", async () => {
    const activeThread = makeThreadFixture({
      environmentId: EnvironmentId.make("local"),
      id: ThreadId.make("thread-current"),
      projectId: ProjectId.make("t3code"),
      title: "Current chat",
    });
    const key = scopedThreadKey(scopeThreadRef(activeThread.environmentId, activeThread.id));
    useThreadThinkingStore.setState({ overrideByThreadKey: {} });
    useThreadToolCallStore.setState({ overrideByThreadKey: {} });
    setup({
      projects: [makeProject("t3code")],
      threads: [activeThread],
      activeThread,
    });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    // Root search finds "Hide thinking" directly from nested Thinking submenu and applies it.
    openCommandPalette({ query: "hide thinking" });
    const hideThinking = page.getByRole("option", { name: /Hide thinking.*This thread/ });
    await expect.element(hideThinking).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => {
      expect(useThreadThinkingStore.getState().overrideByThreadKey[key]).toBe("hidden");
    });

    // Opening Tool calls submenu via keyboard lets the user pick "Expanded".
    openCommandPalette({ query: "tool calls" });
    const toolCallsRow = page.getByRole("option", { name: /^Tool calls/ }).first();
    await expect.element(toolCallsRow).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("option", { name: /^Expanded/ }).first()).toBeVisible();
    await userEvent.fill(page.getByPlaceholder("Search..."), "expanded");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => {
      expect(useThreadToolCallStore.getState().overrideByThreadKey[key]).toBe(true);
    });
  });

  it("visibly highlights the first matching result while typing and moves cleanly on ArrowDown", async () => {
    const first = makeThreadFixture({
      environmentId: EnvironmentId.make("local"),
      id: ThreadId.make("t3-asks"),
      projectId: ProjectId.make("t3code"),
      title: "t3 asks",
      updatedAt: "2026-12-14T15:00:00.000Z",
    });
    const second = makeThreadFixture({
      environmentId: EnvironmentId.make("local"),
      id: ThreadId.make("t3-asks-archive"),
      projectId: ProjectId.make("t3code"),
      title: "t3 asks archive",
      updatedAt: "2026-12-13T15:00:00.000Z",
    });
    setup({
      projects: [makeProject("t3code")],
      threads: [first, second],
      activeThread: first,
    });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    const input = page.getByPlaceholder("Search commands, projects, and threads...");
    await expect.element(input).toHaveFocus();
    await userEvent.type(input, "t3 asks");

    const options = page.getByRole("option");
    await expect.element(options.first()).toHaveAttribute("data-active", "true");
    await expect.element(options.nth(1)).not.toHaveAttribute("data-active");

    // Moving down once advances highlight from the already-active first row to the second row.
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(options.first()).not.toHaveAttribute("data-active");
    await expect.element(options.nth(1)).toHaveAttribute("data-active", "true");

    // Typing further to narrow to a single result visibly highlights that single row.
    await userEvent.type(input, " archive");
    await expect
      .element(page.getByRole("option", { name: /t3 asks archive/ }))
      .toHaveAttribute("data-active", "true");
  });

  it("exposes right-click and header actions (Rename thread, Toggle thread details, Artifacts & Media, Share link)", async () => {
    const active = makeThreadFixture({
      environmentId: EnvironmentId.make("local"),
      id: ThreadId.make("rename-me"),
      projectId: ProjectId.make("t3code"),
      title: "Original title",
      branch: "custom",
    });
    setup({
      projects: [makeProject("t3code")],
      threads: [active],
      activeThread: active,
      canOperate: true,
    });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "toggle thread details" });
    await expect.element(page.getByRole("option", { name: /Toggle thread details/ })).toBeVisible();

    const input = page.getByPlaceholder("Search commands, projects, and threads...");
    await userEvent.fill(input, "artifacts");
    await expect.element(page.getByRole("option", { name: /Artifacts & Media/ })).toBeVisible();

    await userEvent.fill(input, "share link");
    await expect.element(page.getByRole("option", { name: /^Share link/ })).toBeVisible();

    await userEvent.fill(input, "rename thread");
    const renameOption = page.getByRole("option", { name: /^Rename thread/ });
    await expect.element(renameOption).toBeVisible();
    await userEvent.keyboard("{Enter}");

    const renameInput = page.getByPlaceholder("Thread title");
    await expect.element(renameInput).toHaveValue("Original title");
    await expect.element(page.getByRole("button", { name: "Save (Enter)" })).toBeVisible();
  });

  it("forks the current thread from Command K and automatically opens the rename dialog", async () => {
    const environmentId = EnvironmentId.make("local");
    const sourceThreadId = ThreadId.make("fork-source");
    const latestRunId = RunId.make("run-2");
    const active = makeThreadFixture({
      environmentId,
      id: sourceThreadId,
      projectId: ProjectId.make("t3code"),
      title: "Original title",
      branch: "custom",
    });
    setup({
      projects: [makeProject("t3code")],
      threads: [active],
      activeThread: active,
      activeThreadProjection: {
        environmentId,
        id: sourceThreadId,
        projection: {
          thread: { id: sourceThreadId, activeProviderThreadId: null, forkedFrom: null },
          runs: [{ id: latestRunId, status: "completed", ordinal: 2 }],
          visibleTurnItems: [
            {
              sourceThreadId,
              item: {
                type: "assistant_message",
                runId: latestRunId,
                status: "completed",
                providerThreadId: null,
              },
            },
          ],
          providerThreads: [],
          providerSessions: [],
        },
      },
      canOperate: true,
      waitForThreadShell: async () => true,
    });
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "fork" });
    const forkOption = page.getByRole("option", { name: /^Fork thread/ });
    await expect.element(forkOption).toBeVisible();
    await userEvent.keyboard("{Enter}");

    await vi.waitFor(() => {
      expect(entities.forkFromRun).toHaveBeenCalledTimes(1);
    });
    const forkCall = entities.forkFromRun.mock.calls[0]?.[0] as {
      environmentId: EnvironmentId;
      input: {
        sourceThreadId: ThreadId;
        targetThreadId: ThreadId;
        runId: RunId;
        title: string;
      };
    };
    expect(forkCall.environmentId).toBe(environmentId);
    expect(forkCall.input.sourceThreadId).toBe(sourceThreadId);
    expect(forkCall.input.runId).toBe(latestRunId);
    expect(forkCall.input.title).toBe("Original title fork");
    expect(screen.router?.state.location.pathname).toContain(forkCall.input.targetThreadId);

    const renameInput = page.getByPlaceholder("Thread title");
    await expect.element(renameInput).toBeVisible();
    await expect.element(renameInput).toHaveValue("Original title fork");
    await expect.element(page.getByRole("button", { name: "Save (Enter)" })).toBeVisible();
  });

  it("preloads the linked items panel when hover after typing highlights its row", async () => {
    setupThreadWithLinkedPullRequest();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    await userEvent.fill(page.getByRole("combobox"), "linked");
    const option = page.getByRole("option", { name: /Show linked items/ });
    await option.hover();

    await expect.element(option).toHaveAttribute("data-highlighted");
    expect(entities.preloadThreadPullRequestsPanel).toHaveBeenCalled();
  });

  it("highlights the first row after typing, and one ArrowDown reaches and preloads the second", async () => {
    setupThreadWithLinkedPullRequest();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    await userEvent.fill(page.getByRole("combobox"), "stack");
    const rows = page.getByRole("option");
    await expect.element(rows.nth(1)).toMatchTextContent("Show linked items");
    await expect.element(rows.first()).toHaveAttribute("data-active");
    expect(entities.preloadThreadPullRequestsPanel).not.toHaveBeenCalled();
    await userEvent.keyboard("{ArrowDown}");

    await expect.element(rows.nth(1)).toHaveAttribute("data-active");
    await expect.element(rows.first()).not.toHaveAttribute("data-active");
    expect(entities.preloadThreadPullRequestsPanel).toHaveBeenCalled();
  });

  it("moves the highlight without filtering again, and Enter opens the row it reached", async () => {
    setup({ threads: makeSearchableThreads(20) });
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);

    // Typing would leave a debounced message search to land among the moves.
    openCommandPalette({ query: "alpha" });
    const rows = page.getByRole("option", { name: /alpha/ });
    // The first move also records that the user reached the results.
    await rows.nth(1).hover();
    await expect.element(rows.nth(1)).toHaveAttribute("data-active");

    const filterPasses = vi.mocked(filterCommandPaletteGroups);
    filterPasses.mockClear();
    await rows.nth(2).hover();
    await expect.element(rows.nth(2)).toHaveAttribute("data-active");
    await userEvent.keyboard("{ArrowDown>15/}");

    const active = page.getByRole("option", { name: /alpha 17/ });
    await expect.element(active).toHaveAttribute("data-active");
    await expect.element(active).toBeInViewport();
    expect(document.querySelectorAll('[role="option"][data-active]')).toHaveLength(1);
    expect(filterPasses.mock.calls.length, "redundant palette filter passes").toBe(0);

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/local/alpha-17"));
  });

  it("opens the highlighted thread in a new window with the primary modifier and Enter", async () => {
    setup({ threads: makeSearchableThreads(3) });
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);
    const pathname = screen.router?.state.location.pathname;

    openCommandPalette({ query: "alpha" });
    const row = page.getByRole("option", { name: /alpha 1/ });
    await row.hover();
    await expect.element(row).toHaveAttribute("data-active");
    await expect.element(page.getByText("New window")).toBeVisible();
    await userEvent.keyboard("{ControlOrMeta>}{Enter}{/ControlOrMeta}");

    await vi.waitFor(() => expect(entities.popOutThread).toHaveBeenCalledTimes(1));
    expect(entities.popOutThread.mock.calls[0]?.[0]).toEqual({
      environmentId: "local",
      threadId: "alpha-1",
    });
    await expect.element(page.getByRole("option", { name: /alpha/ })).not.toBeInTheDocument();
    // The main window stays on what it showed.
    expect(screen.router?.state.location.pathname).toBe(pathname);
  });

  it("offers no new window for a row that is not a thread", async () => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: ">settings" });
    await expect.element(page.getByRole("option", { name: /settings/i }).first()).toBeVisible();
    await expect.element(page.getByText("New window")).not.toBeInTheDocument();
    await userEvent.keyboard("{ControlOrMeta>}{Enter}{/ControlOrMeta}");
    expect(entities.popOutThread).not.toHaveBeenCalled();
  });

  it("opens Show unread notifications submenu with project and status filters, scoped mark read, and navigation", async () => {
    const envId = EnvironmentId.make("local");
    const t3Project = makeProject("T3 Code");
    const scribeProject = makeProject("Scribe");
    const t1 = DateTime.makeUnsafe("2026-12-05T12:00:00.000Z");
    const t2 = DateTime.makeUnsafe("2026-12-05T12:05:00.000Z");
    const t3 = DateTime.makeUnsafe("2026-12-05T12:10:00.000Z");

    const baseApproval = makeThreadFixture({
      environmentId: envId,
      id: ThreadId.make("thread-approval"),
      projectId: t3Project.id,
      title: "Deploy release",
      branch: "feat/deploy",
    });
    const approvalThread: Thread = {
      ...baseApproval,
      source: {
        ...baseApproval.source,
        branch: "feat/deploy",
        status: "running",
        pendingRuntimeRequest: { id: "req-1" as never, kind: "command", createdAt: t3 },
        latestVisibleMessage: {
          id: "msg-1" as never,
          role: "assistant",
          text: "Approve running deploy script",
          updatedAt: t3,
        },
      },
    };

    const baseCompleted = makeThreadFixture({
      environmentId: envId,
      id: ThreadId.make("thread-completed"),
      projectId: t3Project.id,
      title: "Finish refactor",
    });
    const completedThread: Thread = {
      ...baseCompleted,
      lastVisitedAt: DateTime.formatIso(t1),
      source: {
        ...baseCompleted.source,
        status: "completed",
        latestRunCompletedAt: t2,
        lastVisitedAt: t1,
        latestVisibleMessage: {
          id: "msg-2" as never,
          role: "assistant",
          text: "All tests green.",
          updatedAt: t2,
        },
      },
    };

    const baseScribeDone = makeThreadFixture({
      environmentId: envId,
      id: ThreadId.make("thread-scribe"),
      projectId: scribeProject.id,
      title: "Voice Triage",
    });
    const scribeDoneThread: Thread = {
      ...baseScribeDone,
      lastVisitedAt: DateTime.formatIso(t1),
      source: {
        ...baseScribeDone.source,
        status: "completed",
        latestRunCompletedAt: t2,
        lastVisitedAt: t1,
        latestVisibleMessage: null,
      },
    };

    setup({
      projects: [t3Project, scribeProject],
      threads: [completedThread, approvalThread, scribeDoneThread],
      historyPreviews: {
        "thread-scribe": {
          role: "assistant",
          text: "Filed issue #4486 from thread history.",
          updatedAt: DateTime.formatIso(t2),
          latestAssistantText: "Filed issue #4486 from thread history.",
        },
      },
    });
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "show unread" });
    const entry = page.getByRole("option", { name: /Show unread notifications/ });
    await expect.element(entry).toBeVisible();
    await expect.element(entry.getByText("3 unread")).toBeVisible();

    await userEvent.keyboard("{Enter}");
    const filters = page.getByTestId("unread-notifications-filters");
    await expect.element(filters).toBeVisible();
    await expect.element(page.getByText("Needs attention").first()).toBeVisible();
    await expect.element(page.getByText("Completed & failed")).toBeVisible();
    await expect.element(page.getByText(/Filed issue #4486 from thread history\./)).toBeVisible();

    // Filter to Scribe project: only Scribe's completed item stays, and Mark read scopes to 1 shown.
    await filters.getByRole("button", { name: /Scribe/ }).click();
    await expect.element(page.getByRole("option", { name: /Voice Triage/ })).toBeVisible();
    await expect
      .element(page.getByRole("option", { name: /Deploy release/ }))
      .not.toBeInTheDocument();
    const markShownOption = page.getByRole("option", { name: /Mark 1 shown read/ });
    await expect.element(markShownOption).toBeVisible();

    await markShownOption.click();
    await vi.waitFor(() => expect(entities.visitThread).toHaveBeenCalledTimes(1));
    expect(entities.visitThread.mock.calls[0]?.[0]).toMatchObject({
      environmentId: envId,
      input: { threadId: ThreadId.make("thread-scribe") },
    });

    // Reset filters and pick the pending approval thread.
    await filters.getByRole("button", { name: "Reset" }).click();
    const approvalOption = page.getByRole("option", { name: /Deploy release/ });
    await expect.element(approvalOption).toBeVisible();
    await approvalOption.click();
    await vi.waitFor(() =>
      expect(screen.router?.state.location.pathname).toBe("/local/thread-approval"),
    );
  });

  it("shows caught-up empty state inside Show unread notifications when nothing is unread", async () => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "show unread" });
    const entry = page.getByRole("option", { name: /Show unread notifications/ });
    await expect.element(entry).toBeVisible();
    await expect.element(entry.getByText("All caught up")).toBeVisible();

    await userEvent.keyboard("{Enter}");
    await expect
      .element(
        page.getByText(
          "All caught up. Threads that finish, fail, or need your input appear here until you read them.",
        ),
      )
      .toBeVisible();
  });

  it("opens a thread on a paired device via the Open on… nested submenu and direct search", async () => {
    const envId = EnvironmentId.make("local");
    const activeThread = makeThreadFixture({
      environmentId: envId,
      id: ThreadId.make("thread-remote-open"),
      title: "Ship Open on Device",
    });
    const devices: ReadonlyArray<CurrentThreadPaletteRemoteDevice> = [
      {
        id: "iphone",
        label: "iPhone",
        platform: "ios",
        connected: true,
        status: "connected",
        aliases: ["iphone", "phone"],
        isCurrent: false,
      },
      {
        id: "laptop",
        label: "MacBook Pro",
        platform: "macos",
        connected: false,
        status: "reachable",
        aliases: ["macbook", "macbook pro", "laptop"],
        isCurrent: false,
      },
      {
        id: "m5",
        label: "M5 Mac mini",
        platform: "macos",
        connected: true,
        status: "connected",
        aliases: ["m5", "mac mini"],
        isCurrent: true,
      },
    ];
    setup({
      threads: [activeThread],
      activeThread,
      canOperate: true,
      remoteOpenDevices: devices,
    });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    // 1. Nested submenu flow: "open on" -> Open on… -> MacBook Pro
    openCommandPalette({ query: "open on" });
    const submenuRow = page.getByRole("option", { name: /Open on…/ });
    await expect.element(submenuRow).toBeVisible();
    await submenuRow.click();

    const laptopOption = page.getByRole("option", { name: /MacBook Pro/ });
    await expect.element(laptopOption).toBeVisible();
    await expect.element(page.getByRole("option", { name: /iPhone/ })).toBeVisible();
    await expect.element(page.getByRole("option", { name: /M5 Mac mini/ })).toBeVisible();
    await laptopOption.click();

    await vi.waitFor(() => expect(entities.openThreadOnDevice).toHaveBeenCalledTimes(1));
    expect(entities.openThreadOnDevice.mock.calls[0]?.[0]).toMatchObject({
      environmentId: envId,
      input: { deviceId: "laptop", threadId: activeThread.id, environmentId: envId },
    });

    // 2. Direct root search flow: "open in iphone" -> Open on iPhone
    openCommandPalette({ query: "open in iphone" });
    const directIphone = page.getByRole("option", { name: /Open on iPhone/ });
    await expect.element(directIphone).toBeVisible();
    await directIphone.click();

    await vi.waitFor(() => expect(entities.openThreadOnDevice).toHaveBeenCalledTimes(2));
    expect(entities.openThreadOnDevice.mock.calls[1]?.[0]).toMatchObject({
      environmentId: envId,
      input: { deviceId: "iphone", threadId: activeThread.id, environmentId: envId },
    });
  });

  it.each([
    { name: "opens the typed thread", text: "alpha 7", opens: "/local/alpha-7" },
    {
      name: "keeps a mouse choice that still matches",
      settled: "alpha",
      text: "alpha 1",
      hover: /alpha 12/,
      opens: "/local/alpha-12",
    },
  ])("Enter before the rows follow the text $name", async (row) => {
    const { settled = "", text, hover, opens } = row;
    setup({ projects: [makeProject("server")], threads: makeSearchableThreads(20) });
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);
    openCommandPalette({ query: settled });
    const oldRow = page.getByRole("option", { name: hover ?? /New thread in server/ });
    await expect.element(oldRow).toBeVisible();
    const oldRowElement = oldRow.element();

    // One task: the browser gets no chance to render the deferred rows between the events.
    const input = page.getByRole("combobox").element() as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setValue.call(input, text);
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    if (hover) oldRowElement.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );

    await expect.element(oldRow).not.toBeInTheDocument();
    expect(entities.handleNewThread).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe(opens));
  });

  it("ranks Captains at the top of empty and search views and opens Cmd+K inline shortcut capture on a highlighted captain", async () => {
    const envId = EnvironmentId.make("local");
    const captainId = ThreadId.make(
      "mcp:launch:86d111ff589903f4107f4877f2d96eec6c43a3544d57d29834fad3c2fff35529",
    );
    const chiefId = ThreadId.make("d9805f8b-3d92-469b-9e84-44ebf89b8cb4");
    const regularId = ThreadId.make("regular-thread");
    const captain = makeThreadFixture({
      environmentId: envId,
      id: captainId,
      title: "Captain T3",
      captain: { promotedAt: "2026-12-30T00:00:00.000Z", kind: "project" },
    });
    const chief = makeThreadFixture({
      environmentId: envId,
      id: chiefId,
      title: "Chief T3",
      captain: { promotedAt: "2026-12-29T00:00:00.000Z", kind: "chief" },
    });
    const regular = makeThreadFixture({
      environmentId: envId,
      id: regularId,
      title: "t3 regular",
    });

    setup({
      threads: [regular, captain, chief],
      activeThread: captain,
      writableKeybindings: true,
    });
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    // 1. Empty query renders Captains at the top above Actions & Recent Threads, with zero duplicate captain rows.
    openCommandPalette();
    await expect.element(page.getByText("Captains", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("option", { name: /Chief T3/ })).toBeVisible();
    await expect.element(page.getByRole("option", { name: /Captain T3/ })).toBeVisible();
    const emptyOptions = page.getByRole("option").elements();
    expect(emptyOptions[0]?.textContent).toContain("Chief T3");
    expect(emptyOptions[1]?.textContent).toContain("Captain T3");
    expect(emptyOptions.filter((el) => el.textContent?.includes("Captain T3"))).toHaveLength(1);

    // 2. Pressing Ctrl+K while a captain row is highlighted enters inline keybinding capture for that captain.
    await userEvent.keyboard("{Control>}k{/Control}");
    const capturePanel = page.getByTestId("command-palette-keybinding-capture");
    await expect.element(capturePanel).toBeVisible();
    await expect.element(capturePanel.getByText("Open captain: Chief T3")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(capturePanel).not.toBeInTheDocument();

    // 3. Searching ranks matching captains strictly at the top above regular threads.
    await userEvent.type(page.getByRole("combobox"), "t3");
    await vi.waitFor(() => {
      const searchedOptions = page.getByRole("option").elements();
      expect(searchedOptions[0]?.textContent).toContain("Chief T3");
      expect(searchedOptions[1]?.textContent).toContain("Captain T3");
    });
  });

  it("blocks captain rebind upfront with a visible notice when the primary server lacks captainKeybindings even alongside an upgraded secondary", async () => {
    const envId = EnvironmentId.make("local");
    const captain = makeThreadFixture({
      environmentId: envId,
      id: ThreadId.make("d9805f8b-3d92-469b-9e84-44ebf89b8cb4"),
      title: "Captain T3",
      captain: { promotedAt: "2026-12-30T00:00:00.000Z", kind: "project" },
    });

    setup({
      threads: [captain],
      writableKeybindings: true,
      primaryCaptainKeybindings: undefined,
      secondaryCaptainKeybindings: true,
    });
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette();
    await expect.element(page.getByRole("option", { name: /Captain T3/ })).toBeVisible();

    await userEvent.keyboard("{Control>}k{/Control}");
    await expect
      .element(page.getByTestId("command-palette-keybinding-capture"))
      .not.toBeInTheDocument();
    await expect.element(page.getByText("Update server to map captain shortcuts.")).toBeVisible();
    expect(entities.upsertKeybinding).not.toHaveBeenCalled();
    expect(entities.removeKeybinding).not.toHaveBeenCalled();
  });

  it("suppresses captain shortcut chords while an inline special flow is active", async () => {
    const envId = EnvironmentId.make("local");
    const captainId = ThreadId.make("11111111-1111-4111-8111-111111111111");
    const captain = makeThreadFixture({
      environmentId: envId,
      id: captainId,
      title: "Captain Chord",
      captain: { promotedAt: "2026-12-30T00:00:00.000Z", kind: "project" },
    });
    const active = makeThreadFixture({
      environmentId: envId,
      id: ThreadId.make("active-thread"),
      title: "Working thread",
    });

    setup({
      threads: [captain, active],
      activeThread: active,
      canOperate: true,
    });
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const windowListener = vi.fn();
    window.addEventListener("keydown", windowListener);
    await using screen = await render(<CommandPalette>{null}</CommandPalette>, {
      router: "/local/active-thread",
    });
    try {
      openCommandPalette({ query: "rename thread" });
      const renameOption = page.getByRole("option", { name: /Rename thread/ });
      await expect.element(renameOption).toBeVisible();
      await renameOption.click();
      await expect.element(page.getByPlaceholder("Thread title")).toBeVisible();

      windowListener.mockClear();
      await userEvent.keyboard("{Control>}{Shift>}1{/Shift}{/Control}");

      // Event for the Digit1 captain chord did not bubble to window and Rename thread stayed open.
      expect(
        windowListener.mock.calls.some(([event]) => {
          const keyboardEvent = event as KeyboardEvent;
          return (
            keyboardEvent.ctrlKey &&
            keyboardEvent.shiftKey &&
            (keyboardEvent.code === "Digit1" ||
              keyboardEvent.key === "1" ||
              keyboardEvent.key === "!")
          );
        }),
      ).toBe(false);
      await expect.element(page.getByPlaceholder("Thread title")).toBeVisible();
      expect(screen.router?.state.location.pathname).toBe("/local/active-thread");
    } finally {
      window.removeEventListener("keydown", windowListener);
    }
  });
});
