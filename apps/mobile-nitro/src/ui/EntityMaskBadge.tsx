import {
  entityMaskPresentation,
  resolveEntityMaskChipMetrics,
  type EntityMaskBadgeSize,
} from "@t3tools/client-runtime/entity-mask";
import { msg } from "gt-i18n";
import { Text, View, type ViewProps } from "nitro-ui-renderer";

import { useMessages } from "../i18n/messages.ts";
import { Pressable } from "./Pressable.tsx";
import { SpringMorphView } from "./SpringMorphView.tsx";
import { useTheme } from "./theme.ts";
import { useTextRoles } from "./typography.ts";

const SIZE_ROLES = {
  xs: { role: "caption", baseFont: 12 },
  sm: { role: "footnote", baseFont: 14 },
  md: { role: "body", baseFont: 16 },
} as const;

export type { EntityMaskBadgeSize };

interface CachedBadgeVisuals {
  readonly containerLayout: NonNullable<ViewProps["layout"]>;
  readonly chipLayouts: readonly [
    NonNullable<ViewProps["layout"]>,
    NonNullable<ViewProps["layout"]>,
    NonNullable<ViewProps["layout"]>,
  ];
  readonly chipStyle: NonNullable<ViewProps["style"]>;
  readonly fontSize: number;
}

const visualCache = new Map<string, CachedBadgeVisuals>();
const FILL_LAYOUT = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const;
const PRESSABLE_LAYOUT = {
  minHeight: 44,
  minWidth: 44,
  justifyContent: "center" as const,
} as const;

function getCachedBadgeVisuals(
  sizeKey: EntityMaskBadgeSize,
  scale: number,
  background: string,
  borderColor: string,
): CachedBadgeVisuals {
  const roundedScale = Math.round(scale * 100);
  const cacheKey = `${sizeKey}:${roundedScale}:${background}:${borderColor}`;
  const cached = visualCache.get(cacheKey);
  if (cached !== undefined) return cached;

  if (visualCache.size > 512) {
    visualCache.clear();
  }

  const metrics = resolveEntityMaskChipMetrics(sizeKey, scale);
  const chipLayoutAt = (index: number): NonNullable<ViewProps["layout"]> => ({
    position: "absolute",
    top: 0,
    left: index * metrics.step,
    width: metrics.diameter,
    height: metrics.diameter,
    borderWidth: 1.5,
    justifyContent: "center",
    alignItems: "center",
  });

  const entry: CachedBadgeVisuals = {
    containerLayout: {
      width: metrics.stackWidth,
      height: metrics.diameter,
      flexShrink: 0,
    },
    chipLayouts: [chipLayoutAt(0), chipLayoutAt(1), chipLayoutAt(2)],
    chipStyle: {
      background,
      borderColor,
      cornerRadius: metrics.radius,
    },
    fontSize: metrics.fontSize,
  };
  visualCache.set(cacheKey, entry);
  return entry;
}

/**
 * Overlapping 3-emoji avatar stack (`tandem-mask-palette-v1`) for Nitro UI.
 * Uses cached theme styles, Dynamic Type scaling, and 44pt tap targets when interactive.
 */
export function EntityMaskBadge(props: {
  readonly entityKey: string;
  readonly size?: EntityMaskBadgeSize | undefined;
  readonly rotateDaily?: boolean | undefined;
  readonly dateUtc?: string | undefined;
  readonly salt?: string | undefined;
  readonly surfaceColor?: string | undefined;
  readonly accessibilityTitle?: string | undefined;
  /** Set true when an enclosing Pressable/row already owns the accessible label. */
  readonly decorative?: boolean | undefined;
  readonly onPress?: (() => void) | undefined;
}) {
  const theme = useTheme();
  const textRole = useTextRoles();
  const m = useMessages();
  const sizeKey = props.size ?? "sm";
  const spec = SIZE_ROLES[sizeKey];
  const scale = textRole(spec.role) / spec.baseFont;

  const mask = entityMaskPresentation(props.entityKey, {
    rotateDaily: props.rotateDaily,
    dateUtc: props.dateUtc,
    salt: props.salt,
  });
  const tone = theme.appearance === "dark" ? mask.dark : mask.light;
  const borderColor = props.surfaceColor ?? theme.groupedCard;
  const visuals = getCachedBadgeVisuals(sizeKey, scale, tone.background, borderColor);
  const label = props.accessibilityTitle ?? m(msg("Masked item"));

  // Paint back-to-front (index 2 -> 1 -> 0) inside an accessibility-hidden container so VoiceOver
  // and TalkBack never read raw decorative emoji names.
  const hiddenStack = (
    <SpringMorphView
      animateMorph={false}
      accessibilityHidden
      isUserInteractionEnabled={false}
      layout={visuals.containerLayout}
    >
      {([2, 1, 0] as const).map((index) => (
        <View
          key={mask.emojis[index]}
          layout={visuals.chipLayouts[index]}
          style={visuals.chipStyle}
        >
          <Text fontSize={visuals.fontSize} color={theme.foreground} numberOfLines={1}>
            {mask.emojis[index]}
          </Text>
        </View>
      ))}
    </SpringMorphView>
  );

  if (props.onPress !== undefined) {
    return (
      <Pressable onPress={props.onPress} accessibilityTitle={label} layout={PRESSABLE_LAYOUT}>
        {hiddenStack}
      </Pressable>
    );
  }

  if (props.decorative === true) {
    return hiddenStack;
  }

  return (
    <View layout={visuals.containerLayout}>
      {hiddenStack}
      {/* A Nitro View takes no accessibility label, so clear text carries the accessible name. */}
      <Text
        fontSize={12}
        numberOfLines={1}
        iosRenderer="label"
        color="#00000000"
        layout={FILL_LAYOUT}
      >
        {label}
      </Text>
    </View>
  );
}
