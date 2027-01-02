import type { SubagentPillSegment } from "@t3tools/client-runtime/state/thread-subagents";
import type { ThreadTrailingEndAction } from "@t3tools/client-runtime/state/thread-traversal";
import { GlassContainer, GlassView } from "expo-glass-effect";
import { part, plural, useGT } from "gt-react-native";
import * as Haptics from "expo-haptics";
import { Fragment, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  type LayoutChangeEvent,
  Platform,
  Pressable,
  useWindowDimensions,
  View,
} from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  ReduceMotion,
  runOnJS,
  type SharedValue,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { withUniwind } from "uniwind";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolViewProps } from "../../components/ui/AppSymbol";
import { ControlPill } from "../../components/ui/ControlPill";
import { HoverEffect } from "../../components/ui/HoverEffect";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../native/native-glass";
import { IS_RUNNING_ON_VISION } from "../../native/vision";
import { BrowserPreviewButton } from "../browser/browser-preview-button";
import { DevicePreviewButton } from "../devices/device-preview-button";
import type { FloatingStatusAction, FloatingWorkingStatus } from "./floating-working-status";
import type { ChatListStepOutcome } from "@t3tools/shared/chatList";
import {
  resolveFloatingWorkingControlHorizontalLayout,
  resolveFloatingWorkingControlMetrics,
} from "./floating-working-control-layout";
import type { ThreadMessageStepDirection, ThreadMessageStepRequest } from "./thread-message-step";
import {
  createMessageStepScrub,
  type MessageStepScrub,
  type MessageStepScrubHudState,
} from "./thread-message-step-scrub";
import { ShimmeringWorkContent } from "./thread-work-log";

const METRICS = resolveFloatingWorkingControlMetrics(IS_RUNNING_ON_VISION);
// Keep GlassContainer spacing strictly smaller than the 8pt navGroupGap so adjacent Liquid Glass
// capsules and circles share one sampling region without merging into a single blob at rest.
const GLASS_MERGE_SPACING = 6;
const CONTROL_ENTERING = FadeIn.duration(180).reduceMotion(ReduceMotion.System);
const CONTROL_EXITING = FadeOut.duration(120).reduceMotion(ReduceMotion.System);
const CONTROL_TIMING = {
  duration: 240,
  easing: Easing.out(Easing.cubic),
  reduceMotion: ReduceMotion.System,
} as const;
const NO_SETTLE = () => {};
// A held arrow hears the finger's distance in steps this size, so a slow drag stays quiet.
const MESSAGE_STEP_DISTANCE_BUCKET_PT = 8;
const MESSAGE_STEP_HAPTICS = {
  selection: () => void Haptics.selectionAsync(),
  engage: (doubleTap: boolean) =>
    void Haptics.impactAsync(
      doubleTap ? Haptics.ImpactFeedbackStyle.Medium : Haptics.ImpactFeedbackStyle.Light,
    ),
  boundary: () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid),
};
const LABEL_ENTERING = FadeIn.duration(160).delay(80).reduceMotion(ReduceMotion.System);
const LABEL_EXITING = FadeOut.duration(100).reduceMotion(ReduceMotion.System);
const LAST_READ_ICON = "bookmark.fill" as const;
const SCROLL_TO_END_ICON = {
  ios: "arrow.down.to.line",
  android: "keyboard_arrow_down",
} as const;
const RETURN_TO_ORIGIN_ICON = "arrow.uturn.backward" as const;

// Expo reapplies glass after layout or reattachment, restoring material UIKit can lose behind visible labels.
const UniwindGlassView = withUniwind(GlassView, {
  style: { fromClassName: "className" },
});
const UniwindGlassContainer = withUniwind(GlassContainer, {
  style: { fromClassName: "className" },
});
const AnimatedGlassView = Animated.createAnimatedComponent(UniwindGlassView);

// Segment widths feed back into labelWidth; ignore sub-point changes to avoid rounding-driven ellipsis loops.
function settleWidth(next: number) {
  return (current: number) => (Math.abs(current - next) < 1 ? current : next);
}

export const FLOATING_WORKING_CONTROL_COVERAGE = METRICS.coverage;

export function FloatingWorkingControl(props: {
  readonly colorScheme: "light" | "dark";
  readonly status: FloatingWorkingStatus | null;
  readonly extensionStatus?: { readonly label: string; readonly onPress: () => void } | null;
  readonly devicePreview: { readonly count: number; readonly onPress: () => void } | null;
  readonly browserPreview: { readonly count: number; readonly onPress: () => void } | null;
  readonly showLastRead?: boolean;
  readonly onJumpToLastRead?: () => void;
  readonly showStepButtons?: boolean;
  readonly canStepPrevious?: boolean;
  readonly canStepNext?: boolean;
  readonly trailingAction?: ThreadTrailingEndAction;
  readonly showScrollToEnd: boolean;
  readonly onScrollToEnd: () => void;
  readonly onReturnToOrigin?: () => void;
  /** Steps the feed between messages; stays mounted on scrollable threads even at the bottom. */
  readonly onStepMessage?: (
    direction: ThreadMessageStepDirection,
    request?: ThreadMessageStepRequest,
  ) => ChatListStepOutcome;
  /** Puts the row a held step arrow left off its line onto it, once the arrow is let go. */
  readonly onSettleMessageStep?: () => void;
  readonly agents: SubagentPillSegment | null;
  readonly onOpenAgents: () => void;
  readonly queuedCount: number;
  readonly onOpenQueue: () => void;
  readonly lift?: SharedValue<number>;
  /**
   * "in-flow" renders directly inside a bottom-anchored parent so the buttons stay inside every
   * ancestor UIView's bounds (critical for visionOS out-of-process eye-gaze targeting).
   */
  readonly positioned?: "overlay" | "in-flow";
  /** True when rendered inside the opaque docked request tray above a pending request card. */
  readonly dockedInTray?: boolean;
  /** True when floating directly over a sliding opaque request tray (iOS PendingUserInputCard). */
  readonly opaqueShelf?: boolean;
}) {
  const gt = useGT();
  const { width: windowWidth } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const [overlayWidth, setOverlayWidth] = useState(windowWidth);
  const [queueWidth, setQueueWidth] = useState(0);
  const [actionWidth, setActionWidth] = useState(0);
  const [extensionWidth, setExtensionWidth] = useState(0);
  const extensionStatus = props.extensionStatus ?? null;
  const extensionOnly = props.status?.kind === "extension";
  const useGlass = NATIVE_LIQUID_GLASS_SUPPORTED && !extensionOnly;
  const actions: ReadonlyArray<FloatingStatusAction> =
    props.status?.kind === "goal"
      ? props.status.actions
      : props.status?.kind === "stop" && props.status.action !== null
        ? [props.status.action]
        : [];
  const [agentsWidth, setAgentsWidth] = useState(0);
  const hasQueue = props.queuedCount > 0;
  const hasPreview = props.devicePreview !== null || props.browserPreview !== null;
  const [previewWidth, setPreviewWidth] = useState(0);
  const [stepScrubHud, setStepScrubHud] = useState<MessageStepScrubHudState | null>(null);
  const { onStepMessage } = props;
  const onSettleMessageStep = props.onSettleMessageStep ?? NO_SETTLE;
  const agents = props.agents;
  const hasAgents = agents !== null;

  const showLastRead = props.showLastRead === true && props.onJumpToLastRead !== undefined;
  const trailingAction: ThreadTrailingEndAction =
    props.trailingAction !== undefined
      ? props.trailingAction
      : props.showScrollToEnd
        ? "scroll-to-end"
        : null;
  const showTrailingButton =
    trailingAction === "scroll-to-end" ||
    (trailingAction === "return-to-origin" && props.onReturnToOrigin !== undefined);
  const showStepButtons =
    onStepMessage !== undefined && (props.showStepButtons ?? showTrailingButton);
  const canStepPrevious = props.canStepPrevious ?? showStepButtons;
  const canStepNext = props.canStepNext ?? trailingAction === "scroll-to-end";
  const hasNavControls = showLastRead || showStepButtons || showTrailingButton;

  const { reservedWidth } = resolveFloatingWorkingControlHorizontalLayout({
    metrics: METRICS,
    showLastRead,
    showStepButtons,
    showTrailingButton,
  });
  const availableLabelWidth = Math.max(
    0,
    Math.min(overlayWidth, windowWidth) -
      reservedWidth -
      (actions.length > 0 ? actionWidth : 0) -
      (hasQueue ? queueWidth : 0) -
      (hasAgents ? agentsWidth : 0) -
      (hasPreview ? previewWidth : 0),
  );
  const labelWidth = Math.max(
    0,
    availableLabelWidth - (extensionStatus === null ? 0 : extensionWidth),
  );

  const lift = props.lift;
  const inFlow = props.positioned === "in-flow";
  const dockedInTray = props.dockedInTray === true;
  const opaqueShelf = props.opaqueShelf === true;
  const liftStyle = useAnimatedStyle(() =>
    inFlow
      ? {
          marginBottom:
            (dockedInTray ? 4 : opaqueShelf ? 0 : METRICS.bottomGap) + (lift?.value ?? 0),
        }
      : { transform: [{ translateY: -(lift?.value ?? 0) }] },
  );

  // Animate an in-flow sizer for native glass layout. Measure labels at fixed width to avoid repeated animation retargeting.
  const capsuleWidth = useSharedValue<number | null>(null);
  const measuredWidthRef = useRef<number | null>(null);
  const handleLabelLayout = (event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    if (width === measuredWidthRef.current) {
      return;
    }
    const first = measuredWidthRef.current === null;
    measuredWidthRef.current = width;
    capsuleWidth.set(first ? width : withTiming(width, CONTROL_TIMING));
  };
  const hasStatus = props.status !== null;
  const hasCapsule = hasStatus || hasQueue || hasAgents || hasPreview;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the Reanimated capsule width value and measured width when the status goes away
  useEffect(() => {
    if (!hasStatus) {
      measuredWidthRef.current = null;
      capsuleWidth.set(null);
    }
  }, [capsuleWidth, hasStatus]);
  const capsuleSizerStyle = useAnimatedStyle(() => ({
    width: capsuleWidth.value ?? 0,
  }));

  // Pressing a navigation pill can hide or morph it, so it acts on release, not press-in: React
  // Native's responder stays on a view removed mid-touch, and the next tap (often Send) is lost.
  if (!hasCapsule && !hasNavControls) {
    return null;
  }

  const previewCompact =
    hasStatus ||
    hasAgents ||
    hasQueue ||
    (props.devicePreview !== null && props.browserPreview !== null);
  const statusInteractive =
    props.status?.kind === "connection" ||
    props.status?.kind === "extension" ||
    props.status?.kind === "child-input" ||
    props.status?.kind === "goal";
  const capsuleInteractive =
    statusInteractive ||
    extensionStatus !== null ||
    actions.length > 0 ||
    hasQueue ||
    hasAgents ||
    hasPreview;
  const rowHeightClass = IS_RUNNING_ON_VISION ? "h-[56px]" : "h-11";
  const statusContent =
    props.status !== null ? (
      <View
        pointerEvents={statusInteractive ? "box-none" : "none"}
        className={`${rowHeightClass} items-center justify-center overflow-hidden`}
      >
        <Animated.View className={rowHeightClass} style={capsuleSizerStyle} />
        <View
          pointerEvents={statusInteractive ? "box-none" : "none"}
          className={`absolute ${rowHeightClass} items-center justify-center`}
          style={{ width: labelWidth }}
        >
          <FloatingStatusLabel
            key={
              props.status.kind === "extension"
                ? props.status.kind
                : `${props.status.kind}:${props.status.label}`
            }
            status={props.status}
            onLayout={handleLabelLayout}
          />
        </View>
      </View>
    ) : null;

  const capsuleContent = (
    <View className="flex-row items-center">
      {statusContent}
      {extensionStatus !== null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={extensionStatus.label}
          accessibilityHint={gt`Shows the full Pi status`}
          onPress={extensionStatus.onPress}
          onLayout={(event) => setExtensionWidth(settleWidth(event.nativeEvent.layout.width))}
          style={{ maxWidth: availableLabelWidth * 0.5 }}
          className={`${rowHeightClass} flex-row items-center rounded-full px-3 active:opacity-70`}
        >
          <HoverEffect shape="capsule" effect="highlight" />
          {hasStatus ? (
            <View pointerEvents="none" className="absolute left-0 h-4 w-px bg-border" />
          ) : null}
          <Text className="shrink font-t3-medium text-xs text-foreground" numberOfLines={1}>
            {extensionStatus.label}
          </Text>
        </Pressable>
      ) : null}
      {actions.length > 0 ? (
        <View
          onLayout={(event) => setActionWidth(settleWidth(event.nativeEvent.layout.width))}
          className={`${rowHeightClass} flex-row items-center`}
        >
          {actions.map((action) => (
            <Fragment key={action.label}>
              <View className="h-4 w-px bg-border" />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={action.accessibilityLabel}
                accessibilityState={{ disabled: action.disabled }}
                disabled={action.disabled}
                onPress={action.onPress}
                className={`${rowHeightClass} items-center justify-center rounded-full px-3 active:opacity-70 ${action.disabled ? "opacity-50" : ""}`}
              >
                <HoverEffect shape="capsule" effect="highlight" enabled={!action.disabled} />
                <Text className="font-t3-medium text-xs text-foreground" numberOfLines={1}>
                  {action.label}
                </Text>
              </Pressable>
            </Fragment>
          ))}
        </View>
      ) : null}
      {hasPreview ? (
        <View
          className={`${rowHeightClass} flex-row items-center`}
          onLayout={(event) => setPreviewWidth(settleWidth(event.nativeEvent.layout.width))}
        >
          {hasStatus ? <View className="h-4 w-px bg-border" /> : null}
          {props.devicePreview !== null ? (
            <DevicePreviewButton {...props.devicePreview} compact={previewCompact} />
          ) : null}
          {props.browserPreview !== null ? (
            <BrowserPreviewButton {...props.browserPreview} compact={previewCompact} />
          ) : null}
        </View>
      ) : null}
      {agents !== null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open agents, ${{ agents: agents.accessibilityLabel }}`}
          accessibilityHint={gt`Opens this turn's subagents`}
          onPress={props.onOpenAgents}
          onLayout={(event) => setAgentsWidth(settleWidth(event.nativeEvent.layout.width))}
          className="h-11 flex-row items-center gap-1.5 px-3 active:opacity-70"
        >
          {hasStatus || hasPreview ? <View className="absolute left-0 h-4 w-px bg-border" /> : null}
          <SymbolView name="person.2" size={13} tintColorClassName="accent-foreground" />
          <Text className="font-t3-medium text-xs tabular-nums" numberOfLines={1}>
            {agents.label}
          </Text>
        </Pressable>
      ) : null}
      {hasQueue ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`${plural(
            { count: props.queuedCount },
            {
              one: part`Open queue, ${{ count: props.queuedCount }} message`,
              other: part`Open queue, ${{ count: props.queuedCount }} messages`,
            },
          )}`}
          accessibilityHint={gt`Opens queued messages to send now, edit, or remove`}
          onPress={props.onOpenQueue}
          onLayout={(event) => setQueueWidth(settleWidth(event.nativeEvent.layout.width))}
          style={{ maxWidth: Math.min(overlayWidth, windowWidth) * 0.45 }}
          className={`${rowHeightClass} flex-row items-center gap-2 rounded-full px-3 active:opacity-70`}
        >
          <HoverEffect shape="capsule" effect="highlight" />
          {hasStatus || hasPreview || hasAgents ? (
            <View pointerEvents="none" className="absolute left-0 h-4 w-px bg-border" />
          ) : null}
          <SymbolView name="list.number" size={13} tintColorClassName="accent-foreground" />
          <Text className="shrink font-t3-medium text-xs tabular-nums" numberOfLines={1}>
            {gt`${plural(
              { count: props.queuedCount },
              {
                other: part`${{ count: props.queuedCount }} queued`,
              },
            )}`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );

  const shelfClassName = opaqueShelf
    ? Platform.OS === "android"
      ? "border-t border-border-subtle bg-thread-canvas pt-2 pb-1.5"
      : "border-t border-border-subtle bg-screen pt-2 pb-1.5"
    : dockedInTray
      ? "pt-2 pb-0.5"
      : "";

  return (
    <Animated.View
      pointerEvents={opaqueShelf || dockedInTray ? "auto" : "box-none"}
      className={
        inFlow
          ? `z-20 w-full items-center ${shelfClassName}`
          : `absolute left-0 right-0 z-20 items-center ${shelfClassName}`
      }
      style={inFlow ? liftStyle : [{ top: -METRICS.overlayOffset }, liftStyle]}
      onLayout={(event) => setOverlayWidth(event.nativeEvent.layout.width)}
      entering={useGlass || extensionOnly || reducedMotion ? undefined : CONTROL_ENTERING}
      exiting={useGlass || extensionOnly || reducedMotion ? undefined : CONTROL_EXITING}
    >
      {stepScrubHud !== null ? (
        <View
          pointerEvents="none"
          style={{ bottom: METRICS.buttonSize + 8 }}
          className="absolute z-30 flex-row items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 shadow-sm shadow-black/15"
        >
          <Text className="font-t3-semibold text-2xs text-foreground">
            {stepScrubHud.filter === "assistant"
              ? gt`← Agent`
              : stepScrubHud.filter === "user"
                ? gt`You →`
                : gt`All`}
          </Text>
          <Text className="font-t3-medium text-2xs tabular-nums text-foreground-muted">
            {`· ${(stepScrubHud.intervalMs / 1000).toFixed(1)}s`}
          </Text>
        </View>
      ) : null}
      {IS_RUNNING_ON_VISION ? (
        <View
          pointerEvents="box-none"
          className="flex-row items-center"
          style={{ gap: METRICS.rowGap }}
        >
          {hasCapsule ? (
            <View
              pointerEvents={capsuleInteractive ? "box-none" : "none"}
              style={{ height: METRICS.buttonSize }}
              className="items-center justify-center rounded-full"
            >
              {useGlass ? (
                <UniwindGlassView
                  pointerEvents="none"
                  colorScheme={props.colorScheme}
                  glassEffectStyle="regular"
                  isInteractive={false}
                  className="absolute inset-0 rounded-full"
                />
              ) : (
                <View
                  pointerEvents="none"
                  className="absolute inset-0 rounded-full border border-border bg-glass-fallback shadow-md shadow-black/10"
                />
              )}
              <View
                pointerEvents="none"
                className="absolute inset-0 rounded-full border border-border-subtle"
              />
              {capsuleContent}
            </View>
          ) : null}

          {hasNavControls ? (
            <View
              pointerEvents="box-none"
              className="flex-row items-center"
              style={{ gap: METRICS.navGroupGap }}
            >
              {showLastRead && props.onJumpToLastRead ? (
                <VisionCircularControlShell
                  key="last-read-nav"
                  colorScheme={props.colorScheme}
                  useGlass={NATIVE_LIQUID_GLASS_SUPPORTED}
                  visible
                >
                  <VisionNavCircleButton
                    accessibilityLabel={gt`Jump to last-read message`}
                    icon={LAST_READ_ICON}
                    onPress={props.onJumpToLastRead}
                  />
                </VisionCircularControlShell>
              ) : null}
              {showStepButtons && onStepMessage ? (
                <MessageStepButtons
                  key="step-nav"
                  colorScheme={props.colorScheme}
                  canStepPrevious={canStepPrevious}
                  canStepNext={canStepNext}
                  onStep={onStepMessage}
                  onSettle={onSettleMessageStep}
                  onHudChange={setStepScrubHud}
                  useGlass={NATIVE_LIQUID_GLASS_SUPPORTED}
                  visible
                />
              ) : null}
              {showTrailingButton ? (
                <VisionCircularControlShell
                  key="trailing-nav"
                  colorScheme={props.colorScheme}
                  useGlass={NATIVE_LIQUID_GLASS_SUPPORTED}
                  visible
                >
                  <VisionNavCircleButton
                    accessibilityLabel={
                      trailingAction === "return-to-origin"
                        ? gt`Back to previous message`
                        : gt`Scroll to end`
                    }
                    icon={
                      trailingAction === "return-to-origin"
                        ? RETURN_TO_ORIGIN_ICON
                        : SCROLL_TO_END_ICON
                    }
                    onPress={
                      trailingAction === "return-to-origin" && props.onReturnToOrigin
                        ? props.onReturnToOrigin
                        : props.onScrollToEnd
                    }
                  />
                </VisionCircularControlShell>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : (hasCapsule ? useGlass : NATIVE_LIQUID_GLASS_SUPPORTED) ? (
        <UniwindGlassContainer
          spacing={GLASS_MERGE_SPACING}
          pointerEvents="box-none"
          className="flex-row items-center"
          style={{ gap: METRICS.navGroupGap }}
        >
          {hasCapsule ? (
            /* No overflow-hidden on interactive GlassView: clipsToBounds clips UIKit's interactive glass highlight inside the expanding rim. */
            <AnimatedGlassView
              colorScheme={props.colorScheme}
              glassEffectStyle="regular"
              isInteractive={capsuleInteractive}
              pointerEvents={capsuleInteractive ? "box-none" : "none"}
              className="h-11 items-center justify-center rounded-full"
              style={
                hasNavControls
                  ? { marginRight: Math.max(0, METRICS.rowGap - METRICS.navGroupGap) }
                  : undefined
              }
            >
              {capsuleContent}
            </AnimatedGlassView>
          ) : null}

          {showLastRead && props.onJumpToLastRead ? (
            <UniwindGlassView
              key="last-read-nav"
              colorScheme={props.colorScheme}
              glassEffectStyle="regular"
              isInteractive
              className="h-11 w-11 items-center justify-center overflow-hidden rounded-full"
            >
              <NavCircleButton
                accessibilityLabel={gt`Jump to last-read message`}
                icon={LAST_READ_ICON}
                onPress={props.onJumpToLastRead}
              />
            </UniwindGlassView>
          ) : null}

          {showStepButtons && onStepMessage ? (
            <UniwindGlassView
              key="step-nav"
              colorScheme={props.colorScheme}
              glassEffectStyle="regular"
              isInteractive
              className="h-11 overflow-hidden rounded-full"
            >
              <MessageStepButtons
                canStepPrevious={canStepPrevious}
                canStepNext={canStepNext}
                onStep={onStepMessage}
                onSettle={onSettleMessageStep}
                onHudChange={setStepScrubHud}
              />
            </UniwindGlassView>
          ) : null}

          {showTrailingButton ? (
            <UniwindGlassView
              key="trailing-nav"
              colorScheme={props.colorScheme}
              glassEffectStyle="regular"
              isInteractive
              className="h-11 w-11 items-center justify-center overflow-hidden rounded-full"
            >
              <NavCircleButton
                accessibilityLabel={
                  trailingAction === "return-to-origin"
                    ? gt`Back to previous message`
                    : gt`Scroll to end`
                }
                icon={
                  trailingAction === "return-to-origin" ? RETURN_TO_ORIGIN_ICON : SCROLL_TO_END_ICON
                }
                onPress={
                  trailingAction === "return-to-origin" && props.onReturnToOrigin
                    ? props.onReturnToOrigin
                    : props.onScrollToEnd
                }
              />
            </UniwindGlassView>
          ) : null}
        </UniwindGlassContainer>
      ) : (
        <View
          pointerEvents="box-none"
          className="flex-row items-center"
          style={{ gap: METRICS.navGroupGap }}
        >
          {hasCapsule ? (
            <View
              pointerEvents={capsuleInteractive ? "box-none" : "none"}
              className="h-11 items-center justify-center overflow-hidden rounded-full border border-border bg-glass-fallback shadow-md shadow-black/10"
              style={
                hasNavControls
                  ? { marginRight: Math.max(0, METRICS.rowGap - METRICS.navGroupGap) }
                  : undefined
              }
            >
              {capsuleContent}
            </View>
          ) : null}

          {showLastRead && props.onJumpToLastRead ? (
            <ControlPill
              key="last-read-nav"
              accessibilityLabel={gt`Jump to last-read message`}
              className="h-11 w-11 android:h-11 android:w-11 border border-border bg-glass-fallback shadow-md shadow-black/10"
              icon={LAST_READ_ICON}
              onPress={props.onJumpToLastRead}
            />
          ) : null}

          {showStepButtons && onStepMessage ? (
            <View
              key="step-nav"
              className="h-11 overflow-hidden rounded-full border border-border bg-glass-fallback shadow-md shadow-black/10"
            >
              <MessageStepButtons
                canStepPrevious={canStepPrevious}
                canStepNext={canStepNext}
                onStep={onStepMessage}
                onSettle={onSettleMessageStep}
                onHudChange={setStepScrubHud}
              />
            </View>
          ) : null}

          {showTrailingButton ? (
            <ControlPill
              key="trailing-nav"
              accessibilityLabel={
                trailingAction === "return-to-origin"
                  ? gt`Back to previous message`
                  : gt`Scroll to end`
              }
              className="h-11 w-11 android:h-11 android:w-11 border border-border bg-glass-fallback shadow-md shadow-black/10"
              icon={
                trailingAction === "return-to-origin" ? RETURN_TO_ORIGIN_ICON : SCROLL_TO_END_ICON
              }
              onPress={
                trailingAction === "return-to-origin" && props.onReturnToOrigin
                  ? props.onReturnToOrigin
                  : props.onScrollToEnd
              }
            />
          ) : null}
        </View>
      )}
    </Animated.View>
  );
}

function FloatingStatusLabel(props: {
  readonly status: FloatingWorkingStatus;
  readonly onLayout: (event: LayoutChangeEvent) => void;
}) {
  const gt = useGT();
  if (props.status.kind === "extension") {
    return (
      <StatusLabelRow
        accessibilityLabel={props.status.label}
        accessibilityRole="button"
        onPress={props.status.onPress}
        onLayout={props.onLayout}
        className="gap-1.5"
        animated={false}
      >
        <Text className="shrink font-t3-medium text-xs text-foreground" numberOfLines={1}>
          {props.status.label}
        </Text>
        <SymbolView name="chevron.down" size={10} tintColorClassName="accent-foreground" />
      </StatusLabelRow>
    );
  }
  if (props.status.kind === "child-input") {
    return (
      <StatusLabelRow
        key="child-input"
        accessibilityLabel={props.status.accessibilityLabel}
        accessibilityRole="button"
        className="gap-2"
        onLayout={props.onLayout}
        onPress={props.status.onPress}
      >
        <SymbolView name="text.bubble" size={13} tintColorClassName="accent-foreground" />
        <Text className="shrink font-t3-medium text-xs text-foreground" numberOfLines={1}>
          {props.status.label}
        </Text>
      </StatusLabelRow>
    );
  }
  if (props.status.kind === "connection") {
    return (
      <StatusLabelRow
        key="connection"
        accessibilityLabel={props.status.label}
        accessibilityRole="button"
        className="gap-2"
        onLayout={props.onLayout}
        onPress={props.status.onPress}
      >
        <View className="h-2 w-2 rounded-full bg-red-500" />
        <Text
          className="max-w-[260px] shrink font-t3-medium text-xs text-foreground"
          numberOfLines={1}
        >
          {props.status.label}
        </Text>
      </StatusLabelRow>
    );
  }
  if (props.status.kind === "stop") {
    return (
      <StatusLabelRow
        key="stop"
        accessibilityLabel={props.status.label}
        className="gap-2"
        onLayout={props.onLayout}
      >
        {props.status.unresponsive ? (
          <SymbolView
            name="exclamationmark.triangle"
            size={13}
            tintColorClassName="accent-warning-foreground"
            type="monochrome"
          />
        ) : (
          <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
        )}
        <Text className="shrink font-t3-medium text-xs text-foreground" numberOfLines={1}>
          {props.status.label}
        </Text>
      </StatusLabelRow>
    );
  }
  if (props.status.kind === "goal") {
    const inlineObjective = props.status.objective.replace(/\s+/gu, " ").trim();
    return (
      <StatusLabelRow
        key="goal"
        accessibilityLabel={props.status.accessibilityLabel}
        accessibilityHint={gt`Shows the goal objective and usage`}
        accessibilityRole="button"
        className="gap-2"
        onLayout={props.onLayout}
        onPress={props.status.onPress}
      >
        <SymbolView
          name="target"
          size={13}
          tintColorClassName="accent-foreground"
          type="monochrome"
        />
        <Text
          className="shrink font-t3-medium text-xs text-foreground tabular-nums"
          numberOfLines={1}
        >
          {props.status.label}
          {props.status.usage !== null ? (
            <Text className="font-t3-medium text-xs text-foreground-muted">
              {` · ${props.status.usage}`}
            </Text>
          ) : null}
          {inlineObjective.length > 0 ? (
            <Text className="font-t3-regular text-xs text-foreground-muted">
              {` · ${inlineObjective}`}
            </Text>
          ) : null}
        </Text>
      </StatusLabelRow>
    );
  }
  return (
    <StatusLabelRow
      key="preparing"
      accessibilityLabel={props.status.label}
      className="gap-1.5"
      onLayout={props.onLayout}
    >
      <SymbolView
        name="arrow.triangle.branch"
        size={13}
        tintColorClassName="accent-foreground"
        type="monochrome"
      />
      <ShimmeringWorkContent
        className="flex-none"
        textClassName="font-t3-medium"
        compact
        icon="arrow.triangle.branch"
        iconSubtleColor="transparent"
        label={props.status.label}
        showIcon={false}
      />
    </StatusLabelRow>
  );
}

function StatusLabelRow(props: {
  readonly animated?: boolean;
  readonly accessibilityLabel?: string;
  readonly accessibilityHint?: string;
  readonly accessibilityRole?: "button";
  readonly className?: string;
  readonly children: ReactNode;
  readonly onLayout: (event: LayoutChangeEvent) => void;
  readonly onPress?: () => void;
}) {
  const reducedMotion = useReducedMotion();
  const rowHeightClass = IS_RUNNING_ON_VISION ? "h-[56px]" : "h-11";
  const rowClassName = `${rowHeightClass} flex-row items-center px-4 ${props.className ?? ""}`;
  return (
    <Animated.View
      className="absolute max-w-full"
      entering={props.animated === false || reducedMotion ? undefined : LABEL_ENTERING}
      exiting={props.animated === false || reducedMotion ? undefined : LABEL_EXITING}
      onLayout={props.onLayout}
    >
      {props.onPress ? (
        <Pressable
          accessibilityLabel={props.accessibilityLabel}
          accessibilityHint={props.accessibilityHint}
          accessibilityRole={props.accessibilityRole}
          className={`${rowClassName} rounded-full active:opacity-70`}
          onPress={props.onPress}
        >
          <HoverEffect shape="capsule" effect="highlight" />
          {props.children}
        </Pressable>
      ) : (
        <View accessible accessibilityLabel={props.accessibilityLabel} className={rowClassName}>
          {props.children}
        </View>
      )}
    </Animated.View>
  );
}

/**
 * Vision Pro circular control shell: keeps the non-interactive Liquid Glass and subtle hairline
 * contrast ring as background siblings BEHIND the front-most 56pt Pressable so out-of-process
 * eye-gaze raycasting hits the button directly and renders a crisp circular highlight.
 */
function VisionCircularControlShell(props: {
  readonly colorScheme: "light" | "dark";
  readonly visible: boolean;
  readonly useGlass: boolean;
  readonly children: ReactNode;
}) {
  return (
    <View
      pointerEvents={props.visible ? "box-none" : "none"}
      style={{ width: METRICS.buttonSize, height: METRICS.buttonSize }}
      className="items-center justify-center rounded-full"
    >
      {props.useGlass ? (
        <UniwindGlassView
          pointerEvents="none"
          colorScheme={props.colorScheme}
          glassEffectStyle={{ style: props.visible ? "regular" : "none", animate: true }}
          isInteractive={false}
          className="absolute inset-0 rounded-full"
        />
      ) : (
        <View
          pointerEvents="none"
          className="absolute inset-0 rounded-full border border-border bg-glass-fallback shadow-md shadow-black/10"
        />
      )}
      <View
        pointerEvents="none"
        className="absolute inset-0 rounded-full border border-border-subtle"
      />
      {props.children}
    </View>
  );
}

function VisionNavCircleButton(props: {
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolViewProps["name"];
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      collapsable={false}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled === true }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => ({
        width: METRICS.buttonSize,
        height: METRICS.buttonSize,
        opacity: props.disabled ? 0.45 : pressed ? 0.72 : 1,
      })}
      className="items-center justify-center rounded-full"
    >
      {({ pressed }) => (
        <>
          <HoverEffect shape="circle" effect="highlight" enabled={!props.disabled} />
          {pressed ? (
            <View
              pointerEvents="none"
              className="absolute inset-0 rounded-full bg-subtle-strong opacity-60"
            />
          ) : null}
          <View pointerEvents="none" className="items-center justify-center">
            <SymbolView
              name={props.icon}
              size={METRICS.navIconSize}
              weight="semibold"
              tintColorClassName="accent-icon"
              type="monochrome"
            />
          </View>
        </>
      )}
    </Pressable>
  );
}

function NavCircleButton(props: {
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolViewProps["name"];
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <ControlPill
      accessibilityLabel={props.accessibilityLabel}
      className="h-11 w-11 bg-transparent"
      disabled={props.disabled}
      icon={props.icon}
      onPress={props.onPress}
    />
  );
}

/**
 * Previous and next message. A press steps once; holding repeats at a calm pace scaled by
 * vertical drag, while horizontal drag filters to agent replies (left) or human prompts (right).
 */
function MessageStepButtons(props: {
  readonly colorScheme?: "light" | "dark";
  readonly canStepPrevious?: boolean;
  readonly canStepNext?: boolean;
  readonly useGlass?: boolean;
  readonly visible?: boolean;
  readonly onStep: (
    direction: ThreadMessageStepDirection,
    request: ThreadMessageStepRequest,
  ) => ChatListStepOutcome;
  readonly onSettle: () => void;
  readonly onHudChange?: (state: MessageStepScrubHudState | null) => void;
}) {
  // One for both arrows, so a finger on each cannot run two loops.
  const [scrub] = useState(createMessageStepScrub);
  const { canStepPrevious = true, canStepNext = true, onStep, onSettle, onHudChange } = props;
  const bothDisabled = !canStepPrevious && !canStepNext;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the scrub the screen's step and settle handlers its next press uses
  useLayoutEffect(() => {
    scrub.setHandlers({
      step: onStep,
      settle: onSettle,
      haptics: MESSAGE_STEP_HAPTICS,
      ...(onHudChange ? { onHudChange } : {}),
    });
  }, [scrub, onStep, onSettle, onHudChange]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ends a hold when both arrows go inert
  useEffect(() => {
    if (bothDisabled) scrub.end();
  }, [scrub, bothDisabled]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops the scrub's repeat timer when the arrows unmount
  useEffect(() => () => scrub.dispose(), [scrub]);

  if (IS_RUNNING_ON_VISION) {
    const colorScheme = props.colorScheme ?? "dark";
    const useGlass = props.useGlass ?? NATIVE_LIQUID_GLASS_SUPPORTED;
    const visible = props.visible ?? true;
    return (
      <View
        pointerEvents={visible ? "box-none" : "none"}
        className="flex-row items-center"
        style={{ gap: METRICS.stepPairGap }}
      >
        <VisionCircularControlShell colorScheme={colorScheme} useGlass={useGlass} visible={visible}>
          <MessageStepButton direction="previous" disabled={!canStepPrevious} scrub={scrub} />
        </VisionCircularControlShell>
        <VisionCircularControlShell colorScheme={colorScheme} useGlass={useGlass} visible={visible}>
          <MessageStepButton direction="next" disabled={!canStepNext} scrub={scrub} />
        </VisionCircularControlShell>
      </View>
    );
  }

  return (
    <View className="h-11 flex-row items-center">
      <MessageStepButton direction="previous" disabled={!canStepPrevious} scrub={scrub} />
      <View className="h-4 w-px bg-border" />
      <MessageStepButton direction="next" disabled={!canStepNext} scrub={scrub} />
    </View>
  );
}

function MessageStepButton(props: {
  readonly direction: ThreadMessageStepDirection;
  readonly disabled: boolean;
  readonly scrub: MessageStepScrub;
}) {
  const gt = useGT();
  const { smallIconSize } = useAndroidControlSizing();
  const { direction, scrub } = props;
  const previous = direction === "previous";
  const originX = useSharedValue(0);
  const originY = useSharedValue(0);
  const lastBucketX = useSharedValue(0);
  const lastBucketY = useSharedValue(0);
  const pressedProgress = useSharedValue(0);
  const activeHoldRef = useRef(false);
  const handleBegin = () => {
    activeHoldRef.current = true;
    scrub.begin(direction);
  };
  const handleOffset = (deltaXPt: number, deltaYPt: number) => scrub.setOffset(deltaXPt, deltaYPt);
  const handleEnd = () => {
    activeHoldRef.current = false;
    scrub.end();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pressed highlight and stops an active hold if this direction reaches its boundary
  useEffect(() => {
    if (props.disabled) {
      pressedProgress.set(0);
      if (activeHoldRef.current) {
        activeHoldRef.current = false;
        scrub.end();
      }
    }
  }, [props.disabled, pressedProgress, scrub]);
  const pressedOverlayStyle = useAnimatedStyle(() => ({
    opacity: pressedProgress.value * 0.55,
  }));
  const pressedContentStyle = useAnimatedStyle(() => ({
    opacity: props.disabled ? 0.36 : 1 - pressedProgress.value * 0.28,
    transform: [{ scale: 1 - pressedProgress.value * 0.06 }],
  }));
  // A pan never activates while the finger rests, so the press runs from begin to finalize and
  // reads the 2D drag from raw touches. Every option is named: the worklets Babel plugin rejects a
  // spread in a gesture's options.
  const gesture = usePanGesture({
    enabled: !props.disabled,
    maxPointers: 1,
    minDistance: 0,
    shouldCancelWhenOutside: false,
    onBegin: (event) => {
      "worklet";
      originX.set(event.absoluteX);
      originY.set(event.absoluteY);
      lastBucketX.set(0);
      lastBucketY.set(0);
      pressedProgress.set(1);
      runOnJS(handleBegin)();
    },
    onTouchesMove: (event) => {
      "worklet";
      const touch = event.changedTouches[0];
      if (touch === undefined) return;
      const bucketX = Math.trunc(
        (touch.absoluteX - originX.value) / MESSAGE_STEP_DISTANCE_BUCKET_PT,
      );
      const bucketY = Math.trunc(
        (touch.absoluteY - originY.value) / MESSAGE_STEP_DISTANCE_BUCKET_PT,
      );
      if (bucketX === lastBucketX.value && bucketY === lastBucketY.value) return;
      lastBucketX.set(bucketX);
      lastBucketY.set(bucketY);
      runOnJS(handleOffset)(
        bucketX * MESSAGE_STEP_DISTANCE_BUCKET_PT,
        bucketY * MESSAGE_STEP_DISTANCE_BUCKET_PT,
      );
    },
    onFinalize: () => {
      "worklet";
      pressedProgress.set(0);
      runOnJS(handleEnd)();
    },
  });
  return (
    <GestureDetector gesture={gesture}>
      <Pressable
        collapsable={false}
        accessibilityRole="button"
        accessibilityLabel={previous ? gt`Previous message` : gt`Next message`}
        accessibilityState={{ disabled: props.disabled }}
        disabled={props.disabled}
        onPress={(event) => {
          // A touch steps through the gesture; only an accessibility activation, which carries
          // no touch identifier, steps here.
          if (typeof event.nativeEvent.identifier === "number") return;
          scrub.press(direction);
        }}
        style={{
          width: METRICS.stepButtonWidth,
          height: METRICS.buttonSize,
        }}
        className={
          IS_RUNNING_ON_VISION
            ? "items-center justify-center rounded-full"
            : "h-11 items-center justify-center active:opacity-70"
        }
      >
        <HoverEffect
          shape={IS_RUNNING_ON_VISION ? "circle" : "capsule"}
          effect="highlight"
          enabled={!props.disabled}
        />
        {IS_RUNNING_ON_VISION ? (
          <Animated.View
            pointerEvents="none"
            className="absolute inset-0 rounded-full bg-subtle-strong"
            style={pressedOverlayStyle}
          />
        ) : null}
        <Animated.View
          pointerEvents="none"
          className="items-center justify-center"
          style={pressedContentStyle}
        >
          <SymbolView
            name={previous ? "chevron.up" : "chevron.down"}
            size={IS_RUNNING_ON_VISION ? METRICS.navIconSize : smallIconSize}
            weight={IS_RUNNING_ON_VISION ? "semibold" : undefined}
            tintColorClassName="accent-icon"
            type="monochrome"
          />
        </Animated.View>
      </Pressable>
    </GestureDetector>
  );
}
