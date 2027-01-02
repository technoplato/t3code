import { captainActivityStore } from "@t3tools/client-runtime/state/captain-activity";
import { useSyncExternalStore } from "react";

export const useCaptainActivityShown = (threadKey: string): boolean =>
  useSyncExternalStore(captainActivityStore.subscribe, () =>
    captainActivityStore.isShown(threadKey),
  );
