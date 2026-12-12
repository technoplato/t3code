import type { ThinkingVisibility, ToolCallVisibility } from "@t3tools/contracts/settings";

/**
 * Per-thread thinking preference: either inherit the global visibility or override it
 * with an explicit visibility state.
 */
export type ThreadThinkingPreference =
  | { readonly _tag: "inherit" }
  | { readonly _tag: "override"; readonly visibility: ThinkingVisibility };

/**
 * Per-thread tool-call expansion preference: either inherit the global
 * `expandToolCallsByDefault` setting or override it for this thread.
 */
export type ThreadToolCallExpansionPreference =
  | { readonly _tag: "inherit" }
  | { readonly _tag: "override"; readonly expanded: boolean };

export interface ResolvedToolCallExpansion {
  readonly expanded: boolean;
  readonly source: "thread" | "global";
}

/**
 * Per-thread inline rich-asset preview preference: either inherit the global
 * `expandInlineAssetsByDefault` setting or override it for this thread.
 */
export type ThreadInlineAssetsPreference =
  | { readonly _tag: "inherit" }
  | { readonly _tag: "override"; readonly expanded: boolean };

export interface ResolvedInlineAssetsExpansion {
  readonly expanded: boolean;
  readonly source: "thread" | "global";
}

/**
 * Effective thinking display state for a thread.
 * Because visibility is a single 3-way tagged union ("hidden" | "collapsed" | "expanded"),
 * impossible combinations like "hidden + expanded" cannot be represented.
 */
export type ResolvedThinkingDisplay =
  | { readonly _tag: "hidden"; readonly source: "thread" | "global" }
  | { readonly _tag: "collapsed"; readonly source: "thread" | "global" }
  | { readonly _tag: "expanded"; readonly source: "thread" | "global" };

/**
 * Effective tool-call display state derived from `toolCallVisibility` and
 * `expandToolCallsByDefault`. When tool calls are hidden ("hideAll" or "zen"),
 * tool-call auto-expansion is structurally unrepresentable.
 */
export type ResolvedToolCallDisplay =
  | { readonly _tag: "zen" }
  | { readonly _tag: "hidden" }
  | {
      readonly _tag: "visible";
      readonly filter: "all" | "failuresOnly";
      readonly expandByDefault: boolean;
    };

/**
 * Complete work-log display ADT combining tool calls and thinking traces.
 * Tool-call visibility and thinking visibility are independent, explicit states:
 * Zen hides tool calls and intermediate replies, while thinking traces independently
 * obey `thinking._tag` ("hidden" | "collapsed" | "expanded").
 */
export interface ResolvedWorkLogDisplay {
  readonly toolCalls: ResolvedToolCallDisplay;
  readonly thinking: ResolvedThinkingDisplay;
}

export function resolveGlobalThinkingVisibility(input: {
  readonly thinkingVisibility?: ThinkingVisibility | null | undefined;
  readonly toolCallVisibility?: ToolCallVisibility | undefined;
  readonly expandThinkingByDefault?: boolean | undefined;
  readonly defaultExpanded?: boolean | undefined;
}): ThinkingVisibility {
  if (input.thinkingVisibility !== undefined && input.thinkingVisibility !== null) {
    return input.thinkingVisibility;
  }
  if (input.toolCallVisibility === "zen") {
    return "hidden";
  }
  const expanded = input.expandThinkingByDefault ?? input.defaultExpanded ?? false;
  return expanded ? "expanded" : "collapsed";
}

export function resolveThreadThinkingDisplay(
  preference: ThreadThinkingPreference,
  globalVisibility: ThinkingVisibility,
): ResolvedThinkingDisplay {
  if (preference._tag === "override" && preference.visibility !== globalVisibility) {
    return { _tag: preference.visibility, source: "thread" };
  }
  return { _tag: globalVisibility, source: "global" };
}

export function resolveThreadToolCallExpansion(
  preference: ThreadToolCallExpansionPreference,
  globalExpanded: boolean,
): ResolvedToolCallExpansion {
  if (preference._tag === "override" && preference.expanded !== globalExpanded) {
    return { expanded: preference.expanded, source: "thread" };
  }
  return { expanded: globalExpanded, source: "global" };
}

export function resolveThreadInlineAssetsExpansion(
  preference: ThreadInlineAssetsPreference,
  globalExpanded: boolean,
): ResolvedInlineAssetsExpansion {
  if (preference._tag === "override" && preference.expanded !== globalExpanded) {
    return { expanded: preference.expanded, source: "thread" };
  }
  return { expanded: globalExpanded, source: "global" };
}

export function resolveToolCallDisplay(
  toolCallVisibility: ToolCallVisibility = "showAll",
  expandToolCallsByDefault = false,
): ResolvedToolCallDisplay {
  switch (toolCallVisibility) {
    case "zen":
      return { _tag: "zen" };
    case "hideAll":
      return { _tag: "hidden" };
    case "hideSuccessful":
      return { _tag: "visible", filter: "failuresOnly", expandByDefault: expandToolCallsByDefault };
    case "showAll":
      return { _tag: "visible", filter: "all", expandByDefault: expandToolCallsByDefault };
  }
}

export function resolveWorkLogDisplay(input: {
  readonly toolCallVisibility?: ToolCallVisibility | undefined;
  readonly thinkingVisibility?: ThinkingVisibility | null | undefined;
  readonly expandThinkingByDefault?: boolean | undefined;
  readonly expandToolCallsByDefault?: boolean | undefined;
  readonly defaultThinkingExpanded?: boolean | undefined;
  readonly threadThinkingPreference?: ThreadThinkingPreference | undefined;
  readonly threadToolCallExpansionPreference?: ThreadToolCallExpansionPreference | undefined;
}): ResolvedWorkLogDisplay {
  const toolCallVisibility = input.toolCallVisibility ?? "showAll";
  const globalThinking = resolveGlobalThinkingVisibility({
    thinkingVisibility: input.thinkingVisibility,
    toolCallVisibility,
    expandThinkingByDefault: input.expandThinkingByDefault,
    defaultExpanded: input.defaultThinkingExpanded,
  });
  const effectiveToolCallsExpanded = resolveThreadToolCallExpansion(
    input.threadToolCallExpansionPreference ?? { _tag: "inherit" },
    input.expandToolCallsByDefault ?? false,
  ).expanded;
  return {
    toolCalls: resolveToolCallDisplay(toolCallVisibility, effectiveToolCallsExpanded),
    thinking: resolveThreadThinkingDisplay(
      input.threadThinkingPreference ?? { _tag: "inherit" },
      globalThinking,
    ),
  };
}

export function isThinkingShown(display: ResolvedThinkingDisplay): boolean {
  return display._tag !== "hidden";
}

export function isThinkingExpandedByDefault(display: ResolvedThinkingDisplay): boolean {
  return display._tag === "expanded";
}

export function shouldExpandToolCallsByDefault(display: ResolvedToolCallDisplay): boolean {
  return display._tag === "visible" && display.expandByDefault;
}

export function shouldAutoExpandWorkContainer(
  display: ResolvedWorkLogDisplay,
  contents: {
    readonly hasNonReasoningWork: boolean;
    readonly hasExpandableReasoning: boolean;
  },
): boolean {
  if (shouldExpandToolCallsByDefault(display.toolCalls) && contents.hasNonReasoningWork) {
    return true;
  }
  return isThinkingExpandedByDefault(display.thinking) && contents.hasExpandableReasoning;
}

/**
 * Primary click transition for quick toggles (e.g. Thread Details button):
 * - "expanded" -> "collapsed"
 * - "collapsed" -> "expanded"
 * - "hidden" -> "expanded" (immediately reveals thinking traces)
 */
export function toggleThinkingVisibility(current: ThinkingVisibility): ThinkingVisibility {
  switch (current) {
    case "expanded":
      return "collapsed";
    case "collapsed":
    case "hidden":
      return "expanded";
  }
}

/**
 * Normalize legacy boolean overrides persisted before ThinkingVisibility existed.
 */
export function decodeStoredThinkingVisibility(value: unknown): ThinkingVisibility | undefined {
  if (value === "hidden" || value === "collapsed" || value === "expanded") return value;
  if (typeof value === "boolean") return value ? "expanded" : "collapsed";
  return undefined;
}
