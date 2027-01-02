import {
  formatDictationElapsed,
  resolveDictationMorphedLayout,
  type DictationDockMode,
  type MobileDictationDockMetrics,
} from "@t3tools/client-runtime/voice-input";
import type { ActiveTurnComposerAction } from "@t3tools/client-runtime/state/composer-dispatch";
import { msg, useGT, useMessages } from "gt-react-native";
import { useEffect, useRef } from "react";
import { Platform, Pressable, View, type ColorValue, type PressableProps } from "react-native";
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { HoverEffect } from "../../components/ui/HoverEffect";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import type { ComposerSendPresentation } from "../threads/composerSendPresentation";
import { VoiceWaveform } from "./ComposerDictationControl";
import type { VoiceAudioLevelsAtom } from "./VoiceInputProvider";

const MORPH_SPRING = {
  damping: 24,
  stiffness: 280,
  mass: 0.9,
  reduceMotion: ReduceMotion.System,
} as const;

const PRESS_SPRING = {
  damping: 22,
  stiffness: 420,
  mass: 0.7,
  reduceMotion: ReduceMotion.System,
} as const;

const FOLLOW_UP_ACTION_LABEL = {
  queue: msg({ context: "verb, send after the current turn" })`Queue`,
  steer: msg("Steer now"),
  restart: msg("Restart turn"),
} as const;

const FOLLOW_UP_ACTION_SUBTITLE = {
  queue: msg("Run after the current turn"),
  steer: msg("Interrupt what the agent is doing"),
  restart: msg("Start the turn over with this message"),
} as const;

const AnimatedGlassSurface = Animated.createAnimatedComponent(GlassSurface);

type TriggerMode = Extract<DictationDockMode, { readonly kind: "trigger" }>;
type MorphedMode = Extract<DictationDockMode, { readonly kind: "morphed-waveform" }>;

function MorphedCancelButton(props: {
  readonly accessibilityLabel: string;
  readonly size: number;
  readonly iconSize: number;
  readonly isSpatialVision: boolean;
  readonly onPress: PressableProps["onPress"];
}) {
  return (
    <Pressable
      testID="dictation-morph-cancel"
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      onPress={props.onPress}
      style={({ pressed }) => ({
        width: props.size,
        height: props.size,
        opacity: pressed ? (props.isSpatialVision ? 0.72 : 0.68) : 1,
      })}
      className="shrink-0 items-center justify-center rounded-full"
    >
      <HoverEffect shape="circle" effect="highlight" enabled />
      <View
        pointerEvents="none"
        style={{ width: props.size, height: props.size }}
        className={cn(
          "items-center justify-center rounded-full",
          props.isSpatialVision && "border border-border-subtle bg-subtle",
        )}
      >
        <SymbolView
          name="xmark"
          size={props.iconSize}
          weight="medium"
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
      </View>
    </Pressable>
  );
}

function MorphedActionTile(props: {
  readonly testID?: string;
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly width: number;
  readonly height: number;
  readonly cornerRadius: number;
  readonly iconSize: number;
  readonly variant: "secondary" | "primary";
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly onPress: PressableProps["onPress"];
  // Menu injects onLongPress/android_disableSound on Android and onTouchStart/onPress on iOS.
  readonly onLongPress?: PressableProps["onLongPress"];
  readonly onTouchStart?: PressableProps["onTouchStart"];
  readonly android_disableSound?: PressableProps["android_disableSound"];
}) {
  const isDisabled = props.disabled === true;
  const isLoading = props.loading === true;
  return (
    <Pressable
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ busy: isLoading, disabled: isDisabled && !isLoading }}
      disabled={isDisabled && !isLoading}
      onPress={isDisabled || isLoading ? undefined : props.onPress}
      {...(props.onLongPress !== undefined ? { onLongPress: props.onLongPress } : {})}
      {...(props.onTouchStart !== undefined ? { onTouchStart: props.onTouchStart } : {})}
      {...(props.android_disableSound !== undefined
        ? { android_disableSound: props.android_disableSound }
        : {})}
      style={({ pressed }) => ({
        width: props.width,
        height: props.height,
        borderRadius: props.cornerRadius,
        borderCurve: "continuous",
        opacity: isDisabled && !isLoading ? 0.38 : pressed ? 0.78 : 1,
        transform: [{ scale: pressed && !(isDisabled || isLoading) ? 0.97 : 1 }],
      })}
      className={cn(
        "shrink-0 items-center justify-center",
        props.variant === "primary"
          ? isDisabled && !isLoading
            ? "bg-foreground/12"
            : "bg-primary"
          : "border border-secondary-border bg-secondary",
      )}
    >
      <HoverEffect
        shape="rect"
        cornerRadius={props.cornerRadius}
        effect="highlight"
        enabled={!(isDisabled && !isLoading)}
      />
      {isLoading ? (
        <AppActivityIndicator
          size="small"
          colorClassName={
            props.variant === "primary"
              ? "accent-primary-foreground"
              : "accent-secondary-foreground"
          }
        />
      ) : (
        <SymbolView
          name={props.icon}
          size={props.iconSize}
          weight="semibold"
          tintColorClassName={
            props.variant === "primary"
              ? isDisabled
                ? "accent-foreground"
                : "accent-primary-foreground"
              : "accent-secondary-foreground"
          }
          type="monochrome"
        />
      )}
    </Pressable>
  );
}

/**
 * Oversized Liquid Glass dictation orb shown right beside the compose orb in large-text
 * hidden-orb mode (`isHiddenAsOrb`), morphing straight into the waveform on tap without
 * focusing the text editor or flashing the software keyboard.
 */
export function DictationOrbTrigger(props: {
  readonly mode: TriggerMode;
  readonly metrics: MobileDictationDockMetrics;
  readonly fallbackSurfaceColor?: ColorValue;
  readonly rawAudio?: boolean;
  readonly onStart: () => void;
}) {
  const gt = useGT();
  const pressScale = useSharedValue(1);
  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pressScale.value }],
  }));

  const size = props.metrics.orbSize;
  const radius = size / 2;
  const label = props.rawAudio ? gt`Raw audio` : gt`Start dictation`;

  return (
    <Animated.View
      className={
        Platform.OS === "android" ? undefined : "shadow-[0_6px_28px] shadow-adaptive-black-a15-a35"
      }
      style={[
        {
          width: size,
          height: size,
          borderRadius: radius,
          borderCurve: "circular",
        },
        animatedStyle,
      ]}
    >
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          inset: 0,
          borderRadius: radius,
          borderCurve: "circular",
          overflow: "hidden",
        }}
      >
        <GlassSurface
          chrome="none"
          fallbackColor={props.fallbackSurfaceColor}
          fallbackClassName="border border-composer-border"
          glassEffectStyle="regular"
          pointerEvents="none"
          tintColor="transparent"
          style={{ position: "absolute", inset: 0, borderRadius: radius, borderCurve: "circular" }}
        >
          {null}
        </GlassSurface>
      </View>
      <Pressable
        accessibilityLabel={label}
        accessibilityRole="button"
        accessibilityState={{ disabled: props.mode.disabled }}
        disabled={props.mode.disabled}
        onPressIn={() => {
          if (!props.mode.disabled) pressScale.set(withSpring(0.94, PRESS_SPRING));
        }}
        onPressOut={() => {
          pressScale.set(withSpring(1, PRESS_SPRING));
        }}
        onPress={() => {
          if (props.mode.disabled) return;
          props.onStart();
        }}
        className={cn(
          "flex-1 items-center justify-center rounded-full",
          props.metrics.isSpatialVision && "border border-border",
        )}
        style={{ opacity: props.mode.disabled ? 0.42 : 1 }}
      >
        <HoverEffect shape="circle" effect="lift" enabled={!props.mode.disabled} />
        <SymbolView
          name="mic.fill"
          size={props.metrics.triggerIconSize}
          weight="semibold"
          tintColorClassName="accent-icon"
          type="monochrome"
        />
      </Pressable>
    </Animated.View>
  );
}

/**
 * Oversized Liquid Glass dictation dock sitting beside the primary `ThreadComposer`.
 * Pressing it springs smoothly in place on the Reanimated UI thread into the full-width
 * live `T3LevelBarsView` waveform capsule with Cancel, elapsed timer, Stop, and one-tap Send.
 */
export function DictationMorphDock(props: {
  readonly mode: TriggerMode | MorphedMode;
  readonly metrics: MobileDictationDockMetrics;
  readonly fallbackSurfaceColor?: ColorValue;
  readonly rowWidth: number;
  readonly audioLevels: VoiceAudioLevelsAtom;
  readonly elapsedSeconds: number;
  readonly statusLabel: string | null;
  readonly rawAudio?: boolean;
  readonly sendAccessibilityLabel: string;
  readonly sendPresentation: ComposerSendPresentation;
  readonly onStart: () => void;
  readonly onStop: () => void;
  readonly onCancel: () => void;
  readonly onSend: (followUp?: ActiveTurnComposerAction) => void;
  readonly onSkipPostProcessing?: (() => void) | undefined;
  readonly onOpenSettings: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const isMorphed = props.mode.kind === "morphed-waveform";
  const morphedMode = isMorphed ? props.mode : null;
  const triggerMode = !isMorphed ? props.mode : null;

  const morphedLayout = resolveDictationMorphedLayout(props.metrics, props.rowWidth);

  const targetWidth = isMorphed
    ? props.rowWidth > 0
      ? props.rowWidth
      : props.metrics.triggerWidth
    : props.metrics.triggerWidth;
  const targetHeight = isMorphed ? morphedLayout.barHeight : props.metrics.triggerHeight;
  const targetRadius = isMorphed
    ? morphedLayout.barCornerRadius
    : props.metrics.triggerCornerRadius;

  const widthSV = useSharedValue(props.metrics.triggerWidth);
  const heightSV = useSharedValue(props.metrics.triggerHeight);
  const radiusSV = useSharedValue(props.metrics.triggerCornerRadius);
  const morphedSV = useSharedValue(0);
  const pressScaleSV = useSharedValue(1);
  const prevMorphedRef = useRef<boolean>(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives finite UI-thread spring morph between trigger and live waveform
  useEffect(() => {
    const wasMorphed = prevMorphedRef.current;
    prevMorphedRef.current = isMorphed;
    if (wasMorphed && isMorphed && props.rowWidth > 0) {
      // Track rotation/split-view resize smoothly without rubber-banding while already morphed.
      widthSV.set(targetWidth);
    } else if (targetWidth > 0) {
      widthSV.set(withSpring(targetWidth, MORPH_SPRING));
    }
    heightSV.set(withSpring(targetHeight, MORPH_SPRING));
    radiusSV.set(withSpring(targetRadius, MORPH_SPRING));
    morphedSV.set(withSpring(isMorphed ? 1 : 0, MORPH_SPRING));
    if (isMorphed) {
      pressScaleSV.set(withSpring(1, PRESS_SPRING));
    }
  }, [
    isMorphed,
    targetWidth,
    targetHeight,
    targetRadius,
    props.rowWidth,
    widthSV,
    heightSV,
    radiusSV,
    morphedSV,
    pressScaleSV,
  ]);

  const outerStyle = useAnimatedStyle(() => ({
    width: widthSV.value,
    height: heightSV.value,
    borderRadius: radiusSV.value,
    borderCurve: "continuous" as const,
    transform: [{ scale: pressScaleSV.value }],
  }));

  const shapeStyle = useAnimatedStyle(() => ({
    borderRadius: radiusSV.value,
    borderCurve: "continuous" as const,
  }));

  const triggerLayerStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, 1 - morphedSV.value * 2.2),
  }));

  const waveformLayerStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, (morphedSV.value - 0.2) / 0.8),
  }));

  const triggerLabel = triggerMode
    ? triggerMode.openSettingsPending
      ? gt`Open microphone settings`
      : triggerMode.retryPending
        ? gt`Retry transcription`
        : props.rawAudio
          ? gt`Raw audio`
          : gt`Start dictation`
    : gt`Start dictation`;

  const retryPending = triggerMode?.retryPending === true;
  const isVision = props.metrics.isSpatialVision;
  const elapsedText = formatDictationElapsed(props.elapsedSeconds);
  const preparingOrRecoveringStatus =
    morphedMode?.phase === "recovering"
      ? gt`Recovering dictation…`
      : (props.statusLabel ?? gt`Preparing voice input`);
  const dimmedStatusLabel =
    morphedMode?.phase === "recovering"
      ? gt`Recovering dictation…`
      : (props.statusLabel ?? gt({ context: "voice input status" })`Transcribing`);

  const sendButton = morphedMode ? (
    <MorphedActionTile
      testID="dictation-morph-send"
      accessibilityLabel={props.sendAccessibilityLabel}
      icon={props.sendPresentation.icon}
      width={morphedLayout.actionButtonWidth}
      height={morphedLayout.actionButtonHeight}
      cornerRadius={morphedLayout.actionCornerRadius}
      iconSize={morphedLayout.sendIconSize}
      variant="primary"
      disabled={!morphedMode.canSend}
      loading={morphedMode.sendPending}
      onPress={() => props.onSend()}
    />
  ) : null;

  const followUpActions =
    morphedMode?.canSend &&
    props.sendPresentation.offersFollowUpChoice &&
    props.sendPresentation.action !== null
      ? [props.sendPresentation.action, props.sendPresentation.alternate].filter(
          (action): action is ActiveTurnComposerAction => action !== null,
        )
      : [];

  const sendControl =
    sendButton && followUpActions.length > 0 ? (
      <Menu
        accessibilityLabel={gt`Choose how to send this message`}
        shouldOpenOnLongPress
        actions={followUpActions.map((action) => ({
          id: action,
          title: messages(FOLLOW_UP_ACTION_LABEL[action]),
          subtitle: messages(FOLLOW_UP_ACTION_SUBTITLE[action]),
          state: action === props.sendPresentation.action ? ("on" as const) : ("off" as const),
        }))}
        onPressAction={({ nativeEvent }) =>
          props.onSend(nativeEvent.event as ActiveTurnComposerAction)
        }
      >
        {sendButton}
      </Menu>
    ) : (
      sendButton
    );

  const showsSendAction =
    morphedMode !== null && (morphedMode.phase === "recording" || morphedMode.sendPending);
  const showsStopAction = morphedMode?.canStop === true;

  return (
    <Animated.View
      testID="dictation-morph-dock"
      className={
        Platform.OS === "android" ? undefined : "shadow-[0_6px_28px] shadow-adaptive-black-a15-a35"
      }
      style={outerStyle}
    >
      <Animated.View
        pointerEvents="none"
        style={[{ position: "absolute", inset: 0, overflow: "hidden" }, shapeStyle]}
      >
        <AnimatedGlassSurface
          chrome="none"
          fallbackColor={props.fallbackSurfaceColor}
          fallbackClassName={
            retryPending ? "border border-primary/45" : "border border-composer-border"
          }
          glassEffectStyle="regular"
          pointerEvents="none"
          tintColor="transparent"
          style={[{ position: "absolute", inset: 0 }, shapeStyle]}
        >
          {null}
        </AnimatedGlassSurface>
      </Animated.View>

      {/* Idle / Error Oversized Trigger Layer */}
      <Animated.View
        pointerEvents={isMorphed ? "none" : "auto"}
        accessibilityElementsHidden={isMorphed}
        importantForAccessibility={isMorphed ? "no-hide-descendants" : "auto"}
        style={[{ position: "absolute", inset: 0 }, triggerLayerStyle]}
      >
        <Pressable
          testID="dictation-morph-trigger"
          accessibilityLabel={triggerLabel}
          accessibilityRole="button"
          accessibilityState={{ disabled: triggerMode?.disabled === true }}
          disabled={triggerMode?.disabled === true || isMorphed}
          onPressIn={() => {
            if (!isMorphed && triggerMode && !triggerMode.disabled) {
              pressScaleSV.set(withSpring(0.94, PRESS_SPRING));
            }
          }}
          onPressOut={() => {
            pressScaleSV.set(withSpring(1, PRESS_SPRING));
          }}
          onPress={() => {
            if (isMorphed || !triggerMode || triggerMode.disabled) return;
            if (triggerMode.openSettingsPending) props.onOpenSettings();
            else props.onStart();
          }}
          className={cn(
            "flex-1 items-center justify-center rounded-full",
            retryPending && "border border-primary/45 bg-primary/14",
            isVision && !retryPending && "border border-border",
          )}
          style={{ opacity: triggerMode?.disabled ? 0.42 : 1 }}
        >
          <HoverEffect
            shape="capsule"
            effect="lift"
            enabled={!isMorphed && triggerMode?.disabled !== true}
          />
          <SymbolView
            name={triggerMode?.openSettingsPending ? "gearshape" : "mic.fill"}
            size={props.metrics.triggerIconSize}
            weight="semibold"
            tintColorClassName={retryPending ? "accent-primary" : "accent-icon"}
            type="monochrome"
          />
        </Pressable>
      </Animated.View>

      {/* Morphed Live Waveform Layer */}
      {morphedMode ? (
        <Animated.View
          testID="dictation-morph-waveform"
          pointerEvents="auto"
          style={[
            {
              flex: 1,
              flexDirection: "row",
              alignItems: "center",
              padding: morphedLayout.barPadding,
              gap: morphedLayout.sectionGap,
            },
            waveformLayerStyle,
          ]}
        >
          <View
            style={{
              flex: 1,
              minWidth: 0,
              flexDirection: "row",
              alignItems: "center",
              gap: morphedLayout.cancelGap,
            }}
          >
            {morphedMode.canCancel ? (
              <MorphedCancelButton
                accessibilityLabel={gt`Cancel dictation`}
                size={morphedLayout.cancelSize}
                iconSize={morphedLayout.cancelIconSize}
                isSpatialVision={isVision}
                onPress={props.onCancel}
              />
            ) : null}

            <View className="min-w-0 flex-1 justify-center">
              {morphedMode.showsLiveBars ? (
                <View className="min-w-0 items-center justify-center gap-1">
                  <View className="w-full flex-row items-center">
                    <VoiceWaveform
                      audioLevels={props.audioLevels}
                      height={morphedLayout.waveformBarHeight}
                    />
                  </View>
                  <Text
                    accessibilityLabel={elapsedText}
                    numberOfLines={1}
                    className={cn(
                      "font-t3-medium text-foreground-muted",
                      isVision ? "text-sm" : "text-xs",
                    )}
                    style={{ fontVariant: ["tabular-nums"] }}
                  >
                    {elapsedText}
                  </Text>
                </View>
              ) : morphedMode.holdsDimmedWaveform ? (
                <View
                  accessible
                  accessibilityLiveRegion="polite"
                  accessibilityLabel={dimmedStatusLabel}
                  className="min-w-0 flex-row items-center gap-2"
                >
                  <View className="min-w-0 flex-1 flex-row items-center opacity-45">
                    <VoiceWaveform
                      audioLevels={props.audioLevels}
                      height={morphedLayout.waveformBarHeight}
                    />
                  </View>
                  {!morphedMode.sendPending ? (
                    <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
                  ) : null}
                </View>
              ) : (
                <View
                  accessible
                  accessibilityLiveRegion="polite"
                  accessibilityLabel={preparingOrRecoveringStatus}
                  className="min-w-0 flex-row items-center justify-center gap-2"
                >
                  <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
                  <Text
                    numberOfLines={1}
                    className="shrink text-sm font-t3-medium text-foreground-muted"
                  >
                    {preparingOrRecoveringStatus}
                  </Text>
                </View>
              )}
            </View>
          </View>

          {morphedMode.canSkipPostProcessing && props.onSkipPostProcessing ? (
            <Pressable
              accessibilityLabel={gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
              accessibilityRole="button"
              onPress={props.onSkipPostProcessing}
              className="h-[44px] shrink-0 items-center justify-center rounded-full border border-border-subtle bg-subtle px-4 active:opacity-70"
            >
              <HoverEffect shape="capsule" effect="highlight" />
              <Text className="text-sm font-t3-semibold text-foreground">
                {gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
              </Text>
            </Pressable>
          ) : null}

          {showsSendAction || showsStopAction ? (
            <View
              testID="dictation-morph-actions"
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: morphedLayout.actionGap,
                flexShrink: 0,
              }}
            >
              {showsSendAction ? sendControl : null}

              {showsStopAction ? (
                <MorphedActionTile
                  testID="dictation-morph-stop"
                  accessibilityLabel={gt`Stop voice input`}
                  icon="stop.fill"
                  width={morphedLayout.actionButtonWidth}
                  height={morphedLayout.actionButtonHeight}
                  cornerRadius={morphedLayout.actionCornerRadius}
                  iconSize={morphedLayout.stopIconSize}
                  variant="secondary"
                  onPress={props.onStop}
                />
              ) : null}
            </View>
          ) : null}
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}
