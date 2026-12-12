import { GlassView, isGlassEffectAPIAvailable } from "expo-glass-effect";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import {
  createReaderScrollChromeState,
  reduceReaderScrollChrome,
  setReaderScrollChromeHidden,
  type ReaderScrollChromeState,
  type ReaderScrollSample,
} from "./readerChromeScroll";

const GLASS_AVAILABLE = Platform.OS === "ios" && isGlassEffectAPIAvailable();

interface ReaderChromeState {
  readonly resetKey: string;
  readonly fullScreen: boolean;
  readonly scrollHidden: boolean;
}

export function useReaderChrome(resetKey: string) {
  const [chrome, setChrome] = useState<ReaderChromeState>({
    resetKey,
    fullScreen: false,
    scrollHidden: false,
  });
  if (chrome.resetKey !== resetKey) {
    setChrome({ resetKey, fullScreen: false, scrollHidden: false });
  }

  const scrollStateRef = useRef<{
    resetKey: string;
    state: ReaderScrollChromeState;
  }>({
    resetKey,
    state: createReaderScrollChromeState(),
  });

  const handleScrollSample = (sample: ReaderScrollSample) => {
    if (scrollStateRef.current.resetKey !== resetKey) {
      scrollStateRef.current = {
        resetKey,
        state: createReaderScrollChromeState(chrome.fullScreen),
      };
    }
    const previous = scrollStateRef.current.state;
    const next = reduceReaderScrollChrome(previous, sample, {
      nowMs: Date.now(),
      locked: chrome.fullScreen,
    });
    scrollStateRef.current = { resetKey, state: next };
    if (!chrome.fullScreen && next.hidden !== chrome.scrollHidden) {
      setChrome((current) =>
        current.resetKey === resetKey ? { ...current, scrollHidden: next.hidden } : current,
      );
    }
  };

  const setFullScreen = (nextFullScreen: boolean) => {
    const base =
      scrollStateRef.current.resetKey === resetKey
        ? scrollStateRef.current.state
        : createReaderScrollChromeState();
    scrollStateRef.current = {
      resetKey,
      state: setReaderScrollChromeHidden(base, nextFullScreen, Date.now()),
    };
    setChrome({
      resetKey,
      fullScreen: nextFullScreen,
      scrollHidden: false,
    });
  };

  const revealToolbar = () => {
    setFullScreen(false);
  };

  const chromeHidden = chrome.fullScreen || chrome.scrollHidden;
  return {
    fullScreen: chrome.fullScreen,
    chromeHidden,
    setFullScreen,
    toggleFullScreen: () => setFullScreen(!chrome.fullScreen),
    revealToolbar,
    handleScrollSample,
  };
}

/**
 * Unobtrusive corner button rendered when the file reader chrome is hidden (either via locked
 * full-screen reading mode or auto-hide on scroll) so the user always has a single-tap exit.
 */
export function ReaderChromeOverlay(props: {
  readonly visible: boolean;
  readonly fullScreen: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  if (!props.visible) return null;

  const accessibilityLabel = props.fullScreen ? gt("Exit full screen") : gt("Show toolbar");
  const icon = props.fullScreen ? "arrow.down.right.and.arrow.up.left" : "chevron.down";
  const top = Math.max(insets.top, 10);
  const right = Math.max(insets.right, 12);

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        top,
        right,
        zIndex: 30,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        hitSlop={10}
        onPress={() => {
          void Haptics.selectionAsync();
          props.onPress();
        }}
        style={({ pressed }) => ({
          opacity: pressed ? 0.55 : 0.82,
        })}
      >
        {GLASS_AVAILABLE ? (
          <GlassView
            glassEffectStyle="regular"
            isInteractive
            style={{
              width: 36,
              height: 36,
              borderRadius: 18,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <SymbolView name={icon} size={15} tintColorClassName="accent-foreground" />
          </GlassView>
        ) : (
          <View className="size-9 items-center justify-center rounded-full border border-border/80 bg-card/90">
            <SymbolView name={icon} size={15} tintColorClassName="accent-foreground" />
          </View>
        )}
      </Pressable>
    </View>
  );
}
