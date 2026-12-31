import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { planChatHeaderLayout } from "@t3tools/client-runtime/header-layout";
import {
  resolveProjectDisplayTitle,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { T, useGT, useMessages, Var } from "gt-react";
import { scratchProjectDefaultLabel } from "@t3tools/client-runtime/state/scratch-project-title";
import {
  ChevronDownIcon,
  CornerUpLeftIcon,
  HistoryIcon,
  LayersIcon,
  MoreHorizontalIcon,
  PanelBottomIcon,
  PanelRightIcon,
  Share2Icon,
  SquareMenuIcon,
} from "lucide-react";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { flushSync } from "react-dom";
import { isTrailingDoubleClick } from "../Sidebar.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "../ui/menu";
import { MiddleTruncate } from "../ui/middle-truncate";
import { toastManager } from "../ui/toast";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { readLocalApi } from "~/localApi";
import { useProjects } from "../../state/entities";
import { useProjectIconFallbacks } from "../../state/projects";
import { threadEnvironment } from "../../state/threads";
import { canShareWithGuestAtom } from "./guestShareAvailability";
import { shortcutLabelForCommand } from "../../keybindings";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useAtomValue } from "@effect/atom-react";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { useClientSettings } from "../../hooks/useSettings";
import {
  GuestShareIndicator,
  GuestShareOverflowMenuItems,
  useThreadGuestShare,
} from "./GuestShareControls";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ThreadShareHeaderButton } from "./ThreadShareControls";
import { openThreadShareDialog } from "./threadShareDialogState";
import { ThreadArtifactsHeaderButton } from "./ThreadArtifactsDialog";
import { openThreadArtifactsDialog } from "./threadArtifactsDialogState";
import { ThreadHistoryMenuButton } from "../sidebar/ThreadHistoryMenu";
import { setThreadHistoryMenuOpen } from "../sidebar/threadHistoryMenuStore";

export interface ChatHeaderPanelControls {
  readonly isCaptain?: boolean;
  readonly showThreadPanelControl?: boolean;
  readonly showTerminalControl?: boolean;
  readonly showRightPanelControl?: boolean;
  readonly terminalAvailable: boolean;
  readonly terminalOpen: boolean;
  readonly terminalShortcutLabel: string | null;
  readonly threadPanelOpen: boolean;
  readonly threadPanelShortcutLabel: string | null;
  readonly rightPanelAvailable: boolean;
  readonly rightPanelOpen: boolean;
  readonly rightPanelShortcutLabel: string | null;
  readonly onToggleTerminal: () => void;
  readonly onToggleThreadPanel: () => void;
  readonly onToggleRightPanel: () => void;
}

interface ChatHeaderProps {
  activeThreadEnvironmentId: EnvironmentId;
  activeThreadId: ThreadId;
  activeThreadTitle: string;
  activeThreadLinkOrigin?: string | null | undefined;
  isServerThread: boolean;
  activeProject: EnvironmentProject | null;
  /** Where the thread came from: its parent, the thread it was forked from or that launched it. */
  originTitle: string | null;
  /** How it came from there, for the link's tooltip and accessible name. */
  originDescription: string | null;
  onOpenOrigin: () => void;
  /** The origin thread, for its own menu. Omitted when the thread came from a workflow run. */
  originThreadEnvironmentId?: EnvironmentId | undefined;
  originThreadId?: ThreadId | undefined;
  rightPanelOpen: boolean;
  /** Panel layout controls folded into the narrow-width overflow menu. */
  panelControls?: ChatHeaderPanelControls | undefined;
  /** Notifies ChatView when narrow width collapses fixed panel controls into the overflow menu. */
  onCollapsePanelControlsChange?: ((collapsed: boolean) => void) | undefined;
  /** Omitted where the project is a plain label: a thread pop-out starts no threads. */
  onNewThreadInProject?: (() => void) | undefined;
  onOpenProjectSettings?: (() => void) | undefined;
  onFindInThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
}

function resolveRenameCommit(input: {
  readonly title: string;
  readonly originalTitle: string;
}): { action: "commit"; title: string } | { action: "reject-empty" } | { action: "noop" } {
  const trimmed = input.title.trim();
  if (trimmed.length === 0) return { action: "reject-empty" };
  if (trimmed === input.originalTitle) return { action: "noop" };
  return { action: "commit", title: trimmed };
}

export const ChatHeader = memo(function ChatHeader({
  activeThreadEnvironmentId,
  activeThreadId,
  activeThreadTitle,
  activeThreadLinkOrigin,
  isServerThread,
  activeProject,
  originTitle,
  originDescription,
  onOpenOrigin,
  originThreadEnvironmentId,
  originThreadId,
  rightPanelOpen,
  panelControls,
  onCollapsePanelControlsChange,
  onNewThreadInProject,
  onOpenProjectSettings,
  onFindInThread,
}: ChatHeaderProps) {
  const gt = useGT();
  const m = useMessages();
  const projects = useProjects();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const iconFallbacks = useProjectIconFallbacks(activeProject, projectGroupingSettings);
  const activeProjectName = activeProject
    ? (scratchProjectDefaultLabel(activeProject, m) ??
      resolveProjectDisplayTitle(activeProject, projects, projectGroupingSettings))
    : undefined;
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const interfaceFont = useClientSettings((settings) => settings.fontFamilySans);
  const breadcrumbContainerRef = useRef<HTMLDivElement>(null);
  const suppressMenuFinalFocusRef = useRef(false);
  const [headerInnerWidth, setHeaderInnerWidth] = useState(0);
  const [collapseParentTitle, setCollapseParentTitle] = useState(false);
  const activeThreadRef = scopeThreadRef(activeThreadEnvironmentId, activeThreadId);
  const activeGuestShare = useThreadGuestShare(isServerThread ? activeThreadRef : null);
  const canOperateThread = useEnvironmentScope(
    activeThreadEnvironmentId,
    AuthOrchestrationOperateScope,
  );
  const canShareWithGuest = useAtomValue(canShareWithGuestAtom(activeThreadEnvironmentId));
  const originThreadRef =
    originThreadEnvironmentId !== undefined && originThreadId !== undefined
      ? scopeThreadRef(originThreadEnvironmentId, originThreadId)
      : null;
  const canShareOriginWithGuest = useAtomValue(
    canShareWithGuestAtom(originThreadEnvironmentId ?? activeThreadEnvironmentId),
  );
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const historyShortcutLabel = shortcutLabelForCommand(keybindings, "navigation.history");
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const [renaming, setRenaming] = useState<{
    threadId: ThreadId;
    environmentId: EnvironmentId;
    title: string;
  } | null>(null);
  if (
    renaming !== null &&
    (renaming.threadId !== activeThreadId ||
      renaming.environmentId !== activeThreadEnvironmentId ||
      !canOperateThread)
  ) {
    setRenaming(null);
  }
  const renamingTitle =
    canOperateThread &&
    renaming?.threadId === activeThreadId &&
    renaming.environmentId === activeThreadEnvironmentId
      ? renaming.title
      : null;
  const isRenamingTitle = renamingTitle !== null;

  // Measure the border-box width of ChatHeader's root container (which already excludes the
  // parent <header>'s macOS traffic-light, sidebar, pop-out, and Windows .wco insets, and is
  // unaffected by this element's own right padding).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures ChatHeader's usable width via ResizeObserver to pick wide/compact/narrow responsive layout tiers
  useLayoutEffect(() => {
    const container = breadcrumbContainerRef.current;
    if (!container) return;
    const measure = () => {
      const next = Math.round(container.clientWidth);
      setHeaderInnerWidth((current) => (current === next ? current : next));
    };
    measure();
    return observeResize(container, measure);
  }, []);

  const layoutPlan = planChatHeaderLayout({
    innerWidth: headerInnerWidth,
    hasGuestShare: activeGuestShare !== null,
    inlineRightPanelOwnsTitleBar: rightPanelOpen,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notifies ChatView before paint when narrow layout absorbs the fixed panel layout toggles into the overflow menu
  useLayoutEffect(() => {
    onCollapsePanelControlsChange?.(layoutPlan.collapsePanelControls);
  }, [layoutPlan.collapsePanelControls, onCollapsePanelControlsChange]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the breadcrumb list DOM via ResizeObserver, a frame and font loads to collapse the parent title
  useEffect(() => {
    if (layoutPlan.projectPlacement !== "inline" || originTitle === null) return;
    const list = breadcrumbContainerRef.current?.querySelector("ol");
    if (!list) return;
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
      const width = Array.from(list.children).reduce(
        (total, item) => {
          const label = item.querySelector('[data-slot="workspace-breadcrumb-text"]');
          const ellipsis = item.querySelector("[data-parent-breadcrumb-ellipsis]");
          return (
            total +
            (item.firstElementChild?.getBoundingClientRect().width ?? 0) +
            (label && getComputedStyle(label).maxWidth === "none"
              ? label.scrollWidth - label.clientWidth
              : 0) -
            (ellipsis?.getBoundingClientRect().width ?? 0)
          );
        },
        gap * (list.children.length - 1),
      );
      setCollapseParentTitle(width > list.clientWidth);
    };
    measure();
    const frame = requestAnimationFrame(measure);
    document.fonts.addEventListener("loadingdone", measure);
    const stopObserving = observeResize(list, measure);
    return () => {
      cancelAnimationFrame(frame);
      document.fonts.removeEventListener("loadingdone", measure);
      stopObserving();
    };
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- title, font and rename changes resize the breadcrumb text without resizing the list, so it re-measures
    activeProjectName,
    activeThreadTitle,
    originTitle,
    interfaceFont,
    isRenamingTitle,
    layoutPlan.projectPlacement,
  ]);
  const renameCommittedRef = useRef(false);
  const titleButtonRef = useRef<HTMLButtonElement>(null);
  const startRename = () => {
    if (
      !isServerThread ||
      !readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)
    )
      return;
    renameCommittedRef.current = false;
    setRenaming({
      environmentId: activeThreadEnvironmentId,
      threadId: activeThreadId,
      title: activeThreadTitle,
    });
  };
  const closeRename = () => {
    flushSync(() => setRenaming(null));
    // Defer focusing the restored title trigger past the active Escape/Enter keydown dispatch so
    // Base UI tooltips mounted on the trigger do not open mid-bubble and swallow Escape.
    queueMicrotask(() => {
      titleButtonRef.current?.focus({ preventScroll: true });
    });
  };
  const commitRename = (title: string) => {
    setRenaming(null);
    if (!readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)) return;
    const resolution = resolveRenameCommit({
      title,
      originalTitle: renamingTitle ?? activeThreadTitle,
    });
    if (resolution.action === "reject-empty") {
      toastManager.add({ type: "warning", title: gt`Thread title cannot be empty` });
      return;
    }
    if (resolution.action === "noop") return;
    void updateThreadMetadata({
      environmentId: activeThreadEnvironmentId,
      input: { threadId: activeThreadId, title: resolution.title },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to rename thread`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        });
      }
    });
  };
  const { openMenu, closeMenu } = useThreadActionMenu({
    threadRef: isServerThread ? activeThreadRef : null,
    projectCwd: activeProjectCwd,
    onStartRename: startRename,
    onFind: onFindInThread,
    canShareWithGuest,
    shortcutLabel: (command) => shortcutLabelForCommand(keybindings, command),
  });
  const titleLongPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const titleLongPressStartRef = useRef<{ x: number; y: number } | null>(null);
  const titleLongPressOpenedRef = useRef(false);
  const cancelTitleLongPress = () => {
    if (titleLongPressTimerRef.current !== null) {
      clearTimeout(titleLongPressTimerRef.current);
      titleLongPressTimerRef.current = null;
    }
    titleLongPressStartRef.current = null;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears any pending title long-press timer on unmount
  useEffect(
    () => () => {
      if (titleLongPressTimerRef.current !== null) {
        clearTimeout(titleLongPressTimerRef.current);
        titleLongPressTimerRef.current = null;
      }
      titleLongPressStartRef.current = null;
    },
    [],
  );
  const handleTitlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    cancelTitleLongPress();
    titleLongPressOpenedRef.current = false;
    const button = event.currentTarget;
    titleLongPressStartRef.current = { x: event.clientX, y: event.clientY };
    titleLongPressTimerRef.current = setTimeout(() => {
      titleLongPressTimerRef.current = null;
      titleLongPressStartRef.current = null;
      titleLongPressOpenedRef.current = true;
      const rect = button.getBoundingClientRect();
      openMenu({ x: rect.left, y: rect.bottom + 4 });
    }, 400);
  };
  const handleTitlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const start = titleLongPressStartRef.current;
    if (!start) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) {
      cancelTitleLongPress();
    }
  };
  const { openMenu: openOriginMenu } = useThreadActionMenu({
    threadRef: originThreadRef,
    projectCwd: null,
    canShareWithGuest: canShareOriginWithGuest,
  });
  const handleOriginContextMenu = (event: ReactMouseEvent) => {
    // The header's own handler opens the current thread's menu.
    event.stopPropagation();
    if (originThreadRef === null) return;
    event.preventDefault();
    openOriginMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };
  const openMenuFromTitle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (titleLongPressOpenedRef.current) {
      titleLongPressOpenedRef.current = false;
      return;
    }
    if (isTrailingDoubleClick(event.detail)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    openMenu({ x: rect.left, y: rect.bottom + 4 }, contextMenuSourceOf(event));
  };
  const handleTitleDoubleClick = (event: ReactMouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if ((event.target as HTMLElement).closest("[data-thread-title-chevron]") !== null) return;
    closeMenu();
    startRename();
  };
  const handleHeaderContextMenu = (event: ReactMouseEvent) => {
    if (renamingTitle !== null) return;
    if (!isServerThread && onOpenProjectSettings === undefined) return;
    event.preventDefault();
    if (!isServerThread) {
      const api = readLocalApi();
      if (!api) return;
      void api.contextMenu
        .show(
          [{ id: "project-settings", label: gt`Project settings`, icon: "settings" }],
          { x: event.clientX, y: event.clientY },
          contextMenuSourceOf(event),
        )
        .then((action) => {
          if (action === "project-settings") onOpenProjectSettings?.();
        });
      return;
    }
    openMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };
  const handleRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      renameCommittedRef.current = true;
      commitRename(event.currentTarget.value);
      closeRename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      renameCommittedRef.current = true;
      closeRename();
    }
  };
  const projectLabel = activeProject ? (
    <>
      <ProjectFavicon
        project={activeProject}
        fallbackProjects={iconFallbacks}
        className="size-3.5"
      />
      <MiddleTruncate
        data-slot="workspace-breadcrumb-text"
        value={activeProjectName ?? ""}
        showTitle={false}
        variant="cap-aligned"
      />
    </>
  ) : null;
  const titleDirection = textDirection(activeThreadTitle);
  const titleTooltipLabel =
    layoutPlan.projectPlacement === "menu" && (activeProjectName || activeThreadLinkOrigin) ? (
      <div className="space-y-0.5">
        <div dir={titleDirection}>{activeThreadTitle}</div>
        <div className="text-2xs text-muted-foreground">
          {activeProjectName ? <bdi>{activeProjectName}</bdi> : null}
          {activeProjectName && activeThreadLinkOrigin ? " · " : null}
          {activeThreadLinkOrigin ? (
            <T>
              From <Var>{activeThreadLinkOrigin}</Var>
            </T>
          ) : null}
        </div>
      </div>
    ) : (
      <div dir={titleDirection}>{activeThreadTitle}</div>
    );

  const renameInput =
    renamingTitle !== null ? (
      <input
        autoFocus
        dir="auto"
        aria-label={gt`Thread title`}
        className="min-w-0 flex-1 rounded-sm bg-transparent text-sm font-medium text-foreground outline-none ring-1 ring-inset ring-ring/50 focus:ring-ring"
        defaultValue={renamingTitle}
        onBlur={(event) => {
          if (renameCommittedRef.current) return;
          // Leaving by a breadcrumb button abandons an unfinished title; every other blur saves it.
          if (
            event.relatedTarget instanceof HTMLElement &&
            event.relatedTarget.closest("[data-abandons-rename]")
          ) {
            setRenaming(null);
            return;
          }
          commitRename(event.currentTarget.value);
        }}
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={handleRenameKeyDown}
      />
    ) : null;

  const titleTextElement = layoutPlan.allowTwoLineTitle ? (
    <span
      data-slot="workspace-breadcrumb-text"
      className="line-clamp-2 min-w-0 break-words text-xs font-medium leading-tight text-foreground"
    >
      {activeThreadTitle}
    </span>
  ) : layoutPlan.projectPlacement === "subtitle" ? (
    <span data-slot="workspace-breadcrumb-text" className="block min-w-0 truncate leading-tight">
      {activeThreadTitle}
    </span>
  ) : (
    <WorkspaceBreadcrumbText>{activeThreadTitle}</WorkspaceBreadcrumbText>
  );

  const titleTrigger =
    renameInput !== null ? (
      renameInput
    ) : isServerThread ? (
      <SharedTooltipTrigger
        render={
          <button
            ref={titleButtonRef}
            type="button"
            aria-label={gt`Thread actions for ${{ title: activeThreadTitle }}`}
            aria-haspopup="menu"
            onPointerDown={handleTitlePointerDown}
            onPointerMove={handleTitlePointerMove}
            onPointerUp={cancelTitleLongPress}
            onPointerCancel={cancelTitleLongPress}
            onPointerLeave={cancelTitleLongPress}
            onClick={openMenuFromTitle}
            onDoubleClick={canOperateThread ? handleTitleDoubleClick : undefined}
            className={cn(
              "group/thread-title inline-flex min-w-0 max-w-full cursor-pointer items-center rounded-sm text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              layoutPlan.projectPlacement !== "inline" && "text-sm font-medium text-foreground",
            )}
          />
        }
        label={titleTooltipLabel}
      >
        <h2 className="min-w-0" dir={titleDirection}>
          {titleTextElement}
        </h2>
        <ChevronDownIcon
          aria-hidden
          data-thread-title-chevron
          className="ml-0 size-3.5 w-0 shrink-0 overflow-hidden text-muted-foreground opacity-0 transition-[width,margin,opacity] group-hover/thread-title:ml-1 group-hover/thread-title:w-3.5 group-hover/thread-title:opacity-100 group-focus-visible/thread-title:ml-1 group-focus-visible/thread-title:w-3.5 group-focus-visible/thread-title:opacity-100"
        />
      </SharedTooltipTrigger>
    ) : (
      <SharedTooltipTrigger
        render={
          <h2
            aria-label={activeThreadTitle}
            className={cn(
              "min-w-0 flex-1",
              layoutPlan.projectPlacement !== "inline" && "text-sm font-medium text-foreground",
            )}
            dir={titleDirection}
          />
        }
        label={titleTooltipLabel}
      >
        {titleTextElement}
      </SharedTooltipTrigger>
    );

  const showCollapsedPanelControls =
    layoutPlan.collapsePanelControls && panelControls !== undefined;
  const hasNarrowMenuContext =
    layoutPlan.projectPlacement === "menu" &&
    (Boolean(activeProjectName) || originTitle !== null || Boolean(activeThreadLinkOrigin));
  // Avoid wrapping a lone History button in `More actions` for draft threads at compact widths.
  const showOverflowMenu =
    layoutPlan.collapseThreadTools &&
    (isServerThread || showCollapsedPanelControls || hasNarrowMenuContext);
  const hasActiveCollapsedControl =
    (isServerThread && activeGuestShare !== null) ||
    (showCollapsedPanelControls &&
      ((panelControls.showThreadPanelControl !== false && panelControls.threadPanelOpen) ||
        (panelControls.showTerminalControl !== false && panelControls.terminalOpen) ||
        (panelControls.showRightPanelControl !== false && panelControls.rightPanelOpen)));

  const rightControlsPaddingClass = layoutPlan.collapsePanelControls
    ? "pr-0"
    : rightPanelOpen
      ? "pr-(--workspace-titlebar-thread-panel-inset)"
      : "pr-(--workspace-titlebar-panel-controls-inset)";

  return (
    <div
      ref={breadcrumbContainerRef}
      data-chat-header-tier={layoutPlan.tier}
      className={cn("flex min-w-0 flex-1 items-center gap-2 sm:gap-3", rightControlsPaddingClass)}
      onContextMenu={handleHeaderContextMenu}
    >
      {layoutPlan.projectPlacement === "inline" ? (
        <WorkspaceBreadcrumb
          ariaLabel={gt`Thread breadcrumb`}
          className="flex-1 overflow-clip [overflow-clip-margin:2px]"
        >
          {activeProject ? (
            <>
              <WorkspaceBreadcrumbItem className="max-w-[35%] shrink">
                {onNewThreadInProject === undefined ? (
                  <SharedTooltipTrigger
                    render={
                      <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-muted-foreground" />
                    }
                    label={activeProjectName}
                  >
                    {projectLabel}
                  </SharedTooltipTrigger>
                ) : (
                  <SharedTooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={gt`New thread in ${{ project: activeProjectName }}`}
                        onClick={onNewThreadInProject}
                        className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        data-abandons-rename
                      />
                    }
                    label={
                      <>
                        <T>
                          New thread in <Var>{activeProjectName}</Var>
                        </T>
                      </>
                    }
                  >
                    {projectLabel}
                  </SharedTooltipTrigger>
                )}
              </WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator>
                <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbSeparator>
            </>
          ) : null}
          {originTitle !== null ? (
            <>
              <WorkspaceBreadcrumbItem>
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={originDescription ?? originTitle}
                      onClick={onOpenOrigin}
                      onContextMenu={handleOriginContextMenu}
                      className="inline-flex min-w-0 max-w-full cursor-pointer items-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      data-abandons-rename
                    />
                  }
                  label={originDescription ?? originTitle}
                >
                  <WorkspaceBreadcrumbText
                    aria-hidden
                    dir={textDirection(originTitle)}
                    className={collapseParentTitle ? "w-0" : undefined}
                  >
                    {originTitle}
                  </WorkspaceBreadcrumbText>
                  {collapseParentTitle ? (
                    <span aria-hidden data-parent-breadcrumb-ellipsis>
                      ...
                    </span>
                  ) : null}
                </SharedTooltipTrigger>
              </WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator>
                <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbSeparator>
            </>
          ) : null}
          <WorkspaceBreadcrumbItem current className="min-w-0 flex-1">
            {titleTrigger}
            {renamingTitle === null && activeThreadLinkOrigin ? (
              <SharedTooltipTrigger
                render={<Badge variant="info" size="sm" />}
                label={
                  <>
                    <T>
                      Started by an agent on <Var>{activeThreadLinkOrigin}</Var> through a linked
                      environment.
                    </T>
                  </>
                }
              >
                <T>
                  From <Var>{activeThreadLinkOrigin}</Var>
                </T>
              </SharedTooltipTrigger>
            ) : null}
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
      ) : layoutPlan.projectPlacement === "subtitle" ? (
        <div
          aria-label={gt`Thread breadcrumb`}
          className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 overflow-clip [overflow-clip-margin:2px]"
        >
          <div className="flex min-w-0 items-center">{titleTrigger}</div>
          {activeProject || originTitle !== null || activeThreadLinkOrigin ? (
            <div className="flex min-w-0 items-center gap-1.5 text-2xs leading-tight text-muted-foreground">
              {activeProject ? (
                onNewThreadInProject === undefined ? (
                  <SharedTooltipTrigger
                    render={
                      <span className="inline-flex min-w-0 max-w-[55%] items-center gap-1 text-muted-foreground" />
                    }
                    label={activeProjectName}
                  >
                    <ProjectFavicon
                      project={activeProject}
                      fallbackProjects={iconFallbacks}
                      className="size-3"
                    />
                    <MiddleTruncate
                      value={activeProjectName ?? ""}
                      showTitle={false}
                      variant="cap-aligned"
                    />
                  </SharedTooltipTrigger>
                ) : (
                  <SharedTooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={gt`New thread in ${{ project: activeProjectName }}`}
                        onClick={onNewThreadInProject}
                        className="inline-flex min-w-0 max-w-[55%] cursor-pointer items-center gap-1 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        data-abandons-rename
                      />
                    }
                    label={
                      <>
                        <T>
                          New thread in <Var>{activeProjectName}</Var>
                        </T>
                      </>
                    }
                  >
                    <ProjectFavicon
                      project={activeProject}
                      fallbackProjects={iconFallbacks}
                      className="size-3"
                    />
                    <MiddleTruncate
                      value={activeProjectName ?? ""}
                      showTitle={false}
                      variant="cap-aligned"
                    />
                  </SharedTooltipTrigger>
                )
              ) : null}
              {activeProject && originTitle !== null ? (
                <span aria-hidden="true" className="shrink-0 text-icon-muted">
                  /
                </span>
              ) : null}
              {originTitle !== null ? (
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={originDescription ?? originTitle}
                      onClick={onOpenOrigin}
                      onContextMenu={handleOriginContextMenu}
                      className="min-w-0 max-w-[40%] cursor-pointer truncate rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      data-abandons-rename
                    />
                  }
                  label={originDescription ?? originTitle}
                >
                  <span dir={textDirection(originTitle)}>{originTitle}</span>
                </SharedTooltipTrigger>
              ) : null}
              {(activeProject || originTitle !== null) && activeThreadLinkOrigin ? (
                <span aria-hidden="true" className="shrink-0 text-icon-muted">
                  ·
                </span>
              ) : null}
              {activeThreadLinkOrigin ? (
                <span className="min-w-0 shrink-0 truncate">
                  <T>
                    From <Var>{activeThreadLinkOrigin}</Var>
                  </T>
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <div
          aria-label={gt`Thread breadcrumb`}
          className="flex min-w-0 flex-1 items-center gap-1.5 overflow-clip [overflow-clip-margin:2px]"
        >
          {activeProject ? (
            onNewThreadInProject === undefined ? (
              <SharedTooltipTrigger
                render={<span className="inline-flex shrink-0 items-center" />}
                label={activeProjectName}
              >
                <ProjectFavicon
                  project={activeProject}
                  fallbackProjects={iconFallbacks}
                  className="size-3.5"
                />
              </SharedTooltipTrigger>
            ) : (
              <SharedTooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt`New thread in ${{ project: activeProjectName }}`}
                    onClick={onNewThreadInProject}
                    className="inline-flex shrink-0 cursor-pointer items-center rounded-sm p-0.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    data-abandons-rename
                  />
                }
                label={
                  <>
                    <T>
                      New thread in <Var>{activeProjectName}</Var>
                    </T>
                  </>
                }
              >
                <ProjectFavicon
                  project={activeProject}
                  fallbackProjects={iconFallbacks}
                  className="size-3.5"
                />
              </SharedTooltipTrigger>
            )
          ) : null}
          <div className="flex min-w-0 flex-1 items-center">{titleTrigger}</div>
        </div>
      )}

      <ThreadHistoryMenuButton
        owner="chat-header"
        align="end"
        onBackdrop={false}
        showTrigger={!showOverflowMenu}
      />

      {showOverflowMenu ? (
        <Menu>
          <SharedTooltipTrigger
            side="bottom"
            label={gt`More actions`}
            render={
              <MenuTrigger
                render={
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={gt`More actions`}
                    className="relative shrink-0 [-webkit-app-region:no-drag]"
                    data-chat-header-overflow
                  />
                }
              />
            }
          >
            <MoreHorizontalIcon className="size-4" />
            {hasActiveCollapsedControl ? (
              <span
                aria-hidden
                data-chat-header-overflow-indicator
                className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-primary"
              />
            ) : null}
          </SharedTooltipTrigger>
          <MenuPopup
            align="end"
            finalFocus={() => {
              if (suppressMenuFinalFocusRef.current) {
                suppressMenuFinalFocusRef.current = false;
                return false;
              }
              return true;
            }}
          >
            {layoutPlan.projectPlacement === "menu" &&
            (activeProjectName || originTitle !== null || activeThreadLinkOrigin) ? (
              <>
                <MenuGroup>
                  {activeProjectName || activeThreadLinkOrigin ? (
                    <MenuGroupLabel>
                      <span className="flex min-w-0 items-center gap-1.5">
                        {activeProject ? (
                          <ProjectFavicon
                            project={activeProject}
                            fallbackProjects={iconFallbacks}
                            className="size-3.5 shrink-0"
                          />
                        ) : null}
                        <span className="truncate">
                          {activeProjectName ? <bdi>{activeProjectName}</bdi> : null}
                          {activeProjectName && activeThreadLinkOrigin ? " · " : null}
                          {activeThreadLinkOrigin ? (
                            <T>
                              From <Var>{activeThreadLinkOrigin}</Var>
                            </T>
                          ) : null}
                        </span>
                      </span>
                    </MenuGroupLabel>
                  ) : null}
                  {originTitle !== null ? (
                    <MenuItem onClick={onOpenOrigin}>
                      <CornerUpLeftIcon className="size-4" />
                      <MenuItemLabel dir={textDirection(originTitle)}>
                        {originDescription ?? originTitle}
                      </MenuItemLabel>
                    </MenuItem>
                  ) : null}
                </MenuGroup>
                <MenuSeparator />
              </>
            ) : null}
            <MenuItem
              onClick={() => {
                suppressMenuFinalFocusRef.current = true;
                setThreadHistoryMenuOpen(true, "chat-header");
              }}
            >
              <HistoryIcon className="size-4" />
              <MenuItemLabel>
                {gt({ context: "button that lists recently opened threads" })`History`}
              </MenuItemLabel>
              {historyShortcutLabel ? <MenuShortcut>{historyShortcutLabel}</MenuShortcut> : null}
            </MenuItem>
            {isServerThread ? (
              <MenuItem
                onClick={() => {
                  suppressMenuFinalFocusRef.current = true;
                  openThreadArtifactsDialog(activeThreadRef);
                }}
              >
                <LayersIcon className="size-4" />
                <MenuItemLabel>{gt`Artifacts & Media`}</MenuItemLabel>
              </MenuItem>
            ) : null}
            {isServerThread ? (
              <MenuItem
                onClick={() => {
                  suppressMenuFinalFocusRef.current = true;
                  openThreadShareDialog(activeThreadRef);
                }}
              >
                <Share2Icon className="size-4" />
                <MenuItemLabel>{gt`Share link`}</MenuItemLabel>
              </MenuItem>
            ) : null}
            {isServerThread ? <GuestShareOverflowMenuItems threadRef={activeThreadRef} /> : null}
            {showCollapsedPanelControls ? (
              <>
                <MenuSeparator />
                {panelControls.showThreadPanelControl !== false ? (
                  <MenuCheckboxItem
                    checked={panelControls.threadPanelOpen}
                    closeOnClick
                    indicatorPlacement="end"
                    onCheckedChange={() => {
                      if (!panelControls.threadPanelOpen) suppressMenuFinalFocusRef.current = true;
                      panelControls.onToggleThreadPanel();
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <SquareMenuIcon className="size-4 text-muted-foreground" />
                      <span className="truncate">
                        {panelControls.isCaptain ? gt`Captain threads` : gt`Thread details`}
                      </span>
                      {panelControls.threadPanelShortcutLabel ? (
                        <MenuShortcut>{panelControls.threadPanelShortcutLabel}</MenuShortcut>
                      ) : null}
                    </span>
                  </MenuCheckboxItem>
                ) : null}
                {panelControls.showTerminalControl !== false ? (
                  <MenuCheckboxItem
                    checked={panelControls.terminalOpen}
                    closeOnClick
                    disabled={!panelControls.terminalAvailable}
                    indicatorPlacement="end"
                    onCheckedChange={() => {
                      if (!panelControls.terminalOpen) suppressMenuFinalFocusRef.current = true;
                      panelControls.onToggleTerminal();
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <PanelBottomIcon className="size-4 text-muted-foreground" />
                      <span className="truncate">{gt`Terminal`}</span>
                      {panelControls.terminalShortcutLabel ? (
                        <MenuShortcut>{panelControls.terminalShortcutLabel}</MenuShortcut>
                      ) : null}
                    </span>
                  </MenuCheckboxItem>
                ) : null}
                {panelControls.showRightPanelControl !== false ? (
                  <MenuCheckboxItem
                    checked={panelControls.rightPanelOpen}
                    closeOnClick
                    disabled={!panelControls.rightPanelAvailable}
                    indicatorPlacement="end"
                    onCheckedChange={() => {
                      if (!panelControls.rightPanelOpen) suppressMenuFinalFocusRef.current = true;
                      panelControls.onToggleRightPanel();
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <PanelRightIcon className="size-4 text-muted-foreground" />
                      <span className="truncate">{gt`Right panel`}</span>
                      {panelControls.rightPanelShortcutLabel ? (
                        <MenuShortcut>{panelControls.rightPanelShortcutLabel}</MenuShortcut>
                      ) : null}
                    </span>
                  </MenuCheckboxItem>
                ) : null}
              </>
            ) : null}
          </MenuPopup>
        </Menu>
      ) : (
        <>
          {isServerThread ? <ThreadArtifactsHeaderButton threadRef={activeThreadRef} /> : null}
          {isServerThread ? <ThreadShareHeaderButton threadRef={activeThreadRef} /> : null}
          {isServerThread ? <GuestShareIndicator threadRef={activeThreadRef} /> : null}
        </>
      )}
    </div>
  );
});
