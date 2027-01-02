import { useAtomValue } from "@effect/atom-react";
import {
  EMPTY_MESSAGE_MOMENTS_MAP,
  formatProvenanceTimestamp,
  type SafeMessageMoment,
} from "@t3tools/client-runtime/provenance";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";
import { AudioLinesIcon } from "lucide-react";
import { createContext, use, type ReactNode } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { cn } from "~/lib/utils";
import { provenanceEnvironment } from "~/state/provenance";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const MessageMomentsContext =
  createContext<ReadonlyMap<string, ReadonlyArray<SafeMessageMoment>>>(EMPTY_MESSAGE_MOMENTS_MAP);

const EMPTY_MOMENTS_RESULT_ATOM = Atom.make<
  AsyncResult.AsyncResult<ReadonlyMap<string, ReadonlyArray<SafeMessageMoment>>, unknown>
>(AsyncResult.initial()).pipe(Atom.withLabel("web-message-moments:empty"));

export function useThreadMessageMoments(
  threadRef: ScopedThreadRef | null,
): ReadonlyMap<string, ReadonlyArray<SafeMessageMoment>> {
  const result = useAtomValue(
    threadRef === null
      ? EMPTY_MOMENTS_RESULT_ATOM
      : (provenanceEnvironment.messageMomentsLive({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        }) as Atom.Atom<
          AsyncResult.AsyncResult<ReadonlyMap<string, ReadonlyArray<SafeMessageMoment>>, unknown>
        >),
  );
  return AsyncResult.getOrElse(result, () => EMPTY_MESSAGE_MOMENTS_MAP);
}

export function MessageMomentsProvider(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly children: ReactNode;
}) {
  const momentsByMessageId = useThreadMessageMoments(props.threadRef);

  return <MessageMomentsContext value={momentsByMessageId}>{props.children}</MessageMomentsContext>;
}

/**
 * Compact, subtle clickable chips listing every ongoing Tandem recording captured when a message
 * was sent or received. Renders nothing when the message has zero captured moments.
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
