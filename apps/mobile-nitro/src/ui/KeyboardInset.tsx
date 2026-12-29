import { type KeyboardInsetScrollState, KeyboardInsetView } from "app-t3uikit";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { registerView, type SharedViewProps, viewPropsSetters } from "nitro-ui-renderer";

export type { KeyboardInsetScrollState };

interface NativeKeyboardInsetProps extends SharedViewProps {
  anchorsToEnd?: boolean;
  contentRise?: number;
  showsNativeScrollToEnd?: boolean;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    KeyboardInsetView: {
      view: KeyboardInsetView;
      props: NativeKeyboardInsetProps;
    };
  }
}

const NativeKeyboardInset = registerView("KeyboardInsetView", () => new KeyboardInsetView(), {
  ...viewPropsSetters,
  anchorsToEnd: (view, value) => {
    view.anchorsToEnd = value ?? false;
  },
  contentRise: (view, value) => {
    view.contentRise = value ?? 0;
  },
  showsNativeScrollToEnd: (view, value) => {
    view.showsNativeScrollToEnd = value ?? true;
  },
});

export interface KeyboardInsetHandle {
  readonly scrollToEnd: (animated: boolean) => void;
  readonly scrollToItem: (index: number, key: string, from: number, animated: boolean) => void;
}

export interface KeyboardInsetProps extends NativeKeyboardInsetProps {
  readonly onScrollStateChange?: ((state: KeyboardInsetScrollState) => void) | undefined;
  readonly onAttach?: ((handle: KeyboardInsetHandle) => (() => void) | void) | undefined;
  readonly children?: ReactNode;
}

/**
 * Keeps a screen clear of the keyboard natively: its last child rides the keyboard and the first
 * scroll view inside it gains the overlap as inset. Children lay out for the keyboard-hidden state.
 */
export function KeyboardInset(props: KeyboardInsetProps) {
  const { onScrollStateChange, onAttach, ...nativeProps } = props;
  const handlers = useRef({ onScrollStateChange, onAttach });
  useLayoutEffect(() => {
    handlers.current = { onScrollStateChange, onAttach };
  });
  const [attach] = useState(() => (view: KeyboardInsetView | null) => {
    if (view === null) return;
    view.setOnScrollStateChange((state) => handlers.current.onScrollStateChange?.(state));
    const detach = handlers.current.onAttach?.({
      scrollToEnd: (animated) => view.scrollToEnd(animated),
      scrollToItem: (index, key, from, animated) => view.scrollToItem(index, key, from, animated),
    });
    return () => {
      detach?.();
      view.setOnScrollStateChange(undefined);
    };
  });
  return <NativeKeyboardInset ref={attach} {...nativeProps} />;
}
