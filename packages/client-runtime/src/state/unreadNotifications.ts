import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  backgroundWorkNeedsUserAction,
  monitorHoldsWakeCompletion,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import type { PendingSubagentRequest } from "./models.ts";

export type UnreadNotificationKind = "approval" | "input" | "plan" | "failure" | "completion";

export interface UnreadNotificationItem {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly preview: string | null;
  readonly kind: UnreadNotificationKind;
  readonly timestampMs: number;
  readonly projectTitle: string | null;
  readonly environmentLabel: string | null;
  readonly deepLink: string;
  readonly canMarkRead: boolean;
}

function toEpochMs(value: DateTime.Utc | null | undefined): number | null {
  return value == null ? null : DateTime.toEpochMillis(value);
}

function parseIsoMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = DateTime.make(value);
  return Option.isSome(parsed) ? DateTime.toEpochMillis(parsed.value) : null;
}

function encodeThreadDeepLink(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
}

function normalizePreview(text: string | null | undefined): string | null {
  if (!text) return null;
  const trimmed = text.replace(/\s+/g, " ").trim();
  return trimmed.length > 0 ? trimmed : null;
}

function latestUserActionTaskTimestampMs(shell: OrchestrationV2ThreadShell): number | null {
  let latest: number | null = null;
  for (const task of shell.pendingBackgroundTasks ?? []) {
    if (task.needsUserAction !== true) continue;
    const timestamp = parseIsoMs(task.needsUserActionAt);
    if (timestamp !== null && (latest === null || timestamp > latest)) {
      latest = timestamp;
    }
  }
  return latest;
}

function isSnoozedTerminalRun(
  shell: OrchestrationV2ThreadShell,
  completedAtMs: number,
  nowMs: number,
): boolean {
  const snoozedUntilMs = toEpochMs(shell.snoozedUntil);
  if (snoozedUntilMs === null || snoozedUntilMs <= nowMs) return false;
  if (shell.status === "failed") {
    const snoozedAtMs = toEpochMs(shell.snoozedAt);
    if (snoozedAtMs !== null && completedAtMs > snoozedAtMs) return false;
  }
  return true;
}

/**
 * Derives an unread notification entry from a thread shell when the thread currently
 * requires attention (approval, input, subagent request, plan) or has an unread completed/failed run.
 */
export function deriveUnreadNotificationFromShell(input: {
  readonly environmentId: EnvironmentId;
  readonly shell: OrchestrationV2ThreadShell;
  readonly pendingSubagentRequest?: PendingSubagentRequest | null | undefined;
  readonly projectTitle?: string | null | undefined;
  readonly environmentLabel?: string | null | undefined;
  readonly nowMs?: number | undefined;
}): UnreadNotificationItem | null {
  const { environmentId, shell } = input;
  if (
    shell.archivedAt !== null ||
    shell.deletedAt !== null ||
    shell.settledOverride === "settled" ||
    !isListedThreadLineage(shell.lineage)
  ) {
    return null;
  }

  const title = shell.title.trim();
  const preview = normalizePreview(shell.latestVisibleMessage?.text);
  const projectTitle = input.projectTitle?.trim() || null;
  const environmentLabel = input.environmentLabel?.trim() || null;
  const deepLink = encodeThreadDeepLink(environmentId, shell.id);
  const fallbackUpdatedAtMs = toEpochMs(shell.updatedAt) ?? toEpochMs(shell.createdAt) ?? 0;

  if (
    shell.pendingRuntimeRequest !== null &&
    shell.pendingRuntimeRequest.kind !== "auth_refresh" &&
    shell.pendingRuntimeRequest.kind !== "dynamic_tool_call"
  ) {
    const kind: UnreadNotificationKind =
      shell.pendingRuntimeRequest.kind === "user_input" ? "input" : "approval";
    return {
      environmentId,
      threadId: shell.id,
      title,
      preview,
      kind,
      timestampMs: toEpochMs(shell.pendingRuntimeRequest.createdAt) ?? fallbackUpdatedAtMs,
      projectTitle,
      environmentLabel,
      deepLink,
      canMarkRead: false,
    };
  }

  if (input.pendingSubagentRequest != null) {
    return {
      environmentId,
      threadId: shell.id,
      title,
      preview,
      kind: input.pendingSubagentRequest === "user_input" ? "input" : "approval",
      timestampMs: fallbackUpdatedAtMs,
      projectTitle,
      environmentLabel,
      deepLink,
      canMarkRead: false,
    };
  }

  if (backgroundWorkNeedsUserAction(shell.pendingBackgroundTasks ?? [])) {
    return {
      environmentId,
      threadId: shell.id,
      title,
      preview,
      kind: "input",
      timestampMs: latestUserActionTaskTimestampMs(shell) ?? fallbackUpdatedAtMs,
      projectTitle,
      environmentLabel,
      deepLink,
      canMarkRead: false,
    };
  }

  if ((shell.pendingGuestMessageCount ?? 0) > 0) {
    return {
      environmentId,
      threadId: shell.id,
      title,
      preview,
      kind: "input",
      timestampMs: fallbackUpdatedAtMs,
      projectTitle,
      environmentLabel,
      deepLink,
      canMarkRead: false,
    };
  }

  if (shell.hasActionableProposedPlan && shell.status !== "running") {
    return {
      environmentId,
      threadId: shell.id,
      title,
      preview,
      kind: "plan",
      timestampMs: toEpochMs(shell.latestRunCompletedAt) ?? fallbackUpdatedAtMs,
      projectTitle,
      environmentLabel,
      deepLink,
      canMarkRead: false,
    };
  }

  if (
    (shell.status === "completed" || shell.status === "failed") &&
    shell.latestRunStopRequested !== true &&
    shell.latestRunQuiet !== true
  ) {
    if (shell.status === "completed" && monitorHoldsWakeCompletion(shell)) {
      return null;
    }
    const completedAtMs = toEpochMs(shell.latestRunCompletedAt);
    if (completedAtMs === null) return null;
    if (input.nowMs !== undefined && isSnoozedTerminalRun(shell, completedAtMs, input.nowMs)) {
      return null;
    }
    const lastVisitedAtMs = toEpochMs(shell.lastVisitedAt);
    if (lastVisitedAtMs !== null && lastVisitedAtMs >= completedAtMs) return null;
    return {
      environmentId,
      threadId: shell.id,
      title,
      preview,
      kind: shell.status === "failed" ? "failure" : "completion",
      timestampMs: completedAtMs,
      projectTitle,
      environmentLabel,
      deepLink,
      canMarkRead: true,
    };
  }

  return null;
}

function priorityGroup(kind: UnreadNotificationKind): number {
  switch (kind) {
    case "approval":
    case "input":
    case "plan":
      return 0;
    case "failure":
    case "completion":
      return 1;
  }
}

/**
 * Places items awaiting a response (approval, input, plan) first, then unread completions
 * and failures, ordering newest first within each group.
 */
export function sortUnreadNotifications(
  items: ReadonlyArray<UnreadNotificationItem>,
): Array<UnreadNotificationItem> {
  return [...items].sort((left, right) => {
    const groupDiff = priorityGroup(left.kind) - priorityGroup(right.kind);
    if (groupDiff !== 0) return groupDiff;
    const timeDiff = right.timestampMs - left.timestampMs;
    if (timeDiff !== 0) return timeDiff;
    return left.deepLink.localeCompare(right.deepLink);
  });
}
