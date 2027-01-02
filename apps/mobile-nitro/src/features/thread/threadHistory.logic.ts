import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { resolveThreadWorkedProviderIds } from "@t3tools/client-runtime/state/models";
import {
  resolveFallbackProviderDisplayName,
  resolveProviderInstanceDisplayName,
} from "@t3tools/client-runtime/state/provider-instance-display";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { resolveLastUserMessageTimestampMs } from "@t3tools/client-runtime/state/thread-inbox";
import {
  isThreadUnread,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-list";
import {
  resolveThreadHistoryRows,
  type ThreadHistoryFilterSubject,
  type ThreadHistoryRowShell,
  type ThreadHistorySortOrder,
  type ThreadVisit,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadHistoryPreview } from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { msg } from "gt-i18n";

import { m, type MessageResolver } from "../../i18n/messages.ts";

export type NitroThreadHistoryStatusKind =
  | "working"
  | "waiting"
  | "approval"
  | "input"
  | "action"
  | "request"
  | "limited"
  | "failed"
  | "stopped"
  | "done";

export type NitroThreadHistoryShell = ThreadHistoryRowShell &
  Partial<
    Pick<
      EnvironmentThreadShell,
      | "hasPendingApprovals"
      | "hasPendingUserInput"
      | "pendingUserInputAt"
      | "pendingSubagentRequest"
      | "pendingGuestMessageCount"
      | "runtime"
      | "modelSelection"
      | "providerInstanceHistory"
      | "blockedOnThreadWait"
      | "latestRun"
      | "latestUserMessageAt"
      | "lastVisitedAt"
      | "goal"
      | "branch"
      | "updatedAt"
      | "snoozedUntil"
      | "snoozedAt"
      | "settledOverride"
    >
  > & {
    /** Required, so a row cannot drop the facts that decide whether it is unread. */
    readonly source: Pick<
      EnvironmentThreadShell["source"],
      | "lastError"
      | "lastResultAt"
      | "latestRunPermissionDenied"
      | "latestRunQuiet"
      | "pendingRuntimeRequest"
    >;
  };

export type NitroThreadHistoryProject = Pick<
  EnvironmentProject,
  "environmentId" | "id" | "title" | "workspaceRoot" | "faviconPath" | "projectIcon"
> & { readonly isScratch?: boolean };

export type NitroThreadHistoryProviderSnapshot = Pick<
  ServerProvider,
  "instanceId" | "driver" | "displayName" | "accentColor" | "iconUrl"
>;

export interface NitroThreadHistoryRow {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadHistoryRowShell["id"];
  readonly projectId: ThreadHistoryRowShell["projectId"];
  readonly isCurrent: boolean;
  readonly title: string;
  readonly project: NitroThreadHistoryProject | null;
  readonly projectDisplayTitle: string | null;
  readonly environmentLabel: string | null;
  readonly context: string | null;
  readonly status: {
    readonly kind: NitroThreadHistoryStatusKind;
    readonly label: string;
  } | null;
  readonly readState: "unread" | "read" | null;
  readonly isSnoozed: boolean;
  readonly isSettled: boolean;
  readonly branch: string | null;
  readonly agentNames: ReadonlyArray<string>;
  readonly summary: string | null;
  readonly latestUserText: string | null;
  readonly latestAssistantText: string | null;
  readonly activeActivity: string | null;
  readonly activityTimeLabel: string | null;
  readonly visitedTimeLabel: string | null;
  readonly lastUserMessageTimeLabel: string | null;
  readonly createdTimeLabel: string | null;
}

export interface NitroHistoryProjectOption {
  readonly key: string;
  readonly title: string;
  readonly count: number;
  readonly project: NitroThreadHistoryProject;
}

const MAX_PREVIEW_CHARS = 180;

function trimSnippet(text: string, maxChars = MAX_PREVIEW_CHARS): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxChars) return cleaned;
  const slice = cleaned.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxChars * 0.65) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,;:\-\s]+$/, "")}…`;
}

export function nitroHistoryFilterSubject(row: NitroThreadHistoryRow): ThreadHistoryFilterSubject {
  return {
    statusKind: row.status?.kind ?? null,
    readState: row.readState,
    isSnoozed: row.isSnoozed,
  };
}

export function nitroHistoryProjectKey(row: NitroThreadHistoryRow): string | null {
  if (row.project === null) return null;
  const label = (row.projectDisplayTitle ?? row.project.title).trim().toLowerCase();
  return label.length > 0 ? label : `${row.project.environmentId}:${row.project.id}`;
}

export function buildNitroHistoryProjectOptions(
  rows: ReadonlyArray<NitroThreadHistoryRow>,
): ReadonlyArray<NitroHistoryProjectOption> {
  const byKey = new Map<
    string,
    { title: string; count: number; project: NitroThreadHistoryProject }
  >();
  for (const row of rows) {
    const key = nitroHistoryProjectKey(row);
    if (key === null || row.project === null) continue;
    const existing = byKey.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      byKey.set(key, {
        title: row.projectDisplayTitle ?? row.project.title,
        count: 1,
        project: row.project,
      });
    }
  }
  return [...byKey.entries()].map(([key, value]) => ({
    key,
    title: value.title,
    count: value.count,
    project: value.project,
  }));
}

export function matchesNitroHistorySearch(row: NitroThreadHistoryRow, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return true;
  const tokens = normalized.split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length === 0) return true;
  const haystack = [
    row.title,
    row.projectDisplayTitle,
    row.project?.title,
    row.context,
    row.branch,
    ...row.agentNames,
    row.status?.label,
    row.activeActivity,
    row.latestUserText,
    row.latestAssistantText,
    row.summary,
  ]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .join(" ")
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function resolveAgentNames(
  shell: NitroThreadHistoryShell | undefined,
  providers: ReadonlyArray<NitroThreadHistoryProviderSnapshot> | undefined,
): ReadonlyArray<string> {
  if (shell === undefined || shell.modelSelection === undefined) return [];
  const workedIds = resolveThreadWorkedProviderIds({
    providerInstanceHistory: shell.providerInstanceHistory ?? [],
    modelSelection: shell.modelSelection,
    runtime: shell.runtime ?? null,
  });
  return workedIds.map((instanceId) => {
    const snapshot = providers?.find((candidate) => candidate.instanceId === instanceId);
    return snapshot
      ? resolveProviderInstanceDisplayName(snapshot)
      : resolveFallbackProviderDisplayName(instanceId);
  });
}

export function buildNitroThreadHistoryRows(
  input: {
    readonly history: ReadonlyArray<ThreadVisit>;
    readonly shells: ReadonlyArray<NitroThreadHistoryShell>;
    readonly hiddenThreadKeys: ReadonlySet<string>;
    readonly hidingAnywhere: boolean;
    readonly currentThread: ScopedThreadRef | null;
    readonly projects: ReadonlyArray<NitroThreadHistoryProject>;
    readonly projectDisplayTitlesByKey?: ReadonlyMap<string, string>;
    readonly environmentLabelsById: ReadonlyMap<EnvironmentId, string>;
    readonly providersByEnvironmentId?: ReadonlyMap<
      EnvironmentId,
      ReadonlyArray<NitroThreadHistoryProviderSnapshot>
    >;
    readonly previewsByThreadKey?: ReadonlyMap<string, OrchestrationV2ThreadHistoryPreview>;
    readonly sortOrder?: ThreadHistorySortOrder;
    readonly nowMs?: number;
  },
  resolve: MessageResolver = m,
): ReadonlyArray<NitroThreadHistoryRow> {
  const rows = resolveThreadHistoryRows({
    history: input.history,
    shells: input.shells,
    hiddenThreadKeys: input.hiddenThreadKeys,
    hidingAnywhere: input.hidingAnywhere,
    currentThread: input.currentThread,
    sortOrder: input.sortOrder,
  });

  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const showEnvironmentLabel = input.environmentLabelsById.size > 1;
  const projectByKey = new Map<string, NitroThreadHistoryProject>();
  for (const project of input.projects) {
    projectByKey.set(`${project.environmentId}:${project.id}`, project);
  }

  return rows.map((row) => {
    const key = threadKey(row);
    const shell = row.shell;
    const project = projectByKey.get(`${row.environmentId}:${row.projectId}`) ?? null;
    const preview = input.previewsByThreadKey?.get(key);

    let status: NitroThreadHistoryRow["status"] = null;
    let readState: "unread" | "read" | null = null;
    const isSnoozed =
      shell !== undefined &&
      shell.snoozedUntil != null &&
      effectiveSnoozed(
        {
          hasPendingApprovals: shell.hasPendingApprovals ?? false,
          hasPendingUserInput: shell.hasPendingUserInput ?? false,
          pendingUserInputAt: shell.pendingUserInputAt,
          pendingSubagentRequest: shell.pendingSubagentRequest ?? null,
          pendingGuestMessageCount: shell.pendingGuestMessageCount ?? 0,
          runtime: shell.runtime ?? null,
          latestRun: shell.latestRun ?? null,
          latestUserMessageAt: shell.latestUserMessageAt,
          source: shell.source,
          snoozedUntil: shell.snoozedUntil,
          snoozedAt: shell.snoozedAt,
        },
        { now: nowIso },
      );

    if (shell !== undefined && shell.runtime !== undefined) {
      const statusInput = {
        hasPendingApprovals: shell.hasPendingApprovals ?? false,
        hasPendingUserInput: shell.hasPendingUserInput ?? false,
        pendingSubagentRequest: shell.pendingSubagentRequest ?? null,
        pendingGuestMessageCount: shell.pendingGuestMessageCount ?? 0,
        runtime: shell.runtime ?? null,
        blockedOnThreadWait: shell.blockedOnThreadWait ?? false,
        latestRun: shell.latestRun ?? null,
        lastVisitedAt: shell.lastVisitedAt,
        source: shell.source,
      };
      const rowStatus = resolveThreadListRowStatus(statusInput);
      const isUnread = isThreadUnread(statusInput);

      if (rowStatus === "working") {
        status = {
          kind: "working",
          label: resolve(
            shell.goal?.status === "active"
              ? msg({ context: "thread status, working toward a goal" })`Goal`
              : msg({ context: "thread status" })`Working`,
          ),
        };
      } else if (rowStatus === "waiting") {
        status = { kind: "waiting", label: resolve(msg({ context: "thread status" })`Waiting`) };
      } else if (rowStatus === "approval") {
        status = {
          kind: "approval",
          label: resolve(msg({ context: "thread status: needs approval" })`Approval`),
        };
      } else if (rowStatus === "input") {
        status = {
          kind: "input",
          label: resolve(msg({ context: "thread status: needs user input" })`Input`),
        };
      } else if (rowStatus === "action") {
        status = {
          kind: "action",
          label: resolve(
            msg({
              context:
                "thread status, the agent waits until the user does something outside the thread",
            })`Needs you`,
          ),
        };
      } else if (rowStatus === "request") {
        status = {
          kind: "request",
          label: resolve(msg({ context: "thread status: guest request" })`Request`),
        };
      } else if (rowStatus === "limited") {
        status = {
          kind: "limited",
          label: resolve(msg({ context: "thread status: usage limited" })`Limited`),
        };
      } else if (rowStatus === "failed") {
        status = { kind: "failed", label: resolve(msg({ context: "thread status" })`Failed`) };
      } else if (
        shell.latestRun?.status === "interrupted" ||
        shell.latestRun?.status === "cancelled"
      ) {
        status = { kind: "stopped", label: resolve(msg({ context: "thread status" })`Stopped`) };
      } else if (shell.latestRun != null || preview !== undefined) {
        status = { kind: "done", label: resolve(msg({ context: "thread status" })`Done`) };
      }

      if (isUnread) {
        readState = "unread";
      } else if (rowStatus !== "working" && rowStatus !== "waiting") {
        readState = "read";
      }
    } else if (preview !== undefined) {
      status = { kind: "done", label: resolve(msg({ context: "thread status" })`Done`) };
      readState = "read";
    }

    const visitedIso =
      Number.isFinite(row.visitedAt) && row.visitedAt > 1_000_000_000_000
        ? new Date(row.visitedAt).toISOString()
        : null;
    const activityTimestamp =
      shell?.latestRun?.completedAt ?? preview?.updatedAt ?? shell?.updatedAt ?? visitedIso;
    const activityTimeLabel =
      activityTimestamp !== null
        ? formatCompactRelativeTime(activityTimestamp, resolve, nowMs) || null
        : null;
    const visitedTimeLabel =
      visitedIso !== null ? formatCompactRelativeTime(visitedIso, resolve, nowMs) || null : null;

    let summary: string | null = null;
    if (preview !== undefined && preview.text.trim().length > 0) {
      const snippet = trimSnippet(preview.text);
      summary =
        preview.role === "user"
          ? resolve(
              msg({
                context: "prefix before user's latest prompt in history",
              })`You: ${{ text: snippet }}`,
            )
          : snippet;
    } else if (shell?.source.lastError) {
      summary = trimSnippet(shell.source.lastError);
    }

    const latestUserText =
      preview?.latestUserText && preview.latestUserText.trim().length > 0
        ? trimSnippet(preview.latestUserText)
        : preview?.role === "user" && preview.text.trim().length > 0
          ? trimSnippet(preview.text)
          : null;
    const latestAssistantText =
      preview?.latestAssistantText && preview.latestAssistantText.trim().length > 0
        ? trimSnippet(preview.latestAssistantText)
        : preview?.role === "assistant" && preview.text.trim().length > 0
          ? trimSnippet(preview.text)
          : shell?.source.lastError
            ? trimSnippet(shell.source.lastError)
            : null;
    const activeActivity =
      preview?.activeActivity && preview.activeActivity.trim().length > 0
        ? trimSnippet(preview.activeActivity)
        : null;

    const projectDisplayTitle =
      project !== null
        ? (input.projectDisplayTitlesByKey?.get(`${project.environmentId}:${project.id}`) ??
          project.title)
        : null;
    const environmentLabel = showEnvironmentLabel
      ? (input.environmentLabelsById.get(row.environmentId) ?? null)
      : null;
    const contextParts = [projectDisplayTitle, environmentLabel].filter((part): part is string =>
      Boolean(part),
    );
    const lastUserMessageMs = resolveLastUserMessageTimestampMs(shell);
    const lastUserMessageTimeLabel =
      lastUserMessageMs !== null
        ? formatCompactRelativeTime(new Date(lastUserMessageMs).toISOString(), resolve, nowMs) ||
          null
        : null;
    const createdTimeLabel =
      shell?.createdAt != null && Number.isFinite(Date.parse(shell.createdAt))
        ? formatCompactRelativeTime(shell.createdAt, resolve, nowMs) || null
        : null;

    return {
      key,
      environmentId: row.environmentId,
      threadId: row.threadId,
      projectId: row.projectId,
      isCurrent: row.isCurrent,
      title: row.title,
      project,
      projectDisplayTitle,
      environmentLabel,
      context: contextParts.length > 0 ? contextParts.join(" · ") : null,
      status,
      readState,
      isSnoozed,
      isSettled: shell?.settledOverride === "settled",
      branch: shell?.branch?.trim() || null,
      agentNames: resolveAgentNames(shell, input.providersByEnvironmentId?.get(row.environmentId)),
      summary,
      latestUserText,
      latestAssistantText,
      activeActivity,
      activityTimeLabel,
      visitedTimeLabel,
      lastUserMessageTimeLabel,
      createdTimeLabel,
    };
  });
}
