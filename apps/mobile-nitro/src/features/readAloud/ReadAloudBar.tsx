import { isReadAloudActive } from "@t3tools/client-runtime/read-aloud";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { READ_ALOUD_SPEEDS } from "@t3tools/contracts/readAloud";
import { msg } from "gt-i18n";
import { useSyncExternalStore } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { chooseOption } from "../../ui/uikit.ts";
import { readAloudController } from "./playback.ts";
import { alertReadAloudError } from "./ReadAloudButton.tsx";
import { saveNitroReadAloudSettings, useNitroReadAloudSettings } from "./readAloudSync.ts";

const BAR_OUTER = {
  paddingLeft: 12,
  paddingRight: 12,
  paddingBottom: 8,
} as const;

const BAR_ROW = {
  height: 44,
  flexDirection: "row",
  alignItems: "center",
  borderWidth: 1,
  overflow: "hidden",
} as const;

const ICON_BUTTON = {
  width: 44,
  height: 44,
  alignItems: "center",
  justifyContent: "center",
} as const;

const FILL_LAYOUT = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const;

const SPEED_BUTTON = {
  height: 44,
  minWidth: 56,
  paddingLeft: 8,
  paddingRight: 8,
  flexDirection: "row",
  alignItems: "center",
  justifyContent: "flex-end",
  gap: 4,
} as const;

/** Controls for the reply currently being read aloud in this thread, tucked above the composer. */
export function ReadAloudBar(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const state = useSyncExternalStore(
    readAloudController.subscribe,
    readAloudController.getSnapshot,
    readAloudController.getSnapshot,
  );
  const id = state.id;
  if (!id?.startsWith(`${props.environmentId}:${props.threadId}:`) || !isReadAloudActive(state)) {
    return null;
  }
  return <ReadAloudBarControls id={id} status={state.status} />;
}

function ReadAloudBarControls(props: {
  readonly id: string;
  readonly status: "loading" | "playing" | "paused";
}) {
  const theme = useTheme();
  const m = useMessages();
  const formattingLocale = useFormattingLocale();
  const settings = useNitroReadAloudSettings();
  const speedFormat = new Intl.NumberFormat(formattingLocale);
  const speedLabel = m(msg`${{ speed: speedFormat.format(settings.speed) }}×`);
  const reportError = () => alertReadAloudError(props.id, m(msg("Could not read aloud")));

  const chooseSpeed = () => {
    void chooseOption(
      m(msg("Playback speed")),
      READ_ALOUD_SPEEDS.map((speed) => ({
        title: m(msg`${{ speed: speedFormat.format(speed) }}×`),
        selected: speed === settings.speed,
      })),
    ).then((index) => {
      const speed = READ_ALOUD_SPEEDS[index];
      if (speed === undefined || speed === settings.speed) return;
      saveNitroReadAloudSettings({ speed });
      void readAloudController.setSpeed(speed)?.then(reportError);
    });
  };

  return (
    <View layout={BAR_OUTER}>
      <View
        layout={BAR_ROW}
        style={{
          background: theme.card,
          borderColor: theme.border,
          cornerRadius: 22,
          cornerCurve: "continuous",
        }}
      >
        {props.status === "loading" ? (
          <View layout={ICON_BUTTON}>
            <ActivityIndicator layout={{ width: 18, height: 18 }} />
            {/* A Nitro View takes no accessibility label, so clear text over the spinner carries it. */}
            <Text
              fontSize={12}
              numberOfLines={1}
              iosRenderer="label"
              color="#00000000"
              layout={FILL_LAYOUT}
            >
              {m(msg("Preparing speech"))}
            </Text>
          </View>
        ) : (
          <Pressable
            onPress={() => {
              if (props.status === "playing") readAloudController.pause();
              else void readAloudController.resume().then(reportError);
            }}
            accessibilityTitle={
              props.status === "playing" ? m(msg("Pause reading")) : m(msg("Resume reading"))
            }
            layout={ICON_BUTTON}
          >
            <Icon
              name={props.status === "playing" ? "pause" : "play.fill"}
              size={14}
              color={theme.foreground}
            />
          </Pressable>
        )}
        <Text
          fontSize={14}
          fontWeight="medium"
          color={theme.foreground}
          numberOfLines={1}
          layout={{ flex: 1, minWidth: 0 }}
        >
          {props.status === "loading"
            ? m(msg("Preparing to read"))
            : props.status === "paused"
              ? m(msg("Paused"))
              : m(msg("Reading aloud"))}
        </Text>
        <Pressable
          onPress={chooseSpeed}
          accessibilityTitle={m(
            msg`Playback speed: ${{ speed: speedFormat.format(settings.speed) }}×`,
          )}
          layout={SPEED_BUTTON}
        >
          <Text fontSize={14} fontWeight="medium" color={theme.secondary} numberOfLines={1}>
            {speedLabel}
          </Text>
          <Icon name="chevron.down" size={10} color={theme.iconMuted} />
        </Pressable>
        <Pressable
          onPress={() => readAloudController.stop()}
          accessibilityTitle={m(msg("Stop reading"))}
          layout={ICON_BUTTON}
        >
          <Icon name="stop.fill" size={13} color={theme.foreground} />
        </Pressable>
      </View>
    </View>
  );
}
