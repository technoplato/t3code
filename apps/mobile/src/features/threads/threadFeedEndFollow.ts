import type { ThinkingVisibility, WorkLogScrollHeight } from "@t3tools/contracts/settings";

export const THREAD_FEED_MAINTAIN_SCROLL_AT_END = {
  animated: false,
  on: { dataChange: true, itemLayout: true, layout: true },
} as const;

// Re-arm end following only at the end itself: a release short of it, such as pulling to
// load earlier activity, must not snap back to the end.
export const THREAD_FEED_MAINTAIN_SCROLL_AT_END_THRESHOLD = 0;

// Stalled end-follow (for example when expanded thinking or tool rows leave the feed short of
// the bottom) reveals the scroll and step controls after this brief settle window without
// flickering during live streaming.
export const THREAD_FEED_FOLLOW_STALL_DEBOUNCE_MS = 200;

export type ThreadFeedEndState = "at-end" | "away" | "stalled-follow";

export function classifyThreadFeedEndState(input: {
  readonly settling: boolean;
  readonly isAtEnd: boolean;
  readonly isFollowingEnd: boolean;
}): ThreadFeedEndState {
  if (input.settling || input.isAtEnd) return "at-end";
  return input.isFollowingEnd ? "stalled-follow" : "away";
}

const WORK_LOG_SCROLL_HEIGHT_RANK: Readonly<Record<WorkLogScrollHeight, number>> = {
  default: 0,
  tall: 1,
  full: 2,
};

export function didWorkLogGeometryExpand(
  previous: {
    readonly thinkingVisibility?: ThinkingVisibility | undefined;
    readonly expandThinkingByDefault: boolean;
    readonly expandToolCallsByDefault: boolean;
    readonly workLogScrollHeight: WorkLogScrollHeight;
  },
  next: {
    readonly thinkingVisibility?: ThinkingVisibility | undefined;
    readonly expandThinkingByDefault: boolean;
    readonly expandToolCallsByDefault: boolean;
    readonly workLogScrollHeight: WorkLogScrollHeight;
  },
): boolean {
  const thinkingExpanded =
    next.thinkingVisibility !== undefined
      ? previous.thinkingVisibility !== "expanded" && next.thinkingVisibility === "expanded"
      : !previous.expandThinkingByDefault && next.expandThinkingByDefault;
  const toolCallsExpanded = !previous.expandToolCallsByDefault && next.expandToolCallsByDefault;
  const heightExpanded =
    WORK_LOG_SCROLL_HEIGHT_RANK[next.workLogScrollHeight] >
    WORK_LOG_SCROLL_HEIGHT_RANK[previous.workLogScrollHeight];
  return thinkingExpanded || toolCallsExpanded || heightExpanded;
}
