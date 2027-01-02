import {
  type ClientViewChange,
  type ClientViewContent,
  type ClientViewOverlays,
  type ClientViewTarget,
  createClientViewController,
} from "@t3tools/client-runtime/client-view";
import type { ClientView } from "@t3tools/contracts/background";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export type { ClientViewOverlays };

export const mobileClientViewController = createClientViewController();

/** Says which thread the focused screen shows until the returned cleanup runs. */
export function viewThread(
  target: ClientViewTarget,
  readContent: () => ClientViewContent,
): () => void {
  return mobileClientViewController.viewThread(target, readContent);
}

/** A touch on the thread screen. A feed that scrolls by itself must not call this. */
export function recordClientViewGesture(): void {
  mobileClientViewController.recordGesture();
}

/** The feed moved, whether a finger or a streaming reply moved it. */
export function touchClientView(): void {
  mobileClientViewController.touch();
}

export function clientViewFor(environmentId: EnvironmentId): ClientView | undefined {
  return mobileClientViewController.viewFor(environmentId);
}

/** Starts tracking; `onChange` runs when `clientViewFor` has news. Returns the stop. */
export function observeClientView(options: {
  /** One per app launch: a phone has one window, and a relaunch is a new one. */
  readonly windowId: string;
  readonly nowMs: () => number;
  readonly readFocused: () => boolean;
  readonly readVisible?: () => boolean;
  readonly onChange: (change: ClientViewChange) => void;
  readonly overlays?: ClientViewOverlays;
}): { readonly refresh: () => void; readonly stop: () => void } {
  const removeChangeListener = mobileClientViewController.onChange(options.onChange);
  const detach = mobileClientViewController.attach({
    windowId: options.windowId,
    nowMs: options.nowMs,
    setTimer: (run, delayMs) => {
      const timer = setTimeout(run, delayMs);
      return () => clearTimeout(timer);
    },
    readFocused: options.readFocused,
    ...(options.readVisible === undefined ? {} : { readVisible: options.readVisible }),
    ...(options.overlays === undefined ? {} : { overlays: options.overlays }),
  });
  return {
    refresh: mobileClientViewController.refresh,
    stop: () => {
      detach();
      removeChangeListener();
    },
  };
}
