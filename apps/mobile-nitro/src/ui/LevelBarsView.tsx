import { LevelBarsView as NativeLevelBarsView } from "app-t3uikit";
import { memo, useEffect, useRef } from "react";
import { registerView, type SharedViewProps, viewPropsSetters } from "nitro-ui-renderer";

interface NativeLevelBarsProps extends SharedViewProps {
  barCount?: number;
  barWidth?: number;
  barColor?: string;
  barAlpha?: number;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    LevelBarsView: { view: NativeLevelBarsView; props: NativeLevelBarsProps };
  }
}

const NativeLevelBarsHost = registerView("LevelBarsView", () => new NativeLevelBarsView(), {
  ...viewPropsSetters,
  barCount: (view, value) => {
    view.barCount = value ?? 0;
  },
  barWidth: (view, value) => {
    view.barWidth = value ?? 2.5;
  },
  barColor: (view, value) => {
    view.barColor = value ?? "";
  },
  barAlpha: (view, value) => {
    view.barAlpha = value ?? 1;
  },
});

export interface LevelBarsProps extends Pick<SharedViewProps, "layout" | "style"> {
  /** Reads the current normalized [0, 1] level history (newest last). */
  readonly getLevels: () => ReadonlyArray<number>;
  /** Subscribes to live level ticks outside React so 80 ms metering never re-renders JS. */
  readonly subscribeLevels?:
    | ((listener: (levels: ReadonlyArray<number>) => void) => () => void)
    | undefined;
  readonly barCount?: number;
  readonly barWidth?: number;
  readonly barColor: string;
  readonly barAlpha?: number;
}

/**
 * Native audio-level bars (CALayers on iOS, Canvas on Android) matching apps/mobile's LevelMeter.
 * Pushes 80 ms metering updates straight to native without React reconciliation.
 */
export const LevelBarsView = memo(function LevelBarsView(props: LevelBarsProps) {
  const nativeRef = useRef<NativeLevelBarsView | null>(null);
  const { getLevels, subscribeLevels } = props;

  useEffect(() => {
    const view = nativeRef.current;
    if (view !== null) {
      view.setLevels([...getLevels()]);
    }
    if (!subscribeLevels) return;
    return subscribeLevels((next) => {
      nativeRef.current?.setLevels([...next]);
    });
  }, [getLevels, subscribeLevels]);

  return (
    <NativeLevelBarsHost
      ref={(view) => {
        nativeRef.current = view;
        if (view !== null) {
          view.setLevels([...getLevels()]);
        }
      }}
      isUserInteractionEnabled={false}
      barCount={props.barCount ?? 0}
      barWidth={props.barWidth ?? 2.5}
      barColor={props.barColor}
      barAlpha={props.barAlpha ?? 1}
      layout={props.layout}
      style={props.style}
    />
  );
});
