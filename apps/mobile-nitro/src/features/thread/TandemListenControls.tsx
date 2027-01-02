import type { TandemListenThreadViewState } from "@t3tools/client-runtime/tandem-listen";
import { msg, part, plural } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

const BUTTON = 44;

export function TandemListenButton(props: {
  readonly state: TandemListenThreadViewState;
  readonly large?: boolean;
  readonly disabled?: boolean;
  readonly busy?: boolean;
  readonly onToggle: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  if (!props.state.visible) return null;

  const active = props.state.listeningHere;
  const busy = props.busy === true;
  const enabled = !(props.disabled && !active) && !busy;
  const circleSize = props.large ? 42 : 30;
  const iconSize = props.large ? (active ? 18 : 20) : active ? 14 : 18;

  return (
    <Pressable
      onPress={() => {
        if (enabled) props.onToggle();
      }}
      accessibilityTitle={active ? m(msg("Stop Tandem Listen")) : m(msg("Listen with Tandem"))}
      layout={{
        width: BUTTON,
        height: BUTTON,
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      {busy ? (
        <ActivityIndicator layout={{ width: iconSize, height: iconSize }} />
      ) : active ? (
        <View
          layout={{
            width: circleSize,
            height: circleSize,
            justifyContent: "center",
            alignItems: "center",
            borderWidth: 1,
          }}
          style={{
            borderColor: theme.secondaryFillBorder,
            background: theme.secondaryFill,
            cornerRadius: circleSize / 2,
          }}
        >
          <Icon name="stop.fill" size={iconSize} color={theme.secondaryFillForeground} />
        </View>
      ) : (
        <Icon name="waveform" size={iconSize} color={enabled ? theme.foreground : theme.tertiary} />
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
    <View
      layout={{
        paddingLeft: 14,
        paddingRight: 10,
        paddingTop: 10,
        paddingBottom: 10,
        gap: 6,
        borderWidth: 1,
      }}
      style={{
        background: theme.card,
        borderColor: theme.border,
        cornerRadius: 18,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="waveform" size={14} color={theme.primary} />
        <Text
          fontSize={12}
          fontWeight="semibold"
          color={theme.foreground}
          numberOfLines={1}
          layout={{ flex: 1 }}
        >
          {title}
        </Text>
        {count > 0 ? (
          <Pressable
            onPress={() => {
              if (!props.busy) props.onStopToDraft();
            }}
            accessibilityTitle={m(msg("Edit draft"))}
            layout={{
              paddingLeft: 10,
              paddingRight: 10,
              height: 28,
              justifyContent: "center",
              alignItems: "center",
            }}
            style={{
              background: theme.secondaryFill,
              cornerRadius: 14,
            }}
          >
            <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
              {m(msg("Edit draft"))}
            </Text>
          </Pressable>
        ) : null}
        <Pressable
          onPress={() => {
            if (!props.busy) {
              if (count > 0) props.onStopAndSend();
              else props.onStopToDraft();
            }
          }}
          accessibilityTitle={count > 0 ? m(msg("Stop & Send")) : m(msg("Stop"))}
          layout={{
            paddingLeft: 10,
            paddingRight: 10,
            height: 28,
            justifyContent: "center",
            alignItems: "center",
          }}
          style={{
            background: theme.primary,
            cornerRadius: 14,
          }}
        >
          <Text fontSize={12} fontWeight="semibold" color={theme.primaryForeground}>
            {count > 0 ? m(msg("Stop & Send")) : m(msg("Stop"))}
          </Text>
        </Pressable>
        <Pressable
          onPress={() => {
            if (!props.busy) props.onCancel();
          }}
          accessibilityTitle={m(msg("Cancel Tandem Listen"))}
          layout={{
            width: 28,
            height: 28,
            justifyContent: "center",
            alignItems: "center",
          }}
        >
          <Icon name="xmark" size={13} color={theme.muted} />
        </Pressable>
      </View>
      <Text fontSize={12} color={count > 0 ? theme.foreground : theme.muted} numberOfLines={4}>
        {previewBody}
      </Text>
    </View>
  );
}
