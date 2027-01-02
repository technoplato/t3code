import type { ClientViewOverlays } from "@t3tools/client-runtime/client-view";
import type { EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import { BackgroundActivity } from "@t3tools/client-runtime/rpc";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import { AppState } from "react-native";

import { isWorkspaceOverlayRoute } from "../features/layout/workspace-overlay-routes";
import { rootNavigationRef } from "../lib/rootNavigation";
import { uuidv4 } from "../lib/uuid";
import * as MobileStorage from "../persistence/mobile-storage";
import { mobileClientViewController } from "./client-view";
import { clientViewIdentity } from "./client-view-identity";

export const appState: BackgroundActivity.AppStateSource = {
  current: () => AppState.currentState,
  onChange: (listener) => {
    const subscription = AppState.addEventListener("change", listener);
    return () => subscription.remove();
  },
};

const REPORT_INTERVAL_MS = 25_000;
const LEASE_TTL_MS = 45_000;

const mobileVoiceInputActivity = BackgroundActivity.createVoiceInputActivityBridge();

export const setMobileVoiceInputActivity = mobileVoiceInputActivity.update;

let cachedMobileClientId: string | null = null;
export function getCurrentMobileClientId(): string | null {
  return cachedMobileClientId;
}

const clientViewOverlays: ClientViewOverlays = {
  covered: (): boolean => {
    const state = rootNavigationRef.isReady() ? rootNavigationRef.getRootState() : null;
    const top = state?.routes[state.index];
    return top !== undefined && isWorkspaceOverlayRoute(top.name);
  },
  onChange: (listener) => rootNavigationRef.addListener("state", listener),
};

const activity = BackgroundActivity.makeBackgroundActivity({
  clientKind: "mobile",
  clientId: Effect.gen(function* () {
    const storage = yield* MobileStorage.MobileStorage;
    const id = yield* storage.loadOrCreateAgentAwarenessDeviceId.pipe(
      Effect.map((deviceId) => `mobile-${deviceId}`),
      Effect.orElseSucceed(() => "ephemeral-mobile-client"),
    );
    cachedMobileClientId = id;
    return id;
  }),
  appState,
  identity: clientViewIdentity,
  voiceInput: mobileVoiceInputActivity,
  clientView: mobileClientViewController,
  clientViewWindowId: uuidv4,
  clientViewOverlays,
  reportIntervalMs: REPORT_INTERVAL_MS,
  leaseTtlMs: LEASE_TTL_MS,
});

export const layerObserver: Layer.Layer<never> = activity.layerObserver;
export const layerReporter: Layer.Layer<
  never,
  never,
  EnvironmentRegistry.EnvironmentRegistry | MobileStorage.MobileStorage
> = activity.layerReporter;
