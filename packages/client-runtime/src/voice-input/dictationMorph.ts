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
  /** True when recording raw audio attachments instead of speech-to-text. */
  readonly rawAudio?: boolean | undefined;
  /** True when a Send tapped during recording is waiting for transcription to land. */
  readonly sendPending?: boolean | undefined;
  /** True when tapping one-tap Send from the morphed waveform is currently allowed. */
  readonly canSendAfterDictation?: boolean | undefined;
  /** True when the host supports skipping transcript post-processing. */
  readonly supportsSkipPostProcessing?: boolean | undefined;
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
  const isDownloadingModel = input.isDownloadingModel === true;
  const activePhase = resolveActivePhase(input.phase, isDownloadingModel);
  if (activePhase !== null) {
    const placement: DictationDockWaveformPlacement =
      input.hasDraftText ||
      input.isFullscreen === true ||
      (isDownloadingModel && activePhase === "preparing")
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
  const openSettingsPending =
    input.phase === "error" &&
    (input.errorAction === "settings" || (!input.isAvailable && input.errorCode !== "no-speech"));
  if (!input.isAvailable && !busyElsewhere && !openSettingsPending) {
    return { kind: "hidden" };
  }

  const retryPending =
    !openSettingsPending &&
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

/** Target fraction of the morphed dictation bar width allocated to the Send + Stop action group on phones. */
export const DICTATION_MORPH_ACTION_GROUP_WIDTH_SHARE = 0.5;
/** Outer height (pt/px) of the morphed active dictation bar on phones (~2x the 48pt composer pill). */
export const DICTATION_MORPH_PHONE_BAR_HEIGHT = 92;
/** Outer height (pt/px) of the morphed active dictation bar on iPad, Duo portrait, and wide web. */
export const DICTATION_MORPH_LARGE_BAR_HEIGHT = 96;
/** Outer height (pt) of the morphed active dictation bar on Apple Vision Pro. */
export const DICTATION_MORPH_VISION_BAR_HEIGHT = 100;
/** Maximum single Send/Stop tile width on wide phones (landscape) before capping. */
export const DICTATION_MORPH_PHONE_MAX_ACTION_BUTTON_WIDTH = 124;
/** Maximum single Send/Stop tile width on wide iPad / Vision Pro surfaces before capping. */
export const DICTATION_MORPH_LARGE_MAX_ACTION_BUTTON_WIDTH = 136;
/** Maximum combined Send + Stop action-group width (px) on wide web / desktop viewports. */
export const DICTATION_MORPH_WEB_MAX_ACTION_GROUP_WIDTH = 264;
/** Minimum touch-target side length (pt) for Cancel and narrow-window action fallback. */
export const DICTATION_MORPH_MIN_TOUCH_TARGET = 44;

const DICTATION_MORPH_PHONE_FALLBACK_ROW_WIDTH = 366;
const DICTATION_MORPH_LARGE_FALLBACK_ROW_WIDTH = 520;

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
  readonly morphedPadding: number;
  readonly morphedSectionGap: number;
  readonly morphedActionGap: number;
  readonly morphedCancelGap: number;
  readonly waveformBarHeight: number;
  /** Cancel touch-target diameter inside the morphed bar (always >= 44pt; 60pt on Vision Pro). */
  readonly morphedActionSize: number;
  readonly morphedCancelIconSize: number;
  readonly morphedSendIconSize: number;
  readonly morphedStopIconSize: number;
  readonly morphedMinActionButtonWidth: number;
  readonly morphedMaxActionButtonWidth: number;
  readonly morphedMinWaveformWidth: number;
  readonly orbSize: number;
  readonly isSpatialVision: boolean;
};

export type DictationMorphedLayout = {
  /** Outer height of the morphed dictation bar. */
  readonly barHeight: number;
  /** Outer continuous corner radius of the morphed dictation bar. */
  readonly barCornerRadius: number;
  /** Uniform perimeter padding keeping outer bar and inner Send/Stop corners concentric. */
  readonly barPadding: number;
  /** Gap between the left info group (Cancel + waveform/timer) and the right Send+Stop group. */
  readonly sectionGap: number;
  /** Gap between the Send and Stop touch targets. */
  readonly actionGap: number;
  /** Gap between the Cancel target and the waveform/timer column. */
  readonly cancelGap: number;
  /** Cancel touch-target width and height (>= 44pt everywhere; 60pt on Vision Pro). */
  readonly cancelSize: number;
  /** Cancel glyph size. */
  readonly cancelIconSize: number;
  /** Width of each primary right-side action tile (Send and Stop). */
  readonly actionButtonWidth: number;
  /** Height of each primary right-side action tile (`barHeight - barPadding * 2`). */
  readonly actionButtonHeight: number;
  /** Concentric continuous corner radius for Send and Stop (`barCornerRadius - barPadding`). */
  readonly actionCornerRadius: number;
  /** Combined width of the 2-button Send + Stop action group (`actionButtonWidth * 2 + actionGap`). */
  readonly actionGroupWidth: number;
  /** Width remaining for the left region (Cancel + gap + waveform/timer) inside the bar. */
  readonly leftRegionWidth: number;
  /** Width remaining specifically for the live waveform & timer column beside Cancel. */
  readonly waveformRegionWidth: number;
  /** Live waveform height inside the stacked waveform + timer column. */
  readonly waveformBarHeight: number;
  /** Send glyph size proportional to the oversized touch target. */
  readonly sendIconSize: number;
  /** Stop glyph size optically matched to the Send glyph. */
  readonly stopIconSize: number;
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
      morphedHeight: DICTATION_MORPH_VISION_BAR_HEIGHT,
      morphedCornerRadius: 32,
      morphedPadding: 10,
      morphedSectionGap: 12,
      morphedActionGap: 10,
      morphedCancelGap: 8,
      waveformBarHeight: 38,
      morphedActionSize: 60,
      morphedCancelIconSize: 22,
      morphedSendIconSize: 26,
      morphedStopIconSize: 24,
      morphedMinActionButtonWidth: 68,
      morphedMaxActionButtonWidth: DICTATION_MORPH_LARGE_MAX_ACTION_BUTTON_WIDTH,
      morphedMinWaveformWidth: 64,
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
      morphedHeight: DICTATION_MORPH_LARGE_BAR_HEIGHT,
      morphedCornerRadius: 30,
      morphedPadding: 8,
      morphedSectionGap: 10,
      morphedActionGap: 8,
      morphedCancelGap: 8,
      waveformBarHeight: 38,
      morphedActionSize: 48,
      morphedCancelIconSize: 20,
      morphedSendIconSize: 26,
      morphedStopIconSize: 24,
      morphedMinActionButtonWidth: 64,
      morphedMaxActionButtonWidth: DICTATION_MORPH_LARGE_MAX_ACTION_BUTTON_WIDTH,
      morphedMinWaveformWidth: 64,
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
    morphedHeight: DICTATION_MORPH_PHONE_BAR_HEIGHT,
    morphedCornerRadius: 28,
    morphedPadding: 8,
    morphedSectionGap: 8,
    morphedActionGap: 8,
    morphedCancelGap: 6,
    waveformBarHeight: 36,
    morphedActionSize: DICTATION_MORPH_MIN_TOUCH_TARGET,
    morphedCancelIconSize: 18,
    morphedSendIconSize: 24,
    morphedStopIconSize: 22,
    morphedMinActionButtonWidth: 56,
    morphedMaxActionButtonWidth: DICTATION_MORPH_PHONE_MAX_ACTION_BUTTON_WIDTH,
    morphedMinWaveformWidth: 60,
    orbSize: 56,
    isSpatialVision: false,
  };
}

/**
 * Resolves exact responsive Send/Stop/Cancel/waveform geometry for the active morphed dictation bar.
 * Allocates ~50% of the bar width to the Send + Stop action group on phones while capping button
 * width gracefully on landscape/iPad/Vision Pro and preserving zero-overlap room for Cancel + live
 * waveform + elapsed timer down to 320-375pt.
 */
export function resolveDictationMorphedLayout(
  metrics: MobileDictationDockMetrics,
  rowWidth: number,
): DictationMorphedLayout {
  const isLarge =
    metrics.isSpatialVision || metrics.morphedHeight >= DICTATION_MORPH_LARGE_BAR_HEIGHT;
  const fallbackRowWidth = isLarge
    ? DICTATION_MORPH_LARGE_FALLBACK_ROW_WIDTH
    : DICTATION_MORPH_PHONE_FALLBACK_ROW_WIDTH;
  const effectiveRowWidth = Number.isFinite(rowWidth) && rowWidth > 0 ? rowWidth : fallbackRowWidth;

  const barHeight = metrics.morphedHeight;
  const barCornerRadius = metrics.morphedCornerRadius;
  const barPadding = metrics.morphedPadding;
  const sectionGap = metrics.morphedSectionGap;
  const actionGap = metrics.morphedActionGap;
  const cancelGap = metrics.morphedCancelGap;
  const cancelSize = Math.max(DICTATION_MORPH_MIN_TOUCH_TARGET, metrics.morphedActionSize);

  const innerWidth = Math.max(0, effectiveRowWidth - barPadding * 2);
  const desiredGroupWidth = Math.round(
    effectiveRowWidth * DICTATION_MORPH_ACTION_GROUP_WIDTH_SHARE,
  );
  const maxGroupWidthFromCap = metrics.morphedMaxActionButtonWidth * 2 + actionGap;
  const hardMaxGroupWidth = Math.max(0, innerWidth - sectionGap - cancelSize);
  const preferredMaxGroupWidth = Math.max(
    metrics.morphedMinActionButtonWidth * 2 + actionGap,
    innerWidth - sectionGap - cancelSize - cancelGap - metrics.morphedMinWaveformWidth,
  );
  const maxGroupWidthForLeftBudget = Math.min(hardMaxGroupWidth, preferredMaxGroupWidth);
  const clampedGroupWidth = Math.min(
    desiredGroupWidth,
    maxGroupWidthFromCap,
    maxGroupWidthForLeftBudget,
  );
  const actionButtonWidth = Math.max(
    DICTATION_MORPH_MIN_TOUCH_TARGET,
    Math.floor((clampedGroupWidth - actionGap) / 2),
  );
  const actionGroupWidth = actionButtonWidth * 2 + actionGap;
  const actionButtonHeight = Math.max(DICTATION_MORPH_MIN_TOUCH_TARGET, barHeight - barPadding * 2);
  const actionCornerRadius = Math.max(12, barCornerRadius - barPadding);
  const leftRegionWidth = Math.max(0, innerWidth - sectionGap - actionGroupWidth);
  const waveformRegionWidth = Math.max(0, leftRegionWidth - cancelSize - cancelGap);

  return {
    barHeight,
    barCornerRadius,
    barPadding,
    sectionGap,
    actionGap,
    cancelGap,
    cancelSize,
    cancelIconSize: metrics.morphedCancelIconSize,
    actionButtonWidth,
    actionButtonHeight,
    actionCornerRadius,
    actionGroupWidth,
    leftRegionWidth,
    waveformRegionWidth,
    waveformBarHeight: metrics.waveformBarHeight,
    sendIconSize: metrics.morphedSendIconSize,
    stopIconSize: metrics.morphedStopIconSize,
  };
}
