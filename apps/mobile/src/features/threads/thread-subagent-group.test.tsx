import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type Children = { children?: ReactNode };

vi.mock("react-native", () => ({
  View: ({ children }: Children) => <div>{children}</div>,
  Pressable: (props: Children & { accessibilityRole?: string; onPress?: () => void }) => (
    <div data-role={props.accessibilityRole} onClick={props.onPress}>
      {props.children}
    </div>
  ),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => undefined }));
vi.mock("@react-navigation/native", () => ({
  StackActions: { push: () => ({}) },
  useNavigation: () => ({ dispatch: () => {} }),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("../../state/threads", () => ({ environmentThreadDetails: { threadAtom: () => ({}) } }));
vi.mock("../../state/linkedThread", () => ({
  useLinkedThreadReach: () => ({ ownConnection: null, isLinked: () => false }),
}));
vi.mock("./SubagentRow", () => ({
  SubagentProviderMark: () => null,
  useSubagentProvider: () => null,
}));
vi.mock("./SubagentStatusDot", () => ({
  SubagentStatusDot: () => null,
}));
vi.mock("./use-visible-second-clock", () => ({ useVisibleElapsedClock: () => 0 }));
vi.mock("./work-log-layout", () => ({
  WorkLogBlock: ({ children }: Children) => <section>{children}</section>,
  WorkLogIconSlot: ({ children }: Children) => <span>{children}</span>,
  WorkLogPressable: (props: Children & { accessibilityRole?: string; onPress?: () => void }) => (
    <div data-role={props.accessibilityRole} onClick={props.onPress}>
      {props.children}
    </div>
  ),
}));
vi.mock("./thread-inspector-navigation", () => ({ useOpenThreadInspector: () => () => false }));
vi.mock("./useOpenLinkedThread", () => ({ useOpenLinkedThreadRead: () => () => {} }));

import { ThreadSubagentGroup } from "./thread-subagent-group";

const agentActivity = (id: string, title: string) =>
  ({
    id,
    projectedItem: {
      item: {
        type: "subagent",
        id,
        threadId: "thread-1",
        subagentId: id,
        title,
        status: "completed",
        startedAt: null,
        completedAt: null,
      },
    },
  }) as unknown as Extract<ThreadFeedEntry, { type: "activity-group" }>["activities"][number];

it("renders subagent rows directly and toggles expansion when a toggle is present", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const onToggle = vi.fn();
  const entry = {
    type: "activity-group",
    id: "group-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    runId: null,
    activities: [
      agentActivity("agent-1", "Review the diff"),
      agentActivity("agent-2", "Run the tests"),
    ],
    agentToggle: {
      groupId: "group-1",
      count: 2,
      expanded: false,
      summary: "2 more agents",
    },
  } as unknown as Extract<ThreadFeedEntry, { type: "activity-group" }>;

  act(() =>
    root.render(
      <ThreadSubagentGroup
        entry={entry}
        environmentId={"env-1" as EnvironmentId}
        onToggle={onToggle}
      />,
    ),
  );
  expect(container.textContent).toContain("Review the diff");
  expect(container.textContent).toContain("Run the tests");
  act(() => container.querySelector<HTMLElement>('[data-role="button"]')!.click());
  expect(onToggle).toHaveBeenCalledWith("group-1", "group-1");
});
