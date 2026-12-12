import { describe, expect, it } from "vite-plus/test";

import {
  decodeStoredThinkingVisibility,
  isThinkingExpandedByDefault,
  isThinkingShown,
  resolveGlobalThinkingVisibility,
  resolveThreadInlineAssetsExpansion,
  resolveThreadToolCallExpansion,
  resolveWorkLogDisplay,
  shouldAutoExpandWorkContainer,
  shouldExpandToolCallsByDefault,
  toggleThinkingVisibility,
} from "./thinkingVisibility.ts";

describe("thinkingVisibility ADT", () => {
  it("derives global thinking visibility from legacy settings when thinkingVisibility is unset", () => {
    expect(
      resolveGlobalThinkingVisibility({
        toolCallVisibility: "zen",
        expandThinkingByDefault: true,
      }),
    ).toBe("hidden");
    expect(
      resolveGlobalThinkingVisibility({
        toolCallVisibility: "showAll",
        expandThinkingByDefault: true,
      }),
    ).toBe("expanded");
    expect(
      resolveGlobalThinkingVisibility({
        toolCallVisibility: "showAll",
        expandThinkingByDefault: false,
      }),
    ).toBe("collapsed");
    expect(
      resolveGlobalThinkingVisibility({
        toolCallVisibility: "showAll",
        defaultExpanded: true,
      }),
    ).toBe("expanded");
  });

  it("lets an explicit thinkingVisibility or per-thread override show thinking even in zen mode", () => {
    const zenWithExplicitExpanded = resolveWorkLogDisplay({
      toolCallVisibility: "zen",
      thinkingVisibility: "expanded",
      expandToolCallsByDefault: true,
    });
    expect(zenWithExplicitExpanded.toolCalls).toEqual({ _tag: "zen" });
    expect(zenWithExplicitExpanded.thinking).toEqual({ _tag: "expanded", source: "global" });
    expect(isThinkingShown(zenWithExplicitExpanded.thinking)).toBe(true);
    expect(isThinkingExpandedByDefault(zenWithExplicitExpanded.thinking)).toBe(true);
    expect(shouldExpandToolCallsByDefault(zenWithExplicitExpanded.toolCalls)).toBe(false);

    const zenWithThreadOverride = resolveWorkLogDisplay({
      toolCallVisibility: "zen",
      threadThinkingPreference: { _tag: "override", visibility: "collapsed" },
    });
    expect(zenWithThreadOverride.thinking).toEqual({ _tag: "collapsed", source: "thread" });
    expect(isThinkingShown(zenWithThreadOverride.thinking)).toBe(true);
    expect(isThinkingExpandedByDefault(zenWithThreadOverride.thinking)).toBe(false);
  });

  it("never lets expandToolCallsByDefault auto-expand pure-reasoning containers or hidden tool calls", () => {
    const toolsExpandedThinkingCollapsed = resolveWorkLogDisplay({
      toolCallVisibility: "showAll",
      thinkingVisibility: "collapsed",
      expandToolCallsByDefault: true,
    });
    expect(
      shouldAutoExpandWorkContainer(toolsExpandedThinkingCollapsed, {
        hasNonReasoningWork: false,
        hasExpandableReasoning: true,
      }),
    ).toBe(false);
    expect(
      shouldAutoExpandWorkContainer(toolsExpandedThinkingCollapsed, {
        hasNonReasoningWork: true,
        hasExpandableReasoning: false,
      }),
    ).toBe(true);

    const hiddenTools = resolveWorkLogDisplay({
      toolCallVisibility: "hideAll",
      thinkingVisibility: "collapsed",
      expandToolCallsByDefault: true,
    });
    expect(hiddenTools.toolCalls).toEqual({ _tag: "hidden" });
    expect(
      shouldAutoExpandWorkContainer(hiddenTools, {
        hasNonReasoningWork: true,
        hasExpandableReasoning: true,
      }),
    ).toBe(false);
  });

  it("toggles hidden and collapsed to expanded, and expanded to collapsed", () => {
    expect(toggleThinkingVisibility("hidden")).toBe("expanded");
    expect(toggleThinkingVisibility("collapsed")).toBe("expanded");
    expect(toggleThinkingVisibility("expanded")).toBe("collapsed");
  });

  it("decodes legacy boolean overrides alongside explicit visibility states", () => {
    expect(decodeStoredThinkingVisibility(true)).toBe("expanded");
    expect(decodeStoredThinkingVisibility(false)).toBe("collapsed");
    expect(decodeStoredThinkingVisibility("hidden")).toBe("hidden");
    expect(decodeStoredThinkingVisibility("collapsed")).toBe("collapsed");
    expect(decodeStoredThinkingVisibility("expanded")).toBe("expanded");
    expect(decodeStoredThinkingVisibility("invalid")).toBeUndefined();
  });

  it("resolves per-thread tool call expansion overrides against the global default", () => {
    expect(resolveThreadToolCallExpansion({ _tag: "inherit" }, false)).toEqual({
      expanded: false,
      source: "global",
    });
    expect(resolveThreadToolCallExpansion({ _tag: "inherit" }, true)).toEqual({
      expanded: true,
      source: "global",
    });
    expect(resolveThreadToolCallExpansion({ _tag: "override", expanded: false }, true)).toEqual({
      expanded: false,
      source: "thread",
    });
    expect(resolveThreadToolCallExpansion({ _tag: "override", expanded: true }, false)).toEqual({
      expanded: true,
      source: "thread",
    });
  });

  it("resolves per-thread inline asset preview overrides against the global default", () => {
    expect(resolveThreadInlineAssetsExpansion({ _tag: "inherit" }, true)).toEqual({
      expanded: true,
      source: "global",
    });
    expect(resolveThreadInlineAssetsExpansion({ _tag: "override", expanded: false }, true)).toEqual(
      {
        expanded: false,
        source: "thread",
      },
    );
    expect(resolveThreadInlineAssetsExpansion({ _tag: "override", expanded: true }, true)).toEqual({
      expanded: true,
      source: "global",
    });
  });
});
