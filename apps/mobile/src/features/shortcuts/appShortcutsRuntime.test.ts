import {
  buildCaptainQuickActions,
  type CaptainQuickAction,
} from "@t3tools/client-runtime/captain-quick-actions";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AppQuickActionSlot } from "@t3tools/contracts/settings";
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
  appState: "active" as "active" | "background" | "inactive",
  appStateListeners: [] as Array<(state: "active" | "background" | "inactive") => void>,
  maxCount: 4 as number | undefined,
  initial: null as MockQuickAction | null,
  listeners: [] as Array<(action: MockQuickAction) => void>,
  setItems: vi.fn<(items: MockQuickAction[]) => Promise<void>>(() => Promise.resolve()),
  consumeLaunchIntent: vi.fn<() => Promise<boolean>>(async () => true),
  readyQueue: [] as Array<() => void>,
  navigationReady: false,
  unreadCount: 0,
  unreadSubscribers: [] as Array<(count: number) => void>,
  captains: [] as ReadonlyArray<CaptainQuickAction>,
  captainSubscribers: [] as Array<(captains: ReadonlyArray<CaptainQuickAction>) => void>,
  configuredSlots: [] as ReadonlyArray<AppQuickActionSlot>,
  configuredSubscribers: [] as Array<(slots: ReadonlyArray<AppQuickActionSlot>) => void>,
  ready: true,
  readySubscribers: [] as Array<(ready: boolean) => void>,
  pendingAppIntentHrefs: [] as string[],
  appIntentListeners: [] as Array<(event: { href?: string }) => void>,
  stopAppIntentNavigation: vi.fn<() => void>(),
  unreadAtom: Symbol("unreadNotificationCountAtom"),
  captainsAtom: Symbol("captainQuickActionsAtom"),
  configuredAtom: Symbol("configuredAppQuickActionsAtom"),
  readyAtom: Symbol("captainQuickActionsReadyAtom"),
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
  get maxCount() {
    return quickActionsState.maxCount;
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
  AppState: {
    get currentState() {
      return quickActionsState.appState;
    },
    addEventListener: (
      _event: string,
      listener: (state: "active" | "background" | "inactive") => void,
    ) => {
      quickActionsState.appStateListeners.push(listener);
      return {
        remove: () => {
          const index = quickActionsState.appStateListeners.indexOf(listener);
          if (index !== -1) quickActionsState.appStateListeners.splice(index, 1);
        },
      };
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
  unreadNotificationCountAtom: quickActionsState.unreadAtom,
}));
vi.mock("./captainQuickActions", () => ({
  captainQuickActionsAtom: quickActionsState.captainsAtom,
  configuredAppQuickActionsAtom: quickActionsState.configuredAtom,
  captainQuickActionsReadyAtom: quickActionsState.readyAtom,
}));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: {
    get: (atom: unknown) =>
      atom === quickActionsState.captainsAtom
        ? quickActionsState.captains
        : atom === quickActionsState.configuredAtom
          ? quickActionsState.configuredSlots
          : atom === quickActionsState.readyAtom
            ? quickActionsState.ready
            : quickActionsState.unreadCount,
    subscribe: (
      atom: unknown,
      listener: (value: unknown) => void,
      options?: { readonly immediate?: boolean },
    ) => {
      if (atom === quickActionsState.captainsAtom) {
        quickActionsState.captainSubscribers.push(
          listener as (captains: ReadonlyArray<CaptainQuickAction>) => void,
        );
        if (options?.immediate) listener(quickActionsState.captains);
        return () => {
          const index = quickActionsState.captainSubscribers.indexOf(
            listener as (captains: ReadonlyArray<CaptainQuickAction>) => void,
          );
          if (index !== -1) quickActionsState.captainSubscribers.splice(index, 1);
        };
      }
      if (atom === quickActionsState.configuredAtom) {
        quickActionsState.configuredSubscribers.push(
          listener as (slots: ReadonlyArray<AppQuickActionSlot>) => void,
        );
        if (options?.immediate) listener(quickActionsState.configuredSlots);
        return () => {
          const index = quickActionsState.configuredSubscribers.indexOf(
            listener as (slots: ReadonlyArray<AppQuickActionSlot>) => void,
          );
          if (index !== -1) quickActionsState.configuredSubscribers.splice(index, 1);
        };
      }
      if (atom === quickActionsState.readyAtom) {
        quickActionsState.readySubscribers.push(listener as (ready: boolean) => void);
        if (options?.immediate) listener(quickActionsState.ready);
        return () => {
          const index = quickActionsState.readySubscribers.indexOf(
            listener as (ready: boolean) => void,
          );
          if (index !== -1) quickActionsState.readySubscribers.splice(index, 1);
        };
      }
      quickActionsState.unreadSubscribers.push(listener as (count: number) => void);
      if (options?.immediate) listener(quickActionsState.unreadCount);
      return () => {
        const index = quickActionsState.unreadSubscribers.indexOf(
          listener as (count: number) => void,
        );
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

const ENV_ID = EnvironmentId.make("a0dbf765-2746-4963-b6a6-1b6d112c00ed");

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

  const setCaptains = (captains: ReadonlyArray<CaptainQuickAction>) => {
    quickActionsState.captains = captains;
    for (const listener of quickActionsState.captainSubscribers) listener(captains);
  };

  const setConfiguredSlots = (slots: ReadonlyArray<AppQuickActionSlot>) => {
    quickActionsState.configuredSlots = slots;
    for (const listener of quickActionsState.configuredSubscribers) listener(slots);
  };

  const setReady = (ready: boolean) => {
    quickActionsState.ready = ready;
    for (const listener of quickActionsState.readySubscribers) listener(ready);
  };

  const setAppState = (nextState: "active" | "background" | "inactive") => {
    quickActionsState.appState = nextState;
    for (const listener of quickActionsState.appStateListeners) listener(nextState);
  };

  beforeEach(() => {
    quickActionsState.os = "ios";
    quickActionsState.appState = "active";
    quickActionsState.appStateListeners.length = 0;
    quickActionsState.maxCount = 4;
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
    quickActionsState.captains = [];
    quickActionsState.captainSubscribers.length = 0;
    quickActionsState.configuredSlots = [];
    quickActionsState.configuredSubscribers.length = 0;
    quickActionsState.ready = true;
    quickActionsState.readySubscribers.length = 0;
    quickActionsState.pendingAppIntentHrefs.length = 0;
    quickActionsState.appIntentListeners.length = 0;
    quickActionsState.stopAppIntentNavigation.mockReset();
  });

  it("publishes fallback iOS actions when 0 captains exist, updates on unread count and captains, and dedupes", async () => {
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
    await Promise.resolve();
    expect(quickActionsState.setItems).toHaveBeenCalledTimes(1);

    // Count dropping to 0 updates the subtitle to "All caught up".
    setUnreadCount(0);
    await vi.waitFor(() => {
      expect(quickActionsState.setItems).toHaveBeenCalledTimes(2);
    });
    expect(quickActionsState.setItems.mock.calls[1]?.[0]?.[3]?.subtitle).toBe("All caught up");

    // Active captains move to index 0..N closest to the icon.
    const captains = buildCaptainQuickActions([
      {
        environmentId: ENV_ID,
        id: ThreadId.make("mcp:launch:chief"),
        title: "captain of captains",
        captainKind: "chief",
      },
      {
        environmentId: ENV_ID,
        id: ThreadId.make("thread-t3"),
        title: "captain t3",
        subtitle: "t3code",
      },
    ]);
    setCaptains(captains);
    await vi.waitFor(() => {
      expect(quickActionsState.setItems).toHaveBeenCalledTimes(3);
    });
    expect(quickActionsState.setItems.mock.calls[2]?.[0]?.map((item) => item.id)).toEqual([
      `thread:/threads/${ENV_ID}/mcp%3Alaunch%3Achief`,
      `thread:/threads/${ENV_ID}/thread-t3`,
      "new-task",
      "usage",
    ]);

    // Unread count changing while 2 captains occupy slots 0..1 (pushing unread off the 4-item cap)
    // leaves the final Action[] unchanged, so setItems is not called redundantly.
    setUnreadCount(9);
    await Promise.resolve();
    await Promise.resolve();
    expect(quickActionsState.setItems).toHaveBeenCalledTimes(3);

    republishAppShortcuts();
    await vi.waitFor(() => {
      expect(quickActionsState.setItems).toHaveBeenCalledTimes(4);
    });

    // Updating configuredSlots republishes immediately with the explicit order (excluding Chief).
    setConfiguredSlots([
      { kind: "captain", threadId: ThreadId.make("thread-t3"), environmentId: ENV_ID },
      { kind: "builtin", id: "usage" },
    ]);
    await vi.waitFor(() => {
      expect(quickActionsState.setItems).toHaveBeenCalledTimes(5);
    });
    expect(
      quickActionsState.setItems.mock.calls[4]?.[0]?.map((item) => item.id).slice(0, 2),
    ).toEqual([`thread:/threads/${ENV_ID}/thread-t3`, "usage"]);
    dispose();
  });

  it("defers Android setItems while backgrounded, clamps to maxCount, and publishes on active", async () => {
    quickActionsState.os = "android";
    quickActionsState.appState = "background";
    quickActionsState.maxCount = 2;
    quickActionsState.captains = buildCaptainQuickActions([
      {
        environmentId: ENV_ID,
        id: ThreadId.make("thread-chief"),
        title: "captain of captains",
        captainKind: "chief",
      },
      {
        environmentId: ENV_ID,
        id: ThreadId.make("thread-t3"),
        title: "captain t3",
      },
      {
        environmentId: ENV_ID,
        id: ThreadId.make("thread-tandem"),
        title: "captain tandem",
      },
    ]);

    const dispose = installAppShortcuts(vi.fn());
    await Promise.resolve();
    await Promise.resolve();
    expect(quickActionsState.setItems).not.toHaveBeenCalled();

    setAppState("active");
    await vi.waitFor(() => {
      expect(quickActionsState.setItems).toHaveBeenCalledTimes(1);
    });
    expect(quickActionsState.setItems).toHaveBeenLastCalledWith([
      {
        id: `thread:/threads/${ENV_ID}/thread-chief`,
        title: "captain of captains",
        icon: "shortcut_icon",
        params: { href: `/threads/${ENV_ID}/thread-chief` },
      },
      {
        id: "usage",
        title: "Show quota",
        icon: "shortcut_icon",
        params: { href: "/settings/usage?tab=limits" },
      },
    ]);

    // When Android reports maxCount = 0, never call setItems.
    quickActionsState.maxCount = 0;
    setCaptains([]);
    await Promise.resolve();
    await Promise.resolve();
    expect(quickActionsState.setItems).toHaveBeenCalledTimes(1);

    dispose();
    expect(quickActionsState.appStateListeners).toHaveLength(0);
  });

  it("defers shortcut consumption until navigation is ready, navigates once (including mcp:launch:*), and skips after reload", async () => {
    quickActionsState.os = "android";
    const captainHref = `/threads/${ENV_ID}/mcp%3Alaunch%3Adeadbeef`;
    quickActionsState.initial = {
      id: `thread:${captainHref}`,
      title: "captain t3",
      params: { href: captainHref },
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
    expect(navigate).toHaveBeenLastCalledWith(captainHref);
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

  it("holds initial empty publish during cold launch even on forced republish", async () => {
    quickActionsState.os = "ios";
    quickActionsState.ready = false;
    quickActionsState.captains = [];

    const dispose = installAppShortcuts(vi.fn());
    await Promise.resolve();
    await Promise.resolve();
    expect(quickActionsState.setItems).not.toHaveBeenCalled();

    // Language mount / forced republish before hydration must still hold the empty write.
    republishAppShortcuts();
    await Promise.resolve();
    await Promise.resolve();
    expect(quickActionsState.setItems).not.toHaveBeenCalled();

    setReady(true);
    await vi.waitFor(() => {
      expect(quickActionsState.setItems).toHaveBeenCalledTimes(1);
    });
    expect(quickActionsState.setItems.mock.calls[0]?.[0]?.map((a) => a.id)).toEqual([
      "new-task",
      "usage",
      "recents",
      "unread-notifications",
    ]);

    dispose();
  });

  it("holds cold-start publish when configuredSlots hydrate before captains so utilities never flash", async () => {
    quickActionsState.os = "ios";
    quickActionsState.ready = false;
    quickActionsState.captains = [];
    quickActionsState.configuredSlots = [
      { kind: "captain", threadId: ThreadId.make("thread-1"), environmentId: ENV_ID },
      { kind: "captain", threadId: ThreadId.make("thread-2"), environmentId: ENV_ID },
    ];

    const dispose = installAppShortcuts(vi.fn());
    await Promise.resolve();
    await Promise.resolve();
    expect(quickActionsState.setItems).not.toHaveBeenCalled();

    // Even if configuredSlots updates again while captains are still empty, keep holding.
    setConfiguredSlots([
      { kind: "captain", threadId: ThreadId.make("thread-1"), environmentId: ENV_ID },
      { kind: "builtin", id: "usage" },
    ]);
    await Promise.resolve();
    await Promise.resolve();
    expect(quickActionsState.setItems).not.toHaveBeenCalled();

    // Once the pinned captain hydrates, publish the real custom slots without flashing 4 utilities.
    setCaptains(
      buildCaptainQuickActions([
        { environmentId: ENV_ID, id: ThreadId.make("thread-1"), title: "captain one" },
      ]),
    );
    await vi.waitFor(() => {
      expect(quickActionsState.setItems).toHaveBeenCalledTimes(1);
    });
    expect(quickActionsState.setItems.mock.calls[0]?.[0]?.map((a) => a.id)).toEqual([
      `thread:/threads/${ENV_ID}/thread-1`,
      "usage",
    ]);

    dispose();
  });
});
