import { describe, expect, it } from "vite-plus/test";

import {
  resolveFloatingWorkingControlHorizontalLayout,
  resolveFloatingWorkingControlMetrics,
} from "./floating-working-control-layout";

describe("resolveFloatingWorkingControlMetrics", () => {
  it("satisfies Vision Pro eye-target sizing and >=60pt center-to-center spacing", () => {
    const metrics = resolveFloatingWorkingControlMetrics(true);

    expect(metrics.buttonSize).toBeGreaterThanOrEqual(52);
    expect(metrics.stepButtonWidth).toBe(metrics.buttonSize);
    expect(metrics.stepPairGap).toBeGreaterThanOrEqual(16);
    expect(metrics.navGroupGap).toBeGreaterThanOrEqual(16);
    expect(metrics.stepButtonWidth + metrics.stepPairGap).toBeGreaterThanOrEqual(60);
    expect(metrics.stepButtonWidth + metrics.navGroupGap).toBeGreaterThanOrEqual(60);
    expect(metrics.bottomGap).toBeGreaterThanOrEqual(12);
    expect(metrics.coverage).toBe(metrics.overlayOffset + metrics.bottomGap);
  });

  it("preserves compact phone and tablet metrics off Vision Pro", () => {
    const metrics = resolveFloatingWorkingControlMetrics(false);

    expect(metrics.buttonSize).toBe(44);
    expect(metrics.stepButtonWidth).toBe(40);
    expect(metrics.overlayOffset).toBe(40.5);
    expect(metrics.coverage).toBe(48.5);
    expect(metrics.messageStepsWidth).toBe(96);
  });

  it("reserves full Vision Pro navigation width when step and playhead controls show", () => {
    const metrics = resolveFloatingWorkingControlMetrics(true);
    const visible = resolveFloatingWorkingControlHorizontalLayout({
      metrics,
      showScrollToEnd: true,
      hasStepButtons: true,
    });
    const hidden = resolveFloatingWorkingControlHorizontalLayout({
      metrics,
      showScrollToEnd: false,
      hasStepButtons: true,
    });

    expect(visible.stepsWidth).toBe(56 * 2 + 16 + 20);
    expect(visible.reservedWidth).toBe(56 + 32 + visible.stepsWidth);
    expect(hidden.reservedWidth).toBe(16);
    expect(visible.controlSeparation).toBe((20 + 56 + visible.stepsWidth) / 2);
  });
});
