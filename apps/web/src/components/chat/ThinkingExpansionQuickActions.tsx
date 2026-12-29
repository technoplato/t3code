import type { ThinkingVisibility } from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";
import { FoldVerticalIcon, UnfoldVerticalIcon } from "lucide-react";
import { use, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { TimelineRowCtx } from "./timelineRowContext";

const stopPropagation = (
  event: MouseEvent<HTMLElement> | PointerEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
) => {
  event.stopPropagation();
};

const segmentButtonClassName =
  "inline-flex h-5 cursor-pointer items-center gap-1 px-1.5 text-2xs font-medium text-muted-foreground transition-colors hover:bg-black/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.1]";

export function ThinkingExpansionQuickActions({
  currentlyExpanded,
}: {
  readonly currentlyExpanded?: boolean | undefined;
} = {}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const {
    thinkingVisibility,
    globalThinkingVisibility,
    onSetThreadThinkingVisibility,
    onSetGlobalThinkingVisibility,
  } = ctx;

  if (!onSetThreadThinkingVisibility || !onSetGlobalThinkingVisibility) return null;

  const isExpanded = currentlyExpanded ?? thinkingVisibility === "expanded";
  const targetVisibility: ThinkingVisibility = isExpanded ? "collapsed" : "expanded";
  const targetExpanded = targetVisibility === "expanded";
  const showGlobalAction = globalThinkingVisibility !== targetVisibility;
  const Icon = targetExpanded ? UnfoldVerticalIcon : FoldVerticalIcon;
  const threadActionLabel = targetExpanded
    ? gt`Expand thinking in this thread by default`
    : gt`Collapse thinking in this thread by default`;
  const globalActionLabel = targetExpanded
    ? gt`Expand thinking globally by default`
    : gt`Collapse thinking globally by default`;

  return (
    <div
      className="ms-auto inline-flex shrink-0 items-center overflow-hidden rounded-md border border-border/60 bg-background/70 opacity-75 transition-opacity group-hover/timeline-row:opacity-100 group-focus-within/timeline-row:opacity-100 hover:opacity-100"
      data-thinking-quick-actions
      onClick={stopPropagation}
      onPointerDown={stopPropagation}
      onKeyDown={stopPropagation}
    >
      {showGlobalAction ? (
        <>
          <span
            aria-hidden="true"
            className="inline-flex h-5 items-center gap-1 px-1.5 text-2xs text-muted-foreground/80"
          >
            <Icon className="size-3 shrink-0" />
            {targetExpanded ? (
              <T context="thinking quick action prefix">Expand</T>
            ) : (
              <T context="thinking quick action prefix">Collapse</T>
            )}
          </span>
          <span aria-hidden="true" className="h-3 w-px shrink-0 bg-border/60" />
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className={segmentButtonClassName}
                  aria-label={threadActionLabel}
                  onClick={() => onSetThreadThinkingVisibility(targetVisibility)}
                />
              }
            >
              <T context="thinking quick action scope">Thread</T>
            </TooltipTrigger>
            <TooltipPopup side="top">{threadActionLabel}</TooltipPopup>
          </Tooltip>
          <span aria-hidden="true" className="h-3 w-px shrink-0 bg-border/60" />
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className={segmentButtonClassName}
                  aria-label={globalActionLabel}
                  onClick={() => onSetGlobalThinkingVisibility(targetVisibility)}
                />
              }
            >
              <T context="thinking quick action scope">Global</T>
            </TooltipTrigger>
            <TooltipPopup side="top">{globalActionLabel}</TooltipPopup>
          </Tooltip>
        </>
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className={segmentButtonClassName}
                aria-label={threadActionLabel}
                onClick={() => onSetThreadThinkingVisibility(targetVisibility)}
              />
            }
          >
            <Icon className="size-3 shrink-0" aria-hidden />
            {targetExpanded ? <T>Expand in thread</T> : <T>Collapse in thread</T>}
          </TooltipTrigger>
          <TooltipPopup side="top">{threadActionLabel}</TooltipPopup>
        </Tooltip>
      )}
    </div>
  );
}
