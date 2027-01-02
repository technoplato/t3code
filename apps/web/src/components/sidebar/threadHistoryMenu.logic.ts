import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  effectiveSnoozed,
  hasUnseenPermissionDenial,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  isThreadUnread,
  resolveThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { OrchestrationV2ThreadHistoryPreview } from "@t3tools/contracts/orchestrationV2";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { parseTimestampDate } from "../../timestampFormat";
import { resolveThreadLastVisitedAt, resolveWorkingStartedAt } from "../Sidebar.logic";

export type ThreadHistoryStatusKind =
  | "preparing"
  | "working"
  | "waiting"
  | "approval"
  | "input"
  | "action"
  | "request"
  | "limited"
  | "failed"
  | "woke"
  | "done"
  | "stopped";

export interface ThreadHistoryStatusBadge {
  readonly kind: ThreadHistoryStatusKind;
  readonly label: string;
  readonly startedAt: string | null;
}

export interface ThreadHistorySummary {
  readonly role: "assistant" | "user" | "status";
  readonly text: string;
}

export interface ThreadHistoryItemPresentation {
  readonly status: ThreadHistoryStatusBadge | null;
  readonly readState: "unread" | "read" | null;
  readonly isSnoozed: boolean;
  readonly summary: ThreadHistorySummary | null;
  readonly latestUserText: string | null;
  readonly latestAssistantText: string | null;
  readonly activeActivity: string | null;
  readonly fallbackStatusText: string | null;
  readonly branch: string | null;
  readonly activityTimestamp: string | null;
  readonly visitedTimestamp: string | null;
  readonly showVisitedTime: boolean;
}

const ACTIVE_HISTORY_STATUS_KINDS = new Set<ThreadHistoryStatusKind>([
  "preparing",
  "working",
  "waiting",
  "approval",
  "input",
]);

function normalizeOptionalText(text: string | null | undefined): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function matchesThreadHistorySearch(
  fields: ReadonlyArray<string | null | undefined>,
  query: string,
): boolean {
  const normalizedQuery = query.trim().toLowerCase();
  if (normalizedQuery.length === 0) return true;
  const tokens = normalizedQuery.split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length === 0) return true;
  const haystack = fields
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .join(" ")
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function compactFallbackText(text: string | null | undefined, maxChars = 220): string | null {
  if (!text) return null;
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length === 0) return null;
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars).trimEnd()}…`;
}

function resolveFallbackSummary(
  shell: EnvironmentThreadShell | undefined,
): ThreadHistorySummary | null {
  if (shell === undefined) return null;
  const errorText = compactFallbackText(shell.source.lastError);
  if (errorText !== null) {
    return { role: "status", text: errorText };
  }
  const goalObjective = compactFallbackText(shell.goal?.objective);
  if (goalObjective !== null) {
    return { role: "status", text: goalObjective };
  }
  return null;
}

export function resolveThreadHistoryItemPresentation(
  input: {
    readonly shell: EnvironmentThreadShell | undefined;
    readonly preview: OrchestrationV2ThreadHistoryPreview | undefined;
    readonly visitedAt: number;
    readonly localLastVisitedAt: string | undefined;
    readonly nowIso: string;
  },
  resolve: MessageResolver = mSource,
): ThreadHistoryItemPresentation {
  const { shell, preview, visitedAt, localLastVisitedAt, nowIso } = input;
  const visitedTimestamp =
    Number.isFinite(visitedAt) && visitedAt > 0 ? new Date(visitedAt).toISOString() : null;

  let status: ThreadHistoryStatusBadge | null = null;
  let readState: "unread" | "read" | null = null;
  const isSnoozed = shell !== undefined ? effectiveSnoozed(shell, { now: nowIso }) : false;

  if (shell !== undefined) {
    const lastVisitedAt = resolveThreadLastVisitedAt(shell.lastVisitedAt, localLastVisitedAt);
    const threadWithVisit = { ...shell, lastVisitedAt };
    const rowStatus = resolveThreadListStatus(threadWithVisit);
    const wokeAt = threadWokeAt(shell, { now: nowIso });
    const lastVisitedDate = lastVisitedAt === undefined ? null : parseTimestampDate(lastVisitedAt);
    const wokeAtDate = wokeAt === null ? null : parseTimestampDate(wokeAt);
    const isWoke =
      wokeAtDate !== null &&
      (lastVisitedDate === null || lastVisitedDate < wokeAtDate) &&
      shell.settledOverride !== "settled";
    const isUnread = isThreadUnread(threadWithVisit) || isWoke;

    if (rowStatus === "preparing") {
      status = {
        kind: "preparing",
        label: resolve(msg("Setting up")),
        startedAt: resolveWorkingStartedAt(shell),
      };
    } else if (rowStatus === "working") {
      status = {
        kind: "working",
        label: resolve(
          shell.goal?.status === "active"
            ? msg({ context: "thread status: working on a goal" })`Goal`
            : msg({ context: "thread status" })`Working`,
        ),
        startedAt: resolveWorkingStartedAt(shell),
      };
    } else if (rowStatus === "waiting") {
      status = {
        kind: "waiting",
        label: resolve(msg({ context: "thread status" })`Waiting`),
        startedAt: null,
      };
    } else if (rowStatus === "approval") {
      status = {
        kind: "approval",
        label: resolve(msg({ context: "thread status: needs approval" })`Approval`),
        startedAt: null,
      };
    } else if (rowStatus === "input") {
      status = {
        kind: "input",
        label: resolve(msg({ context: "thread status: needs user input" })`Input`),
        startedAt: null,
      };
    } else if (
      rowStatus === "action" ||
      (rowStatus === "ready" && hasUnseenPermissionDenial(threadWithVisit))
    ) {
      status = {
        kind: "action",
        label: resolve(
          msg({
            context:
              "thread status: the agent waits until the user does something outside the thread",
          })`Needs you`,
        ),
        startedAt: null,
      };
    } else if (rowStatus === "request") {
      status = {
        kind: "request",
        label: resolve(msg({ context: "thread status: guest request" })`Request`),
        startedAt: null,
      };
    } else if (rowStatus === "limited") {
      status = {
        kind: "limited",
        label: resolve(msg({ context: "thread status: usage limited" })`Limited`),
        startedAt: null,
      };
    } else if (rowStatus === "failed") {
      status = {
        kind: "failed",
        label: resolve(msg({ context: "thread status" })`Failed`),
        startedAt: null,
      };
    } else if (isWoke) {
      status = {
        kind: "woke",
        label: resolve(msg({ context: "thread status: woke from snooze" })`Woke`),
        startedAt: null,
      };
    } else if (
      shell.latestRun?.status === "interrupted" ||
      shell.latestRun?.status === "cancelled"
    ) {
      status = {
        kind: "stopped",
        label: resolve(msg({ context: "thread status" })`Stopped`),
        startedAt: null,
      };
    } else if (shell.latestRun !== null || preview !== undefined) {
      status = {
        kind: "done",
        label: resolve(msg({ context: "thread status" })`Done`),
        startedAt: null,
      };
    }

    if (isUnread) {
      readState = "unread";
    } else if (rowStatus !== "preparing" && rowStatus !== "working" && rowStatus !== "waiting") {
      readState = "read";
    }
  } else {
    if (preview !== undefined) {
      status = {
        kind: "done",
        label: resolve(msg({ context: "thread status" })`Done`),
        startedAt: null,
      };
    }
    readState = "read";
  }

  const fallbackSummary = resolveFallbackSummary(shell);
  const summary: ThreadHistorySummary | null =
    preview !== undefined && preview.text.length > 0
      ? { role: preview.role, text: preview.text }
      : fallbackSummary;

  const latestUserText =
    normalizeOptionalText(preview?.latestUserText) ??
    (preview?.role === "user" ? normalizeOptionalText(preview.text) : null);
  const rawLatestAssistantText =
    normalizeOptionalText(preview?.latestAssistantText) ??
    (preview?.role === "assistant" ? normalizeOptionalText(preview.text) : null);
  const latestAssistantText =
    rawLatestAssistantText !== null && rawLatestAssistantText !== latestUserText
      ? rawLatestAssistantText
      : null;
  const activeActivity =
    status !== null && ACTIVE_HISTORY_STATUS_KINDS.has(status.kind)
      ? normalizeOptionalText(preview?.activeActivity)
      : null;
  const fallbackStatusText =
    latestUserText === null && latestAssistantText === null
      ? (fallbackSummary?.text ?? null)
      : status?.kind === "failed"
        ? normalizeOptionalText(shell?.source.lastError)
        : null;
  const branch = normalizeOptionalText(shell?.branch);

  const activityTimestamp =
    shell?.latestRun?.completedAt ??
    preview?.updatedAt ??
    shell?.updatedAt ??
    visitedTimestamp ??
    null;

  const showVisitedTime = visitedTimestamp !== null;

  return {
    status,
    readState,
    isSnoozed,
    summary,
    latestUserText,
    latestAssistantText,
    activeActivity,
    fallbackStatusText,
    branch,
    activityTimestamp,
    visitedTimestamp,
    showVisitedTime,
  };
}
