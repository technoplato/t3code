import {
  captainFailedText,
  captainFoldText,
  captainMoreText,
  captainPreviewLineLabel,
  captainThreadsText,
  type CaptainPreview,
  type CaptainPreviewLine,
} from "@t3tools/client-runtime/state/captain";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ChevronDownIcon, TriangleAlertIcon } from "lucide-react";
import { useMessages } from "gt-react";
import type { MouseEvent } from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const LINE_TONE: Record<CaptainPreviewLine["state"], { dot: string; label: string }> = {
  "needs-you": { dot: "bg-warning", label: "text-warning-foreground" },
  working: { dot: "bg-info", label: "text-muted-foreground" },
  waiting: { dot: "bg-muted-foreground/50", label: "text-muted-foreground" },
  failed: { dot: "bg-destructive", label: "text-destructive" },
};

const BUTTON_CLASS_NAME =
  "cursor-pointer rounded-sm text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

// The row is a button as well, and its click opens the captain.
const only = (run: () => void) => (event: MouseEvent) => {
  event.preventDefault();
  event.stopPropagation();
  run();
};

/** The threads a captain has going, each a line that opens it. Every line is 20px high. */
export function CaptainThreadLines(props: {
  preview: CaptainPreview;
  onOpen: (thread: ScopedThreadRef) => void;
  onShowAll: () => void;
}) {
  const messages = useMessages();
  const { lines, more } = props.preview;
  return (
    <div className="mt-0.5" data-testid="captain-thread-lines">
      {lines.map((line) => {
        const ref = scopeThreadRef(line.environmentId, line.threadId);
        const tone = LINE_TONE[line.state];
        return (
          <button
            key={scopedThreadKey(ref)}
            type="button"
            onClick={only(() => props.onOpen(ref))}
            className={cn(
              BUTTON_CLASS_NAME,
              "flex h-5 w-full min-w-0 items-center gap-1.5 text-start text-sidebar-foreground/75",
            )}
          >
            <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", tone.dot)} />
            <span className="min-w-0 flex-1 truncate" dir={textDirection(line.title)}>
              {line.title}
            </span>
            <span className={cn("shrink-0", tone.label)}>
              {captainPreviewLineLabel(line, messages)}
            </span>
          </button>
        );
      })}
      {more > 0 ? (
        <button
          type="button"
          onClick={only(props.onShowAll)}
          className={cn(
            BUTTON_CLASS_NAME,
            "flex h-5 items-center ps-3 text-muted-foreground tabular-nums",
          )}
        >
          {captainMoreText(more, messages)}
        </button>
      ) : null}
    </div>
  );
}

/** How many threads a captain has, which opens its list, and the chevron that folds its lines. */
export function CaptainThreadsControl(props: {
  preview: CaptainPreview;
  folded: boolean;
  onShowAll: () => void;
  onToggle: () => void;
}) {
  const messages = useMessages();
  const foldLabel = captainFoldText(props.preview, props.folded, messages);
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      {props.folded && props.preview.failed > 0 ? (
        <SharedTooltipTrigger
          side="top"
          label={captainFailedText(props.preview.failed, messages)}
          render={
            <span
              role="img"
              aria-label={captainFailedText(props.preview.failed, messages)}
              className="inline-flex text-destructive"
            />
          }
        >
          <TriangleAlertIcon aria-hidden className="size-3" />
        </SharedTooltipTrigger>
      ) : null}
      {props.preview.total > 0 ? (
        <button
          type="button"
          onClick={only(props.onShowAll)}
          className={cn(BUTTON_CLASS_NAME, "text-secondary-label tabular-nums")}
        >
          {captainThreadsText(props.preview.total, messages)}
        </button>
      ) : null}
      {props.preview.lines.length > 0 ? (
        <SharedTooltipTrigger
          side="top"
          label={foldLabel}
          render={
            <button
              type="button"
              aria-label={foldLabel}
              aria-expanded={!props.folded}
              onClick={only(props.onToggle)}
              className={cn(BUTTON_CLASS_NAME, "text-icon-muted")}
            />
          }
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3.5", props.folded && "-rotate-90 rtl:rotate-90")}
          />
        </SharedTooltipTrigger>
      ) : null}
    </span>
  );
}
