import { describe, expect, it } from "vite-plus/test";

import {
  DICTATION_MORPH_LARGE_BAR_HEIGHT,
  DICTATION_MORPH_LARGE_MAX_ACTION_BUTTON_WIDTH,
  DICTATION_MORPH_MIN_TOUCH_TARGET,
  DICTATION_MORPH_PHONE_BAR_HEIGHT,
  DICTATION_MORPH_PHONE_MAX_ACTION_BUTTON_WIDTH,
  DICTATION_MORPH_VISION_BAR_HEIGHT,
  formatDictationElapsed,
  resolveDictationDockMode,
  resolveDictationMorphedLayout,
  resolveMobileDictationDockMetrics,
  type DictationDockInput,
} from "./dictationMorph.ts";

const baseInput: DictationDockInput = {
  phase: "idle",
  isAvailable: true,
  hasDraftText: false,
};

describe("resolveDictationDockMode", () => {
  it("resolves idle empty composer to oversized-primary trigger", () => {
    expect(resolveDictationDockMode(baseInput)).toEqual({
      kind: "trigger",
      emphasis: "oversized-primary",
      retryPending: false,
      openSettingsPending: false,
      disabled: false,
      busyElsewhere: false,
    });
  });

  it("resolves idle draft-with-text to compact-beside-draft trigger", () => {
    expect(
      resolveDictationDockMode({
        ...baseInput,
        hasDraftText: true,
      }),
    ).toEqual({
      kind: "trigger",
      emphasis: "compact-beside-draft",
      retryPending: false,
      openSettingsPending: false,
      disabled: false,
      busyElsewhere: false,
    });
  });

  it("hides cleanly when dictation is unavailable so the composer reclaims 100% width", () => {
    expect(
      resolveDictationDockMode({
        ...baseInput,
        isAvailable: false,
      }),
    ).toEqual({ kind: "hidden" });
  });

  it("keeps trigger dimmed in place when another draft owns the microphone", () => {
    expect(
      resolveDictationDockMode({
        ...baseInput,
        isAvailable: false,
        busyElsewhere: true,
      }),
    ).toEqual({
      kind: "trigger",
      emphasis: "oversized-primary",
      retryPending: false,
      openSettingsPending: false,
      disabled: true,
      busyElsewhere: true,
    });
  });

  it("docks without occluding an empty composer during first-use speech model downloads", () => {
    expect(
      resolveDictationDockMode({
        ...baseInput,
        phase: "idle",
        isDownloadingModel: true,
      }),
    ).toEqual({
      kind: "morphed-waveform",
      placement: "dock-with-visible-draft",
      phase: "preparing",
      showsLiveBars: false,
      holdsDimmedWaveform: false,
      showsSpinner: true,
      canStop: false,
      canSend: false,
      canCancel: true,
      canSkipPostProcessing: false,
      sendPending: false,
    });

    expect(
      resolveDictationDockMode({
        ...baseInput,
        phase: "preparing",
        isDownloadingModel: true,
      }),
    ).toMatchObject({
      kind: "morphed-waveform",
      placement: "dock-with-visible-draft",
      phase: "preparing",
      showsSpinner: true,
      canCancel: true,
    });
  });

  it("morphs across the entire composer row when empty across preparing, recording, transcribing, post-processing, and recovering", () => {
    expect(
      resolveDictationDockMode({
        ...baseInput,
        phase: "preparing",
      }),
    ).toEqual({
      kind: "morphed-waveform",
      placement: "replace-composer",
      phase: "preparing",
      showsLiveBars: false,
      holdsDimmedWaveform: false,
      showsSpinner: true,
      canStop: false,
      canSend: false,
      canCancel: true,
      canSkipPostProcessing: false,
      sendPending: false,
    });

    expect(
      resolveDictationDockMode({
        ...baseInput,
        phase: "recording",
      }),
    ).toEqual({
      kind: "morphed-waveform",
      placement: "replace-composer",
      phase: "recording",
      showsLiveBars: true,
      holdsDimmedWaveform: false,
      showsSpinner: false,
      canStop: true,
      canSend: true,
      canCancel: true,
      canSkipPostProcessing: false,
      sendPending: false,
    });

    expect(
      resolveDictationDockMode({
        ...baseInput,
        phase: "transcribing",
      }),
    ).toEqual({
      kind: "morphed-waveform",
      placement: "replace-composer",
      phase: "transcribing",
      showsLiveBars: false,
      holdsDimmedWaveform: true,
      showsSpinner: true,
      canStop: false,
      canSend: false,
      canCancel: true,
      canSkipPostProcessing: false,
      sendPending: false,
    });

    expect(
      resolveDictationDockMode({
        ...baseInput,
        phase: "post-processing",
        supportsSkipPostProcessing: true,
      }),
    ).toEqual({
      kind: "morphed-waveform",
      placement: "replace-composer",
      phase: "post-processing",
      showsLiveBars: false,
      holdsDimmedWaveform: true,
      showsSpinner: true,
      canStop: false,
      canSend: false,
      canCancel: true,
      canSkipPostProcessing: true,
      sendPending: false,
    });

    expect(
      resolveDictationDockMode({
        ...baseInput,
        phase: "recovering",
      }),
    ).toEqual({
      kind: "morphed-waveform",
      placement: "replace-composer",
      phase: "recovering",
      showsLiveBars: false,
      holdsDimmedWaveform: true,
      showsSpinner: true,
      canStop: false,
      canSend: false,
      canCancel: true,
      canSkipPostProcessing: false,
      sendPending: false,
    });
  });

  it("never occludes existing draft text or a full-screen editor during active dictation", () => {
    for (const phase of [
      "preparing",
      "recording",
      "transcribing",
      "post-processing",
      "recovering",
    ] as const) {
      expect(
        resolveDictationDockMode({
          ...baseInput,
          phase,
          hasDraftText: true,
        }),
      ).toMatchObject({
        kind: "morphed-waveform",
        placement: "dock-with-visible-draft",
        phase,
      });

      expect(
        resolveDictationDockMode({
          ...baseInput,
          phase,
          hasDraftText: false,
          isFullscreen: true,
        }),
      ).toMatchObject({
        kind: "morphed-waveform",
        placement: "dock-with-visible-draft",
        phase,
      });
    }
  });

  it("respects sendPending and canSendAfterDictation while recording", () => {
    expect(
      resolveDictationDockMode({
        ...baseInput,
        phase: "recording",
        canSendAfterDictation: false,
      }),
    ).toMatchObject({
      kind: "morphed-waveform",
      canStop: true,
      canSend: false,
      canCancel: true,
    });

    expect(
      resolveDictationDockMode({
        ...baseInput,
        phase: "recording",
        sendPending: true,
      }),
    ).toMatchObject({
      kind: "morphed-waveform",
      canStop: false,
      canSend: false,
      sendPending: true,
      canCancel: true,
    });
  });

  it("sets retryPending only when transcription audio is preserved, and keeps settings errors reachable", () => {
    expect(
      resolveDictationDockMode({
        ...baseInput,
        phase: "error",
        errorCode: "transcription-failed",
        errorAction: "retry",
      }),
    ).toMatchObject({
      kind: "trigger",
      retryPending: true,
      openSettingsPending: false,
      disabled: false,
    });

    expect(
      resolveDictationDockMode({
        ...baseInput,
        phase: "error",
        errorCode: "transcription-failed",
        errorAction: "retry",
        rawAudio: true,
      }),
    ).toMatchObject({
      kind: "trigger",
      retryPending: false,
    });

    expect(
      resolveDictationDockMode({
        ...baseInput,
        phase: "error",
        errorCode: "no-speech",
        errorAction: "retry",
      }),
    ).toMatchObject({
      kind: "trigger",
      retryPending: false,
    });

    expect(
      resolveDictationDockMode({
        ...baseInput,
        isAvailable: false,
        phase: "error",
        errorCode: "microphone-blocked",
        errorAction: "settings",
      }),
    ).toEqual({
      kind: "trigger",
      emphasis: "oversized-primary",
      retryPending: false,
      openSettingsPending: true,
      disabled: false,
      busyElsewhere: false,
    });

    // When dictation fails and becomes unavailable (except no-speech), preserve the Voice Settings shortcut.
    expect(
      resolveDictationDockMode({
        ...baseInput,
        isAvailable: false,
        phase: "error",
        errorCode: "transcription-failed",
      }),
    ).toEqual({
      kind: "trigger",
      emphasis: "oversized-primary",
      retryPending: false,
      openSettingsPending: true,
      disabled: false,
      busyElsewhere: false,
    });

    expect(
      resolveDictationDockMode({
        ...baseInput,
        isAvailable: false,
        phase: "error",
        errorCode: "no-speech",
      }),
    ).toEqual({ kind: "hidden" });
  });
});

describe("formatDictationElapsed", () => {
  it("formats non-negative seconds as m:ss and clamps invalid values", () => {
    expect(formatDictationElapsed(0)).toBe("0:00");
    expect(formatDictationElapsed(8.9)).toBe("0:08");
    expect(formatDictationElapsed(65)).toBe("1:05");
    expect(formatDictationElapsed(-3)).toBe("0:00");
    expect(formatDictationElapsed(Number.NaN)).toBe("0:00");
  });
});

describe("resolveMobileDictationDockMetrics", () => {
  it("returns exact oversized trigger and ~2x morphed bar sizing across phone, iPad/Duo portrait, and Vision Pro", () => {
    expect(
      resolveMobileDictationDockMetrics({ posture: "phone", emphasis: "oversized-primary" }),
    ).toMatchObject({
      triggerWidth: 76,
      triggerHeight: 56,
      triggerCornerRadius: 28,
      triggerIconSize: 24,
      morphedHeight: DICTATION_MORPH_PHONE_BAR_HEIGHT,
      morphedCornerRadius: 28,
      morphedActionSize: DICTATION_MORPH_MIN_TOUCH_TARGET,
      waveformBarHeight: 36,
      isSpatialVision: false,
    });

    expect(
      resolveMobileDictationDockMetrics({ posture: "phone", emphasis: "compact-beside-draft" }),
    ).toMatchObject({
      triggerWidth: 56,
      triggerHeight: 56,
      morphedHeight: DICTATION_MORPH_PHONE_BAR_HEIGHT,
    });

    expect(
      resolveMobileDictationDockMetrics({
        posture: "duo-unfolded-portrait",
        emphasis: "oversized-primary",
      }),
    ).toMatchObject({
      triggerWidth: 84,
      triggerHeight: 68,
      triggerCornerRadius: 34,
      triggerIconSize: 28,
      morphedHeight: DICTATION_MORPH_LARGE_BAR_HEIGHT,
      morphedCornerRadius: 30,
      morphedActionSize: 48,
      waveformBarHeight: 38,
    });

    expect(
      resolveMobileDictationDockMetrics({ posture: "vision", emphasis: "oversized-primary" }),
    ).toMatchObject({
      triggerWidth: 72,
      triggerHeight: 72,
      triggerCornerRadius: 36,
      gap: 12,
      morphedHeight: DICTATION_MORPH_VISION_BAR_HEIGHT,
      morphedCornerRadius: 32,
      morphedActionSize: 60,
      orbSize: 64,
      isSpatialVision: true,
    });
  });
});

describe("resolveDictationMorphedLayout", () => {
  it("sizes Send + Stop at ~2x height and ~50% bar width on 375pt, 390pt, and 402pt iPhones with zero left-side overlap", () => {
    const phoneMetrics = resolveMobileDictationDockMetrics({
      posture: "phone",
      emphasis: "oversized-primary",
    });

    for (const { viewport, rowWidth, expectedButtonWidth, expectedGroupWidth } of [
      { viewport: 375, rowWidth: 351, expectedButtonWidth: 84, expectedGroupWidth: 176 },
      { viewport: 390, rowWidth: 366, expectedButtonWidth: 87, expectedGroupWidth: 182 },
      { viewport: 402, rowWidth: 378, expectedButtonWidth: 90, expectedGroupWidth: 188 },
    ]) {
      const layout = resolveDictationMorphedLayout(phoneMetrics, rowWidth);
      expect(layout.barHeight, `viewport ${viewport}pt bar height`).toBe(92);
      expect(layout.actionButtonHeight, `viewport ${viewport}pt button height`).toBe(76);
      expect(layout.actionCornerRadius, `viewport ${viewport}pt concentric corner radius`).toBe(20);
      expect(layout.actionButtonWidth, `viewport ${viewport}pt button width`).toBe(
        expectedButtonWidth,
      );
      expect(layout.actionGroupWidth, `viewport ${viewport}pt group width`).toBe(
        expectedGroupWidth,
      );
      const share = layout.actionGroupWidth / rowWidth;
      expect(share, `viewport ${viewport}pt width share`).toBeGreaterThanOrEqual(0.48);
      expect(share, `viewport ${viewport}pt width share`).toBeLessThanOrEqual(0.51);
      expect(layout.cancelSize, `viewport ${viewport}pt cancel target`).toBeGreaterThanOrEqual(44);
      expect(
        layout.waveformRegionWidth,
        `viewport ${viewport}pt waveform width`,
      ).toBeGreaterThanOrEqual(100);
      expect(
        layout.barPadding * 2 +
          layout.cancelSize +
          layout.cancelGap +
          layout.waveformRegionWidth +
          layout.sectionGap +
          layout.actionGroupWidth,
        `viewport ${viewport}pt total horizontal budget`,
      ).toBe(rowWidth);
    }
  });

  it("preserves clean non-overlapping room down to 320pt split-view panes", () => {
    const phoneMetrics = resolveMobileDictationDockMetrics({
      posture: "phone",
      emphasis: "oversized-primary",
    });
    const layout = resolveDictationMorphedLayout(phoneMetrics, 296);
    expect(layout.actionButtonWidth).toBe(70);
    expect(layout.actionButtonHeight).toBe(76);
    expect(layout.cancelSize).toBe(44);
    expect(layout.waveformRegionWidth).toBeGreaterThanOrEqual(70);
    expect(
      layout.barPadding * 2 + layout.leftRegionWidth + layout.sectionGap + layout.actionGroupWidth,
    ).toBe(296);
  });

  it("caps Send and Stop widths gracefully on wide phone landscape, iPad, and Vision Pro", () => {
    const phoneMetrics = resolveMobileDictationDockMetrics({
      posture: "phone",
      emphasis: "oversized-primary",
    });
    const landscape = resolveDictationMorphedLayout(phoneMetrics, 700);
    expect(landscape.actionButtonWidth).toBe(DICTATION_MORPH_PHONE_MAX_ACTION_BUTTON_WIDTH);
    expect(landscape.actionGroupWidth).toBe(256);
    expect(landscape.waveformRegionWidth).toBeGreaterThan(300);

    const padMetrics = resolveMobileDictationDockMetrics({
      posture: "pad",
      emphasis: "oversized-primary",
      usesLargeControls: true,
    });
    const padHalfSplit = resolveDictationMorphedLayout(padMetrics, 480);
    expect(padHalfSplit.barHeight).toBe(96);
    expect(padHalfSplit.actionButtonHeight).toBe(80);
    expect(padHalfSplit.actionButtonWidth).toBe(116);
    expect(padHalfSplit.actionGroupWidth / 480).toBeCloseTo(0.5, 2);

    const padFull = resolveDictationMorphedLayout(padMetrics, 736);
    expect(padFull.actionButtonWidth).toBe(DICTATION_MORPH_LARGE_MAX_ACTION_BUTTON_WIDTH);
    expect(padFull.actionButtonHeight).toBe(80);
    expect(padFull.actionCornerRadius).toBe(22);
    expect(padFull.actionGroupWidth).toBe(280);
    expect(padFull.cancelSize).toBe(48);

    const visionMetrics = resolveMobileDictationDockMetrics({
      posture: "vision",
      emphasis: "oversized-primary",
    });
    const vision = resolveDictationMorphedLayout(visionMetrics, 680);
    expect(vision.barHeight).toBe(100);
    expect(vision.actionButtonHeight).toBe(80);
    expect(vision.actionButtonWidth).toBe(DICTATION_MORPH_LARGE_MAX_ACTION_BUTTON_WIDTH);
    expect(vision.cancelSize).toBe(60);
    expect(vision.actionCornerRadius).toBe(22);
  });

  it("falls back safely when rowWidth has not been measured yet", () => {
    const phoneMetrics = resolveMobileDictationDockMetrics({
      posture: "phone",
      emphasis: "oversized-primary",
    });
    const unmeasured = resolveDictationMorphedLayout(phoneMetrics, 0);
    expect(unmeasured.actionButtonWidth).toBe(87);
    expect(unmeasured.actionButtonHeight).toBe(76);
    expect(unmeasured.cancelSize).toBe(44);
  });
});
