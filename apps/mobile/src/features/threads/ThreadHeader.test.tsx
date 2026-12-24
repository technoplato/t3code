import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

import type { AppBarProps } from "../../components/ui/AppBar.types";

const captured = vi.hoisted(() => ({
  appBarProps: null as AppBarProps | null,
  historyActionThreads: [] as Array<ScopedThreadRef | null>,
  historyMenuThreads: [] as Array<ScopedThreadRef | null>,
}));

vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    navigate: vi.fn(),
  }),
}));
vi.mock("../../components/ui/AppBar", () => ({
  AppBar: (props: AppBarProps) => {
    captured.appBarProps = props;
    return null;
  },
}));
vi.mock("../layout/AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({
    toggleAuxiliaryPane: vi.fn(),
    startNewTask: vi.fn(),
  }),
  useWorkspacePaneState: () => ({
    panes: { auxiliaryPaneVisible: false },
  }),
}));
vi.mock("../layout/workspace/useAndroidWorkspaceNavigation", () => ({
  useWorkspaceBackNavigation: () => vi.fn(),
}));
vi.mock("./ThreadGitControls", () => ({
  useThreadGitMenuDefinition: () => ({
    identifier: "thread-git",
    title: "Git controls",
    icon: "point.topleft.down.curvedto.point.bottomright.up",
    separateBackground: false,
    items: [],
  }),
  threadTerminalMenu: () => ({
    identifier: "thread-terminal",
    title: "Terminal",
    icon: "terminal",
    separateBackground: false,
    items: [],
  }),
}));
vi.mock("./useThreadHistoryMenu", () => ({
  useThreadHistoryAction: (currentThread: ScopedThreadRef | null = null) => {
    captured.historyActionThreads.push(currentThread);
    return {
      identifier: "thread-history",
      accessibilityLabel: "History",
      icon: "clock.arrow.circlepath" as const,
      visibilityPriority: "high" as const,
      separateBackground: false,
      onPress: vi.fn(),
    };
  },
  useThreadHistoryMenu: (currentThread: ScopedThreadRef | null = null) => {
    captured.historyMenuThreads.push(currentThread);
    return {
      title: "History",
      icon: "clock.arrow.circlepath" as const,
      items: [],
    };
  },
}));

import { ThreadHeader } from "./ThreadHeader";

let root: ReturnType<typeof createRoot> | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  captured.appBarProps = null;
  captured.historyActionThreads = [];
  captured.historyMenuThreads = [];
  vi.unstubAllGlobals();
});

function baseGitControls(overrides?: Partial<Parameters<typeof ThreadHeader>[0]["gitControls"]>) {
  return {
    environmentId: "env-1",
    threadId: "thread-42",
    currentBranch: "main",
    gitStatus: null,
    gitOperationLabel: null,
    canOpenTerminal: true,
    canOperateTerminal: true,
    canOpenFiles: true,
    projectScripts: [],
    terminalSessions: [],
    onOpenTerminal: vi.fn(),
    onOpenNewTerminal: vi.fn(),
    onRunProjectScript: vi.fn(async () => {}),
    onPull: vi.fn(async () => {}),
    onRunAction: vi.fn(async () => null),
    ...overrides,
  };
}

it("passes currentThread for live threads when hasThread is omitted and omits it for drafts", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));

  act(() =>
    root!.render(
      <ThreadHeader
        title="Long live thread title"
        subtitle="t3code"
        gitControls={baseGitControls()}
        hasThreadCwd
        inspectorMode={null}
        onOpenFilesInspector={vi.fn()}
      />,
    ),
  );

  expect(captured.historyActionThreads.at(-1)).toEqual({
    environmentId: EnvironmentId.make("env-1"),
    threadId: ThreadId.make("thread-42"),
  });
  expect(captured.historyMenuThreads.at(-1)).toEqual({
    environmentId: EnvironmentId.make("env-1"),
    threadId: ThreadId.make("thread-42"),
  });
  expect(captured.appBarProps?.actions?.map((action) => action.identifier)).toEqual([
    "thread-history",
    "thread-artifacts",
    "thread-files",
  ]);
  expect(captured.appBarProps?.menus?.map((menu) => menu.identifier)).toEqual([
    "thread-git",
    "thread-terminal",
  ]);

  act(() =>
    root!.render(
      <ThreadHeader
        draft
        title="New thread"
        subtitle=""
        gitControls={baseGitControls({ hasThread: false })}
        hasThreadCwd={false}
        inspectorMode={null}
        onOpenFilesInspector={vi.fn()}
      />,
    ),
  );

  expect(captured.historyActionThreads.at(-1)).toBeNull();
  expect(captured.historyMenuThreads.at(-1)).toBeNull();
});
