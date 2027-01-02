import type { CaptainPreviewLine } from "@t3tools/client-runtime/state/captain";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type Children = { children?: ReactNode };

vi.mock("react-native", () => ({
  View: ({ children }: Children) => <div>{children}</div>,
  Pressable: (props: Children & { onPress?: () => void }) => (
    <button onClick={props.onPress}>{props.children}</button>
  ),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: Children & { numberOfLines?: number }) => (
    <span data-lines={props.numberOfLines}>{props.children}</span>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name }: { name: string }) => <i>{name}</i>,
}));

import { CaptainRowThreads } from "./CaptainRowThreads";

const line = (title: string, state: CaptainPreviewLine["state"]): CaptainPreviewLine => ({
  environmentId: EnvironmentId.make("local"),
  threadId: ThreadId.make(title),
  title,
  state,
  requestKind: state === "needs-you" ? "approval" : null,
});

it("opens the thread that needs you, and the whole list from any other line", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const onOpen = vi.fn();
  const onShowAll = vi.fn();
  const onToggle = vi.fn();
  const render = (folded: boolean) =>
    act(() =>
      root.render(
        <CaptainRowThreads
          status="Fixes pushed, waiting on CI"
          working={2}
          preview={{
            lines: [line("Deploy", "needs-you"), line("Docs", "working"), line("Tests", "working")],
            more: 2,
            total: 7,
          }}
          folded={folded}
          tone={{ text: "", icon: "", time: "" }}
          selected={false}
          interactive
          onToggle={onToggle}
          onShowAll={onShowAll}
          onOpen={onOpen}
        />,
      ),
    );
  const buttons = () => [...container.querySelectorAll("button")];

  render(false);
  expect(container.querySelector("span")?.dataset.lines).toBe("2");
  expect(buttons().map((button) => button.textContent)).toEqual([
    "7 threads",
    "chevron.down",
    "DeployNeeds approval",
    "DocsWorkingTestsWorking+2 more",
  ]);
  act(() => buttons()[2]!.click());
  expect(onOpen).toHaveBeenCalledWith({ environmentId: "local", threadId: "Deploy" });
  act(() => buttons()[3]!.click());
  act(() => buttons()[0]!.click());
  expect(onShowAll).toHaveBeenCalledTimes(2);
  act(() => buttons()[1]!.click());
  expect(onToggle).toHaveBeenCalledOnce();

  render(true);
  expect(buttons().map((button) => button.textContent)).toEqual(["7 threads", "chevron.right"]);
});
