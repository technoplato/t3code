import { describe, expect, it } from "vite-plus/test";

import {
  COMPACT_COMPOSER_ATTACHMENT_BOTTOM,
  COMPACT_COMPOSER_EXPANDED_BOTTOM,
  compactEditorInsets,
  resolveCompactComposerLayout,
} from "./compactEditorInsets";

describe("compact editor insets", () => {
  it("keeps the measured slot position in left-to-right layouts", () => {
    expect(compactEditorInsets({ slotX: 48, slotWidth: 200, rowWidth: 360, isRTL: false })).toEqual(
      { left: 52, right: 116 },
    );
  });

  it("swaps the insets in right-to-left layouts so the editor stays over its slot", () => {
    expect(compactEditorInsets({ slotX: 112, slotWidth: 200, rowWidth: 360, isRTL: true })).toEqual(
      { left: 52, right: 116 },
    );
  });
});

describe("resolveCompactComposerLayout", () => {
  it("stays compact and ignores stale native contentHeight when draft text and attachments are empty", () => {
    const layout = resolveCompactComposerLayout({
      lineHeight: 22,
      inset: 6,
      valueLength: 0,
      contentWidth: 320,
      contentHeight: 88,
      compactWidth: 160,
    });
    expect(layout.isExpanded).toBe(false);
    expect(layout.editorHeight).toBe(layout.minimum);
    expect(layout.middleInset).toBe(0);
    expect(layout.targetRowHeight).toBe(44);
  });

  it("collapses to the single-row pill height while dictation hides draft content", () => {
    const withAttachments = resolveCompactComposerLayout({
      lineHeight: 22,
      inset: 6,
      valueLength: 0,
      contentWidth: 0,
      contentHeight: 88,
      compactWidth: 160,
      forceExpanded: true,
      forceCollapsed: true,
      middleInset: 64,
    });
    expect(withAttachments.isExpanded).toBe(false);
    expect(withAttachments.middleInset).toBe(0);
    expect(withAttachments.targetRowHeight).toBe(44);

    const withMultilineText = resolveCompactComposerLayout({
      lineHeight: 22,
      inset: 6,
      valueLength: 140,
      contentWidth: 300,
      contentHeight: 88,
      compactWidth: 160,
      forceCollapsed: true,
    });
    expect(withMultilineText.isExpanded).toBe(false);
    expect(withMultilineText.targetRowHeight).toBe(44);
  });

  it("expands compactly for attachments with single-line editor height when text is empty", () => {
    const layout = resolveCompactComposerLayout({
      lineHeight: 22,
      inset: 6,
      valueLength: 0,
      contentWidth: 320,
      contentHeight: 88,
      compactWidth: 160,
      forceExpanded: true,
      middleInset: 64,
    });
    expect(layout.isExpanded).toBe(true);
    expect(layout.editorHeight).toBe(layout.minimum);
    expect(layout.middleInset).toBe(64);
    expect(layout.targetRowHeight).toBe(layout.minimum + 64 + COMPACT_COMPOSER_ATTACHMENT_BOTTOM);
  });

  it("expands above the toolbar for single-line drafts carrying an inline citation", () => {
    const layout = resolveCompactComposerLayout({
      lineHeight: 23,
      inset: 6,
      valueLength: 140,
      contentWidth: 112,
      contentHeight: 23,
      compactWidth: 117,
      forceExpanded: true,
      middleInset: 0,
    });
    expect(layout.isExpanded).toBe(true);
    expect(layout.middleInset).toBe(0);
    expect(layout.targetRowHeight).toBe(layout.editorHeight + COMPACT_COMPOSER_EXPANDED_BOTTOM);
  });

  it("expands for multi-line text without attachment inset", () => {
    const layout = resolveCompactComposerLayout({
      lineHeight: 22,
      inset: 6,
      valueLength: 80,
      contentWidth: 260,
      contentHeight: 44,
      compactWidth: 160,
    });
    expect(layout.isExpanded).toBe(true);
    expect(layout.middleInset).toBe(0);
    expect(layout.targetRowHeight).toBe(layout.editorHeight + COMPACT_COMPOSER_EXPANDED_BOTTOM);
  });

  it("lifts the maxLines cap and stays expanded when fullscreenHeight is set", () => {
    const layout = resolveCompactComposerLayout({
      lineHeight: 22,
      inset: 6,
      valueLength: 0,
      contentWidth: 0,
      contentHeight: 0,
      compactWidth: 160,
      fullscreenHeight: 420,
      maxLines: 3,
      middleInset: 64,
    });
    expect(layout.isExpanded).toBe(true);
    expect(layout.editorHeight).toBe(420);
    expect(layout.middleInset).toBe(64);
    expect(layout.targetRowHeight).toBe(420 + 64 + COMPACT_COMPOSER_ATTACHMENT_BOTTOM);
  });

  it("caps compactly to a single-line floor on cramped landscape/large-text fullscreen viewports", () => {
    const layout = resolveCompactComposerLayout({
      lineHeight: 36,
      inset: 6,
      valueLength: 0,
      contentWidth: 0,
      contentHeight: 0,
      compactWidth: 160,
      fullscreenHeight: 53,
      maxLines: 2,
    });
    expect(layout.isExpanded).toBe(true);
    expect(layout.editorHeight).toBe(53);
    expect(layout.targetRowHeight).toBe(53 + COMPACT_COMPOSER_EXPANDED_BOTTOM);
  });
});
