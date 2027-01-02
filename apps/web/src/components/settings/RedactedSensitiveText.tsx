import { useState } from "react";

import { cn } from "../../lib/utils";
import { EntityMaskBadge, type EntityMaskBadgeSize } from "../EntityMaskBadge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function RedactedSensitiveText(props: {
  readonly value: string | null | undefined;
  readonly ariaLabel: string;
  readonly revealTooltip: string;
  readonly hideTooltip: string;
  readonly badgeSize?: EntityMaskBadgeSize | undefined;
  readonly className?: string;
}) {
  const [revealed, setRevealed] = useState(false);
  const value = props.value?.trim();

  if (!value) return null;

  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          className={cn(
            "inline-flex min-w-0 cursor-pointer items-center rounded-sm align-middle transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            revealed ? "font-mono text-2xs leading-normal text-muted-foreground" : "select-none",
            props.className,
          )}
          onClick={() => setRevealed((current) => !current)}
          aria-label={props.ariaLabel}
          aria-pressed={revealed}
        >
          {revealed ? (
            <span className="min-w-0 truncate">{value}</span>
          ) : (
            <EntityMaskBadge entityKey={value} size={props.badgeSize ?? "sm"} decorative />
          )}
        </button>
      }
      label={revealed ? props.hideTooltip : props.revealTooltip}
    />
  );
}
