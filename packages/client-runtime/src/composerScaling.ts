export const DEFAULT_COMPOSER_INTERFACE_FONT_SIZE = 16;
export const DEFAULT_MOBILE_COMPOSER_FONT_SIZE = 16;
export const DEFAULT_MOBILE_COMPOSER_LINE_HEIGHT = 23;

/** Effective UI/text scale above which mobile tucks the composer into a floating trigger until needed. */
export const LARGE_TEXT_AUTO_HIDE_SCALE = 1.2;

const WEB_COMPOSER_MIN_CHROME_SCALE = 0.62;
const WEB_COMPOSER_MIN_RESTING_SCALE = 0.58;
const WEB_COMPOSER_RESTING_MULTIPLIER = 0.92;
const WEB_COMPOSER_SHORT_VIEWPORT_HEIGHT = 620;
const WEB_COMPOSER_MIN_VIEWPORT_HEIGHT = 320;
const WEB_COMPOSER_DAMPEN_EXPONENT = -0.62;

const MOBILE_COMPOSER_DAMPEN_START = 1.15;
const MOBILE_COMPOSER_DAMPEN_SLOPE = 0.45;
const MOBILE_COMPOSER_MAX_DAMPENED_SCALE = 1.55;
const MOBILE_SHORT_VIEWPORT_HEIGHT = 520;
const MOBILE_SHORT_VIEWPORT_MIN_SCALE = 1.1;

function positiveFiniteOr(value: number | null | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export interface WebComposerScaleInput {
  /** Electron `webFrame.getZoomFactor()` or browser zoom estimate (>= 1 when zoomed in). */
  readonly windowZoomFactor: number;
  /** Settings -> Appearance -> Interface font size in px (default 16). */
  readonly interfaceFontSize: number;
  /** Owner window CSS viewport height in px (0 if unavailable). */
  readonly viewportHeight: number;
  /** True when the desktop composer is in its compact resting state awaiting hover/focus/typing. */
  readonly resting: boolean;
}

export interface WebComposerScale {
  /** Scale multiplier applied to composer typography, padding, and control chrome. */
  readonly chromeScale: number;
  /** Effective combined UI zoom & typography scale (>= 1 when zoomed or enlarged). */
  readonly effectiveScale: number;
  /** True when zoom, large interface text, or a short viewport crowds the composer vertically. */
  readonly isLargeScale: boolean;
}

/**
 * Computes a sub-linear counter-scale for the web/desktop composer so zoomed windows or large
 * interface fonts keep the input box legible without letting it consume a quarter of the window.
 */
export function resolveWebComposerScale(input: WebComposerScaleInput): WebComposerScale {
  const zoom = Math.max(1, positiveFiniteOr(input.windowZoomFactor, 1));
  const fontScale = Math.max(
    1,
    positiveFiniteOr(input.interfaceFontSize, DEFAULT_COMPOSER_INTERFACE_FONT_SIZE) /
      DEFAULT_COMPOSER_INTERFACE_FONT_SIZE,
  );
  const effectiveScale = zoom * fontScale;
  const viewportHeight =
    typeof input.viewportHeight === "number" && Number.isFinite(input.viewportHeight)
      ? input.viewportHeight
      : 0;
  const heightPressure =
    viewportHeight > 0 && viewportHeight < WEB_COMPOSER_SHORT_VIEWPORT_HEIGHT
      ? WEB_COMPOSER_SHORT_VIEWPORT_HEIGHT /
        Math.max(WEB_COMPOSER_MIN_VIEWPORT_HEIGHT, viewportHeight)
      : 1;
  const pressure = Math.max(effectiveScale, heightPressure);
  const expandedScale = clamp(
    Math.pow(pressure, WEB_COMPOSER_DAMPEN_EXPONENT),
    WEB_COMPOSER_MIN_CHROME_SCALE,
    1,
  );
  const chromeScale = input.resting
    ? clamp(
        expandedScale * WEB_COMPOSER_RESTING_MULTIPLIER,
        WEB_COMPOSER_MIN_RESTING_SCALE,
        WEB_COMPOSER_RESTING_MULTIPLIER,
      )
    : expandedScale;

  return {
    chromeScale: round3(chromeScale),
    effectiveScale: round3(effectiveScale),
    isLargeScale: pressure >= LARGE_TEXT_AUTO_HIDE_SCALE,
  };
}

export interface DesktopComposerRestingInput {
  readonly isCoarsePointer: boolean;
  readonly isDraftHeroState: boolean;
  readonly isHovered: boolean;
  readonly hasActiveUserFocus: boolean;
  readonly hasContent: boolean;
  readonly hasOpenSurface: boolean;
  readonly isFullscreen?: boolean;
}

/**
 * Desktop composers settle into a smaller resting footprint when idle so messages get more room,
 * then animate smoothly up on mouse over, active typing, or open composer interactions.
 */
export function resolveDesktopComposerResting(input: DesktopComposerRestingInput): boolean {
  return (
    !input.isFullscreen &&
    !input.isCoarsePointer &&
    !input.isDraftHeroState &&
    !input.isHovered &&
    !input.hasActiveUserFocus &&
    !input.hasContent &&
    !input.hasOpenSurface
  );
}

export interface MobileComposerTypographyInput {
  readonly baseFontSize: number;
  readonly fontScale: number;
  readonly os: string;
  readonly defaultFontSize?: number;
  readonly defaultLineHeight?: number;
}

export interface MobileComposerTypography {
  /** Combined in-app and system Dynamic Type scale: `(baseFontSize / 16) * fontScale`. */
  readonly effectiveTextScale: number;
  /** True when text is scaled large enough that the composer should hide until needed. */
  readonly isLargeTextScale: boolean;
  /** Dampened font size to hand to the platform's native editor. */
  readonly fontSize: number;
  /** Integer-ceiled dampened line height to hand to the platform's native editor. */
  readonly lineHeight: number;
  /** Visual line height in logical pt/dp after platform scaling, for layout calculations. */
  readonly visualLineHeight: number;
  /** Maximum lines visible before the composer scrolls internally. */
  readonly maxLines: number;
}

/**
 * Dampens composer typography above 1.15x so large in-app or Dynamic Type text stays readable
 * without turning the input pill into a half-screen wall, and compensates for Android's `sp` scaling.
 */
export function resolveMobileComposerTypography(
  input: MobileComposerTypographyInput,
): MobileComposerTypography {
  const defaultFontSize = positiveFiniteOr(
    input.defaultFontSize,
    DEFAULT_MOBILE_COMPOSER_FONT_SIZE,
  );
  const defaultLineHeight = positiveFiniteOr(
    input.defaultLineHeight,
    DEFAULT_MOBILE_COMPOSER_LINE_HEIGHT,
  );
  const baseFontSize = positiveFiniteOr(input.baseFontSize, defaultFontSize);
  const sysScale = positiveFiniteOr(input.fontScale, 1);
  const appScale = baseFontSize / defaultFontSize;
  const effectiveTextScale = appScale * sysScale;
  const dampenedScale =
    effectiveTextScale <= MOBILE_COMPOSER_DAMPEN_START
      ? effectiveTextScale
      : Math.min(
          MOBILE_COMPOSER_MAX_DAMPENED_SCALE,
          MOBILE_COMPOSER_DAMPEN_START +
            (effectiveTextScale - MOBILE_COMPOSER_DAMPEN_START) * MOBILE_COMPOSER_DAMPEN_SLOPE,
        );

  const visualFontSize = Math.max(8, Math.round(defaultFontSize * dampenedScale * 10) / 10);
  const visualLineHeight = Math.max(10, Math.ceil(defaultLineHeight * dampenedScale));

  const isAndroid = input.os === "android";
  const fontSize =
    isAndroid && sysScale > 1
      ? Math.max(8, Math.round((visualFontSize / sysScale) * 10) / 10)
      : visualFontSize;
  const lineHeight =
    isAndroid && sysScale > 1
      ? Math.max(10, Math.ceil(visualLineHeight / sysScale))
      : visualLineHeight;

  const maxLines = effectiveTextScale >= 1.8 ? 2 : effectiveTextScale >= 1.25 ? 3 : 4;

  return {
    effectiveTextScale: round3(effectiveTextScale),
    isLargeTextScale: effectiveTextScale >= LARGE_TEXT_AUTO_HIDE_SCALE,
    fontSize,
    lineHeight,
    visualLineHeight,
    maxLines,
  };
}

export interface MobileComposerAutoHideInput {
  readonly effectiveTextScale: number;
  readonly viewportHeight?: number;
  readonly summoned: boolean;
  readonly focused: boolean;
  readonly hasDraftContent: boolean;
  readonly dictationActive: boolean;
  readonly hasActivePromptOrNotice: boolean;
  readonly isEmptyOrDraftThread: boolean;
  readonly isFullscreen?: boolean;
}

/**
 * When mobile text is scaled large, hides the full composer bar into a compact floating trigger
 * while the user is reading, and keeps it open whenever it is summoned or actively needed.
 */
export function shouldHideMobileComposerUntilNeeded(input: MobileComposerAutoHideInput): boolean {
  if (input.isFullscreen) return false;
  const scale = positiveFiniteOr(input.effectiveTextScale, 1);
  const viewportHeight =
    typeof input.viewportHeight === "number" && Number.isFinite(input.viewportHeight)
      ? input.viewportHeight
      : 0;
  const isLargeScale =
    scale >= LARGE_TEXT_AUTO_HIDE_SCALE ||
    (viewportHeight > 0 &&
      viewportHeight <= MOBILE_SHORT_VIEWPORT_HEIGHT &&
      scale >= MOBILE_SHORT_VIEWPORT_MIN_SCALE);
  if (!isLargeScale) return false;
  return (
    !input.summoned &&
    !input.focused &&
    !input.hasDraftContent &&
    !input.dictationActive &&
    !input.hasActivePromptOrNotice &&
    !input.isEmptyOrDraftThread
  );
}

export interface MobileFullscreenComposerHeightInput {
  /** Total height of the chat viewport in logical pt/dp. */
  readonly viewportHeight: number;
  /** Top navigation bar + safe area clearance above the expanded composer. */
  readonly topInset: number;
  /** Active keyboard height overlapping the bottom of the viewport (0 when closed). */
  readonly keyboardHeight: number;
  /** Bottom safe-area / gutter clearance below the composer. */
  readonly bottomInset: number;
  /** Internal chrome height (toolbar, attachments, padding, borders) subtracted from the card. */
  readonly chromeHeight?: number;
  /**
   * Floor height used when viewport metrics are not yet measured (`viewportHeight <= 0`).
   * When `viewportHeight > 0`, the returned height never exceeds the available gap between
   * `topInset`, `keyboardHeight`, `bottomInset`, and `chromeHeight` unless `enforceMinHeight` is set.
   */
  readonly minHeight: number;
  /** Set true only when callers intentionally want `minHeight` to override a tight viewport ceiling. */
  readonly enforceMinHeight?: boolean;
}

/**
 * Computes the available vertical height (in logical pt/dp) for an in-place full-screen mobile
 * composer or its editor region between the top navigation bar and the keyboard/bottom edge.
 * Strictly respects the measured viewport ceiling so short/landscape viewports never overflow
 * above the header or bury the Send toolbar behind the keyboard.
 */
export function resolveMobileFullscreenComposerHeight(
  input: MobileFullscreenComposerHeightInput,
): number {
  const viewport = positiveFiniteOr(input.viewportHeight, 0);
  const minHeight = Math.max(0, Math.floor(positiveFiniteOr(input.minHeight, 0)));
  if (viewport <= 0) return minHeight;
  const top = Math.max(0, Number.isFinite(input.topInset) ? input.topInset : 0);
  const keyboard = Math.max(0, Number.isFinite(input.keyboardHeight) ? input.keyboardHeight : 0);
  const bottom = Math.max(0, Number.isFinite(input.bottomInset) ? input.bottomInset : 0);
  const chrome = Math.max(
    0,
    Number.isFinite(input.chromeHeight ?? 0) ? (input.chromeHeight ?? 0) : 0,
  );
  const available = Math.max(0, Math.floor(viewport - top - keyboard - bottom - chrome));
  return input.enforceMinHeight ? Math.max(minHeight, available) : available;
}

const MOBILE_INLINE_FULLSCREEN_TOGGLE_WIDTH = 44;
// Minimum inline typing slot kept when the single-row pill also carries the fullscreen expand icon.
const MOBILE_INLINE_MIN_EDITOR_WIDTH_FOR_FULLSCREEN = 160;
// Below this inline width, expand above the toolbar rather than squeezing typing into a tiny sliver.
const MOBILE_INLINE_MIN_COMFORTABLE_EDITOR_WIDTH = 72;
const MOBILE_INLINE_MAX_EDITOR_SHARE = 0.4;

export interface MobileCollapsedComposerInlineLayoutInput {
  /** Available width of the composer pill itself (after outer margins and external dictation dock). */
  readonly availableComposerWidth: number;
  /**
   * Available pill width under the widest (empty-draft) external dictation trigger, when present.
   * Basing `forceExpandedForInlineOverflow` on this stable width prevents an empty-expanded
   * composer from collapsing on the 1st typed character when the dictation trigger shrinks by 20pt.
   */
  readonly emptyDraftAvailableComposerWidth?: number;
  readonly usesLargeControls: boolean;
  readonly isSpatialVision?: boolean;
  readonly hasTandemListen: boolean;
  readonly hasCompactControl: boolean;
  readonly hasProviderBadge: boolean;
  readonly hasCompactAttachments: boolean;
  readonly canShowFullscreenToggle: boolean;
}

export interface MobileCollapsedComposerInlineLayout {
  /** Whether the single-row collapsed pill has room for an inline fullscreen expand button without cramping. */
  readonly showInlineFullscreenToggle: boolean;
  /**
   * Minimum width reserved for the inline text slot (`0` when attachments/compaction own the row
   * or before layout). Never exceeds the remaining space after fixed controls, so trailing icons
   * and chevrons cannot be crushed or clipped.
   */
  readonly editorMinWidth: number;
  /** Remaining inline width left for the editor slot after fixed controls. */
  readonly remainingInlineWidth: number;
  /**
   * True when the single-row chrome (e.g. narrow phone + dictation + Tandem Listen + account badge
   * + compact-before-send) leaves less than a comfortable typing slot, so the composer should
   * expand above its toolbar instead of overflowing or cramping.
   */
  readonly forceExpandedForInlineOverflow: boolean;
}

/**
 * Shared single-row collapsed mobile composer horizontal budget for `apps/mobile` and
 * `apps/mobile-nitro`. Prevents trailing controls (model chevron, Tandem Listen, send) from
 * overflowing or colliding on narrow phones when draft state shrinks the external dictation trigger.
 */
export function resolveMobileCollapsedComposerInlineLayout(
  input: MobileCollapsedComposerInlineLayoutInput,
): MobileCollapsedComposerInlineLayout {
  const availableWidth =
    typeof input.availableComposerWidth === "number" &&
    Number.isFinite(input.availableComposerWidth) &&
    input.availableComposerWidth > 0
      ? input.availableComposerWidth
      : 0;
  const isVision = input.isSpatialVision === true;
  const attachWidth = isVision ? 52 : 44;
  const actionWidth = isVision ? 52 : input.usesLargeControls ? 62 : 44;
  const modelWidth = (input.usesLargeControls ? 58 : 50) + (input.hasProviderBadge ? 18 : 0);
  const tandemListenWidth = input.hasTandemListen ? (isVision ? 52 : 44) : 0;
  const compactControlWidth = input.hasCompactControl ? (input.usesLargeControls ? 90 : 80) : 0;
  const rowChromePadding = input.usesLargeControls ? 18 : 4;
  const baseChromeWidth =
    attachWidth +
    actionWidth +
    modelWidth +
    tandemListenWidth +
    compactControlWidth +
    rowChromePadding;

  const showInlineFullscreenToggle =
    input.canShowFullscreenToggle &&
    !input.hasCompactAttachments &&
    availableWidth >=
      baseChromeWidth +
        MOBILE_INLINE_FULLSCREEN_TOGGLE_WIDTH +
        MOBILE_INLINE_MIN_EDITOR_WIDTH_FOR_FULLSCREEN;

  const totalChromeWidth =
    baseChromeWidth + (showInlineFullscreenToggle ? MOBILE_INLINE_FULLSCREEN_TOGGLE_WIDTH : 0);
  const remainingInlineWidth = Math.max(0, Math.floor(availableWidth - totalChromeWidth));
  const emptyDraftWidth =
    typeof input.emptyDraftAvailableComposerWidth === "number" &&
    Number.isFinite(input.emptyDraftAvailableComposerWidth) &&
    input.emptyDraftAvailableComposerWidth > 0
      ? Math.min(availableWidth, input.emptyDraftAvailableComposerWidth)
      : availableWidth;
  const overflowRemainingInlineWidth = Math.max(0, Math.floor(emptyDraftWidth - baseChromeWidth));
  const forceExpandedForInlineOverflow =
    emptyDraftWidth > 0 &&
    overflowRemainingInlineWidth < MOBILE_INLINE_MIN_COMFORTABLE_EDITOR_WIDTH;
  const editorMinWidth =
    availableWidth <= 0 || input.hasCompactAttachments || input.hasCompactControl
      ? 0
      : Math.min(Math.floor(availableWidth * MOBILE_INLINE_MAX_EDITOR_SHARE), remainingInlineWidth);

  return {
    showInlineFullscreenToggle,
    editorMinWidth,
    remainingInlineWidth,
    forceExpandedForInlineOverflow,
  };
}
