const shown = new Set<string>();
const listeners = new Set<(threadKey: string) => void>();

/**
 * Captains whose hidden work the user asked to see, by `scopedThreadKey`. For this visit only, so a
 * captain opens clean. The thread sync reads it too: their threads load every row.
 */
export const captainActivityStore = {
  isShown: (threadKey: string): boolean => shown.has(threadKey),
  setShown: (threadKey: string, show: boolean): void => {
    if (shown.has(threadKey) === show) return;
    if (show) shown.add(threadKey);
    else shown.delete(threadKey);
    for (const listener of listeners) listener(threadKey);
  },
  subscribe: (listener: (threadKey: string) => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
