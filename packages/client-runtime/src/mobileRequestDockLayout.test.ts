import { describe, expect, it } from "vite-plus/test";

import {
  deriveMobileDockedQuestionTextMaxHeight,
  deriveMobileDockedRequestCardMaxHeight,
  deriveMobileFocusedFieldScrollOffset,
  MOBILE_REQUEST_CARD_HARD_FLOOR,
  MOBILE_REQUEST_DOCK_CHAT_CONTEXT_HEIGHT,
  MOBILE_REQUEST_DOCK_HEADER_HEIGHT,
  MOBILE_REQUEST_DOCK_TRAY_CHROME,
  resolveMobileDockedBottomInset,
  resolveMobileRequestDockPresentation,
} from "./mobileRequestDockLayout.ts";

describe("resolveMobileRequestDockPresentation", () => {
  const baseInput = {
    hasPendingApproval: false,
    hasPendingUserInput: false,
    isPendingUserInputCollapsed: false,
    hasCaptainRequest: false,
    isCaptainRequestFolded: false,
    hasChildApprovals: false,
    isComposerFullscreen: false,
    viewportHeight: 852,
    topInset: 110,
    keyboardHeight: 0,
  };

  it("keeps resting chat transparent when no pending request is docked", () => {
    expect(resolveMobileRequestDockPresentation(baseInput)).toEqual({
      showOpaqueTrayBackdrop: false,
      hasExpandedRequestCard: false,
      tuckTraversalControls: false,
    });
  });

  it("activates the opaque docked tray and keeps traversal visible on portrait phone with keyboard closed", () => {
    expect(
      resolveMobileRequestDockPresentation({
        ...baseInput,
        hasCaptainRequest: true,
        isCaptainRequestFolded: false,
      }),
    ).toEqual({
      showOpaqueTrayBackdrop: true,
      hasExpandedRequestCard: true,
      tuckTraversalControls: false,
    });
  });

  it("keeps the opaque docked tray active for a folded captain header bar without tucking traversal", () => {
    expect(
      resolveMobileRequestDockPresentation({
        ...baseInput,
        hasCaptainRequest: true,
        isCaptainRequestFolded: true,
        keyboardHeight: 336,
      }),
    ).toEqual({
      showOpaqueTrayBackdrop: true,
      hasExpandedRequestCard: false,
      tuckTraversalControls: false,
    });
  });

  it("tucks traversal controls when keyboard opens under an expanded request card", () => {
    expect(
      resolveMobileRequestDockPresentation({
        ...baseInput,
        hasCaptainRequest: true,
        isCaptainRequestFolded: false,
        keyboardHeight: 336,
      }),
    ).toEqual({
      showOpaqueTrayBackdrop: true,
      hasExpandedRequestCard: true,
      tuckTraversalControls: true,
    });
  });

  it("tucks traversal controls on tight landscape viewports when an expanded request card is open", () => {
    expect(
      resolveMobileRequestDockPresentation({
        ...baseInput,
        hasPendingApproval: true,
        viewportHeight: 390,
        topInset: 44,
      }),
    ).toEqual({
      showOpaqueTrayBackdrop: true,
      hasExpandedRequestCard: true,
      tuckTraversalControls: true,
    });
  });

  it("drops the opaque tray when a standalone question collapses to its floating chip or composer goes fullscreen", () => {
    expect(
      resolveMobileRequestDockPresentation({
        ...baseInput,
        hasPendingUserInput: true,
        isPendingUserInputCollapsed: true,
      }),
    ).toEqual({
      showOpaqueTrayBackdrop: false,
      hasExpandedRequestCard: false,
      tuckTraversalControls: false,
    });

    expect(
      resolveMobileRequestDockPresentation({
        ...baseInput,
        hasCaptainRequest: true,
        isComposerFullscreen: true,
      }),
    ).toEqual({
      showOpaqueTrayBackdrop: false,
      hasExpandedRequestCard: false,
      tuckTraversalControls: false,
    });
  });

  it("activates the opaque tray for child thread approvals", () => {
    expect(
      resolveMobileRequestDockPresentation({
        ...baseInput,
        hasChildApprovals: true,
      }),
    ).toEqual({
      showOpaqueTrayBackdrop: true,
      hasExpandedRequestCard: true,
      tuckTraversalControls: false,
    });
  });
});

describe("deriveMobileDockedRequestCardMaxHeight", () => {
  it("preserves readable chat context above the docked tray on portrait iPhone with keyboard closed", () => {
    const bodyMax = deriveMobileDockedRequestCardMaxHeight({
      viewportHeight: 852,
      topInset: 110,
      keyboardHeight: 0,
      belowCardHeight: 96,
      aboveCardChromeHeight:
        54 + MOBILE_REQUEST_DOCK_TRAY_CHROME + MOBILE_REQUEST_DOCK_HEADER_HEIGHT,
    });

    // 852 - 110 - 96 - 122 = 524 ceiling; minus 120 chat context = 404pt body
    expect(bodyMax).toBe(404);
    expect(110 + 96 + 122 + bodyMax).toBeLessThanOrEqual(
      852 - MOBILE_REQUEST_DOCK_CHAT_CONTEXT_HEIGHT,
    );
  });

  it("shrinks smoothly when the keyboard opens and never overflows past the navigation bar", () => {
    const bodyMax = deriveMobileDockedRequestCardMaxHeight({
      viewportHeight: 852,
      topInset: 110,
      keyboardHeight: 302,
      belowCardHeight: 96,
      aboveCardChromeHeight: MOBILE_REQUEST_DOCK_TRAY_CHROME + MOBILE_REQUEST_DOCK_HEADER_HEIGHT,
    });

    // 852 - 110 - 302 - 96 - 68 = 276pt ceiling (chat context reserve drops to 0 under keyboard)
    expect(bodyMax).toBe(276);
    expect(110 + 302 + 96 + 68 + bodyMax).toBeLessThanOrEqual(852);
  });

  it("respects hard ceiling on landscape screens and absolute cap on tall tablets", () => {
    const landscape = deriveMobileDockedRequestCardMaxHeight({
      viewportHeight: 390,
      topInset: 44,
      keyboardHeight: 0,
      belowCardHeight: 70,
      aboveCardChromeHeight: MOBILE_REQUEST_DOCK_TRAY_CHROME + MOBILE_REQUEST_DOCK_HEADER_HEIGHT,
    });
    expect(landscape).toBe(140);
    expect(44 + 70 + 68 + landscape).toBeLessThanOrEqual(390);

    const crampedKeyboard = deriveMobileDockedRequestCardMaxHeight({
      viewportHeight: 390,
      topInset: 44,
      keyboardHeight: 220,
      belowCardHeight: 68,
      aboveCardChromeHeight: MOBILE_REQUEST_DOCK_TRAY_CHROME + MOBILE_REQUEST_DOCK_HEADER_HEIGHT,
    });
    expect(crampedKeyboard).toBe(MOBILE_REQUEST_CARD_HARD_FLOOR);

    const tablet = deriveMobileDockedRequestCardMaxHeight({
      viewportHeight: 1194,
      topInset: 74,
      keyboardHeight: 0,
      belowCardHeight: 96,
      aboveCardChromeHeight:
        54 + MOBILE_REQUEST_DOCK_TRAY_CHROME + MOBILE_REQUEST_DOCK_HEADER_HEIGHT,
      absoluteMaxHeight: 520,
    });
    expect(tablet).toBe(520);
  });
});

describe("deriveMobileDockedQuestionTextMaxHeight", () => {
  it("caps long question prose above answers and footer while preserving next-question peek", () => {
    expect(
      deriveMobileDockedQuestionTextMaxHeight({
        cardMaxHeight: 400,
        footerHeight: 60,
        answersHeight: 140,
        hasNext: false,
      }),
    ).toBe(140);

    expect(
      deriveMobileDockedQuestionTextMaxHeight({
        cardMaxHeight: 400,
        footerHeight: 60,
        answersHeight: 140,
        hasNext: true,
      }),
    ).toBe(100);

    expect(
      deriveMobileDockedQuestionTextMaxHeight({
        cardMaxHeight: 200,
        footerHeight: 80,
        answersHeight: 140,
        hasNext: true,
      }),
    ).toBe(80);
  });
});

describe("resolveMobileDockedBottomInset", () => {
  it("tracks the full docked tray without double-counting controls rendered inside the tray", () => {
    expect(
      resolveMobileDockedBottomInset({
        questionInFlow: false,
        overlayHeight: 480,
        feedEndGap: 12,
        floatingControlCoverage: 48.5,
        floatingControlsInsideTray: true,
        userInputOverlayCoverage: 0,
      }),
    ).toBe(492);
  });

  it("includes floating control coverage and iOS user-input lift when rendered outside the overlay", () => {
    expect(
      resolveMobileDockedBottomInset({
        questionInFlow: false,
        overlayHeight: 96,
        feedEndGap: 12,
        floatingControlCoverage: 48.5,
        floatingControlsInsideTray: false,
        userInputOverlayCoverage: 240,
      }),
    ).toBe(384.5);

    expect(
      resolveMobileDockedBottomInset({
        questionInFlow: true,
        overlayHeight: 480,
        feedEndGap: 12,
        floatingControlCoverage: 48.5,
        floatingControlsInsideTray: false,
        userInputOverlayCoverage: 0,
      }),
    ).toBe(0);
  });
});

describe("deriveMobileFocusedFieldScrollOffset", () => {
  it("returns 0 when the focused field and trailing action already fit inside the viewport", () => {
    expect(
      deriveMobileFocusedFieldScrollOffset({
        fieldTop: 60,
        fieldHeight: 48,
        viewportHeight: 240,
      }),
    ).toBe(0);
  });

  it("scrolls compact iPhone SE cards to reveal both the focused field and Save button below", () => {
    expect(
      deriveMobileFocusedFieldScrollOffset({
        fieldTop: 120,
        fieldHeight: 48,
        viewportHeight: 200,
        trailingActionHeight: 60,
      }),
    ).toBe(28);
  });

  it("scrolls to later fields in multi-field forms while keeping trailing actions reachable", () => {
    expect(
      deriveMobileFocusedFieldScrollOffset({
        fieldTop: 200,
        fieldHeight: 68,
        viewportHeight: 190,
        trailingActionHeight: 60,
      }),
    ).toBe(138);
  });

  it("clamps to keep the top of the focused field visible on ultra-tight landscape viewports", () => {
    expect(
      deriveMobileFocusedFieldScrollOffset({
        fieldTop: 120,
        fieldHeight: 48,
        viewportHeight: 80,
        trailingActionHeight: 60,
        topPadding: 8,
      }),
    ).toBe(112);
  });

  it("handles zero or non-finite inputs safely", () => {
    expect(
      deriveMobileFocusedFieldScrollOffset({
        fieldTop: 100,
        fieldHeight: 48,
        viewportHeight: 0,
      }),
    ).toBe(0);
    expect(
      deriveMobileFocusedFieldScrollOffset({
        fieldTop: Number.NaN,
        fieldHeight: 48,
        viewportHeight: 200,
      }),
    ).toBe(0);
  });
});
