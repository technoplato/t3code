import type { WorkLogScrollHeight } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import {
  createContext,
  use,
  useId,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type PointerEvent,
  type ReactNode,
} from "react";
import { cn } from "../../lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  resolveReasoningMaxHeightCss,
  setCustomWorkLogScrollHeightPx,
  useCustomWorkLogScrollHeightPx,
} from "./workLogScrollHeight";

const GroupedRows = createContext(false);

/** Groups may span virtualized timeline items. Each part owns its trailing space. */
export function WorkLogBlock({
  layout = "standalone",
  continues = false,
  children,
}: {
  layout?: "standalone" | "group-header" | "group-content";
  continues?: boolean | undefined;
  children: ReactNode;
}) {
  return (
    <div
      className={
        continues || layout === "group-header"
          ? "pb-0"
          : layout === "group-content"
            ? "pb-1"
            : "pb-2"
      }
    >
      {children}
    </div>
  );
}

export function WorkLogList({ children }: { children: ReactNode }) {
  return (
    <GroupedRows value>
      <div className="flex min-w-0 flex-col ps-4">{children}</div>
    </GroupedRows>
  );
}

type RowContent = {
  icon?: ReactNode;
  label: ReactNode;
  /** Links right after the label. They sit outside a toggle, which would hide them from assistive tech. */
  beside?: ReactNode;
  trailing?: ReactNode;
  wrapLabel?: boolean;
};

const focusRingClassName =
  "rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";

type LineProps = Omit<ComponentProps<"div">, "className" | "style" | "children">;

function WorkLogLine({
  icon,
  label,
  beside,
  trailing,
  wrapLabel,
  ...lineProps
}: RowContent & LineProps) {
  const toggleRing = lineProps.role === "button" && focusRingClassName;
  return (
    <div
      {...(beside ? {} : lineProps)}
      className={cn(
        "flex min-h-6 min-w-0 gap-1.5 text-sm leading-relaxed select-none [&_*]:select-none",
        wrapLabel ? "items-start" : "items-center",
        !beside && toggleRing,
      )}
    >
      <div
        {...(beside ? lineProps : {})}
        className={cn("flex min-w-0 items-baseline gap-1.5", beside ? toggleRing : "flex-1")}
      >
        {icon ? (
          <span className="relative min-w-6 shrink-0 leading-0">
            <span className="inline-block h-6 min-w-6 overflow-hidden align-[calc(0.5cap_-_0.75rem)]">
              <span className="flex size-full items-center justify-center">{icon}</span>
            </span>
          </span>
        ) : null}
        <div
          className={cn(
            "min-w-0 flex-1 text-secondary-label",
            // A wrapped label with no spaces still has to break, or the lane clips it unmarked.
            wrapLabel ? "wrap-anywhere" : "truncate [&_*]:whitespace-nowrap",
          )}
        >
          {label}
        </div>
      </div>
      {beside ? (
        <div className="me-auto flex max-w-1/2 shrink-0 flex-wrap items-baseline gap-x-1.5">
          {beside}
        </div>
      ) : null}
      {trailing}
    </div>
  );
}

function useRowClassName(interactive: boolean, focusable = interactive, flushEnd = false) {
  const grouped = use(GroupedRows);
  return cn(
    "group/timeline-row relative w-full min-w-0 rounded-md text-start transition-colors",
    flushEnd ? "ps-0.5 pe-0" : "px-0.5",
    grouped ? "py-0" : "py-0.5",
    interactive && "cursor-pointer",
    focusable && focusRingClassName,
  );
}

export function WorkLogButton({
  icon,
  label,
  trailing,
  wrapLabel = false,
  ...buttonProps
}: RowContent & Omit<ComponentProps<"button">, "className" | "style" | "children">) {
  const className = useRowClassName(true);
  return (
    <button {...buttonProps} type="button" className={className}>
      <WorkLogLine icon={icon} label={label} trailing={trailing} wrapLabel={wrapLabel} />
    </button>
  );
}

type RowProps = Omit<ComponentProps<"div">, "className" | "style"> & {
  toggle?: LineProps | undefined;
  /** Inline-end actions placed outside the row toggle, flush with the row's inline-end edge. */
  inlineActions?: ReactNode;
};

/**
 * Div disclosure permits selectable detail and nested actions. `toggle` goes on
 * the header line only: assistive tech hides a button's children.
 */
export function WorkLogRow({
  icon,
  label,
  beside,
  trailing,
  inlineActions,
  wrapLabel = false,
  toggle,
  children,
  ...rowProps
}: RowContent & RowProps) {
  const hasInlineActions =
    inlineActions !== undefined && inlineActions !== null && inlineActions !== false;
  const className = useRowClassName(rowProps.onClick !== undefined, false, hasInlineActions);
  const detailsId = useId();
  const line = (
    <WorkLogLine
      aria-controls={toggle ? detailsId : undefined}
      {...toggle}
      icon={icon}
      label={label}
      beside={beside}
      trailing={trailing}
      wrapLabel={wrapLabel}
    />
  );
  return (
    <div {...rowProps} className={className}>
      {hasInlineActions ? (
        <div
          className={cn(
            "flex min-h-6 w-full min-w-0 gap-1.5",
            wrapLabel ? "items-start" : "items-center",
          )}
        >
          <div className="min-w-0 flex-1">{line}</div>
          {inlineActions}
        </div>
      ) : (
        line
      )}
      {toggle ? <div id={detailsId}>{children}</div> : children}
    </div>
  );
}

const LIVE_EDGE_PX = 4;

export function WorkLogResizeHandle({
  getTargetElement,
  offsetPx = 0,
  className,
}: {
  getTargetElement: () => HTMLElement | null;
  offsetPx?: number;
  className?: string;
}) {
  const gt = useGT();
  const dragRef = useRef<{ pointerId: number; startY: number; startBaseHeight: number } | null>(
    null,
  );
  const label = gt`Drag to resize · Double-click to reset`;

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    event.preventDefault();
    const target = getTargetElement();
    if (!target) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startBaseHeight: Math.max(0, target.getBoundingClientRect().height - offsetPx),
    };
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.stopPropagation();
    setCustomWorkLogScrollHeightPx(drag.startBaseHeight + (event.clientY - drag.startY));
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.stopPropagation();
    dragRef.current = null;
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label={label}
            data-work-log-resize-handle
            className={cn(
              "group/resize flex h-3 w-full cursor-ns-resize touch-none items-center justify-center select-none",
              className,
            )}
            onClick={(event) => event.stopPropagation()}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onDoubleClick={(event) => {
              event.stopPropagation();
              setCustomWorkLogScrollHeightPx(null);
            }}
          />
        }
      >
        <span className="h-0.5 w-10 rounded-full bg-border/60 transition-colors group-hover/resize:bg-muted-foreground/70" />
      </TooltipTrigger>
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}

export function WorkLogDetails({
  children,
  kind = "text",
  followLive = false,
  scrollHeight = "default",
}: {
  children: ReactNode;
  kind?: "text" | "panel" | "compact-panel" | "media";
  followLive?: boolean;
  scrollHeight?: WorkLogScrollHeight;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const atLiveEdgeRef = useRef(true);
  const customHeightPx = useCustomWorkLogScrollHeightPx();
  const textMaxHeight =
    kind === "text" ? resolveReasoningMaxHeightCss(scrollHeight, customHeightPx) : undefined;
  const isCappedText = kind === "text" && textMaxHeight !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pins the scroller's scrollTop to the bottom after each commit while following live output
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (followLive && isCappedText && atLiveEdgeRef.current && scroller) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  });
  return (
    <div
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div
        ref={scrollerRef}
        onScroll={
          isCappedText
            ? (event) => {
                const { scrollHeight: totalHeight, scrollTop, clientHeight } = event.currentTarget;
                atLiveEdgeRef.current = totalHeight - scrollTop - clientHeight <= LIVE_EDGE_PX;
              }
            : undefined
        }
        style={textMaxHeight ? { maxHeight: textMaxHeight } : undefined}
        className={cn(
          "cursor-auto",
          kind === "text"
            ? isCappedText
              ? "ms-7 flex flex-col gap-3 overflow-auto px-0.5 py-1 select-text"
              : "ms-7 flex flex-col gap-3 px-0.5 py-1 select-text"
            : kind === "panel"
              ? "ms-1 mt-0.5 mb-1.5 pb-2"
              : kind === "compact-panel"
                ? "ms-1 my-0.5"
                : "ms-1 mt-1",
        )}
      >
        {children}
      </div>
      {isCappedText ? (
        <WorkLogResizeHandle getTargetElement={() => scrollerRef.current} className="ms-7 w-auto" />
      ) : null}
    </div>
  );
}
