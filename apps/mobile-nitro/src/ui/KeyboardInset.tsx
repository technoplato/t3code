import { type KeyboardInsetScrollState, KeyboardInsetView } from "app-t3uikit";
import {
  createContext,
  type ReactNode,
  use,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { registerView, type SharedViewProps, viewPropsSetters } from "nitro-ui-renderer";

export type { KeyboardInsetScrollState };

interface KeyboardHeightStore {
  getSnapshot: () => number;
  subscribe: (listener: () => void) => () => void;
  setHeight: (height: number) => void;
}

function createKeyboardHeightStore(): KeyboardHeightStore {
  let height = 0;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => height,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setHeight: (next) => {
      const normalized = Number.isFinite(next) && next > 0 ? next : 0;
      if (normalized === height) return;
      height = normalized;
      for (const listener of listeners) listener();
    },
  };
}

const NOOP_KEYBOARD_HEIGHT_STORE: KeyboardHeightStore = {
  getSnapshot: () => 0,
  subscribe: () => () => {},
  setHeight: () => {},
};

const KeyboardInsetHeightContext = createContext<KeyboardHeightStore>(NOOP_KEYBOARD_HEIGHT_STORE);

/**
 * Live keyboard overlap (in logical pt/dp) inside the nearest `KeyboardInset`. Pass `enabled=false`
 * when not needed so normal resting/short composers pay zero re-renders on keyboard transitions.
 */
export function useKeyboardInsetHeight(enabled: boolean): number {
  const store = use(KeyboardInsetHeightContext);
  const activeStore = enabled ? store : NOOP_KEYBOARD_HEIGHT_STORE;
  return useSyncExternalStore(activeStore.subscribe, activeStore.getSnapshot);
}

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
  const { onScrollStateChange, onAttach, children, ...nativeProps } = props;
  const [keyboardHeightStore] = useState(createKeyboardHeightStore);
  const handlers = useRef({ onScrollStateChange, onAttach });
  useLayoutEffect(() => {
    handlers.current = { onScrollStateChange, onAttach };
  });
  const [attach] = useState(() => (view: KeyboardInsetView | null) => {
    if (view === null) return;
    view.setOnScrollStateChange((state) => handlers.current.onScrollStateChange?.(state));
    view.setOnKeyboardHeightChange((height) => keyboardHeightStore.setHeight(height));
    const detach = handlers.current.onAttach?.({
      scrollToEnd: (animated) => view.scrollToEnd(animated),
      scrollToItem: (index, key, from, animated) => view.scrollToItem(index, key, from, animated),
    });
    return () => {
      detach?.();
      view.setOnScrollStateChange(undefined);
      view.setOnKeyboardHeightChange(undefined);
      keyboardHeightStore.setHeight(0);
    };
  });
  return (
    <KeyboardInsetHeightContext.Provider value={keyboardHeightStore}>
      <NativeKeyboardInset ref={attach} {...nativeProps}>
        {children}
      </NativeKeyboardInset>
    </KeyboardInsetHeightContext.Provider>
  );
}
