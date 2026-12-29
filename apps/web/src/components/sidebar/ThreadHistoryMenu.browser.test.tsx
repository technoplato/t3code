import "~/index.css";

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadHistoryPreview } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  dispatchCommandPalette,
  useCommandPaletteMount,
  useCommandPaletteStore,
} from "../../commandPaletteStore";
import { installCommandPaletteCommands } from "../../shortcuts/commandPaletteCommands";
import {
  THREAD_NAVIGATION_HISTORY_STORAGE_KEY,
  type ThreadVisit,
} from "../../threadNavigationHistory";
import { registerNavigationHistoryCommands } from "../AppSidebarLayout";
import type { ChatComposerHandle } from "../chat/ChatComposer";
import { useChatShortcuts } from "../chat/useChatShortcuts";
import { ThreadHistoryMenuButton } from "./ThreadHistoryMenu";
import { resetThreadHistoryMenuStateForTests } from "./threadHistoryMenuStore";

const envId = EnvironmentId.make("env-1");
const projectId = ProjectId.make("proj-1");
const threadA = ThreadId.make("thread-a");
const threadB = ThreadId.make("thread-b");

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  routeParams: {} as Record<string, string | undefined>,
  projects: [] as Array<{
    environmentId: EnvironmentId;
    id: ProjectId;
    title: string;
  }>,
  shells: [] as EnvironmentThreadShell[],
  previews: {} as Record<string, OrchestrationV2ThreadHistoryPreview>,
}));

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
  useParams: ((options?: { select?: (params: Record<string, string | undefined>) => unknown }) =>
    options?.select ? options.select(state.routeParams) : state.routeParams) as never,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom: EffectAtom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig: compile } = await import("@t3tools/shared/keybindings");
  const compiled = compile([
    { key: "mod+y", command: "navigation.history", when: "!terminalFocus" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: EffectAtom.make(compiled) };
});

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => state.projects) as never,
  useQuietThreadShells: () => state.shells,
  useServerConfigs: () => new Map(),
  useHiddenThreadKeys: () => new Set<string>(),
  useAnyEnvironmentHiding: () => false,
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: () => ({ environments: [{ environmentId: envId }] }) as never,
}));

vi.mock(import("../CommandPaletteLookups"), () => ({
  useEnvironmentLookups: (() => ({ projectEnvironmentLocationById: new Map() })) as never,
}));

vi.mock(import("../ProjectFavicon"), () => ({
  ProjectFavicon: (() => null) as never,
}));

vi.mock(import("../../state/orchestration"), () => ({
  orchestrationEnvironment: {
    threadHistoryPreviews: () => Atom.make(AsyncResult.success(state.previews)),
    stopSubtasks: Atom.fn(() => Atom.make(AsyncResult.success({ totalStoppedCount: 0 })) as never),
  } as never,
}));

function makeShell(
  id: ThreadId,
  title: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    environmentId: envId,
    id,
    projectId,
    title,
    providerInstanceId: ProviderInstanceId.make("antigravity"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-4-neon",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    forkedFrom: null,
    linkOrigin: null,
    handoff: null,
    workflowRun: null,
    delegatedFrom: null,
    activeProviderThreadId: null,
    latestRun: {
      runId: RunId.make(`run-${id}`),
      status: "completed",
      startedAt: "2026-12-02T13:50:00.000Z",
      completedAt: "2026-12-02T13:58:00.000Z",
      requestedAt: "2026-12-02T13:50:00.000Z",
      assistantMessageId: null,
    },
    runtime: null,
    latestUserMessageAt: "2026-12-02T13:50:00.000Z",
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 2,
    visibleItemCount: 2,
    createdAt: "2026-12-02T13:45:00.000Z",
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
    lastVisitedAt: "2026-12-02T13:59:00.000Z",
    deletedAt: null,
    source: {
      lastError: null,
      pendingRuntimeRequest: null,
    } as unknown as EnvironmentThreadShell["source"],
    ...overrides,
  };
}

function setup() {
  vi.clearAllMocks();
  state.routeParams = {};
  state.projects = [{ environmentId: envId, id: projectId, title: "t3code" }];
  resetThreadHistoryMenuStateForTests();
  const history: ThreadVisit[] = [
    {
      environmentId: envId,
      threadId: threadA,
      projectId,
      title: "Fix Antigravity session open",
      visitedAt: Date.parse("2026-12-02T13:50:00.000Z"),
    },
    {
      environmentId: envId,
      threadId: threadB,
      projectId,
      title: "Build iPad multi-window",
      visitedAt: Date.parse("2026-12-02T13:40:00.000Z"),
    },
  ];
  window.localStorage.setItem(THREAD_NAVIGATION_HISTORY_STORAGE_KEY, JSON.stringify(history));
  state.shells = [
    makeShell(threadA, "Fix Antigravity session open", {
      lastVisitedAt: "2026-12-02T13:50:00.000Z",
    }),
    makeShell(threadB, "Build iPad multi-window", {
      latestRun: {
        runId: RunId.make("run-b"),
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
        activeRunId: RunId.make("run-b"),
        activityStartedAt: "2026-12-02T13:59:00.000Z",
        lastError: null,
        lastErrorClass: null,
        lastErrorCode: null,
        usageLimitResetAt: null,
        updatedAt: "2026-12-02T13:59:00.000Z",
      },
    }),
  ];
  state.previews = {
    [threadA]: {
      role: "assistant",
      text: "Browser suppression now matches the marker line-by-line.",
      updatedAt: "2026-12-02T13:58:00.000Z",
    },
    [threadB]: {
      role: "user",
      text: "Add long-press open in new window on iPad.",
      updatedAt: "2026-12-02T13:59:00.000Z",
    },
  };
}

describe("ThreadHistoryMenu keyboard shortcut and rich items", () => {
  it("opens on Mod+Y, shows summary/status/read state, and navigates via arrow keys and Enter", async () => {
    setup();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const _compiled = compileResolvedKeybindingsConfig([
      { key: "mod+y", command: "navigation.history", when: "!terminalFocus" },
    ]);
    expect(_compiled).toHaveLength(1);

    await using screen = await render(<ThreadHistoryMenuButton onBackdrop={false} />, {
      router: "/",
    });
    using _commands = { [Symbol.dispose]: registerNavigationHistoryCommands(screen.router!) };

    await userEvent.keyboard("{Control>}y{/Control}");

    await expect
      .element(screen.getByText("Browser suppression now matches the marker line-by-line."))
      .toBeVisible();
    await expect
      .element(screen.getByText(/You:\s*Add long-press open in new window on iPad\./))
      .toBeVisible();

    const items = document.querySelectorAll<HTMLElement>('[role="menuitem"]');
    expect(items).toHaveLength(2);
    // Strict deduplicated visit order: threadA (visited 13:50) stays ahead of threadB (visited 13:40, working 13:59).
    expect(items[0]?.textContent).toContain("Done");
    expect(items[0]?.textContent).toContain("Unread");
    expect(items[0]?.querySelector('[data-history-agent-tag="antigravity"]')).not.toBeNull();
    expect(items[1]?.textContent).toContain("Working");
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(items[0]);
    });

    await userEvent.keyboard("{ArrowDown}");
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(items[1]);
    });

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => {
      expect(state.navigate).toHaveBeenCalledWith({
        to: "/$environmentId/$threadId",
        params: { environmentId: envId, threadId: threadB },
      });
    });
  });

  it("toggles closed when pressing Mod+Y while open", async () => {
    setup();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(<ThreadHistoryMenuButton onBackdrop={false} />, {
      router: "/",
    });
    using _commands = { [Symbol.dispose]: registerNavigationHistoryCommands(screen.router!) };

    await userEvent.keyboard("{Control>}y{/Control}");
    await expect.element(screen.getByText("Recent threads")).toBeVisible();

    await userEvent.keyboard("{Control>}y{/Control}");
    await vi.waitFor(() => {
      expect(document.querySelector("[data-thread-history-menu]")).toBeNull();
    });
  });

  it("switches cleanly between Command Palette and Thread History from inside an input box", async () => {
    setup();
    useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const paletteKeybindings = compileResolvedKeybindingsConfig([
      { key: "mod+k", command: "commandPalette.toggle", when: "!terminalFocus" },
    ]);

    function Shell() {
      useCommandPaletteMount();
      return (
        <>
          <ThreadHistoryMenuButton onBackdrop={false} />
          <input aria-label="Search input" />
        </>
      );
    }

    await using screen = await render(<Shell />, { router: "/" });
    using commands = new DisposableStack();
    commands.defer(registerNavigationHistoryCommands(screen.router!));
    commands.defer(
      installCommandPaletteCommands(screen.router!, { keybindings: () => paletteKeybindings }),
    );

    const input = screen.getByRole("textbox", { name: "Search input" });
    await userEvent.click(input);
    await expect.element(input).toHaveFocus();

    dispatchCommandPalette({ _tag: "ToggleMode", mode: "command" });
    expect(useCommandPaletteStore.getState().open).toBe(true);

    // Mod+Y from inside the input closes Command Palette and opens Thread History.
    await userEvent.keyboard("{Control>}y{/Control}");
    expect(useCommandPaletteStore.getState().open).toBe(false);
    await expect.element(screen.getByText("Recent threads")).toBeVisible();

    // Mod+K while Thread History is open closes Thread History and opens Command Palette.
    await userEvent.keyboard("{Control>}k{/Control}");
    expect(useCommandPaletteStore.getState().open).toBe(true);
    await vi.waitFor(() => {
      expect(document.querySelector("[data-thread-history-menu]")).toBeNull();
    });
  });

  it("opens only the clicked owner when both sidebar and chat-header History buttons are mounted", async () => {
    setup();
    await using screen = await render(
      <div>
        <ThreadHistoryMenuButton owner="trigger" onBackdrop={false} />
        <ThreadHistoryMenuButton owner="chat-header" align="end" onBackdrop={false} />
      </div>,
      { router: "/" },
    );

    const buttons = screen.getByRole("button", { name: "History" }).elements();
    expect(buttons).toHaveLength(2);
    await userEvent.click(buttons[1]!);

    await vi.waitFor(() => {
      expect(document.querySelectorAll("[data-thread-history-menu]")).toHaveLength(1);
    });
  });

  it("filters history inline with multi-select Done, Unread, Working, and Snoozed chips without closing the menu", async () => {
    setup();
    const threadC = ThreadId.make("thread-c");
    const history: ThreadVisit[] = [
      {
        environmentId: envId,
        threadId: threadA,
        projectId,
        title: "Done unread task",
        visitedAt: Date.parse("2026-12-02T13:50:00.000Z"),
      },
      {
        environmentId: envId,
        threadId: threadC,
        projectId,
        title: "Done read snoozed task",
        visitedAt: Date.parse("2026-12-02T13:45:00.000Z"),
      },
      {
        environmentId: envId,
        threadId: threadB,
        projectId,
        title: "Working task",
        visitedAt: Date.parse("2026-12-02T13:40:00.000Z"),
      },
    ];
    window.localStorage.setItem(THREAD_NAVIGATION_HISTORY_STORAGE_KEY, JSON.stringify(history));
    state.shells = [
      makeShell(threadA, "Done unread task", {
        lastVisitedAt: "2026-12-02T13:50:00.000Z",
      }),
      makeShell(threadC, "Done read snoozed task", {
        lastVisitedAt: "2026-12-02T13:59:00.000Z",
        snoozedAt: "2026-12-02T13:59:00.000Z",
        snoozedUntil: "2099-01-01T00:00:00.000Z",
      }),
      state.shells[1]!,
    ];

    await using screen = await render(<ThreadHistoryMenuButton onBackdrop={false} />, {
      router: "/",
    });

    await userEvent.click(screen.getByRole("button", { name: "History" }));
    await expect
      .element(screen.getByRole("group", { name: "Filter recent threads" }))
      .toBeVisible();

    const menuItems = () =>
      Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).map(
        (el) => el.textContent ?? "",
      );

    expect(menuItems()).toHaveLength(3);

    const doneChip = screen.getByRole("checkbox", { name: /Done/ });
    const unreadChip = screen.getByRole("checkbox", { name: /Unread/ });
    const snoozedChip = screen.getByRole("checkbox", { name: /Snoozed/ });

    // Filter to just Done (2 threads)
    await userEvent.click(doneChip);
    await expect.element(doneChip).toHaveAttribute("aria-checked", "true");
    await vi.waitFor(() => {
      expect(menuItems()).toHaveLength(2);
    });

    // Combine Done + Unread (1 thread)
    await userEvent.click(unreadChip);
    await expect.element(unreadChip).toHaveAttribute("aria-checked", "true");
    await vi.waitFor(() => {
      expect(menuItems()).toHaveLength(1);
      expect(menuItems()[0]).toContain("Done unread task");
    });

    // Add Snoozed -> Done + Unread + Snoozed has 0 matches, shows empty state + Show all
    await userEvent.click(snoozedChip);
    await expect.element(screen.getByText("No threads match these filters")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Show all" }));
    await vi.waitFor(() => {
      expect(menuItems()).toHaveLength(3);
    });
  });

  it("supports keyboard-triggered filters, slash search, card expansion, and width toggle", async () => {
    setup();
    const threadD = ThreadId.make("thread-d");
    const threadE = ThreadId.make("thread-e");
    const history: ThreadVisit[] = [
      {
        environmentId: envId,
        threadId: threadD,
        projectId,
        title: "Fix Antigravity session open",
        visitedAt: Date.parse("2026-12-02T13:50:00.000Z"),
      },
      {
        environmentId: envId,
        threadId: threadE,
        projectId,
        title: "Build iPad multi-window",
        visitedAt: Date.parse("2026-12-02T13:40:00.000Z"),
      },
    ];
    window.localStorage.setItem(THREAD_NAVIGATION_HISTORY_STORAGE_KEY, JSON.stringify(history));
    state.shells = [
      makeShell(threadD, "Fix Antigravity session open", {
        lastVisitedAt: "2026-12-02T13:50:00.000Z",
      }),
      makeShell(threadE, "Build iPad multi-window", {
        branch: "feat/ipad-window",
        latestRun: {
          runId: RunId.make("run-e"),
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
          activeRunId: RunId.make("run-e"),
          activityStartedAt: "2026-12-02T13:59:00.000Z",
          lastError: null,
          lastErrorClass: null,
          lastErrorCode: null,
          usageLimitResetAt: null,
          updatedAt: "2026-12-02T13:59:00.000Z",
        },
      }),
    ];
    state.previews = {
      [threadD]: {
        role: "assistant",
        text: "Browser suppression now matches the marker line-by-line.",
        latestUserText: "Check why Antigravity opens a browser window on install.",
        latestAssistantText: "Browser suppression now matches the marker line-by-line.",
        updatedAt: "2026-12-02T13:58:00.000Z",
      },
      [threadE]: {
        role: "user",
        text: "Add long-press open in new window on iPad.",
        latestUserText: "Add long-press open in new window on iPad.",
        activeActivity: "Running xcodebuild for iPadOS",
        updatedAt: "2026-12-02T13:59:00.000Z",
      },
    };

    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(<ThreadHistoryMenuButton onBackdrop={false} />, {
      router: "/",
    });
    using _commands = { [Symbol.dispose]: registerNavigationHistoryCommands(screen.router!) };

    await userEvent.keyboard("{Control>}y{/Control}");

    await expect.element(page.getByText("Running xcodebuild for iPadOS")).toBeVisible();
    await expect.element(page.getByText("feat/ipad-window")).toBeVisible();

    const popup = () => document.querySelector<HTMLElement>("[data-thread-history-menu]");
    const cards = () => Array.from(document.querySelectorAll<HTMLElement>("[data-expanded]"));

    // Opens full screen by default, filling the viewport; Shift+W toggles windowed/full screen.
    expect(popup()?.hasAttribute("data-fullscreen")).toBe(true);
    await vi.waitFor(() => {
      const fullRect = popup()!.getBoundingClientRect();
      expect(Math.round(fullRect.width)).toBe(window.innerWidth);
      expect(Math.round(fullRect.height)).toBe(window.innerHeight);
    });

    // Expand first card via `e`, expand all via Shift+E, toggle windowed mode via Shift+W
    expect(cards()).toHaveLength(0);
    await userEvent.keyboard("e");
    await vi.waitFor(() => {
      expect(cards()).toHaveLength(1);
    });

    await userEvent.keyboard("{Shift>}E{/Shift}");
    await vi.waitFor(() => {
      expect(cards()).toHaveLength(2);
    });

    await userEvent.keyboard("{Shift>}W{/Shift}");
    await vi.waitFor(() => {
      expect(popup()?.hasAttribute("data-fullscreen")).toBe(false);
      const windowedRect = popup()!.getBoundingClientRect();
      expect(windowedRect.width).toBeLessThan(window.innerWidth);
      expect(windowedRect.height).toBeLessThan(window.innerHeight);
    });

    await userEvent.keyboard("{Shift>}W{/Shift}");
    await vi.waitFor(() => {
      expect(popup()?.hasAttribute("data-fullscreen")).toBe(true);
    });

    // Keyboard filter: `w` filters to Working (1 thread), `a` resets to All (2 threads)
    await userEvent.keyboard("w");
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(1);
      expect(document.querySelector('[role="menuitem"]')?.textContent).toContain(
        "Build iPad multi-window",
      );
    });

    await userEvent.keyboard("a");
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
    });

    // `/` focuses search input, typing filters, Escape clears search without closing, then Enter opens match
    await userEvent.keyboard("/");
    const searchInput = page.getByRole("textbox", { name: "Filter recent threads by text" });
    await expect.element(searchInput).toHaveFocus();
    await userEvent.type(searchInput, "xcodebuild");
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(1);
    });

    // First Escape clears search instead of closing the dialog
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => {
      expect(popup()).not.toBeNull();
      expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
    });

    await userEvent.type(searchInput, "session open");
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(1);
    });
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => {
      expect(state.navigate).toHaveBeenCalledWith({
        to: "/$environmentId/$threadId",
        params: { environmentId: envId, threadId: threadD },
      });
    });
  });

  it("keeps keyboard focus captive in empty filter states without leaking keys to the thread composer and logs diagnostics", async () => {
    setup();
    window.__T3_INTERACTION_TELEMETRY__ = [];
    const composerKeys: string[] = [];

    function ChatWithHistory() {
      useChatShortcuts({
        enabled: true,
        keybindings: [],
        scriptKeybindings: [],
        getShortcutContext: () => ({
          terminalFocus: false,
          terminalOpen: false,
          previewFocus: false,
          previewOpen: false,
          isWeb: true,
          isDesktop: false,
          modelPickerOpen: false,
        }),
        threadFindActive: false,
        composerRef: {
          current: {
            insertTextAtEnd: (key: string) => {
              composerKeys.push(key);
              return true;
            },
          } as Partial<ChatComposerHandle> as ChatComposerHandle,
        },
        branchToolbarRef: { current: null },
        closeThreadFind: () => {},
        commands: {},
        fallback: () => undefined,
      });
      return (
        <>
          <ThreadHistoryMenuButton onBackdrop={false} />
          <textarea aria-label="Background thread composer" />
        </>
      );
    }

    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(<ChatWithHistory />, { router: "/" });
    using _commands = { [Symbol.dispose]: registerNavigationHistoryCommands(screen.router!) };

    await userEvent.keyboard("{Control>}y{/Control}");
    await expect.element(page.getByText("Recent threads")).toBeVisible();

    // Toggle Snoozed (`s`) to trigger an empty window state (0 matches).
    await userEvent.keyboard("s");
    await expect.element(page.getByText("No threads match these filters")).toBeVisible();
    expect(composerKeys).toEqual([]);

    // While in the empty state, pressing `a` must still clear filters inside the modal
    // instead of leaking into the background thread composer.
    await userEvent.keyboard("a");
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
    });
    expect(composerKeys).toEqual([]);

    // Combining Unread (`u`) + Working (`w`) also produces an empty state; clicking Reset must
    // keep keyboard filters working instead of stranding focus on `document.body`.
    await userEvent.keyboard("uw");
    await expect.element(page.getByText("No threads match these filters")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Reset", exact: true }));
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
    });
    await userEvent.keyboard("w");
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(1);
    });
    await userEvent.keyboard("a");
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
    });
    expect(composerKeys).toEqual([]);

    // Even if a non-inert external element outside the dialog takes focus while the modal is open,
    // the dialog recaptures focus and logs an escape-recapture telemetry event.
    const externalInput = document.createElement("textarea");
    externalInput.setAttribute("aria-label", "External stray composer");
    document.body.appendChild(externalInput);
    try {
      externalInput.focus();
      const popup = document.querySelector<HTMLElement>("[data-thread-history-menu]");
      await vi.waitFor(() => {
        expect(popup?.contains(document.activeElement)).toBe(true);
      });
    } finally {
      externalInput.remove();
    }

    const events = window.__T3_INTERACTION_TELEMETRY__ ?? [];
    expect(events.some((event) => event.name === "web.historyDialog.open")).toBe(true);
    expect(events.some((event) => event.name === "web.historyDialog.filter")).toBe(true);
    expect(
      events.some(
        (event) =>
          event.name === "web.composerIntercept.blocked" &&
          event.attributes.reason === "history-menu-open",
      ),
    ).toBe(true);
    expect(
      events.some(
        (event) =>
          event.name === "web.historyDialog.focus" &&
          event.attributes.reason === "escape-recapture",
      ),
    ).toBe(true);
  });

  it("features the current thread as muted/non-selectable, skips it in keyboard navigation, and provides one-tap Mark unread", async () => {
    setup();
    state.routeParams = { environmentId: envId, threadId: threadB };
    state.shells = [
      makeShell(threadA, "Fix Antigravity session open", {
        // Read thread (lastVisitedAt >= completedAt) so Mark unread is enabled.
        lastVisitedAt: "2026-12-02T13:59:00.000Z",
      }),
      state.shells[1]!,
    ];

    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(<ThreadHistoryMenuButton onBackdrop={false} />, {
      router: `/${envId}/${threadB}`,
    });
    using _commands = { [Symbol.dispose]: registerNavigationHistoryCommands(screen.router!) };

    await userEvent.keyboard("{Control>}y{/Control}");
    await expect.element(page.getByText("Recent threads")).toBeVisible();

    const items = document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    expect(items).toHaveLength(2);
    expect(items[0]?.getAttribute("aria-disabled")).toBe("true");
    expect(items[0]?.disabled).toBe(true);
    expect(items[0]?.textContent).toContain("Current");
    expect(items[0]?.textContent).toContain("Build iPad multi-window");
    expect(items[1]?.textContent).toContain("Fix Antigravity session open");

    // Initial focus skips the current thread and lands on the first selectable thread.
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(items[1]);
    });

    // ArrowUp does not move focus onto the non-selectable current thread.
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(items[1]);

    // Clicking the one-tap Mark unread button marks the read thread unread without navigating.
    const markUnreadButton = page.getByRole("button", { name: "Mark unread" });
    await expect.element(markUnreadButton).toBeVisible();
    await userEvent.click(markUnreadButton);
    expect(state.navigate).not.toHaveBeenCalled();
  });

  it("highlights All projects when active and renders lower-left agent tags for all worked agents", async () => {
    setup();
    const projectB = ProjectId.make("proj-2");
    state.projects = [
      { environmentId: envId, id: projectId, title: "t3code" },
      { environmentId: envId, id: projectB, title: "Scribe" },
    ];
    const history: ThreadVisit[] = [
      {
        environmentId: envId,
        threadId: threadA,
        projectId,
        title: "Multi-agent thread",
        visitedAt: Date.parse("2026-12-02T13:50:00.000Z"),
      },
      {
        environmentId: envId,
        threadId: threadB,
        projectId: projectB,
        title: "Scribe follow-up",
        visitedAt: Date.parse("2026-12-02T13:40:00.000Z"),
      },
    ];
    window.localStorage.setItem(THREAD_NAVIGATION_HISTORY_STORAGE_KEY, JSON.stringify(history));
    state.shells = [
      makeShell(threadA, "Multi-agent thread", {
        providerInstanceHistory: [
          ProviderInstanceId.make("claudeAgent"),
          ProviderInstanceId.make("antigravity"),
        ],
      }),
      makeShell(threadB, "Scribe follow-up", {
        projectId: projectB,
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        },
      }),
    ];

    await using screen = await render(<ThreadHistoryMenuButton onBackdrop={false} />, {
      router: "/",
    });

    await userEvent.click(screen.getByRole("button", { name: "History" }));

    const allProjectsBtn = page.getByRole("button", { name: "All projects" });
    await expect.element(allProjectsBtn).toBeVisible();
    await expect.element(allProjectsBtn).toHaveAttribute("aria-pressed", "true");
    expect(allProjectsBtn.element().className).toContain("bg-primary");
    expect(allProjectsBtn.element().className).toContain("text-primary-foreground");

    const items = document.querySelectorAll<HTMLElement>('[role="menuitem"]');
    expect(items).toHaveLength(2);
    expect(
      Array.from(items[0]!.querySelectorAll<HTMLElement>("[data-history-agent-tag]")).map((el) =>
        el.getAttribute("data-history-agent-tag"),
      ),
    ).toEqual(["claudeAgent", "antigravity"]);
    expect(
      Array.from(items[1]!.querySelectorAll<HTMLElement>("[data-history-agent-tag]")).map((el) =>
        el.getAttribute("data-history-agent-tag"),
      ),
    ).toEqual(["codex"]);

    // Agent names are searchable in History too.
    const searchInput = page.getByRole("textbox", { name: "Filter recent threads by text" });
    await userEvent.type(searchInput, "Codex");
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(1);
      expect(document.querySelector('[role="menuitem"]')?.textContent).toContain(
        "Scribe follow-up",
      );
    });
  });

  it("lets users sort recent threads by My last message and Created", async () => {
    setup();
    const threadC = ThreadId.make("thread-c");
    const history: ThreadVisit[] = [
      {
        environmentId: envId,
        threadId: threadA,
        projectId,
        title: "Visited most recently",
        visitedAt: Date.parse("2026-12-02T13:55:00.000Z"),
      },
      {
        environmentId: envId,
        threadId: threadB,
        projectId,
        title: "Messaged most recently",
        visitedAt: Date.parse("2026-12-02T13:40:00.000Z"),
      },
      {
        environmentId: envId,
        threadId: threadC,
        projectId,
        title: "Created most recently",
        visitedAt: Date.parse("2026-12-02T13:30:00.000Z"),
      },
    ];
    window.localStorage.setItem(THREAD_NAVIGATION_HISTORY_STORAGE_KEY, JSON.stringify(history));
    state.shells = [
      makeShell(threadA, "Visited most recently", {
        createdAt: "2026-12-01T10:00:00.000Z",
        latestUserAuthoredMessageAt: "2026-12-02T11:00:00.000Z",
      }),
      makeShell(threadB, "Messaged most recently", {
        createdAt: "2026-12-02T09:00:00.000Z",
        latestUserAuthoredMessageAt: "2026-12-02T13:50:00.000Z",
      }),
      makeShell(threadC, "Created most recently", {
        createdAt: "2026-12-02T13:45:00.000Z",
        latestUserAuthoredMessageAt: null,
      }),
    ];

    await using screen = await render(<ThreadHistoryMenuButton onBackdrop={false} />, {
      router: "/",
    });

    await userEvent.click(screen.getByRole("button", { name: "History" }));

    const titles = () =>
      Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).map(
        (el) => el.textContent ?? "",
      );

    expect(titles()[0]).toContain("Visited most recently");

    await userEvent.click(page.getByRole("button", { name: "Sort recent threads" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: /My last message/ }));
    await vi.waitFor(() => {
      expect(titles()[0]).toContain("Messaged most recently");
      expect(titles()[1]).toContain("Visited most recently");
      expect(titles()[2]).toContain("Created most recently");
    });

    await userEvent.click(page.getByRole("button", { name: "Sort recent threads" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: /Created/ }));
    await vi.waitFor(() => {
      expect(titles()[0]).toContain("Created most recently");
      expect(titles()[1]).toContain("Messaged most recently");
      expect(titles()[2]).toContain("Visited most recently");
    });
  });
});
