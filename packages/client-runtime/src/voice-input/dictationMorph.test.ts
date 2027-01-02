import { describe, expect, it } from "vite-plus/test";

import {
  formatDictationElapsed,
  resolveDictationDockMode,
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
  it("returns exact oversized sizing across phone, iPad/Duo portrait, and Vision Pro", () => {
    expect(
      resolveMobileDictationDockMetrics({ posture: "phone", emphasis: "oversized-primary" }),
    ).toMatchObject({
      triggerWidth: 76,
      triggerHeight: 56,
      triggerCornerRadius: 28,
      triggerIconSize: 24,
      morphedHeight: 56,
      morphedCornerRadius: 28,
      isSpatialVision: false,
    });

    expect(
      resolveMobileDictationDockMetrics({ posture: "phone", emphasis: "compact-beside-draft" }),
    ).toMatchObject({
      triggerWidth: 56,
      triggerHeight: 56,
      morphedHeight: 56,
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
      morphedHeight: 68,
      morphedCornerRadius: 34,
      waveformBarHeight: 32,
    });

    expect(
      resolveMobileDictationDockMetrics({ posture: "vision", emphasis: "oversized-primary" }),
    ).toMatchObject({
      triggerWidth: 72,
      triggerHeight: 72,
      triggerCornerRadius: 36,
      gap: 12,
      morphedHeight: 68,
      morphedActionSize: 56,
      orbSize: 64,
      isSpatialVision: true,
    });
  });
});
