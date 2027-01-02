import { describe, expect, it } from "@effect/vitest";
import {
  type ClientViewChange,
  createClientViewController,
} from "@t3tools/client-runtime/client-view";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import {
  bindFocusedThreadView,
  type NavigationRouteSnapshot,
  resolveActiveThreadRouteState,
  sameNavigationRouteSnapshots,
} from "./focusedThreadView.ts";

const ENV = EnvironmentId.make("env-nitro-1");
const THREAD_A = ThreadId.make("thread-a");
const THREAD_B = ThreadId.make("thread-b");

function createHarness(initialRoutes: ReadonlyArray<NavigationRouteSnapshot>) {
  let nowMs = 1_000;
  let pending: { readonly dueAtMs: number; readonly run: () => void } | null = null;
  let routes: ReadonlyArray<NavigationRouteSnapshot> | null = initialRoutes;
  let navFocused = true;
  const routeListeners = new Set<() => void>();
  const navListeners = new Set<() => void>();
  const changeEvents: Array<ClientViewChange> = [];
  const emittedThreadIds: Array<ThreadId | null> = [];

  const controller = createClientViewController({ windowId: () => "nitro-win-1" });
  const removeChange = controller.onChange((change) => {
    changeEvents.push(change);
    emittedThreadIds.push(controller.viewFor(ENV)?.threadId ?? null);
  });
  const detach = controller.attach({
    nowMs: () => nowMs,
    setTimer: (run, delayMs) => {
      const timer = { dueAtMs: nowMs + delayMs, run };
      pending = timer;
      return () => {
        if (pending === timer) pending = null;
      };
    },
    readFocused: () => true,
    readVisible: () => true,
  });

  const advance = (ms = 0) => {
    const end = nowMs + ms;
    while (pending !== null && pending.dueAtMs <= end) {
      const next = pending;
      pending = null;
      nowMs = next.dueAtMs;
      next.run();
    }
    nowMs = end;
  };

  const setRoutes = (next: ReadonlyArray<NavigationRouteSnapshot> | null) => {
    routes = next;
    for (const listener of routeListeners) listener();
  };

  const setNavFocused = (next: boolean) => {
    navFocused = next;
    for (const listener of navListeners) listener();
  };

  const bind = (threadId: ThreadId) =>
    bindFocusedThreadView({
      threadRef: { environmentId: ENV, threadId },
      readContent: () => ({ items: [{ id: "item-1", from: 0, to: 1 }] }),
      readActiveTabRoutes: () => routes,
      subscribeActiveTabRoutes: (listener) => {
        routeListeners.add(listener);
        return () => routeListeners.delete(listener);
      },
      isNavigationFocused: () => navFocused,
      subscribeNavigationFocusBlur: (listener) => {
        navListeners.add(listener);
        return () => navListeners.delete(listener);
      },
      viewThread: controller.viewThread,
    });

  const dispose = () => {
    detach();
    removeChange();
  };

  return {
    controller,
    changeEvents,
    emittedThreadIds,
    advance,
    setRoutes,
    setNavFocused,
    bind,
    dispose,
  };
}

describe("focusedThreadView", () => {
  it("classifies focused, covered, pushed-over, and cross-tab route stacks accurately", () => {
    const refA = { environmentId: ENV, threadId: THREAD_A };
    const threadARoute: NavigationRouteSnapshot = { name: "Thread", params: refA };
    const threadBRoute: NavigationRouteSnapshot = {
      name: "Thread",
      params: { environmentId: ENV, threadId: THREAD_B },
    };

    expect(resolveActiveThreadRouteState([{ name: "Chats" }, threadARoute], refA)).toBe("focused");
    expect(
      resolveActiveThreadRouteState(
        [{ name: "Chats" }, threadARoute, { name: "GitOverview", params: refA }],
        refA,
      ),
    ).toBe("covered");
    // A pushed non-presented screen over Thread A moves Thread A out of focus.
    expect(
      resolveActiveThreadRouteState(
        [{ name: "Chats" }, threadARoute, { name: "ThreadFiles", params: refA }],
        refA,
      ),
    ).toBe("inactive");
    // Another thread pushed over Thread A makes Thread A inactive.
    expect(
      resolveActiveThreadRouteState([{ name: "Chats" }, threadARoute, threadBRoute], refA),
    ).toBe("inactive");
    // A presented sheet open on another tab never keeps Chats' Thread A active.
    expect(
      resolveActiveThreadRouteState(
        [{ name: "PullRequestList" }, { name: "PullRequest" }, { name: "PullRequestFiles" }],
        refA,
      ),
    ).toBe("inactive");
    expect(resolveActiveThreadRouteState([{ name: "Chats" }], refA)).toBe("inactive");

    expect(
      sameNavigationRouteSnapshots(
        [{ name: "Chats" }, threadARoute],
        [{ name: "Chats" }, threadBRoute],
      ),
    ).toBe(false);
    expect(
      sameNavigationRouteSnapshots(
        [{ name: "Chats" }, threadARoute],
        [{ name: "Chats" }, { name: "Thread", params: { environmentId: ENV, threadId: THREAD_A } }],
      ),
    ).toBe(true);
  });

  it("clears Thread A immediately when switching to another tab that has a presented sheet open (Repro A)", () => {
    const refA = { environmentId: ENV, threadId: THREAD_A };
    const h = createHarness([{ name: "Chats" }, { name: "Thread", params: refA }]);
    const unbindA = h.bind(THREAD_A);
    h.advance(0);
    expect(h.controller.viewFor(ENV)?.threadId).toBe(THREAD_A);
    expect(h.emittedThreadIds).toEqual([THREAD_A]);

    // Switch to PullRequests tab where a presented PullRequestFiles sheet is open.
    h.setNavFocused(false);
    h.setRoutes([
      { name: "PullRequestList" },
      { name: "PullRequest" },
      { name: "PullRequestFiles" },
    ]);
    h.advance(0);

    // Thread A must NOT stay stranded as focusedThreadId.
    expect(h.controller.viewFor(ENV)).toBeUndefined();
    expect(h.emittedThreadIds).toEqual([THREAD_A, null]);

    // Switching back to Chats restores Thread A immediately.
    h.setRoutes([{ name: "Chats" }, { name: "Thread", params: refA }]);
    h.setNavFocused(true);
    h.advance(0);
    expect(h.controller.viewFor(ENV)?.threadId).toBe(THREAD_A);
    expect(h.emittedThreadIds).toEqual([THREAD_A, null, THREAD_A]);

    unbindA();
    h.dispose();
  });

  it("never emits a transient null flicker when opening or dismissing a sheet over Thread A (Repro B)", () => {
    const refA = { environmentId: ENV, threadId: THREAD_A };
    const h = createHarness([{ name: "Chats" }, { name: "Thread", params: refA }]);
    const unbindA = h.bind(THREAD_A);
    h.advance(0);
    expect(h.controller.viewFor(ENV)?.threadId).toBe(THREAD_A);
    expect(h.emittedThreadIds).toEqual([THREAD_A]);

    // Open a presented GitOverview sheet over Thread A (blur + onStateChange).
    h.setNavFocused(false);
    h.setRoutes([
      { name: "Chats" },
      { name: "Thread", params: refA },
      { name: "GitOverview", params: refA },
    ]);
    h.advance(1_000);
    expect(h.controller.viewFor(ENV)?.threadId).toBe(THREAD_A);
    expect(h.emittedThreadIds).toEqual([THREAD_A]);

    // Dismiss GitOverview: NavigationContainer.onStateChange fires BEFORE ThreadScreen's focus event.
    h.setRoutes([{ name: "Chats" }, { name: "Thread", params: refA }]);
    h.advance(0);
    expect(h.controller.viewFor(ENV)?.threadId).toBe(THREAD_A);
    expect(h.emittedThreadIds).toEqual([THREAD_A]);

    // Now ThreadScreen receives its focus event — still zero null flicker.
    h.setNavFocused(true);
    h.advance(0);
    expect(h.controller.viewFor(ENV)?.threadId).toBe(THREAD_A);
    expect(h.emittedThreadIds).toEqual([THREAD_A]);

    // Popping Thread A back to the Chats list clears the focused thread cleanly.
    h.setRoutes([{ name: "Chats" }]);
    h.setNavFocused(false);
    h.advance(0);
    expect(h.controller.viewFor(ENV)).toBeUndefined();
    expect(h.emittedThreadIds).toEqual([THREAD_A, null]);

    unbindA();
    h.dispose();
  });
});
