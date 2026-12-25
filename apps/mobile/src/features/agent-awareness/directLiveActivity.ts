import type { LiveActivity } from "expo-widgets";
import Constants from "expo-constants";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DirectPushRegisterLiveActivityRequest } from "@t3tools/contracts/directPush";
import {
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  buildDirectLiveActivityAggregate,
  type DirectLiveActivityAggregate,
  subagentUserWait,
  type SubagentRequestAwareness,
} from "@t3tools/shared/agentAwareness";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { createEnvironmentCommand } from "@t3tools/client-runtime/state/runtime";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource as m, msg } from "gt-react-native";
import { AppState, Platform } from "react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import { runtime } from "../../lib/runtime";
import { isRunningOnVision } from "../../native/vision";
import { loadPreferences } from "../../persistence/imperative";
import * as MobileStorage from "../../persistence/mobile-storage";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { environmentProjects } from "../../state/projects";
import { environmentShell } from "../../state/shell";
import type { AgentActivityProps } from "../../widgets/AgentActivity";
import { agentActivityText } from "../../widgets/agentActivityWidgetTimeline";
import { publishAgentActivityWidget } from "../../widgets/publishAgentActivityWidget";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import {
  addAgentLiveActivityPushToStartTokenListener,
  dismissEndedAgentLiveActivities,
  getAgentLiveActivities,
  startAgentLiveActivity,
} from "./agentLiveActivity";
import { getAppleApsEnvironment } from "./applePushNative";
import { supportsAgentAwarenessPush } from "./capabilities";
import { createLiveActivityPassGate } from "./directLiveActivity.logic";
import { resolveAppleDirectPushPlatform } from "./directPush.logic";
import { resolveApsEnvironment } from "./registrationPayload";
import { setDirectLiveActivityArmer } from "./remoteRegistration";

const LIVE_ACTIVITY_STALE_AFTER_MS = 10 * 60_000;
const LIVE_ACTIVITY_DONE_DISMISSAL_MS = 5 * 60_000;
const LIVE_ACTIVITY_ARM_GRACE_MS = 8_000;
const LIVE_ACTIVITY_TOKEN_REREGISTER_MS = 60_000;
const LIVE_ACTIVITY_RETRY_MS = 1_000;

const registerDirectLiveActivityCommand = createEnvironmentCommand(connectionAtomRuntime, {
  label: "directPush.registerLiveActivity",
  execute: (payload: DirectPushRegisterLiveActivityRequest) =>
    executeConnectedEnvironmentHttpRequest({
      group: "directPush",
      method: "POST",
      url: (urls) => urls.registerLiveActivity(),
      timeoutMs: 10_000,
      request: ({ client, headers }) => client.registerLiveActivity({ headers, payload }),
    }),
});

let liveActivitiesEnabled = true;
let observedPushToStartToken: string | null = null;
let armedUntilMs = 0;
let lastLocalPropsSignature: string | null = null;
const passGate = createLiveActivityPassGate();
let lastObservedActivityToken: { readonly activityId: string; readonly token: string } | null =
  null;
const tokenListenersByActivityId = new Map<string, { remove: () => void }>();
const tokenRetryTimersByActivityId = new Map<string, ReturnType<typeof setTimeout>>();
const registeredTokenByEnv = new Map<
  EnvironmentId,
  { readonly token: string; readonly atMs: number }
>();
const threadsByEnv = new Map<EnvironmentId, ReadonlyArray<OrchestrationV2ThreadShell>>();
let notifyDeviceRegistrationChange: (() => void) | null = null;

function canUseDirectAppleLiveActivities(): boolean {
  return Platform.OS === "ios" && supportsAgentAwarenessPush() && !hasCloudPublicConfig();
}

function currentBundleId(): string | undefined {
  const id = Constants.expoConfig?.ios?.bundleIdentifier?.trim();
  return id && id.length > 0 ? id : undefined;
}

function liveActivityStaleDate(): Date {
  return new Date(Date.now() + LIVE_ACTIVITY_STALE_AFTER_MS);
}

function resolveAppleDeviceLabel(): string {
  return (
    Constants.deviceName?.trim() ||
    (isRunningOnVision() ? "visionOS" : Platform.OS === "ios" && Platform.isPad ? "iPad" : "iPhone")
  );
}

async function loadPersistentDeviceId(): Promise<string | null> {
  try {
    return await runtime.runPromise(
      Effect.flatMap(MobileStorage.MobileStorage, (s) => s.loadOrCreateAgentAwarenessDeviceId),
    );
  } catch {
    return null;
  }
}

function localPropsSignature(aggregate: DirectLiveActivityAggregate): string {
  return JSON.stringify({
    activeCount: aggregate.activeCount,
    subtitle: aggregate.subtitle,
    activities: aggregate.activities.map((row) => [
      row.environmentId,
      row.threadId,
      row.phase,
      row.status,
      row.threadTitle,
      row.projectTitle,
    ]),
  });
}

function buildLiveActivityProps(aggregate: DirectLiveActivityAggregate): AgentActivityProps {
  const bundleId = currentBundleId();
  return {
    text: agentActivityText(Math.max(aggregate.activeCount, aggregate.activities.length), m),
    title: aggregate.title,
    subtitle: aggregate.subtitle,
    activeCount: aggregate.activeCount,
    updatedAt: aggregate.updatedAt,
    ...(bundleId ? { urlScheme: bundleId } : {}),
    activities: aggregate.activities,
  };
}

function collectPendingSubagentWaits(
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
): ReadonlyMap<ThreadId, SubagentRequestAwareness> {
  const byId = new Map<ThreadId, OrchestrationV2ThreadShell>(shells.map((s) => [s.id, s]));
  const result = new Map<ThreadId, SubagentRequestAwareness>();

  for (const shell of shells) {
    if (shell.archivedAt !== null || shell.deletedAt !== null) continue;
    if (subagentUserWait(shell) === null) continue;
    const requestId = shell.pendingRuntimeRequest?.id;
    if (!requestId) continue;

    const seen = new Set<ThreadId>([shell.id]);
    let current: OrchestrationV2ThreadShell | undefined = shell;
    while (
      current &&
      (current.lineage.relationshipToParent === "subagent" || current.lineage.sideChat === true)
    ) {
      const parentId = current.lineage.parentThreadId;
      if (!parentId || seen.has(parentId)) {
        current = undefined;
        break;
      }
      seen.add(parentId);
      current = byId.get(parentId);
    }
    if (!current || !isListedThreadLineage(current.lineage)) continue;

    const existing = result.get(current.id);
    if (!existing || DateTime.isGreaterThan(shell.updatedAt, existing.updatedAt)) {
      result.set(current.id, {
        requestId,
        updatedAt: shell.updatedAt,
        waitsForInput: shell.pendingRuntimeRequest?.kind === "user_input",
      });
    }
  }

  return result;
}

function buildCurrentAggregate(): DirectLiveActivityAggregate {
  const projects = appAtomRegistry.get(environmentProjects.projectsAtom);
  const projectTitleByKey = new Map<string, string>();
  for (const project of projects) {
    projectTitleByKey.set(`${project.environmentId}:${project.id}`, project.title);
  }

  const items: Array<{
    readonly environmentId: EnvironmentId;
    readonly projectTitle: string;
    readonly thread: OrchestrationV2ThreadShell;
    readonly pendingSubagentRequest: SubagentRequestAwareness | null;
  }> = [];

  for (const [environmentId, shells] of threadsByEnv) {
    const subagentWaits = collectPendingSubagentWaits(shells);
    for (const thread of shells) {
      items.push({
        environmentId,
        projectTitle:
          projectTitleByKey.get(`${environmentId}:${thread.projectId as ProjectId}`) ?? "T3 Code",
        thread,
        pendingSubagentRequest: subagentWaits.get(thread.id) ?? null,
      });
    }
  }

  return buildDirectLiveActivityAggregate({
    items,
    nowMs: Date.now(),
    urlScheme: currentBundleId(),
  });
}

function clearTokenRetryTimer(activityId: string): void {
  const timer = tokenRetryTimersByActivityId.get(activityId);
  if (timer) {
    clearTimeout(timer);
    tokenRetryTimersByActivityId.delete(activityId);
  }
}

/** For something iOS or a server refused. */
function retryPassSoon(): void {
  passGate.dueBy(Date.now() + LIVE_ACTIVITY_RETRY_MS);
}

async function pushLiveActivityTokenToConnectedServers(input: {
  readonly activityId?: string;
  readonly token: string | null;
  readonly force?: boolean;
}): Promise<void> {
  if (!canUseDirectAppleLiveActivities()) return;
  const connectedEnvs = appAtomRegistry.get(connectedEnvironmentIdsAtom);
  if (connectedEnvs.length === 0) return;
  const deviceId = await loadPersistentDeviceId();
  if (!deviceId) {
    retryPassSoon();
    return;
  }

  const bundleId = currentBundleId();
  const apsEnvironment =
    getAppleApsEnvironment() ?? resolveApsEnvironment(Constants.expoConfig?.extra?.appVariant);
  const label = resolveAppleDeviceLabel();
  const platform = resolveAppleDirectPushPlatform({
    isVision: isRunningOnVision(),
    isPad: Platform.OS === "ios" && Platform.isPad,
  });
  const nowMs = Date.now();

  const connectedSet = new Set(connectedEnvs);
  for (const envId of registeredTokenByEnv.keys()) {
    if (!connectedSet.has(envId)) {
      registeredTokenByEnv.delete(envId);
    }
  }

  for (const environmentId of connectedEnvs) {
    const previous = registeredTokenByEnv.get(environmentId);
    if (
      !input.force &&
      input.token !== null &&
      previous &&
      previous.token === input.token &&
      nowMs - previous.atMs < LIVE_ACTIVITY_TOKEN_REREGISTER_MS
    ) {
      continue;
    }
    if (!input.force && input.token === null && previous === undefined) {
      continue;
    }

    const payload: DirectPushRegisterLiveActivityRequest = {
      deviceId,
      ...(input.activityId ? { activityId: input.activityId } : {}),
      activityPushToken: input.token,
      ...(bundleId ? { bundleId } : {}),
      apsEnvironment,
      label,
      platform,
    };

    const exit = await Effect.runPromiseExit(
      registerDirectLiveActivityCommand.run(appAtomRegistry, {
        environmentId,
        input: payload,
      }),
    );
    if (Exit.isSuccess(exit)) {
      if (input.token === null) {
        registeredTokenByEnv.delete(environmentId);
      } else {
        registeredTokenByEnv.set(environmentId, { token: input.token, atMs: Date.now() });
      }
    } else {
      retryPassSoon();
    }
  }
}

function observeAndRegisterActivityToken(
  activity: LiveActivity<AgentActivityProps>,
  retryAttempt = 0,
): void {
  const activityId = activity.getId();
  if (!tokenListenersByActivityId.has(activityId)) {
    try {
      const sub = activity.addPushTokenListener((event) => {
        const token = event?.pushToken?.trim();
        if (!token) return;
        clearTokenRetryTimer(activityId);
        lastObservedActivityToken = { activityId, token };
        void pushLiveActivityTokenToConnectedServers({ activityId, token });
      });
      tokenListenersByActivityId.set(activityId, sub);
    } catch {
      // Best-effort listener setup
    }
  }

  void activity
    .getPushToken()
    .then((raw) => {
      const token = typeof raw === "string" ? raw.trim() : "";
      if (token.length > 0) {
        clearTokenRetryTimer(activityId);
        lastObservedActivityToken = { activityId, token };
        void pushLiveActivityTokenToConnectedServers({ activityId, token });
        return;
      }
      // ActivityKit mints the APNs update token asynchronously right after Activity.request().
      if (retryAttempt < 3 && !tokenRetryTimersByActivityId.has(activityId)) {
        const delayMs = retryAttempt === 0 ? 1_200 : retryAttempt === 1 ? 3_500 : 8_000;
        const timer = setTimeout(() => {
          tokenRetryTimersByActivityId.delete(activityId);
          const stillActive = safeGetActivities().find((item) => item.getId() === activityId);
          if (stillActive) {
            observeAndRegisterActivityToken(stillActive, retryAttempt + 1);
          }
        }, delayMs);
        tokenRetryTimersByActivityId.set(activityId, timer);
      }
    })
    .catch(() => {});
}

function safeDismissEnded(): void {
  try {
    dismissEndedAgentLiveActivities();
  } catch {
    // Older native binaries without dismissEnded
  }
}

function safeGetActivities(): Array<LiveActivity<AgentActivityProps>> {
  try {
    return getAgentLiveActivities();
  } catch {
    return [];
  }
}

function cleanupStaleActivityListeners(activeIds: ReadonlySet<string>): void {
  for (const [id, sub] of tokenListenersByActivityId) {
    if (!activeIds.has(id)) {
      sub.remove();
      tokenListenersByActivityId.delete(id);
      clearTokenRetryTimer(id);
    }
  }
}

function endAllLocalLiveActivitiesImmediately(): void {
  safeDismissEnded();
  const activities = safeGetActivities();
  for (const activity of activities) {
    void activity.end("immediate").catch(() => {});
  }
  cleanupStaleActivityListeners(new Set());
  lastLocalPropsSignature = null;
  lastObservedActivityToken = null;
  armedUntilMs = 0;
  void pushLiveActivityTokenToConnectedServers({ token: null, force: true });
}

export function reconcileDirectAppleLiveActivities(
  cause: "server-message" | "local-change" = "local-change",
): void {
  if (!canUseDirectAppleLiveActivities()) return;

  const aggregate = buildCurrentAggregate();
  void publishAgentActivityWidget({ kind: "snapshot", aggregate }).catch(() => {});

  const signature = localPropsSignature(aggregate);
  if (!passGate.begin({ cause, shown: signature, nowMs: Date.now() })) return;

  safeDismissEnded();
  let activities = safeGetActivities();

  if (!liveActivitiesEnabled) {
    if (activities.length > 0 || lastObservedActivityToken !== null) {
      endAllLocalLiveActivitiesImmediately();
    }
    return;
  }

  // Keep strictly one card on the Lock Screen / Dynamic Island.
  if (activities.length > 1) {
    for (const extra of activities.slice(1)) {
      void extra.end("immediate").catch(() => {});
    }
    activities = activities.slice(0, 1);
  }

  const current = activities[0] ?? null;
  cleanupStaleActivityListeners(new Set(current ? [current.getId()] : []));

  if (aggregate.activeCount > 0) {
    armedUntilMs = 0;
    if (current) {
      observeAndRegisterActivityToken(current);
      if (lastLocalPropsSignature !== signature) {
        lastLocalPropsSignature = signature;
        void current
          .update(buildLiveActivityProps(aggregate), liveActivityStaleDate())
          .catch(() => {});
      }
      return;
    }

    // ActivityKit only allows starting a new Live Activity while the app is foregrounded.
    if (AppState.currentState === "active") {
      try {
        const started = startAgentLiveActivity(
          buildLiveActivityProps(aggregate),
          liveActivityStaleDate(),
        );
        if (started) {
          lastLocalPropsSignature = signature;
          observeAndRegisterActivityToken(started);
        } else {
          retryPassSoon();
        }
      } catch {
        // Live Activities disabled in iOS system Settings, unsupported, or the app is not visible yet
        retryPassSoon();
      }
    }
    return;
  }

  // No active agents across any connected environment.
  if (!current) {
    lastLocalPropsSignature = null;
    if (lastObservedActivityToken !== null) {
      lastObservedActivityToken = null;
      void pushLiveActivityTokenToConnectedServers({ token: null });
    }
    return;
  }

  // Give an optimistic arm-on-send a brief grace window for the server's `running` shell to arrive.
  if (Date.now() < armedUntilMs) {
    passGate.dueBy(armedUntilMs);
    observeAndRegisterActivityToken(current);
    return;
  }

  lastLocalPropsSignature = null;
  lastObservedActivityToken = null;
  if (aggregate.activities.length > 0) {
    void current
      .end(
        { after: new Date(Date.now() + LIVE_ACTIVITY_DONE_DISMISSAL_MS) },
        buildLiveActivityProps(aggregate),
      )
      .catch(() => {});
  } else {
    void current.end("immediate").catch(() => {});
  }
  void pushLiveActivityTokenToConnectedServers({ token: null, force: true });
}

export function armDirectAppleLiveActivityForLocalWork(input: {
  readonly environmentId: EnvironmentId;
  readonly threadTitle: string;
  readonly projectTitle: string;
}): void {
  if (!canUseDirectAppleLiveActivities()) return;

  void loadPreferences()
    .catch(() => null)
    .then((preferences) => {
      const enabled = preferences?.liveActivitiesEnabled !== false && liveActivitiesEnabled;
      if (!enabled) return;

      safeDismissEnded();
      const existing = safeGetActivities();
      if (existing.length > 0) {
        armedUntilMs = Date.now() + LIVE_ACTIVITY_ARM_GRACE_MS;
        passGate.dueBy(armedUntilMs);
        observeAndRegisterActivityToken(existing[0]!);
        return;
      }

      const nowIso = new Date(Date.now()).toISOString();
      const bundleId = currentBundleId();
      try {
        const started = startAgentLiveActivity(
          {
            text: agentActivityText(1, m),
            title: "T3 Code",
            subtitle: m(msg("Agent work in progress")),
            activeCount: 1,
            updatedAt: nowIso,
            ...(bundleId ? { urlScheme: bundleId } : {}),
            activities: [
              {
                environmentId: input.environmentId,
                threadId: "",
                projectTitle: input.projectTitle || "T3 Code",
                threadTitle: input.threadTitle || "T3 Code",
                modelTitle: "",
                phase: "starting",
                status: m(msg({ context: "agent status" })`Connecting`),
                updatedAt: nowIso,
                deepLink: "/",
              },
            ],
          },
          liveActivityStaleDate(),
        );
        if (started) {
          armedUntilMs = Date.now() + LIVE_ACTIVITY_ARM_GRACE_MS;
          lastLocalPropsSignature = null;
          passGate.dueBy(0);
          observeAndRegisterActivityToken(started);
        }
      } catch {
        // System Live Activities disabled or unsupported on this device
      }
    });
}

export function getDirectAppleLiveActivitiesEnabled(): boolean {
  return liveActivitiesEnabled;
}

export function getDirectApplePushToStartToken(): string | null {
  return observedPushToStartToken;
}

export function setDirectAppleLiveActivitiesEnabled(enabled: boolean): void {
  liveActivitiesEnabled = enabled;
  if (!enabled) {
    endAllLocalLiveActivitiesImmediately();
  } else {
    reconcileDirectAppleLiveActivities();
  }
  notifyDeviceRegistrationChange?.();
}

export function installDirectAppleLiveActivities(callbacks: {
  readonly onDeviceRegistrationChange: () => void;
}): () => void {
  if (!canUseDirectAppleLiveActivities()) {
    return () => {};
  }

  notifyDeviceRegistrationChange = callbacks.onDeviceRegistrationChange;
  setDirectLiveActivityArmer(armDirectAppleLiveActivityForLocalWork);
  const shellUnsubs = new Map<EnvironmentId, () => void>();

  const unsubPrefs = appAtomRegistry.subscribe(
    mobilePreferencesAtom,
    (result) => {
      if (!AsyncResult.isSuccess(result)) return;
      const nextEnabled = result.value.liveActivitiesEnabled !== false;
      if (nextEnabled !== liveActivitiesEnabled) {
        liveActivitiesEnabled = nextEnabled;
        if (!nextEnabled) {
          endAllLocalLiveActivitiesImmediately();
        } else {
          reconcileDirectAppleLiveActivities();
        }
        notifyDeviceRegistrationChange?.();
      }
    },
    { immediate: true },
  );

  const reconcileWatchers = () => {
    const connectedEnvs = appAtomRegistry.get(connectedEnvironmentIdsAtom);
    const activeSet = new Set(connectedEnvs);
    for (const [envId, unsub] of shellUnsubs) {
      if (!activeSet.has(envId)) {
        unsub();
        shellUnsubs.delete(envId);
        threadsByEnv.delete(envId);
        registeredTokenByEnv.delete(envId);
      }
    }
    for (const envId of connectedEnvs) {
      if (shellUnsubs.has(envId)) continue;
      const unsub = appAtomRegistry.subscribe(
        environmentShell.stateValueAtom(envId),
        (shellState) => {
          if (shellState.status === "live" && Option.isSome(shellState.snapshot)) {
            threadsByEnv.set(envId, shellState.snapshot.value.threads);
            reconcileDirectAppleLiveActivities("server-message");
          }
        },
        { immediate: true },
      );
      shellUnsubs.set(envId, unsub);
    }

    // Re-register any active Live Activity token whenever a new environment connects.
    if (lastObservedActivityToken && connectedEnvs.length > 0 && liveActivitiesEnabled) {
      void pushLiveActivityTokenToConnectedServers({
        activityId: lastObservedActivityToken.activityId,
        token: lastObservedActivityToken.token,
      });
    }
    reconcileDirectAppleLiveActivities();
  };

  const unsubConnected = appAtomRegistry.subscribe(connectedEnvironmentIdsAtom, reconcileWatchers, {
    immediate: true,
  });

  const pushToStartSub = addAgentLiveActivityPushToStartTokenListener((token) => {
    if (observedPushToStartToken === token) return;
    observedPushToStartToken = token;
    notifyDeviceRegistrationChange?.();
  });

  const appStateSub = AppState.addEventListener("change", (nextState) => {
    if (nextState === "active") {
      reconcileDirectAppleLiveActivities();
    }
  });

  return () => {
    setDirectLiveActivityArmer(null);
    notifyDeviceRegistrationChange = null;
    unsubPrefs();
    unsubConnected();
    pushToStartSub.remove();
    appStateSub.remove();
    for (const unsub of shellUnsubs.values()) {
      unsub();
    }
    shellUnsubs.clear();
    threadsByEnv.clear();
    for (const timer of tokenRetryTimersByActivityId.values()) {
      clearTimeout(timer);
    }
    tokenRetryTimersByActivityId.clear();
    for (const sub of tokenListenersByActivityId.values()) {
      sub.remove();
    }
    tokenListenersByActivityId.clear();
  };
}
