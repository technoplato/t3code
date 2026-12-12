import {
  resolveGlobalThinkingVisibility,
  resolveThreadThinkingDisplay,
  resolveThreadToolCallExpansion,
  resolveToolCallDisplay,
  shouldExpandToolCallsByDefault,
  toggleThinkingVisibility,
} from "@t3tools/client-runtime/work-log/thinking-visibility";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { ThinkingVisibility } from "@t3tools/contracts/settings";
import { msg, T, useGT, useMessages } from "gt-react";
import { BrainIcon, ChevronDownIcon, WrenchIcon } from "lucide-react";

import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import {
  setGlobalThinkingVisibility,
  useThreadThinkingPreference,
  useThreadThinkingStore,
} from "../../threadThinkingStore";
import {
  setGlobalToolCallsExpanded,
  useThreadToolCallExpansionPreference,
  useThreadToolCallStore,
} from "../../threadToolCallStore";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS,
} from "./threadDetailsPanelStyles";

const THINKING_VISIBILITY_LABELS: Record<ThinkingVisibility, string> = {
  expanded: msg("Expanded", { $context: "thinking visibility state" }),
  collapsed: msg("Collapsed", { $context: "thinking visibility state" }),
  hidden: msg("Hidden", { $context: "thinking visibility state" }),
};

const THINKING_VISIBILITY_ORDER: ReadonlyArray<ThinkingVisibility> = [
  "expanded",
  "collapsed",
  "hidden",
];

export function ThreadDetailsThinking({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const messages = useMessages();
  const toolCallVisibility = useClientSettings((settings) => settings.toolCallVisibility);
  const storedThinkingVisibility = useClientSettings((settings) => settings.thinkingVisibility);
  const storedExpandThinking = useClientSettings((settings) => settings.expandThinkingByDefault);
  const storedExpandToolCalls = useClientSettings((settings) => settings.expandToolCallsByDefault);
  const globalVisibility = resolveGlobalThinkingVisibility({
    thinkingVisibility: storedThinkingVisibility,
    toolCallVisibility,
    expandThinkingByDefault: storedExpandThinking,
  });
  const threadPreference = useThreadThinkingPreference(threadRef);
  const resolved = resolveThreadThinkingDisplay(threadPreference, globalVisibility);
  const effectiveVisibility = resolved._tag;
  const hasOverride = resolved.source === "thread";
  const setThreadThinkingVisibility = useThreadThinkingStore(
    (state) => state.setThreadThinkingVisibility,
  );
  const resetThreadThinkingVisibility = useThreadThinkingStore(
    (state) => state.resetThreadThinkingVisibility,
  );

  const globalToolCallsExpanded = shouldExpandToolCallsByDefault(
    resolveToolCallDisplay(toolCallVisibility, storedExpandToolCalls),
  );
  const threadToolCallPreference = useThreadToolCallExpansionPreference(threadRef);
  const resolvedToolCalls = resolveThreadToolCallExpansion(
    threadToolCallPreference,
    globalToolCallsExpanded,
  );
  const effectiveToolCallsExpanded = resolvedToolCalls.expanded;
  const hasToolCallOverride = resolvedToolCalls.source === "thread";
  const setThreadToolCallsExpanded = useThreadToolCallStore(
    (state) => state.setThreadToolCallsExpanded,
  );
  const resetThreadToolCallsExpanded = useThreadToolCallStore(
    (state) => state.resetThreadToolCallsExpanded,
  );
  const toolCallsVisible = toolCallVisibility !== "hideAll" && toolCallVisibility !== "zen";

  const handlePrimaryClick = () => {
    setThreadThinkingVisibility(
      threadRef,
      toggleThinkingVisibility(effectiveVisibility),
      globalVisibility,
    );
  };

  const handleToolCallsPrimaryClick = () => {
    setThreadToolCallsExpanded(threadRef, !effectiveToolCallsExpanded, globalToolCallsExpanded);
  };

  const toolCallsExpandedLabel = gt("Expanded", { $context: "tool call expansion state" });
  const toolCallsCollapsedLabel = gt("Collapsed", { $context: "tool call expansion state" });
  const toolCallsStateLabel = effectiveToolCallsExpanded
    ? toolCallsExpandedLabel
    : toolCallsCollapsedLabel;
  const toolCallsGlobalLabel = globalToolCallsExpanded
    ? toolCallsExpandedLabel
    : toolCallsCollapsedLabel;
  const toolCallsTooltipText = effectiveToolCallsExpanded
    ? hasToolCallOverride
      ? gt("Expanded in this thread (global: {global}). Click to collapse.", {
          global: toolCallsGlobalLabel,
        })
      : gt("Expanded by default (global: {global}). Click to collapse in this thread.", {
          global: toolCallsGlobalLabel,
        })
    : hasToolCallOverride
      ? gt("Collapsed in this thread (global: {global}). Click to expand.", {
          global: toolCallsGlobalLabel,
        })
      : gt("Collapsed by default (global: {global}). Click to expand in this thread.", {
          global: toolCallsGlobalLabel,
        });

  const stateLabel = messages(THINKING_VISIBILITY_LABELS[effectiveVisibility]);
  const globalLabel = messages(THINKING_VISIBILITY_LABELS[globalVisibility]);
  const tooltipText =
    effectiveVisibility === "expanded"
      ? hasOverride
        ? gt("Expanded in this thread (global: {global}). Click to collapse.", {
            global: globalLabel,
          })
        : gt("Expanded by default (global: {global}). Click to collapse in this thread.", {
            global: globalLabel,
          })
      : effectiveVisibility === "collapsed"
        ? hasOverride
          ? gt("Collapsed in this thread (global: {global}). Click to expand.", {
              global: globalLabel,
            })
          : gt("Collapsed by default (global: {global}). Click to expand in this thread.", {
              global: globalLabel,
            })
        : hasOverride
          ? gt("Hidden in this thread (global: {global}). Click to expand.", {
              global: globalLabel,
            })
          : gt("Hidden by default (global: {global}). Click to expand in this thread.", {
              global: globalLabel,
            });

  return (
    <ThreadDetailsSection
      headingId="thread-details-thinking-heading"
      title={gt("Thinking")}
      showHeading={false}
    >
      <div className="flex flex-col">
        <div className={THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS}>
          <Tooltip>
            <TooltipTrigger
              render={
                <ThreadDetailsControl
                  size="sm"
                  variant="ghost"
                  part="primary"
                  panel
                  aria-pressed={effectiveVisibility === "expanded"}
                  onClick={handlePrimaryClick}
                />
              }
            >
              <BrainIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
              <span className={cn("truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
                <T>Thinking</T>
              </span>
              <span
                className={cn(
                  "ms-auto shrink-0 text-xs tabular-nums",
                  effectiveVisibility === "expanded"
                    ? "font-medium text-foreground/80"
                    : "text-muted-foreground",
                )}
              >
                {stateLabel}
              </span>
            </TooltipTrigger>
            <TooltipPopup side="left" sideOffset={16}>
              {tooltipText}
            </TooltipPopup>
          </Tooltip>
          <span aria-hidden="true" className={THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS} />
          <Menu>
            <MenuTrigger
              render={
                <ThreadDetailsControl
                  size="sm"
                  variant="ghost"
                  part="secondary"
                  panel
                  aria-label={gt("Thinking visibility options")}
                />
              }
            >
              <ChevronDownIcon className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end" side="bottom">
              <MenuGroup>
                <MenuGroupLabel>
                  <T>This thread</T>
                </MenuGroupLabel>
                {THINKING_VISIBILITY_ORDER.map((value) => (
                  <MenuCheckboxItem
                    key={`thread:${value}`}
                    checked={effectiveVisibility === value}
                    onCheckedChange={(checked) => {
                      if (checked) {
                        setThreadThinkingVisibility(threadRef, value, globalVisibility);
                      }
                    }}
                  >
                    {messages(THINKING_VISIBILITY_LABELS[value])}
                  </MenuCheckboxItem>
                ))}
                {hasOverride ? (
                  <MenuItem onClick={() => resetThreadThinkingVisibility(threadRef)}>
                    <T>Follow global default</T>
                  </MenuItem>
                ) : null}
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>
                  <T>Global default</T>
                </MenuGroupLabel>
                {THINKING_VISIBILITY_ORDER.map((value) => (
                  <MenuCheckboxItem
                    key={`global:${value}`}
                    checked={globalVisibility === value}
                    onCheckedChange={(checked) => {
                      if (checked) {
                        setGlobalThinkingVisibility(value, threadRef);
                      }
                    }}
                  >
                    {messages(THINKING_VISIBILITY_LABELS[value])}
                  </MenuCheckboxItem>
                ))}
              </MenuGroup>
            </MenuPopup>
          </Menu>
        </div>
        {toolCallsVisible ? (
          <div className={THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS}>
            <Tooltip>
              <TooltipTrigger
                render={
                  <ThreadDetailsControl
                    size="sm"
                    variant="ghost"
                    part="primary"
                    panel
                    aria-pressed={effectiveToolCallsExpanded}
                    onClick={handleToolCallsPrimaryClick}
                  />
                }
              >
                <WrenchIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
                <span className={cn("truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
                  <T>Tool calls</T>
                </span>
                <span
                  className={cn(
                    "ms-auto shrink-0 text-xs tabular-nums",
                    effectiveToolCallsExpanded
                      ? "font-medium text-foreground/80"
                      : "text-muted-foreground",
                  )}
                >
                  {toolCallsStateLabel}
                </span>
              </TooltipTrigger>
              <TooltipPopup side="left" sideOffset={16}>
                {toolCallsTooltipText}
              </TooltipPopup>
            </Tooltip>
            <span aria-hidden="true" className={THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS} />
            <Menu>
              <MenuTrigger
                render={
                  <ThreadDetailsControl
                    size="sm"
                    variant="ghost"
                    part="secondary"
                    panel
                    aria-label={gt("Tool call expansion options")}
                  />
                }
              >
                <ChevronDownIcon className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} aria-hidden />
              </MenuTrigger>
              <MenuPopup align="end" side="bottom">
                <MenuGroup>
                  <MenuGroupLabel>
                    <T>This thread</T>
                  </MenuGroupLabel>
                  <MenuCheckboxItem
                    checked={effectiveToolCallsExpanded}
                    onCheckedChange={(checked) => {
                      if (checked) {
                        setThreadToolCallsExpanded(threadRef, true, globalToolCallsExpanded);
                      }
                    }}
                  >
                    {toolCallsExpandedLabel}
                  </MenuCheckboxItem>
                  <MenuCheckboxItem
                    checked={!effectiveToolCallsExpanded}
                    onCheckedChange={(checked) => {
                      if (checked) {
                        setThreadToolCallsExpanded(threadRef, false, globalToolCallsExpanded);
                      }
                    }}
                  >
                    {toolCallsCollapsedLabel}
                  </MenuCheckboxItem>
                  {hasToolCallOverride ? (
                    <MenuItem onClick={() => resetThreadToolCallsExpanded(threadRef)}>
                      <T>Follow global default</T>
                    </MenuItem>
                  ) : null}
                </MenuGroup>
                <MenuSeparator />
                <MenuGroup>
                  <MenuGroupLabel>
                    <T>Global default</T>
                  </MenuGroupLabel>
                  <MenuCheckboxItem
                    checked={globalToolCallsExpanded}
                    onCheckedChange={(checked) => {
                      if (checked) {
                        setGlobalToolCallsExpanded(true, threadRef);
                      }
                    }}
                  >
                    {toolCallsExpandedLabel}
                  </MenuCheckboxItem>
                  <MenuCheckboxItem
                    checked={!globalToolCallsExpanded}
                    onCheckedChange={(checked) => {
                      if (checked) {
                        setGlobalToolCallsExpanded(false, threadRef);
                      }
                    }}
                  >
                    {toolCallsCollapsedLabel}
                  </MenuCheckboxItem>
                </MenuGroup>
              </MenuPopup>
            </Menu>
          </div>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
