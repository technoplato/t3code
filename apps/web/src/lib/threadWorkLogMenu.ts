import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  resolveGlobalThinkingVisibility,
  resolveThreadInlineAssetsExpansion,
  resolveThreadThinkingDisplay,
  resolveThreadToolCallExpansion,
  resolveToolCallDisplay,
  shouldExpandToolCallsByDefault,
} from "@t3tools/client-runtime/work-log/thinking-visibility";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThinkingVisibility } from "@t3tools/contracts/settings";

import type {
  ThreadActionMenuId,
  ThreadActionMenuState,
} from "../components/threadActionMenu.logic";
import { getClientSettings } from "../hooks/useSettings";
import { setGlobalThinkingVisibility, useThreadThinkingStore } from "../threadThinkingStore";
import { setGlobalToolCallsExpanded, useThreadToolCallStore } from "../threadToolCallStore";
import {
  setGlobalInlineAssetsExpanded,
  useThreadInlineAssetsStore,
} from "../threadInlineAssetsStore";

function isThinkingVisibility(value: string): value is ThinkingVisibility {
  return value === "expanded" || value === "collapsed" || value === "hidden";
}

export function readThreadWorkLogMenuState(
  threadRef: ScopedThreadRef,
): Pick<ThreadActionMenuState, "thinkingMenu" | "toolCallsMenu" | "inlineAssetsMenu"> {
  const settings = getClientSettings();
  const threadKey = scopedThreadKey(threadRef);

  const globalThinking = resolveGlobalThinkingVisibility({
    thinkingVisibility: settings.thinkingVisibility,
    toolCallVisibility: settings.toolCallVisibility,
    expandThinkingByDefault: settings.expandThinkingByDefault,
  });
  const storedThinkingOverride = useThreadThinkingStore.getState().overrideByThreadKey[threadKey];
  const resolvedThinking = resolveThreadThinkingDisplay(
    storedThinkingOverride === undefined
      ? { _tag: "inherit" }
      : { _tag: "override", visibility: storedThinkingOverride },
    globalThinking,
  );

  const globalToolCallsExpanded = shouldExpandToolCallsByDefault(
    resolveToolCallDisplay(settings.toolCallVisibility, settings.expandToolCallsByDefault),
  );
  const storedToolCallsOverride = useThreadToolCallStore.getState().overrideByThreadKey[threadKey];
  const resolvedToolCalls = resolveThreadToolCallExpansion(
    storedToolCallsOverride === undefined
      ? { _tag: "inherit" }
      : { _tag: "override", expanded: storedToolCallsOverride },
    globalToolCallsExpanded,
  );

  const globalInlineAssetsExpanded = settings.expandInlineAssetsByDefault;
  const storedInlineAssetsOverride =
    useThreadInlineAssetsStore.getState().overrideByThreadKey[threadKey];
  const resolvedInlineAssets = resolveThreadInlineAssetsExpansion(
    storedInlineAssetsOverride === undefined
      ? { _tag: "inherit" }
      : { _tag: "override", expanded: storedInlineAssetsOverride },
    globalInlineAssetsExpanded,
  );

  return {
    thinkingMenu: {
      effective: resolvedThinking._tag,
      global: globalThinking,
      hasOverride: resolvedThinking.source === "thread",
    },
    ...(settings.toolCallVisibility !== "hideAll" && settings.toolCallVisibility !== "zen"
      ? {
          toolCallsMenu: {
            effectiveExpanded: resolvedToolCalls.expanded,
            globalExpanded: globalToolCallsExpanded,
            hasOverride: resolvedToolCalls.source === "thread",
          },
        }
      : {}),
    inlineAssetsMenu: {
      effectiveExpanded: resolvedInlineAssets.expanded,
      globalExpanded: globalInlineAssetsExpanded,
      hasOverride: resolvedInlineAssets.source === "thread",
    },
  };
}

export function handleThreadWorkLogMenuAction(
  action: ThreadActionMenuId,
  threadRef: ScopedThreadRef,
): boolean {
  if (action === "thinking:thread:reset") {
    useThreadThinkingStore.getState().resetThreadThinkingVisibility(threadRef);
    return true;
  }
  if (action.startsWith("thinking:thread:")) {
    const value = action.slice("thinking:thread:".length);
    if (!isThinkingVisibility(value)) return false;
    const settings = getClientSettings();
    const globalThinking = resolveGlobalThinkingVisibility({
      thinkingVisibility: settings.thinkingVisibility,
      toolCallVisibility: settings.toolCallVisibility,
      expandThinkingByDefault: settings.expandThinkingByDefault,
    });
    useThreadThinkingStore.getState().setThreadThinkingVisibility(threadRef, value, globalThinking);
    return true;
  }
  if (action.startsWith("thinking:global:")) {
    const value = action.slice("thinking:global:".length);
    if (!isThinkingVisibility(value)) return false;
    setGlobalThinkingVisibility(value, threadRef);
    return true;
  }
  if (action === "tool-calls:thread:reset") {
    useThreadToolCallStore.getState().resetThreadToolCallsExpanded(threadRef);
    return true;
  }
  if (action === "tool-calls:thread:expanded" || action === "tool-calls:thread:collapsed") {
    const settings = getClientSettings();
    const globalExpanded = shouldExpandToolCallsByDefault(
      resolveToolCallDisplay(settings.toolCallVisibility, settings.expandToolCallsByDefault),
    );
    useThreadToolCallStore
      .getState()
      .setThreadToolCallsExpanded(
        threadRef,
        action === "tool-calls:thread:expanded",
        globalExpanded,
      );
    return true;
  }
  if (action === "tool-calls:global:expanded" || action === "tool-calls:global:collapsed") {
    setGlobalToolCallsExpanded(action === "tool-calls:global:expanded", threadRef);
    return true;
  }
  if (action === "inline-assets:thread:reset") {
    useThreadInlineAssetsStore.getState().resetThreadInlineAssetsExpanded(threadRef);
    return true;
  }
  if (action === "inline-assets:thread:expanded" || action === "inline-assets:thread:collapsed") {
    const settings = getClientSettings();
    useThreadInlineAssetsStore
      .getState()
      .setThreadInlineAssetsExpanded(
        threadRef,
        action === "inline-assets:thread:expanded",
        settings.expandInlineAssetsByDefault,
      );
    return true;
  }
  if (action === "inline-assets:global:expanded" || action === "inline-assets:global:collapsed") {
    setGlobalInlineAssetsExpanded(action === "inline-assets:global:expanded", threadRef);
    return true;
  }
  return false;
}
