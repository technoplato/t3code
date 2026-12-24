export interface FloatingWorkingControlMetrics {
  readonly isVision: boolean;
  /** Height of the floating control row and circular buttons. */
  readonly buttonSize: number;
  /** Width of each Previous / Next step button. */
  readonly stepButtonWidth: number;
  /** Horizontal gap between Previous and Next step buttons (1px divider on phone/tablet, wide eye-target gap on Vision Pro). */
  readonly stepPairGap: number;
  /** Horizontal gap between the step group and the Back-to-Playhead (scroll-to-end) button. */
  readonly navGroupGap: number;
  /** Horizontal gap between the status capsule and the navigation controls. */
  readonly rowGap: number;
  /** Vertical gap between the floating control row and the composer container below it. */
  readonly bottomGap: number;
  /** Offset used when positioned as an absolute overlay above the composer (e.g. Android questionInFlow). */
  readonly overlayOffset: number;
  /** Total list bottom coverage reserved for the floating controls above the composer. */
  readonly coverage: number;
  /** Width of the Previous + Next step cluster including its trailing separation from Scroll-to-End. */
  readonly messageStepsWidth: number;
  /** Optical SF Symbol size for navigation icons. */
  readonly navIconSize: number;
}

const COMPACT_CONTROL_HEIGHT = 38.5;
const COMPACT_CONTROL_GAP = 8;
const COMPACT_COMPOSER_CAPSULE_INSET = 6;
const COMPACT_STEP_BUTTON_WIDTH = 40;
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
      messageStepsWidth: VISION_NAV_BUTTON_SIZE * 2 + VISION_STEP_PAIR_GAP + VISION_NAV_GROUP_GAP,
      navIconSize: 20,
    };
  }

  return {
    isVision: false,
    buttonSize: 44,
    stepButtonWidth: COMPACT_STEP_BUTTON_WIDTH,
    stepPairGap: 1,
    navGroupGap: 16,
    rowGap: 14,
    bottomGap: COMPACT_CONTROL_GAP - COMPACT_COMPOSER_CAPSULE_INSET,
    overlayOffset: COMPACT_OVERLAY_OFFSET,
    coverage: COMPACT_OVERLAY_OFFSET + COMPACT_CONTROL_GAP,
    messageStepsWidth: COMPACT_STEP_BUTTON_WIDTH * 2 + 16,
    navIconSize: 16,
  };
}

export function resolveFloatingWorkingControlHorizontalLayout(input: {
  readonly metrics: FloatingWorkingControlMetrics;
  readonly showScrollToEnd: boolean;
  readonly hasStepButtons: boolean;
}) {
  const stepsWidth = input.hasStepButtons ? input.metrics.messageStepsWidth : 0;
  const scrollSlotWidth = input.metrics.isVision
    ? input.metrics.buttonSize
    : COMPACT_CONTROL_HEIGHT;
  const reservedWidth = input.showScrollToEnd ? scrollSlotWidth + 32 + stepsWidth : 16;
  const controlSeparation = (input.metrics.rowGap + scrollSlotWidth + stepsWidth) / 2;
  return {
    stepsWidth,
    reservedWidth,
    controlSeparation,
  };
}
