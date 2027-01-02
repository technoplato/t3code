import {
  entityMaskPresentation,
  type EntityMaskBadgeSize,
} from "@t3tools/client-runtime/entity-mask";
import { useGT } from "gt-react";
import type { CSSProperties } from "react";

import { cn } from "../lib/utils";

type MaskHueStyle = CSSProperties & {
  readonly "--mask-hue": number;
};

const SIZE_STYLES = {
  xs: {
    chip: "size-4.5 text-2xs",
    overlap: "-ml-1.5",
  },
  sm: {
    chip: "size-5 text-xs",
    overlap: "-ml-1.5",
  },
  md: {
    chip: "size-6 text-sm",
    overlap: "-ml-2",
  },
} as const;

export type { EntityMaskBadgeSize };

export function EntityMaskBadge(props: {
  readonly entityKey: string;
  readonly size?: EntityMaskBadgeSize | undefined;
  readonly rotateDaily?: boolean | undefined;
  readonly dateUtc?: string | undefined;
  readonly salt?: string | undefined;
  /** Accessible label for screen readers; falls back to translated copy (never literal REDACTED). */
  readonly srLabel?: string | undefined;
  /** Set true when the parent control already provides the accessible name. */
  readonly decorative?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const defaultLabel = gt`Masked item`;
  const sizeKey = props.size ?? "sm";
  const sizes = SIZE_STYLES[sizeKey];
  const mask = entityMaskPresentation(props.entityKey, {
    rotateDaily: props.rotateDaily,
    dateUtc: props.dateUtc,
    salt: props.salt,
  });
  const hueStyle: MaskHueStyle = { "--mask-hue": mask.hue };
  const label = props.srLabel ?? defaultLabel;

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center align-middle leading-none select-none",
        props.className,
      )}
      style={hueStyle}
      role={props.decorative ? undefined : "img"}
      aria-label={props.decorative ? undefined : label}
      aria-hidden={props.decorative ? true : undefined}
    >
      {mask.emojis.map((emoji, index) => (
        <span
          key={emoji}
          aria-hidden="true"
          className={cn(
            "entity-mask-chip relative inline-flex shrink-0 items-center justify-center rounded-full border-2 border-background",
            sizes.chip,
            index === 0 ? "z-3" : index === 1 ? cn("z-2", sizes.overlap) : cn("z-1", sizes.overlap),
          )}
        >
          {emoji}
        </span>
      ))}
    </span>
  );
}
