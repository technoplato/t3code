import type { VoiceInputErrorCode, VoiceInputPhase, VoiceInputState } from "./controller.ts";

/**
 * Voice phases supported by the morphing dictation dock, including `"recovering"` for resumable
 * sessions that land directly inside the morphed waveform bar.
 */
export type DictationDockPhase = VoiceInputPhase | "recovering";

export type DictationDockActivePhase =
  | "preparing"
  | "recording"
  | "transcribing"
  | "post-processing"
  | "recovering";

export type DictationDockPosture =
  | "phone"
  | "pad"
  | "duo-folded"
  | "duo-unfolded-portrait"
  | "duo-unfolded-landscape"
  | "vision"
  | "web-mobile"
  | "web-desktop";

export type MobileDictationDockPosture =
  | "phone"
  | "pad"
  | "duo-folded"
  | "duo-unfolded-portrait"
  | "duo-unfolded-landscape"
  | "vision";

export type DictationDockTriggerEmphasis = "oversized-primary" | "compact-beside-draft";

export type DictationDockWaveformPlacement = "replace-composer" | "dock-with-visible-draft";

export type DictationDockInput = {
  readonly phase: DictationDockPhase;
  readonly errorCode?: VoiceInputErrorCode | undefined;
  readonly errorAction?: VoiceInputState["errorAction"] | undefined;
  /** Whether dictation (or raw-audio capture / first-run setup) is available for this composer. */
  readonly isAvailable: boolean;
  /** True while a first-use speech model download is actively running inline. */
  readonly isDownloadingModel?: boolean | undefined;
  /** True when another draft owns the single active microphone session. */
  readonly busyElsewhere?: boolean | undefined;
  /** True when starting dictation is locked (e.g. composer interaction locked or saving edit). */
  readonly disabled?: boolean | undefined;
  /**
   * True when the composer already holds user draft text/attachments that must remain visible and
   * editable while dictating. Makes draft occlusion structurally unrepresentable.
   */
  readonly hasDraftText: boolean;
  /** True when the composer is expanded to full screen. */
  readonly isFullscreen?: boolean | undefined;
  /** True when large-text mode tucks the composer into a corner orb. */
  readonly isHiddenAsOrb?: boolean | undefined;
  /** True when recording raw audio attachments instead of speech-to-text. */
  readonly rawAudio?: boolean | undefined;
  /** True when a Send tapped during recording is waiting for transcription to land. */
  readonly sendPending?: boolean | undefined;
  /** True when tapping one-tap Send from the morphed waveform is currently allowed. */
  readonly canSendAfterDictation?: boolean | undefined;
  /** True when the host supports skipping transcript post-processing. */
  readonly supportsSkipPostProcessing?: boolean | undefined;
  /**
   * True while an agent turn is running. Stop/Resume stays accessible inside the composer bar
   * while the oversized dictation trigger remains ready to Steer/Queue.
   */
  readonly activeRunBusy?: boolean | undefined;
  readonly posture?: DictationDockPosture | undefined;
};

export type DictationDockMode =
  | {
      readonly kind: "hidden";
    }
  | {
      readonly kind: "trigger";
      readonly emphasis: DictationDockTriggerEmphasis;
      readonly retryPending: boolean;
      readonly openSettingsPending: boolean;
      readonly disabled: boolean;
      readonly busyElsewhere: boolean;
    }
  | {
      readonly kind: "morphed-waveform";
      readonly placement: DictationDockWaveformPlacement;
      readonly phase: DictationDockActivePhase;
      readonly showsLiveBars: boolean;
      readonly holdsDimmedWaveform: boolean;
      readonly showsSpinner: boolean;
      readonly canStop: boolean;
      readonly canSend: boolean;
      readonly canCancel: boolean;
      readonly canSkipPostProcessing: boolean;
      readonly sendPending: boolean;
    };

function resolveActivePhase(
  phase: DictationDockPhase,
  isDownloadingModel: boolean,
): DictationDockActivePhase | null {
  switch (phase) {
    case "preparing":
    case "recording":
    case "transcribing":
    case "post-processing":
    case "recovering":
      return phase;
    case "idle":
      return isDownloadingModel ? "preparing" : null;
    case "error":
      return null;
  }
}

/**
 * Pure algebraic state derivation for the morphing dictation dock across all clients.
 * Ensures draft text and full-screen editors are never occluded while dictating.
 */
export function resolveDictationDockMode(input: DictationDockInput): DictationDockMode {
  const activePhase = resolveActivePhase(input.phase, input.isDownloadingModel === true);
  if (activePhase !== null) {
    const placement: DictationDockWaveformPlacement =
      input.hasDraftText || input.isFullscreen === true
        ? "dock-with-visible-draft"
        : "replace-composer";
    const sendPending = input.sendPending === true;
    const isRecording = activePhase === "recording";
    const holdsDimmedWaveform =
      activePhase === "transcribing" ||
      activePhase === "post-processing" ||
      activePhase === "recovering";
    return {
      kind: "morphed-waveform",
      placement,
      phase: activePhase,
      showsLiveBars: isRecording,
      holdsDimmedWaveform,
      showsSpinner: activePhase === "preparing" || holdsDimmedWaveform,
      canStop: isRecording && !sendPending,
      canSend: isRecording && !sendPending && (input.canSendAfterDictation ?? true),
      canCancel: true,
      canSkipPostProcessing:
        activePhase === "post-processing" && input.supportsSkipPostProcessing === true,
      sendPending,
    };
  }

  const busyElsewhere = input.busyElsewhere === true;
  const openSettingsPending = input.phase === "error" && input.errorAction === "settings";
  if (!input.isAvailable && !busyElsewhere && !openSettingsPending) {
    return { kind: "hidden" };
  }

  const retryPending =
    input.phase === "error" &&
    input.rawAudio !== true &&
    input.errorCode === "transcription-failed";
  const emphasis: DictationDockTriggerEmphasis = input.hasDraftText
    ? "compact-beside-draft"
    : "oversized-primary";
  const disabled =
    input.disabled === true || busyElsewhere || (!input.isAvailable && !openSettingsPending);

  return {
    kind: "trigger",
    emphasis,
    retryPending,
    openSettingsPending,
    disabled,
    busyElsewhere,
  };
}

/** Formats elapsed recording time as `m:ss` (e.g. `0:08`, `1:42`). */
export function formatDictationElapsed(seconds: number): string {
  const clamped = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(clamped / 60)}:${String(clamped % 60).padStart(2, "0")}`;
}

export type MobileDictationDockMetricsInput = {
  readonly posture: MobileDictationDockPosture;
  readonly emphasis: DictationDockTriggerEmphasis;
  readonly usesLargeControls?: boolean | undefined;
};

export type MobileDictationDockMetrics = {
  readonly triggerWidth: number;
  readonly triggerHeight: number;
  readonly triggerCornerRadius: number;
  readonly triggerIconSize: number;
  readonly gap: number;
  readonly morphedHeight: number;
  readonly morphedCornerRadius: number;
  readonly waveformBarHeight: number;
  readonly morphedActionSize: number;
  readonly orbSize: number;
  readonly isSpatialVision: boolean;
};

/**
 * Shared mobile & mobile-nitro dock geometry so shipping RN and Nitro UI stay at exact pt parity
 * across iPhone, iPad, iPhone Duo (folded / unfolded portrait & landscape), and Apple Vision Pro.
 */
export function resolveMobileDictationDockMetrics(
  input: MobileDictationDockMetricsInput,
): MobileDictationDockMetrics {
  if (input.posture === "vision") {
    return {
      triggerWidth: 72,
      triggerHeight: 72,
      triggerCornerRadius: 36,
      triggerIconSize: 28,
      gap: 12,
      morphedHeight: 68,
      morphedCornerRadius: 34,
      waveformBarHeight: 32,
      morphedActionSize: 56,
      orbSize: 64,
      isSpatialVision: true,
    };
  }

  const large =
    input.usesLargeControls === true ||
    input.posture === "pad" ||
    input.posture === "duo-unfolded-portrait";
  if (large) {
    return {
      triggerWidth: input.emphasis === "oversized-primary" ? 84 : 68,
      triggerHeight: 68,
      triggerCornerRadius: 34,
      triggerIconSize: 28,
      gap: 10,
      morphedHeight: 68,
      morphedCornerRadius: 34,
      waveformBarHeight: 32,
      morphedActionSize: 44,
      orbSize: 64,
      isSpatialVision: false,
    };
  }

  return {
    triggerWidth: input.emphasis === "oversized-primary" ? 76 : 56,
    triggerHeight: 56,
    triggerCornerRadius: 28,
    triggerIconSize: 24,
    gap: 8,
    morphedHeight: 56,
    morphedCornerRadius: 28,
    waveformBarHeight: 30,
    morphedActionSize: 40,
    orbSize: 56,
    isSpatialVision: false,
  };
}
