import {
  entityMaskPresentation,
  resolveEntityMaskChipMetrics,
  type EntityMaskBadgeSize,
} from "@t3tools/client-runtime/entity-mask";
import { useGT } from "gt-react-native";
import { Pressable, Text, useWindowDimensions, View } from "react-native";

import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";

export type { EntityMaskBadgeSize };

export function EntityMaskBadge(props: {
  readonly entityKey: string;
  readonly size?: EntityMaskBadgeSize | undefined;
  readonly rotateDaily?: boolean | undefined;
  readonly dateUtc?: string | undefined;
  readonly salt?: string | undefined;
  /** Ring border color matching the card/surface underneath; defaults to groupedCard. */
  readonly surfaceColor?: string | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly accessibilityHint?: string | undefined;
  /** Set true when the enclosing button/row already owns accessibility labeling. */
  readonly decorative?: boolean | undefined;
  readonly onPress?: (() => void) | undefined;
}) {
  const gt = useGT();
  const defaultLabel = gt`Masked item`;
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  const { fontScale } = useWindowDimensions();
  const metrics = resolveEntityMaskChipMetrics(props.size ?? "sm", fontScale);

  const mask = entityMaskPresentation(props.entityKey, {
    rotateDaily: props.rotateDaily,
    dateUtc: props.dateUtc,
    salt: props.salt,
  });
  const palette = themeAppearance === "dark" ? mask.dark : mask.light;
  const ringColor = props.surfaceColor ?? themeVariables["--color-grouped-card"];
  const label = props.accessibilityLabel ?? defaultLabel;

  const chips = (
    <View
      className="flex-row items-center"
      accessible={props.onPress === undefined && props.decorative !== true}
      accessibilityRole={
        props.onPress === undefined && props.decorative !== true ? "image" : undefined
      }
      accessibilityLabel={
        props.onPress === undefined && props.decorative !== true ? label : undefined
      }
      importantForAccessibility={props.decorative === true ? "no-hide-descendants" : "auto"}
    >
      {mask.emojis.map((emoji, index) => (
        <View
          key={emoji}
          style={{
            width: metrics.diameter,
            height: metrics.diameter,
            borderRadius: metrics.radius,
            backgroundColor: palette.background,
            borderWidth: 1.5,
            borderColor: ringColor,
            alignItems: "center",
            justifyContent: "center",
            marginStart: index === 0 ? 0 : -metrics.overlap,
            zIndex: 3 - index,
          }}
        >
          <Text
            allowFontScaling={false}
            style={{
              fontSize: metrics.fontSize,
              lineHeight: Math.round(metrics.fontSize * 1.18),
              includeFontPadding: false,
            }}
          >
            {emoji}
          </Text>
        </View>
      ))}
    </View>
  );

  if (props.onPress === undefined) {
    return chips;
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={props.accessibilityHint}
      hitSlop={8}
      onPress={props.onPress}
      className="min-h-11 min-w-11 flex-row items-center active:opacity-60"
    >
      {chips}
    </Pressable>
  );
}
