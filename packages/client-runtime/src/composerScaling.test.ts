import { describe, expect, it } from "vite-plus/test";

import {
  LARGE_TEXT_AUTO_HIDE_SCALE,
  resolveDesktopComposerResting,
  resolveMobileCollapsedComposerInlineLayout,
  resolveMobileComposerTypography,
  resolveMobileFullscreenComposerHeight,
  resolveWebComposerScale,
  shouldHideMobileComposerUntilNeeded,
} from "./composerScaling.ts";

describe("resolveWebComposerScale", () => {
  it("keeps full scale when active at 1x zoom and default font size", () => {
    expect(
      resolveWebComposerScale({
        windowZoomFactor: 1,
        interfaceFontSize: 16,
        viewportHeight: 900,
        resting: false,
      }),
    ).toEqual({
      chromeScale: 1,
      effectiveScale: 1,
      isLargeScale: false,
    });
  });

  it("scales slightly smaller at rest even at default 1x zoom", () => {
    const resting = resolveWebComposerScale({
      windowZoomFactor: 1,
      interfaceFontSize: 16,
      viewportHeight: 900,
      resting: true,
    });
    expect(resting.chromeScale).toBeLessThan(1);
    expect(resting.chromeScale).toBeGreaterThanOrEqual(0.9);
    expect(resting.isLargeScale).toBe(false);
  });

  it("dampens composer chrome when Electron zoom or interface font size is scaled large", () => {
    const zoomedExpanded = resolveWebComposerScale({
      windowZoomFactor: 1.728,
      interfaceFontSize: 16,
      viewportHeight: 580,
      resting: false,
    });
    const zoomedResting = resolveWebComposerScale({
      windowZoomFactor: 1.728,
      interfaceFontSize: 16,
      viewportHeight: 580,
      resting: true,
    });
    expect(zoomedExpanded.isLargeScale).toBe(true);
    expect(zoomedExpanded.chromeScale).toBeLessThan(0.76);
    expect(zoomedExpanded.chromeScale).toBeGreaterThan(0.65);
    expect(zoomedResting.chromeScale).toBeLessThan(zoomedExpanded.chromeScale);
    // Physical rendered size (zoom * chromeScale) still grows moderately for readability.
    expect(1.728 * zoomedExpanded.chromeScale).toBeGreaterThan(1.1);
    expect(1.728 * zoomedExpanded.chromeScale).toBeLessThan(1.35);
  });

  it("responds to short browser-zoomed viewports even without a desktop zoom bridge", () => {
    const shortViewport = resolveWebComposerScale({
      windowZoomFactor: 1,
      interfaceFontSize: 16,
      viewportHeight: 420,
      resting: false,
    });
    expect(shortViewport.isLargeScale).toBe(true);
    expect(shortViewport.chromeScale).toBeLessThan(0.85);
  });

  it("clamps extreme zoom levels so controls never become unreadable", () => {
    const extreme = resolveWebComposerScale({
      windowZoomFactor: 4,
      interfaceFontSize: 20,
      viewportHeight: 280,
      resting: true,
    });
    expect(extreme.chromeScale).toBeGreaterThanOrEqual(0.58);
  });
});

describe("resolveDesktopComposerResting", () => {
  const base = {
    isCoarsePointer: false,
    isDraftHeroState: false,
    isHovered: false,
    hasActiveUserFocus: false,
    hasContent: false,
    hasOpenSurface: false,
  };

  it("rests compact on desktop when empty and idle", () => {
    expect(resolveDesktopComposerResting(base)).toBe(true);
  });

  it("animates up on hover, active user focus, draft content, or open surface", () => {
    expect(resolveDesktopComposerResting({ ...base, isHovered: true })).toBe(false);
    expect(resolveDesktopComposerResting({ ...base, hasActiveUserFocus: true })).toBe(false);
    expect(resolveDesktopComposerResting({ ...base, hasContent: true })).toBe(false);
    expect(resolveDesktopComposerResting({ ...base, hasOpenSurface: true })).toBe(false);
    expect(resolveDesktopComposerResting({ ...base, isDraftHeroState: true })).toBe(false);
    expect(resolveDesktopComposerResting({ ...base, isCoarsePointer: true })).toBe(false);
    expect(resolveDesktopComposerResting({ ...base, isFullscreen: true })).toBe(false);
  });
});

describe("resolveMobileComposerTypography", () => {
  it("preserves standard 16pt/23pt metrics at default scale", () => {
    expect(
      resolveMobileComposerTypography({
        baseFontSize: 16,
        fontScale: 1,
        os: "ios",
      }),
    ).toEqual({
      effectiveTextScale: 1,
      isLargeTextScale: false,
      fontSize: 16,
      lineHeight: 23,
      visualLineHeight: 23,
      maxLines: 4,
    });
  });

  it("dampens huge Dynamic Type + baseFontSize scaling and limits visible lines", () => {
    const largeIos = resolveMobileComposerTypography({
      baseFontSize: 22,
      fontScale: 1.5,
      os: "ios",
    });
    expect(largeIos.isLargeTextScale).toBe(true);
    expect(largeIos.effectiveTextScale).toBeGreaterThan(2);
    expect(largeIos.fontSize).toBeLessThan(26);
    expect(largeIos.fontSize).toBeGreaterThan(20);
    expect(largeIos.maxLines).toBe(2);
  });

  it("compensates for Android sp scaling so visual size matches iOS", () => {
    const ios = resolveMobileComposerTypography({
      baseFontSize: 20,
      fontScale: 1.5,
      os: "ios",
    });
    const android = resolveMobileComposerTypography({
      baseFontSize: 20,
      fontScale: 1.5,
      os: "android",
    });
    expect(android.visualLineHeight).toBe(ios.visualLineHeight);
    expect(android.fontSize * 1.5).toBeCloseTo(ios.fontSize, 0);
  });
});

describe("shouldHideMobileComposerUntilNeeded", () => {
  const readingLargeText = {
    effectiveTextScale: LARGE_TEXT_AUTO_HIDE_SCALE,
    viewportHeight: 844,
    summoned: false,
    focused: false,
    hasDraftContent: false,
    dictationActive: false,
    hasActivePromptOrNotice: false,
    isEmptyOrDraftThread: false,
  };

  it("stays visible at standard text sizes", () => {
    expect(
      shouldHideMobileComposerUntilNeeded({
        ...readingLargeText,
        effectiveTextScale: 1,
      }),
    ).toBe(false);
  });

  it("hides into the compact trigger while reading at large text scale", () => {
    expect(shouldHideMobileComposerUntilNeeded(readingLargeText)).toBe(true);
  });

  it("shows the full composer whenever summoned, focused, editing, dictating, or on an empty/draft thread", () => {
    expect(shouldHideMobileComposerUntilNeeded({ ...readingLargeText, summoned: true })).toBe(
      false,
    );
    expect(shouldHideMobileComposerUntilNeeded({ ...readingLargeText, focused: true })).toBe(false);
    expect(
      shouldHideMobileComposerUntilNeeded({ ...readingLargeText, hasDraftContent: true }),
    ).toBe(false);
    expect(
      shouldHideMobileComposerUntilNeeded({ ...readingLargeText, dictationActive: true }),
    ).toBe(false);
    expect(
      shouldHideMobileComposerUntilNeeded({ ...readingLargeText, hasActivePromptOrNotice: true }),
    ).toBe(false);
    expect(
      shouldHideMobileComposerUntilNeeded({ ...readingLargeText, isEmptyOrDraftThread: true }),
    ).toBe(false);
    expect(shouldHideMobileComposerUntilNeeded({ ...readingLargeText, isFullscreen: true })).toBe(
      false,
    );
  });
});

describe("resolveMobileFullscreenComposerHeight", () => {
  it("fills available height between header, bottom inset, and keyboard without overflowing tight landscape viewports", () => {
    expect(
      resolveMobileFullscreenComposerHeight({
        viewportHeight: 852,
        topInset: 102,
        keyboardHeight: 0,
        bottomInset: 34,
        chromeHeight: 60,
        minHeight: 120,
      }),
    ).toBe(656);
    expect(
      resolveMobileFullscreenComposerHeight({
        viewportHeight: 852,
        topInset: 102,
        keyboardHeight: 336,
        bottomInset: 12,
        chromeHeight: 60,
        minHeight: 120,
      }),
    ).toBe(342);
    // Short landscape iPhone with keyboard: must strictly respect the viewport ceiling rather
    // than inflating to minHeight (which would overflow above the header or bury the Send bar).
    expect(
      resolveMobileFullscreenComposerHeight({
        viewportHeight: 375,
        topInset: 52,
        keyboardHeight: 200,
        bottomInset: 29,
        minHeight: 160,
      }),
    ).toBe(94);
    expect(
      resolveMobileFullscreenComposerHeight({
        viewportHeight: 393,
        topInset: 52,
        keyboardHeight: 188,
        bottomInset: 30,
        minHeight: 160,
      }),
    ).toBe(123);
    // Large chrome on a tight landscape gap clamps cleanly at 0 rather than going negative.
    expect(
      resolveMobileFullscreenComposerHeight({
        viewportHeight: 119,
        topInset: 0,
        keyboardHeight: 0,
        bottomInset: 0,
        chromeHeight: 128,
        minHeight: 96,
      }),
    ).toBe(0);
    // Before first layout (viewportHeight === 0), falls back to minHeight.
    expect(
      resolveMobileFullscreenComposerHeight({
        viewportHeight: 0,
        topInset: 52,
        keyboardHeight: 0,
        bottomInset: 29,
        minHeight: 160,
      }),
    ).toBe(160);
  });
});

describe("resolveMobileCollapsedComposerInlineLayout", () => {
  const basePhone = {
    usesLargeControls: false,
    isSpatialVision: false,
    hasTandemListen: true,
    hasCompactControl: false,
    hasProviderBadge: false,
    hasCompactAttachments: false,
    canShowFullscreenToggle: true,
  };

  it("omits the inline fullscreen toggle and never overflows on narrow iPhones (375–430pt)", () => {
    // 402pt iPhone (1206px @3x): 378pt dock row minus 84pt empty / 64pt draft dictation reserve.
    const emptyPhone = resolveMobileCollapsedComposerInlineLayout({
      ...basePhone,
      availableComposerWidth: 294,
    });
    const draftPhone = resolveMobileCollapsedComposerInlineLayout({
      ...basePhone,
      availableComposerWidth: 314,
    });
    expect(emptyPhone.showInlineFullscreenToggle).toBe(false);
    expect(draftPhone.showInlineFullscreenToggle).toBe(false);
    expect(emptyPhone.editorMinWidth).toBeLessThanOrEqual(emptyPhone.remainingInlineWidth);
    expect(draftPhone.editorMinWidth).toBeLessThanOrEqual(draftPhone.remainingInlineWidth);
    expect(draftPhone.remainingInlineWidth).toBeGreaterThanOrEqual(120);

    // 375pt iPhone SE / mini with draft + provider account badge + Tandem Listen.
    const tightPhone = resolveMobileCollapsedComposerInlineLayout({
      ...basePhone,
      availableComposerWidth: 287,
      hasProviderBadge: true,
    });
    expect(tightPhone.showInlineFullscreenToggle).toBe(false);
    expect(tightPhone.editorMinWidth).toBeLessThanOrEqual(tightPhone.remainingInlineWidth);
    expect(tightPhone.forceExpandedForInlineOverflow).toBe(false);

    // Extreme narrow-phone combo: 375pt iPhone with dictation + Tandem Listen + account badge
    // + compact-before-send leaves < 72pt inline, so the composer expands above its toolbar.
    const extremeNarrowPhone = resolveMobileCollapsedComposerInlineLayout({
      ...basePhone,
      availableComposerWidth: 267,
      hasProviderBadge: true,
      hasCompactControl: true,
    });
    expect(extremeNarrowPhone.showInlineFullscreenToggle).toBe(false);
    expect(extremeNarrowPhone.remainingInlineWidth).toBeLessThan(72);
    expect(extremeNarrowPhone.forceExpandedForInlineOverflow).toBe(true);
    expect(extremeNarrowPhone.editorMinWidth).toBe(0);
  });

  it("avoids expanded -> collapsed flip on the 1st typed char when dictation shrinks", () => {
    // Each case: phone screen width -> dockRowWidth (screen - 24) -> empty (-84) vs non-empty (-64).
    const cases = [
      {
        label: "375pt Tandem Listen + badge",
        emptyWidth: 267,
        draftWidth: 287,
        hasTandemListen: true,
        hasProviderBadge: true,
        hasCompactControl: false,
      },
      {
        label: "390pt compact-before-send",
        emptyWidth: 282,
        draftWidth: 302,
        hasTandemListen: false,
        hasProviderBadge: false,
        hasCompactControl: true,
      },
      {
        label: "402pt compact-before-send + badge",
        emptyWidth: 294,
        draftWidth: 314,
        hasTandemListen: false,
        hasProviderBadge: true,
        hasCompactControl: true,
      },
      {
        label: "430pt compact-before-send + Tandem Listen",
        emptyWidth: 322,
        draftWidth: 342,
        hasTandemListen: true,
        hasProviderBadge: false,
        hasCompactControl: true,
      },
      {
        label: "440pt compact-before-send + Tandem Listen",
        emptyWidth: 332,
        draftWidth: 352,
        hasTandemListen: true,
        hasProviderBadge: false,
        hasCompactControl: true,
      },
    ] as const;

    for (const c of cases) {
      const empty = resolveMobileCollapsedComposerInlineLayout({
        ...basePhone,
        availableComposerWidth: c.emptyWidth,
        emptyDraftAvailableComposerWidth: c.emptyWidth,
        hasTandemListen: c.hasTandemListen,
        hasProviderBadge: c.hasProviderBadge,
        hasCompactControl: c.hasCompactControl,
      });
      const typed = resolveMobileCollapsedComposerInlineLayout({
        ...basePhone,
        availableComposerWidth: c.draftWidth,
        emptyDraftAvailableComposerWidth: c.emptyWidth,
        hasTandemListen: c.hasTandemListen,
        hasProviderBadge: c.hasProviderBadge,
        hasCompactControl: c.hasCompactControl,
      });
      expect(empty.forceExpandedForInlineOverflow, c.label).toBe(true);
      expect(typed.forceExpandedForInlineOverflow, c.label).toBe(true);
    }
  });

  it("shows the inline fullscreen toggle on landscape iPhone and iPad with ample room", () => {
    const landscapePhone = resolveMobileCollapsedComposerInlineLayout({
      ...basePhone,
      availableComposerWidth: 640,
    });
    expect(landscapePhone.showInlineFullscreenToggle).toBe(true);
    expect(landscapePhone.remainingInlineWidth).toBeGreaterThanOrEqual(160);
    expect(landscapePhone.forceExpandedForInlineOverflow).toBe(false);

    const ipadSplit = resolveMobileCollapsedComposerInlineLayout({
      ...basePhone,
      usesLargeControls: true,
      availableComposerWidth: 482,
    });
    expect(ipadSplit.showInlineFullscreenToggle).toBe(true);

    // Wide iPad keeps the inline fullscreen toggle even when compact-before-send is visible.
    const wideIpadWithCompact = resolveMobileCollapsedComposerInlineLayout({
      ...basePhone,
      usesLargeControls: true,
      hasCompactControl: true,
      availableComposerWidth: 640,
    });
    expect(wideIpadWithCompact.showInlineFullscreenToggle).toBe(true);
    expect(wideIpadWithCompact.forceExpandedForInlineOverflow).toBe(false);

    // Adding the compact-before-send pill on a tight iPad split drops the inline fullscreen toggle first.
    const ipadSplitWithCompact = resolveMobileCollapsedComposerInlineLayout({
      ...basePhone,
      usesLargeControls: true,
      hasCompactControl: true,
      availableComposerWidth: 482,
    });
    expect(ipadSplitWithCompact.showInlineFullscreenToggle).toBe(false);
    expect(ipadSplitWithCompact.editorMinWidth).toBe(0);
    expect(ipadSplitWithCompact.forceExpandedForInlineOverflow).toBe(false);
  });

  it("keeps editorMinWidth at 0 before layout or when compact attachments share the row", () => {
    expect(
      resolveMobileCollapsedComposerInlineLayout({
        ...basePhone,
        availableComposerWidth: 0,
      }),
    ).toEqual({
      showInlineFullscreenToggle: false,
      editorMinWidth: 0,
      remainingInlineWidth: 0,
      forceExpandedForInlineOverflow: false,
    });
    const withAttachments = resolveMobileCollapsedComposerInlineLayout({
      ...basePhone,
      availableComposerWidth: 500,
      hasCompactAttachments: true,
    });
    expect(withAttachments.showInlineFullscreenToggle).toBe(false);
    expect(withAttachments.editorMinWidth).toBe(0);
  });
});
