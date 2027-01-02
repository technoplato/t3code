import {
  EMPTY_MESSAGE_MOMENTS_MAP,
  formatProvenanceTimestamp,
  groupMessageMomentsByMessageId,
  type SafeMessageMoment,
} from "@t3tools/client-runtime/provenance";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { AudioLinesIcon } from "lucide-react";
import { createContext, use, type ReactNode } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { cn } from "~/lib/utils";
import { provenanceEnvironment } from "~/state/provenance";
import { useEnvironmentQuery } from "~/state/query";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const MessageMomentsContext =
  createContext<ReadonlyMap<string, ReadonlyArray<SafeMessageMoment>>>(EMPTY_MESSAGE_MOMENTS_MAP);

export function useThreadMessageMoments(
  threadRef: ScopedThreadRef | null,
  messageIds: ReadonlyArray<string>,
): ReadonlyMap<string, ReadonlyArray<SafeMessageMoment>> {
  const query = useEnvironmentQuery(
    threadRef !== null && messageIds.length > 0
      ? provenanceEnvironment.messageMoments({
          environmentId: threadRef.environmentId,
          input: {
            threadId: threadRef.threadId,
            messageIds,
          },
        })
      : null,
  );
  return groupMessageMomentsByMessageId(query.data?.moments);
}

export function MessageMomentsProvider(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly messageIds: ReadonlyArray<string>;
  readonly children: ReactNode;
}) {
  const momentsByMessageId = useThreadMessageMoments(props.threadRef, props.messageIds);

  return <MessageMomentsContext value={momentsByMessageId}>{props.children}</MessageMomentsContext>;
}

/**
 * Compact, subtle clickable chips listing every ongoing Tandem recording captured when a message
 * was sent or received (`#5205`). Renders nothing when the message has zero captured moments.
 */
export function MessageMomentsChips(props: {
  readonly messageId: string;
  readonly align?: "start" | "end";
  readonly className?: string;
}) {
  const momentsByMessageId = use(MessageMomentsContext);
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const openLink = useOpenLink(ctx.threadRef);
  const moments = momentsByMessageId.get(props.messageId);
  if (!moments || moments.length === 0) return null;

  const recordingLabel = gt`Tandem recording`;

  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-1",
        props.align === "end" ? "justify-end" : "justify-start",
        props.className,
      )}
      data-tandem-moments="true"
    >
      {moments.map((item) => {
        const offsetText =
          item.moment.offsetSeconds !== null
            ? ` · ${formatProvenanceTimestamp(item.moment.offsetSeconds)}`
            : "";
        const tooltipLabel = `${recordingLabel} · ${item.label}${offsetText}`;
        return (
          <SharedTooltipTrigger
            key={item.key}
            label={tooltipLabel}
            render={
              <button
                type="button"
                aria-label={`${recordingLabel}: ${item.label}`}
                onClick={(event) => {
                  event.stopPropagation();
                  void openLink(item.safeUrl, { event }).catch(() => undefined);
                }}
                className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-2xs font-medium text-muted-foreground transition-colors hover:border-border hover:bg-muted/80 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              />
            }
          >
            <AudioLinesIcon className="size-2.5 shrink-0 opacity-75" />
            <span dir="ltr" className="font-mono">
              {item.label}
            </span>
          </SharedTooltipTrigger>
        );
      })}
    </div>
  );
}
