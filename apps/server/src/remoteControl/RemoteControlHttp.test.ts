import { describe, expect, it } from "vite-plus/test";

import {
  checkHidIdleGate,
  clampTimeoutMs,
  isCuaToolMutatingForeground,
  resolveDesktopControlSocketPath,
} from "./RemoteControlHttp.ts";

describe("RemoteControlHttp", () => {
  it("allows read-only and virtual-display CUA tools even when HID is active", () => {
    expect(isCuaToolMutatingForeground("check_permissions")).toBe(false);
    expect(isCuaToolMutatingForeground("get_screen_size")).toBe(false);
    expect(isCuaToolMutatingForeground("agent_display")).toBe(false);
    expect(isCuaToolMutatingForeground("click")).toBe(true);

    expect(checkHidIdleGate({ tool: "get_screen_size", idleSeconds: 12 })).toEqual({
      allowed: true,
    });
    expect(checkHidIdleGate({ tool: "agent_display", idleSeconds: 5 })).toEqual({ allowed: true });
  });

  it("enforces the 15-minute HID idle gate on mutating CUA tools unless explicitly requested", () => {
    const blocked = checkHidIdleGate({ tool: "click", idleSeconds: 120 });
    expect(blocked.allowed).toBe(false);

    expect(
      checkHidIdleGate({ tool: "click", idleSeconds: 120, explicitUserRequest: true }),
    ).toEqual({ allowed: true });
    expect(checkHidIdleGate({ tool: "click", idleSeconds: 950 })).toEqual({ allowed: true });
    expect(checkHidIdleGate({ tool: "click", idleSeconds: null }).allowed).toBe(false);
  });

  it("clamps timeouts and resolves deterministic desktop control socket paths", () => {
    expect(clampTimeoutMs(undefined, 15_000)).toBe(15_000);
    expect(clampTimeoutMs(100, 15_000)).toBe(1_000);
    expect(clampTimeoutMs(999_999, 15_000)).toBe(120_000);

    const sockA = resolveDesktopControlSocketPath("/tmp/example-t3-state");
    const sockB = resolveDesktopControlSocketPath("/tmp/example-t3-state");
    expect(sockA).toBe(sockB);
    expect(sockA).toMatch(/\.sock$/);
  });
});
