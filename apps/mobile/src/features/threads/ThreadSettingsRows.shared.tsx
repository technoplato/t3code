import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { ProviderIcon, ProviderInstanceIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import type { ModelOption } from "../../lib/modelOptions";
import type { QuotaTone } from "@t3tools/client-runtime/provider-quota-remaining";

/** A quota line as a row shows it: short text, the whole line for VoiceOver, and how loud. */
export type QuotaBadge = {
  readonly short: string;
  readonly full: string;
  readonly tone: QuotaTone;
  readonly stale: boolean;
};

/** Short quota text; stale readings get a clock and dim, spent ones read red. */
export function QuotaBadgeText(props: { readonly quota: QuotaBadge }) {
  const { quota } = props;
  return (
    <View className={cn("flex-row items-center gap-0.5", quota.stale && "opacity-60")}>
      {quota.stale ? (
        <SymbolView
          name="clock"
          size={10}
          tintColorClassName="accent-icon-subtle"
          type="monochrome"
        />
      ) : null}
      <Text
        className={cn(
          "text-2xs font-t3-medium text-foreground-muted",
          quota.tone === "exhausted" && "text-danger-foreground",
          quota.tone === "low" && "text-warning-foreground",
        )}
        numberOfLines={1}
      >
        {quota.short}
      </Text>
    </View>
  );
}

export type ModelRowProps = {
  readonly option: ModelOption;
  readonly selected: boolean;
  readonly onPress: () => void;
  readonly isFavorite: boolean;
  readonly favoritesLoaded: boolean;
  readonly showProvider?: boolean;
  readonly onToggleFavorite: () => void;
  readonly onToggleHidden?: () => void;
  readonly hiddenUpdatePending?: boolean;
  /** Only for a model its login meters apart, such as Fable's own week. */
  readonly quota?: QuotaBadge | undefined;
  readonly isFirst?: boolean;
  readonly isLast?: boolean;
};

export type ChoiceRowProps = {
  readonly label: string;
  readonly description?: string;
  readonly selected: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
  readonly isLast: boolean;
};

type RowSelectionProps = {
  readonly leadingSelection?: ReactNode;
  readonly trailingSelection?: ReactNode;
  readonly minimumHeight?: number;
};

export function ModelRowContent(
  props: ModelRowProps &
    RowSelectionProps & {
      readonly subtitleNumberOfLines: number;
    },
) {
  const gt = useGT();
  const badge = props.option.providerBadge;
  const disabled =
    props.option.isUnavailable === true || (props.option.isHidden === true && !props.selected);
  const providerNameLabel = props.showProvider && badge?.showBadge ? badge.displayName : null;
  const subtitle = [providerNameLabel, props.option.subtitle].filter(Boolean).join(" · ");
  return (
    <View
      style={props.minimumHeight === undefined ? undefined : { minHeight: props.minimumHeight }}
      className={cn(
        "mx-[8px] mb-[2px] flex-row items-center rounded-xl pl-[12px] pr-[3px]",
        props.selected && "bg-grouped-card",
      )}
    >
      <Pressable
        accessibilityLabel={[
          props.option.label,
          props.showProvider ? props.option.providerLabel : null,
          props.option.subtitle,
          props.option.notice,
          props.quota?.full,
        ]
          .filter(Boolean)
          .join(", ")}
        accessibilityRole="radio"
        accessibilityState={{
          checked: props.selected,
          disabled,
        }}
        className="min-h-[48px] min-w-0 flex-1 flex-row items-center gap-[8px] pr-2 active:opacity-70"
        disabled={disabled}
        onPress={props.onPress}
      >
        {props.leadingSelection}
        {props.showProvider ? (
          <View className="w-[20px] shrink-0 items-center justify-center">
            {badge?.showBadge ? (
              <ProviderInstanceIcon
                iconUrl={props.option.providerIconUrl}
                provider={props.option.providerDriver}
                displayName={badge.displayName}
                accentColor={badge.accentColor}
                badgeText={badge.initials}
                showBadge
                surfaceClassName={props.selected ? "border-grouped-card" : "border-screen"}
                size={20}
              />
            ) : (
              <ProviderIcon
                iconUrl={props.option.providerIconUrl}
                provider={props.option.providerDriver}
                displayName={badge?.displayName ?? props.option.providerLabel}
                instanceId={props.option.selection.instanceId}
                size={20}
              />
            )}
          </View>
        ) : null}
        <View className="min-w-0 flex-1 py-1.5">
          <View className="flex-row items-center gap-[8px]">
            <Text
              className={cn(
                "min-w-0 shrink text-base text-foreground",
                props.selected ? "font-t3-semibold" : "font-t3-medium",
              )}
              numberOfLines={2}
            >
              {props.option.label}
            </Text>
            {props.option.isDefault ? (
              <View className="rounded-md bg-foreground/[0.07] px-1.5 py-0.5">
                <Text className="text-3xs font-t3-semibold text-foreground-muted">
                  {gt({ context: "badge on the default model" })`Default`}
                </Text>
              </View>
            ) : null}
            {props.option.isLegacy ? (
              <View className="rounded-md bg-foreground/[0.05] px-1.5 py-0.5">
                <Text className="text-3xs font-t3-medium text-foreground-muted">
                  {gt({ context: "badge on an older model" })`Legacy`}
                </Text>
              </View>
            ) : null}
            {props.option.isHidden ? (
              <Text className="text-xs text-foreground-muted">
                {gt({ context: "model is hidden from the picker" })`Hidden`}
              </Text>
            ) : null}
            {props.option.isUnavailable ? (
              <Text className="text-xs text-foreground">
                {gt({ context: "model cannot be used" })`Unavailable`}
              </Text>
            ) : null}
          </View>
          {subtitle ? (
            <Text
              className="text-xs text-foreground-muted"
              numberOfLines={props.subtitleNumberOfLines}
            >
              {subtitle}
            </Text>
          ) : null}
          {props.option.notice ? (
            <Text className="text-xs text-foreground-muted">{props.option.notice}</Text>
          ) : null}
        </View>
        {props.quota ? <QuotaBadgeText quota={props.quota} /> : null}
        {props.trailingSelection}
      </Pressable>
      <Pressable
        accessibilityLabel={
          props.isFavorite
            ? gt`Remove from favorites: ${{ provider: props.option.providerLabel }}, ${{ model: props.option.label }}`
            : gt`Add to favorites: ${{ provider: props.option.providerLabel }}, ${{ model: props.option.label }}`
        }
        accessibilityRole="button"
        accessibilityState={{ disabled: !props.favoritesLoaded, selected: props.isFavorite }}
        className="min-h-[46px] min-w-[46px] items-center justify-center android:min-h-[48px] android:min-w-[48px]"
        disabled={!props.favoritesLoaded}
        onPress={props.onToggleFavorite}
      >
        <SymbolView
          name={props.isFavorite ? "star.fill" : "star"}
          size={18}
          tintColorClassName={props.isFavorite ? "accent-icon" : "accent-icon-subtle"}
          type="monochrome"
        />
      </Pressable>
    </View>
  );
}
