import type { TandemListenThreadViewState } from "@t3tools/client-runtime/tandem-listen";
import { msg, part, plural } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useMemo } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

const BUTTON = 44;

const BUTTON_LAYOUT = {
  width: BUTTON,
  height: BUTTON,
  justifyContent: "center",
  alignItems: "center",
} as const;

const ACTIVE_CIRCLE_SMALL_LAYOUT = {
  width: 30,
  height: 30,
  justifyContent: "center",
  alignItems: "center",
  borderWidth: 1,
} as const;

const ACTIVE_CIRCLE_LARGE_LAYOUT = {
  width: 42,
  height: 42,
  justifyContent: "center",
  alignItems: "center",
  borderWidth: 1,
} as const;

const BUSY_SMALL_LAYOUT = { width: 14, height: 14 } as const;
const BUSY_LARGE_LAYOUT = { width: 18, height: 18 } as const;
const BUSY_IDLE_SMALL_LAYOUT = { width: 18, height: 18 } as const;
const BUSY_IDLE_LARGE_LAYOUT = { width: 20, height: 20 } as const;

const CARD_LAYOUT = {
  paddingLeft: 14,
  paddingRight: 10,
  paddingTop: 10,
  paddingBottom: 10,
  gap: 8,
  borderWidth: 1,
} as const;

const HEADER_ROW_LAYOUT = {
  flexDirection: "row",
  alignItems: "center",
  gap: 8,
} as const;

const TITLE_LAYOUT = { flex: 1 } as const;

const ACTIONS_ROW_LAYOUT = {
  flexDirection: "row",
  flexWrap: "wrap",
  alignItems: "center",
  justifyContent: "flex-end",
  gap: 8,
} as const;

const PILL_LAYOUT = {
  paddingLeft: 14,
  paddingRight: 14,
  paddingTop: 10,
  paddingBottom: 10,
  minHeight: BUTTON,
  justifyContent: "center",
  alignItems: "center",
} as const;

const CANCEL_BUTTON_LAYOUT = {
  width: BUTTON,
  height: BUTTON,
  justifyContent: "center",
  alignItems: "center",
} as const;

export function TandemListenButton(props: {
  readonly state: TandemListenThreadViewState;
  readonly large?: boolean;
  readonly disabled?: boolean;
  readonly busy?: boolean;
  readonly onToggle: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const circleStyleSmall = useMemo(
    () => ({
      borderColor: theme.secondaryFillBorder,
      background: theme.secondaryFill,
      cornerRadius: 15,
    }),
    [theme.secondaryFill, theme.secondaryFillBorder],
  );
  const circleStyleLarge = useMemo(
    () => ({
      borderColor: theme.secondaryFillBorder,
      background: theme.secondaryFill,
      cornerRadius: 21,
    }),
    [theme.secondaryFill, theme.secondaryFillBorder],
  );

  if (!props.state.visible) return null;

  const active = props.state.listeningHere;
  const busy = props.busy === true;
  const disabled = (props.disabled === true && !active) || busy;
  const iconSize = props.large ? (active ? 18 : 20) : active ? 14 : 18;
  const busyLayout = props.large
    ? active
      ? BUSY_LARGE_LAYOUT
      : BUSY_IDLE_LARGE_LAYOUT
    : active
      ? BUSY_SMALL_LAYOUT
      : BUSY_IDLE_SMALL_LAYOUT;

  return (
    <Pressable
      disabled={disabled}
      onPress={props.onToggle}
      accessibilityTitle={active ? m(msg("Stop Tandem Listen")) : m(msg("Listen with Tandem"))}
      layout={BUTTON_LAYOUT}
    >
      {busy ? (
        <ActivityIndicator layout={busyLayout} />
      ) : active ? (
        <View
          layout={props.large ? ACTIVE_CIRCLE_LARGE_LAYOUT : ACTIVE_CIRCLE_SMALL_LAYOUT}
          style={props.large ? circleStyleLarge : circleStyleSmall}
        >
          <Icon name="stop.fill" size={iconSize} color={theme.secondaryFillForeground} />
        </View>
      ) : (
        <Icon
          name="waveform"
          size={iconSize}
          color={disabled ? theme.tertiary : theme.foreground}
        />
      )}
    </Pressable>
  );
}

export function TandemListenPreviewBar(props: {
  readonly state: TandemListenThreadViewState;
  readonly busy: boolean;
  readonly onStopAndSend: () => void;
  readonly onStopToDraft: () => void;
  readonly onCancel: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const styles = useMemo(
    () => ({
      card: {
        background: theme.card,
        borderColor: theme.border,
        cornerRadius: 18,
      },
      draftPill: {
        background: theme.secondaryFill,
        cornerRadius: 22,
      },
      primaryPill: {
        background: theme.primary,
        cornerRadius: 22,
      },
    }),
    [theme.border, theme.card, theme.primary, theme.secondaryFill],
  );

  if (!props.state.listeningHere) return null;

  const count = props.state.lineCount;
  const title =
    count > 0
      ? m(
          msg`Tandem Listen · ${plural(
            { count },
            { one: part`${{ count }} line`, other: part`${{ count }} lines` },
          )}`,
        )
      : m(msg("Listening to Tandem…"));

  const previewBody =
    count > 0
      ? props.state.lines
          .slice(-4)
          .map((line) => line.text)
          .join(" ")
      : props.state.autoSend
        ? m(msg("Speak naturally. Say “stop” or tap Stop & Send when done."))
        : m(msg("Speak naturally. Say “stop” or tap Edit draft when done."));

  return (
    <View layout={CARD_LAYOUT} style={styles.card}>
      <View layout={HEADER_ROW_LAYOUT}>
        <Icon name="waveform" size={14} color={theme.primary} />
        <Text
          fontSize={12}
          fontWeight="semibold"
          color={theme.foreground}
          numberOfLines={2}
          layout={TITLE_LAYOUT}
        >
          {title}
        </Text>
        <Pressable
          disabled={props.busy}
          onPress={props.onCancel}
          accessibilityTitle={m(msg("Cancel Tandem Listen"))}
          layout={CANCEL_BUTTON_LAYOUT}
        >
          <Icon name="xmark" size={15} color={theme.muted} />
        </Pressable>
      </View>
      <Text fontSize={12} color={count > 0 ? theme.foreground : theme.muted} numberOfLines={4}>
        {previewBody}
      </Text>
      <View layout={ACTIONS_ROW_LAYOUT}>
        {count > 0 ? (
          <Pressable
            disabled={props.busy}
            onPress={props.onStopToDraft}
            accessibilityTitle={m(msg("Edit draft"))}
            layout={PILL_LAYOUT}
            style={styles.draftPill}
          >
            <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
              {m(msg("Edit draft"))}
            </Text>
          </Pressable>
        ) : null}
        <Pressable
          disabled={props.busy}
          onPress={count > 0 ? props.onStopAndSend : props.onStopToDraft}
          accessibilityTitle={count > 0 ? m(msg("Stop & Send")) : m(msg("Stop"))}
          layout={PILL_LAYOUT}
          style={styles.primaryPill}
        >
          <Text fontSize={12} fontWeight="semibold" color={theme.primaryForeground}>
            {count > 0 ? m(msg("Stop & Send")) : m(msg("Stop"))}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
