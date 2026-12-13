import { useAtomValue } from "@effect/atom-react";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { formatWorkingDurationLabel } from "@t3tools/client-runtime/state/models";
import {
  countThreadHistoryFilterMatches,
  filterThreadHistoryItems,
  type ThreadHistoryFilterKey,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import {
  EnvironmentId,
  ThreadId,
  type OrchestrationV2ThreadHistoryPreview,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  AlarmClockIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  ClockIcon,
  HistoryIcon,
  MessageCircleQuestionIcon,
  MessageSquareIcon,
  ShieldQuestionIcon,
  SquareIcon,
  UserRoundIcon,
} from "lucide-react";
import { useRef, type RefObject } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useNowSecond } from "../../hooks/useNowSecond";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn } from "../../lib/utils";
import { isModelPickerOpen } from "../../modelPickerVisibility";
import {
  useAnyEnvironmentHiding,
  useHiddenThreadKeys,
  useProjects,
  useQuietThreadShells,
  useServerConfigs,
} from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { orchestrationEnvironment } from "../../state/orchestration";
import { primaryServerKeybindingsAtom } from "../../state/server";
import {
  EMPTY_THREAD_NAVIGATION_HISTORY,
  mergeThreadNavigationHistories,
  resolveThreadHistoryRows,
  THREAD_NAVIGATION_HISTORY_STORAGE_KEY,
  ThreadNavigationHistory,
} from "../../threadNavigationHistory";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { useUiStateStore } from "../../uiStateStore";
import { useEnvironmentLookups } from "../CommandPaletteLookups";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  resolveThreadHistoryItemPresentation,
  type ThreadHistoryStatusBadge,
} from "./threadHistoryMenu.logic";
import {
  clearThreadHistoryMenuFilters,
  closeThreadHistoryMenu,
  registerThreadHistoryTrigger,
  setThreadHistoryMenuOpen,
  toggleThreadHistoryMenuFilter,
  type ThreadHistoryMenuTriggerOwner,
  useThreadHistoryMenuState,
} from "./threadHistoryMenuStore";

const HISTORY_POPUP_CLASS_NAME = "w-[26rem] max-w-[calc(100vw-2rem)]";

const WEB_HISTORY_FILTER_OPTIONS = [
  { key: "done" as const, label: msg("Done", { $context: "thread status" }) },
  { key: "unread" as const, label: msg("Unread", { $context: "thread history read status" }) },
  { key: "working" as const, label: msg("Working", { $context: "thread status" }) },
  { key: "snoozed" as const, label: msg("Snoozed", { $context: "thread state" }) },
] as const;

function HistoryFilterChipIcon({
  filterKey,
  active,
  count,
}: {
  filterKey: ThreadHistoryFilterKey;
  active: boolean;
  count: number;
}) {
  if (active) {
    return <CheckIcon aria-hidden="true" className="size-3 shrink-0" />;
  }
  switch (filterKey) {
    case "done":
      return (
        <CircleCheckIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
      );
    case "unread":
      return (
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            count > 0 ? "bg-primary" : "bg-muted-foreground/60",
          )}
        />
      );
    case "working":
      return <ClockIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />;
    case "snoozed":
      return (
        <AlarmClockIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
      );
  }
}

const PreviewTargetsSchema = Schema.fromJsonString(
  Schema.Array(Schema.Tuple([EnvironmentId, Schema.Array(ThreadId)])),
);
const encodePreviewTargets = Schema.encodeSync(PreviewTargetsSchema);
const decodePreviewTargets = Schema.decodeUnknownSync(PreviewTargetsSchema);

const threadHistoryPreviewsByTargetsAtom = Atom.family((targetsKey: string) =>
  Atom.make((get) => {
    const merged = new Map<string, OrchestrationV2ThreadHistoryPreview>();
    const targets = decodePreviewTargets(targetsKey);
    for (const [environmentId, threadIds] of targets) {
      const result = get(
        orchestrationEnvironment.threadHistoryPreviews({
          environmentId,
          input: { threadIds },
        }),
      );
      const data = Option.getOrUndefined(AsyncResult.value(result));
      if (!data) continue;
      for (const [threadId, preview] of Object.entries(data)) {
        merged.set(threadKey({ environmentId, threadId: ThreadId.make(threadId) }), preview);
      }
    }
    return merged;
  }),
);

export function ThreadHistoryMenuButton({
  onBackdrop,
  owner = "trigger",
  align = "start",
}: {
  onBackdrop: boolean;
  owner?: ThreadHistoryMenuTriggerOwner;
  align?: "start" | "end";
}) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const menuState = useThreadHistoryMenuState();
  const popupRef = useRef<HTMLDivElement>(null);
  const isOwnerOpen = menuState.open && menuState.owner === owner;
  const label = gt("History", { $context: "button that lists recently opened threads" });
  const shortcutLabel = shortcutLabelForCommand(keybindings, "navigation.history");
  const tooltipLabel = shortcutLabel
    ? gt("History ({shortcut})", { shortcut: shortcutLabel })
    : label;

  const triggerRef = (node: HTMLButtonElement | null) => {
    registerThreadHistoryTrigger(node, owner);
  };

  return (
    <Menu
      open={isOwnerOpen}
      onOpenChange={(nextOpen) => setThreadHistoryMenuOpen(nextOpen, owner)}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) return;
        const first = popupRef.current?.querySelector<HTMLElement>(
          '[role="menuitem"]:not([aria-disabled="true"])',
        );
        first?.focus({ preventScroll: true });
      }}
    >
      <Tooltip disabled={menuState.open}>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  ref={triggerRef}
                  aria-label={label}
                  className={cn(
                    "[-webkit-app-region:no-drag]",
                    onBackdrop && "relative top-auto translate-y-0",
                  )}
                  size="icon-sm"
                  variant={onBackdrop ? "media-navigation" : "ghost"}
                />
              }
            />
          }
        >
          <HistoryIcon className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup side="bottom">{tooltipLabel}</TooltipPopup>
      </Tooltip>
      {/* The popup unmounts while closed, so a closed header reads no history and no threads. */}
      <MenuPopup
        ref={popupRef}
        align={align}
        className={HISTORY_POPUP_CLASS_NAME}
        data-thread-history-menu=""
        finalFocus={() => !isCommandPaletteOpen() && !isModelPickerOpen()}
      >
        <ThreadHistoryMenuContent shortcutLabel={shortcutLabel} />
      </MenuPopup>
    </Menu>
  );
}

/**
 * Fallback portal anchor used when `Cmd+Y` opens Thread History while the sidebar header trigger
 * is collapsed or hidden on narrow viewports.
 */
export function ThreadHistoryMenuFallback({
  anchorRef,
}: {
  anchorRef: RefObject<HTMLElement | null>;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const menuState = useThreadHistoryMenuState();
  const popupRef = useRef<HTMLDivElement>(null);
  const shortcutLabel = shortcutLabelForCommand(keybindings, "navigation.history");
  const isOwnerOpen = menuState.open && menuState.owner === "fallback";

  if (!isOwnerOpen) return null;

  return (
    <Menu
      open={isOwnerOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeThreadHistoryMenu();
      }}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) return;
        const first = popupRef.current?.querySelector<HTMLElement>(
          '[role="menuitem"]:not([aria-disabled="true"])',
        );
        first?.focus({ preventScroll: true });
      }}
    >
      <MenuPopup
        ref={popupRef}
        anchor={anchorRef}
        align="start"
        side="bottom"
        sideOffset={6}
        className={HISTORY_POPUP_CLASS_NAME}
        data-thread-history-menu=""
        finalFocus={() => !isCommandPaletteOpen() && !isModelPickerOpen()}
      >
        <ThreadHistoryMenuContent shortcutLabel={shortcutLabel} />
      </MenuPopup>
    </Menu>
  );
}

function WorkingElapsed({
  environmentId,
  startedAt,
}: {
  environmentId: EnvironmentId;
  startedAt: string;
}) {
  const startedMs = Date.parse(startedAt);
  const nowMs = useNowSecond();
  const messages = useMessages();
  if (Number.isNaN(startedMs)) return null;
  const elapsed = formatWorkingDurationLabel(
    toServerClock(environmentId, nowMs) - startedMs,
    messages,
  );
  return <span className="tabular-nums opacity-85">{elapsed}</span>;
}

function HistoryStatusBadge({
  environmentId,
  status,
  isUnread,
}: {
  environmentId: EnvironmentId;
  status: ThreadHistoryStatusBadge;
  isUnread: boolean;
}) {
  const toneClass =
    status.kind === "preparing" || status.kind === "working"
      ? "bg-info-foreground/12 text-info-foreground dark:bg-info-foreground/18"
      : status.kind === "approval" || status.kind === "limited" || status.kind === "woke"
        ? "bg-warning-foreground/12 text-warning-foreground dark:bg-warning-foreground/18"
        : status.kind === "input"
          ? "bg-primary/14 text-primary dark:bg-primary/22"
          : status.kind === "request"
            ? "bg-guest/15 text-guest-foreground"
            : status.kind === "failed"
              ? "bg-error-foreground/12 text-error-foreground dark:bg-error-foreground/18"
              : status.kind === "done"
                ? isUnread
                  ? "bg-success-foreground/14 text-success-foreground dark:bg-success-foreground/20"
                  : "bg-muted/70 text-muted-foreground group-data-highlighted/history-item:bg-foreground/10 group-data-highlighted/history-item:text-foreground/85"
                : "bg-muted/70 text-muted-foreground group-data-highlighted/history-item:bg-foreground/10 group-data-highlighted/history-item:text-foreground/85";

  const icon =
    status.kind === "preparing" || status.kind === "working" ? (
      <CircleDashedIcon aria-hidden="true" className="size-3 shrink-0 animate-spin" />
    ) : status.kind === "waiting" ? (
      <CircleDotDashedIcon aria-hidden="true" className="size-3 shrink-0" />
    ) : status.kind === "approval" ? (
      <ShieldQuestionIcon aria-hidden="true" className="size-3 shrink-0" />
    ) : status.kind === "input" ? (
      <MessageCircleQuestionIcon aria-hidden="true" className="size-3 shrink-0" />
    ) : status.kind === "request" ? (
      <UserRoundIcon aria-hidden="true" className="size-3 shrink-0" />
    ) : status.kind === "limited" || status.kind === "failed" ? (
      <CircleAlertIcon aria-hidden="true" className="size-3 shrink-0" />
    ) : status.kind === "woke" ? (
      <AlarmClockIcon aria-hidden="true" className="size-3 shrink-0" />
    ) : status.kind === "stopped" ? (
      <SquareIcon aria-hidden="true" className="size-2.5 shrink-0" />
    ) : (
      <CircleCheckIcon aria-hidden="true" className="size-3 shrink-0" />
    );

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-2xs font-medium leading-none",
        toneClass,
      )}
    >
      {icon}
      <span>{status.label}</span>
      {status.startedAt !== null && (status.kind === "working" || status.kind === "preparing") ? (
        <WorkingElapsed environmentId={environmentId} startedAt={status.startedAt} />
      ) : null}
    </span>
  );
}

function ThreadHistoryMenuContent({ shortcutLabel }: { shortcutLabel: string | null }) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const nowIso = `${nowMinute}:00.000Z`;
  const [history] = useLocalStorage(
    THREAD_NAVIGATION_HISTORY_STORAGE_KEY,
    EMPTY_THREAD_NAVIGATION_HISTORY,
    ThreadNavigationHistory,
  );
  const projects = useProjects();
  const { environments } = useEnvironments();
  const { projectEnvironmentLocationById } = useEnvironmentLookups();
  const shells = useQuietThreadShells();
  const serverConfigs = useServerConfigs();
  const localLastVisitedById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const syncedHistory = mergeThreadNavigationHistories([
    history,
    ...Array.from(
      serverConfigs.values(),
      (config) => config.settings.threadNavigationHistory ?? EMPTY_THREAD_NAVIGATION_HISTORY,
    ),
  ]);
  const rows = resolveThreadHistoryRows({
    history: syncedHistory,
    shells,
    hiddenThreadKeys: useHiddenThreadKeys(),
    hidingAnywhere: useAnyEnvironmentHiding(),
    currentThread: useThreadRouteRef(),
  });

  const byEnv = new Map<EnvironmentId, ThreadId[]>();
  for (const row of rows) {
    const list = byEnv.get(row.environmentId);
    if (list) {
      list.push(row.threadId);
    } else {
      byEnv.set(row.environmentId, [row.threadId]);
    }
  }
  const previewTargetsKey = encodePreviewTargets(
    Array.from(byEnv.entries())
      .map(([environmentId, ids]) => [environmentId, [...new Set(ids)].toSorted()] as const)
      .toSorted(([left], [right]) => left.localeCompare(right)),
  );
  const previewsByThreadKey = useAtomValue(threadHistoryPreviewsByTargetsAtom(previewTargetsKey));

  const selectedFilters = useThreadHistoryMenuState().filters;
  const isAllActive = selectedFilters.length === 0;

  const header = (
    <div className="mb-1 flex items-center justify-between gap-2 border-b border-border/60 px-2.5 py-1.5">
      <span className="font-medium text-muted-foreground text-xs">
        <T>Recent threads</T>
      </span>
      <span className="flex items-center gap-1.5 text-2xs text-muted-foreground/80">
        <span>↑↓</span>
        <span>↵</span>
        {shortcutLabel ? <Kbd>{shortcutLabel}</Kbd> : null}
      </span>
    </div>
  );

  if (rows.length === 0) {
    return (
      <>
        {header}
        <div className="px-2.5 py-3 text-muted-foreground text-xs">
          <T>No thread history yet</T>
        </div>
      </>
    );
  }

  const preparedRows = rows.map((row) => {
    const key = threadKey(row);
    const project =
      projects.find(
        (candidate) =>
          candidate.environmentId === row.environmentId && candidate.id === row.projectId,
      ) ?? null;
    const context = [
      project?.title,
      // One environment needs no naming.
      environments.length > 1 ? projectEnvironmentLocationById.get(row.environmentId)?.label : null,
    ]
      .filter(Boolean)
      .join(" · ");

    const presentation = resolveThreadHistoryItemPresentation(
      {
        shell: row.shell,
        preview: previewsByThreadKey.get(key),
        visitedAt: row.visitedAt,
        localLastVisitedAt: localLastVisitedById[key],
        nowIso,
      },
      messages,
    );
    const activityTimeLabel =
      presentation.activityTimestamp !== null
        ? formatRelativeTimeLabel(presentation.activityTimestamp, nowMs, messages)
        : null;
    const visitedTimeLabel =
      presentation.showVisitedTime && presentation.visitedTimestamp !== null
        ? formatRelativeTimeLabel(presentation.visitedTimestamp, nowMs, messages)
        : null;

    return {
      key,
      row,
      project,
      context,
      presentation,
      activityTimeLabel,
      visitedTimeLabel,
    };
  });

  const rowFilterSubject = (entry: (typeof preparedRows)[number]) => ({
    statusKind: entry.presentation.status?.kind ?? null,
    readState: entry.presentation.readState,
    isSnoozed: entry.presentation.isSnoozed,
  });

  const counts = countThreadHistoryFilterMatches(preparedRows, selectedFilters, rowFilterSubject);
  const filteredRows = filterThreadHistoryItems(preparedRows, selectedFilters, rowFilterSubject);

  return (
    <>
      {header}
      <div
        className="mb-1 flex flex-wrap items-center gap-1 border-b border-border/60 px-2 pt-0.5 pb-2"
        role="group"
        aria-label={gt("Filter recent threads")}
      >
        <button
          type="button"
          aria-pressed={isAllActive}
          onClick={clearThreadHistoryMenuFilters}
          className={cn(
            "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-2xs font-medium leading-4 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            isAllActive
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border/80 bg-background/60 text-foreground hover:bg-muted/70",
          )}
        >
          <span>{gt("All", { $context: "thread history filter" })}</span>
          <span
            className={cn(
              "tabular-nums",
              isAllActive ? "text-primary-foreground/80" : "text-muted-foreground",
            )}
          >
            {counts.total}
          </span>
        </button>
        {WEB_HISTORY_FILTER_OPTIONS.map((option) => {
          const active = selectedFilters.includes(option.key);
          const count = counts[option.key];
          return (
            <button
              key={option.key}
              type="button"
              role="checkbox"
              aria-checked={active}
              onClick={() => toggleThreadHistoryMenuFilter(option.key)}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-2xs font-medium leading-4 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                active
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border/80 bg-background/60 text-foreground hover:bg-muted/70",
              )}
            >
              <HistoryFilterChipIcon filterKey={option.key} active={active} count={count} />
              <span>{messages(option.label)}</span>
              <span
                className={cn(
                  "tabular-nums",
                  active ? "text-primary-foreground/80" : "text-muted-foreground",
                )}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>
      {filteredRows.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-3 py-5 text-center">
          <span className="text-muted-foreground text-xs">
            {gt("No threads match these filters")}
          </span>
          <button
            type="button"
            onClick={clearThreadHistoryMenuFilters}
            className="inline-flex cursor-pointer items-center rounded-full border border-border bg-background px-2.5 py-1 text-2xs font-medium text-foreground transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {gt("Show all")}
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-0.5">
          {filteredRows.map(
            ({ key, row, project, context, presentation, activityTimeLabel, visitedTimeLabel }) => {
              const isUnread = presentation.readState === "unread";
              return (
                <MenuItem
                  key={key}
                  variant="card"
                  onClick={() => {
                    closeThreadHistoryMenu();
                    void navigate({
                      to: "/$environmentId/$threadId",
                      params: buildThreadRouteParams(row),
                    });
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {project ? (
                      <ProjectFavicon project={project} className="size-4 shrink-0" />
                    ) : (
                      <MessageSquareIcon
                        aria-hidden="true"
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                    )}
                    {isUnread ? (
                      <span
                        aria-hidden="true"
                        className="size-2 shrink-0 rounded-full bg-primary ring-2 ring-background"
                      />
                    ) : null}
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate text-sm leading-snug text-foreground",
                        isUnread ? "font-semibold" : "font-medium",
                      )}
                    >
                      {row.title}
                    </span>
                    {activityTimeLabel ? (
                      <span className="shrink-0 tabular-nums text-2xs text-muted-foreground group-data-highlighted/history-item:text-foreground/85 group-focus/history-item:text-foreground/85">
                        {activityTimeLabel}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pl-6">
                    {presentation.status ? (
                      <HistoryStatusBadge
                        environmentId={row.environmentId}
                        status={presentation.status}
                        isUnread={isUnread}
                      />
                    ) : null}
                    {presentation.readState === "unread" ? (
                      <span className="inline-flex shrink-0 items-center rounded-full bg-primary/16 px-1.5 py-0.5 text-2xs font-semibold leading-none text-primary dark:bg-primary/28">
                        {gt("Unread", { $context: "thread history read status" })}
                      </span>
                    ) : presentation.readState === "read" ? (
                      <span className="inline-flex shrink-0 items-center rounded-full bg-muted/65 px-1.5 py-0.5 text-2xs leading-none text-muted-foreground group-data-highlighted/history-item:bg-foreground/10 group-data-highlighted/history-item:text-foreground/85 group-focus/history-item:bg-foreground/10 group-focus/history-item:text-foreground/85">
                        {gt("Read", { $context: "thread history read status" })}
                      </span>
                    ) : null}
                    {presentation.isSnoozed ? (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/65 px-1.5 py-0.5 text-2xs leading-none text-muted-foreground group-data-highlighted/history-item:bg-foreground/10 group-data-highlighted/history-item:text-foreground/85 group-focus/history-item:bg-foreground/10 group-focus/history-item:text-foreground/85">
                        <AlarmClockIcon aria-hidden="true" className="size-3 shrink-0" />
                        <span>{gt("Snoozed", { $context: "thread state" })}</span>
                      </span>
                    ) : null}
                  </div>

                  {presentation.summary ? (
                    <p className="line-clamp-3 pl-6 text-xs leading-relaxed text-muted-foreground group-data-highlighted/history-item:text-foreground/90 group-focus/history-item:text-foreground/90">
                      {presentation.summary.role === "user" ? (
                        <>
                          <span className="font-medium text-foreground/80">
                            {gt("You:", {
                              $context: "prefix before user's latest prompt in history",
                            })}
                          </span>{" "}
                          {presentation.summary.text}
                        </>
                      ) : (
                        presentation.summary.text
                      )}
                    </p>
                  ) : null}

                  {context || visitedTimeLabel ? (
                    <div className="flex min-w-0 items-center justify-between gap-2 pl-6 text-2xs text-muted-foreground/85 group-data-highlighted/history-item:text-foreground/80 group-focus/history-item:text-foreground/80">
                      <span className="min-w-0 truncate">{context}</span>
                      {visitedTimeLabel ? (
                        <span className="inline-flex shrink-0 items-center gap-1 tabular-nums">
                          <ClockIcon aria-hidden="true" className="size-2.5 shrink-0 opacity-75" />
                          <span>
                            {gt("Visited {time}", {
                              time: visitedTimeLabel,
                              $context: "relative time when the user last viewed a thread",
                            })}
                          </span>
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </MenuItem>
              );
            },
          )}
        </div>
      )}
    </>
  );
}
