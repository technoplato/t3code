import { describe, expect, it } from "vite-plus/test";

import {
  resolveFloatingWorkingControlHorizontalLayout,
  resolveFloatingWorkingControlMetrics,
} from "./floating-working-control-layout";

describe("resolveFloatingWorkingControlMetrics", () => {
  it("satisfies Vision Pro eye-target sizing and >=60pt center-to-center spacing", () => {
    const metrics = resolveFloatingWorkingControlMetrics(true);

    expect(metrics.buttonSize).toBeGreaterThanOrEqual(56);
    expect(metrics.stepButtonWidth).toBe(metrics.buttonSize);
    expect(metrics.stepPairGap).toBeGreaterThanOrEqual(16);
    expect(metrics.navGroupGap).toBeGreaterThanOrEqual(16);
    expect(metrics.stepButtonWidth + metrics.stepPairGap).toBeGreaterThanOrEqual(60);
    expect(metrics.stepButtonWidth + metrics.navGroupGap).toBeGreaterThanOrEqual(60);
    expect(metrics.bottomGap).toBeGreaterThanOrEqual(12);
    expect(metrics.coverage).toBe(metrics.overlayOffset + metrics.bottomGap);
  });

  it("keeps the full 3-control nav cluster compact with 44x44pt step targets on a 390pt iPhone portrait screen", () => {
    const metrics = resolveFloatingWorkingControlMetrics(false);
    const fullCluster = resolveFloatingWorkingControlHorizontalLayout({
      metrics,
      showLastRead: true,
      showStepButtons: true,
      showTrailingButton: true,
    });
    const bottomStepsOnly = resolveFloatingWorkingControlHorizontalLayout({
      metrics,
      showLastRead: false,
      showStepButtons: true,
      showTrailingButton: false,
    });
    const singleScreenZeroClutter = resolveFloatingWorkingControlHorizontalLayout({
      metrics,
      showLastRead: false,
      showStepButtons: false,
      showTrailingButton: false,
    });

    expect(metrics.buttonSize).toBe(44);
    expect(metrics.stepButtonWidth).toBe(44);
    expect(metrics.navGroupGap).toBe(8);
    expect(metrics.overlayOffset).toBe(40.5);
    expect(metrics.coverage).toBe(48.5);
    // 44pt [ 🔖 ] + 8pt + 89pt [ ∧ | ∨ ] (44 + 1 + 44) + 8pt + 44pt [ ↓̲ / ↩ ] = 193pt
    expect(fullCluster.navClusterWidth).toBe(193);
    expect(fullCluster.navClusterWidth).toBeLessThanOrEqual(193);
    // Leaves >= 150pt for the left status/agents capsule on a 390pt iPhone portrait viewport.
    expect(390 - fullCluster.reservedWidth).toBeGreaterThanOrEqual(150);
    expect(bottomStepsOnly.navClusterWidth).toBe(89);
    expect(singleScreenZeroClutter.navClusterWidth).toBe(0);
    expect(singleScreenZeroClutter.reservedWidth).toBe(16);
  });

  it("reserves full Vision Pro navigation width across all visible controls", () => {
    const metrics = resolveFloatingWorkingControlMetrics(true);
    const visible = resolveFloatingWorkingControlHorizontalLayout({
      metrics,
      showLastRead: true,
      showStepButtons: true,
      showTrailingButton: true,
    });
    const hidden = resolveFloatingWorkingControlHorizontalLayout({
      metrics,
      showScrollToEnd: false,
      hasStepButtons: true,
    });

    expect(visible.navClusterWidth).toBe(56 + 20 + (56 * 2 + 16) + 20 + 56);
    expect(visible.reservedWidth).toBe(visible.navClusterWidth + 20 + 32);
    expect(hidden.reservedWidth).toBe(16);
  });
});
