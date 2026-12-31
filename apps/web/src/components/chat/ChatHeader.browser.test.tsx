import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import appCss from "~/index.css?inline";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  closeThreadArtifactsDialog,
  threadArtifactsDialogAtom,
} from "./threadArtifactsDialogState";
import { threadShareDialogAtom } from "./threadShareDialogState";
import {
  isThreadHistoryMenuOpen,
  resetThreadHistoryMenuStateForTests,
} from "../sidebar/threadHistoryMenuStore";

const persisted = vi.hoisted(() => ({ title: "" }));
const openMenu = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({ input }: { input: { title: string } }) => {
      persisted.title = input.title;
      return { _tag: "Success" };
    }) as never,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: ({ threadRef }) => ({
    openMenu: () => openMenu(threadRef?.threadId),
    closeMenu: () => {},
    readMenu: () => null,
  }),
}));

import { fakeTimers, render, stubGlobal } from "../../../test/render";
import { ChatHeader, type ChatHeaderPanelControls } from "./ChatHeader";
import { PanelLayoutControls, WorkspaceTitlebarControls } from "./PanelLayoutControls";

const SAMPLE_PROJECT: EnvironmentProject = {
  environmentId: EnvironmentId.make("environment"),
  id: ProjectId.make("project-mobile"),
  title: "mobile",
  workspaceRoot: "/tmp/mobile",
  isScratch: false,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as unknown as EnvironmentProject;

function mountAppStyles(): Disposable {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return {
    [Symbol.dispose]: () => style.remove(),
  };
}

function header(title: string) {
  return (
    <>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
        originTitle={null}
        originDescription={null}
        onOpenOrigin={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />
      <div tabIndex={0}>Outside rename</div>
    </>
  );
}

function ResponsiveHeaderHarness(props: {
  readonly title: string;
  readonly isServerThread?: boolean;
  readonly headerPaddingLeftPx?: number;
  readonly headerPaddingRightPx?: number;
  readonly containerWidthPx?: number;
  readonly inlineRightPanelOwnsTitleBar?: boolean;
  readonly panelControls: ChatHeaderPanelControls;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const showFixedPanelControls = !collapsed && !props.inlineRightPanelOwnsTitleBar;
  return (
    <div
      style={{
        width: props.containerWidthPx ? `${props.containerWidthPx}px` : "100%",
        position: "relative",
      }}
    >
      <header
        data-chat-header
        className="drag-region relative flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] w-full items-center bg-background"
        style={{
          paddingLeft: `${props.headerPaddingLeftPx ?? 12}px`,
          paddingRight: `${props.headerPaddingRightPx ?? 12}px`,
        }}
      >
        {showFixedPanelControls ? (
          <WorkspaceTitlebarControls
            showMaximizeControl={false}
            rightPanelOpen={props.panelControls.rightPanelOpen}
            animationsActive={false}
            maximized={false}
            onToggleMaximized={() => {}}
            maximizeShortcutLabel={null}
          >
            <PanelLayoutControls
              terminalAvailable={props.panelControls.terminalAvailable}
              terminalOpen={props.panelControls.terminalOpen}
              terminalShortcutLabel={props.panelControls.terminalShortcutLabel}
              threadPanelOpen={props.panelControls.threadPanelOpen}
              threadPanelPresentation="inline"
              threadPanelShortcutLabel={props.panelControls.threadPanelShortcutLabel}
              rightPanelAvailable={props.panelControls.rightPanelAvailable}
              rightPanelOpen={props.panelControls.rightPanelOpen}
              rightPanelShortcutLabel={props.panelControls.rightPanelShortcutLabel}
              onToggleTerminal={props.panelControls.onToggleTerminal}
              onToggleThreadPanel={props.panelControls.onToggleThreadPanel}
              onToggleRightPanel={props.panelControls.onToggleRightPanel}
            />
          </WorkspaceTitlebarControls>
        ) : null}
        <ChatHeader
          activeThreadEnvironmentId={EnvironmentId.make("environment")}
          activeThreadId={ThreadId.make("thread")}
          activeThreadTitle={props.title}
          isServerThread={props.isServerThread ?? true}
          activeProject={SAMPLE_PROJECT}
          originTitle={null}
          originDescription={null}
          onOpenOrigin={() => {}}
          rightPanelOpen={props.inlineRightPanelOwnsTitleBar ?? false}
          panelControls={props.panelControls}
          onCollapsePanelControlsChange={setCollapsed}
          onNewThreadInProject={() => {}}
        />
      </header>
    </div>
  );
}

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    await page.viewport(900, 700);
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    openMenu.mockClear();
    const outside = screen.getByText("Outside rename");
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await outside.click();

    await expect.element(input).not.toBeInTheDocument();
    await expect
      .element(
        finish === "Enter"
          ? screen.getByRole("button", { name: "Thread actions for Fix login redirect" })
          : outside,
      )
      .toHaveFocus();
    expect(openMenu).not.toHaveBeenCalled();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Thread actions for Another concurrent title" }))
      .toHaveFocus();
    expect(persisted.title).toBe("My edited title");
  },
);

it("opens the thread menu on a desktop title click without waiting", async () => {
  await page.viewport(900, 700);
  openMenu.mockClear();
  using _bridge = stubGlobal("desktopBridge", {});
  await using screen = await render(header("New thread"));
  await screen.getByRole("button", { name: "Thread actions for New thread" }).click();
  expect(openMenu).toHaveBeenCalledOnce();
});

it("opens the thread menu on a title long-click without reopening on release", async () => {
  await page.viewport(900, 700);
  openMenu.mockClear();
  await using screen = await render(header("New thread"));
  using _timers = fakeTimers();

  const button = screen.getByRole("button", { name: "Thread actions for New thread" }).element();
  button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
  expect(openMenu).not.toHaveBeenCalled();

  vi.advanceTimersByTime(400);
  expect(openMenu).toHaveBeenCalledOnce();

  button.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
  button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  expect(openMenu).toHaveBeenCalledOnce();
});

it("keeps the Escape that cancels a rename from also reaching window shortcuts", async () => {
  await page.viewport(900, 700);
  persisted.title = "New thread";
  await using screen = await render(header(persisted.title));
  await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
  const input = screen.getByRole("textbox", { name: "Thread title" });
  await input.fill("Unsaved title");

  // The thread find bar closes from a window keydown listener that skips handled events.
  const windowEscapes: boolean[] = [];
  const recordEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") windowEscapes.push(event.defaultPrevented);
  };
  window.addEventListener("keydown", recordEscape);
  using _listener = {
    [Symbol.dispose]: () => {
      window.removeEventListener("keydown", recordEscape);
    },
  };
  await userEvent.keyboard("{Escape}");

  await expect.element(input).not.toBeInTheDocument();
  expect(persisted.title).toBe("New thread");
  expect(windowEscapes).not.toContain(false);
});

it("does not open the current thread's menu when the parent is right-clicked", async () => {
  await page.viewport(900, 700);
  openMenu.mockClear();
  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={EnvironmentId.make("environment")}
      activeThreadId={ThreadId.make("thread")}
      activeThreadTitle="Child thread"
      isServerThread
      activeProject={null}
      originTitle="Parent thread"
      originDescription="Open parent thread: Parent thread"
      onOpenOrigin={() => {}}
      originThreadEnvironmentId={EnvironmentId.make("environment")}
      originThreadId={ThreadId.make("parent")}
      rightPanelOpen={false}
    />,
  );
  await screen
    .getByRole("button", { name: "Open parent thread: Parent thread" })
    .click({ button: "right" });
  expect(openMenu).not.toHaveBeenCalledWith("thread");
  expect(openMenu).toHaveBeenLastCalledWith("parent");

  await screen
    .getByRole("button", { name: "Thread actions for Child thread" })
    .click({ button: "right" });
  expect(openMenu).toHaveBeenLastCalledWith("thread");
});

it("keeps captain/thread titles wide and readable at 320px, 400px macOS inset, 520px, 360px split, and 900px without collisions", async () => {
  using _styles = mountAppStyles();
  resetThreadHistoryMenuStateForTests();
  closeThreadArtifactsDialog();
  appAtomRegistry.set(threadShareDialogAtom, null);

  const onToggleThreadPanel = vi.fn();
  const onToggleTerminal = vi.fn();
  const onToggleRightPanel = vi.fn();
  const basePanelControls: ChatHeaderPanelControls = {
    terminalAvailable: true,
    terminalOpen: false,
    terminalShortcutLabel: "⌘J",
    threadPanelOpen: true,
    threadPanelShortcutLabel: "⌘.",
    rightPanelAvailable: true,
    rightPanelOpen: false,
    rightPanelShortcutLabel: "⌘B",
    onToggleTerminal,
    onToggleThreadPanel,
    onToggleRightPanel,
  };

  // 1. 400x700 macOS Electron with collapsed sidebar (134px left traffic-light + sidebar inset)
  {
    await page.viewport(400, 700);
    await using macScreen = await render(
      <ResponsiveHeaderHarness
        title="captain tandem advertising"
        headerPaddingLeftPx={134}
        headerPaddingRightPx={12}
        panelControls={basePanelControls}
      />,
    );
    const macHeaderRoot = macScreen.container.querySelector<HTMLElement>("[data-chat-header-tier]");
    await expect.element(macHeaderRoot!).toHaveAttribute("data-chat-header-tier", "narrow");
    const macTitleButton = macScreen
      .getByRole("button", { name: "Thread actions for captain tandem advertising" })
      .element();
    const macOverflow = macScreen.getByRole("button", { name: "More actions" }).element();
    const macTitleRect = macTitleButton.getBoundingClientRect();
    const macOverflowRect = macOverflow.getBoundingClientRect();
    expect(macTitleRect.left).toBeGreaterThanOrEqual(134);
    expect(macTitleRect.width).toBeGreaterThanOrEqual(150);
    expect(macTitleRect.right).toBeLessThanOrEqual(macOverflowRect.left);
    // Active dot shown because threadPanelOpen is true while collapsed.
    expect(
      macScreen.container.querySelector("[data-chat-header-overflow-indicator]"),
    ).not.toBeNull();
    // Fixed panel toggles hidden at narrow width.
    expect(macScreen.container.querySelector("[data-workspace-titlebar-controls]")).toBeNull();

    // Clicking More actions reveals and invokes all 6 collapsed controls.
    await macScreen.getByRole("button", { name: "More actions" }).click();
    await expect.element(page.getByRole("menuitem", { name: /History/ })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Artifacts & Media" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Share link" })).toBeVisible();
    await expect
      .element(page.getByRole("menuitemcheckbox", { name: /Thread details/ }))
      .toBeVisible();
    await expect.element(page.getByRole("menuitemcheckbox", { name: /Terminal/ })).toBeVisible();
    await expect.element(page.getByRole("menuitemcheckbox", { name: /Right panel/ })).toBeVisible();

    await page.getByRole("menuitemcheckbox", { name: /Thread details/ }).click();
    expect(onToggleThreadPanel).toHaveBeenCalledTimes(1);
    // Unchecking an already-open panel restores keyboard focus to the More actions trigger.
    await expect.element(macScreen.getByRole("button", { name: "More actions" })).toHaveFocus();

    await macScreen.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitemcheckbox", { name: /Terminal/ }).click();
    expect(onToggleTerminal).toHaveBeenCalledTimes(1);

    await macScreen.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitemcheckbox", { name: /Right panel/ }).click();
    expect(onToggleRightPanel).toHaveBeenCalledTimes(1);

    await macScreen.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Artifacts & Media" }).click();
    expect(appAtomRegistry.get(threadArtifactsDialogAtom)?.threadRef.threadId).toBe(
      ThreadId.make("thread"),
    );
    closeThreadArtifactsDialog();

    await macScreen.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Share link" }).click();
    expect(appAtomRegistry.get(threadShareDialogAtom)?.threadRef.threadId).toBe(
      ThreadId.make("thread"),
    );
    appAtomRegistry.set(threadShareDialogAtom, null);

    await macScreen.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: /History/ }).click();
    expect(isThreadHistoryMenuOpen()).toBe(true);
    resetThreadHistoryMenuStateForTests();
  }

  // 2. 320x700 narrow web viewport (56px left sidebar toggle inset)
  {
    await page.viewport(320, 700);
    await using narrowWebScreen = await render(
      <ResponsiveHeaderHarness
        title="captain tandem advertising launch planning"
        headerPaddingLeftPx={56}
        headerPaddingRightPx={12}
        panelControls={basePanelControls}
      />,
    );
    await expect
      .element(narrowWebScreen.container.querySelector<HTMLElement>("[data-chat-header-tier]")!)
      .toHaveAttribute("data-chat-header-tier", "narrow");
    const web320TitleButton = narrowWebScreen
      .getByRole("button", {
        name: "Thread actions for captain tandem advertising launch planning",
      })
      .element();
    const web320TitleRect = web320TitleButton.getBoundingClientRect();
    const web320OverflowRect = narrowWebScreen
      .getByRole("button", { name: "More actions" })
      .element()
      .getBoundingClientRect();
    expect(web320TitleRect.left).toBeGreaterThanOrEqual(56);
    expect(web320TitleRect.width).toBeGreaterThanOrEqual(160);
    expect(web320TitleRect.right).toBeLessThanOrEqual(web320OverflowRect.left);
  }

  // 3. 520x700 compact web viewport (56px left inset -> 452px inner => compact tier)
  {
    await page.viewport(520, 700);
    await using compactScreen = await render(
      <ResponsiveHeaderHarness
        title="captain tandem advertising launch planning"
        headerPaddingLeftPx={56}
        headerPaddingRightPx={12}
        panelControls={basePanelControls}
      />,
    );
    await expect
      .element(compactScreen.container.querySelector<HTMLElement>("[data-chat-header-tier]")!)
      .toHaveAttribute("data-chat-header-tier", "compact");
    const compactTitleRect = compactScreen
      .getByRole("button", {
        name: "Thread actions for captain tandem advertising launch planning",
      })
      .element()
      .getBoundingClientRect();
    const compactOverflowRect = compactScreen
      .getByRole("button", { name: "More actions" })
      .element()
      .getBoundingClientRect();
    const compactThreadDetailsRect = compactScreen
      .getByRole("button", { name: "Toggle thread details panel" })
      .element()
      .getBoundingClientRect();
    expect(compactTitleRect.width).toBeGreaterThanOrEqual(180);
    expect(compactTitleRect.right).toBeLessThanOrEqual(compactOverflowRect.left);
    expect(compactOverflowRect.right).toBeLessThanOrEqual(compactThreadDetailsRect.left);
  }

  // 3b. 520x700 compact draft thread: renders History directly instead of wrapping a lone item in More actions
  {
    await page.viewport(520, 700);
    await using draftCompactScreen = await render(
      <ResponsiveHeaderHarness
        title="New thread"
        isServerThread={false}
        headerPaddingLeftPx={56}
        headerPaddingRightPx={12}
        panelControls={basePanelControls}
      />,
    );
    await expect
      .element(draftCompactScreen.container.querySelector<HTMLElement>("[data-chat-header-tier]")!)
      .toHaveAttribute("data-chat-header-tier", "compact");
    expect(draftCompactScreen.container.querySelector("[data-chat-header-overflow]")).toBeNull();
    await expect.element(draftCompactScreen.getByRole("button", { name: /History/ })).toBeVisible();
  }

  // 4. 360px split-pane chat column inside a wide 1024x700 viewport (proves container width, not window.innerWidth)
  {
    await page.viewport(1024, 700);
    await using splitScreen = await render(
      <ResponsiveHeaderHarness
        title="captain tandem advertising launch planning"
        containerWidthPx={360}
        headerPaddingLeftPx={20}
        headerPaddingRightPx={20}
        inlineRightPanelOwnsTitleBar
        panelControls={{
          ...basePanelControls,
          showTerminalControl: false,
          showRightPanelControl: false,
        }}
      />,
    );
    await expect
      .element(splitScreen.container.querySelector<HTMLElement>("[data-chat-header-tier]")!)
      .toHaveAttribute("data-chat-header-tier", "narrow");
    const splitTitleRect = splitScreen
      .getByRole("button", {
        name: "Thread actions for captain tandem advertising launch planning",
      })
      .element()
      .getBoundingClientRect();
    const splitOverflowRect = splitScreen
      .getByRole("button", { name: "More actions" })
      .element()
      .getBoundingClientRect();
    expect(splitTitleRect.width).toBeGreaterThanOrEqual(180);
    expect(splitTitleRect.right).toBeLessThanOrEqual(splitOverflowRect.left);
  }

  // 5. 900x700 wide desktop viewport: full inline breadcrumb + direct toolbar buttons + zero Share/Thread details collision
  {
    await page.viewport(900, 700);
    await using wideScreen = await render(
      <ResponsiveHeaderHarness
        title="captain tandem advertising launch planning"
        headerPaddingLeftPx={134}
        headerPaddingRightPx={20}
        panelControls={basePanelControls}
      />,
    );
    await expect
      .element(wideScreen.container.querySelector<HTMLElement>("[data-chat-header-tier]")!)
      .toHaveAttribute("data-chat-header-tier", "wide");
    expect(wideScreen.container.querySelector("[data-chat-header-overflow]")).toBeNull();
    const wideShareRect = wideScreen
      .getByRole("button", { name: "Share link" })
      .element()
      .getBoundingClientRect();
    const wideDetailsRect = wideScreen
      .getByRole("button", { name: "Toggle thread details panel" })
      .element()
      .getBoundingClientRect();
    const wideTitleRect = wideScreen
      .getByRole("button", {
        name: "Thread actions for captain tandem advertising launch planning",
      })
      .element()
      .getBoundingClientRect();
    expect(wideTitleRect.width).toBeGreaterThanOrEqual(200);
    expect(wideShareRect.right).toBeLessThanOrEqual(wideDetailsRect.left);
  }
});
