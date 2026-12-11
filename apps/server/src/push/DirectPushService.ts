// @effect-diagnostics nodeBuiltinImport:off -- Persists small direct-push token registry atomically beside stateDir.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  type DirectPushApsEnvironment,
  type DirectPushDeliveryOutcome,
  type DirectPushDeviceSummary,
  type DirectPushPlatform,
  type DirectPushRegisterDeviceRequest,
  type DirectPushRegisterDeviceResponse,
  type DirectPushStatusResponse,
  type DirectPushTestRequest,
  type DirectPushTestResponse,
  type EnvironmentId,
  isListedThreadLineage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import { monitorHoldsWakeCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { isSnoozed } from "../orchestration-v2/ThreadSettlementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked } from "../serverActivation.ts";
import {
  buildDirectApnsAlertPayload,
  buildDirectApnsClearPayload,
  createNodeDirectApnsTransport,
  type DirectApnsConfig,
  type DirectApnsTransport,
  directPushCollapseId,
  loadDirectApnsConfig,
} from "./DirectApnsClient.ts";

export type DirectPushAlertKind = "completion" | "approval" | "input" | "failure";

interface StoredDirectPushDevice {
  readonly deviceId: string;
  readonly label: string;
  readonly platform: DirectPushPlatform;
  readonly bundleId: string;
  readonly apsEnvironment: DirectPushApsEnvironment;
  readonly pushToken: string;
  readonly notificationsEnabled: boolean;
  readonly notifyOnCompletion: boolean;
  readonly notifyOnApproval: boolean;
  readonly notifyOnInput: boolean;
  readonly notifyOnFailure: boolean;
  readonly updatedAt: string;
  readonly lastSuccessAt: string | null;
  readonly lastError: string | null;
}

export interface StoredThreadAlert {
  readonly threadId: string;
  readonly kind: DirectPushAlertKind;
  readonly alertKey: string;
  readonly collapseId: string;
  readonly notifiedAtMs: number;
  readonly completedAtMs: number | null;
}

interface PersistedDirectPushState {
  readonly version: 1;
  readonly devices: Record<string, StoredDirectPushDevice>;
  readonly activeAlerts: Record<string, StoredThreadAlert>;
  readonly lastNotifiedKeyByThread: Record<string, string>;
}

const EMPTY_STATE: PersistedDirectPushState = {
  version: 1,
  devices: {},
  activeAlerts: {},
  lastNotifiedKeyByThread: {},
};

const MAX_REMEMBERED_KEYS = 500;
const MAX_PREVIEW_CHARS = 120;

export interface DirectPushEvaluationResult {
  readonly action: "none" | "alert" | "clear";
  readonly alert?: {
    readonly kind: DirectPushAlertKind;
    readonly alertKey: string;
    readonly title: string;
    readonly subtitle: string | null;
    readonly body: string;
    readonly completedAtMs: number | null;
  };
}

function toEpochMs(value: DateTime.Utc | null | undefined): number | null {
  return value == null ? null : DateTime.toEpochMillis(value);
}

function truncateText(value: string, maxLength: number): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

function isThreadReadForAlert(
  shell: OrchestrationV2ThreadShell,
  existingAlert: StoredThreadAlert,
): boolean {
  const lastVisitedAtMs = toEpochMs(shell.lastVisitedAt);
  if (lastVisitedAtMs === null) return false;
  if (existingAlert.completedAtMs !== null && lastVisitedAtMs >= existingAlert.completedAtMs) {
    return true;
  }
  return lastVisitedAtMs >= existingAlert.notifiedAtMs;
}

function isThreadSnoozedForCompletion(
  shell: OrchestrationV2ThreadShell,
  completedAtMs: number | null,
  nowMs: number,
): boolean {
  if (isSnoozed(shell, nowMs)) return true;
  if (completedAtMs === null) return false;
  const snoozedAtMs = toEpochMs(shell.snoozedAt);
  if (snoozedAtMs !== null && completedAtMs < snoozedAtMs) return false;
  return isSnoozed(shell, completedAtMs);
}

/**
 * Pure decision function for direct APNs notifications and cross-device read cleanup.
 */
function evaluateDirectPushThread(input: {
  readonly shell: OrchestrationV2ThreadShell | null;
  readonly projectTitle: string | null;
  readonly existingAlert: StoredThreadAlert | null;
  readonly lastNotifiedAlertKey: string | null;
  readonly startedAtMs: number;
  readonly nowMs: number;
}): DirectPushEvaluationResult {
  const { shell, existingAlert } = input;
  if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) {
    return existingAlert ? { action: "clear" } : { action: "none" };
  }
  if (!isListedThreadLineage(shell.lineage)) {
    return existingAlert ? { action: "clear" } : { action: "none" };
  }
  if (shell.settledOverride === "settled") {
    return existingAlert ? { action: "clear" } : { action: "none" };
  }

  const threadTitle = shell.title.trim() || "Untitled thread";
  const subtitle = input.projectTitle?.trim() || null;

  // 1. Live pending approvals / user input requests take precedence.
  const pendingReq = shell.pendingRuntimeRequest;
  if (pendingReq !== null) {
    const isInput = pendingReq.kind === "user_input";
    const kind: DirectPushAlertKind = isInput ? "input" : "approval";
    const alertKey = `${kind}:${pendingReq.id}`;
    if (input.lastNotifiedAlertKey === alertKey) {
      return { action: "none" };
    }
    return {
      action: "alert",
      alert: {
        kind,
        alertKey,
        title: isInput ? "Input needed" : "Approval needed",
        subtitle,
        body: truncateText(threadTitle, MAX_PREVIEW_CHARS),
        completedAtMs: null,
      },
    };
  }
  if (shell.hasActionableProposedPlan && shell.status !== "running") {
    const alertKey = `input:plan:${shell.latestRunId ?? shell.id}`;
    if (input.lastNotifiedAlertKey === alertKey) {
      return { action: "none" };
    }
    return {
      action: "alert",
      alert: {
        kind: "input",
        alertKey,
        title: "Plan ready for review",
        subtitle,
        body: truncateText(threadTitle, MAX_PREVIEW_CHARS),
        completedAtMs: null,
      },
    };
  }

  // 2. If the thread is actively working again, clear any prior completion/attention alert.
  if (shell.status === "running" || shell.status === "preparing" || shell.status === "starting") {
    return existingAlert ? { action: "clear" } : { action: "none" };
  }

  // 3. If an existing alert was read (on any device) or its attention request cleared, clean up!
  if (existingAlert !== null) {
    if (existingAlert.kind === "approval" || existingAlert.kind === "input") {
      // Request is no longer pending; check if the thread immediately reached a new terminal state below.
      if (shell.status !== "completed" && shell.status !== "failed") {
        return { action: "clear" };
      }
    } else if (isThreadReadForAlert(shell, existingAlert)) {
      return { action: "clear" };
    }
  }

  // 4. Terminal states: completion or failure.
  const completedAtMs = toEpochMs(shell.latestRunCompletedAt);
  const lastVisitedAtMs = toEpochMs(shell.lastVisitedAt);
  const alreadyRead =
    completedAtMs !== null && lastVisitedAtMs !== null && lastVisitedAtMs >= completedAtMs;

  if (shell.status === "failed" && shell.latestRunStopRequested !== true) {
    const runId = shell.latestRunId ?? String(completedAtMs ?? input.nowMs);
    const alertKey = `failure:${runId}`;
    if (alreadyRead) {
      return existingAlert ? { action: "clear" } : { action: "none" };
    }
    if (completedAtMs !== null && completedAtMs < input.startedAtMs) {
      return existingAlert && isThreadReadForAlert(shell, existingAlert)
        ? { action: "clear" }
        : { action: "none" };
    }
    if (input.lastNotifiedAlertKey === alertKey) {
      return { action: "none" };
    }
    return {
      action: "alert",
      alert: {
        kind: "failure",
        alertKey,
        title: "Thread failed",
        subtitle,
        body: truncateText(threadTitle, MAX_PREVIEW_CHARS),
        completedAtMs,
      },
    };
  }

  if (
    shell.status === "completed" &&
    shell.latestRunStopRequested !== true &&
    !monitorHoldsWakeCompletion(shell)
  ) {
    if (isThreadSnoozedForCompletion(shell, completedAtMs, input.nowMs)) {
      return existingAlert ? { action: "clear" } : { action: "none" };
    }
    if (alreadyRead) {
      return existingAlert ? { action: "clear" } : { action: "none" };
    }
    if (completedAtMs === null || completedAtMs < input.startedAtMs) {
      return existingAlert && isThreadReadForAlert(shell, existingAlert)
        ? { action: "clear" }
        : { action: "none" };
    }
    const runId = shell.latestRunId ?? String(completedAtMs);
    const alertKey = `completion:${runId}`;
    if (input.lastNotifiedAlertKey === alertKey) {
      return { action: "none" };
    }
    const preview = shell.latestVisibleMessage?.text?.trim();
    const body = preview
      ? truncateText(`${threadTitle}: ${preview}`, MAX_PREVIEW_CHARS)
      : truncateText(threadTitle, MAX_PREVIEW_CHARS);
    return {
      action: "alert",
      alert: {
        kind: "completion",
        alertKey,
        title: "Thread completed",
        subtitle,
        body,
        completedAtMs,
      },
    };
  }

  if (existingAlert !== null && isThreadReadForAlert(shell, existingAlert)) {
    return { action: "clear" };
  }

  return { action: "none" };
}

function shouldObserveEvent(event: Pick<OrchestrationV2DomainEvent, "type">): boolean {
  switch (event.type) {
    case "run.created":
    case "run.updated":
    case "runtime-request.updated":
    case "subagent.updated":
    case "turn-item.updated":
    case "thread.visited":
    case "thread.visit-recorded":
    case "thread.archived":
    case "thread.deleted":
    case "thread.settled":
    case "thread.snoozed":
      return true;
    default:
      return false;
  }
}

function deviceWantsAlertKind(device: StoredDirectPushDevice, kind: DirectPushAlertKind): boolean {
  if (!device.notificationsEnabled) return false;
  switch (kind) {
    case "completion":
      return device.notifyOnCompletion;
    case "approval":
      return device.notifyOnApproval;
    case "input":
      return device.notifyOnInput;
    case "failure":
      return device.notifyOnFailure;
  }
}

function readPersistedState(statePath: string): PersistedDirectPushState {
  if (!NodeFS.existsSync(statePath)) return EMPTY_STATE;
  try {
    const parsed = JSON.parse(
      NodeFS.readFileSync(statePath, "utf8"),
    ) as Partial<PersistedDirectPushState>;
    return {
      version: 1,
      devices: parsed.devices && typeof parsed.devices === "object" ? parsed.devices : {},
      activeAlerts:
        parsed.activeAlerts && typeof parsed.activeAlerts === "object" ? parsed.activeAlerts : {},
      lastNotifiedKeyByThread:
        parsed.lastNotifiedKeyByThread && typeof parsed.lastNotifiedKeyByThread === "object"
          ? parsed.lastNotifiedKeyByThread
          : {},
    };
  } catch {
    return EMPTY_STATE;
  }
}

function writePersistedState(statePath: string, state: PersistedDirectPushState): void {
  try {
    NodeFS.mkdirSync(NodePath.dirname(statePath), { recursive: true });
    const tempPath = `${statePath}.tmp.${process.pid}`;
    NodeFS.writeFileSync(tempPath, `${JSON.stringify(state, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    NodeFS.renameSync(tempPath, statePath);
  } catch {
    // Non-fatal persistence failure; state remains in memory
  }
}

export class DirectPushService extends Context.Service<
  DirectPushService,
  {
    readonly registerDevice: (
      input: DirectPushRegisterDeviceRequest,
    ) => Effect.Effect<DirectPushRegisterDeviceResponse>;
    readonly unregisterDevice: (deviceId: string) => Effect.Effect<void>;
    readonly getStatus: Effect.Effect<DirectPushStatusResponse>;
    readonly sendTest: (input: DirectPushTestRequest) => Effect.Effect<DirectPushTestResponse>;
    readonly processThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly drain: Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/push/DirectPushService") {}

export interface DirectPushServiceOptions {
  readonly transport?: DirectApnsTransport;
  readonly loadConfig?: (stateDir: string) => DirectApnsConfig | null;
  readonly startedAtMs?: number;
}

export const makeWithOptions = Effect.fn("DirectPushService.makeWithOptions")(function* (
  options: DirectPushServiceOptions = {},
) {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;

  const transport = options.transport ?? createNodeDirectApnsTransport();
  const resolveApnsConfig = () =>
    (options.loadConfig ?? loadDirectApnsConfig)(serverConfig.stateDir);
  const statePath = NodePath.join(serverConfig.stateDir, "direct-push-state.json");
  const startedAtMs = options.startedAtMs ?? (yield* DateTime.now).epochMilliseconds;

  let state: PersistedDirectPushState = readPersistedState(statePath);
  const saveState = () => {
    const entries = Object.entries(state.lastNotifiedKeyByThread);
    if (entries.length > MAX_REMEMBERED_KEYS) {
      state = {
        ...state,
        lastNotifiedKeyByThread: Object.fromEntries(entries.slice(-MAX_REMEMBERED_KEYS)),
      };
    }
    writePersistedState(statePath, state);
  };

  const sendToDeviceWithAutoEnv = Effect.fn("DirectPushService.sendToDevice")(function* (input: {
    readonly config: DirectApnsConfig;
    readonly device: StoredDirectPushDevice;
    readonly pushType: "alert" | "background";
    readonly priority: "5" | "10";
    readonly collapseId?: string;
    readonly payload: Record<string, unknown>;
  }): Effect.fn.Return<DirectPushDeliveryOutcome> {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    let usedEnvironment: DirectPushApsEnvironment = input.device.apsEnvironment;
    let result = yield* Effect.promise(() =>
      transport.send({
        config: input.config,
        apsEnvironment: usedEnvironment,
        bundleId: input.device.bundleId,
        deviceToken: input.device.pushToken,
        pushType: input.pushType,
        priority: input.priority,
        ...(input.collapseId ? { collapseId: input.collapseId } : {}),
        payload: input.payload,
      }),
    );

    // Automatically heal sandbox <-> production mismatch (e.g. Release builds signed with Development profile).
    if (!result.ok && result.status === 400 && result.reason === "BadDeviceToken") {
      const alternate: DirectPushApsEnvironment =
        usedEnvironment === "sandbox" ? "production" : "sandbox";
      const retryResult = yield* Effect.promise(() =>
        transport.send({
          config: input.config,
          apsEnvironment: alternate,
          bundleId: input.device.bundleId,
          deviceToken: input.device.pushToken,
          pushType: input.pushType,
          priority: input.priority,
          ...(input.collapseId ? { collapseId: input.collapseId } : {}),
          payload: input.payload,
        }),
      );
      if (retryResult.ok) {
        usedEnvironment = alternate;
        result = retryResult;
      }
    }

    const currentDevice = state.devices[input.device.deviceId];
    if (currentDevice) {
      if (!result.ok && result.status === 410) {
        const { [input.device.deviceId]: _removed, ...restDevices } = state.devices;
        state = { ...state, devices: restDevices };
        saveState();
      } else {
        state = {
          ...state,
          devices: {
            ...state.devices,
            [input.device.deviceId]: {
              ...currentDevice,
              apsEnvironment: usedEnvironment,
              lastSuccessAt: result.ok ? nowIso : currentDevice.lastSuccessAt,
              lastError: result.ok
                ? null
                : `${result.status}:${result.reason ?? "apns_delivery_failed"}`,
            },
          },
        };
        saveState();
      }
    }

    return {
      deviceId: input.device.deviceId,
      label: input.device.label,
      platform: input.device.platform,
      apsEnvironment: usedEnvironment,
      ok: result.ok,
      status: result.status,
      reason: result.reason,
      apnsId: result.apnsId,
    };
  });

  const fanOutAlert = Effect.fn("DirectPushService.fanOutAlert")(function* (input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly kind: DirectPushAlertKind;
    readonly title: string;
    readonly subtitle: string | null;
    readonly body: string;
    readonly collapseId: string;
    readonly badge: number;
  }) {
    const config = resolveApnsConfig();
    if (!config) return [] as ReadonlyArray<DirectPushDeliveryOutcome>;
    const targets = Object.values(state.devices).filter((device) =>
      deviceWantsAlertKind(device, input.kind),
    );
    if (targets.length === 0) return [] as ReadonlyArray<DirectPushDeliveryOutcome>;
    const payload = buildDirectApnsAlertPayload({
      environmentId: input.environmentId,
      threadId: input.threadId,
      title: input.title,
      subtitle: input.subtitle,
      body: input.body,
      badge: input.badge,
      deepLink: `/threads/${encodeURIComponent(input.environmentId)}/${encodeURIComponent(input.threadId)}`,
      collapseId: input.collapseId,
    });
    return yield* Effect.forEach(
      targets,
      (device) =>
        sendToDeviceWithAutoEnv({
          config,
          device,
          pushType: "alert",
          priority: "10",
          collapseId: input.collapseId,
          payload,
        }),
      { concurrency: 4 },
    );
  });

  const fanOutClear = Effect.fn("DirectPushService.fanOutClear")(function* (input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly collapseId: string;
    readonly badge: number;
  }) {
    const config = resolveApnsConfig();
    if (!config) return [] as ReadonlyArray<DirectPushDeliveryOutcome>;
    const targets = Object.values(state.devices).filter((device) => device.notificationsEnabled);
    if (targets.length === 0) return [] as ReadonlyArray<DirectPushDeliveryOutcome>;
    const payload = buildDirectApnsClearPayload({
      environmentId: input.environmentId,
      threadId: input.threadId,
      badge: input.badge,
      collapseId: input.collapseId,
    });
    return yield* Effect.forEach(
      targets,
      (device) =>
        sendToDeviceWithAutoEnv({
          config,
          device,
          pushType: "background",
          priority: "5",
          payload,
        }),
      { concurrency: 4 },
    );
  });

  const processThreadUnsafe = Effect.fn("DirectPushService.processThread")(function* (
    threadId: ThreadId,
  ) {
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    const projectSnapshot = yield* projects.snapshot.pipe(
      Effect.orElseSucceed(() => ({ projects: [] })),
    );
    const projectTitle =
      shell === null
        ? null
        : (projectSnapshot.projects.find((p) => p.id === shell.projectId)?.title ?? null);

    const nowMs = (yield* DateTime.now).epochMilliseconds;
    const existingAlert = state.activeAlerts[threadId] ?? null;
    const lastNotifiedAlertKey = state.lastNotifiedKeyByThread[threadId] ?? null;
    const decision = evaluateDirectPushThread({
      shell,
      projectTitle,
      existingAlert,
      lastNotifiedAlertKey,
      startedAtMs,
      nowMs,
    });

    if (decision.action === "none") return;

    const environmentId = yield* serverEnvironment.getEnvironmentId;
    const collapseId = directPushCollapseId(environmentId, threadId);

    if (decision.action === "clear") {
      if (!existingAlert) return;
      const { [threadId]: _cleared, ...remainingAlerts } = state.activeAlerts;
      state = { ...state, activeAlerts: remainingAlerts };
      saveState();
      const badge = Object.keys(state.activeAlerts).length;
      const outcomes = yield* fanOutClear({
        environmentId,
        threadId,
        collapseId: existingAlert.collapseId,
        badge,
      });
      yield* Effect.logDebug("direct APNs read cleanup delivered", {
        threadId,
        badge,
        delivered: outcomes.filter((o) => o.ok).length,
        failed: outcomes.filter((o) => !o.ok).length,
      });
      return;
    }

    if (decision.action === "alert" && decision.alert) {
      const alertRecord: StoredThreadAlert = {
        threadId,
        kind: decision.alert.kind,
        alertKey: decision.alert.alertKey,
        collapseId,
        notifiedAtMs: nowMs,
        completedAtMs: decision.alert.completedAtMs,
      };
      state = {
        ...state,
        activeAlerts: {
          ...state.activeAlerts,
          [threadId]: alertRecord,
        },
        lastNotifiedKeyByThread: {
          ...state.lastNotifiedKeyByThread,
          [threadId]: decision.alert.alertKey,
        },
      };
      saveState();
      const badge = Object.keys(state.activeAlerts).length;
      const outcomes = yield* fanOutAlert({
        environmentId,
        threadId,
        kind: decision.alert.kind,
        title: decision.alert.title,
        subtitle: decision.alert.subtitle,
        body: decision.alert.body,
        collapseId,
        badge,
      });
      yield* Effect.logInfo("direct APNs alert delivered", {
        threadId,
        kind: decision.alert.kind,
        badge,
        delivered: outcomes.filter((o) => o.ok).length,
        failed: outcomes.filter((o) => !o.ok).length,
      });
    }
  });

  const worker = yield* makeDrainableWorker((threadId: ThreadId) =>
    processThreadUnsafe(threadId).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("direct push thread processing failed", {
              threadId,
              cause: Cause.pretty(cause),
            }),
      ),
    ),
  );

  const registerDevice = Effect.fn("DirectPushService.registerDevice")(function* (
    input: DirectPushRegisterDeviceRequest,
  ): Effect.fn.Return<DirectPushRegisterDeviceResponse> {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const existing = state.devices[input.deviceId];
    // Deduplicate if the exact same APNs push token was re-registered under a new deviceId (e.g. reinstall).
    const nextDevices: Record<string, StoredDirectPushDevice> = {};
    for (const [id, dev] of Object.entries(state.devices)) {
      if (id !== input.deviceId && dev.pushToken === input.pushToken) continue;
      nextDevices[id] = dev;
    }
    nextDevices[input.deviceId] = {
      deviceId: input.deviceId,
      label: input.label,
      platform: input.platform,
      bundleId: input.bundleId,
      apsEnvironment: input.apsEnvironment,
      pushToken: input.pushToken,
      notificationsEnabled: input.notificationsEnabled,
      notifyOnCompletion: input.notifyOnCompletion ?? true,
      notifyOnApproval: input.notifyOnApproval ?? true,
      notifyOnInput: input.notifyOnInput ?? true,
      notifyOnFailure: input.notifyOnFailure ?? true,
      updatedAt: nowIso,
      lastSuccessAt: existing?.lastSuccessAt ?? null,
      lastError: existing?.pushToken === input.pushToken ? (existing?.lastError ?? null) : null,
    };
    state = { ...state, devices: nextDevices };
    saveState();
    const apnsConfig = resolveApnsConfig();
    yield* Effect.logInfo("registered direct APNs push device", {
      deviceId: input.deviceId,
      label: input.label,
      platform: input.platform,
      apsEnvironment: input.apsEnvironment,
      apnsConfigured: apnsConfig !== null,
    });
    return {
      ok: true as const,
      apnsConfigured: apnsConfig !== null,
      deviceCount: Object.keys(state.devices).length,
    };
  });

  const unregisterDevice = (deviceId: string): Effect.Effect<void> =>
    Effect.sync(() => {
      if (!(deviceId in state.devices)) return;
      const { [deviceId]: _removed, ...rest } = state.devices;
      state = { ...state, devices: rest };
      saveState();
    });

  const getStatus: Effect.Effect<DirectPushStatusResponse> = Effect.gen(function* () {
    const config = resolveApnsConfig();
    const environmentId = yield* serverEnvironment.getEnvironmentId;
    const devices: Array<DirectPushDeviceSummary> = Object.values(state.devices).map((dev) => ({
      deviceId: dev.deviceId,
      label: dev.label,
      platform: dev.platform,
      bundleId: dev.bundleId,
      apsEnvironment: dev.apsEnvironment,
      notificationsEnabled: dev.notificationsEnabled,
      updatedAt: dev.updatedAt,
      lastSuccessAt: dev.lastSuccessAt,
      lastError: dev.lastError,
    }));
    return {
      apnsConfigured: config !== null,
      environmentId,
      teamId: config?.teamId ?? null,
      keyId: config?.keyId ?? null,
      activeAlertCount: Object.keys(state.activeAlerts).length,
      devices,
    };
  });

  const sendTest = Effect.fn("DirectPushService.sendTest")(function* (
    input: DirectPushTestRequest,
  ): Effect.fn.Return<DirectPushTestResponse> {
    const config = resolveApnsConfig();
    if (!config) {
      return { apnsConfigured: false, deliveries: [] };
    }
    const environmentId = yield* serverEnvironment.getEnvironmentId;
    const threadId = (input.threadId ?? ("test-thread" as ThreadId)) as ThreadId;
    const collapseId = directPushCollapseId(environmentId, threadId);
    const deliveries =
      input.kind === "clear"
        ? yield* fanOutClear({
            environmentId,
            threadId,
            collapseId,
            badge: input.badge ?? 0,
          })
        : yield* fanOutAlert({
            environmentId,
            threadId,
            kind: "completion",
            title: input.title ?? "Thread completed",
            subtitle: "T3 Code",
            body: input.body ?? "Direct APNs test notification from your personal Apple key.",
            collapseId,
            badge: input.badge ?? Math.max(1, Object.keys(state.activeAlerts).length),
          });
    return {
      apnsConfigured: true,
      deliveries: [...deliveries],
    };
  });

  const start: DirectPushService["Service"]["start"] = Effect.fn("DirectPushService.start")(
    function* () {
      const config = resolveApnsConfig();
      yield* Effect.logInfo("direct APNs push service started", {
        apnsConfigured: config !== null,
        teamId: config?.teamId ?? null,
        keyId: config?.keyId ?? null,
        registeredDeviceCount: Object.keys(state.devices).length,
        activeAlertCount: Object.keys(state.activeAlerts).length,
      });
      yield* forkParked(
        Stream.runForEach(threads.streamDomainEvents, (event) => {
          if (!shouldObserveEvent(event)) return Effect.void;
          return worker.enqueue(event.threadId);
        }),
      );
    },
  );

  const processThread = Effect.fn("DirectPushService.processThread")(function* (
    threadId: ThreadId,
  ) {
    yield* worker.enqueue(threadId);
    yield* worker.drain;
  });

  return DirectPushService.of({
    registerDevice,
    unregisterDevice,
    getStatus,
    sendTest,
    processThread,
    drain: worker.drain,
    start,
  });
});

export const layer = Layer.effect(DirectPushService, makeWithOptions());
