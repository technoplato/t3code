import type { TandemListenThreadViewState } from "@t3tools/client-runtime/tandem-listen";
import { part, plural, useGT } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { HoverEffect } from "../../components/ui/HoverEffect";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import { IS_RUNNING_ON_VISION } from "../../native/vision";

export function ComposerTandemListenButton(props: {
  readonly state: TandemListenThreadViewState;
  readonly size?: "regular" | "large";
  readonly disabled?: boolean;
  readonly busy?: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const { scale } = useAndroidControlSizing();
  if (!props.state.visible) return null;

  const active = props.state.listeningHere;
  const busy = props.busy === true;
  const large = props.size === "large";
  const circleSize = Math.round((large ? 44 : IS_RUNNING_ON_VISION ? 42 : 30) * scale);
  const iconSize = Math.round((large ? (active ? 18 : 22) : active ? 14 : 18) * scale);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={active ? gt`Stop Tandem Listen` : gt`Listen with Tandem`}
      accessibilityState={{ selected: active, busy, disabled: busy || (!active && props.disabled) }}
      disabled={busy || (!active && props.disabled)}
      onPress={props.onToggle}
      className={cn(
        IS_RUNNING_ON_VISION
          ? "size-[52px] shrink-0 items-center justify-center rounded-full"
          : "size-[44px] shrink-0 items-center justify-center",
        !IS_RUNNING_ON_VISION && !props.disabled && "active:opacity-70",
      )}
      style={({ pressed }) => ({
        opacity:
          !active && props.disabled && !busy ? 0.4 : IS_RUNNING_ON_VISION && pressed ? 0.72 : 1,
      })}
    >
      {({ pressed }) => (
        <>
          <HoverEffect shape="circle" effect="highlight" enabled={!(props.disabled && !active)} />
          {busy ? (
            <View className="size-[44px] items-center justify-center">
              <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
            </View>
          ) : (
            <View
              pointerEvents="none"
              style={
                IS_RUNNING_ON_VISION || active
                  ? { width: circleSize, height: circleSize }
                  : undefined
              }
              className={cn(
                "items-center justify-center rounded-full",
                IS_RUNNING_ON_VISION
                  ? active
                    ? "border border-secondary-border bg-secondary"
                    : cn("border border-border-subtle", pressed ? "bg-subtle-strong" : "bg-subtle")
                  : active
                    ? "border border-secondary-border bg-secondary"
                    : "size-[44px]",
              )}
            >
              <SymbolView
                name={active ? "stop.fill" : "waveform"}
                size={iconSize}
                weight={IS_RUNNING_ON_VISION ? "medium" : "regular"}
                tintColorClassName={active ? "accent-secondary-foreground" : "accent-icon"}
                type="monochrome"
              />
            </View>
          )}
        </>
      )}
    </Pressable>
  );
}

export function TandemListenPreviewCard(props: {
  readonly state: TandemListenThreadViewState;
  readonly busy: boolean;
  readonly onStopAndSend: () => void;
  readonly onStopToDraft: () => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  if (!props.state.listeningHere) return null;

  const count = props.state.lineCount;
  const headerLabel =
    count > 0
      ? gt`Tandem Listen · ${plural(
          { count },
          { one: part`${{ count }} line`, other: part`${{ count }} lines` },
        )}`
      : gt`Listening to Tandem…`;

  return (
    <View className="mb-2 rounded-2xl border border-border bg-card px-3.5 py-2.5">
      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-2">
          <SymbolView
            name="waveform"
            size={15}
            tintColorClassName="accent-primary"
            type="monochrome"
          />
          <Text numberOfLines={2} className="min-w-0 flex-1 text-xs font-semibold text-foreground">
            {headerLabel}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Cancel Tandem Listen`}
          accessibilityState={{ disabled: props.busy }}
          disabled={props.busy}
          onPress={props.onCancel}
          className="size-[44px] shrink-0 items-center justify-center rounded-full active:opacity-70"
        >
          <SymbolView
            name="xmark"
            size={15}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
      </View>
      {count > 0 ? (
        <ScrollView className="mt-1 max-h-24" nestedScrollEnabled>
          {props.state.lines.map((line) => (
            <Text key={line.id} className="py-0.5 text-xs leading-4 text-foreground">
              {line.text}
            </Text>
          ))}
        </ScrollView>
      ) : (
        <Text className="mt-1 text-xs text-foreground-muted">
          {props.state.autoSend
            ? gt`Speak naturally. Say “stop” or tap Stop & Send when done.`
            : gt`Speak naturally. Say “stop” or tap Edit draft when done.`}
        </Text>
      )}
      <View className="mt-2 flex-row flex-wrap items-center justify-end gap-2">
        {count > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Edit draft`}
            accessibilityState={{ disabled: props.busy }}
            disabled={props.busy}
            onPress={props.onStopToDraft}
            className="min-h-[44px] items-center justify-center rounded-full bg-subtle px-3.5 py-2 active:opacity-70"
          >
            <Text className="text-xs font-medium text-foreground">{gt`Edit draft`}</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={count > 0 ? gt`Stop & Send` : gt`Stop`}
          accessibilityState={{ disabled: props.busy }}
          disabled={props.busy}
          onPress={count > 0 ? props.onStopAndSend : props.onStopToDraft}
          className="min-h-[44px] items-center justify-center rounded-full bg-primary px-3.5 py-2 active:opacity-80"
        >
          <Text className="text-xs font-semibold text-primary-foreground">
            {count > 0 ? gt`Stop & Send` : gt`Stop`}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
