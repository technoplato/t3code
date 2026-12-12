import { T, useGT } from "gt-react";
import { FoldVerticalIcon, UnfoldVerticalIcon } from "lucide-react";
import { use, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";

import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { TimelineRowCtx } from "./timelineRowContext";

const stopPropagation = (
  event: MouseEvent<HTMLElement> | PointerEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
) => {
  event.stopPropagation();
};

const segmentButtonClassName =
  "inline-flex h-5 cursor-pointer items-center gap-1 px-1.5 text-2xs font-medium text-muted-foreground transition-colors hover:bg-black/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.1]";

export function ToolCallExpansionQuickActions({
  currentlyExpanded,
}: {
  readonly currentlyExpanded?: boolean | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const {
    expandToolCallsByDefault,
    globalExpandToolCallsByDefault,
    onSetThreadToolCallsExpanded,
    onSetGlobalToolCallsExpanded,
  } = ctx;

  if (!onSetThreadToolCallsExpanded || !onSetGlobalToolCallsExpanded) return null;

  const isExpanded = currentlyExpanded ?? expandToolCallsByDefault;
  const targetExpanded = !isExpanded;
  const showGlobalAction = globalExpandToolCallsByDefault !== targetExpanded;
  const Icon = targetExpanded ? UnfoldVerticalIcon : FoldVerticalIcon;
  const threadActionLabel = targetExpanded
    ? gt("Expand tool calls in this thread by default")
    : gt("Collapse tool calls in this thread by default");
  const globalActionLabel = targetExpanded
    ? gt("Expand tool calls globally by default")
    : gt("Collapse tool calls globally by default");

  return (
    <div
      className={cn(
        "inline-flex shrink-0 items-center overflow-hidden rounded-md border border-border/60 bg-background/70 transition-opacity hover:opacity-100",
        isExpanded
          ? "opacity-75 group-hover/timeline-row:opacity-100 group-focus-within/timeline-row:opacity-100"
          : "pointer-events-none absolute opacity-0 group-hover/timeline-row:pointer-events-auto group-hover/timeline-row:static group-hover/timeline-row:opacity-100 group-focus-within/timeline-row:pointer-events-auto group-focus-within/timeline-row:static group-focus-within/timeline-row:opacity-100",
      )}
      data-tool-call-quick-actions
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
              <T context="tool call quick action prefix">Expand</T>
            ) : (
              <T context="tool call quick action prefix">Collapse</T>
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
                  onClick={() => onSetThreadToolCallsExpanded(targetExpanded)}
                />
              }
            >
              <T context="tool call quick action scope">Thread</T>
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
                  onClick={() => onSetGlobalToolCallsExpanded(targetExpanded)}
                />
              }
            >
              <T context="tool call quick action scope">Global</T>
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
                onClick={() => onSetThreadToolCallsExpanded(targetExpanded)}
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
