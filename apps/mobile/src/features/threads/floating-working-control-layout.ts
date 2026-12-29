export interface FloatingWorkingControlMetrics {
  readonly isVision: boolean;
  /** Height of the floating control row and circular buttons. */
  readonly buttonSize: number;
  /** Width of each Previous / Next step button. */
  readonly stepButtonWidth: number;
  /** Horizontal gap between Previous and Next step buttons (1px divider on phone/tablet, wide eye-target gap on Vision Pro). */
  readonly stepPairGap: number;
  /** Horizontal gap between adjacent navigation controls (`[ 🔖 ]`, `[ ∧ | ∨ ]`, `[ ↓̲ / ↩ ]`). */
  readonly navGroupGap: number;
  /** Horizontal gap between the status capsule and the navigation controls. */
  readonly rowGap: number;
  /** Vertical gap between the floating control row and the composer container below it. */
  readonly bottomGap: number;
  /** Offset used when positioned as an absolute overlay above the composer (e.g. Android questionInFlow). */
  readonly overlayOffset: number;
  /** Total list bottom coverage reserved for the floating controls above the composer. */
  readonly coverage: number;
  /** Standalone width of the `[ ∧ | ∨ ]` step pill without outer gaps. */
  readonly stepGroupWidth: number;
  /** Width of the Previous + Next step cluster including one trailing `navGroupGap`. */
  readonly messageStepsWidth: number;
  /** Optical SF Symbol size for navigation icons. */
  readonly navIconSize: number;
}

const COMPACT_CONTROL_HEIGHT = 38.5;
const COMPACT_CONTROL_GAP = 8;
const COMPACT_COMPOSER_CAPSULE_INSET = 6;
const COMPACT_STEP_BUTTON_WIDTH = 44;
const COMPACT_STEP_PAIR_GAP = 1;
const COMPACT_NAV_GROUP_GAP = 8;
const COMPACT_ROW_GAP = 12;
const COMPACT_OVERLAY_OFFSET =
  COMPACT_CONTROL_HEIGHT + COMPACT_CONTROL_GAP - COMPACT_COMPOSER_CAPSULE_INSET;

// Apple Vision Pro Eyes & Buttons HIG: 56pt circular targets separated by >=16pt gaps keep
// button centers >=72pt apart (exceeding the 60pt minimum) and float 12pt clear of the composer.
const VISION_NAV_BUTTON_SIZE = 56;
const VISION_STEP_PAIR_GAP = 16;
const VISION_NAV_GROUP_GAP = 20;
const VISION_ROW_GAP = 20;
const VISION_BOTTOM_GAP = 12;

export function resolveFloatingWorkingControlMetrics(
  isVision: boolean,
): FloatingWorkingControlMetrics {
  if (isVision) {
    const overlayOffset = VISION_NAV_BUTTON_SIZE + VISION_BOTTOM_GAP;
    const stepGroupWidth = VISION_NAV_BUTTON_SIZE * 2 + VISION_STEP_PAIR_GAP;
    return {
      isVision: true,
      buttonSize: VISION_NAV_BUTTON_SIZE,
      stepButtonWidth: VISION_NAV_BUTTON_SIZE,
      stepPairGap: VISION_STEP_PAIR_GAP,
      navGroupGap: VISION_NAV_GROUP_GAP,
      rowGap: VISION_ROW_GAP,
      bottomGap: VISION_BOTTOM_GAP,
      overlayOffset,
      coverage: overlayOffset + VISION_BOTTOM_GAP,
      stepGroupWidth,
      messageStepsWidth: stepGroupWidth + VISION_NAV_GROUP_GAP,
      navIconSize: 20,
    };
  }

  const stepGroupWidth = COMPACT_STEP_BUTTON_WIDTH * 2 + COMPACT_STEP_PAIR_GAP;
  return {
    isVision: false,
    buttonSize: 44,
    stepButtonWidth: COMPACT_STEP_BUTTON_WIDTH,
    stepPairGap: COMPACT_STEP_PAIR_GAP,
    navGroupGap: COMPACT_NAV_GROUP_GAP,
    rowGap: COMPACT_ROW_GAP,
    bottomGap: COMPACT_CONTROL_GAP - COMPACT_COMPOSER_CAPSULE_INSET,
    overlayOffset: COMPACT_OVERLAY_OFFSET,
    coverage: COMPACT_OVERLAY_OFFSET + COMPACT_CONTROL_GAP,
    stepGroupWidth,
    messageStepsWidth: stepGroupWidth + COMPACT_NAV_GROUP_GAP,
    navIconSize: 16,
  };
}

export function resolveFloatingWorkingControlHorizontalLayout(input: {
  readonly metrics: FloatingWorkingControlMetrics;
  readonly showLastRead?: boolean;
  readonly showStepButtons?: boolean;
  readonly showTrailingButton?: boolean;
  /** Backwards-compatible alias for `showTrailingButton`. */
  readonly showScrollToEnd?: boolean;
  /** Backwards-compatible alias when `showStepButtons` is omitted. */
  readonly hasStepButtons?: boolean;
}) {
  const showLastRead = input.showLastRead === true;
  const showTrailing = input.showTrailingButton ?? input.showScrollToEnd ?? false;
  const showSteps = input.showStepButtons ?? (showTrailing && input.hasStepButtons === true);

  const groupWidths: number[] = [];
  if (showLastRead) {
    groupWidths.push(input.metrics.buttonSize);
  }
  if (showSteps) {
    groupWidths.push(input.metrics.stepGroupWidth);
  }
  if (showTrailing) {
    groupWidths.push(input.metrics.buttonSize);
  }

  const navClusterWidth =
    groupWidths.reduce((sum, width) => sum + width, 0) +
    Math.max(0, groupWidths.length - 1) * input.metrics.navGroupGap;
  const stepsWidth = showSteps
    ? showTrailing
      ? input.metrics.messageStepsWidth
      : input.metrics.stepGroupWidth
    : 0;
  const reservedWidth = navClusterWidth > 0 ? navClusterWidth + input.metrics.rowGap + 32 : 16;
  const controlSeparation = navClusterWidth > 0 ? (input.metrics.rowGap + navClusterWidth) / 2 : 0;

  return {
    navClusterWidth,
    stepsWidth,
    reservedWidth,
    controlSeparation,
  };
}
