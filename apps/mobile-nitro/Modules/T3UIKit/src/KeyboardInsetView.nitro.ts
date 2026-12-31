import { Android, iOS } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";

export * from "#nitro/KeyboardInsetView";

/**
 * Bucketed viewport & visible-row scroll snapshot emitted only when discrete state or 5% intra-row
 * progress changes (never per-pixel).
 */
export interface KeyboardInsetScrollState {
  readonly atStart: boolean;
  readonly atEnd: boolean;
  readonly overflows: boolean;
  readonly userScrolled: boolean;
  readonly topVisibleKey: string;
  readonly topVisibleIndex: number;
  readonly topVisibleFrom: number;
  readonly visibleStartIndex: number;
  readonly visibleEndIndex: number;
}

/**
 * Keeps a screen clear of the keyboard in UIKit's layout pass on `keyboardLayoutGuide`, so it moves
 * with the keyboard's curve and interactive dismissal: the last child rides the keyboard, and the first
 * scroll view inside gains the overlap plus that child's height as inset. Lay out for no keyboard.
 */
@iOS({ language: "swift", implementation: { className: "HybridKeyboardInsetView" } })
@Android({ language: "kotlin", implementation: { className: "HybridKeyboardInsetView" } })
export declare class KeyboardInsetView extends View {
  public constructor();
  /**
   * Pins the scroll view (a List) to its end like a chat: it opens there, follows new content while
   * resting there, and shows a scroll-to-latest button once scrolled away.
   */
  anchorsToEnd: boolean;
  /**
   * Raises the other children by this fraction of what the last child and the keyboard cover, so
   * content placed part-way down the full height keeps that place in the space left. 0 leaves them.
   */
  contentRise: number;
  /**
   * Whether the standalone native scroll-to-end chevron is shown; false when the screen renders its
   * own traversal pill bar.
   */
  showsNativeScrollToEnd: boolean;

  scrollToEnd(animated: boolean): void;
  scrollToItem(index: number, key: string, from: number, animated: boolean): void;
  setOnScrollStateChange(listener: ((state: KeyboardInsetScrollState) => void) | undefined): void;
  /**
   * Called whenever the keyboard overlap past the bottom safe area changes (in logical pt/dp),
   * letting full-screen composers shrink cleanly between the top bar and the keyboard top.
   */
  setOnKeyboardHeightChange(listener: ((height: number) => void) | undefined): void;
}
