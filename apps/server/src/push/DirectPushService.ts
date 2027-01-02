// oxlint-disable effecttsgo/node-builtin-import -- Persists small direct-push token registry atomically beside stateDir.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  DirectPushApsEnvironment,
  DirectPushDeliveryOutcome,
  DirectPushDeviceSummary,
  DirectPushPlatform,
  DirectPushRegisterDeviceRequest,
  DirectPushRegisterDeviceResponse,
  DirectPushRegisterLiveActivityRequest,
  DirectPushRegisterLiveActivityResponse,
  DirectPushStatusResponse,
  DirectPushTestRequest,
  DirectPushTestResponse,
} from "@t3tools/contracts/directPush";
import {
  isListedThreadLineage,
  isProviderNativeSubagentThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  buildDirectLiveActivityAggregate,
  type DirectLiveActivityAggregate,
  isAutomatedQuietCompletion,
  subagentUserWait,
  type SubagentRequestAwareness,
  turnItemCanChangeUserWait,
} from "@t3tools/shared/agentAwareness";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import {
  backgroundWorkNeedsUserAction,
  turnItemUpdateCanEndBackgroundWork,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import type { ActiveShellIndexEntry } from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { isSnoozed } from "../orchestration-v2/ThreadSettlementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  buildDirectApnsAlertPayload,
  buildDirectApnsClearPayload,
  buildDirectApnsLiveActivityEndPayload,
  buildDirectApnsLiveActivityUpdatePayload,
  createNodeDirectApnsTransport,
  type DirectApnsConfig,
  type DirectApnsTransport,
  type DirectPushDelivery,
  directPushCollapseId,
  directPushLiveActivityTopic,
  loadDirectApnsConfig,
  resolveDirectPushDelivery,
} from "./DirectApnsClient.ts";

export type DirectPushAlertKind = "completion" | "approval" | "input" | "failure";

const LIVE_ACTIVITY_STALE_AFTER_SECONDS = 10 * 60;
const LIVE_ACTIVITY_DONE_DISMISSAL_SECONDS = 5 * 60;
const LIVE_ACTIVITY_MAX_DEFERRAL_MS = 10_000;
const LIVE_ACTIVITY_COOLDOWN_MS = 2_500;
const MAX_PUSH_LOG_BYTES = 5 * 1024 * 1024;
const MIN_EXPLICIT_COMPLETION_PREFERENCES_VERSION = 2;

interface StoredDirectPushDevice {
  readonly deviceId: string;
  readonly label: string;
  readonly platform: DirectPushPlatform;
  readonly bundleId: string;
  readonly apsEnvironment: DirectPushApsEnvironment;
  readonly pushToken: string;
  readonly notificationsEnabled: boolean;
  readonly liveActivitiesEnabled: boolean;
  readonly liveActivityToken: string | null;
  readonly liveActivityId: string | null;
  readonly liveActivityPushToStartToken: string | null;
  readonly liveActivityServerActive: boolean;
  readonly liveActivityLastSignature: string | null;
  readonly preferencesVersion: number;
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
    readonly planReady?: boolean;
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
 * What a delegated agent waits on. `subagentUserWait` leaves plain questions to the coordinator,
 * which can be busy or never answer, so here a live question counts too.
 */
function delegatedUserWait(shell: OrchestrationV2ThreadShell) {
  if (
    shell.lineage.relationshipToParent !== "subagent" ||
    // Its provider asks on the parent thread, which already alerts.
    isProviderNativeSubagentThread(shell)
  ) {
    return null;
  }
  const request = shell.pendingRuntimeRequest;
  if (request?.kind === "user_input" && shell.activityRunStatus != null) {
    return { id: request.id, waitsForInput: true };
  }
  return subagentUserWait(shell);
}

/**
 * Deterministic key for a top-level thread's pending background task that requires user action.
 */
function backgroundUserActionKey(shell: OrchestrationV2ThreadShell): string | null {
  let task: { readonly taskId: string; readonly at: string } | null = null;
  for (const candidate of shell.pendingBackgroundTasks ?? []) {
    if (candidate.needsUserAction !== true) continue;
    const at = candidate.needsUserActionAt ?? "";
    if (task === null || at > task.at || (at === task.at && candidate.taskId > task.taskId)) {
      task = { taskId: candidate.taskId, at };
    }
  }
  if (task === null) return null;
  return task.at === "" ? task.taskId : `${task.taskId}@${task.at}`;
}

/**
 * Pure decision function for direct APNs notifications and cross-device read cleanup.
 */
function evaluateDirectPushThread(input: {
  readonly shell: OrchestrationV2ThreadShell | null;
  /** The listed thread a waiting delegated agent works under; null for any other thread. */
  readonly topLevelShell: OrchestrationV2ThreadShell | null;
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
  if (shell.lineage.hidden === true) {
    return existingAlert ? { action: "clear" } : { action: "none" };
  }
  if (!isListedThreadLineage(shell.lineage)) {
    const wait = input.topLevelShell === null ? null : delegatedUserWait(shell);
    if (wait === null || input.topLevelShell === null) {
      return existingAlert ? { action: "clear" } : { action: "none" };
    }
    const kind: DirectPushAlertKind = wait.waitsForInput ? "input" : "approval";
    const alertKey = `${kind}:${wait.id}`;
    if (input.lastNotifiedAlertKey === alertKey) return { action: "none" };
    const parentTitle = input.topLevelShell.title.trim() || "Untitled thread";
    return {
      action: "alert",
      alert: {
        kind,
        alertKey,
        title: wait.waitsForInput ? "Input needed" : "Approval needed",
        subtitle: input.projectTitle?.trim() || null,
        body: truncateText(`${parentTitle}: ${shell.title}`, MAX_PREVIEW_CHARS),
        completedAtMs: null,
      },
    };
  }
  if (shell.settledOverride === "settled") {
    return existingAlert ? { action: "clear" } : { action: "none" };
  }

  const threadTitle = shell.title.trim() || "Untitled thread";
  const subtitle = input.projectTitle?.trim() || null;

  // 1. Live pending approvals / user input requests take precedence.
  // Internal provider auth refreshes and dynamic tool calls are not user approvals.
  const pendingReq =
    shell.pendingRuntimeRequest !== null &&
    shell.pendingRuntimeRequest.kind !== "auth_refresh" &&
    shell.pendingRuntimeRequest.kind !== "dynamic_tool_call"
      ? shell.pendingRuntimeRequest
      : null;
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
  if (backgroundWorkNeedsUserAction(shell.pendingBackgroundTasks ?? [])) {
    const taskKey = backgroundUserActionKey(shell);
    if (taskKey !== null) {
      const alertKey = `input:background:${taskKey}`;
      if (input.lastNotifiedAlertKey === alertKey) {
        return { action: "none" };
      }
      return {
        action: "alert",
        alert: {
          kind: "input",
          alertKey,
          title: "Input needed",
          subtitle,
          body: truncateText(threadTitle, MAX_PREVIEW_CHARS),
          completedAtMs: null,
        },
      };
    }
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
        planReady: true,
      },
    };
  }

  // 2. Working again: an answered request goes, and so does a reply the user has read. An unread
  // one stays, since agents start turns too and the next reply replaces it (same collapse id).
  if (shell.status === "running" || shell.status === "preparing" || shell.status === "starting") {
    if (existingAlert === null) return { action: "none" };
    const isLiveRequest =
      (existingAlert.kind === "approval" || existingAlert.kind === "input") &&
      existingAlert.completedAtMs === null;
    return isLiveRequest || isThreadReadForAlert(shell, existingAlert)
      ? { action: "clear" }
      : { action: "none" };
  }

  // 3. If an existing alert was read (on any device) or its attention request cleared, clean up!
  if (existingAlert !== null) {
    if (
      (existingAlert.kind === "approval" || existingAlert.kind === "input") &&
      existingAlert.completedAtMs === null
    ) {
      // Request is no longer pending; check if the thread immediately reached a new terminal state below.
      if (shell.status !== "completed" && shell.status !== "failed") {
        return { action: "clear" };
      }
    } else if (isThreadReadForAlert(shell, existingAlert)) {
      return { action: "clear" };
    }
  }

  // 4. Terminal states: failure, permission-denied input, or completion.
  const completedAtMs = toEpochMs(shell.latestRunCompletedAt);
  const lastVisitedAtMs = toEpochMs(shell.lastVisitedAt);
  const alreadyRead =
    completedAtMs !== null && lastVisitedAtMs !== null && lastVisitedAtMs >= completedAtMs;

  const suppressMachineFailure =
    shell.delegatedFrom != null ||
    (shell.latestRunHasOutputSchema === true && shell.createdBy !== "user");

  if (
    shell.status === "failed" &&
    shell.latestRunStopRequested !== true &&
    !suppressMachineFailure
  ) {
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
    shell.latestRunPermissionDenied === true &&
    shell.latestRunStopRequested !== true &&
    shell.delegatedFrom == null
  ) {
    if (alreadyRead) {
      return existingAlert ? { action: "clear" } : { action: "none" };
    }
    if (completedAtMs === null || completedAtMs < input.startedAtMs) {
      return existingAlert && isThreadReadForAlert(shell, existingAlert)
        ? { action: "clear" }
        : { action: "none" };
    }
    const runId = shell.latestRunId ?? String(completedAtMs);
    const alertKey = `input:permission-denied:${runId}`;
    if (input.lastNotifiedAlertKey === alertKey) {
      return { action: "none" };
    }
    return {
      action: "alert",
      alert: {
        kind: "input",
        alertKey,
        title: "Input needed",
        subtitle,
        body: truncateText(threadTitle, MAX_PREVIEW_CHARS),
        completedAtMs,
      },
    };
  }

  if (shell.status === "completed" && !isAutomatedQuietCompletion(shell)) {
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

  // Preserve any older unread completion/failure alert when a later turn is suppressed
  // as quiet/automated; only clear alerts that were read or live requests that are now resolved.
  if (
    existingAlert !== null &&
    (isThreadReadForAlert(shell, existingAlert) ||
      ((existingAlert.kind === "approval" || existingAlert.kind === "input") &&
        existingAlert.completedAtMs === null))
  ) {
    return { action: "clear" };
  }

  return { action: "none" };
}

function shouldObserveEvent(event: OrchestrationV2DomainEvent): boolean {
  switch (event.type) {
    case "thread.created":
    case "run.created":
    case "run.updated":
    case "runtime-request.updated":
    case "subagent.updated":
    case "provider-thread.updated":
    case "thread.metadata-updated":
    case "thread.visited":
    case "thread.visit-recorded":
    case "thread.archived":
    case "thread.deleted":
    case "thread.settled":
    case "thread.snoozed":
      return true;
    case "plan.updated":
      return event.payload.kind === "proposed_plan";
    case "turn-item.updated":
      return (
        turnItemCanChangeUserWait(event.payload) ||
        turnItemUpdateCanEndBackgroundWork(event.payload)
      );
    default:
      return false;
  }
}

/**
 * Runs a key once however often it was queued while it waited: `process` reads the state as it is
 * then, so one pass covers every event before it.
 */
const makeMergingWorker = Effect.fnUntraced(function* <K, R>(
  process: (key: K, othersWait: () => boolean) => Effect.Effect<void, never, R>,
) {
  const queued = new Set<K>();
  const worker = yield* makeDrainableWorker((key: K) => {
    queued.delete(key);
    return process(key, () => queued.size > 0);
  });
  // Uninterruptible: a key marked queued but never offered would never run again.
  const enqueue = (key: K): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (queued.has(key)) return Effect.void;
      queued.add(key);
      return Effect.asVoid(worker.enqueue(key));
    }).pipe(Effect.uninterruptible);
  return { enqueue, drain: worker.drain };
});

function liveActivityAggregateSignature(aggregate: DirectLiveActivityAggregate): string {
  return JSON.stringify({
    activeCount: aggregate.activeCount,
    subtitle: aggregate.subtitle,
    activities: aggregate.activities.map((row) => [
      row.threadId,
      row.phase,
      row.status,
      row.threadTitle,
      row.projectTitle,
    ]),
  });
}

type LiveActivityChange = "first" | "count" | "rows" | "order" | "status" | "title" | "none";

/** What the panel shows differently from the last update it was sent. */
function liveActivityChanges(
  previousSignature: string | null,
  aggregate: DirectLiveActivityAggregate,
): ReadonlyArray<LiveActivityChange> {
  if (previousSignature === null) return ["first"];
  let previous: { readonly activeCount: number; readonly activities: ReadonlyArray<Array<string>> };
  try {
    previous = JSON.parse(previousSignature);
  } catch {
    return ["first"];
  }
  const changes: Array<LiveActivityChange> = [];
  if (previous.activeCount !== aggregate.activeCount) changes.push("count");
  const before = new Map(previous.activities.map((row) => [row[0], row]));
  const kept = aggregate.activities.filter((row) => before.has(row.threadId));
  if (kept.length !== aggregate.activities.length || kept.length !== before.size) {
    changes.push("rows");
  }
  const keptIds = new Set<string>(kept.map((row) => row.threadId));
  const keptBefore = previous.activities.filter((row) => keptIds.has(row[0]!));
  if (kept.some((row, index) => row.threadId !== keptBefore[index]?.[0])) changes.push("order");
  if (
    kept.some((row) => {
      const old = before.get(row.threadId)!;
      return old[1] !== row.phase || old[2] !== row.status;
    })
  ) {
    changes.push("status");
  }
  if (
    kept.some((row) => {
      const old = before.get(row.threadId)!;
      return old[3] !== row.threadTitle || old[4] !== row.projectTitle;
    })
  ) {
    changes.push("title");
  }
  return changes.length === 0 ? ["none"] : changes;
}

function collectPendingSubagentRequestsByTopLevelThread(
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
): ReadonlyMap<ThreadId, SubagentRequestAwareness> {
  const byId = new Map<ThreadId, OrchestrationV2ThreadShell>(shells.map((s) => [s.id, s]));
  const result = new Map<ThreadId, SubagentRequestAwareness>();

  for (const shell of shells) {
    if (shell.archivedAt !== null || shell.deletedAt !== null) continue;
    if (shell.lineage.hidden === true) continue;
    if (subagentUserWait(shell) === null) continue;
    const requestId = shell.pendingRuntimeRequest?.id;
    if (!requestId) continue;

    // Walk up subagent/side-chat ancestors to the top-level listed thread.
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

/**
 * The threads the Live Activity can draw: live/waiting threads (`mayBeLive`), unsettled threads
 * with an active proposed plan (`hasActionableProposedPlan`), threads currently tracked on the
 * Live Activity (so a live -> completed transition still sends a clean Done/end update), and any
 * ancestors a waiting child is shown under. Idle historical threads are skipped.
 */
function liveActivityThreadIds(
  index: ReadonlyArray<ActiveShellIndexEntry>,
  trackedThreadIds: ReadonlySet<ThreadId>,
): ReadonlyArray<ThreadId> {
  const byId = new Map(index.map((entry) => [entry.id, entry]));
  const ids = new Set<ThreadId>();
  for (const entry of index) {
    if (entry.lineage.hidden === true) continue;
    const hasActionablePlan =
      entry.hasActionableProposedPlan === true && entry.settledOverride !== "settled";
    if (!entry.mayBeLive && !hasActionablePlan && !trackedThreadIds.has(entry.id)) continue;
    let current: ActiveShellIndexEntry | undefined = entry;
    while (current !== undefined && !ids.has(current.id)) {
      if (current.lineage.hidden === true) break;
      ids.add(current.id);
      const parentId: ThreadId | null = isListedThreadLineage(current.lineage)
        ? null
        : current.lineage.parentThreadId;
      current = parentId === null ? undefined : byId.get(parentId);
    }
  }
  return [...ids];
}

function resolveEffectiveNotifyOnCompletion(
  preferencesVersion: number | undefined,
  notifyOnCompletion: boolean | undefined,
): boolean {
  // Pre-v2 mobile builds hardcoded notifyOnCompletion: true and hid the
  // "Only when a thread needs you" toggle on Direct Push settings. Coerce legacy
  // registrations to false until an updated build sends preferencesVersion >= 2.
  if (
    preferencesVersion === undefined ||
    preferencesVersion < MIN_EXPLICIT_COMPLETION_PREFERENCES_VERSION
  ) {
    return false;
  }
  return notifyOnCompletion ?? true;
}

function deviceWantsAlertKind(
  device: StoredDirectPushDevice,
  kind: DirectPushAlertKind | "test",
): boolean {
  if (!device.notificationsEnabled || device.pushToken.trim().length === 0) return false;
  switch (kind) {
    case "completion":
      return device.notifyOnCompletion;
    case "approval":
      return device.notifyOnApproval;
    case "input":
      return device.notifyOnInput;
    case "failure":
      return device.notifyOnFailure;
    case "test":
      return true;
  }
}

function normalizeStoredDevice(
  raw: Partial<StoredDirectPushDevice> & { readonly deviceId: string },
): StoredDirectPushDevice {
  const preferencesVersion =
    typeof raw.preferencesVersion === "number" && Number.isFinite(raw.preferencesVersion)
      ? raw.preferencesVersion
      : 1;
  return {
    deviceId: raw.deviceId,
    label: raw.label ?? "iOS device",
    platform: raw.platform ?? "ios",
    bundleId: raw.bundleId ?? "",
    apsEnvironment: raw.apsEnvironment ?? "sandbox",
    pushToken: raw.pushToken ?? "",
    notificationsEnabled: raw.notificationsEnabled ?? false,
    liveActivitiesEnabled: raw.liveActivitiesEnabled ?? true,
    liveActivityToken:
      typeof raw.liveActivityToken === "string" && raw.liveActivityToken.trim().length > 0
        ? raw.liveActivityToken.trim()
        : null,
    liveActivityId:
      typeof raw.liveActivityId === "string" && raw.liveActivityId.trim().length > 0
        ? raw.liveActivityId.trim()
        : null,
    liveActivityPushToStartToken:
      typeof raw.liveActivityPushToStartToken === "string" &&
      raw.liveActivityPushToStartToken.trim().length > 0
        ? raw.liveActivityPushToStartToken.trim()
        : null,
    liveActivityServerActive: raw.liveActivityServerActive === true,
    liveActivityLastSignature:
      typeof raw.liveActivityLastSignature === "string" ? raw.liveActivityLastSignature : null,
    preferencesVersion,
    notifyOnCompletion: resolveEffectiveNotifyOnCompletion(
      preferencesVersion,
      raw.notifyOnCompletion,
    ),
    notifyOnApproval: raw.notifyOnApproval ?? true,
    notifyOnInput: raw.notifyOnInput ?? true,
    notifyOnFailure: raw.notifyOnFailure ?? true,
    updatedAt: raw.updatedAt ?? "1970-01-01T00:00:00.000Z",
    lastSuccessAt: raw.lastSuccessAt ?? null,
    lastError: raw.lastError ?? null,
  };
}

async function readPersistedState(statePath: string): Promise<{
  readonly state: PersistedDirectPushState;
  readonly prunedStaleCompletions: boolean;
}> {
  try {
    const raw = await NodeFSP.readFile(statePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<PersistedDirectPushState>;
    const rawDevices = parsed.devices && typeof parsed.devices === "object" ? parsed.devices : {};
    const devices: Record<string, StoredDirectPushDevice> = {};
    for (const [id, entry] of Object.entries(rawDevices)) {
      if (!entry || typeof entry !== "object") continue;
      devices[id] = normalizeStoredDevice({ ...entry, deviceId: entry.deviceId ?? id });
    }
    const anyDeviceWantsCompletion = Object.values(devices).some((device) =>
      deviceWantsAlertKind(device, "completion"),
    );
    const rawActiveAlerts =
      parsed.activeAlerts && typeof parsed.activeAlerts === "object" ? parsed.activeAlerts : {};
    const activeAlerts: Record<string, StoredThreadAlert> = {};
    let prunedStaleCompletions = false;
    for (const [threadId, alert] of Object.entries(rawActiveAlerts)) {
      if (!alert || typeof alert !== "object") continue;
      if (!anyDeviceWantsCompletion && alert.kind === "completion") {
        prunedStaleCompletions = true;
        continue;
      }
      activeAlerts[threadId] = alert;
    }
    const normalized: PersistedDirectPushState = {
      version: 1,
      devices,
      activeAlerts,
      lastNotifiedKeyByThread:
        parsed.lastNotifiedKeyByThread && typeof parsed.lastNotifiedKeyByThread === "object"
          ? parsed.lastNotifiedKeyByThread
          : {},
    };
    return { state: normalized, prunedStaleCompletions };
  } catch {
    return { state: EMPTY_STATE, prunedStaleCompletions: false };
  }
}

/** One line per alert sent or cleared. State keeps only live alerts, so this is the only history. */
interface DirectPushLogEntry {
  readonly event: "push" | "clear";
  readonly threadId: ThreadId;
  /** The top-level thread, when a delegated agent asked. */
  readonly topLevelThreadId?: ThreadId;
  readonly threadTitle: string | null;
  readonly kind: DirectPushAlertKind;
  /** The same on a push and its clear. */
  readonly alertKey: string;
  readonly title?: string;
  readonly sentAt: string;
  readonly clearedAt?: string;
  /** Null when something other than reading the thread cleared the alert. */
  readonly readAt?: string | null;
  readonly devices: ReadonlyArray<{
    readonly deviceId: string;
    readonly label: string;
    readonly ok: boolean;
    readonly reason: string | null;
  }>;
}

/** One line per Live Activity push: each one makes the phone draw its card again, which costs battery. */
interface DirectPushCardLogEntry {
  readonly event: "card";
  readonly action: "update" | "end";
  readonly why: ReadonlyArray<LiveActivityChange>;
  readonly activeCount: number;
  readonly rows: number;
  readonly deviceId: string;
  readonly label: string;
  readonly ok: boolean;
  readonly reason: string | null;
  readonly sentAt: string;
}

const formatEpochMs = (epochMs: number) => DateTime.formatIso(DateTime.makeUnsafe(epochMs));

const logDevices = (outcomes: ReadonlyArray<DirectPushDeliveryOutcome>) =>
  outcomes.map(({ deviceId, label, ok, reason }) => ({ deviceId, label, ok, reason }));

async function writePersistedStateAsync(
  statePath: string,
  state: PersistedDirectPushState,
  seq: number,
): Promise<void> {
  const tempPath = `${statePath}.tmp.${process.pid}.${seq}`;
  try {
    await NodeFSP.mkdir(NodePath.dirname(statePath), { recursive: true });
    await NodeFSP.writeFile(tempPath, `${JSON.stringify(state, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await NodeFSP.rename(tempPath, statePath);
  } catch {
    await NodeFSP.unlink(tempPath).catch(() => {});
    // Non-fatal persistence failure; state remains in memory
  }
}

async function appendPushLogAsync(input: {
  readonly logPath: string;
  readonly entry: DirectPushLogEntry | DirectPushCardLogEntry;
  readonly maxPushLogBytes: number;
  readonly approxLogBytes: number | null;
  readonly logDirEnsured: boolean;
}): Promise<{ readonly approxLogBytes: number | null; readonly logDirEnsured: boolean }> {
  let { approxLogBytes, logDirEnsured } = input;
  try {
    if (!logDirEnsured) {
      await NodeFSP.mkdir(NodePath.dirname(input.logPath), { recursive: true });
      logDirEnsured = true;
    }
    if (approxLogBytes === null) {
      try {
        approxLogBytes = (await NodeFSP.stat(input.logPath)).size;
      } catch {
        approxLogBytes = 0;
      }
    }
    const line = `${JSON.stringify(input.entry)}\n`;
    const lineBytes = Buffer.byteLength(line, "utf8");
    if (
      input.maxPushLogBytes > 0 &&
      approxLogBytes + lineBytes > input.maxPushLogBytes &&
      approxLogBytes > 0
    ) {
      try {
        await NodeFSP.rename(input.logPath, `${input.logPath}.1`);
      } catch {
        // Ignore if logPath disappeared before rotation.
      }
      approxLogBytes = 0;
    }
    await NodeFSP.appendFile(input.logPath, line, {
      encoding: "utf8",
      mode: 0o600,
    });
    approxLogBytes += lineBytes;
  } catch {
    logDirEnsured = false;
    approxLogBytes = null;
    // Non-fatal: a full disk must not stop alerts.
  }
  return { approxLogBytes, logDirEnsured };
}

export class DirectPushService extends Context.Service<
  DirectPushService,
  {
    readonly registerDevice: (
      input: DirectPushRegisterDeviceRequest,
    ) => Effect.Effect<DirectPushRegisterDeviceResponse>;
    readonly registerLiveActivity: (
      input: DirectPushRegisterLiveActivityRequest,
    ) => Effect.Effect<DirectPushRegisterLiveActivityResponse>;
    readonly unregisterDevice: (deviceId: string) => Effect.Effect<void>;
    readonly getStatus: Effect.Effect<DirectPushStatusResponse>;
    readonly sendTest: (input: DirectPushTestRequest) => Effect.Effect<DirectPushTestResponse>;
    readonly sendOpenThreadAlert: (input: {
      readonly deviceId: string;
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly title: string;
      readonly subtitle: string | null;
      readonly body: string;
    }) => Effect.Effect<DirectPushDeliveryOutcome | null>;
    readonly processThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly drain: Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/push/DirectPushService") {}

export interface DirectPushServiceOptions {
  readonly transport?: DirectApnsTransport;
  readonly loadConfig?: (stateDir: string) => DirectApnsConfig | null;
  readonly startedAtMs?: number;
  readonly liveActivityCooldownMs?: number;
  readonly maxPushLogBytes?: number;
}

export const makeWithOptions = Effect.fn("DirectPushService.makeWithOptions")(function* (
  options: DirectPushServiceOptions = {},
) {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;

  const transport = options.transport ?? createNodeDirectApnsTransport();
  const resolveApnsConfig = () =>
    (options.loadConfig ?? loadDirectApnsConfig)(serverConfig.stateDir);
  const statePath = NodePath.join(serverConfig.stateDir, "direct-push-state.json");
  const logPath = NodePath.join(serverConfig.stateDir, "direct-push-log.jsonl");
  const startedAtMs = options.startedAtMs ?? (yield* DateTime.now).epochMilliseconds;
  const liveActivityCooldownMs = options.liveActivityCooldownMs ?? LIVE_ACTIVITY_COOLDOWN_MS;
  const maxPushLogBytes = options.maxPushLogBytes ?? MAX_PUSH_LOG_BYTES;

  let stateWriteSeq = 0;
  const writeStateAtomically = (snapshot: PersistedDirectPushState): Effect.Effect<void> =>
    Effect.promise(() => writePersistedStateAsync(statePath, snapshot, ++stateWriteSeq));

  const persistedOnBoot = yield* Effect.promise(() => readPersistedState(statePath));
  let state: PersistedDirectPushState = persistedOnBoot.state;
  if (persistedOnBoot.prunedStaleCompletions) {
    yield* writeStateAtomically(state);
  }

  // Coalesces rapid state mutations into serialized async atomic writes off the event loop.
  const stateSaveWorker = yield* makeMergingWorker((_key: "state") =>
    Effect.suspend(() => writeStateAtomically(state)),
  );
  const saveState = (): Effect.Effect<void> =>
    Effect.suspend(() => {
      const entries = Object.entries(state.lastNotifiedKeyByThread);
      if (entries.length > MAX_REMEMBERED_KEYS) {
        state = {
          ...state,
          lastNotifiedKeyByThread: Object.fromEntries(entries.slice(-MAX_REMEMBERED_KEYS)),
        };
      }
      return stateSaveWorker.enqueue("state");
    });

  let approxLogBytes: number | null = null;
  let logDirEnsured = false;
  // Serializes async JSONL log appends and rotates the file once it exceeds maxPushLogBytes.
  const logWriteWorker = yield* makeDrainableWorker(
    (entry: DirectPushLogEntry | DirectPushCardLogEntry) =>
      Effect.promise(async () => {
        const next = await appendPushLogAsync({
          logPath,
          entry,
          maxPushLogBytes,
          approxLogBytes,
          logDirEnsured,
        });
        approxLogBytes = next.approxLogBytes;
        logDirEnsured = next.logDirEnsured;
      }),
  );
  const appendPushLog = (entry: DirectPushLogEntry | DirectPushCardLogEntry): Effect.Effect<void> =>
    Effect.asVoid(logWriteWorker.enqueue(entry));

  // Registered immediately after worker creation so LIFO scope finalization flushes pending
  // async state/log writes before makeDrainableWorker shuts down their queues.
  yield* Effect.addFinalizer(() =>
    Effect.all([stateSaveWorker.drain, logWriteWorker.drain], { concurrency: "unbounded" }).pipe(
      Effect.timeoutOption(Duration.seconds(2)),
      Effect.ignore,
    ),
  );

  const sendToDeviceWithAutoEnv = Effect.fn("DirectPushService.sendToDevice")(function* (input: {
    readonly config: DirectApnsConfig;
    readonly device: StoredDirectPushDevice;
    readonly deviceToken?: string;
    readonly apnsTopic?: string;
    readonly tokenKind?: "alert" | "live-activity";
    readonly pushType: "alert" | "background" | "liveactivity";
    readonly priority: "5" | "10";
    readonly collapseId?: string;
    readonly payload: Record<string, unknown>;
  }): Effect.fn.Return<DirectPushDeliveryOutcome> {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const targetToken = input.deviceToken ?? input.device.pushToken;
    const tokenKind = input.tokenKind ?? "alert";
    let usedEnvironment: DirectPushApsEnvironment = input.device.apsEnvironment;
    let result = yield* Effect.promise(() =>
      transport.send({
        config: input.config,
        apsEnvironment: usedEnvironment,
        bundleId: input.device.bundleId,
        ...(input.apnsTopic ? { apnsTopic: input.apnsTopic } : {}),
        deviceToken: targetToken,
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
          ...(input.apnsTopic ? { apnsTopic: input.apnsTopic } : {}),
          deviceToken: targetToken,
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
      if (tokenKind === "live-activity") {
        const tokenDead =
          !result.ok &&
          (result.status === 410 || (result.status === 400 && result.reason === "BadDeviceToken"));
        state = {
          ...state,
          devices: {
            ...state.devices,
            [input.device.deviceId]: {
              ...currentDevice,
              apsEnvironment: usedEnvironment,
              ...(tokenDead
                ? {
                    liveActivityToken: null,
                    liveActivityId: null,
                    liveActivityServerActive: false,
                    liveActivityLastSignature: null,
                  }
                : {}),
              lastSuccessAt: result.ok ? nowIso : currentDevice.lastSuccessAt,
              lastError: result.ok
                ? null
                : `${result.status}:${result.reason ?? "apns_liveactivity_failed"}`,
            },
          },
        };
        yield* saveState();
      } else if (!result.ok && result.status === 410) {
        const { [input.device.deviceId]: _removed, ...restDevices } = state.devices;
        state = { ...state, devices: restDevices };
        yield* saveState();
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
        yield* saveState();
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
    readonly kind: DirectPushAlertKind | "test";
    readonly delivery?: DirectPushDelivery;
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
    const delivery = input.delivery ?? resolveDirectPushDelivery(input.kind);
    const payload = buildDirectApnsAlertPayload({
      environmentId: input.environmentId,
      threadId: input.threadId,
      title: input.title,
      subtitle: input.subtitle,
      body: input.body,
      badge: input.badge,
      deepLink: `/threads/${encodeURIComponent(input.environmentId)}/${encodeURIComponent(input.threadId)}`,
      collapseId: input.collapseId,
      delivery,
    });
    return yield* Effect.forEach(
      targets,
      (device) =>
        sendToDeviceWithAutoEnv({
          config,
          device,
          pushType: "alert",
          priority: delivery.priority,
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
    const targets = Object.values(state.devices).filter(
      (device) => device.notificationsEnabled && device.pushToken.trim().length > 0,
    );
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

  const sendLiveActivityEndForDevice = Effect.fn("DirectPushService.sendLiveActivityEnd")(
    function* (input: {
      readonly config: DirectApnsConfig;
      readonly device: StoredDirectPushDevice;
      readonly aggregate: DirectLiveActivityAggregate;
      readonly nowMs: number;
      readonly immediate?: boolean;
    }): Effect.fn.Return<DirectPushDeliveryOutcome | null> {
      const token = input.device.liveActivityToken;
      if (!token || !input.device.bundleId) return null;
      const nowSec = Math.floor(input.nowMs / 1_000);
      const dismissalDateSeconds =
        input.immediate || input.aggregate.activities.length === 0
          ? 1
          : nowSec + LIVE_ACTIVITY_DONE_DISMISSAL_SECONDS;
      const payload = buildDirectApnsLiveActivityEndPayload({
        timestampSeconds: nowSec,
        dismissalDateSeconds,
        aggregate: input.aggregate,
      });
      const outcome = yield* sendToDeviceWithAutoEnv({
        config: input.config,
        device: input.device,
        deviceToken: token,
        apnsTopic: directPushLiveActivityTopic(input.device.bundleId),
        tokenKind: "live-activity",
        pushType: "liveactivity",
        priority: "10",
        payload,
      });
      yield* logCard(
        "end",
        liveActivityChanges(input.device.liveActivityLastSignature, input.aggregate),
        input.aggregate,
        outcome,
        input.nowMs,
      );
      if (outcome.ok) {
        const current = state.devices[input.device.deviceId];
        if (current && current.liveActivityToken === token) {
          state = {
            ...state,
            devices: {
              ...state.devices,
              [input.device.deviceId]: {
                ...current,
                liveActivityToken: null,
                liveActivityId: null,
                liveActivityServerActive: false,
                liveActivityLastSignature: null,
              },
            },
          };
          yield* saveState();
        }
      }
      return outcome;
    },
  );

  const logCard = (
    action: DirectPushCardLogEntry["action"],
    why: DirectPushCardLogEntry["why"],
    aggregate: DirectLiveActivityAggregate,
    outcome: DirectPushDeliveryOutcome,
    nowMs: number,
  ) =>
    appendPushLog({
      event: "card",
      action,
      why,
      activeCount: aggregate.activeCount,
      rows: aggregate.activities.length,
      deviceId: outcome.deviceId,
      label: outcome.label,
      ok: outcome.ok,
      reason: outcome.reason,
      sentAt: formatEpochMs(nowMs),
    });

  // Threads currently tracked on the Live Activity (or recently transitioned from live), so
  // live -> completed transitions still load the finishing thread for Done/end payloads without
  // scanning hundreds of idle historical unsettled threads on every sync.
  let liveActivityTrackedThreadIds = new Set<ThreadId>();

  const liveActivityThreads = threads.listActiveShellIndex().pipe(
    Effect.flatMap((index) => {
      const threadIds = liveActivityThreadIds(index, liveActivityTrackedThreadIds);
      if (threadIds.length === 0) {
        return Effect.succeed([] as ReadonlyArray<OrchestrationV2ThreadShell>);
      }
      return threads
        .getShellSnapshot({ location: "active", threadIds })
        .pipe(Effect.map((snapshot) => snapshot.threads));
    }),
  );

  const syncLiveActivities = Effect.fn("DirectPushService.syncLiveActivities")(
    function* (options?: {
      readonly onlyDeviceId?: string;
      readonly force?: boolean;
    }): Effect.fn.Return<ReadonlyArray<DirectPushDeliveryOutcome>> {
      const config = resolveApnsConfig();
      if (!config) return [] as ReadonlyArray<DirectPushDeliveryOutcome>;

      const targets = Object.values(state.devices).filter(
        (device) =>
          device.liveActivitiesEnabled &&
          device.liveActivityToken !== null &&
          device.bundleId.trim().length > 0 &&
          (options?.onlyDeviceId === undefined || device.deviceId === options.onlyDeviceId),
      );
      if (targets.length === 0) return [] as ReadonlyArray<DirectPushDeliveryOutcome>;

      const environmentId = yield* serverEnvironment.getEnvironmentId;
      const nowMs = (yield* DateTime.now).epochMilliseconds;
      const nowSec = Math.floor(nowMs / 1_000);

      const projectSnapshot = yield* projects.snapshot.pipe(
        Effect.orElseSucceed(() => ({ projects: [] })),
      );
      const projectTitleById = new Map(projectSnapshot.projects.map((p) => [p.id, p.title]));
      const readItems = liveActivityThreads.pipe(
        Effect.map((shells) => {
          const subagentWaitsByParent = collectPendingSubagentRequestsByTopLevelThread(shells);
          return shells.map((thread) => ({
            environmentId,
            projectTitle: projectTitleById.get(thread.projectId) ?? "T3 Code",
            thread,
            pendingSubagentRequest: subagentWaitsByParent.get(thread.id) ?? null,
          }));
        }),
        // A failed read says nothing about the work under way, so the panel stays as it is.
        Effect.orElseSucceed(() => null),
      );
      let items = yield* readItems;
      // Work that passed from one thread to another between the index and the rows is in neither.
      // Ending the panel drops its token, so read again before believing nothing runs.
      if (
        items !== null &&
        buildDirectLiveActivityAggregate({ items, nowMs, urlScheme: "" }).activeCount === 0
      ) {
        items = yield* readItems;
      }
      if (items === null) return [] as ReadonlyArray<DirectPushDeliveryOutcome>;

      const outcomes: Array<DirectPushDeliveryOutcome> = [];
      let latestAggregate: DirectLiveActivityAggregate | null = null;
      for (const device of targets) {
        const liveToken = device.liveActivityToken;
        if (!liveToken) continue;

        const aggregate = buildDirectLiveActivityAggregate({
          items,
          nowMs,
          urlScheme: device.bundleId,
        });
        latestAggregate = aggregate;
        const signature = liveActivityAggregateSignature(aggregate);

        if (aggregate.activeCount > 0) {
          if (!options?.force && device.liveActivityLastSignature === signature) {
            continue;
          }
          const payload = buildDirectApnsLiveActivityUpdatePayload({
            timestampSeconds: nowSec,
            staleDateSeconds: nowSec + LIVE_ACTIVITY_STALE_AFTER_SECONDS,
            aggregate,
          });
          const outcome = yield* sendToDeviceWithAutoEnv({
            config,
            device,
            deviceToken: liveToken,
            apnsTopic: directPushLiveActivityTopic(device.bundleId),
            tokenKind: "live-activity",
            pushType: "liveactivity",
            priority: "10",
            payload,
          });
          outcomes.push(outcome);
          yield* logCard(
            "update",
            liveActivityChanges(device.liveActivityLastSignature, aggregate),
            aggregate,
            outcome,
            nowMs,
          );
          if (outcome.ok) {
            const current = state.devices[device.deviceId];
            if (current && current.liveActivityToken === liveToken) {
              state = {
                ...state,
                devices: {
                  ...state.devices,
                  [device.deviceId]: {
                    ...current,
                    liveActivityServerActive: true,
                    liveActivityLastSignature: signature,
                  },
                },
              };
              yield* saveState();
            }
          }
          continue;
        }

        // Only end when THIS server actually drove updates for this token (so an idle second Mac
        // does not dismiss a Live Activity actively driven by another Mac).
        if (device.liveActivityServerActive || options?.force) {
          const outcome = yield* sendLiveActivityEndForDevice({
            config,
            device,
            aggregate,
            nowMs,
          });
          if (outcome) outcomes.push(outcome);
        }
      }

      if (latestAggregate !== null) {
        liveActivityTrackedThreadIds =
          latestAggregate.activeCount > 0
            ? new Set(latestAggregate.activities.map((row) => row.threadId))
            : new Set();
      }

      return outcomes;
    },
  );

  const topLevelShellOf = Effect.fn("DirectPushService.topLevelShellOf")(function* (
    child: OrchestrationV2ThreadShell,
  ) {
    const seen = new Set<ThreadId>([child.id]);
    let current: OrchestrationV2ThreadShell | null = child;
    while (current !== null && !isListedThreadLineage(current.lineage)) {
      if (current.lineage.hidden === true) return null;
      const parentId: ThreadId | null = current.lineage.parentThreadId;
      if (parentId === null || seen.has(parentId)) return null;
      seen.add(parentId);
      current = yield* threads.getThreadShell(parentId).pipe(Effect.orElseSucceed(() => null));
    }
    return current === null || current.archivedAt !== null || current.deletedAt !== null
      ? null
      : current;
  });

  // Unreadable settings ring, so a broken file never hides finished work.
  const completionRings = Effect.fn("DirectPushService.completionRings")(function* (
    shell: OrchestrationV2ThreadShell,
  ) {
    const only = yield* serverSettings.getSettings.pipe(
      Effect.map((settings) => settings.completionPushOnlyFrom),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    );
    return only.length === 0 || only.includes(shell.projectId) || only.includes(shell.id);
  });

  const processThreadUnsafe = Effect.fn("DirectPushService.processThread")(function* (
    threadId: ThreadId,
  ) {
    // One read now stands for every event merged into it, so a passing failure must not lose the alert.
    const shell = yield* threads.getThreadShell(threadId).pipe(
      Effect.retry({ times: 2 }),
      Effect.orElseSucceed(() => null),
    );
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
    const topLevelShell =
      shell === null || delegatedUserWait(shell) === null ? null : yield* topLevelShellOf(shell);
    let decision = evaluateDirectPushThread({
      shell,
      topLevelShell,
      projectTitle,
      existingAlert,
      lastNotifiedAlertKey,
      startedAtMs,
      nowMs,
    });

    if (
      shell !== null &&
      decision.alert?.kind === "completion" &&
      !(yield* completionRings(shell))
    ) {
      // Remembered as notified, so turning the setting off does not ring for old completions.
      state = {
        ...state,
        lastNotifiedKeyByThread: {
          ...state.lastNotifiedKeyByThread,
          [threadId]: decision.alert.alertKey,
        },
      };
      yield* saveState();
      decision = { action: existingAlert ? "clear" : "none" };
    }

    if (decision.action === "alert" && decision.alert) {
      const hasInterestedDevice = Object.values(state.devices).some((device) =>
        deviceWantsAlertKind(device, decision.alert!.kind),
      );
      if (!hasInterestedDevice) {
        // Record the alert key without polluting activeAlerts/badges or triggering future clears.
        state = {
          ...state,
          lastNotifiedKeyByThread: {
            ...state.lastNotifiedKeyByThread,
            [threadId]: decision.alert.alertKey,
          },
        };
        yield* saveState();
        const staleLiveRequest =
          existingAlert !== null &&
          (existingAlert.kind === "approval" || existingAlert.kind === "input") &&
          existingAlert.completedAtMs === null;
        decision = { action: staleLiveRequest ? "clear" : "none" };
      }
    }

    if (decision.action !== "none") {
      const environmentId = yield* serverEnvironment.getEnvironmentId;
      const collapseId = directPushCollapseId(environmentId, threadId);

      if (decision.action === "clear") {
        if (existingAlert) {
          const { [threadId]: _cleared, ...remainingAlerts } = state.activeAlerts;
          state = { ...state, activeAlerts: remainingAlerts };
          yield* saveState();
          const badge = Object.keys(state.activeAlerts).length;
          const outcomes = yield* fanOutClear({
            environmentId,
            threadId,
            collapseId: existingAlert.collapseId,
            badge,
          });
          const readAtMs = toEpochMs(shell?.lastVisitedAt);
          yield* appendPushLog({
            event: "clear",
            threadId,
            threadTitle: shell?.title ?? null,
            kind: existingAlert.kind,
            alertKey: existingAlert.alertKey,
            sentAt: formatEpochMs(existingAlert.notifiedAtMs),
            clearedAt: formatEpochMs(nowMs),
            readAt:
              readAtMs !== null && readAtMs >= existingAlert.notifiedAtMs
                ? formatEpochMs(readAtMs)
                : null,
            devices: logDevices(outcomes),
          });
          yield* Effect.logDebug("direct APNs read cleanup delivered", {
            threadId,
            badge,
            delivered: outcomes.filter((o) => o.ok).length,
            failed: outcomes.filter((o) => !o.ok).length,
          });
        }
      } else if (decision.action === "alert" && decision.alert) {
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
        yield* saveState();
        const badge = Object.keys(state.activeAlerts).length;
        const delivery = resolveDirectPushDelivery(
          decision.alert.kind,
          decision.alert.planReady === true ? { planReady: true } : undefined,
        );
        const outcomes = yield* fanOutAlert({
          environmentId,
          threadId,
          kind: decision.alert.kind,
          delivery,
          title: decision.alert.title,
          subtitle: decision.alert.subtitle,
          body: decision.alert.body,
          collapseId,
          badge,
        });
        yield* appendPushLog({
          event: "push",
          threadId,
          ...(topLevelShell === null ? {} : { topLevelThreadId: topLevelShell.id }),
          threadTitle: shell?.title ?? null,
          kind: decision.alert.kind,
          alertKey: decision.alert.alertKey,
          title: decision.alert.title,
          sentAt: formatEpochMs(nowMs),
          devices: logDevices(outcomes),
        });
        yield* Effect.logInfo("direct APNs alert delivered", {
          threadId,
          kind: decision.alert.kind,
          badge,
          delivered: outcomes.filter((o) => o.ok).length,
          failed: outcomes.filter((o) => !o.ok).length,
        });
      }
    }
  });

  // Its own worker, so no alert waits on a panel that reads many threads.
  // Enforces a real trailing cooldown between syncs so rapid multi-thread transitions coalesce
  // instead of rescanning SQLite multiple times per second.
  let hasSyncedLiveActivity = false;
  let liveActivitySyncedAtMs = 0;
  let liveActivityRequestedVersion = 0;
  let liveActivitySyncedVersion = 0;
  let liveActivityDrainCount = 0;
  let liveActivityFlush = yield* Deferred.make<void>();
  const flushLiveActivityCooldown = Effect.suspend(() => {
    const current = liveActivityFlush;
    return Effect.gen(function* () {
      liveActivityFlush = yield* Deferred.make<void>();
      yield* Deferred.succeed(current, undefined);
    });
  });

  const liveActivityWorker = yield* makeMergingWorker((_key: "live-activity") =>
    Effect.gen(function* () {
      if (liveActivitySyncedVersion >= liveActivityRequestedVersion) return;
      if (hasSyncedLiveActivity && liveActivityCooldownMs > 0 && liveActivityDrainCount === 0) {
        // Capture flush Deferred before yielding DateTime.now so a concurrent drain() cannot
        // replace liveActivityFlush in the window before raceFirst awaits it.
        const flush = liveActivityFlush;
        const nowMs = (yield* DateTime.now).epochMilliseconds;
        const remainingMs = liveActivityCooldownMs - (nowMs - liveActivitySyncedAtMs);
        if (remainingMs > 0 && liveActivityDrainCount === 0) {
          yield* Effect.raceFirst(
            Effect.sleep(Duration.millis(remainingMs)),
            Deferred.await(flush),
          );
        }
      }
      if (liveActivitySyncedVersion >= liveActivityRequestedVersion) return;
      const targetVersion = liveActivityRequestedVersion;
      hasSyncedLiveActivity = true;
      liveActivitySyncedAtMs = (yield* DateTime.now).epochMilliseconds;
      yield* syncLiveActivities();
      liveActivitySyncedAtMs = (yield* DateTime.now).epochMilliseconds;
      liveActivitySyncedVersion = Math.max(liveActivitySyncedVersion, targetVersion);
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("direct push Live Activity sync failed", {
              cause: Cause.pretty(cause),
            }),
      ),
    ),
  );
  const requestLiveActivitySync = Effect.suspend(() => {
    liveActivityRequestedVersion += 1;
    return liveActivityWorker.enqueue("live-activity");
  });
  const alertWorker = yield* makeMergingWorker((threadId: ThreadId, othersWait: () => boolean) =>
    Effect.gen(function* () {
      yield* processThreadUnsafe(threadId).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logWarning("direct push thread processing failed", {
                threadId,
                cause: Cause.pretty(cause),
              }),
        ),
      );
      // Live Activities track active/starting/waiting/completed/failed transitions even when no
      // notification alert fired (e.g. a thread entering `running` or renaming). Waiting alerts go
      // first, but events that never pause must not freeze the panel.
      const nowMs = (yield* DateTime.now).epochMilliseconds;
      if (othersWait() && nowMs - liveActivitySyncedAtMs < LIVE_ACTIVITY_MAX_DEFERRAL_MS) return;
      yield* requestLiveActivitySync;
    }),
  );
  const drain = Effect.gen(function* () {
    yield* alertWorker.drain;
    yield* Effect.acquireUseRelease(
      Effect.suspend(() => {
        liveActivityDrainCount += 1;
        return flushLiveActivityCooldown;
      }),
      () => liveActivityWorker.drain,
      () =>
        Effect.sync(() => {
          liveActivityDrainCount = Math.max(0, liveActivityDrainCount - 1);
        }),
    );
    yield* stateSaveWorker.drain;
    yield* logWriteWorker.drain;
  });

  const registerDevice = Effect.fn("DirectPushService.registerDevice")(function* (
    input: DirectPushRegisterDeviceRequest,
  ): Effect.fn.Return<DirectPushRegisterDeviceResponse> {
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const existing = state.devices[input.deviceId];
    // Deduplicate if the exact same APNs push token was re-registered under a new deviceId (e.g. reinstall).
    const nextDevices: Record<string, StoredDirectPushDevice> = {};
    for (const [id, dev] of Object.entries(state.devices)) {
      if (
        id !== input.deviceId &&
        input.pushToken.length > 0 &&
        dev.pushToken === input.pushToken
      ) {
        continue;
      }
      nextDevices[id] = dev;
    }
    const nextLiveActivitiesEnabled =
      input.liveActivitiesEnabled ?? existing?.liveActivitiesEnabled ?? true;
    const disabledLiveActivitiesWithToken =
      !nextLiveActivitiesEnabled && existing !== undefined && existing.liveActivityToken !== null;
    const preferencesVersion =
      typeof input.preferencesVersion === "number" && Number.isFinite(input.preferencesVersion)
        ? input.preferencesVersion
        : 1;

    nextDevices[input.deviceId] = {
      deviceId: input.deviceId,
      label: input.label,
      platform: input.platform,
      bundleId: input.bundleId,
      apsEnvironment: input.apsEnvironment,
      pushToken: input.pushToken,
      notificationsEnabled: input.notificationsEnabled,
      liveActivitiesEnabled: nextLiveActivitiesEnabled,
      liveActivityToken: nextLiveActivitiesEnabled ? (existing?.liveActivityToken ?? null) : null,
      liveActivityId: nextLiveActivitiesEnabled ? (existing?.liveActivityId ?? null) : null,
      liveActivityPushToStartToken:
        input.liveActivityPushToStartToken !== undefined
          ? input.liveActivityPushToStartToken
          : (existing?.liveActivityPushToStartToken ?? null),
      liveActivityServerActive: nextLiveActivitiesEnabled
        ? (existing?.liveActivityServerActive ?? false)
        : false,
      liveActivityLastSignature: nextLiveActivitiesEnabled
        ? (existing?.liveActivityLastSignature ?? null)
        : null,
      preferencesVersion,
      notifyOnCompletion: resolveEffectiveNotifyOnCompletion(
        preferencesVersion,
        input.notifyOnCompletion,
      ),
      notifyOnApproval: input.notifyOnApproval ?? true,
      notifyOnInput: input.notifyOnInput ?? true,
      notifyOnFailure: input.notifyOnFailure ?? true,
      updatedAt: nowIso,
      lastSuccessAt: existing?.lastSuccessAt ?? null,
      lastError: existing?.pushToken === input.pushToken ? (existing?.lastError ?? null) : null,
    };
    state = { ...state, devices: nextDevices };
    yield* saveState();

    const apnsConfig = resolveApnsConfig();
    if (disabledLiveActivitiesWithToken && apnsConfig && existing) {
      yield* sendLiveActivityEndForDevice({
        config: apnsConfig,
        device: existing,
        aggregate: {
          title: "T3 Code",
          subtitle: "No active agents",
          activeCount: 0,
          updatedAt: nowIso,
          urlScheme: existing.bundleId,
          activities: [],
        },
        nowMs: now.epochMilliseconds,
        immediate: true,
      });
    }

    yield* Effect.logInfo("registered direct APNs push device", {
      deviceId: input.deviceId,
      label: input.label,
      platform: input.platform,
      apsEnvironment: input.apsEnvironment,
      liveActivitiesEnabled: nextLiveActivitiesEnabled,
      apnsConfigured: apnsConfig !== null,
    });
    return {
      ok: true as const,
      apnsConfigured: apnsConfig !== null,
      deviceCount: Object.keys(state.devices).length,
    };
  });

  const registerLiveActivity = Effect.fn("DirectPushService.registerLiveActivity")(function* (
    input: DirectPushRegisterLiveActivityRequest,
  ): Effect.fn.Return<DirectPushRegisterLiveActivityResponse> {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const existing = state.devices[input.deviceId];
    const nextToken = input.activityPushToken;

    if (!existing) {
      if (nextToken && input.bundleId) {
        state = {
          ...state,
          devices: {
            ...state.devices,
            [input.deviceId]: {
              deviceId: input.deviceId,
              label: input.label ?? "iOS device",
              platform: input.platform ?? "ios",
              bundleId: input.bundleId,
              apsEnvironment: input.apsEnvironment ?? "sandbox",
              pushToken: "",
              notificationsEnabled: false,
              liveActivitiesEnabled: true,
              liveActivityToken: nextToken,
              liveActivityId: input.activityId ?? null,
              liveActivityPushToStartToken: null,
              liveActivityServerActive: false,
              liveActivityLastSignature: null,
              preferencesVersion: 1,
              notifyOnCompletion: false,
              notifyOnApproval: true,
              notifyOnInput: true,
              notifyOnFailure: true,
              updatedAt: nowIso,
              lastSuccessAt: null,
              lastError: null,
            },
          },
        };
        yield* saveState();
      }
    } else {
      const tokenChanged = existing.liveActivityToken !== nextToken;
      state = {
        ...state,
        devices: {
          ...state.devices,
          [input.deviceId]: {
            ...existing,
            bundleId: input.bundleId ?? existing.bundleId,
            apsEnvironment: input.apsEnvironment ?? existing.apsEnvironment,
            liveActivityToken: nextToken,
            liveActivityId: nextToken ? (input.activityId ?? existing.liveActivityId) : null,
            liveActivityServerActive:
              nextToken && !tokenChanged ? existing.liveActivityServerActive : false,
            liveActivityLastSignature:
              nextToken && !tokenChanged ? existing.liveActivityLastSignature : null,
            updatedAt: nowIso,
          },
        },
      };
      yield* saveState();
    }

    const apnsConfig = resolveApnsConfig();
    if (nextToken && apnsConfig) {
      yield* syncLiveActivities({ onlyDeviceId: input.deviceId });
    }
    yield* Effect.logInfo("updated direct APNs Live Activity token", {
      deviceId: input.deviceId,
      hasToken: nextToken !== null,
      apnsConfigured: apnsConfig !== null,
    });
    return {
      ok: true as const,
      apnsConfigured: apnsConfig !== null,
    };
  });

  const unregisterDevice = (deviceId: string): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (!(deviceId in state.devices)) return Effect.void;
      const { [deviceId]: _removed, ...rest } = state.devices;
      state = { ...state, devices: rest };
      return saveState();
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
      liveActivitiesEnabled: dev.liveActivitiesEnabled,
      hasLiveActivityToken: dev.liveActivityToken !== null,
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
      input.kind === "live-activity"
        ? yield* syncLiveActivities({ force: true })
        : input.kind === "clear"
          ? yield* fanOutClear({
              environmentId,
              threadId,
              collapseId,
              badge: input.badge ?? 0,
            })
          : yield* fanOutAlert({
              environmentId,
              threadId,
              kind: "test",
              delivery: resolveDirectPushDelivery("test"),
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

  const sendOpenThreadAlert: DirectPushService["Service"]["sendOpenThreadAlert"] = Effect.fn(
    "DirectPushService.sendOpenThreadAlert",
  )(function* (input) {
    const config = resolveApnsConfig();
    if (!config) return null;
    const device = state.devices[input.deviceId];
    if (!device || !device.notificationsEnabled || device.pushToken.trim().length === 0) {
      return null;
    }
    const collapseId = directPushCollapseId(input.environmentId, `open:${input.threadId}`);
    const delivery = resolveDirectPushDelivery("open-thread");
    const payload = buildDirectApnsAlertPayload({
      environmentId: input.environmentId,
      threadId: input.threadId,
      title: input.title,
      subtitle: input.subtitle,
      body: input.body,
      badge: Math.max(1, Object.keys(state.activeAlerts).length),
      deepLink: `/threads/${encodeURIComponent(input.environmentId)}/${encodeURIComponent(input.threadId)}`,
      collapseId,
      delivery,
    });
    return yield* sendToDeviceWithAutoEnv({
      config,
      device,
      pushType: "alert",
      priority: delivery.priority,
      collapseId,
      payload,
    });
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
          return alertWorker.enqueue(event.threadId);
        }),
      );
    },
  );

  const processThread = Effect.fn("DirectPushService.processThread")(function* (
    threadId: ThreadId,
  ) {
    yield* alertWorker.enqueue(threadId);
    yield* drain;
  });

  return DirectPushService.of({
    registerDevice,
    registerLiveActivity,
    unregisterDevice,
    getStatus,
    sendTest,
    sendOpenThreadAlert,
    processThread,
    drain,
    start,
  });
});

export const layer = Layer.effect(DirectPushService, makeWithOptions());
