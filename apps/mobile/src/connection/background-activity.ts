import {
  type ConnectionTarget,
  EnvironmentRegistry,
  setBackgroundUse,
} from "@t3tools/client-runtime/connection";
import {
  BackgroundActivity,
  EnvironmentRpcSubscriptionObserver,
  type EnvironmentRpcSubscriptionObservation,
  request,
} from "@t3tools/client-runtime/rpc";
import type { BackgroundScope, ClientActivityReportInput } from "@t3tools/contracts/background";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AppState } from "react-native";

import { isWorkspaceOverlayRoute } from "../features/layout/workspace-overlay-routes";
import { rootNavigationRef } from "../lib/rootNavigation";
import { uuidv4 } from "../lib/uuid";
import * as MobileStorage from "../persistence/mobile-storage";
import { clientViewFor, observeClientView } from "./client-view";
import { clientViewIdentity } from "./client-view-identity";

export const appState: BackgroundActivity.AppStateSource = {
  current: () => AppState.currentState,
  onChange: (listener) => {
    const subscription = AppState.addEventListener("change", listener);
    return () => subscription.remove();
  },
};

const REPORT_INTERVAL_MS = 25_000;
// Shorter than the interval, so a report that never settles cannot hold up the next one.
const REPORT_TIMEOUT_MS = 15_000;
const LEASE_TTL_MS = 45_000;
const BASELINE_SCOPES: ReadonlyArray<BackgroundScope> = [{ type: "provider-status" }];

interface RetainedScope {
  readonly environmentId: EnvironmentId;
  readonly scope: BackgroundScope;
  refCount: number;
}

const retainedScopes = new Map<string, RetainedScope>();
const scopeListeners = new Set<() => void>();
const mobileVoiceInputActivity = BackgroundActivity.createVoiceInputActivityBridge();

export const setMobileVoiceInputActivity = mobileVoiceInputActivity.update;

function notifyScopeListeners(): void {
  for (const listener of scopeListeners) {
    try {
      listener();
    } catch {}
  }
}

function stableScopeKey(environmentId: EnvironmentId, scope: BackgroundScope): string {
  switch (scope.type) {
    case "server-config":
    case "diagnostics":
      return JSON.stringify([environmentId, scope.type]);
    case "provider-status":
      return JSON.stringify([environmentId, scope.type, scope.instanceId ?? null]);
    case "vcs-status":
    case "git-refs":
      return JSON.stringify([environmentId, scope.type, scope.cwd]);
    case "thread":
      return JSON.stringify([environmentId, scope.type, scope.threadId]);
  }
}

function scopeForSubscription(
  observation: EnvironmentRpcSubscriptionObservation,
): BackgroundScope | null {
  if (observation.method === WS_METHODS.subscribeResourceTelemetry) {
    return { type: "diagnostics" };
  }
  if (observation.method !== WS_METHODS.subscribeVcsStatus) {
    return null;
  }
  const input = observation.input as { readonly cwd?: unknown; readonly includeRemote?: unknown };
  if (input.includeRemote === false) return null;
  return typeof input.cwd === "string" ? { type: "vcs-status", cwd: input.cwd } : null;
}

function retainedMobileBackgroundScopes(
  environmentId: EnvironmentId,
): ReadonlyArray<BackgroundScope> {
  return Array.from(retainedScopes.values(), (entry) =>
    entry.environmentId === environmentId ? entry.scope : null,
  ).filter((scope): scope is BackgroundScope => scope !== null);
}

function observeMobileBackgroundActivitySubscription(
  observation: EnvironmentRpcSubscriptionObservation,
): Effect.Effect<Effect.Effect<void>> {
  const scope = scopeForSubscription(observation);
  if (scope === null) return Effect.succeed(Effect.void);
  return Effect.sync(() => {
    const environmentId = observation.environmentId as EnvironmentId;
    const key = stableScopeKey(environmentId, scope);
    const current = retainedScopes.get(key);
    if (current) {
      current.refCount += 1;
    } else {
      retainedScopes.set(key, { environmentId, scope, refCount: 1 });
      notifyScopeListeners();
    }
    return Effect.sync(() => {
      const retained = retainedScopes.get(key);
      if (!retained) return;
      retained.refCount -= 1;
      if (retained.refCount <= 0) {
        retainedScopes.delete(key);
        notifyScopeListeners();
      }
    });
  });
}

function onRetainedMobileBackgroundScopesChange(listener: () => void): () => void {
  scopeListeners.add(listener);
  return () => {
    scopeListeners.delete(listener);
  };
}

function normalizeAppState(
  state: string | null | undefined,
): NonNullable<ClientActivityReportInput["appState"]> {
  if (state === "active" || state === "inactive" || state === "background") return state;
  return "unknown";
}

function createActivityReport(input: {
  readonly environmentId: EnvironmentId;
  readonly target: ConnectionTarget | undefined;
  readonly clientId: string;
  readonly appState: string | null | undefined;
  readonly observedAtMs: number;
}): ClientActivityReportInput {
  const active = input.appState === "active";
  const view = clientViewFor(input.environmentId);
  const voiceInput = mobileVoiceInputActivity.current();
  return {
    environmentId: input.environmentId,
    clientId: input.clientId,
    clientKind: "mobile",
    visible: active,
    focused: active,
    recentlyInteracted: active,
    appState: normalizeAppState(input.appState),
    scopes: [...BASELINE_SCOPES, ...retainedMobileBackgroundScopes(input.environmentId)],
    ttlMs: LEASE_TTL_MS,
    observedAt: DateTime.makeUnsafe(input.observedAtMs),
    identity: clientViewIdentity(input.target),
    ...(view === undefined ? {} : { view }),
    ...(voiceInput === undefined ? {} : { voiceInput }),
  };
}

let cachedMobileClientId: string | null = null;
export function getCurrentMobileClientId(): string | null {
  return cachedMobileClientId;
}

export const layerObserver = Layer.succeed(
  EnvironmentRpcSubscriptionObserver,
  EnvironmentRpcSubscriptionObserver.of({
    observe: observeMobileBackgroundActivitySubscription,
  }),
);

export const layerReporter = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const clock = yield* Clock.Clock;
    const storage = yield* MobileStorage.MobileStorage;
    const clientId = yield* storage.loadOrCreateAgentAwarenessDeviceId.pipe(
      Effect.map((deviceId) => `mobile-${deviceId}`),
      Effect.orElseSucceed(() => "ephemeral-mobile-client"),
    );
    cachedMobileClientId = clientId;
    const reportRequests = yield* Queue.sliding<void>(1);
    const requestReport = () => Queue.offerUnsafe(reportRequests, undefined);
    // Voice dictation transitions bypass the 250ms debounce so the server records active=true/false immediately.
    const immediateReports = yield* Queue.sliding<void>(1);
    const requestImmediateReport = () => Queue.offerUnsafe(immediateReports, undefined);
    let appState = AppState.currentState;
    let enabledEnvironmentIds: ReadonlyArray<EnvironmentId> = [];

    const syncVoiceBackgroundUse = () => {
      setBackgroundUse(
        "voice-input",
        mobileVoiceInputActivity.current()?.active === true ? enabledEnvironmentIds : [],
      );
    };
    const updateEnabledEnvironments = (
      entries: ReadonlyMap<EnvironmentId, { readonly enabled: boolean }>,
    ) => {
      enabledEnvironmentIds = [...entries.entries()]
        .filter(([, entry]) => entry.enabled)
        .map(([environmentId]) => environmentId);
      syncVoiceBackgroundUse();
    };
    updateEnabledEnvironments(yield* SubscriptionRef.get(registry.entries));

    const report = Effect.gen(function* () {
      const observedAtMs = yield* Clock.currentTimeMillis;
      const entries = yield* SubscriptionRef.get(registry.entries);
      yield* Effect.forEach(
        entries,
        ([environmentId, entry]) =>
          registry
            .run(
              environmentId,
              request(
                WS_METHODS.serverReportClientActivity,
                createActivityReport({
                  environmentId: environmentId as EnvironmentId,
                  target: entry.target,
                  clientId,
                  appState,
                  observedAtMs,
                }),
              ),
            )
            // Not `ignore`: tearing down an environment mid-request interrupts its report,
            // and an interrupt leaking out here would end the reporting loop for good.
            // The timeout covers a live connection that never answers, which would stall it.
            .pipe(Effect.timeout(`${REPORT_TIMEOUT_MS} millis`), Effect.ignoreCause),
        { concurrency: "unbounded", discard: true },
      );
    }).pipe(Effect.withSpan("mobile.backgroundActivity.report"));

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const removeScopeListener = onRetainedMobileBackgroundScopesChange(requestReport);
        const removeVoiceListener = mobileVoiceInputActivity.onChange(() => {
          syncVoiceBackgroundUse();
          requestImmediateReport();
        });
        const clientView = observeClientView({
          windowId: uuidv4(),
          nowMs: () => clock.currentTimeMillisUnsafe(),
          readFocused: () => appState === "active",
          onChange: requestReport,
          overlays: {
            covered: () => {
              const state = rootNavigationRef.isReady() ? rootNavigationRef.getRootState() : null;
              const top = state?.routes[state.index];
              return top !== undefined && isWorkspaceOverlayRoute(top.name);
            },
            onChange: (listener) => rootNavigationRef.addListener("state", listener),
          },
        });
        const subscription = AppState.addEventListener("change", (nextState) => {
          appState = nextState;
          clientView.refresh();
          if (mobileVoiceInputActivity.current()?.active === true) {
            requestImmediateReport();
          } else {
            requestReport();
          }
        });
        return { removeScopeListener, removeVoiceListener, clientView, subscription };
      }),
      ({ removeScopeListener, removeVoiceListener, clientView, subscription }) =>
        Effect.sync(() => {
          setBackgroundUse("voice-input", []);
          removeScopeListener();
          removeVoiceListener();
          clientView.stop();
          subscription.remove();
        }),
    );
    yield* SubscriptionRef.changes(registry.entries).pipe(
      Stream.runForEach((entries) =>
        Effect.sync(() => {
          updateEnabledEnvironments(entries);
          if (mobileVoiceInputActivity.current()?.active === true) {
            requestImmediateReport();
          } else {
            requestReport();
          }
        }),
      ),
      Effect.forkScoped,
    );
    yield* Stream.fromQueue(reportRequests).pipe(
      Stream.debounce("250 millis"),
      Stream.runForEach(() => report),
      Effect.forkScoped,
    );
    yield* Stream.fromQueue(immediateReports).pipe(
      Stream.runForEach(() => report),
      Effect.forkScoped,
    );
    yield* Effect.sync(requestReport).pipe(
      Effect.repeat(Schedule.spaced(`${REPORT_INTERVAL_MS} millis`)),
      Effect.forkScoped,
    );
    yield* Effect.sync(() => {
      if (mobileVoiceInputActivity.current()?.active === true) {
        requestImmediateReport();
      }
    }).pipe(
      Effect.repeat(
        Schedule.spaced(`${BackgroundActivity.VOICE_INPUT_HEARTBEAT_INTERVAL_MS} millis`),
      ),
      Effect.forkScoped,
    );
  }),
);
