import { usageLimitsShowUsedAtom } from "../../state/preferences";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  type ArrangedLimitPool,
  arrangeLimitPools,
  arrangeLimitPoolWindows,
  type LimitAccountsView,
  limitPoolWindowKey,
  moveLimitAccount,
  moveLimitProvider,
  moveLimitWindow,
} from "@t3tools/client-runtime/state/usage-limit-accounts";
import {
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
  type LimitAccount,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import {
  collectExternalUsageLinks,
  collectLimitNotices,
  cursorUsageWindowDetails,
} from "@t3tools/shared/usageLimitsCopy";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react-native";
import { type ReactNode, use, useId, useState } from "react";
import { Pressable, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Reanimated from "react-native-reanimated";
import { useNowMinuteMs } from "../../lib/clock";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Defs, Path, Pattern, Rect, Svg } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { EntityMaskBadge } from "../../components/ui/EntityMaskBadge";
import { AppText as Text } from "../../components/ui/AppText";
import { ProviderIcon } from "../../components/ProviderIcon";
import type { MessageResolver } from "../../i18n/messages";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { environmentPresentations } from "../../state/presentation";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import { refillLabel, ResetCredits, resetLabels } from "./UsageLimitsSection";
import {
  reportVariableSlotHeight,
  type Slot,
  type SlotDrag,
  useSlotDrag,
  useSlotGesture,
  useSlotStyle,
  useVariableSlotDrag,
  useVariableSlotGesture,
  useVariableSlotStyle,
  type VariableSlotDrag,
} from "./usageAccountReorder";
import { usageProviderKind, useProviderColors } from "./usageProviders";

const PACE_LABEL = {
  ahead: msg("Ahead of pace"),
  on: msg("On pace"),
  under: msg("Under pace"),
} as const;

function accountName(account: LimitAccount, resolve: MessageResolver) {
  if (account.displayName) return account.displayName;
  if (!account.email) return providerClients.get(account.driver)?.label ?? account.driver;
  return (
    emailInitials(account.email) || resolve(msg({ context: "fallback account name" })`Account`)
  );
}

function emailInitials(email: string) {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase();
}

function accountHue(email: string) {
  let hash = 0;
  for (let index = 0; index < email.length; index += 1) {
    hash = (hash * 31 + email.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

// Same hashed hue as the web account chip, so an account keeps its color across clients.
function AccountChip({ email }: { readonly email: string }) {
  const hue = accountHue(email);
  return (
    <View
      className="size-5 items-center justify-center rounded-full"
      style={{ backgroundColor: `hsl(${hue}, 45%, 82%)` }}
    >
      <Text className="text-[9px] font-t3-bold" style={{ color: `hsl(${hue}, 45%, 28%)` }}>
        {emailInitials(email)}
      </Text>
    </View>
  );
}

// Same gap-and-tick as the Limits rows; labeled pooled bars use edge notches to stay off text.
function PaceGap({
  timeLeft,
  initialWidth = 0,
  children,
  notched = false,
}: {
  readonly timeLeft: number | null;
  /** The width already known when a drop remounts the bar, so the mark draws in its first frame. */
  readonly initialWidth?: number;
  readonly children: ReactNode;
  readonly notched?: boolean;
}) {
  const [width, setWidth] = useState(initialWidth);
  const tickX =
    timeLeft === null || width < 6
      ? null
      : Math.min(Math.max((width * timeLeft) / 100, 3), width - 3);
  return (
    <View
      pointerEvents="none"
      className="absolute inset-0"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      {tickX === null || notched
        ? children
        : (
            [
              [0, tickX - 3],
              [tickX + 3, width],
            ] as const
          ).map(([start, end]) => (
            <View
              key={start}
              className="absolute top-0 bottom-0 overflow-hidden"
              style={{ left: start, width: end - start }}
            >
              <View className="absolute top-0 bottom-0" style={{ left: -start, width }}>
                {children}
              </View>
            </View>
          ))}
      {tickX !== null && notched ? (
        (["top", "bottom"] as const).map((edge) => (
          <View
            key={edge}
            className={
              edge === "top"
                ? "absolute top-0 h-1.5 w-1.5 items-center rounded-b-[2px] bg-grouped-card py-px"
                : "absolute bottom-0 h-1.5 w-1.5 items-center rounded-t-[2px] bg-grouped-card py-px"
            }
            style={{ left: tickX - 3 }}
          >
            <View className="w-0.5 flex-1 rounded-full bg-foreground" />
          </View>
        ))
      ) : tickX !== null ? (
        <View
          className="absolute top-0.5 bottom-0.5 w-0.5 rounded-full bg-foreground"
          style={{ left: tickX - 1 }}
        />
      ) : null}
    </View>
  );
}

function AccountSegment({
  remaining,
  color,
  refillPercent,
  initialSize = { width: 0, height: 0 },
  solid = false,
}: {
  readonly remaining: number;
  readonly color: string;
  readonly refillPercent: number;
  readonly initialSize?: { readonly width: number; readonly height: number };
  readonly solid?: boolean;
}) {
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  const patternId = useId().replace(/:/g, "");
  const [size, setSize] = useState(initialSize);
  return (
    <View
      pointerEvents="none"
      className="absolute inset-0"
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setSize((previous) =>
          previous.width === width && previous.height === height ? previous : { width, height },
        );
      }}
    >
      {size.width > 0 && size.height > 0 ? (
        // Numeric canvas dimensions clear Android SVG geometry cached before a segment resized.
        // The shapes are numeric too: iOS resolves percentages against the canvas size it first drew.
        <Svg width={size.width} height={size.height} accessible={false}>
          <Defs>
            <Pattern id={patternId} width={6} height={6} patternUnits="userSpaceOnUse">
              <Path d="M-1 1L1 -1M0 6L6 0M5 7L7 5" stroke={color} strokeWidth={1} opacity={0.22} />
            </Pattern>
          </Defs>
          <Rect
            width={(size.width * usageLimitDisplayPercent(remaining, showUsed)) / 100}
            height={size.height}
            fill={color}
            opacity={solid ? 0.85 : 0.35}
          />
          {refillPercent > 0 ? (
            <Rect
              x={
                (size.width *
                  (showUsed
                    ? Math.max(0, 100 - remaining - refillPercent)
                    : 100 - Math.min(100 - remaining, refillPercent))) /
                100
              }
              width={(size.width * Math.min(100 - remaining, refillPercent)) / 100}
              height={size.height}
              fill={`url(#${patternId})`}
            />
          ) : null}
        </Svg>
      ) : null}
    </View>
  );
}

/** Owns one drag's values. A new `key` after each drop gives the slots fresh ones. */
function DragScope({ children }: { readonly children: (drag: SlotDrag) => ReactNode }) {
  return children(useSlotDrag());
}

/** Owns one variable-height drag's values. A new `key` after each drop resets offsets cleanly. */
function VariableDragScope({
  count,
  gap,
  maxStep,
  children,
}: {
  readonly count: number;
  readonly gap: number;
  readonly maxStep: number;
  readonly children: (drag: VariableSlotDrag) => ReactNode;
}) {
  return children(useVariableSlotDrag(count, gap, maxStep));
}

function VariableSlot({
  drag,
  index,
  count,
  onDrop,
  onStep,
  title,
  movable,
  className,
  children,
}: {
  readonly drag: VariableSlotDrag;
  readonly index: number;
  readonly count: number;
  readonly onDrop: (from: number, to: number) => void;
  readonly onStep: (delta: -1 | 1) => void;
  readonly title: string;
  readonly movable: boolean;
  readonly className?: string;
  readonly children: (handle: ReactNode) => ReactNode;
}) {
  const gt = useGT();
  const gesture = useVariableSlotGesture(drag, index, count, onDrop);
  const style = useVariableSlotStyle(drag, index, count);
  const canMoveUp = movable && index > 0;
  const canMoveDown = movable && index < count - 1;
  const handle = movable ? (
    <GestureDetector gesture={gesture}>
      <View
        collapsable={false}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={gt`Reorder ${{ item: title }}`}
        accessibilityActions={[
          ...(canMoveUp ? [{ name: "decrement", label: gt`Move up` }] : []),
          ...(canMoveDown ? [{ name: "increment", label: gt`Move down` }] : []),
        ]}
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === "decrement" && canMoveUp) onStep(-1);
          if (nativeEvent.actionName === "increment" && canMoveDown) onStep(1);
        }}
        className="min-h-[44px] w-11 items-center justify-center"
      >
        <SymbolView
          name="line.3.horizontal"
          size={18}
          tintColorClassName="accent-foreground-muted"
        />
      </View>
    </GestureDetector>
  ) : null;
  return (
    <Reanimated.View
      style={style}
      className={className}
      onLayout={(event) => reportVariableSlotHeight(drag, index, event.nativeEvent.layout.height)}
    >
      {children(handle)}
    </Reanimated.View>
  );
}

/** A column that slides aside for a dragged neighbour but cannot be lifted itself. */
function ShiftSlot(props: {
  readonly drag: SlotDrag;
  readonly slot: Slot;
  readonly className: string;
}) {
  const style = useSlotStyle(props.drag, props.slot);
  return <Reanimated.View style={style} className={props.className} />;
}

function SegmentSlot(props: {
  readonly drag: SlotDrag;
  readonly slot: Slot;
  readonly onDrop: (from: number, to: number) => void;
  readonly className: string;
  readonly children: ReactNode;
}) {
  const gesture = useSlotGesture(props.drag, props.slot, props.onDrop);
  const style = useSlotStyle(props.drag, props.slot);
  return (
    <GestureDetector gesture={gesture}>
      <Reanimated.View style={style} className={props.className}>
        {props.children}
      </Reanimated.View>
    </GestureDetector>
  );
}

function LegendSlot(props: {
  readonly drag: SlotDrag;
  readonly slot: Slot;
  readonly onDrop: (from: number, to: number) => void;
  readonly onStep: (delta: -1 | 1) => void;
  readonly onHeight: (height: number) => void;
  readonly title: string;
  readonly movable: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { slot, movable } = props;
  const gesture = useSlotGesture(props.drag, slot, props.onDrop);
  const style = useSlotStyle(props.drag, slot);
  const canMoveUp = movable && slot.index > 0;
  const canMoveDown = movable && slot.index < slot.count - 1;
  return (
    // Opaque so a lifted row covers the rows it passes over.
    <Reanimated.View
      style={style}
      className="flex-row items-center bg-grouped-card"
      onLayout={(event) => props.onHeight(event.nativeEvent.layout.height)}
    >
      <View className="min-w-0 flex-1">{props.children}</View>
      {movable ? (
        <GestureDetector gesture={gesture}>
          <View
            collapsable={false}
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={gt`Reorder ${{ item: props.title }}`}
            accessibilityActions={[
              ...(canMoveUp ? [{ name: "decrement", label: gt`Move up` }] : []),
              ...(canMoveDown ? [{ name: "increment", label: gt`Move down` }] : []),
            ]}
            onAccessibilityAction={({ nativeEvent }) => {
              if (nativeEvent.actionName === "decrement" && canMoveUp) props.onStep(-1);
              if (nativeEvent.actionName === "increment" && canMoveDown) props.onStep(1);
            }}
            className="min-h-[44px] w-11 items-center justify-center self-stretch"
          >
            <SymbolView
              name="line.3.horizontal"
              size={18}
              tintColorClassName="accent-foreground-muted"
            />
          </View>
        </GestureDetector>
      ) : null}
    </Reanimated.View>
  );
}

const SEGMENT_GAP = 4;

function PoolWindowCard({
  pool,
  color,
  now,
  environmentIds,
  label,
  accountLabel,
  description,
  wide,
  dragHandle,
  onMoveAccount,
}: {
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
  readonly environmentIds: readonly string[] | null;
  readonly label?: string | null;
  readonly heading?: ReactNode;
  readonly accountLabel?: string;
  readonly description?: string;
  readonly wide: boolean;
  readonly dragHandle?: ReactNode;
  readonly onMoveAccount: (activeKey: string, overKey: string) => void;
}) {
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  const navigation = useNavigation();
  const gt = useGT();
  const m = useMessages();
  const [barWidth, setBarWidth] = useState(0);
  const [rowHeight, setRowHeight] = useState(0);
  // Each drop remounts the slots so the new order and the cleared offsets land in one frame.
  const [drops, setDrops] = useState(0);
  const columnCount = pool.columns.length;
  const segmentSize = {
    width: barWidth > 0 ? (barWidth - SEGMENT_GAP * (columnCount - 1)) / columnCount : 0,
    height: wide ? 36 : 28,
  };
  const reported = pool.columns.flatMap((member) => (member.window ? [member.account] : []));
  const drop = (accounts: readonly LimitAccount[]) => (from: number, to: number) => {
    const [active, over] = [accounts[from], accounts[to]];
    if (!active || !over) return;
    setDrops((count) => count + 1);
    onMoveAccount(active.key, over.key);
  };
  const dropSegment = drop(pool.columns.map((member) => member.account));
  const dropRow = drop(reported);
  // Each segment needs room for its account, percent and reset to label itself.
  const segmentWidth = barWidth / Math.max(pool.columns.length, 1);
  const inlineLabels = wide && segmentWidth >= 96;
  const inlineReset = wide && segmentWidth >= 150;
  const inlineName = wide && segmentWidth >= 220;
  const nextRefill = pool.resets.find((reset) => reset.at > now && reset.restoresPercent > 0);
  const openAccount = (account: LimitAccount) =>
    navigation.navigate("SettingsUsageAccount", {
      accountKey: account.key,
      windowId: pool.id,
      windowKind: pool.kind,
      environmentIds,
    });
  const single = pool.columns.length === 1 ? pool.members[0] : undefined;
  const refill = nextRefill
    ? refillLabel(nextRefill.member.window, now, nextRefill.restoresPercent, m)
    : null;
  const reset = refill ?? (single && resetLabels(single.window, now, m)?.full);
  const timeLeft = single ? paceRemainingPercent(single.window, now) : null;
  const displayedPoolPercent = showUsed ? pool.usedPercent : pool.remainingPercent;
  const quotaLabel = showUsed
    ? gt`${{ used: pool.usedPercent }}% used`
    : gt`${{ remaining: pool.remainingPercent }}% left`;
  const summary = (
    <View className="gap-1.5">
      <View className={wide ? "gap-1" : "flex-row items-start justify-between gap-2"}>
        <View className="min-w-0 flex-1 gap-1">
          {label !== null ? (
            <Text className="text-sm font-t3-medium text-foreground">{label ?? pool.label}</Text>
          ) : null}
          <View className="flex-row items-baseline gap-1.5">
            <Text className="text-sm leading-(--text-3xl--line-height) text-foreground-muted">
              {showUsed ? (
                <T>
                  <Text className="text-3xl font-t3-bold tabular-nums text-foreground">
                    <Var>{displayedPoolPercent}</Var>%
                  </Text>{" "}
                  used
                </T>
              ) : (
                <T>
                  <Text className="text-3xl font-t3-bold tabular-nums text-foreground">
                    <Var>{displayedPoolPercent}</Var>%
                  </Text>{" "}
                  left
                </T>
              )}
            </Text>
          </View>
        </View>
        {!wide && dragHandle ? (
          <View className="-mr-2 -mt-2 flex-row items-center">{dragHandle}</View>
        ) : null}
      </View>
      {description ? <Text className="text-sm text-foreground-muted">{description}</Text> : null}
      {single ? (
        <View className="h-2.5">
          <PaceGap
            timeLeft={timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed)}
          >
            <View className="absolute inset-0 overflow-hidden rounded-full bg-subtle">
              <AccountSegment
                remaining={pool.remainingPercent}
                color={normalizeProviderAccentColor(single.account.accentColor) ?? color}
                refillPercent={single.window.resetsAt ? single.refillPercent : 0}
                solid
              />
            </View>
          </PaceGap>
        </View>
      ) : null}
      {reset || pool.pace ? (
        <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
          {reset ? (
            <Text className="text-sm tabular-nums text-foreground-muted">{reset}</Text>
          ) : null}
          {pool.pace ? (
            <Text className="text-sm text-foreground-muted">{m(PACE_LABEL[pool.pace])}</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
  if (single) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[
          accountLabel,
          label === null ? null : (label ?? pool.label),
          description,
          quotaLabel,
          timeLeft === null ? null : gt`${{ timeLeft }}% of the window left`,
          reset,
          pool.pace && m(PACE_LABEL[pool.pace]),
        ]
          .filter(Boolean)
          .join(", ")}
        accessibilityHint={gt`Show account details`}
        onPress={() => openAccount(single.account)}
        className="min-h-[44px] justify-center active:opacity-60"
      >
        {summary}
      </Pressable>
    );
  }
  const bar = (
    <View
      className="flex-row gap-1"
      onLayout={(event) => setBarWidth(event.nativeEvent.layout.width)}
    >
      <DragScope key={drops}>
        {(drag) =>
          pool.columns.map((member, index) => {
            const slot: Slot = {
              index,
              count: columnCount,
              pitch: segmentSize.width + SEGMENT_GAP,
              axis: "x",
            };
            const slotClassName = wide ? "h-9 min-w-0 flex-1" : "h-7 min-w-0 flex-1";
            if (!member.window)
              return (
                <ShiftSlot
                  key={member.account.key}
                  drag={drag}
                  slot={slot}
                  className={slotClassName}
                />
              );
            const { account, window } = member;
            const remaining = remainingPercent(window, now);
            const used = usageLimitDisplayPercent(remaining, true);
            const timeLeft = paceRemainingPercent(window, now);
            const credits = account.limits.resetCredits?.availableCount ?? 0;
            const resetsIn = resetLabels(window, now, m)?.compact;
            return (
              <SegmentSlot
                key={account.key}
                drag={drag}
                slot={slot}
                onDrop={dropSegment}
                className={slotClassName}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    showUsed
                      ? timeLeft === null
                        ? gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ used }}% used`
                        : gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ used }}% used, ${{ timeLeft }}% of the window left`
                      : timeLeft === null
                        ? gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ remaining }}% left`
                        : gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ remaining }}% left, ${{ timeLeft }}% of the window left`
                  }
                  accessibilityHint={gt`Show account details`}
                  onPress={() => openAccount(account)}
                  className="flex-1 rounded-md"
                >
                  <PaceGap
                    timeLeft={
                      timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed)
                    }
                    initialWidth={segmentSize.width}
                    notched
                  >
                    <View className="absolute inset-0 rounded-md bg-subtle" />
                    <View className="absolute inset-0 overflow-hidden rounded-md">
                      <AccountSegment
                        remaining={remaining}
                        color={normalizeProviderAccentColor(account.accentColor) ?? color}
                        refillPercent={window.resetsAt ? member.refillPercent : 0}
                        initialSize={segmentSize}
                      />
                    </View>
                  </PaceGap>
                  {inlineLabels ? (
                    <View
                      pointerEvents="none"
                      className="absolute inset-0 flex-row items-center justify-between gap-2 overflow-hidden rounded-md px-2"
                    >
                      <View className="min-w-0 shrink flex-row items-center gap-1.5">
                        {account.email ? <AccountChip email={account.email} /> : null}
                        {account.email && !(account.displayName && inlineName) ? null : (
                          <Text
                            numberOfLines={1}
                            className="min-w-0 shrink text-xs font-t3-medium text-foreground"
                          >
                            {accountName(account, m)}
                          </Text>
                        )}
                        <Text className="text-sm font-t3-bold tabular-nums text-foreground">
                          {usageLimitDisplayPercent(remaining, showUsed)}%
                        </Text>
                      </View>
                      {inlineReset && (resetsIn || credits) ? (
                        <View className="shrink-0 flex-row items-center gap-1 rounded bg-grouped-card/85 px-1.5 py-0.5">
                          {resetsIn ? (
                            <>
                              <SymbolView
                                name="arrow.clockwise"
                                size={11}
                                tintColorClassName="accent-foreground-muted"
                              />
                              <Text className="text-xs tabular-nums text-foreground-muted">
                                {resetsIn}
                              </Text>
                            </>
                          ) : null}
                          {credits ? (
                            <>
                              <SymbolView
                                name="ticket"
                                size={12}
                                tintColorClassName="accent-icon"
                              />
                              <Text className="text-xs font-t3-medium tabular-nums text-foreground">
                                {credits}
                              </Text>
                            </>
                          ) : null}
                        </View>
                      ) : null}
                    </View>
                  ) : (
                    <View
                      pointerEvents="none"
                      className="absolute inset-0 items-center justify-center overflow-hidden rounded-md"
                    >
                      <Text
                        numberOfLines={1}
                        className="max-w-full shrink text-xs font-t3-medium tabular-nums text-foreground"
                      >
                        {index + 1}
                      </Text>
                    </View>
                  )}
                </Pressable>
              </SegmentSlot>
            );
          })
        }
      </DragScope>
    </View>
  );
  const legend = (
    <View>
      <DragScope key={drops}>
        {(drag) =>
          pool.columns.map(({ account, window }, index) => {
            if (!window) return null;
            const row = reported.indexOf(account);
            const segmentColor = normalizeProviderAccentColor(account.accentColor) ?? color;
            const credits = account.limits.resetCredits?.availableCount ?? 0;
            const reset = resetLabels(window, now, m);
            const resetsIn = reset?.full;
            const remaining = remainingPercent(window, now);
            const displayed = usageLimitDisplayPercent(remaining, showUsed);
            const used = usageLimitDisplayPercent(remaining, true);
            return (
              <LegendSlot
                key={account.key}
                drag={drag}
                slot={{ index: row, count: reported.length, pitch: rowHeight, axis: "y" }}
                onDrop={dropRow}
                onStep={(delta) => dropRow(row, row + delta)}
                onHeight={setRowHeight}
                title={accountName(account, m)}
                movable={reported.length > 1}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    showUsed
                      ? resetsIn && credits
                        ? gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ used }}% used, ${{ resetsIn }}, ${plural(
                            { count: credits },
                            {
                              one: part`${{ count: credits }} reset credit banked`,
                              other: part`${{ count: credits }} reset credits banked`,
                            },
                          )}`
                        : resetsIn
                          ? gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ used }}% used, ${{ resetsIn }}`
                          : credits
                            ? gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ used }}% used, ${plural(
                                { count: credits },
                                {
                                  one: part`${{ count: credits }} reset credit banked`,
                                  other: part`${{ count: credits }} reset credits banked`,
                                },
                              )}`
                            : gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ used }}% used`
                      : resetsIn && credits
                        ? gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ remaining }}% left, ${{ resetsIn }}, ${plural(
                            { count: credits },
                            {
                              one: part`${{ count: credits }} reset credit banked`,
                              other: part`${{ count: credits }} reset credits banked`,
                            },
                          )}`
                        : resetsIn
                          ? gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ remaining }}% left, ${{ resetsIn }}`
                          : credits
                            ? gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ remaining }}% left, ${plural(
                                { count: credits },
                                {
                                  one: part`${{ count: credits }} reset credit banked`,
                                  other: part`${{ count: credits }} reset credits banked`,
                                },
                              )}`
                            : gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ remaining }}% left`
                  }
                  accessibilityHint={gt`Show account details`}
                  onPress={() => openAccount(account)}
                  className="min-h-[44px] flex-row items-center gap-2 active:opacity-60"
                >
                  <View className="relative size-5 items-center justify-center overflow-hidden rounded-md bg-subtle-strong">
                    <View
                      pointerEvents="none"
                      className="absolute inset-0"
                      style={{ backgroundColor: segmentColor, opacity: 0.35 }}
                    />
                    <Text className="text-xs font-t3-medium tabular-nums text-foreground">
                      {index + 1}
                    </Text>
                  </View>
                  <Text
                    numberOfLines={1}
                    className="min-w-0 flex-1 text-sm font-t3-medium text-foreground"
                  >
                    {accountName(account, m)}
                  </Text>
                  <Text className="text-sm font-t3-medium tabular-nums text-foreground">
                    {displayed}%
                  </Text>
                  <View className="flex-row items-center gap-1">
                    {resetsIn ? (
                      <>
                        <SymbolView
                          name="arrow.clockwise"
                          size={12}
                          tintColorClassName="accent-foreground-muted"
                        />
                        <Text className="text-xs tabular-nums text-foreground-muted">
                          {reset?.compact}
                        </Text>
                      </>
                    ) : null}
                    {credits ? (
                      <>
                        {resetsIn ? (
                          <Text className="text-xs text-foreground-tertiary">·</Text>
                        ) : null}
                        <SymbolView name="ticket" size={13} tintColorClassName="accent-icon" />
                        <Text className="text-xs font-t3-medium tabular-nums text-foreground">
                          {credits}
                        </Text>
                      </>
                    ) : null}
                  </View>
                </Pressable>
              </LegendSlot>
            );
          })
        }
      </DragScope>
    </View>
  );
  if (wide) {
    return (
      <View className="flex-row items-center gap-6">
        <View className="w-44 gap-1">{summary}</View>
        <View className="min-w-0 flex-1 gap-1">
          {bar}
          {inlineLabels ? null : legend}
        </View>
        {dragHandle ? <View className="-mr-2 shrink-0">{dragHandle}</View> : null}
      </View>
    );
  }
  return (
    <View className="gap-2">
      {summary}
      {bar}
      {legend}
    </View>
  );
}

function HiddenAccountsRow({
  pool,
  revealed,
  onToggle,
}: {
  readonly pool: ArrangedLimitPool;
  readonly revealed: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const { hiddenEmptySessions: sessions, hiddenEmptyWeeks: weeks } = pool;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: revealed }}
      onPress={onToggle}
      className="min-h-11 flex-row items-center gap-1.5 px-1 active:opacity-60"
    >
      <Text className="text-sm text-foreground-muted">
        {sessions > 0 && weeks > 0
          ? gt`${{ count: pool.hidden.length }} hidden: empty sessions and empty weeks`
          : sessions > 0
            ? gt`${plural(
                { count: sessions },
                {
                  one: part`${{ count: sessions }} empty session hidden`,
                  other: part`${{ count: sessions }} empty sessions hidden`,
                },
              )}`
            : gt`${plural(
                { count: weeks },
                {
                  one: part`${{ count: weeks }} empty week hidden`,
                  other: part`${{ count: weeks }} empty weeks hidden`,
                },
              )}`}
      </Text>
      <SymbolView
        name={revealed ? "chevron.down" : "chevron.right"}
        size={12}
        tintColorClassName="accent-foreground-muted"
      />
    </Pressable>
  );
}

const PROVIDER_SECTION_GAP = 24;
const PROVIDER_CARD_GAP = 12;

function ProviderPoolSection({
  pool,
  accountsView,
  color,
  now,
  environmentIds,
  wide,
  hiddenRevealed,
  providerHandle,
  onToggleHidden,
  onMoveAccount,
  onMoveWindow,
}: {
  readonly pool: ArrangedLimitPool;
  readonly accountsView: LimitAccountsView;
  readonly color: string;
  readonly now: number;
  readonly environmentIds: readonly string[] | null;
  readonly wide: boolean;
  readonly hiddenRevealed: boolean;
  readonly providerHandle: ReactNode;
  readonly onToggleHidden: () => void;
  readonly onMoveAccount: (activeKey: string, overKey: string) => void;
  readonly onMoveWindow: (activeKey: string, overKey: string) => void;
}) {
  const m = useMessages();
  const [cardDrops, setCardDrops] = useState(0);
  const windows = arrangeLimitPoolWindows(pool, accountsView);
  const dropWindow = (from: number, to: number) => {
    const [active, over] = [windows[from], windows[to]];
    if (!active || !over) return;
    setCardDrops((count) => count + 1);
    onMoveWindow(limitPoolWindowKey(active), limitPoolWindowKey(over));
  };
  return (
    <View className="gap-3">
      <View className="flex-row items-center justify-between gap-2 pl-1">
        <View className="min-w-0 flex-1 flex-row items-center gap-2">
          <ProviderIcon provider={pool.driver} size={18} />
          <Text
            numberOfLines={1}
            className="min-w-0 flex-1 text-base font-t3-medium text-foreground"
          >
            {providerClients.get(pool.driver)?.label ?? pool.driver}
          </Text>
        </View>
        {providerHandle}
      </View>
      <View className="gap-3">
        <VariableDragScope
          key={cardDrops}
          count={windows.length}
          gap={PROVIDER_CARD_GAP}
          maxStep={96}
        >
          {(drag) =>
            windows.map((window, index) => {
              const details =
                pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, m) : undefined;
              const title = details?.label ?? window.label;
              return (
                <VariableSlot
                  key={limitPoolWindowKey(window)}
                  drag={drag}
                  index={index}
                  count={windows.length}
                  onDrop={dropWindow}
                  onStep={(delta) => dropWindow(index, index + delta)}
                  title={title}
                  movable={windows.length > 1}
                >
                  {(cardHandle) => (
                    <PoolWindowCard
                      pool={window}
                      color={color}
                      now={now}
                      environmentIds={environmentIds}
                      label={details?.label}
                      description={details?.description}
                      wide={wide}
                      dragHandle={cardHandle}
                      onMoveAccount={onMoveAccount}
                    />
                  )}
                </VariableSlot>
              );
            })
          }
        </VariableDragScope>
      </View>
      {pool.hidden.length > 0 ? (
        <HiddenAccountsRow pool={pool} revealed={hiddenRevealed} onToggle={onToggleHidden} />
      ) : null}
    </View>
  );
}

export function UsageLimitsSection({
  now,
  failedLabels,
  selectedEnvironmentIds,
  wide = false,
  accountsView,
  onAccountsViewChange,
}: {
  readonly now: number;
  readonly failedLabels: readonly string[];
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly wide?: boolean;
  readonly accountsView: LimitAccountsView;
  readonly onAccountsViewChange: (view: LimitAccountsView) => void;
}) {
  const presentations = useAtomValueWhileVisible(
    environmentPresentations.presentationsWithProvidersAtom,
    use(NativeWorkspaceTabActivityContext)?.active ?? true,
  );
  const selected =
    selectedEnvironmentIds === null
      ? presentations
      : new Map([...presentations].filter(([id]) => selectedEnvironmentIds.has(id)));
  const [hiddenRevealed, setHiddenRevealed] = useState(false);
  const [providerDrops, setProviderDrops] = useState(0);
  const everyPool = collectLimitPools(collectLimitAccounts(selected), now);
  const pools = arrangeLimitPools(everyPool, accountsView, now, hiddenRevealed);
  const moveAccount = (activeKey: string, overKey: string) =>
    onAccountsViewChange(moveLimitAccount(everyPool, accountsView, activeKey, overKey));
  const dropProvider = (from: number, to: number) => {
    const [active, over] = [pools[from], pools[to]];
    if (!active || !over) return;
    setProviderDrops((count) => count + 1);
    onAccountsViewChange(moveLimitProvider(everyPool, accountsView, active.driver, over.driver));
  };
  const m = useMessages();
  const notices = collectLimitNotices(selected, m);
  const externalLinks = collectExternalUsageLinks(selected, m);
  const quotaSources = collectHttpQuotaSources(selected);
  const colors = useProviderColors();
  const gt = useGT();
  const environmentIds = selectedEnvironmentIds === null ? null : [...selectedEnvironmentIds];
  return (
    <View className="gap-4">
      {pools.length === 0 &&
      notices.length === 0 &&
      failedLabels.length === 0 &&
      externalLinks.length === 0 &&
      quotaSources.length === 0 ? (
        <Text className="py-12 text-center text-base text-foreground-muted">
          {selected.size === 0
            ? gt`Select an environment to see limits.`
            : gt`No provider on the selected environments reports subscription limits.`}
        </Text>
      ) : null}
      {pools.length > 0 ? (
        <View className="gap-6">
          <VariableDragScope
            key={providerDrops}
            count={pools.length}
            gap={PROVIDER_SECTION_GAP}
            maxStep={120}
          >
            {(drag) =>
              pools.map((pool, index) => (
                <VariableSlot
                  key={pool.driver}
                  drag={drag}
                  index={index}
                  count={pools.length}
                  onDrop={dropProvider}
                  onStep={(delta) => dropProvider(index, index + delta)}
                  title={providerClients.get(pool.driver)?.label ?? pool.driver}
                  movable={pools.length > 1}
                >
                  {(providerHandle) => (
                    <ProviderPoolSection
                      pool={pool}
                      accountsView={accountsView}
                      color={colors[usageProviderKind(pool.driver) ?? "codex"]}
                      now={now}
                      environmentIds={environmentIds}
                      wide={wide}
                      hiddenRevealed={hiddenRevealed}
                      providerHandle={providerHandle}
                      onToggleHidden={() => setHiddenRevealed((revealed) => !revealed)}
                      onMoveAccount={moveAccount}
                      onMoveWindow={(activeKey, overKey) =>
                        onAccountsViewChange(
                          moveLimitWindow(pool, accountsView, activeKey, overKey),
                        )
                      }
                    />
                  )}
                </VariableSlot>
              ))
            }
          </VariableDragScope>
        </View>
      ) : null}
      {externalLinks.map((link) => (
        <View
          key={`${link.driver}:${link.url}`}
          className="gap-3 rounded-xl border border-border-subtle p-4"
        >
          <Text className="text-base font-t3-medium text-foreground">{link.label}</Text>
          <Text className="text-xs text-foreground-muted">{link.accounts.join(", ")}</Text>
          {link.message ? (
            <Text className="text-sm text-foreground-muted">{link.message}</Text>
          ) : null}
          <Pressable
            accessibilityRole="link"
            className="min-h-11 justify-center"
            onPress={() => void tryOpenExternalUrl(link.url)}
          >
            <Text className="text-sm font-t3-medium text-primary-text">
              <T>Manage usage</T>
            </Text>
          </Pressable>
        </View>
      ))}
      {notices.length > 0 || failedLabels.length > 0 ? (
        <View
          accessible
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="flex-row items-start gap-2 rounded-xl border border-warning-border bg-warning px-3.5 py-3"
        >
          <SymbolView
            name="exclamationmark.triangle"
            size={16}
            tintColorClassName="accent-warning-foreground"
          />
          <View className="min-w-0 flex-1 gap-0.5">
            {notices.map((notice) => (
              <Text key={notice} className="text-sm font-t3-medium text-warning-foreground">
                {notice}
              </Text>
            ))}
            {failedLabels.length > 0 ? (
              <Text className="text-sm font-t3-medium text-warning-foreground">
                <T>
                  <Var>{failedLabels.join(", ")}</Var> could not refresh limits. Showing the last
                  known values.
                </T>
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

type AccountScreenProps = StaticScreenProps<{
  accountKey: string;
  windowId: string;
  windowKind: LimitPoolWindow["kind"];
  environmentIds: readonly string[] | null;
}>;

export function UsageLimitAccountScreen({ route }: AccountScreenProps) {
  const insets = useSafeAreaInsets();
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const { accountKey, windowId, windowKind, environmentIds } = route.params;
  const now = useNowMinuteMs();
  const selectedIds =
    environmentIds === null ? null : new Set(environmentIds.map((id) => EnvironmentId.make(id)));
  const selected =
    selectedIds === null
      ? presentations
      : new Map([...presentations].filter(([id]) => selectedIds.has(id)));
  const accounts = collectLimitAccounts(selected);
  const account = accounts.find((candidate) => candidate.key === accountKey);
  const pool = collectLimitPools(accounts, now)
    .find((candidate) => candidate.driver === account?.driver)
    ?.windows.find((candidate) => candidate.id === windowId && candidate.kind === windowKind);
  const window = pool?.members.find((member) => member.account.key === accountKey)?.window;
  const evenPace = window ? paceRemainingPercent(window, now) : null;
  const reset = pool?.resets.find((candidate) => candidate.member.account.key === accountKey);
  const [revealed, setRevealed] = useState(false);
  const gt = useGT();
  return (
    <SettingsScreen title={gt({ context: "screen title" })`Account`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 p-5"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        {!account || !window ? (
          <Text className="text-base text-foreground-muted">
            <T>This account is no longer reporting limits on the selected environments.</T>
          </Text>
        ) : (
          <>
            <View className="gap-2">
              <View className="flex-row items-center gap-2">
                <ProviderIcon provider={account.driver} size={24} />
                <Text className="flex-1 text-xl font-t3-bold text-foreground">
                  {account.displayName ??
                    providerClients.get(account.driver)?.label ??
                    account.driver}
                </Text>
              </View>
              {account.email ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={revealed ? gt`Hide account email` : gt`Reveal account email`}
                  onPress={() => setRevealed((value) => !value)}
                  className="min-h-[44px] justify-center"
                >
                  {revealed ? (
                    <Text className="text-sm text-foreground-muted">{account.email}</Text>
                  ) : (
                    <EntityMaskBadge entityKey={account.email} size="md" decorative />
                  )}
                </Pressable>
              ) : null}
              {account.plan ? (
                <Text selectable className="text-sm text-foreground-muted">
                  {account.plan}
                </Text>
              ) : null}
            </View>
            <View className="gap-3 rounded-[24px] border-continuous bg-grouped-card p-4">
              <Text className="text-sm font-t3-medium text-foreground">{window.label}</Text>
              <Text className="text-3xl font-t3-bold tabular-nums text-foreground">
                {showUsed ? (
                  <T>
                    <Var>{usageLimitDisplayPercent(remainingPercent(window, now), true)}</Var>% used
                  </T>
                ) : (
                  <T>
                    <Var>{remainingPercent(window, now)}</Var>% left
                  </T>
                )}
              </Text>
              {window.resetsAt ? (
                <Text selectable className="text-sm text-foreground-muted">
                  <T>
                    Resets{" "}
                    <Var>
                      {new Date(window.resetsAt).toLocaleString(undefined, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </Var>
                  </T>
                </Text>
              ) : null}
              {evenPace !== null ? (
                <Text className="text-sm text-foreground-muted">
                  {showUsed ? (
                    <T>
                      Even pace: <Var>{usageLimitDisplayPercent(evenPace, true)}</Var>% used by now
                    </T>
                  ) : (
                    <T>
                      Even pace: <Var>{evenPace}</Var>% left by now
                    </T>
                  )}
                </Text>
              ) : null}
              {reset && reset.restoresPercent > 0 ? (
                <Text className="text-sm text-foreground-muted">
                  <T>
                    Restores +<Var>{reset.restoresPercent}</Var>% on reset
                  </T>
                </Text>
              ) : null}
            </View>
            <View className="gap-2 rounded-[24px] border-continuous bg-grouped-card p-4">
              <Text className="text-sm font-t3-medium text-foreground">
                {account.environments.length
                  ? gt({ context: "heading for environments signed in to the account" })`Signed in`
                  : gt({ context: "heading for where account limits come from" })`Source`}
              </Text>
              {account.environments.length ? (
                account.environments.map((environment) => (
                  <Text key={environment.environmentId} className="text-sm text-foreground-muted">
                    {environment.label}
                  </Text>
                ))
              ) : (
                <Text className="text-sm text-foreground-muted">{account.sourceLabel}</Text>
              )}
            </View>
            {account.redeem && account.limits.resetCredits ? (
              <View className="gap-3 rounded-[24px] border-continuous bg-grouped-card p-4">
                <Text className="text-sm font-t3-medium text-foreground">
                  <T>Reset credits</T>
                </Text>
                <ResetCredits
                  key={account.key}
                  environmentId={account.redeem.environmentId}
                  input={account.redeem.input}
                  credits={account.limits.resetCredits}
                  now={now}
                />
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
