import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { useCommandPaletteStore } from "../commandPaletteStore";
import { LAST_USED_PROJECT_STORAGE_KEY } from "../hooks/useHandleNewThread";
import { removeLocalStorageItem } from "../hooks/useLocalStorage";
import { makeThreadFixture } from "../test-fixtures";
import { useThreadThinkingStore } from "../threadThinkingStore";
import { useThreadToolCallStore } from "../threadToolCallStore";
import type { Project, Thread } from "../types";
import { CommandPalette } from "./CommandPalette";

const entities = vi.hoisted(() => ({
  projects: [] as ReadonlyArray<Project>,
  threads: [] as ReadonlyArray<Thread>,
  activeThread: undefined as Thread | undefined,
  activeThreadProjection: null as unknown,
  canOperate: false,
  delegatedUnderParent: new Set<string>() as ReadonlySet<string>,
  handleNewThread: vi.fn(async () => undefined),
  forkFromRun: vi.fn<(...args: ReadonlyArray<unknown>) => Promise<unknown>>(async () => null),
  waitForThreadShell: null as ((...args: ReadonlyArray<unknown>) => Promise<boolean>) | null,
}));
vi.mock("../state/session", async (original) => {
  const actual = await original<typeof import("../state/session")>();
  return {
    ...actual,
    useEnvironmentScope: (
      environmentId: Parameters<typeof actual.useEnvironmentScope>[0],
      scope: Parameters<typeof actual.useEnvironmentScope>[1],
    ) => entities.canOperate || actual.useEnvironmentScope(environmentId, scope),
  };
});
vi.mock("../state/server", async (original) => {
  const actual = await original<typeof import("../state/server")>();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const { THREAD_JUMP_KEYBINDING_COMMANDS } = await import("@t3tools/contracts");
  // The default jump bindings are desktop-only; these hold in the browser too.
  const jumpBindings = compileResolvedKeybindingsConfig(
    THREAD_JUMP_KEYBINDING_COMMANDS.map((command, index) => ({
      key: `mod+${index + 1}`,
      command,
    })),
  );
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
vi.mock("../state/use-atom-command", async (original) => {
  const actual = await original<typeof import("../state/use-atom-command")>();
  const { threadEnvironment } = await import("../state/threads");
  return {
    ...actual,
    useAtomCommand: ((command: unknown, options: unknown) =>
      command === threadEnvironment.forkFromRun
        ? entities.forkFromRun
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
  entities.delegatedUnderParent = state.delegatedUnderParent ?? new Set();
  entities.handleNewThread.mockClear();
  entities.forkFromRun.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  entities.waitForThreadShell = state.waitForThreadShell ?? null;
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

describe("CommandPalette open intents", () => {
  it("drags a searched thread into the current composer without navigating", async () => {
    const environmentId = EnvironmentId.make("remote");
    const threadId = ThreadId.make("dragged-thread");
    setup({
      threads: [makeThreadFixture({ environmentId, id: threadId, title: "Drag this thread" })],
    });
    const onDrop = vi.fn();
    await using screen = await render(
      <CommandPalette>
        <div
          data-thread-context-drop="true"
          ref={(node) => {
            node?.addEventListener("t3-thread-context-drop", onDrop);
          }}
          style={{ position: "fixed", bottom: 0, width: 300, height: 100 }}
        >
          Composer
        </div>
      </CommandPalette>,
    );
    const pathname = screen.router?.state.location.pathname;
    openCommandPalette({ query: "Drag this thread" });
    const row = page.getByRole("option", { name: /Drag this thread/ });
    await expect.element(row).toBeVisible();
    const bounds = row.element().getBoundingClientRect();
    const pointer = (type: string, x: number, y: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        isPrimary: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: x,
        clientY: y,
      });
    await act(() => {
      row.element().dispatchEvent(pointer("pointerdown", bounds.x + 20, bounds.y + 10));
      document.dispatchEvent(pointer("pointermove", bounds.x + 30, bounds.y + 20));
    });
    expect(useCommandPaletteStore.getState().open).toBe(false);
    await act(() => {
      document.dispatchEvent(pointer("pointermove", 50, window.innerHeight - 30));
      document.dispatchEvent(pointer("pointerup", 50, window.innerHeight - 30));
    });
    expect(onDrop).toHaveBeenCalledOnce();
    expect((onDrop.mock.calls[0]![0] as CustomEvent).detail).toEqual([
      { environmentId, threadId, title: "Drag this thread" },
    ]);
    expect(screen.router?.state.location.pathname).toBe(pathname);
  });

  it("opens New thread in... with focus in the search input, not the Back button", async () => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ open: "new-thread-in" });

    await expect.element(page.getByPlaceholder("Search...")).toHaveFocus();
  });

  it("highlights the first project when New thread in... opens from the root list", async () => {
    const environmentId = EnvironmentId.make("local");
    const project = (id: string, title: string): Project => ({
      id: ProjectId.make(id),
      environmentId,
      title,
      workspaceRoot: `/work/${id}`,
      repositoryIdentity: null,
      defaultModelSelection: null,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      scripts: [],
    });
    setup({
      projects: [project("acme", "Acme"), project("beta", "Beta"), project("gamma", "Gamma")],
    });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    await expect
      .element(page.getByPlaceholder("Search commands, projects, and threads..."))
      .toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect
      .element(page.getByRole("option", { name: /^New thread in\.\.\./ }))
      .toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");

    await expect.element(page.getByPlaceholder("Search...")).toHaveFocus();
    await expect.element(page.getByRole("option").first()).toHaveAttribute("data-highlighted");
    await expect.element(page.getByRole("option").nth(1)).not.toHaveAttribute("data-highlighted");
  });

  it("opens a search intent with its query in the focused input", async () => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "acme" });

    const input = page.getByPlaceholder("Search commands, projects, and threads...");
    await expect.element(input).toHaveFocus();
    await expect.element(input).toHaveValue("acme");
  });

  it("opens a searched project's latest listed thread, not a newer subagent, delegated task, or parked thread", async () => {
    const environmentId = EnvironmentId.make("local");
    const projectId = ProjectId.make("acme");
    const parentId = ThreadId.make("parent");
    const delegatedId = ThreadId.make("delegated");
    setup({
      delegatedUnderParent: new Set([threadKey({ environmentId, threadId: delegatedId })]),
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

  it("starts a thread in an open copy when the current project's copy is archived", async () => {
    const repositoryIdentity = {
      canonicalKey: "github.com/example/acme",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/example/acme.git",
      },
    };
    const archived = {
      ...makeProject("acme"),
      repositoryIdentity,
      archivedAt: "2026-03-02T00:00:00.000Z",
    };
    const open = {
      ...makeProject("acme"),
      environmentId: EnvironmentId.make("remote"),
      repositoryIdentity,
    };
    setup({
      projects: [archived, open],
      activeThread: makeThreadFixture({
        environmentId: archived.environmentId,
        projectId: archived.id,
      }),
    });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ open: "new-thread-in" });
    await page.getByRole("option", { name: /acme/i }).click();

    await vi.waitFor(() =>
      expect(entities.handleNewThread).toHaveBeenCalledWith({
        environmentId: open.environmentId,
        projectId: open.id,
      }),
    );
  });

  it("numbers filtered New thread in... rows from 1 and jumps to them", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    setup({ projects: [makeProject("server"), makeProject("lima")] });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ open: "new-thread-in" });
    await userEvent.fill(page.getByPlaceholder("Search..."), "li");
    await expect.element(page.getByRole("option", { name: /server/ })).not.toBeInTheDocument();
    await expect.element(page.getByRole("option", { name: /lima/ })).toMatchTextContent("Ctrl+1");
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
});
