export const MOBILE_REQUEST_DOCK_TUCK_TRAVERSAL_THRESHOLD = 520;
export const MOBILE_REQUEST_CARD_MIN_HEIGHT = 140;
export const MOBILE_REQUEST_CARD_HARD_FLOOR = 80;
export const MOBILE_REQUEST_CARD_DEFAULT_MAX_HEIGHT = 560;
export const MOBILE_REQUEST_DOCK_HEADER_HEIGHT = 48;
export const MOBILE_REQUEST_DOCK_TRAY_CHROME = 20;
export const MOBILE_REQUEST_DOCK_CHAT_CONTEXT_HEIGHT = 120;
export const MOBILE_QUESTION_TEXT_MIN_HEIGHT = 80;
export const MOBILE_QUESTION_NEXT_PEEK = 40;
export const MOBILE_QUESTION_CARD_SPACING = 60;

export interface MobileRequestDockPresentationInput {
  /** Thread has an active pending approval card docked above the composer. */
  readonly hasPendingApproval: boolean;
  /** Thread has an active pending user input (question) request. */
  readonly hasPendingUserInput: boolean;
  /** Pending user input request is collapsed to its compact floating chip. */
  readonly isPendingUserInputCollapsed: boolean;
  /** Captain request dock (question, secret, approval, link, action) has an active request. */
  readonly hasCaptainRequest: boolean;
  /** Captain request dock is folded down to its single-row header bar. */
  readonly isCaptainRequestFolded: boolean;
  /** Child/subagent thread approval cards are docked above the composer. */
  readonly hasChildApprovals: boolean;
  /** Composer is currently expanded to full-screen editing mode. */
  readonly isComposerFullscreen: boolean;
  /** Total screen or pane height in logical pt/dp (0 if unmeasured). */
  readonly viewportHeight: number;
  /** Top navigation bar + top safe-area overlap in logical pt/dp. */
  readonly topInset: number;
  /** Active keyboard overlap height in logical pt/dp (0 when closed). */
  readonly keyboardHeight: number;
}

export interface MobileRequestDockPresentation {
  /**
   * True whenever any pending request surface is docked above the composer (expanded or folded
   * captain request, child approvals, thread approval, or expanded pending user input).
   * Renders a solid opaque screen-surface tray with a top hairline down to the bottom edge so
   * scrolled chat text never bleeds behind the header, card, inter-card gap, or composer dock.
   */
  readonly showOpaqueTrayBackdrop: boolean;
  /** True when an expanded multi-line request card is open inside the docked tray. */
  readonly hasExpandedRequestCard: boolean;
  /**
   * True when non-urgent floating traversal / status pills (`N/N | ^ | v | ↓`) should tuck while
   * an expanded request card is open on a tight vertical viewport (keyboard open or short/landscape
   * screen) so they never crowd the navigation header or crush the card below a usable height.
   */
  readonly tuckTraversalControls: boolean;
}

export function resolveMobileRequestDockPresentation(
  input: MobileRequestDockPresentationInput,
): MobileRequestDockPresentation {
  if (input.isComposerFullscreen) {
    return {
      showOpaqueTrayBackdrop: false,
      hasExpandedRequestCard: false,
      tuckTraversalControls: false,
    };
  }
  const hasExpandedUserInput = input.hasPendingUserInput && !input.isPendingUserInputCollapsed;
  const hasExpandedCaptainRequest = input.hasCaptainRequest && !input.isCaptainRequestFolded;
  const hasExpandedRequestCard =
    input.hasPendingApproval ||
    hasExpandedUserInput ||
    hasExpandedCaptainRequest ||
    input.hasChildApprovals;
  // Even a folded captain request bar sits above the composer inside the opaque docked tray so
  // scrolled chat text never collides behind its header row or bleeds under the composer.
  const showOpaqueTrayBackdrop = hasExpandedRequestCard || input.hasCaptainRequest;

  const keyboard = Math.max(0, Number.isFinite(input.keyboardHeight) ? input.keyboardHeight : 0);
  const viewport = Math.max(0, Number.isFinite(input.viewportHeight) ? input.viewportHeight : 0);
  const top = Math.max(0, Number.isFinite(input.topInset) ? input.topInset : 0);
  const usableHeight = Math.max(0, viewport - top - keyboard);

  const tuckTraversalControls =
    hasExpandedRequestCard &&
    (keyboard > 0 || (viewport > 0 && usableHeight < MOBILE_REQUEST_DOCK_TUCK_TRAVERSAL_THRESHOLD));

  return {
    showOpaqueTrayBackdrop,
    hasExpandedRequestCard,
    tuckTraversalControls,
  };
}

export interface MobileDockedRequestCardMaxHeightInput {
  /** Total screen or pane height in logical pt/dp. */
  readonly viewportHeight: number;
  /** Top navigation bar + top safe-area overlap in logical pt/dp. */
  readonly topInset: number;
  /** Active keyboard overlap height in logical pt/dp (0 when closed). */
  readonly keyboardHeight: number;
  /**
   * Height occupied below the request card's scroll container (e.g. composer + bottom safe area
   * when docked above the composer, or just the bottom safe area when replacing the composer).
   */
  readonly belowCardHeight: number;
  /**
   * Height occupied above the card's scroll container inside the docked stack (e.g. visible
   * traversal bar + tray padding + pinned card header bar).
   */
  readonly aboveCardChromeHeight: number;
  /**
   * Readable chat feed strip kept visible above the docked tray while the keyboard is closed.
   * Automatically drops to 0 when the keyboard is open or when the viewport cannot spare it.
   */
  readonly minChatContextHeight?: number;
  /** Maximum card height cap on tall tablets/screens (defaults to 560pt). */
  readonly absoluteMaxHeight?: number;
  /** Preferred minimum usable height when the viewport allows (defaults to 140pt). */
  readonly minCardHeight?: number;
}

/**
 * Computes the maximum internal scroll height for a docked mobile request card (secret, question,
 * approval, link, handoff) so tall cards scroll cleanly inside viewport + keyboard bounds without
 * colliding with the navigation bar or clipping Submit/Save buttons.
 */
export function deriveMobileDockedRequestCardMaxHeight(
  input: MobileDockedRequestCardMaxHeightInput,
): number {
  "worklet";
  const viewport = Math.max(0, input.viewportHeight);
  const top = Math.max(0, input.topInset);
  const keyboard = Math.max(0, input.keyboardHeight);
  const below = Math.max(0, input.belowCardHeight);
  const above = Math.max(0, input.aboveCardChromeHeight);
  const absMax = Math.max(
    MOBILE_REQUEST_CARD_HARD_FLOOR,
    input.absoluteMaxHeight ?? MOBILE_REQUEST_CARD_DEFAULT_MAX_HEIGHT,
  );
  const minHeight = Math.max(
    MOBILE_REQUEST_CARD_HARD_FLOOR,
    input.minCardHeight ?? MOBILE_REQUEST_CARD_MIN_HEIGHT,
  );
  const chatReserve =
    keyboard > 0
      ? 0
      : Math.max(0, input.minChatContextHeight ?? MOBILE_REQUEST_DOCK_CHAT_CONTEXT_HEIGHT);

  const hardCeiling = Math.max(
    MOBILE_REQUEST_CARD_HARD_FLOOR,
    Math.floor(viewport - top - keyboard - below - above),
  );
  const withChatContext = Math.floor(hardCeiling - chatReserve);
  const preferred = Math.max(minHeight, withChatContext);
  return Math.min(absMax, hardCeiling, preferred);
}

export interface MobileDockedQuestionTextMaxHeightInput {
  readonly cardMaxHeight: number;
  readonly footerHeight: number;
  readonly answersHeight: number;
  readonly hasNext: boolean;
  readonly cardSpacing?: number;
}

/** A long question scrolls in the room its answers and footer leave so submit controls stay visible. */
export function deriveMobileDockedQuestionTextMaxHeight(
  input: MobileDockedQuestionTextMaxHeightInput,
): number {
  "worklet";
  const spacing = input.cardSpacing ?? MOBILE_QUESTION_CARD_SPACING;
  return Math.max(
    MOBILE_QUESTION_TEXT_MIN_HEIGHT,
    input.cardMaxHeight -
      Math.max(0, input.footerHeight) -
      Math.max(0, input.answersHeight) -
      spacing -
      (input.hasNext ? MOBILE_QUESTION_NEXT_PEEK : 0),
  );
}

export interface MobileDockedBottomInsetInput {
  readonly questionInFlow: boolean;
  /** Measured height of the bottom overlay (includes docked floating controls when inside tray). */
  readonly overlayHeight: number;
  /** Minimum resting gap between the last feed item and the docked tray / composer. */
  readonly feedEndGap: number;
  /** Height reserved for floating controls above the overlay when they render outside the tray. */
  readonly floatingControlCoverage: number;
  /** True when floating controls render inside the measured opaque docked tray overlay. */
  readonly floatingControlsInsideTray: boolean;
  /** Extra upward coverage from an overlaid expanded user-input card (iOS only). */
  readonly userInputOverlayCoverage: number;
}

/**
 * Computes the thread feed's bottom content inset so the newest message always scrolls cleanly
 * above the full docked tray without double-counting controls already inside the measured tray.
 */
export function resolveMobileDockedBottomInset(input: MobileDockedBottomInsetInput): number {
  "worklet";
  if (input.questionInFlow) return 0;
  const overlay = Math.max(0, input.overlayHeight);
  const gap = Math.max(0, input.feedEndGap);
  const extraFloating = input.floatingControlsInsideTray
    ? gap
    : Math.max(gap, Math.max(0, input.floatingControlCoverage));
  const extraUserInput = Math.max(0, input.userInputOverlayCoverage);
  return overlay + extraFloating + extraUserInput;
}

export interface MobileFocusedFieldScrollOffsetInput {
  /** Top y coordinate of the focused field (or question block) inside its ScrollView content. */
  readonly fieldTop: number;
  /** Height of the focused field (or question block) inside its ScrollView content. */
  readonly fieldHeight: number;
  /** Current visible height of the ScrollView viewport. */
  readonly viewportHeight: number;
  /**
   * Extra clearance below the field so a primary Save/Submit button directly underneath stays
   * reachable when not pinned outside the ScrollView. Defaults to 56pt.
   */
  readonly trailingActionHeight?: number;
  /** Breathing room preserved above the focused field when clamping to the top edge. Defaults to 8pt. */
  readonly topPadding?: number;
}

function finiteNonNegative(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

/**
 * Computes the ScrollView vertical offset that brings a focused input inside a docked request card
 * cleanly into view as the keyboard shrinks the card, keeping a trailing Save/Submit button
 * reachable without ever scrolling the top of the focused input above the visible viewport.
 */
export function deriveMobileFocusedFieldScrollOffset(
  input: MobileFocusedFieldScrollOffsetInput,
): number {
  const viewportHeight = finiteNonNegative(input.viewportHeight);
  const fieldTop = finiteNonNegative(input.fieldTop);
  const fieldHeight = finiteNonNegative(input.fieldHeight);
  if (viewportHeight <= 0 || fieldHeight <= 0) return 0;
  const trailing = finiteNonNegative(input.trailingActionHeight ?? 56);
  const topPadding = finiteNonNegative(input.topPadding ?? 8);
  const desiredY = Math.max(0, fieldTop + fieldHeight + trailing - viewportHeight);
  const maxTopClampedY = Math.max(0, fieldTop - topPadding);
  return Math.min(desiredY, maxTopClampedY);
}
