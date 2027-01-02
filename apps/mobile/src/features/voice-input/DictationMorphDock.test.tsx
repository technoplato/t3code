import {
  resolveDictationDockMode,
  resolveMobileDictationDockMetrics,
} from "@t3tools/client-runtime/voice-input";
import * as Atom from "effect/reactivity/Atom";
import { act, createContext, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

interface CapturedPressable {
  readonly testID?: string;
  readonly accessibilityLabel?: string;
  readonly style?:
    | Record<string, unknown>
    | ((state: { pressed: boolean }) => Record<string, unknown>);
  readonly onPress?: (event: unknown) => void;
  readonly onLongPress?: (event: unknown) => void;
  readonly onTouchStart?: (event: unknown) => void;
  readonly android_disableSound?: boolean;
}

const captured = vi.hoisted(() => ({
  pressables: new Map<string, CapturedPressable>(),
  menuOnPressAction: null as ((event: { nativeEvent: { event: string } }) => void) | null,
}));

/* oxlint-disable t3code/no-mock-soup-in-tests -- jsdom React Native native-module shims; real DictationMorphDock and real Menu execute unmocked */
vi.mock("react-native", () => ({
  Platform: { OS: "ios", isPad: false },
  View: ({
    children,
    accessibilityLabel,
    accessibilityLiveRegion,
    testID,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    accessibilityLiveRegion?: string;
    testID?: string;
  }) => (
    <div
      data-testid={testID}
      data-a11y-label={accessibilityLabel}
      data-live-region={accessibilityLiveRegion}
    >
      {children}
    </div>
  ),
  Pressable: (props: CapturedPressable & { children?: ReactNode; testID?: string }) => {
    if (props.accessibilityLabel) {
      captured.pressables.set(props.accessibilityLabel, props);
    }
    return (
      <button
        type="button"
        data-testid={props.testID}
        aria-label={props.accessibilityLabel}
        onClick={() => props.onPress?.({ nativeEvent: { identifier: 1 }, persist: () => {} })}
      >
        {props.children}
      </button>
    );
  },
}));

vi.mock("react-native-reanimated", () => ({
  default: {
    View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
      <div data-testid={testID}>{children}</div>
    ),
    createAnimatedComponent: <T,>(Component: T) => Component,
  },
  ReduceMotion: { System: "system" },
  useSharedValue: <T,>(initial: T) => ({
    value: initial,
    get: () => initial,
    set: (_next: T) => {},
  }),
  useAnimatedStyle: () => ({}),
  withSpring: <T,>(value: T) => value,
}));

vi.mock("@react-native-menu/menu", () => ({
  MenuView: (props: {
    children?: ReactNode;
    onPressAction?: (event: { nativeEvent: { event: string } }) => void;
  }) => {
    captured.menuOnPressAction = props.onPressAction ?? null;
    return <div data-testid="native-menu-view">{props.children}</div>;
  },
}));

vi.mock("uniwind", () => ({
  withUniwind: <T,>(Component: T) => Component,
}));

vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "dark" }),
}));

vi.mock("../../components/ui/RowPressable", () => ({
  MenuInteractionHighlightContext: createContext(false),
}));

vi.mock("../../components/ui/GlassSurface", () => ({
  GlassSurface: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <span data-testid="activity-indicator" />,
}));

vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name }: { name: string }) => <span data-symbol={name} />,
}));

vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));

vi.mock("../../components/ui/HoverEffect", () => ({
  HoverEffect: () => null,
}));

vi.mock("./ComposerDictationControl", () => ({
  VoiceWaveform: () => <div data-testid="voice-waveform" />,
}));
/* oxlint-enable t3code/no-mock-soup-in-tests */

import { DictationMorphDock } from "./DictationMorphDock";

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container = null;
  captured.pressables.clear();
  captured.menuOnPressAction = null;
  vi.unstubAllGlobals();
});

const audioLevels = Atom.make<ReadonlyArray<number>>([0.2, 0.5, 0.8]);

describe("DictationMorphDock (apps/mobile)", () => {
  it("forwards native press events through Menu when offersFollowUpChoice is true and places Stop rightmost", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    root = createRoot(container);

    const onSend = vi.fn();
    const onStop = vi.fn();
    const onCancel = vi.fn();
    const mode = resolveDictationDockMode({
      phase: "recording",
      isAvailable: true,
      hasDraftText: false,
      canSendAfterDictation: true,
      supportsSkipPostProcessing: true,
    });
    if (mode.kind !== "morphed-waveform") throw new Error("Expected morphed-waveform");

    act(() => {
      root!.render(
        <DictationMorphDock
          mode={mode}
          metrics={resolveMobileDictationDockMetrics({
            posture: "phone",
            emphasis: "oversized-primary",
          })}
          rowWidth={366}
          audioLevels={audioLevels}
          elapsedSeconds={12}
          statusLabel={null}
          sendAccessibilityLabel="Steer message"
          sendPresentation={{
            action: "steer",
            alternate: "queue",
            icon: "arrow.turn.left.up",
            label: "Steer message",
            offersFollowUpChoice: true,
          }}
          onStart={vi.fn()}
          onStop={onStop}
          onCancel={onCancel}
          onSend={onSend}
          onOpenSettings={vi.fn()}
        />,
      );
    });

    // Menu.tsx must wire onTouchStart and receive a real event on onPress without crashing.
    const sendPressable = captured.pressables.get("Steer message");
    expect(sendPressable).toBeDefined();
    expect(typeof sendPressable?.onTouchStart).toBe("function");
    expect(typeof sendPressable?.onPress).toBe("function");

    expect(() => {
      act(() => {
        sendPressable!.onTouchStart?.({ nativeEvent: { identifier: 7 } });
        sendPressable!.onPress?.({ nativeEvent: { identifier: 7 }, persist: () => {} });
      });
    }).not.toThrow();
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenLastCalledWith();

    // Selecting a follow-up menu action forwards the chosen mode.
    act(() => {
      captured.menuOnPressAction?.({ nativeEvent: { event: "queue" } });
    });
    expect(onSend).toHaveBeenLastCalledWith("queue");

    // Safer button order: Stop occupies the rightmost slot after Send (where Mic sat).
    const waveform = container.querySelector('[data-testid="dictation-morph-waveform"]')!;
    const buttonLabels = Array.from(waveform.querySelectorAll("button")).map((button) =>
      button.getAttribute("aria-label"),
    );
    expect(buttonLabels).toEqual(["Cancel dictation", "Steer message", "Stop voice input"]);
  });

  it("exposes transcribing statusLabel as an accessible polite live region", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    root = createRoot(container);

    const mode = resolveDictationDockMode({
      phase: "transcribing",
      isAvailable: true,
      hasDraftText: false,
      supportsSkipPostProcessing: true,
    });
    if (mode.kind !== "morphed-waveform") throw new Error("Expected morphed-waveform");

    act(() => {
      root!.render(
        <DictationMorphDock
          mode={mode}
          metrics={resolveMobileDictationDockMetrics({
            posture: "phone",
            emphasis: "oversized-primary",
          })}
          rowWidth={366}
          audioLevels={audioLevels}
          elapsedSeconds={4}
          statusLabel="Saving…"
          sendAccessibilityLabel="Send message"
          sendPresentation={{
            action: null,
            alternate: null,
            icon: "arrow.up",
            label: "Send message",
            offersFollowUpChoice: false,
          }}
          onStart={vi.fn()}
          onStop={vi.fn()}
          onCancel={vi.fn()}
          onSend={vi.fn()}
          onOpenSettings={vi.fn()}
        />,
      );
    });

    const liveRegion = container.querySelector('[data-live-region="polite"]');
    expect(liveRegion).not.toBeNull();
    expect(liveRegion?.getAttribute("data-a11y-label")).toBe("Saving…");
  });

  it("renders oversized Send and Stop touch targets (~2x height, ~50% bar width) on 375/390/402pt phones and caps cleanly on iPad", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    root = createRoot(container);

    const mode = resolveDictationDockMode({
      phase: "recording",
      isAvailable: true,
      hasDraftText: false,
      canSendAfterDictation: true,
    });
    if (mode.kind !== "morphed-waveform") throw new Error("Expected morphed-waveform");

    const readStyle = (label: string) => {
      const pressable = captured.pressables.get(label);
      expect(pressable, `missing pressable ${label}`).toBeDefined();
      return typeof pressable?.style === "function"
        ? pressable.style({ pressed: false })
        : (pressable?.style ?? {});
    };

    for (const { rowWidth, expectedWidth } of [
      { rowWidth: 351, expectedWidth: 84 },
      { rowWidth: 366, expectedWidth: 87 },
      { rowWidth: 378, expectedWidth: 90 },
    ]) {
      captured.pressables.clear();
      act(() => {
        root!.render(
          <DictationMorphDock
            mode={mode}
            metrics={resolveMobileDictationDockMetrics({
              posture: "phone",
              emphasis: "oversized-primary",
            })}
            rowWidth={rowWidth}
            audioLevels={audioLevels}
            elapsedSeconds={11}
            statusLabel={null}
            sendAccessibilityLabel="Send message"
            sendPresentation={{
              action: null,
              alternate: null,
              icon: "arrow.up",
              label: "Send message",
              offersFollowUpChoice: false,
            }}
            onStart={vi.fn()}
            onStop={vi.fn()}
            onCancel={vi.fn()}
            onSend={vi.fn()}
            onOpenSettings={vi.fn()}
          />,
        );
      });

      const cancelStyle = readStyle("Cancel dictation");
      const sendStyle = readStyle("Send message");
      const stopStyle = readStyle("Stop voice input");

      expect(cancelStyle.width).toBeGreaterThanOrEqual(44);
      expect(cancelStyle.height).toBeGreaterThanOrEqual(44);
      expect(sendStyle).toMatchObject({ width: expectedWidth, height: 76, borderRadius: 20 });
      expect(stopStyle).toMatchObject({ width: expectedWidth, height: 76, borderRadius: 20 });
      const combinedRatio = (Number(sendStyle.width) * 2 + 8) / rowWidth;
      expect(combinedRatio).toBeGreaterThanOrEqual(0.48);
      expect(combinedRatio).toBeLessThanOrEqual(0.51);
    }

    // Wide iPad caps button width instead of stretching across the whole viewport.
    captured.pressables.clear();
    act(() => {
      root!.render(
        <DictationMorphDock
          mode={mode}
          metrics={resolveMobileDictationDockMetrics({
            posture: "pad",
            emphasis: "oversized-primary",
            usesLargeControls: true,
          })}
          rowWidth={736}
          audioLevels={audioLevels}
          elapsedSeconds={11}
          statusLabel={null}
          sendAccessibilityLabel="Send message"
          sendPresentation={{
            action: null,
            alternate: null,
            icon: "arrow.up",
            label: "Send message",
            offersFollowUpChoice: false,
          }}
          onStart={vi.fn()}
          onStop={vi.fn()}
          onCancel={vi.fn()}
          onSend={vi.fn()}
          onOpenSettings={vi.fn()}
        />,
      );
    });

    expect(readStyle("Cancel dictation")).toMatchObject({ width: 48, height: 48 });
    expect(readStyle("Send message")).toMatchObject({ width: 136, height: 80, borderRadius: 22 });
    expect(readStyle("Stop voice input")).toMatchObject({
      width: 136,
      height: 80,
      borderRadius: 22,
    });
  });
});
