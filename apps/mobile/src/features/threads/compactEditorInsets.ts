const COMPACT_EDITOR_SLOT_INSET = 4;

export const COMPACT_COMPOSER_MIN_ROW_HEIGHT = 44;
export const COMPACT_COMPOSER_INLINE_EDITOR_HEIGHT = 36;
// Room under the expanded editor for the toolbar row.
export const COMPACT_COMPOSER_EXPANDED_BOTTOM = 52;
// Tighter toolbar reserve when an attachment strip (which already carries bottom padding) sits above it.
export const COMPACT_COMPOSER_ATTACHMENT_BOTTOM = 46;

export interface CompactComposerLayoutInput {
  readonly lineHeight: number;
  readonly inset: number;
  readonly valueLength: number;
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly compactWidth: number;
  readonly forceExpanded?: boolean;
  readonly forceCollapsed?: boolean;
  readonly middleInset?: number;
  readonly maxLines?: number;
  readonly fullscreenHeight?: number;
}

export interface CompactComposerLayout {
  readonly minimum: number;
  readonly editorHeight: number;
  readonly compactRowHeight: number;
  readonly compactBottom: number;
  readonly middleInset: number;
  readonly isExpanded: boolean;
  readonly expandedRowHeight: number;
  readonly targetRowHeight: number;
}

/**
 * Pure sizing math for the single-row/expanded mobile composer.
 * Empty drafts ignore stale native `contentHeight` measurements, and `forceCollapsed`
 * (e.g. active compact dictation) always returns the pill to `compactRowHeight`.
 */
export function resolveCompactComposerLayout(
  input: CompactComposerLayoutInput,
): CompactComposerLayout {
  const minimum = Math.max(
    COMPACT_COMPOSER_INLINE_EDITOR_HEIGHT,
    Math.ceil(input.lineHeight) + 2 * input.inset,
  );
  const effectiveContentHeight = input.valueLength > 0 ? input.contentHeight : 0;
  const maxLines = Math.max(1, input.maxLines ?? 4);
  const forceCollapsed = input.forceCollapsed === true;
  const isFullscreen =
    !forceCollapsed &&
    typeof input.fullscreenHeight === "number" &&
    Number.isFinite(input.fullscreenHeight) &&
    input.fullscreenHeight > 0;
  const editorHeight = isFullscreen
    ? Math.max(minimum, Math.floor(input.fullscreenHeight!))
    : Math.max(
        minimum,
        Math.min(
          input.lineHeight * maxLines + 2 * input.inset,
          effectiveContentHeight + 2 * input.inset,
        ),
      );
  const forceExpanded = !forceCollapsed && input.forceExpanded === true;
  // A line that fits the expanded editor may still overflow its compact slot.
  // Compare its measured width too so widening cannot trigger a collapse loop.
  const textOverflows =
    input.valueLength > 0 &&
    (effectiveContentHeight > input.lineHeight * 1.5 ||
      (input.compactWidth > 0 && input.contentWidth > input.compactWidth));
  const isExpanded = !forceCollapsed && (isFullscreen || forceExpanded || textOverflows);
  const middleInset = forceExpanded || isFullscreen ? Math.max(0, input.middleInset ?? 0) : 0;
  const compactRowHeight = Math.max(COMPACT_COMPOSER_MIN_ROW_HEIGHT, minimum);
  const compactBottom = (compactRowHeight - minimum) / 2;
  const bottomReserve =
    middleInset > 0 ? COMPACT_COMPOSER_ATTACHMENT_BOTTOM : COMPACT_COMPOSER_EXPANDED_BOTTOM;
  const expandedRowHeight = editorHeight + middleInset + bottomReserve;
  return {
    minimum,
    editorHeight,
    compactRowHeight,
    compactBottom,
    middleInset,
    isExpanded,
    expandedRowHeight,
    targetRowHeight: isExpanded ? expandedRowHeight : compactRowHeight,
  };
}

/**
 * Places the floating editor over its slot. Layout x is measured from the left,
 * but React Native swaps left and right styles in RTL, so the insets trade places.
 */
export function compactEditorInsets(input: {
  readonly slotX: number;
  readonly slotWidth: number;
  readonly rowWidth: number;
  readonly isRTL: boolean;
}): { left: number; right: number } {
  "worklet";
  const fromLeft = input.slotX + COMPACT_EDITOR_SLOT_INSET;
  const fromRight = input.rowWidth - input.slotX - input.slotWidth + COMPACT_EDITOR_SLOT_INSET;
  return input.isRTL ? { left: fromRight, right: fromLeft } : { left: fromLeft, right: fromRight };
}
