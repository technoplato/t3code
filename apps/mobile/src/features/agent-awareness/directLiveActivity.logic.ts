const LIVE_ACTIVITY_PASS_INTERVAL_MS = 5_000;

/**
 * Most server messages change nothing the card shows. Such a message makes a pass over the card
 * only when one is due for what changes without a message: a token a server lost, a second card,
 * a card that iOS or the user closed.
 */
export function createLiveActivityPassGate() {
  let last: { readonly shown: string; dueAtMs: number } | null = null;
  return {
    begin: (input: {
      readonly cause: "server-message" | "local-change";
      readonly shown: string;
      readonly nowMs: number;
    }): boolean => {
      if (
        input.cause === "server-message" &&
        last?.shown === input.shown &&
        input.nowMs < last.dueAtMs
      ) {
        return false;
      }
      last = { shown: input.shown, dueAtMs: input.nowMs + LIVE_ACTIVITY_PASS_INTERVAL_MS };
      return true;
    },
    /** The first message from this moment on makes a pass, whatever it says. */
    dueBy: (atMs: number): void => {
      if (last !== null) last.dueAtMs = Math.min(last.dueAtMs, atMs);
    },
  };
}
