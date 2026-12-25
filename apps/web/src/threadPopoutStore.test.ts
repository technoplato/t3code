import { describe, expect, it, vi } from "vite-plus/test";

import { resolveSidebarThreadDoubleClick, settleThreadPopout } from "./threadPopoutStore";

describe("resolveSidebarThreadDoubleClick", () => {
  it("renames instead of opening a window where there are none", () => {
    expect(resolveSidebarThreadDoubleClick("window", false)).toBe("rename");
    expect(resolveSidebarThreadDoubleClick("window", true)).toBe("window");
    expect(resolveSidebarThreadDoubleClick("main", false)).toBe("main");
  });
});

describe("settleThreadPopout", () => {
  async function settle(opening: Promise<boolean>, shown: boolean) {
    const onOpened = vi.fn();
    const onFailure = vi.fn();
    await settleThreadPopout(opening, { isShown: () => shown, onOpened, onFailure });
    return { opened: onOpened.mock.calls.length, failures: onFailure.mock.calls };
  }

  it("reports the window once it shows the thread", async () => {
    expect(await settle(Promise.resolve(true), true)).toEqual({ opened: 1, failures: [] });
  });

  it("reports nothing when the window was closed before it showed the thread", async () => {
    expect(await settle(Promise.resolve(true), false)).toEqual({ opened: 0, failures: [] });
  });

  it("reports a window that could not be made, with the error if there is one", async () => {
    const error = new Error("blocked");
    expect(await settle(Promise.resolve(false), false)).toEqual({ opened: 0, failures: [[]] });
    expect(await settle(Promise.reject(error), false)).toEqual({ opened: 0, failures: [[error]] });
  });
});
