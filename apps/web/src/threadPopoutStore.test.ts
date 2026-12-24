import { describe, expect, it } from "vite-plus/test";

import { resolveSidebarThreadDoubleClick } from "./threadPopoutStore";

describe("resolveSidebarThreadDoubleClick", () => {
  it("renames instead of opening a window where there are none", () => {
    expect(resolveSidebarThreadDoubleClick("window", false)).toBe("rename");
    expect(resolveSidebarThreadDoubleClick("window", true)).toBe("window");
    expect(resolveSidebarThreadDoubleClick("main", false)).toBe("main");
  });
});
