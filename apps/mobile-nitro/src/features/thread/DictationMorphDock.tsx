import {
  formatDictationElapsed,
  type DictationDockMode,
  type MobileDictationDockMetrics,
} from "@t3tools/client-runtime/voice-input";
import type { ActiveTurnComposerAction } from "@t3tools/client-runtime/state/composer-dispatch";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Platform } from "nitro-ui-core";
import { isLiquidGlassSupported, LiquidGlassView } from "nitro-ui-glass";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { LevelBarsView } from "../../ui/LevelBarsView.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SpringMorphView } from "../../ui/SpringMorphView.tsx";
import { colorWithAlpha, useTheme } from "../../ui/theme.ts";
import {
  FOLLOW_UP_ACTION_LABEL,
  FOLLOW_UP_ACTION_SUBTITLE,
  type ComposerSendPresentation,
} from "./sendPresentation.ts";

const glassSupported = Platform.OS === "ios" && isLiquidGlassSupported;
const FILL_LAYOUT = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const;

type TriggerMode = Extract<DictationDockMode, { readonly kind: "trigger" }>;
type MorphedMode = Extract<DictationDockMode, { readonly kind: "morphed-waveform" }>;

function DockGlassBackdrop(props: {
  readonly cornerRadius: number;
  readonly interactive?: boolean;
  readonly retryPending?: boolean;
  readonly spatialOutline?: boolean;
}) {
  const theme = useTheme();
  const retryOverlayColor = colorWithAlpha(theme.primary, 0.14);
  const retryBorderColor = colorWithAlpha(theme.primary, 0.45);
  if (glassSupported) {
    return (
      <>
        <LiquidGlassView
          interactive={props.interactive === true}
          isUserInteractionEnabled={false}
          style={{ cornerRadius: props.cornerRadius }}
          layout={FILL_LAYOUT}
        />
        {props.retryPending || props.spatialOutline ? (
          <View
            isUserInteractionEnabled={false}
            layout={{ ...FILL_LAYOUT, borderWidth: 1 }}
            style={{
              cornerRadius: props.cornerRadius,
              background: props.retryPending ? retryOverlayColor : "#00000000",
              borderColor: props.retryPending ? retryBorderColor : theme.border,
            }}
          />
        ) : null}
      </>
    );
  }
  return (
    <View
      isUserInteractionEnabled={false}
      layout={{ ...FILL_LAYOUT, borderWidth: 1 }}
      style={{
        cornerRadius: props.cornerRadius,
        background: props.retryPending ? retryOverlayColor : theme.composerSurface,
        borderColor: props.retryPending ? retryBorderColor : theme.composerBorder,
      }}
    />
  );
}

function MorphedActionButton(props: {
  readonly icon: string;
  readonly title: string;
  readonly size: number;
  readonly iconSize: number;
  readonly variant: "ghost" | "secondary" | "primary";
  readonly disabled?: boolean;
  readonly busy?: boolean;
  readonly onPress: () => void;
  readonly menu?: React.ReactNode;
}) {
  const theme = useTheme();
  const busy = props.busy === true;
  const enabled = props.disabled !== true && !busy;
  const isVision = props.size >= 52;
  const visualSize =
    props.variant === "ghost" ? props.size : isVision ? 46 : props.size >= 44 ? 42 : 34;

  const content = (
    <View
      layout={{
        width: visualSize,
        height: visualSize,
        justifyContent: "center",
        alignItems: "center",
        ...(props.variant === "secondary" || (props.variant === "ghost" && isVision)
          ? { borderWidth: 1 }
          : {}),
      }}
      style={{
        cornerRadius: visualSize / 2,
        ...(props.variant === "primary"
          ? { background: enabled || busy ? theme.primary : theme.composerSendDisabled }
          : props.variant === "secondary"
            ? { background: theme.secondaryFill, borderColor: theme.secondaryFillBorder }
            : isVision
              ? { background: theme.subtle, borderColor: theme.borderSubtle }
              : {}),
      }}
    >
      {busy ? (
        <ActivityIndicator layout={{ width: props.iconSize, height: props.iconSize }} />
      ) : (
        <Icon
          name={props.icon}
          size={props.iconSize}
          color={
            props.variant === "primary"
              ? enabled
                ? theme.primaryForeground
                : theme.tertiary
              : props.variant === "secondary"
                ? theme.secondaryFillForeground
                : theme.iconMuted
          }
        />
      )}
    </View>
  );

  const buttonLayout = {
    width: props.size,
    height: props.size,
    justifyContent: "center",
    alignItems: "center",
  } as const;

  return (
    <SpringMorphView
      animateMorph={false}
      hoverEnabled={enabled}
      hoverShape="circle"
      hoverEffect="highlight"
      layout={buttonLayout}
    >
      {props.menu ? (
        <View layout={buttonLayout}>
          {content}
          {props.menu}
        </View>
      ) : (
        <Pressable
          onPress={() => {
            if (enabled) props.onPress();
          }}
          disabled={!enabled}
          accessibilityTitle={props.title}
          layout={buttonLayout}
          style={enabled || busy ? undefined : { opacity: 0.4 }}
        >
          {content}
        </Pressable>
      )}
    </SpringMorphView>
  );
}

/**
 * Oversized Liquid Glass dictation orb shown right beside the compose orb in large-text
 * hidden-orb mode (`isHiddenAsOrb`), morphing straight into the live waveform without
 * flashing the text keyboard.
 */
export function DictationOrbTrigger(props: {
  readonly mode: TriggerMode;
  readonly metrics: MobileDictationDockMetrics;
  readonly rawAudio?: boolean;
  readonly onStart: () => void;
  readonly onOpenSettings: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [pressed, setPressed] = useState(false);
  const size = props.metrics.orbSize;
  const radius = size / 2;
  const micIcon = Platform.OS === "ios" ? "mic.fill" : "mic";
  const label = props.mode.openSettingsPending
    ? m(msg("Open microphone settings"))
    : props.mode.retryPending
      ? m(msg("Retry transcription"))
      : props.rawAudio
        ? m(msg("Raw audio"))
        : m(msg("Start dictation"));

  return (
    <SpringMorphView
      animateMorph={false}
      morphCornerRadius={radius}
      pressed={pressed && !props.mode.disabled}
      hoverEnabled={!props.mode.disabled}
      hoverShape="circle"
      hoverEffect="lift"
      layout={{ width: size, height: size }}
    >
      <View
        layout={{ flex: 1 }}
        style={{
          cornerRadius: radius,
          ...(Platform.OS === "android"
            ? {}
            : {
                boxShadow: [
                  { offsetX: 0, offsetY: 6, blurRadius: 28, color: theme.composerShadow },
                ],
              }),
        }}
      >
        <View layout={{ flex: 1, overflow: "hidden" }} style={{ cornerRadius: radius }}>
          <DockGlassBackdrop
            cornerRadius={radius}
            interactive={!props.mode.disabled}
            retryPending={props.mode.retryPending}
            spatialOutline={props.metrics.isSpatialVision}
          />
          <Pressable
            onPressStart={() => {
              if (!props.mode.disabled) setPressed(true);
            }}
            onPressCancel={() => setPressed(false)}
            onPress={() => {
              setPressed(false);
              if (props.mode.disabled) return;
              if (props.mode.openSettingsPending) props.onOpenSettings();
              else props.onStart();
            }}
            disabled={props.mode.disabled}
            accessibilityTitle={label}
            layout={{ flex: 1, justifyContent: "center", alignItems: "center" }}
            style={props.mode.disabled ? { opacity: 0.42 } : undefined}
          >
            <Icon
              name={props.mode.openSettingsPending ? "gearshape" : micIcon}
              size={props.metrics.triggerIconSize}
              color={props.mode.retryPending ? theme.primary : theme.icon}
            />
          </Pressable>
        </View>
      </View>
    </SpringMorphView>
  );
}

/**
 * Oversized Liquid Glass dictation dock beside `Composer`, powered by native `SpringMorphView`
 * (UIKit spring + visionOS `UIHoverStyle` on iOS, AndroidX `SpringAnimation` on Android) and
 * native `LevelBarsView` (CALayers on iOS, Canvas on Android — zero 80 ms JS re-renders).
 */
export function DictationMorphDock(props: {
  readonly mode: TriggerMode | MorphedMode;
  readonly metrics: MobileDictationDockMetrics;
  readonly getLevels: () => ReadonlyArray<number>;
  readonly subscribeLevels: (listener: (levels: ReadonlyArray<number>) => void) => () => void;
  readonly elapsedSeconds: number;
  readonly statusLabel: string | null;
  readonly rawAudio?: boolean;
  readonly sendPresentation: ComposerSendPresentation;
  readonly onStart: () => void;
  readonly onStop: () => void;
  readonly onCancel: () => void;
  readonly onSend: (followUp?: ActiveTurnComposerAction) => void;
  readonly onSkipPostProcessing?: (() => void) | undefined;
  readonly onOpenSettings: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [pressed, setPressed] = useState(false);

  const isMorphed = props.mode.kind === "morphed-waveform";
  const [prevMorphed, setPrevMorphed] = useState(isMorphed);
  if (prevMorphed !== isMorphed) {
    setPrevMorphed(isMorphed);
    if (isMorphed) setPressed(false);
  }
  const morphedMode = isMorphed ? props.mode : null;
  const triggerMode = !isMorphed ? props.mode : null;
  const height = isMorphed ? props.metrics.morphedHeight : props.metrics.triggerHeight;
  const radius = height / 2;
  const isVision = props.metrics.isSpatialVision;
  const actionSize = props.metrics.morphedActionSize;
  const micIcon = Platform.OS === "ios" ? "mic.fill" : "mic";

  const triggerLabel = triggerMode
    ? triggerMode.openSettingsPending
      ? m(msg("Open microphone settings"))
      : triggerMode.retryPending
        ? m(msg("Retry transcription"))
        : props.rawAudio
          ? m(msg("Raw audio"))
          : m(msg("Start dictation"))
    : m(msg("Start dictation"));

  const elapsedText = formatDictationElapsed(props.elapsedSeconds);
  const statusText =
    morphedMode?.phase === "recovering"
      ? m(msg("Recovering dictation…"))
      : (props.statusLabel ?? m(msg("Preparing voice input")));

  const followUpActions =
    morphedMode?.canSend && props.sendPresentation.alternate !== null
      ? [props.sendPresentation.action, props.sendPresentation.alternate].filter(
          (action): action is ActiveTurnComposerAction => action !== null,
        )
      : [];

  return (
    <SpringMorphView
      animateMorph
      morphCornerRadius={radius}
      pressed={!isMorphed && pressed && triggerMode?.disabled !== true}
      hoverEnabled={!isMorphed && triggerMode?.disabled !== true}
      hoverShape="capsule"
      hoverEffect="lift"
      layout={
        isMorphed
          ? {
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              height,
            }
          : {
              position: "absolute",
              right: 0,
              bottom: 0,
              width: props.metrics.triggerWidth,
              height,
            }
      }
    >
      <View
        layout={{ flex: 1 }}
        style={{
          cornerRadius: radius,
          ...(Platform.OS === "android"
            ? {}
            : {
                boxShadow: [
                  { offsetX: 0, offsetY: 6, blurRadius: 28, color: theme.composerShadow },
                ],
              }),
        }}
      >
        <View layout={{ flex: 1, overflow: "hidden" }} style={{ cornerRadius: radius }}>
          <DockGlassBackdrop
            cornerRadius={radius}
            interactive={!isMorphed && triggerMode?.disabled !== true}
            retryPending={triggerMode?.retryPending === true}
            spatialOutline={!isMorphed && isVision}
          />

          {morphedMode === null ? (
            <Pressable
              onPressStart={() => {
                if (triggerMode && !triggerMode.disabled) setPressed(true);
              }}
              onPressCancel={() => setPressed(false)}
              onPress={() => {
                setPressed(false);
                if (!triggerMode || triggerMode.disabled) return;
                if (triggerMode.openSettingsPending) props.onOpenSettings();
                else props.onStart();
              }}
              disabled={triggerMode?.disabled === true}
              accessibilityTitle={triggerLabel}
              layout={{ flex: 1, justifyContent: "center", alignItems: "center" }}
              style={triggerMode?.disabled ? { opacity: 0.42 } : undefined}
            >
              <Icon
                name={triggerMode?.openSettingsPending ? "gearshape" : micIcon}
                size={props.metrics.triggerIconSize}
                color={triggerMode?.retryPending ? theme.primary : theme.icon}
              />
            </Pressable>
          ) : (
            <View
              layout={{
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                gap: isVision ? 10 : props.metrics.morphedHeight >= 68 ? 8 : 6,
                paddingLeft: isVision ? 10 : 8,
                paddingRight: isVision ? 10 : 8,
              }}
            >
              {morphedMode.canCancel ? (
                <MorphedActionButton
                  icon="xmark"
                  title={m(msg("Cancel dictation"))}
                  size={actionSize}
                  iconSize={isVision ? 18 : 16}
                  variant="ghost"
                  onPress={props.onCancel}
                />
              ) : null}

              <View
                layout={{
                  flex: 1,
                  minWidth: 0,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                {morphedMode.showsLiveBars ? (
                  <LevelBarsView
                    getLevels={props.getLevels}
                    subscribeLevels={props.subscribeLevels}
                    barWidth={2.5}
                    barColor={theme.foreground}
                    barAlpha={1}
                    layout={{ flex: 1, height: props.metrics.waveformBarHeight }}
                  />
                ) : morphedMode.holdsDimmedWaveform ? (
                  <>
                    <LevelBarsView
                      getLevels={props.getLevels}
                      barWidth={2.5}
                      barColor={theme.foreground}
                      barAlpha={0.45}
                      layout={{ flex: 1, height: props.metrics.waveformBarHeight }}
                    />
                    <ActivityIndicator layout={{ width: 18, height: 18 }} />
                  </>
                ) : (
                  <View
                    layout={{
                      flex: 1,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 8,
                    }}
                  >
                    <ActivityIndicator layout={{ width: 18, height: 18 }} />
                    <Text
                      fontSize={14}
                      color={theme.muted}
                      numberOfLines={1}
                      iosRenderer="core-text"
                      layout={{ flexShrink: 1 }}
                    >
                      {statusText}
                    </Text>
                  </View>
                )}
              </View>

              {morphedMode.phase === "recording" ? (
                <Text
                  fontSize={isVision ? 14 : 12}
                  fontWeight="medium"
                  color={theme.muted}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {elapsedText}
                </Text>
              ) : null}

              {morphedMode.canSkipPostProcessing && props.onSkipPostProcessing ? (
                <SpringMorphView
                  animateMorph={false}
                  hoverEnabled
                  hoverShape="capsule"
                  hoverEffect="highlight"
                  layout={{ height: 36, justifyContent: "center", alignItems: "center" }}
                >
                  <Pressable
                    onPress={props.onSkipPostProcessing}
                    accessibilityTitle={m(
                      msg({ context: "verb, skips cleaning up the transcript" })`Skip`,
                    )}
                    layout={{
                      height: 36,
                      paddingLeft: 12,
                      paddingRight: 12,
                      justifyContent: "center",
                      alignItems: "center",
                      borderWidth: 1,
                    }}
                    style={{
                      cornerRadius: 18,
                      background: theme.subtle,
                      borderColor: theme.borderSubtle,
                    }}
                  >
                    <Text fontSize={12} fontWeight="semibold" color={theme.foreground}>
                      {m(msg({ context: "verb, skips cleaning up the transcript" })`Skip`)}
                    </Text>
                  </Pressable>
                </SpringMorphView>
              ) : null}

              {morphedMode.phase === "recording" || morphedMode.sendPending ? (
                <MorphedActionButton
                  icon={props.sendPresentation.icon}
                  title={props.sendPresentation.label}
                  size={actionSize}
                  iconSize={isVision ? 20 : props.metrics.morphedHeight >= 68 ? 19 : 16}
                  variant="primary"
                  disabled={!morphedMode.canSend}
                  busy={morphedMode.sendPending}
                  onPress={() => props.onSend()}
                  menu={
                    morphedMode.canSend && followUpActions.length > 0 ? (
                      <MenuOverlay
                        accessibilityTitle={m(msg("Choose how to send this message"))}
                        items={followUpActions.map((action) => ({
                          id: action,
                          title: m(FOLLOW_UP_ACTION_LABEL[action]),
                          subtitle: m(FOLLOW_UP_ACTION_SUBTITLE[action]),
                          group: "",
                          on: action === props.sendPresentation.action,
                        }))}
                        onSelect={(id) => props.onSend(id as ActiveTurnComposerAction)}
                        onPress={() => props.onSend()}
                      />
                    ) : null
                  }
                />
              ) : null}

              {morphedMode.canStop ? (
                <MorphedActionButton
                  icon="stop.fill"
                  title={m(msg("Stop voice input"))}
                  size={actionSize}
                  iconSize={isVision ? 18 : 15}
                  variant="secondary"
                  onPress={props.onStop}
                />
              ) : null}
            </View>
          )}
        </View>
      </View>
    </SpringMorphView>
  );
}
