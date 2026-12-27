import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

type MockQuickAction = {
  id: string;
  title: string;
  subtitle?: string;
  icon?: string;
  params?: { href?: string };
};

const quickActionsState = vi.hoisted(() => ({
  os: "ios" as "ios" | "android",
  initial: null as MockQuickAction | null,
  listeners: [] as Array<(action: MockQuickAction) => void>,
  setItems: vi.fn<(items: MockQuickAction[]) => Promise<void>>(() => Promise.resolve()),
  consumeLaunchIntent: vi.fn<() => Promise<boolean>>(async () => true),
  readyQueue: [] as Array<() => void>,
  navigationReady: false,
  unreadCount: 0,
  unreadSubscribers: [] as Array<(count: number) => void>,
  pendingAppIntentHrefs: [] as string[],
  appIntentListeners: [] as Array<(event: { href?: string }) => void>,
  stopAppIntentNavigation: vi.fn<() => void>(),
}));

vi.mock("expo", () => ({
  requireOptionalNativeModule: (name: string) =>
    name === "T3NativeControls"
      ? {
          consumePendingAppIntentHrefs: () => quickActionsState.pendingAppIntentHrefs.splice(0),
          stopAppIntentNavigation: () => quickActionsState.stopAppIntentNavigation(),
          addListener: (event: string, listener: (payload: { href?: string }) => void) => {
            if (event === "appIntentNavigate") {
              quickActionsState.appIntentListeners.push(listener);
            }
            return {
              remove: () => {
                const index = quickActionsState.appIntentListeners.indexOf(listener);
                if (index !== -1) quickActionsState.appIntentListeners.splice(index, 1);
              },
            };
          },
        }
      : null,
}));

vi.mock("expo-quick-actions", () => ({
  get initial() {
    return quickActionsState.initial;
  },
  addListener: vi.fn((listener: (action: MockQuickAction) => void) => {
    quickActionsState.listeners.push(listener);
    return {
      remove: vi.fn(() => {
        const index = quickActionsState.listeners.indexOf(listener);
        if (index !== -1) quickActionsState.listeners.splice(index, 1);
      }),
    };
  }),
  setItems: (items: MockQuickAction[]) => quickActionsState.setItems(items),
}));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return quickActionsState.os;
    },
  },
}));
vi.mock("../../lib/rootNavigation", () => ({
  whenRootNavigationReady: (callback: () => void) => {
    if (quickActionsState.navigationReady) {
      callback();
      return;
    }
    quickActionsState.readyQueue.push(callback);
  },
}));
vi.mock("../../native/androidLaunchIntent", () => ({
  consumeAndroidLaunchIntent: () => quickActionsState.consumeLaunchIntent(),
}));
vi.mock("../agent-awareness/unreadNotifications", () => ({
  unreadNotificationCountAtom: Symbol("unreadNotificationCountAtom"),
}));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: {
    get: () => quickActionsState.unreadCount,
    subscribe: (
      _atom: unknown,
      listener: (count: number) => void,
      options?: { readonly immediate?: boolean },
    ) => {
      quickActionsState.unreadSubscribers.push(listener);
      if (options?.immediate) listener(quickActionsState.unreadCount);
      return () => {
        const index = quickActionsState.unreadSubscribers.indexOf(listener);
        if (index !== -1) quickActionsState.unreadSubscribers.splice(index, 1);
      };
    },
  },
}));
vi.mock("./appShortcuts", async () => {
  const actual = await vi.importActual<typeof import("./appShortcuts")>("./appShortcuts");
  return actual;
});

import { installAppShortcuts, republishAppShortcuts } from "./appShortcutsRuntime";

describe("installAppShortcuts", () => {
  const flushReady = async () => {
    for (const callback of quickActionsState.readyQueue.splice(0)) callback();
    await Promise.resolve();
    await Promise.resolve();
  };

  const setUnreadCount = (count: number) => {
    quickActionsState.unreadCount = count;
    for (const listener of quickActionsState.unreadSubscribers) listener(count);
  };

  beforeEach(() => {
    quickActionsState.os = "ios";
    quickActionsState.initial = null;
    quickActionsState.listeners.length = 0;
    quickActionsState.setItems.mockReset();
    quickActionsState.setItems.mockResolvedValue(undefined);
    quickActionsState.consumeLaunchIntent.mockReset();
    quickActionsState.consumeLaunchIntent.mockResolvedValue(true);
    quickActionsState.readyQueue.length = 0;
    quickActionsState.navigationReady = false;
    quickActionsState.unreadCount = 0;
    quickActionsState.unreadSubscribers.length = 0;
    quickActionsState.pendingAppIntentHrefs.length = 0;
    quickActionsState.appIntentListeners.length = 0;
    quickActionsState.stopAppIntentNavigation.mockReset();
  });

  it("publishes all four iOS actions, updates when unread count changes, and republishes on language change", async () => {
    quickActionsState.unreadCount = 2;
    const dispose = installAppShortcuts(vi.fn());
    await vi.waitFor(() => {
      expect(quickActionsState.setItems).toHaveBeenCalledTimes(1);
    });
    expect(quickActionsState.setItems).toHaveBeenLastCalledWith([
      {
        id: "new-task",
        title: "New chat",
        icon: "symbol:square.and.pencil",
        params: { href: "/new" },
      },
      {
        id: "usage",
        title: "Show quota",
        icon: "symbol:chart.bar.xaxis",
        params: { href: "/settings/usage?tab=limits" },
      },
      {
        id: "recents",
        title: "Show recents",
        icon: "symbol:clock.arrow.circlepath",
        params: { href: "/history" },
      },
      {
        id: "unread-notifications",
        title: "Unread notifications",
        subtitle: "2 unread",
        icon: "symbol:bell.badge",
        params: { href: "/settings/unread-notifications" },
      },
    ]);

    // Same count does not republish redundantly.
    setUnreadCount(2);
    await Promise.resolve();
    expect(quickActionsState.setItems).toHaveBeenCalledTimes(1);

    // Count dropping to 0 updates the subtitle to "All caught up".
    setUnreadCount(0);
    await vi.waitFor(() => {
      expect(quickActionsState.setItems).toHaveBeenCalledTimes(2);
    });
    expect(quickActionsState.setItems.mock.calls[1]?.[0]?.[3]?.subtitle).toBe("All caught up");

    republishAppShortcuts();
    await vi.waitFor(() => {
      expect(quickActionsState.setItems).toHaveBeenCalledTimes(3);
    });
    dispose();
  });

  it("defers shortcut consumption until navigation is ready, navigates once, and skips after reload", async () => {
    quickActionsState.os = "android";
    quickActionsState.initial = {
      id: "unread-notifications",
      title: "Unread notifications",
      params: { href: "/settings/unread-notifications" },
    };
    let intentPending = true;
    quickActionsState.consumeLaunchIntent.mockImplementation(async () => {
      if (!intentPending) return false;
      intentPending = false;
      return true;
    });

    const navigate = vi.fn();
    const disposeFirst = installAppShortcuts(navigate);
    expect(quickActionsState.consumeLaunchIntent).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();

    await flushReady();
    expect(quickActionsState.consumeLaunchIntent).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenLastCalledWith("/settings/unread-notifications");
    disposeFirst();

    const disposeReload = installAppShortcuts(navigate);
    await flushReady();
    expect(quickActionsState.consumeLaunchIntent).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenCalledTimes(1);
    disposeReload();
  });

  it("still navigates to a cold-start shortcut when native intent cleanup rejects", async () => {
    quickActionsState.os = "android";
    quickActionsState.initial = {
      id: "usage",
      title: "Show quota",
      params: { href: "/settings/usage?tab=limits" },
    };
    quickActionsState.navigationReady = true;
    quickActionsState.consumeLaunchIntent.mockRejectedValue(new Error("native bridge failed"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const navigate = vi.fn();

    try {
      const dispose = installAppShortcuts(navigate);
      await Promise.resolve();
      await Promise.resolve();
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(navigate).toHaveBeenLastCalledWith("/settings/usage?tab=limits");
      expect(warn).toHaveBeenCalledTimes(1);
      dispose();
    } finally {
      warn.mockRestore();
    }
  });

  it("skips navigation if disposed before readiness or before intent consumption settles", async () => {
    quickActionsState.os = "android";
    quickActionsState.initial = {
      id: "new-task",
      title: "New chat",
      params: { href: "/new" },
    };
    const navigate = vi.fn();

    const disposeBeforeReady = installAppShortcuts(navigate);
    disposeBeforeReady();
    await flushReady();
    expect(quickActionsState.consumeLaunchIntent).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();

    let resolveConsume!: (value: boolean) => void;
    quickActionsState.navigationReady = true;
    quickActionsState.consumeLaunchIntent.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConsume = resolve;
        }),
    );
    const disposeInFlight = installAppShortcuts(navigate);
    disposeInFlight();
    resolveConsume(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("cancels pending initial navigation when a newer valid shortcut arrives", async () => {
    quickActionsState.os = "android";
    quickActionsState.initial = {
      id: "usage",
      title: "Show quota",
      params: { href: "/settings/usage?tab=limits" },
    };

    const navigate = vi.fn();
    const emitShortcut = (action: MockQuickAction) => {
      for (const listener of quickActionsState.listeners) listener(action);
    };

    let intentPending = true;
    quickActionsState.consumeLaunchIntent.mockImplementation(async () => {
      if (!intentPending) return false;
      intentPending = false;
      return true;
    });

    const disposeBeforeReady = installAppShortcuts(navigate);
    emitShortcut({
      id: "recents",
      title: "Show recents",
      params: { href: "/history" },
    });
    await flushReady();
    expect(quickActionsState.consumeLaunchIntent).toHaveBeenCalledTimes(1);
    expect(intentPending).toBe(false);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenLastCalledWith("/history");
    disposeBeforeReady();

    const disposeReload = installAppShortcuts(navigate);
    await flushReady();
    expect(quickActionsState.consumeLaunchIntent).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenLastCalledWith("/history");
    disposeReload();

    // Newer shortcut while consumeAndroidLaunchIntent is in flight supersedes both resolve and reject paths.
    navigate.mockClear();
    quickActionsState.navigationReady = true;
    let resolveInFlight!: (value: boolean) => void;
    quickActionsState.consumeLaunchIntent.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveInFlight = resolve;
        }),
    );
    const disposeResolve = installAppShortcuts(navigate);
    emitShortcut({ id: "ignored", title: "Ignored" });
    emitShortcut({
      id: "new-task",
      title: "New chat",
      params: { href: "/new" },
    });
    resolveInFlight(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenLastCalledWith("/new");
    disposeResolve();

    navigate.mockClear();
    let rejectInFlight!: (reason?: unknown) => void;
    quickActionsState.consumeLaunchIntent.mockImplementationOnce(
      () =>
        new Promise<boolean>((_resolve, reject) => {
          rejectInFlight = reject;
        }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const disposeReject = installAppShortcuts(navigate);
      emitShortcut({
        id: "recents",
        title: "Show recents",
        params: { href: "/history" },
      });
      rejectInFlight(new Error("native bridge failed"));
      await Promise.resolve();
      await Promise.resolve();
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(navigate).toHaveBeenLastCalledWith("/history");
      disposeReject();
    } finally {
      warn.mockRestore();
    }

    // An invalid listener action does not supersede initial navigation.
    navigate.mockClear();
    let resolveInvalid!: (value: boolean) => void;
    quickActionsState.consumeLaunchIntent.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveInvalid = resolve;
        }),
    );
    const disposeInvalid = installAppShortcuts(navigate);
    emitShortcut({ id: "ignored", title: "Ignored" });
    resolveInvalid(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenLastCalledWith("/settings/usage?tab=limits");
    disposeInvalid();
  });

  it("handles cold-start and live iOS App Intent navigation with allowlist enforcement", async () => {
    quickActionsState.os = "ios";
    quickActionsState.pendingAppIntentHrefs.push("/settings/labs", "/new");
    const navigate = vi.fn();

    const dispose = installAppShortcuts(navigate);
    expect(navigate).not.toHaveBeenCalled();

    await flushReady();
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenLastCalledWith("/new");

    for (const listener of quickActionsState.appIntentListeners) {
      listener({ href: "https://evil.example" });
      listener({ href: "/new" });
    }
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenLastCalledWith("/new");

    dispose();
    expect(quickActionsState.stopAppIntentNavigation).toHaveBeenCalledTimes(1);
    expect(quickActionsState.appIntentListeners).toHaveLength(0);
  });
});
