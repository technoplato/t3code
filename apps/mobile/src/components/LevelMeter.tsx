import { RegistryContext, useAtomSubscribe } from "@effect/atom-react";
import type * as Atom from "effect/reactivity/Atom";
import { requireNativeView, requireOptionalNativeModule } from "expo";
import { memo, type Ref, use, useCallback, useRef, useState } from "react";
import {
  type ColorValue,
  type DimensionValue,
  type LayoutChangeEvent,
  Platform,
  View,
  type ViewProps,
} from "react-native";
import Animated, {
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useResolveClassNames, withUniwind } from "uniwind";

/** How a bar of `height` points looks at a level from 0 to 1. A worklet, as Android eases there. */
export type LevelBarLook = (
  level: number,
  height: number,
) => { readonly opacity: number; readonly scaleY: number };

interface LevelMeterProps {
  /** One level per sample, newest last. The bars show the last ones. */
  readonly levels: Atom.Atom<ReadonlyArray<number>>;
  readonly look: LevelBarLook;
  readonly height: number;
  /** Without it the meter fills its row, with a bar in every five points. */
  readonly barCount?: number;
}

const BAR_CLASS = "w-0.5 rounded-full bg-foreground";
const BAR_TIMING = { duration: 100, easing: Easing.out(Easing.quad) };

interface LevelBars {
  readonly opacities: ReadonlyArray<number>;
  readonly scales: ReadonlyArray<number>;
}

interface NativeLevelBarsRef {
  readonly setBars: (bars: LevelBars) => Promise<void>;
}

interface NativeLevelBarsProps extends ViewProps {
  readonly ref?: Ref<NativeLevelBarsRef>;
  readonly initialBars?: LevelBars;
  readonly barCount?: number;
  readonly barWidth?: DimensionValue;
  readonly barColor?: ColorValue;
}

function resolveNativeLevelBars() {
  try {
    const module = requireOptionalNativeModule<{
      readonly ViewPrototypes?: { readonly T3NativeControls_LevelBars?: unknown };
    }>("T3NativeControls");
    if (!module?.ViewPrototypes?.T3NativeControls_LevelBars) return null;
    return withUniwind(requireNativeView<NativeLevelBarsProps>("T3NativeControls", "LevelBars"));
  } catch {
    return null;
  }
}

const NativeLevelBars = Platform.OS === "ios" ? resolveNativeLevelBars() : null;

/**
 * The bars of a sound meter, each eased to its level outside React. iOS draws them as layers:
 * every step of a Reanimated style commits the app's whole view tree there, on each frame for as
 * long as the sound lasts.
 */
export const LevelMeter = memo(function LevelMeter(props: LevelMeterProps) {
  return NativeLevelBars === null ? <ViewBars {...props} /> : <LayerBars {...props} />;
});

function LayerBars({ levels, look, height, barCount }: LevelMeterProps) {
  const registry = use(RegistryContext);
  const view = useRef<NativeLevelBarsRef>(null);
  const barsOf = useCallback(
    (next: ReadonlyArray<number>): LevelBars => {
      const looks = next.map((level) => look(level, height));
      return { opacities: looks.map((bar) => bar.opacity), scales: looks.map((bar) => bar.scaleY) };
    },
    [look, height],
  );
  const [initialBars] = useState(() => barsOf(registry.get(levels)));
  const draw = useCallback(
    (next: ReadonlyArray<number>) => {
      // A call finds no view before it is mounted, which is what `initialBars` is for, or after.
      view.current?.setBars(barsOf(next)).catch(() => undefined);
    },
    [barsOf],
  );
  useAtomSubscribe(levels, draw, { immediate: true });
  const bar = useResolveClassNames(BAR_CLASS);
  if (NativeLevelBars === null) return null;
  return (
    <NativeLevelBars
      ref={view}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      initialBars={initialBars}
      barCount={barCount}
      barWidth={bar.width}
      barColor={bar.backgroundColor}
      className={barCount === undefined ? "min-w-0 flex-1" : undefined}
      // A gap is as wide as a bar.
      style={{ height, width: barCount && (2 * barCount - 1) * Number(bar.width) }}
    />
  );
}

function ViewBars({ levels, look, height, barCount }: LevelMeterProps) {
  const registry = use(RegistryContext);
  const [initial] = useState(() => registry.get(levels));
  const shared = useSharedValue(initial);
  const follow = useCallback((next: ReadonlyArray<number>) => shared.set(next), [shared]);
  useAtomSubscribe(levels, follow, { immediate: true });
  const [fitting, setFitting] = useState(0);
  const count = Math.min(barCount ?? fitting, initial.length);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className={
        barCount === undefined
          ? "min-w-0 flex-1 flex-row items-center justify-between overflow-hidden"
          : "flex-row items-center gap-0.5"
      }
      style={{ height }}
      onLayout={
        barCount === undefined
          ? (event: LayoutChangeEvent) =>
              setFitting(Math.max(1, Math.floor(event.nativeEvent.layout.width / 5)))
          : undefined
      }
    >
      {Array.from({ length: count }, (_, index) => (
        <ViewBar
          key={index}
          levels={shared}
          look={look}
          height={height}
          sampleIndex={initial.length - count + index}
        />
      ))}
    </View>
  );
}

const ViewBar = memo(function ViewBar(props: {
  readonly levels: SharedValue<ReadonlyArray<number>>;
  readonly look: LevelBarLook;
  readonly height: number;
  readonly sampleIndex: number;
}) {
  const { levels, look, height, sampleIndex } = props;
  const animatedStyle = useAnimatedStyle(() => {
    const { opacity, scaleY } = look(levels.value[sampleIndex] ?? 0, height);
    return {
      opacity: withTiming(opacity, BAR_TIMING),
      transform: [{ scaleY: withTiming(scaleY, BAR_TIMING) }],
    };
  });
  return <Animated.View className={BAR_CLASS} style={[{ height }, animatedStyle]} />;
});
