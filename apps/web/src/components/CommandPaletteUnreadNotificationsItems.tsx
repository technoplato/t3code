import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  createUnreadNotificationPreviewsAtom,
  deriveUnreadNotifications,
  deriveUnreadNotificationView,
  encodeUnreadNotificationPreviewTargets,
  resolveUnreadNotificationDetail,
  toggleUnreadNotificationStatusFilter,
  unreadNotificationCountSubtitle,
  unreadNotificationStatusFilterLabel,
  unreadNotificationVisitedTimestamp,
  type UnreadNotificationItem,
  type UnreadNotificationKind,
  type UnreadNotificationStatusFilter,
} from "@t3tools/client-runtime/state/unread-notifications";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  BellDotIcon,
  BellIcon,
  CheckCheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  FileTextIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { useStableCallback } from "../hooks/useStableCallback";
import { cn } from "../lib/utils";
import { markThreadSwitchIntent } from "../observability/perfTelemetry";
import { useDelegatedUnderParent, usePaletteThreadShells } from "../state/entities";
import { orchestrationEnvironment } from "../state/orchestration";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { recordThreadVisit } from "../threadNavigationHistory";
import { popOutThread } from "../threadPopoutActions";
import { threadPopoutsSupported } from "../threadPopoutStore";
import { buildThreadRouteParams } from "../threadRoutes";
import { useUiStateStore } from "../uiStateStore";
import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteSubmenuItem,
} from "./CommandPalette.logic";
import { useEnvironmentLookups, useProjectLookups } from "./CommandPaletteLookups";

/** Prefix of this submenu's group values; the palette rebuilds them live while it is open. */
export const UNREAD_NOTIFICATIONS_GROUP_PREFIX = "unread-notifications:";
export const UNREAD_NOTIFICATIONS_MARK_ALL_READ_VALUE = "unread-notifications:mark-all-read";

const unreadNotificationPreviewsByTargetsAtom = createUnreadNotificationPreviewsAtom(
  orchestrationEnvironment.threadHistoryPreviews,
);

function notificationKindIcon(kind: UnreadNotificationKind): ReactNode {
  switch (kind) {
    case "approval":
      return <ShieldQuestionIcon className="size-4 text-warning-foreground" />;
    case "input":
      return <MessageCircleQuestionIcon className="size-4 text-info-foreground" />;
    case "plan":
      return <FileTextIcon className="size-4 text-warning-foreground" />;
    case "failure":
      return <CircleAlertIcon className="size-4 text-error-foreground" />;
    case "completion":
      return <CircleCheckIcon className="size-4 text-success-foreground" />;
  }
}

function PaletteFilterChip(props: {
  readonly label: string;
  readonly count?: number;
  readonly active: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-pressed={props.active}
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onClick}
      className={cn(
        "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 text-xs transition-colors",
        props.active
          ? "border-primary bg-primary text-primary-foreground font-medium"
          : "border-foreground/12 bg-foreground/4 text-muted-foreground hover:bg-foreground/8 hover:text-foreground",
      )}
    >
      <span className="max-w-36 truncate">{props.label}</span>
      {props.count !== undefined ? (
        <span
          className={cn(
            "text-2xs tabular-nums",
            props.active ? "text-primary-foreground/80" : "text-muted-foreground/75",
          )}
        >
          {props.count}
        </span>
      ) : null}
    </button>
  );
}

export function useCommandPaletteUnreadNotificationsItem(options: { readonly isOpen: boolean }): {
  readonly item: CommandPaletteSubmenuItem;
  readonly filterBar: ReactNode;
  readonly hasActiveFilter: boolean;
} {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const threads = usePaletteThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const { projectByKey } = useProjectLookups();
  const { projectEnvironmentLocationById } = useEnvironmentLookups();
  const localLastVisitedById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const [nowMs] = useState(() => Date.now());
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const markingAllReadRef = useRef(false);
  const [selectedStatuses, setSelectedStatuses] = useState<
    ReadonlyArray<UnreadNotificationStatusFilter>
  >([]);
  const [selectedProjectKey, setSelectedProjectKey] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(options.isOpen);
  if (wasOpen !== options.isOpen) {
    setWasOpen(options.isOpen);
    if (!options.isOpen && (selectedStatuses.length > 0 || selectedProjectKey !== null)) {
      setSelectedStatuses([]);
      setSelectedProjectKey(null);
    }
  }

  const projectTitleByKey = new Map<string, string>();
  for (const [key, project] of projectByKey) {
    projectTitleByKey.set(key, project.title);
  }
  const threadByKey = new Map(
    threads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread] as const),
  );

  const unread = deriveUnreadNotifications({
    threads,
    projectTitleByKey,
    environmentLabelOf: (environmentId) =>
      projectEnvironmentLocationById.get(environmentId)?.label ?? null,
    localLastVisitedAtOf: (environmentId, threadId) =>
      localLastVisitedById[scopedThreadKey(scopeThreadRef(environmentId, threadId))],
    delegatedUnderParent,
    nowMs,
  });

  // Only fetch history previews once the user enters the Unread notifications submenu.
  const previewTargetsKey = options.isOpen ? encodeUnreadNotificationPreviewTargets(unread) : "";
  const previewsByKey = useAtomValue(unreadNotificationPreviewsByTargetsAtom(previewTargetsKey));

  const view = deriveUnreadNotificationView(unread, {
    statuses: selectedStatuses,
    projectKey: selectedProjectKey,
  });

  const recordOpen = (item: UnreadNotificationItem) => {
    const thread = threadByKey.get(`${item.environmentId}:${item.threadId}`);
    if (thread && thread.lineage.relationshipToParent !== "subagent") {
      recordThreadVisit(
        {
          environmentId: thread.environmentId,
          threadId: thread.id,
          projectId: thread.projectId,
          title: thread.title,
        },
        { refreshTimestamp: true },
      );
    }
  };

  const handleMarkAllRead = useStableCallback(async () => {
    if (markingAllReadRef.current || view.completedItems.length === 0) return;
    markingAllReadRef.current = true;
    setMarkingAllRead(true);
    try {
      await Promise.allSettled(
        view.completedItems.map(async (item) => {
          const visitedAt = unreadNotificationVisitedTimestamp(item.timestampMs);
          const ref = scopeThreadRef(item.environmentId, item.threadId);
          const thread = threadByKey.get(`${item.environmentId}:${item.threadId}`);
          if (thread?.lastVisitedAt === undefined) {
            useUiStateStore.getState().markThreadVisited(scopedThreadKey(ref), visitedAt);
            return;
          }
          await visitThread({
            environmentId: item.environmentId,
            input: { threadId: item.threadId, visitedAt },
          });
        }),
      );
    } finally {
      markingAllReadRef.current = false;
      setMarkingAllRead(false);
    }
  });

  const toNotificationItem = (item: UnreadNotificationItem): CommandPaletteActionItem => {
    const title = item.title.length > 0 ? item.title : gt`Untitled thread`;
    const preview = previewsByKey.get(
      threadKey({ environmentId: item.environmentId, threadId: item.threadId }),
    );
    const detail = resolveUnreadNotificationDetail(
      item,
      preview,
      { showEnvironmentLabel: view.showEnvironmentLabel },
      messages,
    );
    const threadRef = scopeThreadRef(item.environmentId, item.threadId);
    return {
      kind: "action",
      value: `unread-notification:${item.environmentId}:${item.threadId}`,
      threadRef,
      title,
      description: detail.summaryText ? (
        <span className="flex min-w-0 flex-col gap-0.5">
          <span
            className={cn(
              "truncate",
              detail.summaryRole === "error" ? "text-error-foreground" : "text-muted-foreground",
            )}
          >
            {detail.summaryText}
          </span>
          <span className="truncate">{detail.metadataLine}</span>
        </span>
      ) : (
        <span className="truncate">{detail.metadataLine}</span>
      ),
      descriptionBelow: true,
      timestamp: formatRelativeTimeLabel(new Date(item.timestampMs).toISOString(), messages, nowMs),
      searchTerms: [
        title,
        detail.statusLabel,
        item.kind,
        ...(item.canMarkRead ? [] : ["needs attention", "attention"]),
        ...(detail.summaryText ? [detail.summaryText] : []),
        ...(item.projectTitle ? [item.projectTitle] : []),
        ...(item.branch ? [item.branch] : []),
        ...(view.showEnvironmentLabel && item.environmentLabel ? [item.environmentLabel] : []),
      ],
      icon: notificationKindIcon(item.kind),
      excludeFromNestedSearch: true,
      run: async () => {
        markThreadSwitchIntent("command-palette", scopedThreadKey(threadRef));
        recordOpen(item);
        await navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(threadRef),
        });
      },
      ...(threadPopoutsSupported
        ? {
            runInNewWindow: (onOpened?: () => void) => {
              recordOpen(item);
              popOutThread(threadRef, messages, onOpened);
            },
          }
        : {}),
    };
  };

  const groups: CommandPaletteGroup[] = [];
  if (view.attentionItems.length > 0) {
    groups.push({
      value: `${UNREAD_NOTIFICATIONS_GROUP_PREFIX}attention`,
      label: gt`Needs attention`,
      items: view.attentionItems.map(toNotificationItem),
    });
  }
  if (view.completedItems.length > 0) {
    groups.push({
      value: `${UNREAD_NOTIFICATIONS_GROUP_PREFIX}completed`,
      label: gt`Completed & failed`,
      items: view.completedItems.map(toNotificationItem),
    });
    groups.push({
      value: `${UNREAD_NOTIFICATIONS_GROUP_PREFIX}actions`,
      label: gt`Actions`,
      items: [
        {
          kind: "action",
          value: UNREAD_NOTIFICATIONS_MARK_ALL_READ_VALUE,
          title: view.hasActiveFilter
            ? gt`Mark ${{ count: view.completedItems.length }} shown read`
            : gt`Mark all read`,
          nestedTitle: gt`Mark all notifications read`,
          searchTerms: ["mark all read", "mark all notifications read", "clear unread", "read all"],
          icon: <CheckCheckIcon className={ITEM_ICON_CLASS} />,
          keepOpen: true,
          disabled: markingAllRead,
          run: handleMarkAllRead,
        },
      ],
    });
  }
  if (groups.length === 0) {
    groups.push({
      value: `${UNREAD_NOTIFICATIONS_GROUP_PREFIX}empty`,
      label: "",
      items: [],
    });
  }

  const resetFilters = () => {
    setSelectedStatuses([]);
    setSelectedProjectKey(null);
  };

  const filterBar: ReactNode =
    unread.length === 0 ? null : (
      <div
        className="flex shrink-0 flex-col gap-1.5 border-b border-foreground/8 px-3 py-2 dark:border-foreground/12"
        data-testid="unread-notifications-filters"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <PaletteFilterChip
            label={gt({ context: "unread notifications status filter" })`All`}
            count={view.allStatusCount}
            active={selectedStatuses.length === 0}
            onClick={() => setSelectedStatuses([])}
          />
          {view.statusChips.map((chip) => (
            <PaletteFilterChip
              key={chip.key}
              label={unreadNotificationStatusFilterLabel(chip.key, messages)}
              count={chip.count}
              active={chip.active}
              onClick={() =>
                setSelectedStatuses((previous) =>
                  toggleUnreadNotificationStatusFilter(previous, chip.key),
                )
              }
            />
          ))}
          {view.hasActiveFilter ? (
            <PaletteFilterChip
              label={gt({ context: "verb, clear active filters" })`Reset`}
              active={false}
              onClick={resetFilters}
            />
          ) : null}
        </div>
        {view.hasProjectFilter ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <PaletteFilterChip
              label={gt({ context: "project filter option showing all projects" })`All projects`}
              active={view.activeProjectKey === null}
              onClick={() => setSelectedProjectKey(null)}
            />
            {view.projectChips.map((project) => (
              <PaletteFilterChip
                key={project.key}
                label={project.title}
                count={project.count}
                active={project.active}
                onClick={() =>
                  setSelectedProjectKey((previous) =>
                    previous === project.key ? null : project.key,
                  )
                }
              />
            ))}
          </div>
        ) : null}
      </div>
    );

  const countLabel = unreadNotificationCountSubtitle(unread.length, messages);

  const item: CommandPaletteSubmenuItem = {
    kind: "submenu",
    value: "action:unread-notifications",
    title: gt`Show unread notifications`,
    searchTerms: [
      "show unread notifications",
      "unread notifications",
      "unread",
      "notifications",
      "alerts",
      "inbox",
      "attention",
      "needs attention",
      "approval",
      "input",
    ],
    icon:
      unread.length > 0 ? (
        <BellDotIcon className={ITEM_ICON_CLASS} />
      ) : (
        <BellIcon className={ITEM_ICON_CLASS} />
      ),
    addonIcon:
      unread.length > 0 ? (
        <BellDotIcon className={ADDON_ICON_CLASS} />
      ) : (
        <BellIcon className={ADDON_ICON_CLASS} />
      ),
    titleTrailingContent: (
      <span className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums text-muted-foreground/70 group-data-active/command-item:text-foreground/85">
        {unread.length > 0 ? (
          <span aria-hidden className="size-1.5 rounded-full bg-primary" />
        ) : null}
        <span>{countLabel}</span>
      </span>
    ),
    groups,
  };

  return {
    item,
    filterBar,
    hasActiveFilter: view.hasActiveFilter,
  };
}
