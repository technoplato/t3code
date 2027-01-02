import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { resolveThreadWorkedProviderIds } from "@t3tools/client-runtime/state/models";
import {
  normalizeProviderAccentColor,
  resolveFallbackProviderDisplayName,
  resolveFallbackProviderDriverKind,
  resolveProviderInstanceDisplayName,
} from "@t3tools/client-runtime/state/provider-instance-display";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import {
  resolveThreadHistoryRows,
  type ThreadHistoryRowShell,
  type ThreadHistorySortOrder,
  type ThreadVisit,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import { resolveLastUserMessageTimestampMs } from "@t3tools/client-runtime/state/thread-inbox";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadHistoryPreview } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { mSource as m, msg } from "gt-react-native";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import type { MessageResolver } from "../../i18n/messages";
import { isThreadUnread, resolveThreadListRowStatus } from "./threadList";

export type MobileThreadHistoryStatusKind =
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

export interface MobileThreadHistoryAgentTag {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind | null;
  readonly displayName: string;
  readonly accentColor?: string | undefined;
  readonly iconUrl?: string | null | undefined;
  readonly isCurrent: boolean;
}

export type MobileThreadHistoryProviderSnapshot = Pick<
  ServerProvider,
  "instanceId" | "driver" | "displayName" | "accentColor" | "iconUrl"
>;

export interface MobileThreadHistoryRow {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadHistoryRowShell["id"];
  readonly projectId: ThreadHistoryRowShell["projectId"];
  readonly isCurrent: boolean;
  readonly title: string;
  readonly project:
    | (Pick<
        EnvironmentProject,
        "environmentId" | "id" | "title" | "workspaceRoot" | "faviconPath" | "projectIcon"
      > & { readonly isScratch?: boolean })
    | null;
  readonly projectDisplayTitle: string | null;
  readonly environmentLabel: string | null;
  readonly context: string | null;
  readonly status: {
    readonly kind: MobileThreadHistoryStatusKind;
    readonly label: string;
  } | null;
  readonly readState: "unread" | "read" | null;
  readonly isSnoozed: boolean;
  readonly isSettled: boolean;
  readonly activeSubtaskCount: number;
  readonly branch: string | null;
  readonly agents: ReadonlyArray<MobileThreadHistoryAgentTag>;
  readonly summary: {
    readonly role: "user" | "assistant";
    readonly text: string;
  } | null;
  readonly latestUserText: string | null;
  readonly latestAssistantText: string | null;
  readonly activeActivity: string | null;
  readonly activityTimestamp: string | null;
  readonly activityTimeLabel: string | null;
  readonly visitedTimeLabel: string | null;
  readonly lastUserMessageTimeLabel: string | null;
  readonly createdTimeLabel: string | null;
}

export type MobileThreadHistoryShell = ThreadHistoryRowShell &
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
      | "runningSubagentCount"
      | "pendingBackgroundTasks"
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

const MAX_MOBILE_PREVIEW_CHARS = 180;
const MAX_SHEET_USER_PREVIEW_CHARS = 480;
const MAX_SHEET_ASSISTANT_PREVIEW_CHARS = 960;
const MAX_SHEET_ACTIVITY_CHARS = 160;

function resolveMobileThreadHistoryAgents(
  shell: MobileThreadHistoryShell | undefined,
  providers: ReadonlyArray<MobileThreadHistoryProviderSnapshot> | undefined,
): ReadonlyArray<MobileThreadHistoryAgentTag> {
  if (shell === undefined || shell.modelSelection === undefined) return [];
  const workedIds = resolveThreadWorkedProviderIds({
    providerInstanceHistory: shell.providerInstanceHistory ?? [],
    modelSelection: shell.modelSelection,
    runtime: shell.runtime ?? null,
  });
  const currentId = workedIds[workedIds.length - 1];
  return workedIds.map((instanceId) => {
    const snapshot = providers?.find((candidate) => candidate.instanceId === instanceId);
    const fallbackDriver = resolveFallbackProviderDriverKind(instanceId);
    return {
      instanceId,
      driverKind: snapshot?.driver ?? fallbackDriver,
      displayName: snapshot
        ? resolveProviderInstanceDisplayName(snapshot)
        : resolveFallbackProviderDisplayName(instanceId),
      accentColor: normalizeProviderAccentColor(snapshot?.accentColor),
      iconUrl: snapshot?.iconUrl ?? null,
      isCurrent: instanceId === currentId,
    };
  });
}

function trimPreviewSnippet(text: string, maxChars = MAX_MOBILE_PREVIEW_CHARS): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxChars) return cleaned;
  const slice = cleaned.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxChars * 0.65) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,;:\-\s]+$/, "")}…`;
}

function resolveMobileHistoryItemDetails(
  shell: MobileThreadHistoryShell | undefined,
  preview: OrchestrationV2ThreadHistoryPreview | undefined,
  visitedAt: number,
  nowMs: number,
  resolve: MessageResolver,
): {
  readonly icon: string;
  readonly status: MobileThreadHistoryRow["status"];
  readonly readState: "unread" | "read" | null;
  readonly isSnoozed: boolean;
  readonly statusParts: ReadonlyArray<string>;
  readonly activityTimestamp: string | null;
  readonly timeLabel: string | null;
  readonly visitedTimeLabel: string | null;
  readonly summaryData: MobileThreadHistoryRow["summary"];
  readonly summary: string | null;
  readonly latestUserText: string | null;
  readonly latestAssistantText: string | null;
  readonly activeActivity: string | null;
} {
  let icon = "bubble.left";
  let status: MobileThreadHistoryRow["status"] = null;
  let readState: "unread" | "read" | null = null;
  const statusParts: string[] = [];
  const nowIso = new Date(nowMs).toISOString();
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
      icon = "clock";
      const label = resolve(
        shell.goal?.status === "active"
          ? msg({ context: "thread status, working toward a goal" })`Goal`
          : msg({ context: "thread status" })`Working`,
      );
      status = { kind: "working", label };
      statusParts.push(label);
    } else if (rowStatus === "waiting") {
      icon = "clock";
      const label = resolve(msg({ context: "thread status" })`Waiting`);
      status = { kind: "waiting", label };
      statusParts.push(label);
    } else if (rowStatus === "approval") {
      icon = "questionmark.circle";
      const label = resolve(msg({ context: "thread status: needs approval" })`Approval`);
      status = { kind: "approval", label };
      statusParts.push(label);
    } else if (rowStatus === "input") {
      icon = "questionmark.circle";
      const label = resolve(msg({ context: "thread status: needs user input" })`Input`);
      status = { kind: "input", label };
      statusParts.push(label);
    } else if (rowStatus === "action") {
      icon = "person.crop.circle.badge.exclamationmark.fill";
      const label = resolve(
        msg({
          context:
            "thread status, the agent waits until the user does something outside the thread",
        })`Needs you`,
      );
      status = { kind: "action", label };
      statusParts.push(label);
    } else if (rowStatus === "request") {
      icon = "person.crop.circle.badge.questionmark";
      const label = resolve(msg({ context: "thread status: guest request" })`Request`);
      status = { kind: "request", label };
      statusParts.push(label);
    } else if (rowStatus === "limited") {
      icon = "exclamationmark.circle";
      const label = resolve(msg({ context: "thread status: usage limited" })`Limited`);
      status = { kind: "limited", label };
      statusParts.push(label);
    } else if (rowStatus === "failed") {
      icon = "exclamationmark.circle";
      const label = resolve(msg({ context: "thread status" })`Failed`);
      status = { kind: "failed", label };
      statusParts.push(label);
    } else if (
      shell.latestRun?.status === "interrupted" ||
      shell.latestRun?.status === "cancelled"
    ) {
      icon = "stop.circle";
      const label = resolve(msg({ context: "thread status" })`Stopped`);
      status = { kind: "stopped", label };
      statusParts.push(label);
    } else if (shell.latestRun != null || preview !== undefined) {
      icon = isUnread ? "checkmark.circle.fill" : "checkmark.circle";
      const label = resolve(msg({ context: "thread status" })`Done`);
      status = { kind: "done", label };
      statusParts.push(label);
    }

    if (isUnread) {
      readState = "unread";
      statusParts.push(resolve(msg({ context: "thread history read status" })`Unread`));
    } else if (rowStatus !== "working" && rowStatus !== "waiting") {
      readState = "read";
      statusParts.push(resolve(msg({ context: "thread history read status" })`Read`));
    }
  } else if (preview !== undefined) {
    icon = "checkmark.circle";
    const doneLabel = resolve(msg({ context: "thread status" })`Done`);
    status = { kind: "done", label: doneLabel };
    readState = "read";
    statusParts.push(doneLabel, resolve(msg({ context: "thread history read status" })`Read`));
  }

  const visitedIso =
    Number.isFinite(visitedAt) && visitedAt > 1_000_000_000_000
      ? new Date(visitedAt).toISOString()
      : null;
  const activityTimestamp =
    shell?.latestRun?.completedAt ?? preview?.updatedAt ?? shell?.updatedAt ?? visitedIso;
  const timeLabel =
    activityTimestamp !== null
      ? formatCompactRelativeTime(activityTimestamp, resolve, nowMs) || null
      : null;
  const visitedTimeLabel =
    visitedIso !== null ? formatCompactRelativeTime(visitedIso, resolve, nowMs) || null : null;

  let summaryData: MobileThreadHistoryRow["summary"] = null;
  let summary: string | null = null;
  if (preview !== undefined && preview.text.trim().length > 0) {
    const snippet = trimPreviewSnippet(preview.text);
    summaryData = { role: preview.role, text: snippet };
    summary =
      preview.role === "user"
        ? resolve(
            msg({
              context: "prefix before user's latest prompt in history",
            })`You: ${{ text: snippet }}`,
          )
        : snippet;
  } else if (shell?.source.lastError) {
    const snippet = trimPreviewSnippet(shell.source.lastError);
    summaryData = { role: "assistant", text: snippet };
    summary = snippet;
  }

  const latestUserText =
    preview?.latestUserText && preview.latestUserText.trim().length > 0
      ? trimPreviewSnippet(preview.latestUserText, MAX_SHEET_USER_PREVIEW_CHARS)
      : preview?.role === "user" && preview.text.trim().length > 0
        ? trimPreviewSnippet(preview.text, MAX_SHEET_USER_PREVIEW_CHARS)
        : null;
  const latestAssistantText =
    preview?.latestAssistantText && preview.latestAssistantText.trim().length > 0
      ? trimPreviewSnippet(preview.latestAssistantText, MAX_SHEET_ASSISTANT_PREVIEW_CHARS)
      : preview?.role === "assistant" && preview.text.trim().length > 0
        ? trimPreviewSnippet(preview.text, MAX_SHEET_ASSISTANT_PREVIEW_CHARS)
        : shell?.source.lastError
          ? trimPreviewSnippet(shell.source.lastError, MAX_SHEET_ASSISTANT_PREVIEW_CHARS)
          : null;
  const activeActivity =
    preview?.activeActivity && preview.activeActivity.trim().length > 0
      ? trimPreviewSnippet(preview.activeActivity, MAX_SHEET_ACTIVITY_CHARS)
      : null;

  if (isSnoozed) {
    statusParts.push(resolve(msg({ context: "thread state" })`Snoozed`));
  }

  return {
    icon,
    status,
    readState,
    isSnoozed,
    statusParts,
    activityTimestamp,
    timeLabel,
    visitedTimeLabel,
    summaryData,
    summary,
    latestUserText,
    latestAssistantText,
    activeActivity,
  };
}

export function buildMobileThreadHistoryRows(
  input: {
    readonly history: ReadonlyArray<ThreadVisit>;
    readonly shells: ReadonlyArray<MobileThreadHistoryShell>;
    readonly hiddenThreadKeys: ReadonlySet<string>;
    readonly hidingAnywhere: boolean;
    readonly currentThread: ScopedThreadRef | null;
    readonly projects: ReadonlyArray<
      Pick<
        EnvironmentProject,
        "environmentId" | "id" | "title" | "workspaceRoot" | "faviconPath" | "projectIcon"
      > & { readonly isScratch?: boolean }
    >;
    readonly projectDisplayTitlesByKey?: ReadonlyMap<string, string>;
    readonly environmentLabelsById: ReadonlyMap<EnvironmentId, string>;
    readonly providersByEnvironmentId?: ReadonlyMap<
      EnvironmentId,
      ReadonlyArray<MobileThreadHistoryProviderSnapshot>
    >;
    readonly previewsByThreadKey?: ReadonlyMap<string, OrchestrationV2ThreadHistoryPreview>;
    readonly sortOrder?: ThreadHistorySortOrder;
    readonly nowMs?: number;
  },
  resolve: MessageResolver = m,
): ReadonlyArray<MobileThreadHistoryRow> {
  const rows = resolveThreadHistoryRows({
    history: input.history,
    shells: input.shells,
    hiddenThreadKeys: input.hiddenThreadKeys,
    hidingAnywhere: input.hidingAnywhere,
    currentThread: input.currentThread,
    sortOrder: input.sortOrder,
  });

  const nowMs = input.nowMs ?? Date.now();
  const showEnvironmentLabel = input.environmentLabelsById.size > 1;
  return rows.map((row) => {
    const key = threadKey(row);
    const project =
      input.projects.find(
        (candidate) =>
          candidate.environmentId === row.environmentId && candidate.id === row.projectId,
      ) ?? null;
    const preview = input.previewsByThreadKey?.get(key);
    const details = resolveMobileHistoryItemDetails(
      row.shell,
      preview,
      row.visitedAt,
      nowMs,
      resolve,
    );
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
    const pendingSubagents =
      row.shell?.pendingBackgroundTasks?.filter((task) => task.kind === "subagent").length ?? 0;
    const activeSubtaskCount = Math.max(row.shell?.runningSubagentCount ?? 0, pendingSubagents);
    const agents = resolveMobileThreadHistoryAgents(
      row.shell,
      input.providersByEnvironmentId?.get(row.environmentId),
    );
    const lastUserMessageMs = resolveLastUserMessageTimestampMs(row.shell);
    const lastUserMessageTimeLabel =
      lastUserMessageMs !== null
        ? formatCompactRelativeTime(new Date(lastUserMessageMs).toISOString(), resolve, nowMs) ||
          null
        : null;
    const createdTimeLabel =
      row.shell?.createdAt != null && Number.isFinite(Date.parse(row.shell.createdAt))
        ? formatCompactRelativeTime(row.shell.createdAt, resolve, nowMs) || null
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
      status: details.status,
      readState: details.readState,
      isSnoozed: details.isSnoozed,
      isSettled: row.shell?.settledOverride === "settled",
      activeSubtaskCount,
      branch: row.shell?.branch?.trim() || null,
      agents,
      summary: details.summaryData,
      latestUserText: details.latestUserText,
      latestAssistantText: details.latestAssistantText,
      activeActivity: details.activeActivity,
      activityTimestamp: details.activityTimestamp,
      activityTimeLabel: details.timeLabel,
      visitedTimeLabel: details.visitedTimeLabel,
      lastUserMessageTimeLabel,
      createdTimeLabel,
    };
  });
}

export function buildThreadHistoryMenuItems(
  input: {
    readonly history: ReadonlyArray<ThreadVisit>;
    readonly shells: ReadonlyArray<MobileThreadHistoryShell>;
    readonly hiddenThreadKeys: ReadonlySet<string>;
    readonly hidingAnywhere: boolean;
    readonly currentThread: ScopedThreadRef | null;
    readonly projects: ReadonlyArray<Pick<EnvironmentProject, "environmentId" | "id" | "title">>;
    readonly environmentLabelsById: ReadonlyMap<EnvironmentId, string>;
    readonly previewsByThreadKey?: ReadonlyMap<string, OrchestrationV2ThreadHistoryPreview>;
    readonly nowMs?: number;
    readonly onSelectThread: (ref: ScopedThreadRef) => void;
    readonly onOpenFullHistory?: () => void;
  },
  resolve: MessageResolver = m,
): ReadonlyArray<AppBarMenuItem> {
  const rows = resolveThreadHistoryRows({
    history: input.history,
    shells: input.shells,
    hiddenThreadKeys: input.hiddenThreadKeys,
    hidingAnywhere: input.hidingAnywhere,
    currentThread: input.currentThread,
  });

  if (rows.length === 0) {
    return [
      {
        id: "thread-history:empty",
        title: resolve(msg("No thread history yet")),
        disabled: true,
        onPress: () => {},
      },
    ];
  }

  const nowMs = input.nowMs ?? Date.now();
  const showEnvironmentLabel = input.environmentLabelsById.size > 1;
  const threadItems: AppBarMenuItem[] = rows.map((row) => {
    const key = threadKey(row);
    const project =
      input.projects.find(
        (candidate) =>
          candidate.environmentId === row.environmentId && candidate.id === row.projectId,
      ) ?? null;
    const preview = input.previewsByThreadKey?.get(key);
    const details = resolveMobileHistoryItemDetails(
      row.shell,
      preview,
      row.visitedAt,
      nowMs,
      resolve,
    );
    const meta = [
      row.isCurrent ? resolve(msg({ context: "the thread you are on now" })`Current`) : null,
      ...details.statusParts,
      details.timeLabel,
      project?.title,
      showEnvironmentLabel ? input.environmentLabelsById.get(row.environmentId) : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const subtitle =
      details.summary !== null
        ? meta.length > 0
          ? `${meta}\n${details.summary}`
          : details.summary
        : meta;

    return {
      id: `thread-history:${key}`,
      title: row.title,
      subtitle: subtitle || undefined,
      icon: details.icon,
      ...(row.isCurrent ? { disabled: true, selected: true } : {}),
      onPress: () => {
        if (row.isCurrent) return;
        input.onSelectThread({
          environmentId: row.environmentId,
          threadId: row.threadId,
        });
      },
    };
  });

  if (input.onOpenFullHistory) {
    threadItems.push({
      id: "thread-history:show-all",
      title: resolve(msg("Show all")),
      icon: "clock.arrow.circlepath",
      onPress: input.onOpenFullHistory,
    });
  }
  return threadItems;
}
