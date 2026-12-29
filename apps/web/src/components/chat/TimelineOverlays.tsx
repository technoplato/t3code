import { T, useGT } from "gt-react";
import { ArrowDownToLineIcon, ChevronDownIcon, ChevronUpIcon, PaperclipIcon } from "lucide-react";

import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function WorkspaceFileDropOverlay() {
  return (
    <div
      className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/60 bg-primary/[0.035]"
      data-chat-workspace-drop-overlay="true"
    >
      <div
        role="status"
        className="flex items-center gap-2 rounded-full border border-primary/25 bg-background/95 px-4 py-2.5 text-sm font-medium text-foreground shadow-lg"
      >
        <PaperclipIcon className="size-4 text-primary" aria-hidden="true" />
        <T>Drop files to attach</T>
      </div>
    </div>
  );
}

/**
 * Sits `bottom` pixels up, clear of the composer and its attached banners. Provides desktop
 * Previous / Next message steppers (parity with mobile) alongside "Scroll to end" when detached
 * from the bottom of the timeline.
 */
export function ScrollToEndButton(props: {
  readonly bottom: number;
  readonly summary: string | null;
  readonly showScrollToEnd?: boolean;
  readonly onScrollToEnd: () => void;
  readonly showMessageNavigation?: boolean;
  readonly canStepNext?: boolean;
  readonly previousShortcutLabel?: string | null;
  readonly nextShortcutLabel?: string | null;
  readonly onPreviousMessage?: () => void;
  readonly onNextMessage?: () => void;
}) {
  const gt = useGT();
  const showScrollToEnd = props.showScrollToEnd ?? true;
  const showMessageNav =
    props.showMessageNavigation === true &&
    props.onPreviousMessage !== undefined &&
    props.onNextMessage !== undefined;
  const canStepNext = props.canStepNext ?? showScrollToEnd;

  if (!showScrollToEnd && !showMessageNav) return null;

  return (
    <div
      className="chat-scroll-to-bottom pointer-events-none absolute z-30 flex select-none items-center justify-center gap-1.5 py-1.5"
      style={{ bottom: props.bottom }}
    >
      {showMessageNav ? (
        <div
          data-timeline-message-nav="true"
          role="group"
          aria-label={gt`Message navigation`}
          className="pointer-events-auto inline-flex items-center rounded-full border border-border/75 bg-background/85 p-0.5 shadow-xs backdrop-blur-md"
        >
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={gt`Previous message`}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={props.onPreviousMessage}
                />
              }
            >
              <ChevronUpIcon className="size-3.5" />
            </TooltipTrigger>
            <TooltipPopup side="top">
              <span className="inline-flex items-center gap-1.5">
                <span>{gt`Previous message`}</span>
                {props.previousShortcutLabel ? <Kbd>{props.previousShortcutLabel}</Kbd> : null}
              </span>
            </TooltipPopup>
          </Tooltip>
          <span aria-hidden="true" className="h-3.5 w-px bg-border/70" />
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-muted"
                  disabled={!canStepNext}
                  aria-label={gt`Next message`}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={props.onNextMessage}
                />
              }
            >
              <ChevronDownIcon className="size-3.5" />
            </TooltipTrigger>
            <TooltipPopup side="top">
              <span className="inline-flex items-center gap-1.5">
                <span>{gt`Next message`}</span>
                {props.nextShortcutLabel ? <Kbd>{props.nextShortcutLabel}</Kbd> : null}
              </span>
            </TooltipPopup>
          </Tooltip>
        </div>
      ) : null}

      {showScrollToEnd ? (
        <Button
          data-scroll-to-end="true"
          onPointerDown={(event) => event.preventDefault()}
          onClick={props.onScrollToEnd}
          className="pointer-events-auto"
          size="xs"
          variant="glass"
        >
          <ArrowDownToLineIcon className="size-3.5" />
          <T>Scroll to end</T>
          {props.summary === null ? null : (
            <span className="text-muted-foreground">
              <span aria-hidden>· </span>
              {props.summary}
            </span>
          )}
        </Button>
      ) : null}
    </div>
  );
}
