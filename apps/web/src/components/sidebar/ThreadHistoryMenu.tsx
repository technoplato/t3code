import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useAtomValue } from "@effect/atom-react";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  formatWorkingDurationLabel,
  resolveThreadWorkedProviderIds,
  threadRuntimeCanArchive,
} from "@t3tools/client-runtime/state/models";
import {
  resolveFallbackProviderDisplayName,
  resolveFallbackProviderDriverKind,
} from "@t3tools/client-runtime/state/provider-instance-display";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import { resolveLastUserMessageTimestampMs } from "@t3tools/client-runtime/state/thread-inbox";
import {
  countThreadHistoryFilterMatches,
  filterThreadHistoryItems,
  type ThreadHistoryFilterKey,
  type ThreadHistorySortOrder,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadHistoryPreview } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  AlarmClockIcon,
  AlarmClockOffIcon,
  ArrowDownWideNarrowIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  ClockIcon,
  EllipsisIcon,
  FoldVerticalIcon,
  FolderCogIcon,
  GitBranchIcon,
  HistoryIcon,
  MailIcon,
  Maximize2Icon,
  MessageCircleQuestionIcon,
  MessageSquareIcon,
  Minimize2Icon,
  OctagonXIcon,
  SearchIcon,
  ShieldQuestionIcon,
  SquareIcon,
  SquarePenIcon,
  Undo2Icon,
  UnfoldVerticalIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type RefObject,
} from "react";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { isElectron } from "../../env";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useNowSecond } from "../../hooks/useNowSecond";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn, isMacPlatform } from "../../lib/utils";
import { useNativeTitlebarHeight } from "../../lib/windowControlsOverlay";
import { isModelPickerOpen } from "../../modelPickerVisibility";
import {
  describeElementForTelemetry,
  recordInteractionTelemetry,
} from "../../observability/interactionTelemetry";
import { markThreadSwitchIntent } from "../../observability/perfTelemetry";
import {
  useAnyEnvironmentHiding,
  useHiddenThreadKeys,
  useProjects,
  useQuietThreadShells,
  useServerConfigs,
} from "../../state/entities";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import { orchestrationEnvironment } from "../../state/orchestration";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import {
  threadTriagePermitted,
  useOrchestrationCommand,
} from "../../state/use-orchestration-command";
import { deriveProviderEntriesByEnvironment } from "../../providerInstances";
import { useClientSettings } from "../../hooks/useSettings";
import {
  EMPTY_THREAD_NAVIGATION_HISTORY,
  mergeThreadNavigationHistories,
  recordThreadVisit,
  resolveThreadHistoryRows,
  shellOpensToThreadVisits,
  THREAD_NAVIGATION_HISTORY_STORAGE_KEY,
  ThreadNavigationHistory,
} from "../../threadNavigationHistory";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useUiStateStore } from "../../uiStateStore";
import { useEnvironmentLookups } from "../CommandPaletteLookups";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import { ProjectFavicon } from "../ProjectFavicon";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { pickSnoozePreset, resolveSnoozePresets } from "../Sidebar.snooze";
import { canMarkLatestRunUnread } from "../threadActionMenu.logic";
import { Button } from "../ui/button";
import { DIALOG_BACKDROP_CLASS, DIALOG_POPUP_CLASS } from "../ui/dialog-styles";
import { Kbd } from "../ui/kbd";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { usePortalContainer } from "../ui/portal-container";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  matchesThreadHistorySearch,
  resolveThreadHistoryItemPresentation,
  type ThreadHistoryStatusBadge,
} from "./threadHistoryMenu.logic";
import {
  clearThreadHistoryMenuFilters,
  clearThreadHistoryMenuProject,
  closeThreadHistoryMenu,
  isThreadHistoryMenuOpen,
  registerThreadHistoryTrigger,
  resetThreadHistoryMenuSortOrder,
  setThreadHistoryMenuOpen,
  setThreadHistoryMenuSortOrder,
  toggleThreadHistoryMenuExpandAll,
  toggleThreadHistoryMenuFilter,
  toggleThreadHistoryMenuFullScreen,
  toggleThreadHistoryMenuProject,
  type ThreadHistoryMenuTriggerOwner,
  useThreadHistoryMenuState,
} from "./threadHistoryMenuStore";

const WEB_HISTORY_FILTER_OPTIONS = [
  {
    key: "done" as const,
    hotkey: "2",
    letter: "d",
    label: msg({ context: "thread status" })`Done`,
  },
  {
    key: "unread" as const,
    hotkey: "3",
    letter: "u",
    label: msg({ context: "thread history read status" })`Unread`,
  },
  {
    key: "working" as const,
    hotkey: "4",
    letter: "w",
    label: msg({ context: "thread status" })`Working`,
  },
  {
    key: "snoozed" as const,
    hotkey: "5",
    letter: "s",
    label: msg({ context: "thread state" })`Snoozed`,
  },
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
  showTrigger = true,
}: {
  onBackdrop: boolean;
  owner?: ThreadHistoryMenuTriggerOwner;
  align?: "start" | "end";
  showTrigger?: boolean;
}) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const menuState = useThreadHistoryMenuState();
  const isOwnerOpen = menuState.open && menuState.owner === owner;
  const label = gt({ context: "button that lists recently opened threads" })`History`;
  const shortcutLabel = shortcutLabelForCommand(keybindings, "navigation.history");
  const tooltipLabel = shortcutLabel ? gt`History (${{ shortcut: shortcutLabel }})` : label;

  const triggerRef = (node: HTMLButtonElement | null) => {
    registerThreadHistoryTrigger(node, owner);
  };

  return (
    <>
      {showTrigger ? (
        <Tooltip disabled={menuState.open}>
          <TooltipTrigger
            render={
              <Button
                ref={triggerRef}
                aria-expanded={isOwnerOpen}
                aria-haspopup="dialog"
                aria-label={label}
                className={cn(
                  "[-webkit-app-region:no-drag]",
                  onBackdrop && "relative top-auto translate-y-0",
                )}
                onClick={() => setThreadHistoryMenuOpen(!isOwnerOpen, owner)}
                size="icon-sm"
                variant={onBackdrop ? "media-navigation" : "ghost"}
              />
            }
          >
            <HistoryIcon className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup side="bottom">{tooltipLabel}</TooltipPopup>
        </Tooltip>
      ) : null}
      <ThreadHistoryDialog open={isOwnerOpen} owner={owner} shortcutLabel={shortcutLabel} />
    </>
  );
}

/**
 * Fallback portal anchor used when `Cmd+Y` opens Thread History while the sidebar header trigger
 * is collapsed or hidden on narrow viewports.
 */
export function ThreadHistoryMenuFallback({
  anchorRef: _anchorRef,
}: {
  anchorRef: RefObject<HTMLElement | null>;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const menuState = useThreadHistoryMenuState();
  const shortcutLabel = shortcutLabelForCommand(keybindings, "navigation.history");
  const isOwnerOpen = menuState.open && menuState.owner === "fallback";

  return <ThreadHistoryDialog open={isOwnerOpen} owner="fallback" shortcutLabel={shortcutLabel} />;
}

let historyWindowFullscreenSnapshot: boolean | null = null;

function macosDesktopBridge() {
  if (!isElectron || !isMacPlatform(navigator.platform)) return null;
  return window.desktopBridge ?? null;
}

function subscribeToWindowFullscreen(onChange: () => void): () => void {
  const bridge = macosDesktopBridge();
  if (
    typeof bridge?.getWindowFullscreenState !== "function" ||
    typeof bridge.onWindowFullscreenStateChange !== "function"
  ) {
    return () => {};
  }
  const unsubscribe = bridge.onWindowFullscreenStateChange((fullscreen) => {
    historyWindowFullscreenSnapshot = fullscreen;
    onChange();
  });
  historyWindowFullscreenSnapshot = bridge.getWindowFullscreenState();
  return () => {
    unsubscribe();
    historyWindowFullscreenSnapshot = null;
  };
}

function readWindowFullscreen(): boolean {
  if (historyWindowFullscreenSnapshot === null) {
    const getWindowFullscreenState = macosDesktopBridge()?.getWindowFullscreenState;
    historyWindowFullscreenSnapshot =
      typeof getWindowFullscreenState === "function" ? getWindowFullscreenState() : false;
  }
  return historyWindowFullscreenSnapshot;
}

function ThreadHistoryDialog({
  open,
  owner,
  shortcutLabel,
}: {
  open: boolean;
  owner: ThreadHistoryMenuTriggerOwner | "fallback";
  shortcutLabel: string | null;
}) {
  const menuState = useThreadHistoryMenuState();
  const portalContainer = usePortalContainer();
  const nativeTitlebarHeight = useNativeTitlebarHeight();
  const popupRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState("");

  const viewportStyle = menuState.fullScreen
    ? undefined
    : ({
        "--history-titlebar-height": `${nativeTitlebarHeight}px`,
        paddingTop: "max(1rem, 5vh, calc(var(--history-titlebar-height) + 0.5rem))",
        paddingBottom: "max(1rem, 5vh)",
      } as CSSProperties);

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(nextOpen, eventDetails) => {
        if (!nextOpen && eventDetails.reason === "escape-key" && searchQuery.length > 0) {
          eventDetails.cancel();
          setSearchQuery("");
          recordInteractionTelemetry("web.historyDialog.key", {
            action: "clear-search-escape",
            activeElement: describeElementForTelemetry(document.activeElement),
          });
          return;
        }
        if (nextOpen) {
          setThreadHistoryMenuOpen(true, owner === "fallback" ? "shortcut" : owner);
        } else {
          recordInteractionTelemetry("web.historyDialog.close", {
            owner,
            reason: eventDetails.reason,
            hadSearchQuery: searchQuery.length > 0,
            activeFilters: menuState.filters.join(","),
          });
          setSearchQuery("");
          closeThreadHistoryMenu();
        }
      }}
    >
      <DialogPrimitive.Portal container={portalContainer}>
        <DialogPrimitive.Backdrop
          className={cn(
            DIALOG_BACKDROP_CLASS,
            "data-ending-style:pointer-events-none",
            menuState.fullScreen && "backdrop-blur-none",
          )}
          data-slot="thread-history-backdrop"
        />
        <DialogPrimitive.Viewport
          className={cn(
            "pointer-events-none fixed inset-0 z-50 flex flex-col items-center [-webkit-app-region:no-drag]",
            menuState.fullScreen ? "p-0" : "px-3 sm:px-6",
          )}
          data-slot="thread-history-viewport"
          style={viewportStyle}
        >
          <DialogPrimitive.Popup
            ref={popupRef}
            className={cn(
              "pointer-events-auto overflow-hidden text-foreground data-ending-style:pointer-events-none",
              menuState.fullScreen
                ? "relative flex size-full min-h-0 min-w-0 flex-col rounded-none border-0 bg-background outline-none [-webkit-app-region:no-drag] transition-[opacity,scale] duration-150 ease-out data-ending-style:scale-[0.985] data-ending-style:opacity-0 data-starting-style:scale-[0.985] data-starting-style:opacity-0"
                : cn(
                    DIALOG_POPUP_CLASS,
                    "w-[min(58rem,calc(100vw-2rem))] max-h-[min(48rem,calc(100vh-5rem))] transition-[width,max-height] duration-200 ease-out",
                  ),
            )}
            data-fullscreen={menuState.fullScreen ? "" : undefined}
            data-slot="dialog-popup"
            data-thread-history-menu=""
            finalFocus={() => !isCommandPaletteOpen() && !isModelPickerOpen()}
            initialFocus={() =>
              popupRef.current?.querySelector<HTMLElement>(
                '[role="menuitem"]:not([aria-disabled="true"])',
              ) ??
              popupRef.current ??
              true
            }
            tabIndex={-1}
          >
            {open ? (
              <ThreadHistoryDialogContent
                owner={owner}
                shortcutLabel={shortcutLabel}
                popupRef={popupRef}
                searchInputRef={searchInputRef}
                searchQuery={searchQuery}
                onSearchQueryChange={setSearchQuery}
              />
            ) : null}
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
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
        : status.kind === "input" || status.kind === "action"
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
    ) : status.kind === "request" || status.kind === "action" ? (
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
        "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-2xs font-medium leading-none",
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

interface WebThreadHistoryAgentTag {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind | null;
  readonly displayName: string;
  readonly accentColor?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
  readonly isCurrent: boolean;
}

const MAX_VISIBLE_WEB_AGENT_TAGS = 3;

function syncCurrentThreadVisitOnOpen(
  shell: {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly projectId: (typeof EMPTY_THREAD_NAVIGATION_HISTORY)[number]["projectId"];
    readonly title: string;
    readonly deletedAt: string | null;
    readonly archivedAt: string | null;
    readonly lineage: { readonly relationshipToParent: string | null };
  },
  history: ReadonlyArray<(typeof EMPTY_THREAD_NAVIGATION_HISTORY)[number]>,
): void {
  if (
    shell.lineage.relationshipToParent === "subagent" ||
    shell.deletedAt !== null ||
    shell.archivedAt !== null
  ) {
    return;
  }
  const head = history[0];
  const isAlreadyHead =
    head !== undefined && head.environmentId === shell.environmentId && head.threadId === shell.id;
  if (!isAlreadyHead) {
    recordThreadVisit(
      {
        environmentId: shell.environmentId,
        threadId: shell.id,
        projectId: shell.projectId,
        title: shell.title,
      },
      { refreshTimestamp: true },
    );
  }
}

function ThreadHistoryDialogContent({
  owner,
  shortcutLabel,
  popupRef,
  searchInputRef,
  searchQuery,
  onSearchQueryChange,
}: {
  owner: ThreadHistoryMenuTriggerOwner | "fallback";
  shortcutLabel: string | null;
  popupRef: RefObject<HTMLDivElement | null>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchQueryChange: (next: string) => void;
}) {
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
  const providersByEnvironment = useEnvironmentProviders();
  const localLastVisitedById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const markThreadUnreadLocal = useUiStateStore((state) => state.markThreadUnread);
  const menuState = useThreadHistoryMenuState();
  const selectedFilters = menuState.filters;
  const selectedProjectKey = menuState.projectKey;
  const isAllActive = selectedFilters.length === 0;

  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [expandedByKey, setExpandedByKey] = useState<Record<string, boolean>>({});
  const [openActionMenuKey, setOpenActionMenuKey] = useState<string | null>(null);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());
  const cardNodeRefs = useRef(new Map<string, HTMLDivElement>());
  const previousCardTopsRef = useRef(new Map<string, number>());
  const previousRowOrderKeyRef = useRef("");
  const updateSearchQuery = onSearchQueryChange;
  const clientSettings = useClientSettings();
  const projectGroupingSettings = selectProjectGroupingSettings(
    clientSettings ?? DEFAULT_CLIENT_SETTINGS,
  );
  const timestampFormat =
    clientSettings?.timestampFormat ?? DEFAULT_CLIENT_SETTINGS.timestampFormat;
  const renameThreadMutation = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    label: "rename thread",
    reportFailure: true,
  });
  const settleThreadMutation = useOrchestrationCommand(
    threadEnvironment.settle,
    { label: "settle thread", reportFailure: true },
    threadTriagePermitted,
  );
  const unsettleThreadMutation = useOrchestrationCommand(
    threadEnvironment.unsettle,
    { label: "unsettle thread", reportFailure: true },
    threadTriagePermitted,
  );
  const snoozeThreadMutation = useOrchestrationCommand(
    threadEnvironment.snooze,
    { label: "snooze thread", reportFailure: true },
    threadTriagePermitted,
  );
  const unsnoozeThreadMutation = useOrchestrationCommand(
    threadEnvironment.unsnooze,
    { label: "wake thread", reportFailure: true },
    threadTriagePermitted,
  );
  const stopSubtasksMutation = useOrchestrationCommand(orchestrationEnvironment.stopSubtasks, {
    label: "cancel subtasks",
    reportFailure: true,
  });
  const markUnreadMutation = useOrchestrationCommand(threadEnvironment.markUnread, {
    label: "mark thread unread",
    reportFailure: true,
  });

  const currentThread = useThreadRouteRef();
  const hiddenThreadKeys = useHiddenThreadKeys();
  const syncedHistory = mergeThreadNavigationHistories(
    [
      history,
      ...Array.from(
        serverConfigs.values(),
        (config) => config.settings.threadNavigationHistory ?? EMPTY_THREAD_NAVIGATION_HISTORY,
      ),
      shellOpensToThreadVisits(shells, { hiddenThreadKeys, limit: null }),
    ],
    { limit: null },
  );
  const rows = resolveThreadHistoryRows({
    history: syncedHistory,
    shells,
    hiddenThreadKeys,
    hidingAnywhere: useAnyEnvironmentHiding(),
    currentThread,
    sortOrder: menuState.sortOrder,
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

  const providerEnvironmentIds = new Set<EnvironmentId>([
    ...serverConfigs.keys(),
    ...providersByEnvironment.keys(),
  ]);
  const providerEntriesByEnvId = deriveProviderEntriesByEnvironment(
    Array.from(providerEnvironmentIds, (environmentId) => {
      const providers = providersByEnvironment.get(environmentId) ?? [];
      const settings = serverConfigs.get(environmentId)?.settings;
      return settings !== undefined
        ? ([environmentId, providers, settings] as const)
        : ([environmentId, providers] as const);
    }),
  );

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

    const envProviderEntries = providerEntriesByEnvId.get(row.environmentId);
    const agents: ReadonlyArray<WebThreadHistoryAgentTag> = (() => {
      if (row.shell === undefined) return [];
      const workedIds = resolveThreadWorkedProviderIds(row.shell);
      const currentId = workedIds[workedIds.length - 1];
      return workedIds.map((instanceId) => {
        const entry = envProviderEntries?.get(instanceId);
        const fallbackDriver = resolveFallbackProviderDriverKind(instanceId);
        return {
          instanceId,
          driverKind: entry?.driverKind ?? fallbackDriver,
          displayName: entry?.displayName ?? resolveFallbackProviderDisplayName(instanceId),
          accentColor: entry?.accentColor,
          acpRegistryAgentId: entry?.acpRegistryAgentId,
          acpRegistryIconUrl: entry?.acpRegistryIconUrl,
          isCurrent: instanceId === currentId,
        };
      });
    })();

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
        ? formatRelativeTimeLabel(presentation.activityTimestamp, messages, nowMs)
        : null;
    const visitedTimeLabel =
      presentation.showVisitedTime && presentation.visitedTimestamp !== null
        ? formatRelativeTimeLabel(presentation.visitedTimestamp, messages, nowMs)
        : null;
    const lastUserMessageMs = resolveLastUserMessageTimestampMs(row.shell);
    const lastUserMessageTimeLabel =
      lastUserMessageMs !== null
        ? formatRelativeTimeLabel(new Date(lastUserMessageMs).toISOString(), messages, nowMs)
        : null;
    const createdTimeLabel =
      row.shell?.createdAt != null && Number.isFinite(Date.parse(row.shell.createdAt))
        ? formatRelativeTimeLabel(row.shell.createdAt, messages, nowMs)
        : null;

    const logicalProjectKey =
      project === null
        ? null
        : typeof project.workspaceRoot === "string" && project.workspaceRoot.length > 0
          ? deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings)
          : `${project.environmentId}:${project.id}`;

    return {
      key,
      row,
      project,
      logicalProjectKey,
      context,
      agents,
      presentation,
      activityTimeLabel,
      visitedTimeLabel,
      lastUserMessageTimeLabel,
      createdTimeLabel,
    };
  });

  const rowFilterSubject = (entry: (typeof preparedRows)[number]) => ({
    statusKind: entry.presentation.status?.kind ?? null,
    readState: entry.presentation.readState,
    isSnoozed: entry.presentation.isSnoozed,
  });

  const searchFilteredRows =
    searchQuery.trim().length > 0
      ? preparedRows.filter((entry) =>
          matchesThreadHistorySearch(
            [
              entry.row.title,
              entry.project?.title,
              entry.context,
              entry.presentation.branch,
              ...entry.agents.map((agent) => agent.displayName),
              entry.presentation.status?.label,
              entry.presentation.latestUserText,
              entry.presentation.latestAssistantText,
              entry.presentation.activeActivity,
              entry.presentation.fallbackStatusText,
              entry.presentation.summary?.text,
            ],
            searchQuery,
          ),
        )
      : preparedRows;

  const statusFilteredForProjectCounts = filterThreadHistoryItems(
    searchFilteredRows,
    selectedFilters,
    rowFilterSubject,
  );
  const projectCountByKey = new Map<string, number>();
  for (const entry of statusFilteredForProjectCounts) {
    if (entry.logicalProjectKey === null) continue;
    projectCountByKey.set(
      entry.logicalProjectKey,
      (projectCountByKey.get(entry.logicalProjectKey) ?? 0) + 1,
    );
  }
  const projectFilterOptions: Array<{
    readonly key: string;
    readonly project: NonNullable<(typeof preparedRows)[number]["project"]>;
    readonly count: number;
  }> = [];
  const seenProjectKeys = new Set<string>();
  for (const entry of preparedRows) {
    if (entry.project === null || entry.logicalProjectKey === null) continue;
    if (seenProjectKeys.has(entry.logicalProjectKey)) continue;
    seenProjectKeys.add(entry.logicalProjectKey);
    projectFilterOptions.push({
      key: entry.logicalProjectKey,
      project: entry.project,
      count: projectCountByKey.get(entry.logicalProjectKey) ?? 0,
    });
  }
  const activeProjectKey =
    selectedProjectKey !== null && seenProjectKeys.has(selectedProjectKey)
      ? selectedProjectKey
      : null;

  const projectFilteredRows =
    activeProjectKey !== null
      ? searchFilteredRows.filter((entry) => entry.logicalProjectKey === activeProjectKey)
      : searchFilteredRows;

  const counts = countThreadHistoryFilterMatches(
    projectFilteredRows,
    selectedFilters,
    rowFilterSubject,
  );
  const filteredRows = filterThreadHistoryItems(
    projectFilteredRows,
    selectedFilters,
    rowFilterSubject,
  );

  const firstSelectableIndex = filteredRows.findIndex((entry) => !entry.row.isCurrent);
  const resolvedActiveIndex = (() => {
    if (filteredRows.length === 0) return -1;
    if (activeKey !== null) {
      const found = filteredRows.findIndex(
        (entry) => entry.key === activeKey && !entry.row.isCurrent,
      );
      if (found >= 0) return found;
    }
    return firstSelectableIndex;
  })();
  const resolvedActiveKey =
    resolvedActiveIndex >= 0 ? (filteredRows[resolvedActiveIndex]?.key ?? null) : null;

  const logDialogOpen = useEffectEvent(() => {
    if (currentThread !== null) {
      const currentShell = shells.find(
        (shell) =>
          shell.environmentId === currentThread.environmentId &&
          shell.id === currentThread.threadId,
      );
      if (currentShell) {
        syncCurrentThreadVisitOnOpen(currentShell, history);
      }
    }
    recordInteractionTelemetry("web.historyDialog.open", {
      owner,
      totalRows: preparedRows.length,
      filteredRows: filteredRows.length,
      activeFilters: selectedFilters.join(","),
      fullScreen: menuState.fullScreen,
      expandAll: menuState.expandAll,
      activeElement: describeElementForTelemetry(document.activeElement),
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- emits a single telemetry span when the history dialog opens
  useEffect(() => {
    logDialogOpen();
  }, []);

  const rowOrderKey = filteredRows.map((entry) => entry.key).join("\0");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures DOM card positions across order changes for a one-shot FLIP transition
  useLayoutEffect(() => {
    const nextTops = new Map<string, number>();
    for (const [key, node] of cardNodeRefs.current) {
      nextTops.set(key, node.getBoundingClientRect().top);
    }
    const previousOrderKey = previousRowOrderKeyRef.current;
    const reduceMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (previousOrderKey !== "" && previousOrderKey !== rowOrderKey && !reduceMotion) {
      for (const [key, node] of cardNodeRefs.current) {
        const previousTop = previousCardTopsRef.current.get(key);
        const nextTop = nextTops.get(key);
        if (previousTop === undefined || nextTop === undefined) continue;
        const deltaY = previousTop - nextTop;
        if (Math.abs(deltaY) < 2 || Math.abs(deltaY) > 1200) continue;
        if (typeof node.animate === "function") {
          node.animate([{ transform: `translateY(${deltaY}px)` }, { transform: "translateY(0)" }], {
            duration: 180,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          });
        }
      }
    }
    previousCardTopsRef.current = nextTops;
    previousRowOrderKeyRef.current = rowOrderKey;
  }, [rowOrderKey]);

  // When a filter removes the currently focused card, the browser drops focus to `document.body`,
  // which would orphan subsequent single-key shortcuts (`a`, `d`, `ArrowDown`, `/`). Restore focus
  // into the active card (or the dialog container when empty) without stealing focus from inputs/chips.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores DOM focus into the dialog when filtering unmounts the focused menuitem
  useEffect(() => {
    const popup = popupRef.current;
    if (!popup) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && popup.contains(active) && active !== popup) {
      return;
    }
    if (resolvedActiveKey !== null) {
      const node = popup.querySelector<HTMLElement>('[role="menuitem"][tabindex="0"]');
      if (node) {
        node.focus({ preventScroll: true });
        recordInteractionTelemetry("web.historyDialog.focus", {
          reason: "restore",
          previousElement: describeElementForTelemetry(active),
          targetElement: describeElementForTelemetry(node),
          emptyState: false,
        });
        return;
      }
    }
    popup.focus({ preventScroll: true });
    recordInteractionTelemetry("web.historyDialog.focus", {
      reason: "restore",
      previousElement: describeElementForTelemetry(active),
      targetElement: describeElementForTelemetry(popup),
      emptyState: true,
    });
  }, [popupRef, resolvedActiveKey]);

  const openThread = (row: (typeof preparedRows)[number]["row"]) => {
    if (row.isCurrent) return;
    recordThreadVisit(
      {
        environmentId: row.environmentId,
        threadId: row.threadId,
        projectId: row.projectId,
        title: row.title,
      },
      { refreshTimestamp: true },
    );
    markThreadSwitchIntent("history-menu", threadKey(row));
    closeThreadHistoryMenu();
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(row),
    });
  };

  const toggleCardExpanded = (key: string) => {
    setExpandedByKey((previous) => {
      const current = previous[key] ?? menuState.expandAll;
      return { ...previous, [key]: !current };
    });
  };

  const handleToggleExpandAll = () => {
    setExpandedByKey({});
    toggleThreadHistoryMenuExpandAll();
  };

  const applyFilterClear = (trigger: "click" | "hotkey" | "alt-hotkey") => {
    clearThreadHistoryMenuFilters();
    recordInteractionTelemetry("web.historyDialog.filter", {
      action: "clear",
      trigger,
      filterKey: "all",
      previousFilters: selectedFilters.join(","),
      previousFilteredRows: filteredRows.length,
      totalRows: preparedRows.length,
      activeElement: describeElementForTelemetry(document.activeElement),
    });
  };

  const applyFilterToggle = (
    key: ThreadHistoryFilterKey,
    trigger: "click" | "hotkey" | "alt-hotkey",
  ) => {
    toggleThreadHistoryMenuFilter(key);
    recordInteractionTelemetry("web.historyDialog.filter", {
      action: "toggle",
      trigger,
      filterKey: key,
      previousFilters: selectedFilters.join(","),
      previousFilteredRows: filteredRows.length,
      totalRows: preparedRows.length,
      activeElement: describeElementForTelemetry(document.activeElement),
    });
  };

  const canMarkShellUnread = (
    shell: (typeof preparedRows)[number]["row"]["shell"],
    readState: (typeof preparedRows)[number]["presentation"]["readState"],
  ) =>
    shell !== undefined &&
    readState !== "unread" &&
    canMarkLatestRunUnread(shell.latestRun, shell.source) &&
    threadRuntimeCanArchive(shell.runtime);

  const markShellUnread = (
    key: string,
    row: (typeof preparedRows)[number]["row"],
    readState: (typeof preparedRows)[number]["presentation"]["readState"],
  ) => {
    const shell = row.shell;
    if (!shell || !canMarkShellUnread(shell, readState)) return;
    if (serverConfigs.has(row.environmentId) && shell.lastVisitedAt !== undefined) {
      void markUnreadMutation({
        environmentId: row.environmentId,
        input: { threadId: row.threadId },
      });
      return;
    }
    markThreadUnreadLocal(key, shell.latestRun?.completedAt);
  };

  const resetAllFilters = () => {
    clearThreadHistoryMenuFilters();
    clearThreadHistoryMenuProject();
    resetThreadHistoryMenuSortOrder();
    updateSearchQuery("");
    recordInteractionTelemetry("web.historyDialog.filter", {
      action: "reset",
      trigger: "click",
      filterKey: "all",
      previousFilters: selectedFilters.join(","),
      previousFilteredRows: filteredRows.length,
      totalRows: preparedRows.length,
      activeElement: describeElementForTelemetry(document.activeElement),
    });
    // Clicking "Reset" unmounts the button itself, which otherwise drops focus to `document.body`.
    queueMicrotask(() => {
      const popup = popupRef.current;
      if (!popup || !isThreadHistoryMenuOpen()) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && popup.contains(active)) return;
      const target = popup.querySelector<HTMLElement>('[role="menuitem"][tabindex="0"]') ?? popup;
      target.focus({ preventScroll: true });
      recordInteractionTelemetry("web.historyDialog.focus", {
        reason: "reset-restore",
        previousElement: describeElementForTelemetry(active),
        targetElement: describeElementForTelemetry(target),
        emptyState: false,
      });
    });
  };

  const findNextSelectableIndex = (fromIndex: number, direction: 1 | -1): number => {
    if (filteredRows.length === 0) return -1;
    let cursor =
      fromIndex < 0 ? (direction === 1 ? 0 : filteredRows.length - 1) : fromIndex + direction;
    while (cursor >= 0 && cursor < filteredRows.length) {
      if (!filteredRows[cursor]?.row.isCurrent) return cursor;
      cursor += direction;
    }
    return fromIndex >= 0 && !filteredRows[fromIndex]?.row.isCurrent
      ? fromIndex
      : firstSelectableIndex;
  };

  const findEdgeSelectableIndex = (edge: "start" | "end"): number => {
    if (edge === "start") {
      return filteredRows.findIndex((entry) => !entry.row.isCurrent);
    }
    for (let index = filteredRows.length - 1; index >= 0; index -= 1) {
      if (!filteredRows[index]?.row.isCurrent) return index;
    }
    return -1;
  };

  const moveSelection = (nextIndex: number, focusItem: boolean) => {
    const target = filteredRows[nextIndex];
    if (!target || target.row.isCurrent) return;
    setActiveKey(target.key);
    const node = itemRefs.current.get(target.key);
    if (node) {
      if (focusItem) {
        node.focus({ preventScroll: false });
      }
      node.scrollIntoView({ block: "nearest" });
    }
  };

  const handlePopupKeyDown = useEffectEvent((event: globalThis.KeyboardEvent) => {
    // Never interfere with Cmd+K, Cmd+Y, or other modifier commands, or another top-level modal.
    if (event.isComposing || event.metaKey || event.ctrlKey) return;
    if (isCommandPaletteOpen() || isModelPickerOpen()) return;
    if (renamingKey !== null || openActionMenuKey !== null || sortMenuOpen) return;

    const popup = popupRef.current;
    const activeElement = document.activeElement;
    if (popup && (!(activeElement instanceof Node) || !popup.contains(activeElement))) {
      const target = popup.querySelector<HTMLElement>('[role="menuitem"][tabindex="0"]') ?? popup;
      target.focus({ preventScroll: true });
      recordInteractionTelemetry("web.historyDialog.focus", {
        reason: "keydown-recapture",
        escapedElement: describeElementForTelemetry(activeElement),
        targetElement: describeElementForTelemetry(target),
        emptyState: filteredRows.length === 0,
      });
    }
    const inSearchInput = document.activeElement === searchInputRef.current;

    // Alt+1..5 toggles status filters even while typing in the search box.
    if (event.altKey) {
      if (event.code === "Digit1") {
        event.preventDefault();
        applyFilterClear("alt-hotkey");
        return;
      }
      if (event.code === "Digit2") {
        event.preventDefault();
        applyFilterToggle("done", "alt-hotkey");
        return;
      }
      if (event.code === "Digit3") {
        event.preventDefault();
        applyFilterToggle("unread", "alt-hotkey");
        return;
      }
      if (event.code === "Digit4") {
        event.preventDefault();
        applyFilterToggle("working", "alt-hotkey");
        return;
      }
      if (event.code === "Digit5") {
        event.preventDefault();
        applyFilterToggle("snoozed", "alt-hotkey");
        return;
      }
      return;
    }

    if (event.key === "ArrowDown") {
      if (filteredRows.length === 0) return;
      event.preventDefault();
      moveSelection(findNextSelectableIndex(resolvedActiveIndex, 1), !inSearchInput);
      return;
    }

    if (event.key === "ArrowUp") {
      if (filteredRows.length === 0) return;
      event.preventDefault();
      moveSelection(findNextSelectableIndex(resolvedActiveIndex, -1), !inSearchInput);
      return;
    }

    if (inSearchInput) {
      if (event.key === "Enter" && resolvedActiveIndex >= 0) {
        const activeEntry = filteredRows[resolvedActiveIndex];
        if (activeEntry && !activeEntry.row.isCurrent) {
          event.preventDefault();
          openThread(activeEntry.row);
        }
      }
      return;
    }

    // Single-key keyboard navigation & filtering when not typing in search.
    const keyLower = event.key.toLowerCase();

    if (event.key === "/") {
      event.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
      recordInteractionTelemetry("web.historyDialog.focus", {
        reason: "search-focus",
        previousElement: describeElementForTelemetry(activeElement),
        targetElement: describeElementForTelemetry(searchInputRef.current),
        emptyState: filteredRows.length === 0,
      });
      return;
    }

    if (event.key === "Home" && filteredRows.length > 0) {
      event.preventDefault();
      moveSelection(findEdgeSelectableIndex("start"), true);
      return;
    }

    if (event.key === "End" && filteredRows.length > 0) {
      event.preventDefault();
      moveSelection(findEdgeSelectableIndex("end"), true);
      return;
    }

    if (!event.shiftKey && keyLower === "j" && filteredRows.length > 0) {
      event.preventDefault();
      moveSelection(findNextSelectableIndex(resolvedActiveIndex, 1), true);
      return;
    }

    if (!event.shiftKey && keyLower === "k" && filteredRows.length > 0) {
      event.preventDefault();
      moveSelection(findNextSelectableIndex(resolvedActiveIndex, -1), true);
      return;
    }

    if (event.shiftKey && keyLower === "e") {
      event.preventDefault();
      handleToggleExpandAll();
      return;
    }

    if (event.shiftKey && keyLower === "w") {
      event.preventDefault();
      toggleThreadHistoryMenuFullScreen();
      return;
    }

    if (
      !event.shiftKey &&
      resolvedActiveKey !== null &&
      (keyLower === "e" ||
        (event.key === " " && activeElement?.getAttribute("role") === "menuitem"))
    ) {
      event.preventDefault();
      toggleCardExpanded(resolvedActiveKey);
      return;
    }

    if (!event.shiftKey && keyLower === "m" && resolvedActiveIndex >= 0) {
      const activeEntry = filteredRows[resolvedActiveIndex];
      if (
        activeEntry &&
        canMarkShellUnread(activeEntry.row.shell, activeEntry.presentation.readState)
      ) {
        event.preventDefault();
        markShellUnread(activeEntry.key, activeEntry.row, activeEntry.presentation.readState);
      }
      return;
    }

    if (!event.shiftKey) {
      if (event.key === "1" || keyLower === "a") {
        event.preventDefault();
        applyFilterClear("hotkey");
        return;
      }
      if (event.key === "2" || keyLower === "d") {
        event.preventDefault();
        applyFilterToggle("done", "hotkey");
        return;
      }
      if (event.key === "3" || keyLower === "u") {
        event.preventDefault();
        applyFilterToggle("unread", "hotkey");
        return;
      }
      if (event.key === "4" || keyLower === "w") {
        event.preventDefault();
        applyFilterToggle("working", "hotkey");
        return;
      }
      if (event.key === "5" || keyLower === "s") {
        event.preventDefault();
        applyFilterToggle("snoozed", "hotkey");
      }
    }
  });

  const handleDocumentFocusIn = useEffectEvent((event: FocusEvent) => {
    const popup = popupRef.current;
    if (!popup || isCommandPaletteOpen() || isModelPickerOpen()) return;
    if (openActionMenuKey !== null || sortMenuOpen || renamingKey !== null) return;
    if (event.target instanceof Node && popup.contains(event.target)) return;
    if (
      event.target instanceof Element &&
      event.target.closest('[data-slot="menu-popup"]') !== null
    ) {
      return;
    }
    const escapedTo = describeElementForTelemetry(event.target);
    const target = popup.querySelector<HTMLElement>('[role="menuitem"][tabindex="0"]') ?? popup;
    target.focus({ preventScroll: true });
    recordInteractionTelemetry("web.historyDialog.focus", {
      reason: "escape-recapture",
      escapedElement: escapedTo,
      targetElement: describeElementForTelemetry(target),
      emptyState: filteredRows.length === 0,
    });
  });

  // Listen on `document` while the modal is open so shortcuts still work even if focus falls to
  // the popup container (empty filter state) or `document.body` (when an active control unmounts),
  // and recapture stray focus if a background thread composer attempts to take focus.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches document keydown and focus-trap guard while history dialog is open
  useEffect(() => {
    const popup = popupRef.current;
    if (!popup) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => handlePopupKeyDown(event);
    const onFocusIn = (event: FocusEvent) => handleDocumentFocusIn(event);
    // Capture phase ensures Arrow/Home/End keys run before Base UI's DialogPopup calls
    // `event.stopPropagation()` on composite keys, and also catches keys if focus falls to `body`.
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusin", onFocusIn, true);
    };
  }, [popupRef]);

  const isWindowFullscreen = useSyncExternalStore(
    subscribeToWindowFullscreen,
    readWindowFullscreen,
    () => false,
  );
  const showMacosTrafficLightsInset =
    menuState.fullScreen && isElectron && isMacPlatform(navigator.platform) && !isWindowFullscreen;
  const hasActiveFilterOrSearch =
    !isAllActive ||
    activeProjectKey !== null ||
    menuState.sortOrder !== "visited" ||
    searchQuery.trim().length > 0;
  const sortOrderLabel =
    menuState.sortOrder === "last_user_message"
      ? gt`My last message`
      : menuState.sortOrder === "created_at"
        ? gt`Created`
        : gt`Visited`;
  const proseWidthClass = menuState.fullScreen ? "max-w-[122ch]" : "max-w-[98ch]";

  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col",
        menuState.fullScreen && !isElectron && "pt-safe",
        menuState.fullScreen && "pb-safe",
      )}
    >
      {/* Header */}
      <div
        className={cn(
          "flex shrink-0 items-center justify-between gap-3 border-b border-border/60",
          menuState.fullScreen && isElectron
            ? cn(
                "drag-region min-h-[var(--workspace-topbar-height)] py-2 pr-5 wco:pr-(--workspace-native-controls-inset)",
                showMacosTrafficLightsInset ? "pl-(--history-header-inset-left)" : "pl-5",
              )
            : "px-5 py-3",
        )}
        style={
          showMacosTrafficLightsInset
            ? ({
                "--history-header-inset-left": "var(--desktop-window-controls-inset, 90px)",
              } as CSSProperties)
            : undefined
        }
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted/75 text-foreground/80"
          >
            <HistoryIcon className="size-3.5" />
          </span>
          <DialogPrimitive.Title className="truncate font-semibold text-foreground text-sm">
            <T>Recent threads</T>
          </DialogPrimitive.Title>
          {preparedRows.length > 0 ? (
            <span className="shrink-0 rounded-full bg-muted/70 px-2 py-0.5 text-2xs font-medium tabular-nums text-muted-foreground">
              {hasActiveFilterOrSearch
                ? `${filteredRows.length} / ${preparedRows.length}`
                : preparedRows.length}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
          {preparedRows.length > 0 ? (
            <Button
              aria-pressed={menuState.expandAll}
              onClick={handleToggleExpandAll}
              size="xs"
              type="button"
              variant={menuState.expandAll ? "secondary" : "ghost-muted"}
            >
              {menuState.expandAll ? (
                <FoldVerticalIcon aria-hidden="true" className="size-3.5" />
              ) : (
                <UnfoldVerticalIcon aria-hidden="true" className="size-3.5" />
              )}
              <span className="hidden sm:inline">
                {menuState.expandAll
                  ? gt({ context: "button to collapse all history previews" })`Compact`
                  : gt({ context: "button to expand all history previews" })`Expand all`}
              </span>
            </Button>
          ) : null}
          <Button
            aria-label={
              menuState.fullScreen
                ? gt({
                    context: "button to switch history dialog from full screen to windowed",
                  })`Windowed view`
                : gt({
                    context: "button to expand history dialog to full screen",
                  })`Full screen view`
            }
            onClick={toggleThreadHistoryMenuFullScreen}
            size="xs"
            type="button"
            variant={menuState.fullScreen ? "ghost-muted" : "secondary"}
          >
            {menuState.fullScreen ? (
              <Minimize2Icon aria-hidden="true" className="size-3.5" />
            ) : (
              <Maximize2Icon aria-hidden="true" className="size-3.5" />
            )}
            <span className="hidden sm:inline">
              {menuState.fullScreen
                ? gt({ context: "windowed dialog size toggle" })`Windowed`
                : gt({ context: "full screen dialog size toggle" })`Full screen`}
            </span>
          </Button>
          {shortcutLabel ? <Kbd className="hidden sm:inline-flex">{shortcutLabel}</Kbd> : null}
          <Button
            aria-label={gt({ context: "button, closes the dialog" })`Close`}
            onClick={closeThreadHistoryMenu}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      </div>

      {preparedRows.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-12 text-center">
          <HistoryIcon aria-hidden="true" className="size-6 text-muted-foreground/60" />
          <p className="text-muted-foreground text-sm">
            <T>No thread history yet</T>
          </p>
        </div>
      ) : (
        <>
          {/* Search + keyboard-triggerable filter strip */}
          <div className="shrink-0 border-b border-border/60 bg-muted/20 px-5 py-3">
            <div
              className={cn(
                "flex flex-col gap-2.5",
                menuState.fullScreen && "mx-auto w-full max-w-[90rem]",
              )}
            >
              <div className="relative flex items-center">
                <SearchIcon
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3 size-3.5 text-muted-foreground"
                />
                <input
                  ref={searchInputRef}
                  aria-label={gt({
                    context: "search input inside history dialog",
                  })`Filter recent threads by text`}
                  className="h-8.5 w-full rounded-lg border border-border/75 bg-background/85 pr-9 pl-8.5 text-xs text-foreground placeholder:text-muted-foreground/75 transition-colors outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset"
                  onChange={(event) => updateSearchQuery(event.target.value)}
                  placeholder={gt`Search titles, prompts, replies, projects, or branches…`}
                  type="text"
                  value={searchQuery}
                />
                {searchQuery.length > 0 ? (
                  <button
                    aria-label={gt({ context: "clear search input" })`Clear search`}
                    className="absolute right-2 inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    onClick={() => {
                      updateSearchQuery("");
                      searchInputRef.current?.focus();
                    }}
                    type="button"
                  >
                    <XIcon aria-hidden="true" className="size-3" />
                  </button>
                ) : (
                  <Kbd className="pointer-events-none absolute right-2.5">/</Kbd>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  aria-label={gt`Filter recent threads`}
                  className="flex flex-wrap items-center gap-1.5"
                  role="group"
                >
                  <button
                    aria-pressed={isAllActive}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-2xs font-medium leading-4 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                      isAllActive
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border/80 bg-background/70 text-foreground hover:bg-muted/70",
                    )}
                    onClick={() => applyFilterClear("click")}
                    type="button"
                  >
                    <span>{gt({ context: "thread history filter" })`All`}</span>
                    <span
                      className={cn(
                        "tabular-nums",
                        isAllActive ? "text-primary-foreground/80" : "text-muted-foreground",
                      )}
                    >
                      {counts.total}
                    </span>
                    <span
                      aria-hidden="true"
                      className={cn(
                        "hidden rounded px-1 text-3xs font-normal sm:inline",
                        isAllActive
                          ? "bg-primary-foreground/15 text-primary-foreground/85"
                          : "bg-muted text-muted-foreground/80",
                      )}
                    >
                      1
                    </span>
                  </button>

                  {WEB_HISTORY_FILTER_OPTIONS.map((option) => {
                    const active = selectedFilters.includes(option.key);
                    const count = counts[option.key];
                    return (
                      <button
                        key={option.key}
                        aria-checked={active}
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-2xs font-medium leading-4 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                          active
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border/80 bg-background/70 text-foreground hover:bg-muted/70",
                        )}
                        onClick={() => applyFilterToggle(option.key, "click")}
                        role="checkbox"
                        type="button"
                      >
                        <HistoryFilterChipIcon
                          filterKey={option.key}
                          active={active}
                          count={count}
                        />
                        <span>{messages(option.label)}</span>
                        <span
                          className={cn(
                            "tabular-nums",
                            active ? "text-primary-foreground/80" : "text-muted-foreground",
                          )}
                        >
                          {count}
                        </span>
                        <span
                          aria-hidden="true"
                          className={cn(
                            "hidden rounded px-1 text-3xs font-normal sm:inline",
                            active
                              ? "bg-primary-foreground/15 text-primary-foreground/85"
                              : "bg-muted text-muted-foreground/80",
                          )}
                        >
                          {option.hotkey}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-1.5">
                  <Menu open={sortMenuOpen} onOpenChange={setSortMenuOpen}>
                    <MenuTrigger
                      render={
                        <button
                          aria-label={gt`Sort recent threads`}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-2xs font-medium leading-4 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                            menuState.sortOrder !== "visited"
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-border/80 bg-background/70 text-foreground hover:bg-muted/70",
                          )}
                          type="button"
                        />
                      }
                    >
                      <ArrowDownWideNarrowIcon aria-hidden="true" className="size-3 shrink-0" />
                      <span>{sortOrderLabel}</span>
                      <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
                    </MenuTrigger>
                    <MenuPopup align="end" width="content">
                      <MenuGroup>
                        <MenuGroupLabel>{gt`Sort recent threads`}</MenuGroupLabel>
                        <MenuRadioGroup
                          value={menuState.sortOrder}
                          onValueChange={(value) => {
                            if (
                              value === "visited" ||
                              value === "last_user_message" ||
                              value === "created_at"
                            ) {
                              setThreadHistoryMenuSortOrder(value as ThreadHistorySortOrder);
                            }
                          }}
                        >
                          <MenuRadioItem closeOnClick value="visited">
                            <span className="flex flex-col">
                              <span>{gt`Recently visited`}</span>
                              <MenuItemDetail>{gt`Most recently opened first`}</MenuItemDetail>
                            </span>
                          </MenuRadioItem>
                          <MenuRadioItem closeOnClick value="last_user_message">
                            <span className="flex flex-col">
                              <span>{gt`My last message`}</span>
                              <MenuItemDetail>
                                {gt`Most recent message you sent first`}
                              </MenuItemDetail>
                            </span>
                          </MenuRadioItem>
                          <MenuRadioItem closeOnClick value="created_at">
                            <span className="flex flex-col">
                              <span>{gt`Created`}</span>
                              <MenuItemDetail>{gt`Newest threads first`}</MenuItemDetail>
                            </span>
                          </MenuRadioItem>
                        </MenuRadioGroup>
                      </MenuGroup>
                    </MenuPopup>
                  </Menu>
                  {hasActiveFilterOrSearch ? (
                    <button
                      className="cursor-pointer rounded-md px-2 py-0.5 text-2xs font-medium text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      onClick={resetAllFilters}
                      type="button"
                    >
                      {gt({ context: "reset history filters and search" })`Reset`}
                    </button>
                  ) : null}
                </div>
              </div>

              {projectFilterOptions.length > 1 || activeProjectKey !== null ? (
                <div
                  aria-label={gt`Filter recent threads by project`}
                  className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
                  role="group"
                >
                  <button
                    aria-pressed={activeProjectKey === null}
                    className={cn(
                      "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-2xs font-medium leading-4 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                      activeProjectKey === null
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border/70 bg-background/60 text-foreground hover:bg-muted/70",
                    )}
                    onClick={clearThreadHistoryMenuProject}
                    type="button"
                  >
                    <span>{gt({
                      context: "project filter option showing all projects",
                    })`All projects`}</span>
                  </button>
                  {projectFilterOptions.map(({ key: projectKey, project, count }) => {
                    const active = activeProjectKey === projectKey;
                    return (
                      <button
                        key={projectKey}
                        aria-pressed={active}
                        className={cn(
                          "inline-flex max-w-44 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-2xs font-medium leading-4 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                          active
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border/70 bg-background/60 text-foreground hover:bg-muted/70",
                        )}
                        onClick={() => toggleThreadHistoryMenuProject(projectKey)}
                        type="button"
                      >
                        <ProjectFavicon project={project} className="size-3.5 shrink-0" />
                        <span className="truncate">{project.title}</span>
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
              ) : null}
            </div>
          </div>

          {/* Scrollable thread list */}
          {filteredRows.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 py-12 text-center">
              <span className="text-muted-foreground text-sm">
                {gt`No threads match these filters`}
              </span>
              <button
                className="inline-flex cursor-pointer items-center rounded-full border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                onClick={resetAllFilters}
                type="button"
              >
                {gt`Show all`}
              </button>
            </div>
          ) : (
            <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-3 sm:px-5">
              <div
                aria-label={gt`Recent threads`}
                className={cn(
                  "flex w-full flex-col gap-2",
                  menuState.fullScreen && "mx-auto max-w-[90rem]",
                )}
                role="menu"
              >
                {filteredRows.map(
                  ({
                    key,
                    row,
                    project,
                    context,
                    agents,
                    presentation,
                    activityTimeLabel,
                    visitedTimeLabel,
                    lastUserMessageTimeLabel,
                    createdTimeLabel,
                  }) => {
                    const isCurrent = row.isCurrent;
                    const isUnread = presentation.readState === "unread";
                    const isHighlighted = !isCurrent && key === resolvedActiveKey;
                    const isExpanded = expandedByKey[key] ?? menuState.expandAll;
                    const isRenaming = renamingKey === key;
                    const isActionMenuOpen = openActionMenuKey === key;
                    const shell = row.shell;
                    const isSettled = shell?.settledOverride === "settled";
                    const canMarkUnread = canMarkShellUnread(shell, presentation.readState);
                    const activeSubtaskCount = Math.max(
                      shell?.runningSubagentCount ?? 0,
                      shell?.pendingBackgroundTasks?.filter((task) => task.kind === "subagent")
                        .length ?? 0,
                    );
                    const hasRunningWork =
                      activeSubtaskCount > 0 ||
                      presentation.status?.kind === "working" ||
                      presentation.status?.kind === "waiting" ||
                      presentation.status?.kind === "preparing";
                    const canSnoozeRow =
                      shell !== undefined &&
                      !presentation.isSnoozed &&
                      !isSettled &&
                      canSnooze(shell, { now: nowIso });
                    const snoozePresets = canSnoozeRow
                      ? resolveSnoozePresets(
                          new Date(nowMs),
                          timestampFormat,
                          row.environmentId,
                          messages,
                        )
                      : [];
                    const canEditProject = project !== null && !project.isScratch;
                    const assistantOrStatusText =
                      presentation.latestAssistantText ?? presentation.fallbackStatusText;
                    const hasExpandableBody =
                      presentation.latestUserText !== null ||
                      assistantOrStatusText !== null ||
                      presentation.activeActivity !== null ||
                      row.title.length > 60;
                    const footerTimestampText = (() => {
                      if (isCurrent) return null;
                      if (
                        menuState.sortOrder === "last_user_message" &&
                        lastUserMessageTimeLabel !== null
                      ) {
                        return gt({
                          context: "relative time when the user last sent a message to a thread",
                        })`Sent ${{ time: lastUserMessageTimeLabel }}`;
                      }
                      if (menuState.sortOrder === "created_at" && createdTimeLabel !== null) {
                        return gt({
                          context: "relative time when a thread was created",
                        })`Created ${{ time: createdTimeLabel }}`;
                      }
                      if (visitedTimeLabel !== null) {
                        return gt({
                          context: "relative time when the user last viewed a thread",
                        })`Visited ${{ time: visitedTimeLabel }}`;
                      }
                      return null;
                    })();
                    const topRightActionCount =
                      (canMarkUnread ? 1 : 0) +
                      (shell !== undefined || canEditProject ? 1 : 0) +
                      (hasExpandableBody ? 1 : 0);
                    const commitRename = () => {
                      const trimmed = renameDraft.trim();
                      setRenamingKey(null);
                      if (!trimmed || trimmed === row.title) return;
                      void renameThreadMutation({
                        environmentId: row.environmentId,
                        input: { threadId: row.threadId, title: trimmed },
                      });
                    };

                    const visibleAgents =
                      agents.length > MAX_VISIBLE_WEB_AGENT_TAGS
                        ? agents.slice(-MAX_VISIBLE_WEB_AGENT_TAGS)
                        : agents;
                    const hiddenAgentCount = Math.max(0, agents.length - visibleAgents.length);

                    return (
                      <div
                        key={key}
                        ref={(node) => {
                          if (node) {
                            cardNodeRefs.current.set(key, node);
                          } else {
                            cardNodeRefs.current.delete(key);
                          }
                        }}
                        className={cn(
                          "group/history-item relative rounded-xl border transition-colors",
                          isCurrent
                            ? "border-foreground/15 bg-muted/65 dark:border-foreground/15 dark:bg-muted/35"
                            : isHighlighted
                              ? "border-primary/55 bg-primary/12 shadow-xs dark:border-primary/65 dark:bg-primary/24"
                              : "border-border/70 bg-background/60 hover:border-border hover:bg-foreground/5 dark:border-foreground/12 dark:bg-foreground/4 dark:hover:border-foreground/20 dark:hover:bg-foreground/8",
                        )}
                        data-current={isCurrent ? "" : undefined}
                        data-expanded={isExpanded ? "" : undefined}
                        data-highlighted={isHighlighted ? "" : undefined}
                        onContextMenu={(event) => {
                          if (!shell && !canEditProject) return;
                          event.preventDefault();
                          setOpenActionMenuKey(key);
                        }}
                      >
                        {isCurrent ? (
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute top-2.5 bottom-2.5 left-0 w-0.5 rounded-r-full bg-muted-foreground/45"
                          />
                        ) : isHighlighted ? (
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute top-2.5 bottom-2.5 left-0 w-0.5 rounded-r-full bg-primary"
                          />
                        ) : null}

                        <button
                          ref={(node) => {
                            if (node) {
                              itemRefs.current.set(key, node);
                            } else {
                              itemRefs.current.delete(key);
                            }
                          }}
                          aria-disabled={isCurrent || undefined}
                          className={cn(
                            "flex w-full flex-col gap-2 rounded-xl px-4 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                            isCurrent ? "cursor-default" : "cursor-pointer",
                            topRightActionCount >= 3
                              ? "pr-24"
                              : topRightActionCount === 2
                                ? "pr-18"
                                : topRightActionCount === 1
                                  ? "pr-11"
                                  : "pr-4",
                          )}
                          disabled={isCurrent}
                          onClick={() => {
                            if (isRenaming || isCurrent) return;
                            openThread(row);
                          }}
                          onFocus={() => {
                            if (!isCurrent) setActiveKey(key);
                          }}
                          role="menuitem"
                          tabIndex={isHighlighted ? 0 : -1}
                          type="button"
                        >
                          {/* Row 1: Identity, Status & Activity Timestamp */}
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              {project ? (
                                <ProjectFavicon project={project} className="size-4 shrink-0" />
                              ) : (
                                <MessageSquareIcon
                                  aria-hidden="true"
                                  className="size-4 shrink-0 text-muted-foreground"
                                />
                              )}
                              {project ? (
                                <span className="max-w-36 shrink-0 truncate text-xs font-medium text-muted-foreground group-data-highlighted/history-item:text-foreground/80">
                                  {project.title}
                                </span>
                              ) : null}
                              {isUnread ? (
                                <span
                                  aria-hidden="true"
                                  className="size-2 shrink-0 rounded-full bg-primary"
                                />
                              ) : null}
                              {isRenaming ? (
                                <input
                                  autoFocus
                                  aria-label={gt`Rename thread`}
                                  className="min-w-0 flex-1 rounded border border-ring bg-background px-2 py-0.5 text-sm font-medium text-foreground outline-none"
                                  onBlur={commitRename}
                                  onChange={(event) => setRenameDraft(event.target.value)}
                                  onClick={(event) => event.stopPropagation()}
                                  onKeyDown={(event) => {
                                    event.stopPropagation();
                                    if (event.key === "Enter") {
                                      event.preventDefault();
                                      commitRename();
                                    } else if (event.key === "Escape") {
                                      event.preventDefault();
                                      setRenamingKey(null);
                                    }
                                  }}
                                  value={renameDraft}
                                />
                              ) : (
                                <span
                                  className={cn(
                                    "min-w-0 text-sm leading-snug",
                                    isCurrent ? "text-foreground/75" : "text-foreground",
                                    isUnread ? "font-semibold" : "font-medium",
                                    isExpanded ? "break-words" : "truncate",
                                  )}
                                >
                                  {row.title}
                                </span>
                              )}
                            </div>

                            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                              {isCurrent ? (
                                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-foreground/12 px-2 py-0.5 text-2xs font-semibold leading-none text-foreground/85">
                                  <span
                                    aria-hidden="true"
                                    className="size-1.5 shrink-0 rounded-full bg-foreground/65"
                                  />
                                  <span>{gt({
                                    context: "the thread you are on now",
                                  })`Current`}</span>
                                </span>
                              ) : null}
                              {presentation.status ? (
                                <HistoryStatusBadge
                                  environmentId={row.environmentId}
                                  status={presentation.status}
                                  isUnread={isUnread}
                                />
                              ) : null}
                              {presentation.readState === "unread" ? (
                                <span className="inline-flex shrink-0 items-center rounded-full bg-primary/16 px-2 py-0.5 text-2xs font-semibold leading-none text-primary dark:bg-primary/28">
                                  {gt({ context: "thread history read status" })`Unread`}
                                </span>
                              ) : !isCurrent && presentation.readState === "read" ? (
                                <span className="inline-flex shrink-0 items-center rounded-full bg-muted/70 px-2 py-0.5 text-2xs leading-none text-muted-foreground group-data-highlighted/history-item:bg-foreground/10 group-data-highlighted/history-item:text-foreground/85">
                                  {gt({ context: "thread history read status" })`Read`}
                                </span>
                              ) : null}
                              {presentation.isSnoozed ? (
                                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/70 px-2 py-0.5 text-2xs leading-none text-muted-foreground group-data-highlighted/history-item:bg-foreground/10 group-data-highlighted/history-item:text-foreground/85">
                                  <AlarmClockIcon aria-hidden="true" className="size-3 shrink-0" />
                                  <span>{gt({ context: "thread state" })`Snoozed`}</span>
                                </span>
                              ) : null}
                              {activityTimeLabel ? (
                                <span className="shrink-0 pl-1 text-2xs tabular-nums text-muted-foreground group-data-highlighted/history-item:text-foreground/85">
                                  {activityTimeLabel}
                                </span>
                              ) : null}
                            </div>
                          </div>

                          {/* Row 2: Rich desktop preview — what you sent, what's running, latest reply */}
                          {presentation.latestUserText !== null ||
                          presentation.activeActivity !== null ||
                          assistantOrStatusText !== null ? (
                            <div className={cn("flex flex-col gap-1.5 pl-6", proseWidthClass)}>
                              {presentation.latestUserText !== null ? (
                                <p
                                  className={cn(
                                    "text-xs leading-relaxed text-muted-foreground group-data-highlighted/history-item:text-foreground/85",
                                    isCurrent && "text-muted-foreground/80",
                                    isExpanded ? "break-words whitespace-pre-wrap" : "line-clamp-2",
                                  )}
                                >
                                  <span
                                    className={cn(
                                      "font-medium",
                                      isCurrent ? "text-foreground/70" : "text-foreground/85",
                                    )}
                                  >
                                    {gt({
                                      context: "prefix before user's latest prompt in history",
                                    })`You:`}
                                  </span>{" "}
                                  {presentation.latestUserText}
                                </p>
                              ) : null}

                              {presentation.activeActivity !== null ? (
                                <div className="inline-flex max-w-full items-center gap-1.5 self-start rounded-md border border-info-foreground/20 bg-info-foreground/8 px-2 py-1 text-2xs text-info-foreground dark:bg-info-foreground/14">
                                  <CircleDashedIcon
                                    aria-hidden="true"
                                    className="size-3 shrink-0 animate-spin"
                                  />
                                  <span className="shrink-0 font-medium">
                                    {gt({
                                      context:
                                        "prefix before the currently running step in thread history",
                                    })`Now:`}
                                  </span>
                                  <span
                                    className={cn(
                                      "min-w-0 font-mono",
                                      isExpanded ? "break-words" : "truncate",
                                    )}
                                  >
                                    {presentation.activeActivity}
                                  </span>
                                </div>
                              ) : null}

                              {assistantOrStatusText !== null ? (
                                <p
                                  className={cn(
                                    "text-xs leading-relaxed",
                                    isCurrent
                                      ? "text-muted-foreground/80"
                                      : isUnread
                                        ? "text-foreground/90"
                                        : "text-muted-foreground group-data-highlighted/history-item:text-foreground/90",
                                    isExpanded ? "break-words whitespace-pre-wrap" : "line-clamp-3",
                                  )}
                                >
                                  {assistantOrStatusText}
                                </p>
                              ) : null}
                            </div>
                          ) : null}

                          {/* Row 3: Aligned lower-left Agent tags, Project/Env, Branch & lower-right Sort/Visited time */}
                          {visibleAgents.length > 0 ||
                          context ||
                          presentation.branch ||
                          footerTimestampText !== null ? (
                            <div className="flex min-w-0 flex-wrap items-end justify-between gap-2 pl-6 text-2xs text-muted-foreground/85 group-data-highlighted/history-item:text-foreground/80">
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                {visibleAgents.map((agent) => (
                                  <span
                                    key={agent.instanceId}
                                    className={cn(
                                      "inline-flex min-w-0 max-w-40 items-center gap-1 rounded bg-muted/65 px-1.5 py-0.5 text-3xs leading-tight",
                                      agent.isCurrent
                                        ? "font-medium text-foreground/85"
                                        : "text-muted-foreground",
                                    )}
                                    data-history-agent-tag={agent.instanceId}
                                  >
                                    {agent.driverKind !== null ? (
                                      <ProviderInstanceIcon
                                        driverKind={agent.driverKind}
                                        displayName={agent.displayName}
                                        accentColor={agent.accentColor}
                                        acpRegistryAgentId={agent.acpRegistryAgentId}
                                        acpRegistryIconUrl={agent.acpRegistryIconUrl}
                                        showBadge={false}
                                        iconClassName="size-3"
                                      />
                                    ) : (
                                      <BotIcon aria-hidden="true" className="size-3 shrink-0" />
                                    )}
                                    {agent.accentColor ? (
                                      <span
                                        aria-hidden="true"
                                        className="size-1.5 shrink-0 rounded-full"
                                        style={{ backgroundColor: agent.accentColor }}
                                      />
                                    ) : null}
                                    <span className="truncate">{agent.displayName}</span>
                                  </span>
                                ))}
                                {hiddenAgentCount > 0 ? (
                                  <span className="inline-flex shrink-0 items-center rounded bg-muted/65 px-1.5 py-0.5 text-3xs tabular-nums text-muted-foreground">
                                    +{hiddenAgentCount}
                                  </span>
                                ) : null}
                                {context ? (
                                  <span className="min-w-0 truncate">{context}</span>
                                ) : null}
                                {presentation.branch ? (
                                  <span className="inline-flex min-w-0 max-w-52 items-center gap-1 rounded bg-muted/65 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
                                    <GitBranchIcon
                                      aria-hidden="true"
                                      className="size-2.5 shrink-0"
                                    />
                                    <span className="truncate">{presentation.branch}</span>
                                  </span>
                                ) : null}
                              </div>
                              {footerTimestampText !== null ? (
                                <span className="inline-flex shrink-0 items-center gap-1 tabular-nums">
                                  <ClockIcon
                                    aria-hidden="true"
                                    className="size-2.5 shrink-0 opacity-75"
                                  />
                                  <span>{footerTimestampText}</span>
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                        </button>

                        <div className="absolute top-2.5 right-2.5 flex items-center gap-1">
                          {canMarkUnread ? (
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <button
                                    aria-label={gt({
                                      context: "verb, thread action",
                                    })`Mark unread`}
                                    className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground/80 transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      markShellUnread(key, row, presentation.readState);
                                    }}
                                    type="button"
                                  />
                                }
                              >
                                <MailIcon aria-hidden="true" className="size-3.5" />
                              </TooltipTrigger>
                              <TooltipPopup side="bottom">
                                {gt({ context: "verb, thread action" })`Mark unread`}
                              </TooltipPopup>
                            </Tooltip>
                          ) : null}
                          {shell !== undefined || canEditProject ? (
                            <Menu
                              open={isActionMenuOpen}
                              onOpenChange={(nextOpen) =>
                                setOpenActionMenuKey(nextOpen ? key : null)
                              }
                            >
                              <MenuTrigger
                                render={
                                  <button
                                    aria-label={gt`Thread actions`}
                                    className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground/80 transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                                    onClick={(event) => event.stopPropagation()}
                                    type="button"
                                  />
                                }
                              >
                                <EllipsisIcon aria-hidden="true" className="size-3.5" />
                              </MenuTrigger>
                              <MenuPopup align="end" side="bottom">
                                {shell !== undefined ? (
                                  <>
                                    <MenuItem
                                      onClick={() => {
                                        setRenameDraft(row.title);
                                        setRenamingKey(key);
                                      }}
                                    >
                                      <SquarePenIcon aria-hidden="true" className="size-3.5" />
                                      <span>{gt({ context: "verb, thread action" })`Rename`}</span>
                                    </MenuItem>
                                    {canMarkShellUnread(shell, presentation.readState) ? (
                                      <MenuItem
                                        onClick={() => {
                                          markShellUnread(key, row, presentation.readState);
                                        }}
                                      >
                                        <MailIcon aria-hidden="true" className="size-3.5" />
                                        <span>
                                          {gt({ context: "verb, thread action" })`Mark unread`}
                                        </span>
                                      </MenuItem>
                                    ) : null}
                                    {presentation.isSnoozed ? (
                                      <MenuItem
                                        onClick={() => {
                                          void unsnoozeThreadMutation({
                                            environmentId: row.environmentId,
                                            input: { threadId: row.threadId, reason: "user" },
                                          });
                                        }}
                                      >
                                        <AlarmClockOffIcon
                                          aria-hidden="true"
                                          className="size-3.5"
                                        />
                                        <span>
                                          {gt({ context: "verb, wake a snoozed thread" })`Wake`}
                                        </span>
                                      </MenuItem>
                                    ) : (
                                      <>
                                        {isSettled ? (
                                          <MenuItem
                                            onClick={() => {
                                              void unsettleThreadMutation({
                                                environmentId: row.environmentId,
                                                input: { threadId: row.threadId, reason: "user" },
                                              });
                                            }}
                                          >
                                            <Undo2Icon aria-hidden="true" className="size-3.5" />
                                            <span>
                                              {gt({
                                                context: "verb, return a settled thread to active",
                                              })`Un-settle`}
                                            </span>
                                          </MenuItem>
                                        ) : (
                                          <MenuItem
                                            onClick={() => {
                                              void settleThreadMutation({
                                                environmentId: row.environmentId,
                                                input: { threadId: row.threadId },
                                              });
                                            }}
                                          >
                                            <CircleCheckIcon
                                              aria-hidden="true"
                                              className="size-3.5"
                                            />
                                            <span>
                                              {gt({ context: "verb, thread action" })`Settle`}
                                            </span>
                                          </MenuItem>
                                        )}
                                        {canSnoozeRow ? (
                                          <MenuSub>
                                            <MenuSubTrigger>
                                              <ClockIcon aria-hidden="true" className="size-3.5" />
                                              <span>
                                                {gt({ context: "verb, thread action" })`Snooze`}
                                              </span>
                                            </MenuSubTrigger>
                                            <MenuSubPopup>
                                              {snoozePresets.map((preset) => (
                                                <MenuItem
                                                  key={preset.id}
                                                  onClick={() => {
                                                    const picked = pickSnoozePreset(
                                                      snoozePresets,
                                                      preset.id,
                                                      timestampFormat,
                                                      row.environmentId,
                                                      messages,
                                                    );
                                                    if (!picked) return;
                                                    void snoozeThreadMutation({
                                                      environmentId: row.environmentId,
                                                      input: {
                                                        threadId: row.threadId,
                                                        snoozedUntil: picked.snoozedUntil,
                                                      },
                                                    });
                                                  }}
                                                >
                                                  <span>{preset.label}</span>
                                                  <MenuItemDetail>
                                                    {preset.whenLabel}
                                                  </MenuItemDetail>
                                                </MenuItem>
                                              ))}
                                              {snoozePresets.length > 0 ? <MenuSeparator /> : null}
                                              <MenuItem
                                                onClick={async () => {
                                                  const choice = await requestCustomSnooze();
                                                  if (!choice) return;
                                                  void snoozeThreadMutation({
                                                    environmentId: row.environmentId,
                                                    input: {
                                                      threadId: row.threadId,
                                                      snoozedUntil: choice.snoozedUntil,
                                                    },
                                                  });
                                                }}
                                              >
                                                <span>
                                                  {gt({ context: "custom snooze time" })`Custom…`}
                                                </span>
                                              </MenuItem>
                                            </MenuSubPopup>
                                          </MenuSub>
                                        ) : null}
                                      </>
                                    )}
                                    <MenuSeparator />
                                    <MenuItem
                                      disabled={!hasRunningWork}
                                      variant="destructive"
                                      onClick={() => {
                                        void stopSubtasksMutation({
                                          environmentId: row.environmentId,
                                          input: { threadId: row.threadId },
                                        });
                                      }}
                                    >
                                      <OctagonXIcon aria-hidden="true" className="size-3.5" />
                                      <span>
                                        {activeSubtaskCount > 0
                                          ? gt`Cancel all subtasks (${{ count: activeSubtaskCount }})`
                                          : gt`Cancel all subtasks`}
                                      </span>
                                    </MenuItem>
                                  </>
                                ) : null}
                                {canEditProject && project !== null ? (
                                  <>
                                    {shell !== undefined ? <MenuSeparator /> : null}
                                    <MenuItem
                                      onClick={() => {
                                        const projectKey = deriveLogicalProjectKeyFromSettings(
                                          project,
                                          projectGroupingSettings,
                                        );
                                        closeThreadHistoryMenu();
                                        void navigate({
                                          to: "/projects/$projectKey",
                                          params: { projectKey },
                                        });
                                      }}
                                    >
                                      <FolderCogIcon aria-hidden="true" className="size-3.5" />
                                      <span>{gt`Edit project…`}</span>
                                    </MenuItem>
                                  </>
                                ) : null}
                              </MenuPopup>
                            </Menu>
                          ) : null}

                          {hasExpandableBody ? (
                            <button
                              aria-expanded={isExpanded}
                              aria-label={
                                isExpanded
                                  ? gt({
                                      context: "collapse expanded thread history preview",
                                    })`Collapse preview`
                                  : gt({ context: "expand thread history preview" })`Expand preview`
                              }
                              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground/80 transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                              onClick={() => toggleCardExpanded(key)}
                              type="button"
                            >
                              {isExpanded ? (
                                <ChevronUpIcon aria-hidden="true" className="size-3.5" />
                              ) : (
                                <ChevronDownIcon aria-hidden="true" className="size-3.5" />
                              )}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    );
                  },
                )}
              </div>
            </div>
          )}

          {/* Keyboard shortcut legend footer */}
          <div className="hidden shrink-0 items-center justify-between gap-3 border-t border-border/60 bg-muted/30 px-5 py-2 text-2xs text-muted-foreground sm:flex">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <Kbd>↑↓</Kbd>
                <span>{gt({ context: "keyboard hint in history dialog" })`Navigate`}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <Kbd>↵</Kbd>
                <span>{gt({ context: "keyboard hint in history dialog" })`Open`}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <Kbd>/</Kbd>
                <span>{gt({ context: "keyboard hint in history dialog" })`Search`}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <Kbd>1–5</Kbd>
                <span>{gt({ context: "keyboard hint in history dialog" })`Filter`}</span>
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <Kbd>M</Kbd>
                <span>{gt({
                  context: "keyboard hint to mark selected thread unread",
                })`Unread`}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <Kbd>E</Kbd>
                <span>{gt({ context: "keyboard hint to expand selected card" })`Expand`}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <Kbd>⇧E</Kbd>
                <span>{gt({ context: "keyboard hint to expand all cards" })`All`}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <Kbd>⇧W</Kbd>
                <span>{gt({ context: "keyboard hint to toggle full screen dialog" })`Size`}</span>
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
