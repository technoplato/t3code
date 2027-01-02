import { EnvironmentId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isListedThreadLineage,
  type OrchestrationV2PendingRuntimeRequestSummary,
  type OrchestrationV2ThreadHistoryPreview,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { isAutomatedQuietCompletion } from "@t3tools/shared/agentAwareness";
import { backgroundWorkNeedsUserAction } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { mSource, msg, type M } from "gt-i18n";

import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell, PendingSubagentRequest } from "./models.ts";

export type UnreadNotificationKind = "approval" | "input" | "plan" | "failure" | "completion";

export type UnreadNotificationStatusFilter =
  | "attention"
  | "approval"
  | "input"
  | "plan"
  | "failure"
  | "completion";

export interface UnreadNotificationItem {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly projectKey: string | null;
  readonly title: string;
  readonly preview: string | null;
  readonly kind: UnreadNotificationKind;
  readonly timestampMs: number;
  readonly projectTitle: string | null;
  readonly environmentLabel: string | null;
  readonly branch: string | null;
  readonly lastError: string | null;
  readonly goalObjective: string | null;
  readonly backgroundTaskDescription: string | null;
  readonly pendingRequestKind: OrchestrationV2PendingRuntimeRequestSummary["kind"] | null;
  readonly pendingGuestMessageCount: number;
  readonly deepLink: string;
  readonly canMarkRead: boolean;
}

export interface UnreadNotificationFilterState {
  readonly statuses: ReadonlyArray<UnreadNotificationStatusFilter>;
  readonly projectKey: string | null;
}

export interface UnreadNotificationStatusChip {
  readonly key: UnreadNotificationStatusFilter;
  readonly count: number;
  readonly active: boolean;
}

export interface UnreadNotificationProjectChip {
  readonly key: string;
  readonly title: string;
  readonly count: number;
  readonly totalCount: number;
  readonly active: boolean;
  readonly sampleEnvironmentId: EnvironmentId;
  readonly sampleProjectId: ProjectId;
}

export interface UnreadNotificationView {
  readonly activeProjectKey: string | null;
  readonly filteredItems: ReadonlyArray<UnreadNotificationItem>;
  readonly attentionItems: ReadonlyArray<UnreadNotificationItem>;
  readonly completedItems: ReadonlyArray<UnreadNotificationItem>;
  readonly showEnvironmentLabel: boolean;
  readonly statusChips: ReadonlyArray<UnreadNotificationStatusChip>;
  readonly projectChips: ReadonlyArray<UnreadNotificationProjectChip>;
  readonly allStatusCount: number;
  readonly hasProjectFilter: boolean;
  readonly hasActiveFilter: boolean;
  readonly totalCount: number;
  readonly filteredCount: number;
}

export type UnreadNotificationSummaryRole = "error" | "activity" | "assistant" | "user" | "goal";

export interface UnreadNotificationDetail {
  readonly statusLabel: string;
  readonly summary: string | null;
  readonly summaryRole: UnreadNotificationSummaryRole | null;
  readonly summaryText: string | null;
  readonly metadataLine: string;
}

export const EMPTY_UNREAD_NOTIFICATION_FILTERS: UnreadNotificationFilterState = Object.freeze({
  statuses: Object.freeze([]),
  projectKey: null,
});

const UNREAD_NOTIFICATION_STATUS_FILTER_ORDER: ReadonlyArray<UnreadNotificationStatusFilter> =
  Object.freeze(["attention", "approval", "input", "plan", "failure", "completion"]);

const ALWAYS_VISIBLE_STATUS_FILTERS: ReadonlySet<UnreadNotificationStatusFilter> = new Set([
  "attention",
  "failure",
  "completion",
]);

const UNREAD_NOTIFICATION_PREVIEW_LIMIT = 60;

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

function normalizePreview(text: string | null | undefined, maxChars = 240): string | null {
  if (!text) return null;
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed.length === 0) return null;
  return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, maxChars).trimEnd()}…`;
}

function normalizeProjectKey(projectTitle: string | null): string | null {
  if (!projectTitle) return null;
  const normalized = projectTitle.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

function latestUserActionTask(shell: OrchestrationV2ThreadShell): {
  readonly timestampMs: number | null;
  readonly description: string | null;
} {
  let latestTimestamp: number | null = null;
  let latestDescription: string | null = null;
  for (const task of shell.pendingBackgroundTasks ?? []) {
    if (task.needsUserAction !== true) continue;
    const timestamp = parseIsoMs(task.needsUserActionAt);
    const description = normalizePreview(task.description);
    if (
      latestTimestamp === null ||
      (timestamp !== null && timestamp > latestTimestamp) ||
      (latestDescription === null && description !== null)
    ) {
      if (timestamp !== null && (latestTimestamp === null || timestamp > latestTimestamp)) {
        latestTimestamp = timestamp;
      }
      if (description !== null) {
        latestDescription = description;
      }
    }
  }
  return { timestampMs: latestTimestamp, description: latestDescription };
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
  readonly localLastVisitedAt?: string | null | undefined;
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
  const projectKey = normalizeProjectKey(projectTitle);
  const environmentLabel = input.environmentLabel?.trim() || null;
  const branch = shell.branch?.trim() || null;
  const lastError = normalizePreview(shell.lastError);
  const goalObjective = normalizePreview(shell.goal?.objective);
  const pendingGuestMessageCount = shell.pendingGuestMessageCount ?? 0;
  const deepLink = encodeThreadDeepLink(environmentId, shell.id);
  const fallbackUpdatedAtMs = toEpochMs(shell.updatedAt) ?? toEpochMs(shell.createdAt) ?? 0;

  const base = {
    environmentId,
    threadId: shell.id,
    projectId: shell.projectId,
    projectKey,
    title,
    preview,
    projectTitle,
    environmentLabel,
    branch,
    lastError,
    goalObjective,
    backgroundTaskDescription: null,
    pendingRequestKind: null,
    pendingGuestMessageCount,
    deepLink,
  };

  if (
    shell.pendingRuntimeRequest !== null &&
    shell.pendingRuntimeRequest.kind !== "auth_refresh" &&
    shell.pendingRuntimeRequest.kind !== "dynamic_tool_call"
  ) {
    const kind: UnreadNotificationKind =
      shell.pendingRuntimeRequest.kind === "user_input" ? "input" : "approval";
    return {
      ...base,
      kind,
      timestampMs: toEpochMs(shell.pendingRuntimeRequest.createdAt) ?? fallbackUpdatedAtMs,
      pendingRequestKind: shell.pendingRuntimeRequest.kind,
      canMarkRead: false,
    };
  }

  if (input.pendingSubagentRequest != null) {
    return {
      ...base,
      kind: input.pendingSubagentRequest === "user_input" ? "input" : "approval",
      timestampMs: fallbackUpdatedAtMs,
      canMarkRead: false,
    };
  }

  if (backgroundWorkNeedsUserAction(shell.pendingBackgroundTasks ?? [])) {
    const task = latestUserActionTask(shell);
    return {
      ...base,
      kind: "input",
      timestampMs: task.timestampMs ?? fallbackUpdatedAtMs,
      backgroundTaskDescription: task.description,
      canMarkRead: false,
    };
  }

  if (pendingGuestMessageCount > 0) {
    return {
      ...base,
      kind: "input",
      timestampMs: fallbackUpdatedAtMs,
      canMarkRead: false,
    };
  }

  if (shell.hasActionableProposedPlan && shell.status !== "running") {
    return {
      ...base,
      kind: "plan",
      timestampMs: toEpochMs(shell.latestRunCompletedAt) ?? fallbackUpdatedAtMs,
      canMarkRead: false,
    };
  }

  if (
    (shell.status === "completed" || shell.status === "failed") &&
    shell.latestRunStopRequested !== true
  ) {
    const quiet = shell.latestRunQuiet === true;
    if (
      shell.status === "completed" &&
      shell.latestRunPermissionDenied !== true &&
      // These describe the quiet run, not the result before it.
      isAutomatedQuietCompletion(
        quiet ? { ...shell, latestRunQuiet: false, latestRunBackgroundWake: false } : shell,
      )
    ) {
      return null;
    }
    if (
      shell.status === "failed" &&
      (shell.delegatedFrom != null ||
        (shell.latestRunHasOutputSchema === true && shell.createdBy !== "user"))
    ) {
      return null;
    }
    const completedAtMs = toEpochMs(quiet ? shell.lastResultAt : shell.latestRunCompletedAt);
    if (completedAtMs === null) return null;
    if (input.nowMs !== undefined && isSnoozedTerminalRun(shell, completedAtMs, input.nowMs)) {
      return null;
    }
    const lastVisitedAtMs =
      shell.lastVisitedAt === undefined
        ? parseIsoMs(input.localLastVisitedAt)
        : toEpochMs(shell.lastVisitedAt);
    if (lastVisitedAtMs !== null && lastVisitedAtMs >= completedAtMs) return null;
    return {
      ...base,
      kind: shell.status === "failed" ? "failure" : "completion",
      timestampMs: completedAtMs,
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

export function deriveUnreadNotifications(input: {
  readonly threads: ReadonlyArray<
    Pick<
      EnvironmentThreadShell,
      "environmentId" | "id" | "projectId" | "source" | "pendingSubagentRequest"
    >
  >;
  readonly projectTitleByKey?: ReadonlyMap<string, string> | undefined;
  readonly environmentLabelOf?:
    | ((environmentId: EnvironmentId) => string | null | undefined)
    | undefined;
  readonly localLastVisitedAtOf?:
    | ((environmentId: EnvironmentId, threadId: ThreadId) => string | null | undefined)
    | undefined;
  readonly delegatedUnderParent?: ReadonlySet<string> | undefined;
  readonly nowMs?: number | undefined;
}): Array<UnreadNotificationItem> {
  if (input.threads.length === 0) return [];
  const {
    delegatedUnderParent,
    projectTitleByKey,
    environmentLabelOf,
    localLastVisitedAtOf,
    nowMs,
  } = input;
  const items: Array<UnreadNotificationItem> = [];
  for (const thread of input.threads) {
    if (
      delegatedUnderParent !== undefined &&
      delegatedUnderParent.size > 0 &&
      delegatedUnderParent.has(
        threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
      )
    ) {
      continue;
    }
    const item = deriveUnreadNotificationFromShell({
      environmentId: thread.environmentId,
      shell: thread.source,
      pendingSubagentRequest: thread.pendingSubagentRequest,
      projectTitle: projectTitleByKey?.get(`${thread.environmentId}:${thread.projectId}`),
      environmentLabel: environmentLabelOf?.(thread.environmentId) ?? null,
      localLastVisitedAt: localLastVisitedAtOf?.(thread.environmentId, thread.id) ?? null,
      nowMs,
    });
    if (item !== null) {
      items.push(item);
    }
  }
  return sortUnreadNotifications(items);
}

export function partitionUnreadNotifications(items: ReadonlyArray<UnreadNotificationItem>): {
  readonly attentionItems: ReadonlyArray<UnreadNotificationItem>;
  readonly completedItems: ReadonlyArray<UnreadNotificationItem>;
  readonly showEnvironmentLabel: boolean;
} {
  const attentionItems: Array<UnreadNotificationItem> = [];
  const completedItems: Array<UnreadNotificationItem> = [];
  const environments = new Set<EnvironmentId>();
  for (const item of items) {
    environments.add(item.environmentId);
    if (item.canMarkRead) {
      completedItems.push(item);
    } else {
      attentionItems.push(item);
    }
  }
  return {
    attentionItems,
    completedItems,
    showEnvironmentLabel: environments.size > 1,
  };
}

export function matchesUnreadNotificationStatusFilter(
  kind: UnreadNotificationKind,
  statuses: ReadonlyArray<UnreadNotificationStatusFilter>,
): boolean {
  if (statuses.length === 0) return true;
  for (const status of statuses) {
    if (status === "attention") {
      if (kind === "approval" || kind === "input" || kind === "plan") return true;
    } else if (status === kind) {
      return true;
    }
  }
  return false;
}

export function toggleUnreadNotificationStatusFilter(
  statuses: ReadonlyArray<UnreadNotificationStatusFilter>,
  key: UnreadNotificationStatusFilter,
): ReadonlyArray<UnreadNotificationStatusFilter> {
  const next = new Set(statuses);
  if (next.has(key)) {
    next.delete(key);
  } else {
    next.add(key);
  }
  return UNREAD_NOTIFICATION_STATUS_FILTER_ORDER.filter((candidate) => next.has(candidate));
}

/**
 * Faceted filtering and counts for Unread notifications across status and project axes:
 * status chips count within the active project, project chips count within the active statuses.
 */
export function deriveUnreadNotificationView(
  items: ReadonlyArray<UnreadNotificationItem>,
  filters: UnreadNotificationFilterState = EMPTY_UNREAD_NOTIFICATION_FILTERS,
): UnreadNotificationView {
  const projectsByKey = new Map<
    string,
    {
      readonly title: string;
      totalCount: number;
      facetedCount: number;
      readonly sampleEnvironmentId: EnvironmentId;
      readonly sampleProjectId: ProjectId;
    }
  >();

  for (const item of items) {
    if (item.projectKey === null || item.projectTitle === null) continue;
    const existing = projectsByKey.get(item.projectKey);
    const matchesStatus = matchesUnreadNotificationStatusFilter(item.kind, filters.statuses);
    if (existing === undefined) {
      projectsByKey.set(item.projectKey, {
        title: item.projectTitle,
        totalCount: 1,
        facetedCount: matchesStatus ? 1 : 0,
        sampleEnvironmentId: item.environmentId,
        sampleProjectId: item.projectId,
      });
    } else {
      existing.totalCount += 1;
      if (matchesStatus) existing.facetedCount += 1;
    }
  }

  const activeProjectKey =
    filters.projectKey !== null && projectsByKey.has(filters.projectKey)
      ? filters.projectKey
      : null;

  const projectScopedItems =
    activeProjectKey === null
      ? items
      : items.filter((item) => item.projectKey === activeProjectKey);

  const filteredItems =
    filters.statuses.length === 0
      ? projectScopedItems
      : projectScopedItems.filter((item) =>
          matchesUnreadNotificationStatusFilter(item.kind, filters.statuses),
        );

  const activeStatusSet = new Set(filters.statuses);
  const statusChips: Array<UnreadNotificationStatusChip> = [];
  for (const key of UNREAD_NOTIFICATION_STATUS_FILTER_ORDER) {
    let count = 0;
    for (const item of projectScopedItems) {
      if (matchesUnreadNotificationStatusFilter(item.kind, [key])) count += 1;
    }
    const active = activeStatusSet.has(key);
    if (ALWAYS_VISIBLE_STATUS_FILTERS.has(key) || count > 0 || active) {
      statusChips.push({ key, count, active });
    }
  }

  const projectChips: Array<UnreadNotificationProjectChip> = Array.from(
    projectsByKey.entries(),
    ([key, entry]): UnreadNotificationProjectChip => ({
      key,
      title: entry.title,
      count: entry.facetedCount,
      totalCount: entry.totalCount,
      active: activeProjectKey === key,
      sampleEnvironmentId: entry.sampleEnvironmentId,
      sampleProjectId: entry.sampleProjectId,
    }),
  ).sort((left, right) => {
    if (right.count !== left.count) return right.count - left.count;
    if (right.totalCount !== left.totalCount) return right.totalCount - left.totalCount;
    return left.title.localeCompare(right.title);
  });

  const { attentionItems, completedItems, showEnvironmentLabel } =
    partitionUnreadNotifications(filteredItems);

  return {
    activeProjectKey,
    filteredItems,
    attentionItems,
    completedItems,
    showEnvironmentLabel,
    statusChips,
    projectChips,
    allStatusCount: projectScopedItems.length,
    hasProjectFilter: projectChips.length > 1 || activeProjectKey !== null,
    hasActiveFilter: filters.statuses.length > 0 || activeProjectKey !== null,
    totalCount: items.length,
    filteredCount: filteredItems.length,
  };
}

export function unreadNotificationVisitedTimestamp(
  itemTimestampMs: number,
  nowMs: number = DateTime.toEpochMillis(DateTime.nowUnsafe()),
): string {
  return DateTime.formatIso(DateTime.makeUnsafe(Math.max(nowMs, itemTimestampMs)));
}

export function unreadNotificationKindLabel(
  kind: UnreadNotificationKind,
  resolve: M = mSource,
): string {
  switch (kind) {
    case "approval":
      return resolve(msg("Approval needed"));
    case "input":
      return resolve(msg("Input needed"));
    case "plan":
      return resolve(msg("Plan ready"));
    case "failure":
      return resolve(msg("Thread failed"));
    case "completion":
      return resolve(msg("Thread completed"));
  }
}

export function unreadNotificationStatusFilterLabel(
  filter: UnreadNotificationStatusFilter,
  resolve: M = mSource,
): string {
  switch (filter) {
    case "attention":
      return resolve(msg("Needs attention"));
    case "approval":
      return resolve(msg({ context: "unread notification status filter" })`Approval`);
    case "input":
      return resolve(msg({ context: "unread notification status filter" })`Input`);
    case "plan":
      return resolve(msg({ context: "unread notification status filter" })`Plan`);
    case "failure":
      return resolve(msg({ context: "unread notification status filter" })`Failed`);
    case "completion":
      return resolve(msg({ context: "unread notification status filter" })`Completed`);
  }
}

export function unreadNotificationCountSubtitle(rawCount: number, resolve: M = mSource): string {
  const count = Math.max(0, Math.floor(rawCount));
  return count > 0 ? resolve(msg`${{ count }} unread`) : resolve(msg("All caught up"));
}

function resolveNotificationStatusLabel(item: UnreadNotificationItem, resolve: M): string {
  if (item.kind === "approval") {
    switch (item.pendingRequestKind) {
      case "command":
        return resolve(msg("Approve command"));
      case "file-change":
        return resolve(msg("Approve file edit"));
      case "file-read":
        return resolve(msg("Approve file read"));
      default:
        return unreadNotificationKindLabel(item.kind, resolve);
    }
  }
  if (item.kind === "input" && item.pendingGuestMessageCount > 0) {
    return resolve(msg("Guest message"));
  }
  return unreadNotificationKindLabel(item.kind, resolve);
}

/**
 * Combines shell metadata and a fetched history preview into the single status label,
 * human summary line (error, live activity, assistant reply, user prompt, or goal),
 * and compact metadata line shown on every client's unread notification row.
 */
export function resolveUnreadNotificationDetail(
  item: UnreadNotificationItem,
  preview: OrchestrationV2ThreadHistoryPreview | undefined,
  options: { readonly showEnvironmentLabel: boolean },
  resolve: M = mSource,
): UnreadNotificationDetail {
  const statusLabel = resolveNotificationStatusLabel(item, resolve);

  const activeActivity = normalizePreview(preview?.activeActivity);
  const latestAssistant = normalizePreview(preview?.latestAssistantText);
  const previewText = normalizePreview(preview?.text);
  const latestUser = normalizePreview(preview?.latestUserText);

  let summary: string | null = null;
  let summaryRole: UnreadNotificationSummaryRole | null = null;

  if (item.kind === "failure" && item.lastError !== null) {
    summary = item.lastError;
    summaryRole = "error";
  } else if (activeActivity !== null) {
    summary = activeActivity;
    summaryRole = "activity";
  } else if (item.backgroundTaskDescription !== null) {
    summary = item.backgroundTaskDescription;
    summaryRole = "activity";
  } else if (latestAssistant !== null) {
    summary = latestAssistant;
    summaryRole = "assistant";
  } else if (previewText !== null) {
    summary = previewText;
    summaryRole = preview?.role === "user" ? "user" : "assistant";
  } else if (latestUser !== null) {
    summary = latestUser;
    summaryRole = "user";
  } else if (item.preview !== null) {
    summary = item.preview;
    summaryRole = "assistant";
  } else if (item.goalObjective !== null) {
    summary = item.goalObjective;
    summaryRole = "goal";
  }

  const summaryText =
    summary === null
      ? null
      : summaryRole === "activity"
        ? resolve(msg`Now: ${{ text: summary }}`)
        : summaryRole === "user"
          ? resolve(msg`You: ${{ text: summary }}`)
          : summary;

  const metadataLine = [
    statusLabel,
    ...(item.projectTitle ? [item.projectTitle] : []),
    ...(item.branch ? [item.branch] : []),
    ...(options.showEnvironmentLabel && item.environmentLabel ? [item.environmentLabel] : []),
  ].join(" · ");

  return {
    statusLabel,
    summary,
    summaryRole,
    summaryText,
    metadataLine,
  };
}

const PreviewTargetsSchema = Schema.fromJsonString(
  Schema.Array(Schema.Tuple([EnvironmentId, Schema.Array(ThreadId)])),
);
const encodePreviewTargets = Schema.encodeSync(PreviewTargetsSchema);
const decodePreviewTargets = Schema.decodeUnknownSync(PreviewTargetsSchema);

const EMPTY_PREVIEWS_MAP: ReadonlyMap<string, OrchestrationV2ThreadHistoryPreview> = new Map();

/** Encodes a stable per-environment key for batching `threadHistoryPreviews` queries. */
export function encodeUnreadNotificationPreviewTargets(
  items: ReadonlyArray<Pick<UnreadNotificationItem, "environmentId" | "threadId">>,
  limit = UNREAD_NOTIFICATION_PREVIEW_LIMIT,
): string {
  if (items.length === 0 || limit <= 0) return "";
  const byEnv = new Map<EnvironmentId, Array<ThreadId>>();
  for (const item of items.slice(0, limit)) {
    const list = byEnv.get(item.environmentId);
    if (list) {
      list.push(item.threadId);
    } else {
      byEnv.set(item.environmentId, [item.threadId]);
    }
  }
  return encodePreviewTargets(
    Array.from(byEnv.entries())
      .map(([environmentId, ids]) => [environmentId, [...new Set(ids)].sort()] as const)
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

/**
 * Shared Atom family fetching `threadHistoryPreviews` for unread notifications across
 * environments. Passing `""` returns an empty map without issuing any RPCs.
 */
export function createUnreadNotificationPreviewsAtom<E>(
  threadHistoryPreviews: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly threadIds: ReadonlyArray<ThreadId> };
  }) => Atom.Atom<
    AsyncResult.AsyncResult<Record<ThreadId, OrchestrationV2ThreadHistoryPreview>, E>
  >,
) {
  return Atom.family((targetsKey: string) =>
    Atom.make((get): ReadonlyMap<string, OrchestrationV2ThreadHistoryPreview> => {
      if (targetsKey.length === 0) return EMPTY_PREVIEWS_MAP;
      const merged = new Map<string, OrchestrationV2ThreadHistoryPreview>();
      const targets = decodePreviewTargets(targetsKey);
      for (const [environmentId, threadIds] of targets) {
        const result = get(threadHistoryPreviews({ environmentId, input: { threadIds } }));
        const data = Option.getOrUndefined(AsyncResult.value(result));
        if (!data) continue;
        for (const [threadId, preview] of Object.entries(data)) {
          merged.set(threadKey({ environmentId, threadId: ThreadId.make(threadId) }), preview);
        }
      }
      return merged;
    }),
  );
}
