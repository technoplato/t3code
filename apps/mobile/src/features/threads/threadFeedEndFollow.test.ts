import { describe, expect, it } from "vite-plus/test";

import { classifyThreadFeedEndState, didWorkLogGeometryExpand } from "./threadFeedEndFollow";

describe("classifyThreadFeedEndState", () => {
  it("reports at-end while settling or already at the end", () => {
    expect(
      classifyThreadFeedEndState({ settling: true, isAtEnd: false, isFollowingEnd: true }),
    ).toBe("at-end");
    expect(
      classifyThreadFeedEndState({ settling: true, isAtEnd: false, isFollowingEnd: false }),
    ).toBe("at-end");
    expect(
      classifyThreadFeedEndState({ settling: false, isAtEnd: true, isFollowingEnd: true }),
    ).toBe("at-end");
    expect(
      classifyThreadFeedEndState({ settling: false, isAtEnd: true, isFollowingEnd: false }),
    ).toBe("at-end");
  });

  it("reports away immediately once end following is released off the end", () => {
    expect(
      classifyThreadFeedEndState({ settling: false, isAtEnd: false, isFollowingEnd: false }),
    ).toBe("away");
  });

  it("classifies settled feeds stuck off the end while still following as stalled-follow", () => {
    expect(
      classifyThreadFeedEndState({ settling: false, isAtEnd: false, isFollowingEnd: true }),
    ).toBe("stalled-follow");
  });
});

describe("didWorkLogGeometryExpand", () => {
  const base = {
    thinkingVisibility: "collapsed" as const,
    expandThinkingByDefault: false,
    expandToolCallsByDefault: false,
    workLogScrollHeight: "default" as const,
  };

  it("detects thinking, tool-call, and scroll-height expansions", () => {
    expect(
      didWorkLogGeometryExpand(base, {
        ...base,
        thinkingVisibility: "expanded",
        expandThinkingByDefault: true,
      }),
    ).toBe(true);
    expect(
      didWorkLogGeometryExpand(base, {
        ...base,
        expandToolCallsByDefault: true,
      }),
    ).toBe(true);
    expect(
      didWorkLogGeometryExpand(base, {
        ...base,
        workLogScrollHeight: "tall",
      }),
    ).toBe(true);
    expect(
      didWorkLogGeometryExpand(
        { ...base, workLogScrollHeight: "tall" },
        { ...base, workLogScrollHeight: "full" },
      ),
    ).toBe(true);
  });

  it("returns false for collapses and unchanged geometry", () => {
    expect(didWorkLogGeometryExpand(base, base)).toBe(false);
    expect(
      didWorkLogGeometryExpand(
        {
          thinkingVisibility: "expanded",
          expandThinkingByDefault: true,
          expandToolCallsByDefault: true,
          workLogScrollHeight: "full",
        },
        base,
      ),
    ).toBe(false);
  });
});
