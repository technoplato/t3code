import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const store = vi.hoisted(() => ({
  openThreadPopout: vi.fn<() => Promise<boolean>>(),
  isThreadPoppedOut: vi.fn<() => boolean>(),
  addToast: vi.fn(),
}));
vi.mock("./threadPopoutStore", () => ({
  closeThreadPopout: vi.fn(),
  isThreadPoppedOut: store.isThreadPoppedOut,
  openThreadPopout: store.openThreadPopout,
  useThreadPopoutStore: vi.fn(),
}));
vi.mock("./components/ui/toast", () => ({ toastManager: { add: store.addToast } }));

import { popOutThread } from "./threadPopoutActions";

const threadRef = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("t1") };
const message = ((source: string) => source) as unknown as Parameters<typeof popOutThread>[1];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("popOutThread", () => {
  it("reports the window once it shows the thread", async () => {
    store.openThreadPopout.mockResolvedValue(true);
    store.isThreadPoppedOut.mockReturnValue(true);
    const onOpened = vi.fn();
    popOutThread(threadRef, message, onOpened);
    expect(onOpened).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(onOpened).toHaveBeenCalledTimes(1));
    expect(store.addToast).not.toHaveBeenCalled();
  });

  it("stays quiet when the window was closed before it showed the thread", async () => {
    store.openThreadPopout.mockResolvedValue(true);
    store.isThreadPoppedOut.mockReturnValue(false);
    const onOpened = vi.fn();
    popOutThread(threadRef, message, onOpened);
    await vi.waitFor(() => expect(store.isThreadPoppedOut).toHaveBeenCalled());
    expect(onOpened).not.toHaveBeenCalled();
    expect(store.addToast).not.toHaveBeenCalled();
  });

  it("says so when no window could be made", async () => {
    store.openThreadPopout.mockResolvedValue(false);
    const onOpened = vi.fn();
    popOutThread(threadRef, message, onOpened);
    await vi.waitFor(() => expect(store.addToast).toHaveBeenCalledTimes(1));
    expect(onOpened).not.toHaveBeenCalled();
  });
});
