import * as NodeModule from "node:module";
import { describe, expect, it } from "vite-plus/test";
import {
  resolveIosHistoryThreadAction,
  selectWorkspaceDetail,
  setNativelyPoppingWorkspaceRoute,
  workspaceDetailLinkAction,
  workspaceDetailRouter,
  type WorkspaceDetail,
} from "./workspace-detail-selection";

const require = NodeModule.createRequire(import.meta.url);
const requireFromNative = NodeModule.createRequire(
  require.resolve("@react-navigation/native/package.json"),
);
const requireFromCore = NodeModule.createRequire(
  requireFromNative.resolve("@react-navigation/core/package.json"),
);
const { StackActions, StackRouter } = requireFromCore("@react-navigation/routers") as {
  readonly StackActions: typeof import("@react-navigation/native").StackActions;
  readonly StackRouter: typeof import("@react-navigation/native").StackRouter;
};

const base = StackRouter({});
const router = { ...base, ...workspaceDetailRouter(base) };
const options = {
  routeNames: [
    "Home",
    "Thread",
    "ThreadHistory",
    "ThreadFiles",
    "PullRequest",
    "PullRequestReviewers",
    "Settings",
    "SettingsAppearance",
    "GitOverview",
  ],
  routeParamList: {},
  routeGetIdList: {},
};
type State = ReturnType<typeof base.getInitialState>;
type RouterAction = Parameters<typeof base.getStateForAction>[1];

const threadA = { name: "Thread", params: { environmentId: "env", threadId: "a" } } as const;
const threadB = { name: "Thread", params: { environmentId: "env", threadId: "b" } } as const;
const threadC = { name: "Thread", params: { environmentId: "env", threadId: "c" } } as const;
const pullRequest = {
  name: "PullRequest",
  params: { environmentId: "env", projectId: "p", repository: "o/r", number: 1, host: "h" },
} as const;

function apply(state: State, action: Parameters<typeof base.getStateForAction>[1]) {
  const next = router.getStateForAction(state, action, options);
  if (!next) throw new Error(`Router rejected ${action.type}`);
  // React Navigation rehydrates every state a router returns, as a stale RESET needs.
  return base.getRehydratedState(next as State, options);
}

function select(
  state: State,
  detail: WorkspaceDetail,
  sheet?: Parameters<typeof selectWorkspaceDetail>[1],
) {
  return apply(state, selectWorkspaceDetail(detail, sheet) as unknown as RouterAction);
}

function push(state: State, name: string, params?: object) {
  return apply(state, StackActions.push(name, params));
}

const home = () => base.getInitialState(options);
const page = (state: State) => ({
  names: state.routes.map((route) => route.name),
  index: state.index,
});

describe("selectWorkspaceDetail", () => {
  it("swaps the open thread in place instead of pushing another", () => {
    const first = select(home(), threadA);
    const second = select(first, threadB);
    expect(page(second)).toEqual({ names: ["Home", "Thread"], index: 1 });
    expect(second.routes[1]?.key).toBe(first.routes[1]?.key);
    expect(second.routes[1]?.params).toEqual(threadB.params);
  });

  it("stacks iOS History hops for swipe-back and pops existing threads without duplicates", () => {
    const first = select(home(), threadA);
    const historyFromA = push(first, "ThreadHistory");
    const openBAction = resolveIosHistoryThreadAction(historyFromA, threadB.params, "replaceModal");
    expect(openBAction).toEqual({
      type: "REPLACE",
      payload: { name: "Thread", params: threadB.params },
    });
    const second = apply(historyFromA, openBAction as unknown as RouterAction);
    expect(page(second)).toEqual({ names: ["Home", "Thread", "Thread"], index: 2 });
    expect(second.routes[1]?.key).toBe(first.routes[1]?.key);
    expect(second.routes[1]?.params).toEqual(threadA.params);
    expect(second.routes[2]?.params).toEqual(threadB.params);

    // Hopping back to thread A via ThreadHistory pops to the existing A card instead of stacking a copy.
    const historyFromB = push(second, "ThreadHistory");
    const backToAAction = resolveIosHistoryThreadAction(
      historyFromB,
      threadA.params,
      "replaceModal",
    );
    expect(backToAAction).toEqual({ type: "POP", payload: { count: 2 } });
    const backToA = apply(historyFromB, backToAAction as unknown as RouterAction);
    expect(page(backToA)).toEqual({ names: ["Home", "Thread"], index: 1 });
    expect(backToA.routes[1]?.key).toBe(first.routes[1]?.key);
    expect(backToA.routes[1]?.params).toEqual(threadA.params);

    // Back-menu push stacks a new thread and deduplicates back to an existing thread on revisit.
    const menuPushB = resolveIosHistoryThreadAction(backToA, threadB.params, "push");
    expect(menuPushB).toEqual({
      type: "PUSH",
      payload: { name: "Thread", params: threadB.params },
    });
    const stackedAB = apply(backToA, menuPushB as unknown as RouterAction);
    expect(page(stackedAB)).toEqual({ names: ["Home", "Thread", "Thread"], index: 2 });

    const menuPushC = resolveIosHistoryThreadAction(stackedAB, threadC.params, "push");
    expect(menuPushC).toEqual({
      type: "PUSH",
      payload: { name: "Thread", params: threadC.params },
    });
    const stackedABC = apply(stackedAB, menuPushC as unknown as RouterAction);
    expect(page(stackedABC)).toEqual({ names: ["Home", "Thread", "Thread", "Thread"], index: 3 });

    const menuBackA = resolveIosHistoryThreadAction(stackedABC, threadA.params, "push");
    expect(menuBackA).toEqual({ type: "POP", payload: { count: 2 } });
    const poppedA = apply(stackedABC, menuBackA as unknown as RouterAction);
    expect(page(poppedA)).toEqual({ names: ["Home", "Thread"], index: 1 });
    expect(poppedA.routes[1]?.key).toBe(first.routes[1]?.key);
  });

  it.each([
    ["a page drilled into from the thread", (state: State) => push(state, "ThreadFiles")],
    ["a sheet", (state: State) => push(state, "GitOverview")],
  ])("leaves only the selection when %s is on top", (_, drillIn) => {
    const thread = select(home(), threadA);
    const selected = select(drillIn(thread), threadA);
    expect(page(selected)).toEqual({ names: ["Home", "Thread"], index: 1 });
    expect(selected.routes[1]?.key).toBe(thread.routes[1]?.key);
  });

  it("replaces another tab's page and Settings with the selection", () => {
    const settings = push(push(select(home(), threadA), "Settings"), "SettingsAppearance");
    const selected = select(settings, pullRequest);
    expect(page(selected)).toEqual({ names: ["Home", "PullRequest"], index: 1 });
    expect(selected.routes[0]?.key).toBe(settings.routes[0]?.key);
  });

  it("puts Home under a cold-linked page and a sheet over the selection", () => {
    const cold = apply(home(), { type: "RESET", payload: { index: 0, routes: [pullRequest] } });
    const selected = select(cold, pullRequest, {
      name: "PullRequestReviewers",
      params: pullRequest.params,
    });
    expect(page(selected)).toEqual({
      names: ["Home", "PullRequest", "PullRequestReviewers"],
      index: 2,
    });
  });
});

describe("pushing a pull request", () => {
  it("updates the one already on top instead of stacking a copy", () => {
    const shown = push(select(home(), threadA), pullRequest.name, pullRequest.params);
    const target = { ...pullRequest.params, navigationUrl: "u", navigationId: 1 };
    const again = push(shown, pullRequest.name, target);
    expect(page(again)).toEqual({ names: ["Home", "Thread", "PullRequest"], index: 2 });
    expect(again.routes[2]?.key).toBe(shown.routes[2]?.key);
    expect(again.routes[2]?.params).toEqual(target);
  });

  it("opens a new page over the one native Back is popping", () => {
    const shown = push(select(home(), threadA), pullRequest.name, pullRequest.params);
    setNativelyPoppingWorkspaceRoute(shown.routes[2]?.key ?? null);
    try {
      const opened = push(shown, pullRequest.name, pullRequest.params);
      expect(page(opened)).toEqual({
        names: ["Home", "Thread", "PullRequest", "PullRequest"],
        index: 3,
      });
    } finally {
      setNativelyPoppingWorkspaceRoute(null);
    }
  });

  it("still opens over a sheet covering the same pull request", () => {
    const shown = push(select(home(), pullRequest), "GitOverview");
    const opened = push(shown, pullRequest.name, pullRequest.params);
    expect(page(opened)).toEqual({
      names: ["Home", "PullRequest", "GitOverview", "PullRequest"],
      index: 3,
    });
  });
});

describe("workspaceDetailLinkAction", () => {
  it("selects a linked thread or pull request, and leaves other links alone", () => {
    expect(workspaceDetailLinkAction({ routes: [{ name: "Home" }, threadA] })).toEqual(
      selectWorkspaceDetail(threadA),
    );
    expect(workspaceDetailLinkAction({ routes: [pullRequest] })).toEqual(
      selectWorkspaceDetail(pullRequest),
    );
    expect(
      workspaceDetailLinkAction({
        routes: [{ name: "Home" }, { name: "Settings" }, { name: "SettingsAppearance" }],
      }),
    ).toBeUndefined();
  });
});
