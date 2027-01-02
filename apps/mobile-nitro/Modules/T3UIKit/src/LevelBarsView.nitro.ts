import { Android, iOS } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";

export * from "#nitro/LevelBarsView";

/**
 * Native sound-level meter: Core Animation CALayers on iOS (matching apps/mobile's
 * T3LevelBarsView) and hardware-accelerated Canvas on Android. Levels push directly outside
 * React so 80 ms metering ticks never re-render the JS view tree.
 */
@iOS({ language: "swift", implementation: { className: "HybridLevelBarsView" } })
@Android({ language: "kotlin", implementation: { className: "HybridLevelBarsView" } })
export declare class LevelBarsView extends View {
  public constructor();
  /** Fixed bar count, or 0 to auto-fit one bar every 5 pt/dp across the view width. */
  barCount: number;
  /** Width of each bar in logical pt/dp (default 2.5). */
  barWidth: number;
  /** CSS color string for the bars. */
  barColor: string;
  /** Opacity multiplier in [0, 1] (e.g. 1.0 live, 0.45 dimmed while transcribing). */
  barAlpha: number;
  /** Pushes normalized [0, 1] audio levels (newest last) straight to native without React reconciliation. */
  setLevels(levels: number[]): void;
}
