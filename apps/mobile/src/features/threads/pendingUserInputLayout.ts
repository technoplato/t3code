import {
  deriveMobileDockedQuestionTextMaxHeight,
  deriveMobileDockedRequestCardMaxHeight,
  MOBILE_REQUEST_CARD_DEFAULT_MAX_HEIGHT,
} from "@t3tools/client-runtime/mobile-request-dock-layout";

const PENDING_USER_INPUT_MIN_HEIGHT = 160;
const PENDING_USER_INPUT_VERTICAL_GAP = 12;

export const ESTIMATED_KEYBOARD_HEIGHT = 336;

/** Card transitions and feed insets must share timing to avoid drift. */
export const USER_INPUT_TOGGLE_DURATION_MS = 220;

export function derivePendingUserInputMaxHeight(input: {
  readonly windowHeight: number;
  readonly keyboardHeight: number;
  readonly navigationHeaderHeight: number;
  readonly composerOverlapHeight: number;
}): number {
  "worklet";
  return deriveMobileDockedRequestCardMaxHeight({
    viewportHeight: input.windowHeight,
    topInset: input.navigationHeaderHeight,
    keyboardHeight: input.keyboardHeight,
    belowCardHeight: input.composerOverlapHeight,
    aboveCardChromeHeight: PENDING_USER_INPUT_VERTICAL_GAP,
    minChatContextHeight: 0,
    absoluteMaxHeight: MOBILE_REQUEST_CARD_DEFAULT_MAX_HEIGHT,
    minCardHeight: PENDING_USER_INPUT_MIN_HEIGHT,
  });
}

/** A long question scrolls in the room its answers leave, so they stay in view. */
export function deriveQuestionTextMaxHeight(input: {
  readonly cardMaxHeight: number;
  readonly footerHeight: number;
  readonly answersHeight: number;
  readonly hasNext: boolean;
}): number {
  "worklet";
  return deriveMobileDockedQuestionTextMaxHeight(input);
}
