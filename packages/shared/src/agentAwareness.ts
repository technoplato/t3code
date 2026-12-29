import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isListedThreadLineage,
  isProviderNativeSubagentThread,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { Project } from "@t3tools/contracts/project";
import * as DateTime from "effect/DateTime";

import {
  backgroundWorkHoldsCompletion,
  backgroundWorkNeedsUserAction,
  monitorHoldsWakeCompletion,
} from "./orchestrationV2PendingBackgroundWork.ts";

export type AgentAwarenessPhase =
  | "starting"
  | "running"
  | "waiting_for_approval"
  | "waiting_for_input"
  | "completed"
  | "failed"
  | "stale";

export interface SubagentRequestAwareness {
  /** Stable for one wait, so each wait alerts once. */
  readonly requestId: string;
  /** The child's own update time, which moves whenever its request changes. */
  readonly updatedAt: DateTime.Utc;
  /** A card only the user can answer, rather than an approval. */
  readonly waitsForInput?: boolean;
}

/**
 * Turn items that can start or end a subagent's user-only wait: its secret or link card,
 * or a user message that moves past a link card. Filters that drop subagent transcript
 * updates must keep these, or the parent's "Input needed" never appears or never clears.
 */
export const turnItemCanChangeUserWait = (item: { readonly type: string }) =>
  item.type === "secret_request" || item.type === "link_request" || item.type === "user_message";

/**
 * A link card still asks the user after the run that posted it ends. So does a background agent
 * that waits for an approval.
 */
export function requestOutlivesRun(
  thread: Pick<OrchestrationV2ThreadShell, "pendingRuntimeRequest" | "runningSubagentCount">,
): boolean {
  const request = thread.pendingRuntimeRequest;
  if (request === null) return false;
  return (
    request.userOnly === true ||
    (request.kind !== "user_input" && (thread.runningSubagentCount ?? 0) > 0)
  );
}

/**
 * What a T3 subagent or side chat waits on the user for, keyed so each wait alerts once. The
 * coordinator answers child questions, but not user-only cards. A wait only the user can end
 * has no card and outlives the run, so it skips the live-run gate; it is all a side chat sends.
 */
export function subagentUserWait(
  thread: Pick<
    OrchestrationV2ThreadShell,
    | "activityRunStatus"
    | "creationSource"
    | "lineage"
    | "pendingBackgroundTasks"
    | "pendingRuntimeRequest"
    | "runningSubagentCount"
  >,
): { readonly id: string; readonly waitsForInput: boolean } | null {
  const subagent =
    thread.lineage.relationshipToParent === "subagent" && !isProviderNativeSubagentThread(thread);
  if (!subagent && thread.lineage.sideChat !== true) return null;
  const request = thread.pendingRuntimeRequest;
  if (
    subagent &&
    request !== null &&
    request.kind !== "auth_refresh" &&
    request.kind !== "dynamic_tool_call" &&
    (request.kind !== "user_input" || request.userOnly === true) &&
    // The activity run stays set when a follow-up is queued behind a blocked run.
    (thread.activityRunStatus != null || requestOutlivesRun(thread))
  ) {
    return { id: request.id, waitsForInput: request.kind === "user_input" };
  }
  // The newest mark wins, ties by task id, so roster order never changes the wait. The mark time
  // is in the id so a re-mark alerts again; undated marks keep their older id.
  let task: { readonly taskId: string; readonly at: string } | null = null;
  for (const candidate of thread.pendingBackgroundTasks ?? []) {
    if (candidate.needsUserAction !== true) continue;
    const at = candidate.needsUserActionAt ?? "";
    if (task === null || at > task.at || (at === task.at && candidate.taskId > task.taskId)) {
      task = { taskId: candidate.taskId, at };
    }
  }
  if (task === null) return null;
  return {
    id: task.at === "" ? `background:${task.taskId}` : `background:${task.taskId}@${task.at}`,
    waitsForInput: true,
  };
}

export interface AgentAwarenessState {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectTitle: string;
  readonly threadTitle: string;
  readonly phase: AgentAwarenessPhase;
  readonly headline: string;
  readonly detail?: string;
  readonly modelTitle: string;
  readonly updatedAt: string;
  readonly deepLink: string;
}

function buildAgentAwarenessDeepLink(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}): string {
  return `/threads/${encodeURIComponent(input.environmentId)}/${encodeURIComponent(input.threadId)}`;
}

export type AutomatedQuietCompletionShell = Partial<
  Pick<
    OrchestrationV2ThreadShell,
    | "captain"
    | "delegatedFrom"
    | "latestRunAgentTriggered"
    | "latestRunBackgroundWake"
    | "latestRunHasOutputSchema"
    | "latestRunQuiet"
    | "latestRunStopRequested"
    | "pendingBackgroundTasks"
  >
>;

/**
 * True when a completed run was stopped, quiet, structured-output daemon work, remote
 * delegated child work, non-captain agent-triggered work, or a background/monitor wake
 * that should not raise a completion notification.
 */
export function isAutomatedQuietCompletion(shell: AutomatedQuietCompletionShell): boolean {
  if (shell.latestRunStopRequested === true) return true;
  if (shell.latestRunQuiet === true) return true;
  if (shell.latestRunHasOutputSchema === true) return true;
  if (shell.delegatedFrom != null) return true;
  if (shell.captain == null && shell.latestRunAgentTriggered === true) return true;
  return (
    shell.latestRunBackgroundWake === true ||
    backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []) ||
    monitorHoldsWakeCompletion({
      latestRunBackgroundWake: shell.latestRunBackgroundWake,
      pendingBackgroundTasks: shell.pendingBackgroundTasks,
    })
  );
}

export interface ProjectThreadAwarenessV2Input {
  readonly environmentId: EnvironmentId;
  readonly project: Pick<Project, "title">;
  readonly thread: Pick<
    OrchestrationV2ThreadShell,
    | "activityRunStatus"
    | "captain"
    | "delegatedFrom"
    | "id"
    | "lineage"
    | "latestRunAgentTriggered"
    | "latestRunBackgroundWake"
    | "latestRunHasOutputSchema"
    | "latestRunQuiet"
    | "latestRunStopRequested"
    | "modelSelection"
    | "pendingBackgroundTasks"
    | "pendingRuntimeRequest"
    | "settledOverride"
    | "status"
    | "title"
    | "updatedAt"
  >;
  /** What a live subagent below this thread is waiting on the user for. */
  readonly pendingSubagentRequest?: SubagentRequestAwareness | null;
}

export function projectThreadAwarenessV2(
  input: ProjectThreadAwarenessV2Input,
): AgentAwarenessState | null {
  const { environmentId, project, thread } = input;
  const sideChat = thread.lineage.sideChat === true;
  if (!sideChat && !isListedThreadLineage(thread.lineage)) return null;
  const subagentRequest = input.pendingSubagentRequest ?? null;
  const phase = resolveThreadAwarenessPhaseV2(thread, subagentRequest);
  if (phase === null) {
    return null;
  }
  // A side chat only announces its result; its waits reach the user through its parent.
  if (sideChat && phase !== "completed" && phase !== "failed") return null;
  // Stopped, quiet, structured-output daemon, delegated, non-captain agent-triggered, and wake runs stay quiet.
  if (phase === "completed" && isAutomatedQuietCompletion(thread)) {
    return null;
  }
  // Like a local subagent's, a linked environment's task outcome reaches the user through its parent.
  if (thread.delegatedFrom != null && (phase === "completed" || phase === "failed")) {
    return null;
  }
  // Resolve the phase first so live or waiting work stays visible after settlement.
  const runStatus = thread.activityRunStatus ?? thread.status;
  if (
    thread.settledOverride === "settled" &&
    (phase === "completed" ||
      phase === "failed" ||
      (phase === "running" && runStatus === "completed")) &&
    !backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? [])
  ) {
    return null;
  }
  const detail =
    phase === "completed"
      ? "Review the completed task."
      : phase === "failed"
        ? "The agent run failed."
        : undefined;
  return {
    environmentId,
    threadId: thread.id,
    projectTitle: project.title,
    threadTitle: thread.title,
    phase,
    headline: headlineForPhase(phase),
    ...(detail === undefined ? {} : { detail }),
    modelTitle: thread.modelSelection.model,
    // A child's request leaves the parent's own timestamp alone. Alerts are
    // keyed by phase and time, so a second wait needs the child's time.
    updatedAt: DateTime.formatIso(
      subagentRequest === null
        ? thread.updatedAt
        : DateTime.max(thread.updatedAt, subagentRequest.updatedAt),
    ),
    deepLink: buildAgentAwarenessDeepLink({ environmentId, threadId: thread.id }),
  };
}

function resolveThreadAwarenessPhaseV2(
  thread: ProjectThreadAwarenessV2Input["thread"],
  subagentRequest: SubagentRequestAwareness | null,
): AgentAwarenessPhase | null {
  if (thread.pendingRuntimeRequest?.kind === "user_input") return "waiting_for_input";
  if (
    thread.pendingRuntimeRequest !== null &&
    thread.pendingRuntimeRequest.kind !== "auth_refresh" &&
    thread.pendingRuntimeRequest.kind !== "dynamic_tool_call"
  ) {
    return "waiting_for_approval";
  }
  if (backgroundWorkNeedsUserAction(thread.pendingBackgroundTasks ?? [])) {
    return "waiting_for_input";
  }
  // The parent can finish its own turn while a delegated child keeps working,
  // so a child's request outranks the parent's run status.
  if (subagentRequest !== null) {
    return subagentRequest.waitsForInput === true ? "waiting_for_input" : "waiting_for_approval";
  }
  switch (thread.activityRunStatus ?? thread.status) {
    case "preparing":
    case "starting":
      return "starting";
    case "running":
    case "waiting":
      return "running";
    case "completed":
      return backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? []) ||
        monitorHoldsWakeCompletion(thread)
        ? "running"
        : "completed";
    case "failed":
      return "failed";
    case "idle":
    case "queued":
    case "interrupted":
    case "cancelled":
    case "rolled_back":
      return null;
  }
}

function headlineForPhase(phase: AgentAwarenessPhase): string {
  switch (phase) {
    case "starting":
      return "Starting agent";
    case "running":
      return "Agent is working";
    case "waiting_for_approval":
      return "Approval needed";
    case "waiting_for_input":
      return "Waiting for input";
    case "completed":
      return "Agent finished";
    case "failed":
      return "Agent failed";
    case "stale":
      return "Update delayed";
  }
}

export interface DirectLiveActivityRow {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectTitle: string;
  readonly threadTitle: string;
  readonly modelTitle: string;
  readonly phase: AgentAwarenessPhase;
  readonly status: string;
  readonly updatedAt: string;
  readonly deepLink: string;
}

export interface DirectLiveActivityAggregate {
  readonly title: string;
  readonly subtitle: string;
  readonly activeCount: number;
  readonly updatedAt: string;
  readonly urlScheme?: string;
  readonly activities: ReadonlyArray<DirectLiveActivityRow>;
}

export type DirectLiveActivityThreadInput = ProjectThreadAwarenessV2Input["thread"] &
  Pick<
    OrchestrationV2ThreadShell,
    | "archivedAt"
    | "deletedAt"
    | "hasActionableProposedPlan"
    | "lastVisitedAt"
    | "latestRunCompletedAt"
    | "snoozedAt"
    | "snoozedUntil"
  > &
  Partial<
    Pick<
      OrchestrationV2ThreadShell,
      "activityRunStartedAt" | "createdAt" | "latestRunRequestedAt" | "latestRunStartedAt"
    >
  >;

const DEFAULT_LIVE_ACTIVITY_RECENT_OUTCOME_MS = 10 * 60_000;
const DEFAULT_LIVE_ACTIVITY_MAX_ROWS = 5;

function agentAwarenessPhaseStatus(phase: AgentAwarenessPhase): string {
  switch (phase) {
    case "starting":
      return "Starting";
    case "running":
      return "Working";
    case "waiting_for_approval":
      return "Approval";
    case "waiting_for_input":
      return "Input";
    case "completed":
      return "Done";
    case "failed":
      return "Failed";
    case "stale":
      return "Out of date";
  }
}

function isAgentAwarenessActivePhase(phase: AgentAwarenessPhase): boolean {
  return (
    phase === "starting" ||
    phase === "running" ||
    phase === "waiting_for_approval" ||
    phase === "waiting_for_input"
  );
}

function truncateLiveActivityField(value: string, maxChars: number): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function liveActivityPhasePriority(phase: AgentAwarenessPhase): number {
  if (phase === "waiting_for_approval" || phase === "waiting_for_input") return 0;
  if (phase === "failed") return 1;
  if (phase === "running" || phase === "starting") return 2;
  return 3;
}

/**
 * Running and starting rows must sort by a timestamp that stays fixed while the agent steps,
 * or every tool call shuffles row order and fires a priority-10 Live Activity redraw push.
 */
function liveActivityStableRunOrderMs(thread: DirectLiveActivityThreadInput): number {
  const stableAt =
    thread.activityRunStartedAt ??
    thread.latestRunStartedAt ??
    thread.latestRunRequestedAt ??
    thread.createdAt ??
    null;
  if (stableAt === null) return 0;
  const ms = DateTime.toEpochMillis(stableAt);
  return Number.isFinite(ms) ? ms : 0;
}

function isThreadSnoozedAt(
  thread: Pick<DirectLiveActivityThreadInput, "snoozedUntil">,
  atMs: number,
): boolean {
  return thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > atMs;
}

/**
 * Projects live & recently-finished unread threads across one or more environments into the
 * exact aggregate shape consumed by `AgentActivity` (iOS Live Activities and Home Screen widget).
 */
export function buildDirectLiveActivityAggregate(input: {
  readonly items: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectTitle: string;
    readonly thread: DirectLiveActivityThreadInput;
    readonly pendingSubagentRequest?: SubagentRequestAwareness | null;
  }>;
  readonly nowMs: number;
  readonly urlScheme?: string;
  readonly recentOutcomeWindowMs?: number;
  readonly maxRows?: number;
}): DirectLiveActivityAggregate {
  const recentOutcomeWindowMs =
    input.recentOutcomeWindowMs ?? DEFAULT_LIVE_ACTIVITY_RECENT_OUTCOME_MS;
  const maxRows = input.maxRows ?? DEFAULT_LIVE_ACTIVITY_MAX_ROWS;
  const rows: Array<
    DirectLiveActivityRow & {
      readonly sortUpdatedMs: number;
      readonly sortOrderMs: number;
    }
  > = [];
  let activeCount = 0;
  let attentionCount = 0;

  for (const item of input.items) {
    const { thread, environmentId } = item;
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    if (!isListedThreadLineage(thread.lineage)) continue;

    let projected = projectThreadAwarenessV2({
      environmentId,
      project: { title: item.projectTitle },
      thread,
      pendingSubagentRequest: item.pendingSubagentRequest ?? null,
    });

    // Surface actionable proposed plans as waiting_for_input even after the run finishes.
    if (
      thread.hasActionableProposedPlan &&
      thread.settledOverride !== "settled" &&
      thread.pendingRuntimeRequest === null &&
      (projected === null || projected.phase === "completed")
    ) {
      projected = {
        environmentId,
        threadId: thread.id,
        projectTitle: item.projectTitle,
        threadTitle: thread.title,
        phase: "waiting_for_input",
        headline: headlineForPhase("waiting_for_input"),
        modelTitle: thread.modelSelection.model,
        updatedAt: DateTime.formatIso(thread.updatedAt),
        deepLink: buildAgentAwarenessDeepLink({ environmentId, threadId: thread.id }),
      };
    }

    if (projected === null) continue;

    const isActive = isAgentAwarenessActivePhase(projected.phase);
    if (!isActive) {
      if (thread.latestRunStopRequested === true || thread.settledOverride === "settled") continue;
      if (isThreadSnoozedAt(thread, input.nowMs)) continue;
      const completedAtMs =
        thread.latestRunCompletedAt != null
          ? DateTime.toEpochMillis(thread.latestRunCompletedAt)
          : DateTime.toEpochMillis(thread.updatedAt);
      const snoozedAtMs =
        thread.snoozedAt != null ? DateTime.toEpochMillis(thread.snoozedAt) : null;
      if (
        (snoozedAtMs === null || completedAtMs >= snoozedAtMs) &&
        isThreadSnoozedAt(thread, completedAtMs)
      ) {
        continue;
      }
      const lastVisitedAtMs =
        thread.lastVisitedAt != null ? DateTime.toEpochMillis(thread.lastVisitedAt) : null;
      if (lastVisitedAtMs !== null && lastVisitedAtMs >= completedAtMs) continue;
      if (input.nowMs - completedAtMs > recentOutcomeWindowMs) continue;
    } else {
      activeCount += 1;
      if (projected.phase === "waiting_for_approval" || projected.phase === "waiting_for_input") {
        attentionCount += 1;
      }
    }

    const updatedMs = Date.parse(projected.updatedAt);
    const sortUpdatedMs = Number.isFinite(updatedMs) ? updatedMs : input.nowMs;
    const sortOrderMs =
      projected.phase === "running" || projected.phase === "starting"
        ? liveActivityStableRunOrderMs(thread)
        : sortUpdatedMs;
    rows.push({
      environmentId: projected.environmentId,
      threadId: projected.threadId,
      projectTitle: truncateLiveActivityField(projected.projectTitle || "T3 Code", 48),
      threadTitle: truncateLiveActivityField(projected.threadTitle || "Untitled thread", 80),
      modelTitle: truncateLiveActivityField(projected.modelTitle || "", 40),
      phase: projected.phase,
      status: agentAwarenessPhaseStatus(projected.phase),
      updatedAt: projected.updatedAt,
      deepLink: projected.deepLink,
      sortUpdatedMs,
      sortOrderMs,
    });
  }

  rows.sort((a, b) => {
    const priorityDiff = liveActivityPhasePriority(a.phase) - liveActivityPhasePriority(b.phase);
    if (priorityDiff !== 0) return priorityDiff;
    const timeDiff = b.sortOrderMs - a.sortOrderMs;
    if (timeDiff !== 0) return timeDiff;
    return a.threadId.localeCompare(b.threadId);
  });

  const activities: Array<DirectLiveActivityRow> = rows.slice(0, maxRows).map((row) => ({
    environmentId: row.environmentId,
    threadId: row.threadId,
    projectTitle: row.projectTitle,
    threadTitle: row.threadTitle,
    modelTitle: row.modelTitle,
    phase: row.phase,
    status: row.status,
    updatedAt: row.updatedAt,
    deepLink: row.deepLink,
  }));

  const hasFailure = activities.some((row) => row.phase === "failed");
  const subtitle =
    attentionCount > 0
      ? `${attentionCount} ${attentionCount === 1 ? "agent needs" : "agents need"} attention`
      : activeCount > 0
        ? `${activeCount} active ${activeCount === 1 ? "agent" : "agents"}`
        : hasFailure
          ? "Agent work failed"
          : activities.length > 0
            ? "Agent work completed"
            : "No active agents";

  const newestUpdatedMs = rows.reduce((max, row) => Math.max(max, row.sortUpdatedMs), 0);
  const updatedAt = DateTime.formatIso(
    DateTime.makeUnsafe(newestUpdatedMs > 0 ? newestUpdatedMs : input.nowMs),
  );

  return {
    title: "T3 Code",
    subtitle,
    activeCount,
    updatedAt,
    ...(input.urlScheme ? { urlScheme: input.urlScheme } : {}),
    activities,
  };
}
