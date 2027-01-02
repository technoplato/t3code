import {
  type CaptainRequest,
  type CaptainStatus,
  canRemoveFromCaptain,
  captainCounts,
  composerQuestions,
  captainStatus,
  captainStatusText,
  deriveCaptainMessageSeparators,
  selectCaptainConversation,
} from "@t3tools/client-runtime/state/captain";
import { resolveMobileRequestDockPresentation } from "@t3tools/client-runtime/mobile-request-dock-layout";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import { cutOffRun } from "@t3tools/client-runtime/state/thread-history-merge";
import { hasPendingMergeBack } from "@t3tools/client-runtime/state/thread-workflows";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import {
  resolveThreadWorkingStartedAt,
  type ThreadStructure,
  threadRuntimeCanArchive,
} from "@t3tools/client-runtime/state/models";
import {
  threadCanChangeProject,
  threadHandoffClosesComposer,
} from "@t3tools/client-runtime/state/peerLinks";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  finishThreadMessageJump,
  pendingThreadMessageJump,
  subscribeThreadMessageJump,
  threadMessageJumpStep,
} from "@t3tools/client-runtime/thread-message-jump";
import { resolveProjectDisplayTitle } from "@t3tools/client-runtime/state/project-grouping";
import { scratchProjectDefaultLabel } from "@t3tools/client-runtime/state/scratch-project-title";
import {
  executeAtomQuery,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentProject,
  SYNCING_SHOW_DELAY_MS,
} from "@t3tools/client-runtime/state/shell";
import {
  backgroundWorkRefusedRunId,
  deriveProviderSubagentStatus,
  deriveRunlessWorkStartedAt,
  deriveThreadActivityRun,
  deriveThreadRuntime,
  deriveThreadStructureRuntime,
  formatModelSelectionEffort,
  isBackgroundWorkRefusal,
  threadRuntimeHasInterruptibleRun,
} from "@t3tools/client-runtime/state/thread-execution";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  threadErrorText,
} from "@t3tools/client-runtime/state/threads";
import { workspacePreparationRetryRunIds } from "@t3tools/client-runtime/state/turn-item-presentation";
import {
  buildThreadFeed,
  createThreadFeedCache,
  createWorkRowCopyCoordinator,
  type ThreadFeedCache,
  deriveThreadFeedPresentation,
  failedFeedRunIds,
  feedReplyIsInProgress,
  isContextCompactionActivityGroup,
  terminalAnswerIds,
  type ThreadFeedEntry,
  type ThreadFeedLatestRun,
  type WorkRowCopyCoordinator,
  threadFeedRunIsUnsettled,
} from "@t3tools/client-runtime/work-log/thread-feed";
import { resolveUserMessageGrouping } from "@t3tools/client-runtime/user-message";
import {
  collectTraversableThreadItems,
  createInitialThreadTraversalState,
  deriveThreadTraversalControls,
  extractTraversableThreadItemSummary,
  latestTraversableActivityMs,
  transitionThreadTraversalState,
  type ThreadTraversalItemAnchor,
  type ThreadTraversalItemSummary,
  type ThreadTraversalState,
} from "@t3tools/client-runtime/state/thread-traversal";
import { THREAD_SCROLL_SYNC_DEBOUNCE_MS } from "@t3tools/client-runtime/state/thread-scroll-position";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { isExcludedFromThreadHistoryShell } from "@t3tools/client-runtime/state/thread-navigation-history";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CLIENT_VIEW_MAX_ITEMS, type ClientViewItem } from "@t3tools/contracts/background";
import { MessageId, type RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadGuestMessage } from "@t3tools/contracts/guestShare";
import { isProviderNativeSubagentThread } from "@t3tools/contracts/orchestrationV2";
import { markdownWithCodexArtifactTemplateNames } from "@t3tools/shared/codexArtifactTemplatesMarkdown";
import { imageMimeType } from "@t3tools/shared/image";
import { formatModelSlugName } from "@t3tools/shared/model";
import { voiceMessageDuration } from "@t3tools/shared/speech";
import { videoMimeType } from "@t3tools/shared/video";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, part, plural } from "gt-i18n";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Platform } from "nitro-ui-core";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import {
  ListDataSource,
  List,
  type ListItem,
  type ListRenderers,
  Text,
  View,
  type ViewRef,
} from "nitro-ui-renderer";

import {
  recordNitroClientViewGesture,
  touchNitroClientView,
  viewNitroThread,
} from "../../connection/backgroundActivity.ts";
import { type MessageResolver, m as mNow, useLocale, useMessages } from "../../i18n/messages.ts";
import { useAppForeground, useIsFocused } from "../../lib/screenState.ts";
import { bindFocusedThreadView } from "../../navigation/focusedThreadView.ts";
import { activeTabRoutesAtom } from "../../navigation/rootNavigation.ts";
import { reviewPrompt } from "../appStore/reviewPrompt.ts";
import {
  SplitInspector,
  type SplitInspectorConfig,
  useCanUseInspectorSheet,
  useCanUseSplitInspector,
  useOptionalSplitView,
} from "../../navigation/splitView.ts";
import type { DetailRoutes } from "../../routes.ts";
import { useDeviceSupportEnabled, useThreadDevicePreviewCount } from "../../state/device.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { usePromptSuggestion } from "./usePromptSuggestion.ts";
import { useCanMoveThreads } from "../../state/peerLinks.ts";
import { useServerBrowserEnabled, useThreadServerBrowserTabCount } from "../../state/preview.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { preferencesAtom, readPreferences, savePreferences } from "../../state/preferences.ts";
import {
  readEnvironmentScope,
  serverEnvironment,
  useEnvironmentScope,
} from "../../state/server.ts";
import { shellEnvironment } from "../../state/shell.ts";
import { resumeThreadRun, stopThread, useThreadRunControls } from "../../state/threadRun.ts";
import { type PendingThreadMessage, threadPendingMessageAtom } from "../../state/threadOutbox.ts";
import {
  captainRequestThreadsAtom,
  childThreadApprovalsAtom,
  composerSettingsAtom,
  environmentProjects,
  environmentThreadDetails,
  environmentThreadShells,
  projectAtomOrNone,
  runningCaptainAtom,
  shownCaptainRequestAtom,
  threadEnvironment,
  threadSendsInFlightAtom,
  threadStateAtom,
  unconfirmedEnvironmentAtom,
  visitThread,
} from "../../state/threads.ts";
import {
  readMergedNitroThreadScrollPosition,
  recordNitroThreadScrollPosition,
} from "../../state/threadScrollPositions.ts";
import { useRecordNitroThreadVisit } from "../../state/threadNavigationHistory.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import { notifyClipboardWriteStart, subscribeClipboardWriteStart } from "../../platform/native.ts";
import { appearanceTypographyAtom } from "../../ui/fonts.ts";
import {
  KeyboardInset,
  type KeyboardInsetHandle,
  type KeyboardInsetScrollState,
  useKeyboardInsetHeight,
} from "../../ui/KeyboardInset.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { ReadAloudBar } from "../readAloud/ReadAloudBar.tsx";
import { ThreadAutoReadReplies } from "../readAloud/ThreadAutoReadReplies.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { ProjectThemeProvider } from "../../ui/ProjectThemeProvider.tsx";
import { type Theme, useTheme } from "../../ui/theme.ts";
import {
  confirm,
  copyText,
  isListScrolling,
  showAlert,
  waitForScrollIdle,
} from "../../ui/uikit.ts";
import { BrowserPreviewScreen, useOpenBrowserPreview } from "../browser/BrowserPreviewScreen.tsx";
import { LocalPreviewScreen } from "../browser/LocalPreviewScreen.tsx";
import { ThreadBrowserFloat } from "../browser/ThreadBrowserFloat.tsx";
import { DevicePreviewScreen } from "../devices/DevicePreviewScreen.tsx";
import { MessageMomentsProvider } from "../provenance/MessageMomentsChips.tsx";
import { ThreadFilesInspectorPane } from "../files/FilesScreen.tsx";
import { useThreadWorkspace } from "../files/threadWorkspace.ts";
import { useHardwareKeyboardCommand } from "../keyboard/hardwareKeyboardCommands.ts";
import { prewarmMarkdown } from "../markdown/Markdown.tsx";
import { PendingReviewComments } from "../review/PendingReviewComments.tsx";
import { ThreadReviewScreen } from "../review/ThreadReviewScreen.tsx";
import { settingsTargetsAtom } from "../settings/EnvironmentPicker.tsx";
import { ThreadTerminalScreen } from "../terminal/ThreadTerminalScreen.tsx";
import { useThreadTerminalMenu } from "../terminal/useThreadTerminalMenu.ts";
import { CaptainRequests } from "./CaptainRequests.tsx";
import { CaptainWorkerBar } from "./CaptainWorkerBar.tsx";
import { ChildThreadApprovals } from "./ChildThreadApprovals.tsx";
import { Composer, insertComposerCitation, useComposerQuoteLocked } from "./Composer.tsx";
import { GoldStandardStatusCard } from "./GoldStandardStatusCard.tsx";
import { useScreenSize, useThreadContentInsets, useTimelineEmbedWidth } from "./embedWidth.ts";
import { GitOverviewScreen } from "./git/GitOverviewScreen.tsx";
import { useThreadGitMenu } from "./git/useThreadGitMenu.ts";
import { useThreadTitleMenu } from "./useThreadTitleMenu.ts";
import { LinkedThreadScreen } from "./LinkedThreadScreen.tsx";
import { threadLinkStep } from "./messageLinks.ts";
import { ProviderSubagentBar } from "./ProviderSubagentBar.tsx";
import { PendingApprovalCard, ScreenBoundScrollContainer } from "./RequestCards.tsx";
import { DockedComposerBelowChromeContext, RequestDockTray } from "./RequestDockTray.tsx";
import {
  DOCK_FLOATING_INNER_LAYOUT,
  type DockedUserInputCollapseState,
  isDockedUserInputCollapsed,
} from "./requestDockStyles.ts";
import {
  ThreadAgentsScreen,
  ThreadInlineWorkflowCards,
  ThreadStatusPills,
  type ThreadStatusPillsTraversalProps,
  useHasVisibleThreadStatusPills,
  useThreadHasSubagents,
} from "./ThreadAgentsScreen.tsx";
import {
  ThreadInspectorPreviewContext,
  type ThreadInspectorPreviewTarget,
} from "./threadInspectorContext.ts";
import { BackgroundWorkLines } from "./ThreadBackgroundWorkScreen.tsx";
import { ThreadGuestShareBar, useThreadGuestShare } from "./ThreadGuestShareBar.tsx";
import { useCanShareWithGuest } from "./ThreadGuestShareScreen.tsx";
import { ThreadHandoffCard } from "./ThreadHandoffCard.tsx";
import {
  showThreadHostPressureNote,
  useThreadHostPressureNote,
} from "./ThreadHostPressureIcon.tsx";
import { PendingMergeBackRow } from "./ThreadHandoffRow.tsx";
import {
  ThreadLifecycleRow,
  type ThreadLifecycle,
  useThreadLifecycle,
} from "./ThreadLifecycleRow.tsx";
import { ThreadSideChatsRow } from "./ThreadSideChatsRow.tsx";
import { MissingWorkspaceCard } from "./ThreadWorkspaceSheet.tsx";
import { useCanMoveThreadWorkspace, useMissingWorkspace } from "./useThreadWorkspace.ts";
import {
  createRunFoldExpansionController,
  INITIAL_RUN_FOLD_EXPANSION_STATE,
  isRunFoldLoadFailed,
} from "./runFoldExpansion.ts";
import { moveThreadToCaptain } from "./threadCaptainActions.ts";
import { threadStreamHaptics } from "./threadStreamHaptics.ts";
import {
  automationRowId,
  isAutomationMessage,
  LoadEarlier,
  CaptainStatusRow,
  PendingGuestMessageRow,
  type TimelineActions,
  TimelineContext,
  TimelineEntry,
  type TimelineRow,
} from "./Timeline.tsx";
import { UsageLimitRecoveryCard } from "./UsageLimitRecoveryCard.tsx";
import {
  syncWorktreeSetupDetails,
  useWorktreeSetup,
  WorktreePreparingHeader,
  WorktreeSetupCard,
  type WorktreeSetupCardProps,
  worktreeSetupHandedOff,
} from "./WorktreeSetupCard.tsx";
import { resolveWorktreeSetupAnchorIndex } from "./worktreeSetupState.ts";

// UIKit reuses a cell only for items of its type. One type per entry kind hands a scrolled-in
// message a cell that already holds a message tree, so React updates it instead of rebuilding
// every native view (markdown text views included) on the main thread.
const ENTRY_CELL_TYPES = [
  "user-message",
  "automation-message",
  "assistant-message",
  "run-fold",
  "thinking",
  "work-toggle",
  "activity-group",
  "sent-message",
  "embed",
  "entry",
] as const;
type EntryCellType = (typeof ENTRY_CELL_TYPES)[number];

interface JumpAnchor {
  readonly type: EntryCellType;
  readonly key: string;
  readonly alignment: number;
  readonly sourceId: MessageId;
  readonly lastUserMessageKey: string | undefined;
}

interface NitroTimelineRowSummary {
  readonly index: number;
  readonly key: string;
  readonly itemId: string | null;
  readonly traversable: ThreadTraversalItemSummary | null;
}

interface NitroTimelineTraversalSnapshot {
  readonly rowSummaries: ReadonlyArray<NitroTimelineRowSummary>;
  readonly traversableItems: ReadonlyArray<ThreadTraversalItemSummary>;
  readonly hasMoreHistory: boolean;
  readonly historyLoading: boolean;
  readonly hasHistoryError: boolean;
}

interface NitroTimelineTraversalBridge {
  readonly readRows: () => ReadonlyArray<NitroTimelineRowSummary>;
  readonly clearLandedStep: () => void;
  readonly step: (direction: "previous" | "next") => void;
  readonly jumpToItem: (itemId: string, from: number) => void;
  readonly loadEarlier: () => void;
}

const INITIAL_NITRO_SCROLL_STATE: KeyboardInsetScrollState = {
  atStart: true,
  atEnd: true,
  overflows: false,
  userScrolled: false,
  topVisibleKey: "",
  topVisibleIndex: -1,
  topVisibleFrom: 0,
  visibleStartIndex: -1,
  visibleEndIndex: -1,
};

const INITIAL_NITRO_TRAVERSAL_SNAPSHOT: NitroTimelineTraversalSnapshot = {
  rowSummaries: [],
  traversableItems: [],
  hasMoreHistory: false,
  historyLoading: false,
  hasHistoryError: false,
};

function entryCellType(entry: TimelineRow["entry"]): EntryCellType {
  switch (entry.type) {
    case "message":
      if (entry.message.role !== "user") return "assistant-message";
      return isAutomationMessage(entry.message) ? "automation-message" : "user-message";
    case "run-fold":
    case "thinking":
    case "work-toggle":
    case "activity-group":
    case "sent-message":
      return entry.type;
    case "viewed-images":
    case "html-render":
    case "home-widget":
    case "mcp-app":
      return "embed";
    default:
      return "entry";
  }
}

type Rows = { [Type in EntryCellType]: TimelineRow } & {
  history: { readonly loading: boolean; readonly error: string | null; readonly hasMore: boolean };
  worktreeSetup: { readonly setup: WorktreeSetupCardProps | null; readonly chipCarried: boolean };
  pendingGuest: { readonly guestName: string; readonly message: ThreadGuestMessage };
  captainStatus: {
    readonly kind: CaptainStatus["kind"];
    readonly needsYou: boolean;
    readonly text: string;
  };
  mergeBack: null;
  lifecycle: { readonly threadRef: ScopedThreadRef; readonly lifecycle: ThreadLifecycle };
};

const renderEntry = ({ item }: { readonly item: { readonly data: TimelineRow } }) => (
  <TimelineEntry row={item.data} />
);

const sameEntryRow = (
  left: { readonly data: TimelineRow },
  right: { readonly data: TimelineRow },
) =>
  left.data.entry === right.data.entry &&
  left.data.showAssistantMeta === right.data.showAssistantMeta &&
  left.data.continuesSteer === right.data.continuesSteer &&
  left.data.captainSeparator === right.data.captainSeparator &&
  left.data.compactionActive === right.data.compactionActive &&
  left.data.foldLoadFailed === right.data.foldLoadFailed &&
  left.data.worktreeSetupFold?.snapshot === right.data.worktreeSetupFold?.snapshot &&
  left.data.worktreeSetupFold?.turnStarted === right.data.worktreeSetupFold?.turnStarted &&
  left.data.dimmed === right.data.dimmed &&
  sameIds(left.data.expandedRowIds, right.data.expandedRowIds);

const sameHistoryRow = (
  left: { readonly data: Rows["history"] },
  right: { readonly data: Rows["history"] },
) =>
  left.data.loading === right.data.loading &&
  left.data.error === right.data.error &&
  left.data.hasMore === right.data.hasMore;

const sameWorktreeSetupRow = (
  left: { readonly data: Rows["worktreeSetup"] },
  right: { readonly data: Rows["worktreeSetup"] },
) =>
  left.data.setup?.snapshot === right.data.setup?.snapshot &&
  left.data.setup?.turnStarted === right.data.setup?.turnStarted &&
  left.data.chipCarried === right.data.chipCarried;

const samePendingGuestRow = (
  left: { readonly data: Rows["pendingGuest"] },
  right: { readonly data: Rows["pendingGuest"] },
) => left.data.guestName === right.data.guestName && left.data.message === right.data.message;

const sameCaptainStatusRow = (
  left: { readonly data: Rows["captainStatus"] },
  right: { readonly data: Rows["captainStatus"] },
) =>
  left.data.kind === right.data.kind &&
  left.data.needsYou === right.data.needsYou &&
  left.data.text === right.data.text;

const renderers = {
  ...(Object.fromEntries(ENTRY_CELL_TYPES.map((type) => [type, renderEntry])) as Record<
    EntryCellType,
    typeof renderEntry
  >),
  history: ({ item }: { readonly item: { readonly data: Rows["history"] } }) => (
    <LoadEarlier {...item.data} />
  ),
  worktreeSetup: ({ item }: { readonly item: { readonly data: Rows["worktreeSetup"] } }) =>
    item.data.setup === null ? (
      <WorktreePreparingHeader />
    ) : (
      <WorktreeSetupCard {...item.data.setup} chipCarried={item.data.chipCarried} />
    ),
  pendingGuest: ({ item }: { readonly item: { readonly data: Rows["pendingGuest"] } }) => (
    <PendingGuestMessageRow guestName={item.data.guestName} message={item.data.message} />
  ),
  captainStatus: ({ item }: { readonly item: { readonly data: Rows["captainStatus"] } }) => (
    <CaptainStatusRow {...item.data} />
  ),
  mergeBack: () => <PendingMergeBackRow />,
  lifecycle: ({ item }: { readonly item: { readonly data: Rows["lifecycle"] } }) => (
    <ThreadLifecycleRow {...item.data} />
  ),
} satisfies ListRenderers<Rows>;

const MAX_RETAINED_FEED_CACHES = 8;
const threadFeedCaches = new Map<string, ThreadFeedCache>();

/** Reuses a thread's feed cache across reopens, so a recently viewed thread rebuilds incrementally. */
function acquireThreadFeedCache(threadRef: ScopedThreadRef): ThreadFeedCache {
  const key = `${threadRef.environmentId}:${threadRef.threadId}`;
  const existing = threadFeedCaches.get(key);
  if (existing !== undefined) {
    threadFeedCaches.delete(key);
    threadFeedCaches.set(key, existing);
    return existing;
  }
  if (threadFeedCaches.size >= MAX_RETAINED_FEED_CACHES) {
    threadFeedCaches.delete(threadFeedCaches.keys().next().value!);
  }
  const created = createThreadFeedCache();
  threadFeedCaches.set(key, created);
  return created;
}

const sameIds = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left === right ||
  (left.length === right.length && left.every((id, index) => id === right[index]));

const NO_REQUEST_THREADS_ATOM = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]);
const NO_SHOWN_CAPTAIN_REQUEST_ATOM = Atom.make<{
  readonly index: number;
  readonly request: CaptainRequest | undefined;
  readonly folded: boolean;
}>({ index: 0, request: undefined, folded: false });
const NO_EXPANDED_ROWS: ReadonlyArray<string> = [];
const NO_APPROVALS: ReadonlyArray<never> = [];
const DOCK_TOP_SAFE_EDGE = ["top"] as const;
const DOCK_NO_SAFE_EDGES = [] as const;
const DOCK_OPAQUE_OUTER_LAYOUT = {
  position: "absolute" as const,
  left: 0,
  right: 0,
  bottom: 0,
} as const;

/** A new thread's first message as its feed row, until the server lists the real one. */
function pendingMessageEntry(pending: PendingThreadMessage): TimelineRow["entry"] {
  const recordings = pending.attachments.filter((file) => voiceMessageDuration(file) !== null);
  const media: string[] = [];
  const files: string[] = [];
  for (const file of pending.attachments) {
    if (voiceMessageDuration(file) !== null) continue;
    if (recordings.length > 0 && (imageMimeType(file) !== null || videoMimeType(file) !== null)) {
      media.push(file.name);
    } else {
      files.push(file.name);
    }
  }
  return {
    type: "message",
    id: pending.messageId,
    createdAt: pending.createdAt,
    pendingRecordings: recordings.filter((file) => "path" in file),
    pendingMediaLabel: media.join(", "),
    pendingFileLabel: recordings.length > 0 ? files.join(", ") : "",
    message: {
      id: pending.messageId,
      role: "user",
      text: recordings.length > 0 || pending.text.trim() ? pending.text : files.join(", "),
      attachments: recordings.filter((file) => "type" in file),
      runId: null,
      streaming: false,
      visibility: "local",
      sourceThreadId: pending.threadId,
      createdAt: pending.createdAt,
      updatedAt: pending.createdAt,
    },
  };
}

function expandedIdsForEntry(
  entry: ThreadFeedEntry,
  expandedRows: ReadonlySet<string>,
): ReadonlyArray<string> {
  if (expandedRows.size === 0) return NO_EXPANDED_ROWS;
  if (entry.type === "message") {
    const rowId = automationRowId(entry.message.id);
    return expandedRows.has(rowId) ? [rowId] : NO_EXPANDED_ROWS;
  }
  if (entry.type !== "activity-group") return NO_EXPANDED_ROWS;
  let matchingIds: Array<string> | undefined;
  if (expandedRows.has(entry.id)) matchingIds = [entry.id];
  for (const activity of entry.activities) {
    if (expandedRows.has(activity.id)) (matchingIds ??= []).push(activity.id);
  }
  return matchingIds ?? NO_EXPANDED_ROWS;
}

function toggled<T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

type ThreadInspectorMode =
  | "files"
  | "git"
  | "review"
  | "terminal"
  | "agents"
  | "browser"
  | "device"
  | "preview";

export type ThreadInspectorPreviewProps = DetailRoutes["Thread"] & {
  readonly onMaximize: () => void;
  readonly onBackToAgents?: () => void;
};

/**
 * apps/mobile's thread sync status: cached messages are checking in while the environment is
 * connected, shown once that has lasted `SYNCING_SHOW_DELAY_MS`. A thread that reads live can
 * still be behind while its socket has not answered since the app came back.
 */
function useSyncingMessages(threadRef: ScopedThreadRef, hasDetail: boolean) {
  const { environmentId, threadId } = threadRef;
  // A stream error keeps `cached` but shows as an error, so it never reads as syncing.
  const status = useAtomValue(threadStateAtom(environmentId, threadId), (result) => {
    const state = AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE);
    return Option.isSome(state.error) ? null : state.status;
  });
  const unconfirmed = useAtomValue(unconfirmedEnvironmentAtom(environmentId));
  const connected =
    useAtomValue(environmentPresentations.connectionPhaseAtom(environmentId)) === "connected";
  const checkingIn =
    hasDetail &&
    connected &&
    (status === "cached" || status === "synchronizing" || (unconfirmed && status === "live"));
  const [shown, setShown] = useState(false);
  if (!checkingIn && shown) setShown(false);
  useEffect(() => {
    if (!checkingIn) return;
    const timer = setTimeout(() => setShown(true), SYNCING_SHOW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [checkingIn]);
  return checkingIn && shown;
}

export function ThreadScreen(props?: { readonly inspectorPreview?: ThreadInspectorPreviewProps }) {
  const routeParams = useRoute().params as DetailRoutes["Thread"];
  const params = props?.inspectorPreview ?? routeParams;
  const { environmentId, threadId } = params;
  const [threadRef] = useState<ScopedThreadRef>(() => ({ environmentId, threadId }));
  const shell = useAtomValue(environmentThreadShells.quietThreadShellAtom(threadRef));
  const projectRef =
    shell !== null ? { environmentId: shell.environmentId, projectId: shell.projectId } : null;
  return (
    <ProjectThemeProvider projectRef={projectRef}>
      <ThreadScreenBody {...props} />
    </ProjectThemeProvider>
  );
}

function ThreadScreenBody(props?: { readonly inspectorPreview?: ThreadInspectorPreviewProps }) {
  const theme = useTheme();
  const bottomInset = useBottomInset();
  const contentSides = useThreadContentInsets();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const routeParams = useRoute().params as DetailRoutes["Thread"];
  const inspectorPreview = props?.inspectorPreview;
  const params = inspectorPreview ?? routeParams;
  const { environmentId, threadId } = params;
  const canUseInspectorColumn = useCanUseSplitInspector() && inspectorPreview === undefined;
  const canUseInspector = useCanUseInspectorSheet() && inspectorPreview === undefined;
  const split = useOptionalSplitView();
  const [chosenInspectorMode, setChosenInspectorMode] = useState<ThreadInspectorMode | null>(null);
  const [inspectorTerminalId, setInspectorTerminalId] = useState<string | undefined>(undefined);
  const [previewTarget, setPreviewTarget] = useState<ThreadInspectorPreviewTarget | null>(null);
  const environmentLabel = useAtomValue(
    settingsTargetsAtom,
    (targets) => targets.find((entry) => entry.environmentId === environmentId)?.label,
  );
  const [threadRef] = useState<ScopedThreadRef>(() => ({ environmentId, threadId }));
  useAtomMount(threadStreamHaptics(threadRef));

  const thread = useAtomValue(environmentThreadDetails.threadOutlineAtom(threadRef));
  const syncingMessages = useSyncingMessages(threadRef, thread !== null);
  const shell = useAtomValue(environmentThreadShells.quietThreadShellAtom(threadRef));
  const titleMenu = useThreadTitleMenu(environmentId, inspectorPreview ? null : shell);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const requests = useAtomValue(environmentThreadDetails.pendingRequestsAtom(threadRef));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const approval = requests?.approvals[0] ?? null;
  const questions = requests?.userInputs ?? [];
  const userInput = (shell?.captain ? composerQuestions(questions) : questions)[0] ?? null;
  const runControls = useThreadRunControls(threadRef);
  const guestShare = useThreadGuestShare(threadRef);

  // This screen shows one thread of one environment for its lifetime, so the run names the target.
  const confirmedStopRunIds = useRef(new Set<RunId>());
  const stop = async () => {
    if (inspectorPreview === undefined) recordNitroClientViewGesture();
    const runId = runControls.interruptibleRunId;
    if (runId === null) return;
    if (!confirmedStopRunIds.current.has(runId)) {
      const confirmed = await confirm({
        title: m(msg("Stop agent?")),
        message: m(msg`Stop ${{ label: shell?.title ?? params.title }}?`),
        confirmText: m(msg({ context: "verb, confirm button" })`Stop`),
        destructive: true,
      });
      if (!confirmed) return;
      // The run can end, or another start, while the alert is up.
      const current = appAtomRegistry.get(environmentThreadDetails.threadAtom(threadRef));
      const runtime = current === null ? null : deriveThreadRuntime(current.projection);
      if (!threadRuntimeHasInterruptibleRun(runtime) || runtime?.activeRunId !== runId) return;
      confirmedStopRunIds.current.add(runId);
    }
    void stopThread(threadRef, runId);
  };
  const missingWorkspace = useMissingWorkspace(shell);
  const resume = async () => {
    if (inspectorPreview === undefined) recordNitroClientViewGesture();
    if (missingWorkspace !== null) return;
    const result = await resumeThreadRun(
      threadRef,
      appAtomRegistry.get(composerSettingsAtom(threadRef)).modelSelection ?? null,
    );
    if (result?._tag === "Failure" && isBackgroundWorkRefusal(squashAtomCommandFailure(result))) {
      showBackgroundWork();
    }
  };

  const projectId = shell?.projectId ?? thread?.projection.thread.projectId ?? null;
  const project = useAtomValue(projectAtomOrNone(environmentId, projectId));
  const projectGroupingMode = useAtomValue(preferencesAtom, (p) => p.projectGroupingMode);
  const m = useMessages();
  // A stable selector runs once per change to the project list, not once per render.
  const selectProjectTitle = useCallback(
    (projects: ReadonlyArray<EnvironmentProject>) =>
      project === null
        ? null
        : (scratchProjectDefaultLabel(project, m) ??
          resolveProjectDisplayTitle(project, projects, {
            sidebarProjectGroupingMode: projectGroupingMode,
            sidebarProjectGroupingOverrides: {},
          })),
    [m, project, projectGroupingMode],
  );
  // The route's subtitle stands in until the project reaches this client.
  const projectTitle =
    useAtomValue(environmentProjects.projectsAtom, selectProjectTitle) ?? params.subtitle;

  const focused = useIsFocused();
  const appForeground = useAppForeground();
  const isViewingThread = focused && appForeground;
  const keyboardInsetRef = useRef<KeyboardInsetHandle | null>(null);
  const timelineBridgeRef = useRef<NitroTimelineTraversalBridge | null>(null);
  const [scrollState, setScrollState] = useState<KeyboardInsetScrollState>(
    INITIAL_NITRO_SCROLL_STATE,
  );
  const scrollStateRef = useRef<KeyboardInsetScrollState>(INITIAL_NITRO_SCROLL_STATE);
  const [timelineSnapshot, setTimelineSnapshot] = useState<NitroTimelineTraversalSnapshot>(
    INITIAL_NITRO_TRAVERSAL_SNAPSHOT,
  );
  const [preVisitCaptured, setPreVisitCaptured] = useState(shell !== null);
  const [traversalState, setTraversalState] = useState<ThreadTraversalState>(() =>
    createInitialThreadTraversalState({
      preVisitLastVisitedAt: shell?.lastVisitedAt,
      savedScrollPosition:
        inspectorPreview !== undefined ? null : readMergedNitroThreadScrollPosition(threadRef),
      initialLatestActivityMs: shell?.updatedAt,
      viewing: focused && appForeground,
    }),
  );
  if (!preVisitCaptured && shell !== null) {
    setPreVisitCaptured(true);
    setTraversalState((current) =>
      transitionThreadTraversalState(current, {
        type: "capturePreVisit",
        preVisitLastVisitedAt: shell.lastVisitedAt,
        savedScrollPosition:
          inspectorPreview !== undefined ? null : readMergedNitroThreadScrollPosition(threadRef),
      }),
    );
  }
  const visitedThreadRef = useRef(false);
  const shellReadyForVisit = shell !== null;
  useEffect(() => {
    if (visitedThreadRef.current || !shellReadyForVisit) return;
    visitedThreadRef.current = true;
    void visitThread(threadRef);
  }, [shellReadyForVisit, threadRef]);

  useEffect(() => {
    if (inspectorPreview !== undefined) return;
    return bindFocusedThreadView({
      threadRef,
      readContent: () => {
        const rows = timelineBridgeRef.current?.readRows() ?? [];
        const current = scrollStateRef.current;
        const start = Math.trunc(current.visibleStartIndex);
        const end = Math.trunc(current.visibleEndIndex);
        if (start < 0 || end < start) return { items: [] };
        const seen = new Set<string>();
        const items: Array<ClientViewItem> = [];
        for (let idx = start; idx <= end; idx += 1) {
          const id = rows[idx]?.itemId;
          if (!id || seen.has(id)) continue;
          seen.add(id);
          items.push({ id, from: 0, to: 1 });
          if (items.length === CLIENT_VIEW_MAX_ITEMS) break;
        }
        return { items };
      },
      readActiveTabRoutes: () => appAtomRegistry.get(activeTabRoutesAtom),
      subscribeActiveTabRoutes: (listener) =>
        appAtomRegistry.subscribe(activeTabRoutesAtom, () => listener()),
      isNavigationFocused: () => navigation.isFocused(),
      subscribeNavigationFocusBlur: (listener) => {
        const offFocus = navigation.addListener("focus", listener);
        const offBlur = navigation.addListener("blur", listener);
        return () => {
          offFocus();
          offBlur();
        };
      },
      viewThread: viewNitroThread,
    });
  }, [inspectorPreview, navigation, threadRef]);

  const hiddenThreadKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const isHiddenThread =
    shell !== null &&
    hiddenThreadKeys.has(threadKey({ environmentId: shell.environmentId, threadId: shell.id }));
  const historyVisit =
    shell !== null && !isExcludedFromThreadHistoryShell(shell) && !isHiddenThread
      ? {
          environmentId: shell.environmentId,
          threadId: shell.id,
          projectId: shell.projectId,
          title: shell.title,
        }
      : null;
  useRecordNitroThreadVisit(historyVisit, isViewingThread && inspectorPreview === undefined);

  const sendsInFlight = useAtomValue(threadSendsInFlightAtom(scopedThreadKey(threadRef)));
  const [lastSendsInFlight, setLastSendsInFlight] = useState(sendsInFlight);
  if (sendsInFlight !== lastSendsInFlight) {
    const sentNewMessage = sendsInFlight > lastSendsInFlight;
    setLastSendsInFlight(sendsInFlight);
    if (sentNewMessage) {
      setTraversalState((current) =>
        transitionThreadTraversalState(current, { type: "userSentMessage" }),
      );
    }
  }

  const visibleItemIdSet = useMemo(() => {
    const rows = timelineSnapshot.rowSummaries;
    const set = new Set<string>();
    const start = Math.trunc(scrollState.visibleStartIndex);
    const end = Math.trunc(scrollState.visibleEndIndex);
    if (start >= 0 && end >= start) {
      for (let idx = start; idx <= end; idx += 1) {
        const summary = rows[idx];
        if (!summary) continue;
        set.add(summary.key);
        if (summary.itemId !== null) set.add(summary.itemId);
      }
    } else if (scrollState.topVisibleKey.length > 0) {
      set.add(scrollState.topVisibleKey);
    }
    return set;
  }, [
    scrollState.topVisibleKey,
    scrollState.visibleEndIndex,
    scrollState.visibleStartIndex,
    timelineSnapshot.rowSummaries,
  ]);

  const latestActivityMs = useMemo(
    () => latestTraversableActivityMs(timelineSnapshot.traversableItems, shell?.updatedAt),
    [shell?.updatedAt, timelineSnapshot.traversableItems],
  );
  const syncedTraversalState = transitionThreadTraversalState(traversalState, {
    type: "syncViewport",
    isAtEnd: scrollState.atEnd,
    latestActivityMs,
    visibleItemIds: visibleItemIdSet,
    viewing: isViewingThread,
  });
  if (syncedTraversalState !== traversalState) {
    setTraversalState(syncedTraversalState);
  }

  const traversalControls = useMemo(
    () =>
      deriveThreadTraversalControls({
        state: traversalState,
        traversableItems: timelineSnapshot.traversableItems,
        visibleItemIds: visibleItemIdSet,
        isAtStart: scrollState.atStart,
        isAtEnd: scrollState.atEnd,
        contentOverflowsViewport: scrollState.overflows,
        hasMoreHistory: timelineSnapshot.hasMoreHistory,
      }),
    [
      scrollState.atEnd,
      scrollState.atStart,
      scrollState.overflows,
      timelineSnapshot.hasMoreHistory,
      timelineSnapshot.traversableItems,
      traversalState,
      visibleItemIdSet,
    ],
  );

  const [resolvedPaginationJump, setResolvedPaginationJump] = useState<{
    readonly seq: number;
    readonly itemId: string;
    readonly from: number;
  } | null>(null);
  const handledPaginationJumpSeqRef = useRef(0);

  if (traversalState.pendingLastReadPagination) {
    const rawTarget = traversalControls.rawLastReadTarget;
    if (rawTarget?.kind === "item") {
      const targetFrom = traversalState.initialSavedAnchor !== null ? rawTarget.from : 0;
      setTraversalState((current) =>
        transitionThreadTraversalState(current, { type: "didResolveLastReadPagination" }),
      );
      setResolvedPaginationJump((previous) => ({
        seq: (previous?.seq ?? 0) + 1,
        itemId: rawTarget.itemId,
        from: targetFrom,
      }));
    } else if (
      rawTarget === null ||
      (!timelineSnapshot.historyLoading &&
        (!timelineSnapshot.hasMoreHistory || timelineSnapshot.hasHistoryError))
    ) {
      setTraversalState((current) =>
        transitionThreadTraversalState(current, { type: "cancelLastReadPagination" }),
      );
    }
  }

  useEffect(() => {
    if (
      resolvedPaginationJump === null ||
      handledPaginationJumpSeqRef.current === resolvedPaginationJump.seq
    ) {
      return;
    }
    handledPaginationJumpSeqRef.current = resolvedPaginationJump.seq;
    timelineBridgeRef.current?.jumpToItem(
      resolvedPaginationJump.itemId,
      resolvedPaginationJump.from,
    );
  }, [resolvedPaginationJump]);

  useEffect(() => {
    if (!traversalState.pendingLastReadPagination) return;
    if (traversalControls.rawLastReadTarget?.kind !== "before-loaded-history") return;
    if (
      timelineSnapshot.historyLoading ||
      !timelineSnapshot.hasMoreHistory ||
      timelineSnapshot.hasHistoryError
    ) {
      return;
    }
    timelineBridgeRef.current?.loadEarlier();
  }, [
    timelineSnapshot.hasHistoryError,
    timelineSnapshot.hasMoreHistory,
    timelineSnapshot.historyLoading,
    traversalControls.rawLastReadTarget,
    traversalState.pendingLastReadPagination,
  ]);

  const scrollSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readCurrentNitroAnchor = useCallback((): ThreadTraversalItemAnchor | null => {
    const current = scrollStateRef.current;
    const rows = timelineBridgeRef.current?.readRows() ?? [];
    const start = Math.trunc(current.visibleStartIndex);
    const end = Math.trunc(current.visibleEndIndex);
    if (start >= 0 && end >= start) {
      for (let idx = start; idx <= end; idx += 1) {
        const row = rows[idx];
        if (row?.traversable) {
          return {
            itemId: row.traversable.itemId,
            rowId: row.key,
            from: idx === start ? current.topVisibleFrom : 0,
          };
        }
      }
    }
    if (current.topVisibleKey.length > 0) {
      const match = rows.find((row) => row.key === current.topVisibleKey);
      return {
        itemId: match?.itemId ?? current.topVisibleKey,
        rowId: current.topVisibleKey,
        from: current.topVisibleFrom,
      };
    }
    const idx = Math.trunc(current.topVisibleIndex);
    const fallback = idx >= 0 ? rows[idx] : undefined;
    return fallback?.itemId
      ? { itemId: fallback.itemId, rowId: fallback.key, from: current.topVisibleFrom }
      : null;
  }, []);

  const scheduleNitroScrollSave = useCallback(() => {
    if (inspectorPreview !== undefined) return;
    if (scrollSaveTimerRef.current !== null) clearTimeout(scrollSaveTimerRef.current);
    scrollSaveTimerRef.current = setTimeout(() => {
      scrollSaveTimerRef.current = null;
      const current = scrollStateRef.current;
      if (current.atEnd) {
        recordNitroThreadScrollPosition({
          environmentId,
          threadId,
          atEnd: true,
          updatedAt: Date.now(),
        });
        return;
      }
      const anchor = readCurrentNitroAnchor();
      if (anchor === null) return;
      recordNitroThreadScrollPosition({
        environmentId,
        threadId,
        atEnd: false,
        itemId: anchor.itemId,
        from: anchor.from,
        updatedAt: Date.now(),
      });
    }, THREAD_SCROLL_SYNC_DEBOUNCE_MS);
  }, [environmentId, inspectorPreview, readCurrentNitroAnchor, threadId]);

  useEffect(
    () => () => {
      if (scrollSaveTimerRef.current !== null) {
        clearTimeout(scrollSaveTimerRef.current);
        scrollSaveTimerRef.current = null;
      }
    },
    [],
  );

  const handleKeyboardInsetAttach = useCallback((handle: KeyboardInsetHandle) => {
    keyboardInsetRef.current = handle;
    return () => {
      if (keyboardInsetRef.current === handle) {
        keyboardInsetRef.current = null;
      }
    };
  }, []);

  const handleScrollStateChange = useCallback(
    (next: KeyboardInsetScrollState) => {
      const previous = scrollStateRef.current;
      scrollStateRef.current = next;
      setScrollState(next);
      if (next.userScrolled) {
        timelineBridgeRef.current?.clearLandedStep();
        const rows = timelineBridgeRef.current?.readRows() ?? [];
        const visible = new Set<string>();
        const start = Math.trunc(next.visibleStartIndex);
        const end = Math.trunc(next.visibleEndIndex);
        if (start >= 0 && end >= start) {
          for (let idx = start; idx <= end; idx += 1) {
            const row = rows[idx];
            if (!row) continue;
            visible.add(row.key);
            if (row.itemId !== null) visible.add(row.itemId);
          }
        }
        setTraversalState((current) =>
          transitionThreadTraversalState(current, {
            type: "userScrolled",
            visibleItemIds: visible,
            isAtEnd: next.atEnd,
          }),
        );
        scheduleNitroScrollSave();
        // HybridKeyboardInsetView latches `userScrolled = true` across passive streaming updates,
        // so only bump gesture recency on the fresh false -> true scroll-away transition.
        if (inspectorPreview === undefined && focused) {
          if (!previous.userScrolled) {
            recordNitroClientViewGesture();
          } else {
            touchNitroClientView();
          }
        }
      } else if (inspectorPreview === undefined && focused) {
        touchNitroClientView();
      }
    },
    [focused, inspectorPreview, scheduleNitroScrollSave],
  );

  const handleScrollToEnd = useCallback(() => {
    if (inspectorPreview === undefined) recordNitroClientViewGesture();
    const currentAnchor = readCurrentNitroAnchor();
    setTraversalState((current) =>
      transitionThreadTraversalState(current, {
        type: "willJumpToEnd",
        currentAnchor,
        isAtEnd: scrollStateRef.current.atEnd,
      }),
    );
    timelineBridgeRef.current?.clearLandedStep();
    keyboardInsetRef.current?.scrollToEnd(true);
    if (inspectorPreview === undefined) {
      recordNitroThreadScrollPosition({
        environmentId,
        threadId,
        atEnd: true,
        updatedAt: Date.now(),
      });
    }
  }, [environmentId, inspectorPreview, readCurrentNitroAnchor, threadId]);

  const handleJumpToLastRead = useCallback(() => {
    if (inspectorPreview === undefined) recordNitroClientViewGesture();
    const target = traversalControls.rawLastReadTarget;
    if (target === null) return;
    const currentAnchor = readCurrentNitroAnchor();
    const atEnd = scrollStateRef.current.atEnd;
    if (target.kind === "before-loaded-history") {
      setTraversalState((current) =>
        transitionThreadTraversalState(current, {
          type: "willJumpToLastRead",
          currentAnchor,
          isAtEnd: atEnd,
          requiresPagination: true,
        }),
      );
      return;
    }
    const useExactSavedOffset = traversalState.initialSavedAnchor !== null;
    setTraversalState((current) =>
      transitionThreadTraversalState(current, {
        type: "willJumpToLastRead",
        currentAnchor,
        isAtEnd: atEnd,
        requiresPagination: false,
      }),
    );
    timelineBridgeRef.current?.jumpToItem(target.itemId, useExactSavedOffset ? target.from : 0);
    scheduleNitroScrollSave();
  }, [
    inspectorPreview,
    readCurrentNitroAnchor,
    scheduleNitroScrollSave,
    traversalControls.rawLastReadTarget,
    traversalState.initialSavedAnchor,
  ]);

  const handleReturnToOrigin = useCallback(() => {
    if (inspectorPreview === undefined) recordNitroClientViewGesture();
    const origin = traversalControls.originAnchor;
    if (origin === null) return;
    const currentAnchor = readCurrentNitroAnchor();
    setTraversalState((current) =>
      transitionThreadTraversalState(current, {
        type: "willReturnToOrigin",
        currentAnchor,
        isAtEnd: scrollStateRef.current.atEnd,
      }),
    );
    if (origin.kind === "end") {
      timelineBridgeRef.current?.clearLandedStep();
      keyboardInsetRef.current?.scrollToEnd(true);
      return;
    }
    timelineBridgeRef.current?.jumpToItem(origin.itemId, origin.from);
    scheduleNitroScrollSave();
  }, [
    inspectorPreview,
    readCurrentNitroAnchor,
    scheduleNitroScrollSave,
    traversalControls.originAnchor,
  ]);

  const handleStepPrevious = useCallback(() => {
    if (inspectorPreview === undefined) recordNitroClientViewGesture();
    timelineBridgeRef.current?.step("previous");
    scheduleNitroScrollSave();
  }, [inspectorPreview, scheduleNitroScrollSave]);

  const handleStepNext = useCallback(() => {
    if (inspectorPreview === undefined) recordNitroClientViewGesture();
    timelineBridgeRef.current?.step("next");
    scheduleNitroScrollSave();
  }, [inspectorPreview, scheduleNitroScrollSave]);

  const traversalKeyboardCommands = useMemo(() => {
    if (inspectorPreview !== undefined) return [] as const;
    const commands: Array<
      "previousMessage" | "nextMessage" | "jumpToLastRead" | "returnToOrigin" | "scrollToEnd"
    > = [];
    if (traversalControls.canStepPrevious) commands.push("previousMessage");
    if (traversalControls.canStepNext) commands.push("nextMessage");
    if (traversalControls.rawLastReadTarget !== null) commands.push("jumpToLastRead");
    if (traversalControls.originAnchor !== null) commands.push("returnToOrigin");
    if (!scrollState.atEnd) commands.push("scrollToEnd");
    return commands;
  }, [
    inspectorPreview,
    scrollState.atEnd,
    traversalControls.canStepNext,
    traversalControls.canStepPrevious,
    traversalControls.originAnchor,
    traversalControls.rawLastReadTarget,
  ]);
  useHardwareKeyboardCommand(traversalKeyboardCommands, (command) => {
    if (command === "previousMessage") {
      handleStepPrevious();
      return true;
    }
    if (command === "nextMessage") {
      handleStepNext();
      return true;
    }
    if (command === "jumpToLastRead") {
      handleJumpToLastRead();
      return true;
    }
    if (command === "returnToOrigin") {
      handleReturnToOrigin();
      return true;
    }
    if (command === "scrollToEnd") {
      handleScrollToEnd();
      return true;
    }
    return false;
  });

  const shellRun = shell?.latestRun ?? null;
  useEffect(() => {
    if (focused && inspectorPreview === undefined) reviewPrompt.threadShown(shellRun);
  }, [focused, inspectorPreview, shellRun]);

  useEffect(() => {
    if (projectId === null) return;
    const project = appAtomRegistry.get(
      environmentProjects.projectAtom({ environmentId, projectId }),
    );
    const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
    if (
      project === null ||
      config === null ||
      isScratchProject(project, config.scratchWorkspaceRoot)
    ) {
      return;
    }
    const last = readPreferences().lastThreadProject;
    if (last?.environmentId === environmentId && last.projectId === projectId) return;
    void savePreferences({ lastThreadProject: { environmentId, projectId } });
  }, [environmentId, projectId]);

  const projection = thread?.projection ?? null;
  const promptSuggestion = usePromptSuggestion(environmentId, shell, projection?.runs ?? []);
  const isProviderSubagent = shell !== null && isProviderNativeSubagentThread(shell.source);
  const runningCaptain = useAtomValue(runningCaptainAtom(threadRef));
  const isCaptain = shell?.captain != null;
  const captainRequestThreads = useAtomValue(
    isCaptain ? captainRequestThreadsAtom(threadRef) : NO_REQUEST_THREADS_ATOM,
  );
  const counts =
    shell === null
      ? { asks: false, needsYou: 0, working: 0 }
      : captainCounts(shell, captainRequestThreads);
  const handoffClosesComposer = shell !== null && threadHandoffClosesComposer(shell.handoff);
  const canMoveThreads = useCanMoveThreads(environmentId);
  const canMoveWorkspace =
    useCanMoveThreadWorkspace(environmentId) &&
    shell !== null &&
    shell.archivedAt === null &&
    threadCanChangeProject(shell);
  const hostPressure = useThreadHostPressureNote(environmentId, threadId);

  const { cwd } = useThreadWorkspace(threadRef);
  const activeInspectorMode: ThreadInspectorMode = (() => {
    if (chosenInspectorMode !== null) {
      if (chosenInspectorMode === "files" && cwd === null) return "git";
      if (chosenInspectorMode === "preview" && previewTarget === null) {
        return cwd === null ? "git" : "files";
      }
      return chosenInspectorMode;
    }
    return cwd === null ? "git" : "files";
  })();

  const openInspectorMode = useCallback(
    (mode: ThreadInspectorMode) => {
      if (!canUseInspector || split === null) return;
      setChosenInspectorMode(mode);
      split.showInspector();
    },
    [canUseInspector, split],
  );
  const toggleInspectorMode = useCallback(
    (mode: ThreadInspectorMode) => {
      if (!canUseInspector || split === null) return;
      if (split.isInspectorVisible && activeInspectorMode === mode) {
        split.hideInspector();
      } else {
        setChosenInspectorMode(mode);
        split.showInspector();
      }
    },
    [activeInspectorMode, canUseInspector, split],
  );
  const openInspectorPreview = useCallback(
    (target: ThreadInspectorPreviewTarget) => {
      if (!canUseInspectorColumn || split === null) return;
      if (
        target.type === "thread" &&
        target.environmentId === environmentId &&
        target.threadId === threadId
      ) {
        split.hideInspector();
        return;
      }
      setPreviewTarget(target);
      setChosenInspectorMode("preview");
      split.showInspector();
    },
    [canUseInspectorColumn, environmentId, split, threadId],
  );

  const threadInspectorShortcuts = useMemo(
    () =>
      canUseInspectorColumn ? (["agents", "files", "terminal", "review"] as const) : ([] as const),
    [canUseInspectorColumn],
  );
  useHardwareKeyboardCommand(threadInspectorShortcuts, (command) => {
    if (!canUseInspectorColumn) return false;
    if (command === "agents") {
      toggleInspectorMode("agents");
      return true;
    }
    if (command === "files") {
      if (cwd === null) return false;
      toggleInspectorMode("files");
      return true;
    }
    if (command === "terminal") {
      toggleInspectorMode("terminal");
      return true;
    }
    if (command === "review") {
      toggleInspectorMode("review");
      return true;
    }
    return false;
  });

  const gitMenu = useThreadGitMenu({
    threadRef,
    projection,
    navigation,
    ...(canUseInspector
      ? {
          ...(canUseInspectorColumn ? { onOpenReview: () => openInspectorMode("review") } : {}),
          onOpenGitOverview: () => openInspectorMode("git"),
        }
      : {}),
  });
  const terminalMenuItems = useThreadTerminalMenu({
    threadRef,
    navigation,
    ...(canUseInspectorColumn
      ? {
          onOpenTerminal: (terminalId?: string) => {
            setInspectorTerminalId(terminalId);
            openInspectorMode("terminal");
          },
        }
      : {}),
  });
  const canShareWithGuest = useCanShareWithGuest(environmentId);
  const { totalCount: linkedPullRequests, hasOverflow: hasLinkedPullRequestOverflow } =
    gitMenu.linkedPullRequests;
  const hasSubagents = useThreadHasSubagents(threadRef);
  const openAgents = useCallback(() => {
    if (canUseInspectorColumn) toggleInspectorMode("agents");
    else navigation.push("ThreadAgents", threadRef);
  }, [canUseInspectorColumn, navigation, threadRef, toggleInspectorMode]);
  const hasDevin = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.availableEditors.includes("devin") === true,
  );
  const worktreePath = useAtomValue(environmentThreadDetails.worktreePathAtom(threadRef));
  // A thread bound for a worktree opens there or not at all, never in the project's own checkout.
  const requiresWorktreePath = useMemo(
    () =>
      projection === null ||
      projection.runs.findLast((run) => run.workspacePreparation !== undefined)
        ?.workspacePreparation?.type === "worktree",
    [projection],
  );
  const editorCwd = requiresWorktreePath ? (worktreePath ?? shell?.worktreePath ?? null) : cwd;
  const openInDevin = async () => {
    if (editorCwd === null || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      return;
    }
    const result = await runAtomCommand(
      appAtomRegistry,
      shellEnvironment.openInEditor,
      { environmentId, input: { cwd: editorCwd, editor: "devin" } },
      { reportFailure: false },
    );
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    void showAlert(
      m(msg`Open in ${{ editor: "Devin" }}`),
      errorDisplayMessage(error, m) ?? String(error),
    );
  };

  const canContinueElsewhere =
    canMoveThreads &&
    shell !== null &&
    !isProviderSubagent &&
    shell.handoff?.state !== "departed" &&
    shell.handoff?.state !== "departing";

  const sideChats = useAtomValue(environmentThreadShells.sideChatsAtom(threadRef));
  const pendingSideChats = sideChats.filter(resolveThreadRequest);
  const backgroundTasks = shell?.pendingBackgroundTasks ?? [];
  const hasComposer = !isProviderSubagent && !handoffClosesComposer;
  // Work waiting on the user always shows its own line; the toggle is for the rest.
  const canShowBackground =
    hasComposer && backgroundTasks.some((task) => task.needsUserAction !== true);
  const canShowSideChats = hasComposer && sideChats.length > pendingSideChats.length;
  const [accessory, setAccessory] = useState<"side-chats" | "background" | null>(null);
  if (
    (accessory === "side-chats" && !canShowSideChats) ||
    (accessory === "background" && !canShowBackground)
  ) {
    setAccessory(null);
  }
  // A refused message says to press Stop, which only the background line has.
  const refusedRunId = canShowBackground ? backgroundWorkRefusedRunId(shell) : null;
  const [seenRefusedRunId, setSeenRefusedRunId] = useState<string | null>(null);
  if (refusedRunId !== seenRefusedRunId) {
    setSeenRefusedRunId(refusedRunId);
    if (refusedRunId !== null) setAccessory("background");
  }
  const showBackgroundWork = useCallback(() => setAccessory("background"), []);
  const hideAccessory = useCallback(() => setAccessory(null), []);
  const activityMenuItems = [
    ...(canShowSideChats
      ? [
          {
            id: "thread-side-chats",
            title: m(msg("Side chats")),
            icon: "bubble.left.and.bubble.right",
            selected: accessory === "side-chats",
            onPress: () => {
              if (inspectorPreview === undefined) recordNitroClientViewGesture();
              setAccessory(accessory === "side-chats" ? null : "side-chats");
            },
          },
        ]
      : []),
    ...(canShowBackground
      ? [
          {
            id: "thread-background-work",
            title: m(msg("Background work")),
            icon: "terminal",
            selected: accessory === "background",
            onPress: () => {
              if (inspectorPreview === undefined) recordNitroClientViewGesture();
              setAccessory(accessory === "background" ? null : "background");
            },
          },
        ]
      : []),
  ];

  // apps/mobile reaches these from its command palette and the thread row; Nitro has no palette.
  const threadMenuItems = [
    ...activityMenuItems,
    ...(hasDevin && editorCwd !== null
      ? [
          {
            id: "thread-open-in-devin",
            title: m(msg`Open in ${{ editor: "Devin" }}`),
            icon: "desktopcomputer",
            ...(environmentLabel === undefined ? {} : { subtitle: environmentLabel }),
            disabled: !canOperate,
            onPress: () => void openInDevin(),
          },
        ]
      : []),
    ...(hasSubagents
      ? [
          {
            id: "thread-agents",
            title: m(msg("Agents")),
            icon: "person.2",
            onPress: openAgents,
          },
        ]
      : []),
    ...(linkedPullRequests > 0 && !hasLinkedPullRequestOverflow
      ? [
          {
            id: "thread-pull-requests",
            title: m(msg("Linked pull requests")),
            icon: "arrow.triangle.pull",
            subtitle: m(
              msg`${plural({ count: linkedPullRequests }, { other: part`${{ count: linkedPullRequests }} linked` })}`,
            ),
            onPress: () => navigation.push("ThreadPullRequests", threadRef),
          },
        ]
      : []),
    ...(canShareWithGuest
      ? [
          {
            id: "thread-share-guest",
            title: m(msg("Share with guest")),
            icon: "person.badge.plus",
            onPress: () => navigation.push("ThreadGuestShare", threadRef),
          },
        ]
      : []),
    ...(canMoveWorkspace
      ? [
          {
            id: "thread-move-workspace",
            title: m(msg("Move to project…")),
            icon: "folder",
            disabled: !threadRuntimeCanArchive(shell.runtime),
            onPress: () => navigation.push("ThreadWorkspace", { ...threadRef, mode: "project" }),
          },
        ]
      : []),
    ...(canContinueElsewhere
      ? [
          {
            id: "thread-handoff",
            title: m(msg("Continue on another machine")),
            icon: "arrow.up.right",
            disabled: !threadRuntimeCanArchive(shell.runtime),
            onPress: () => navigation.push("ThreadHandoff", threadRef),
          },
        ]
      : []),
  ];
  const serverBrowserEnabled = useServerBrowserEnabled(environmentId);
  const browserTabCount = useThreadServerBrowserTabCount({
    environmentId,
    threadId,
    enabled: serverBrowserEnabled,
  });
  const deviceSupportEnabled = useDeviceSupportEnabled(environmentId);
  const devicePreviewCount = useThreadDevicePreviewCount({
    environmentId,
    threadId,
    enabled: deviceSupportEnabled,
  });
  const openBrowserPreviewScreen = useOpenBrowserPreview(environmentId, threadId);
  const openBrowserPreview = () => {
    if (canUseInspectorColumn) toggleInspectorMode("browser");
    else openBrowserPreviewScreen();
  };
  const openDevicePreview = () => {
    if (canUseInspectorColumn) toggleInspectorMode("device");
    else navigation.push("ThreadDevicePreview", { environmentId, threadId });
  };
  const previewRevision =
    previewTarget === null
      ? ""
      : previewTarget.type === "localPreview"
        ? `local:${previewTarget.environmentId}:${previewTarget.url}`
        : previewTarget.type === "linkedThread"
          ? `linked:${previewTarget.viaEnvironmentId}:${previewTarget.environmentId}:${previewTarget.threadId}:${previewTarget.fromAgents ? "agents" : ""}`
          : `thread:${previewTarget.environmentId}:${previewTarget.threadId}:${previewTarget.fromAgents ? "agents" : ""}`;
  const shouldMountInspector =
    canUseInspector &&
    (canUseInspectorColumn || chosenInspectorMode !== null || split?.isInspectorVisible === true);
  const inspectorConfig: SplitInspectorConfig | null = !shouldMountInspector
    ? null
    : {
        active: activeInspectorMode,
        revision: `${cwd ?? ""}|${inspectorTerminalId ?? ""}|${previewRevision}`,
        panes: [
          ...(cwd === null
            ? []
            : [
                {
                  key: "files",
                  title: m(msg({ context: "screen title, workspace files" })`Files`),
                  render: () => (
                    <ThreadFilesInspectorPane
                      environmentId={environmentId}
                      threadId={threadId}
                      onSelectFile={(path) =>
                        navigation.push("ThreadFile", { environmentId, threadId, path })
                      }
                    />
                  ),
                },
              ]),
          {
            key: "git",
            title: m(msg({ context: "screen title" })`Git`),
            render: () => (
              <GitOverviewScreen
                inspector={{
                  environmentId,
                  threadId,
                  onReviewChanges: () => {
                    if (canUseInspectorColumn) {
                      openInspectorMode("review");
                    } else {
                      navigation.push("ThreadReview", { environmentId, threadId });
                    }
                  },
                }}
              />
            ),
          },
          {
            key: "review",
            title: m(msg({ context: "screen title, thread code review" })`Review`),
            render: () => (
              <ThreadReviewScreen
                inspector={{
                  environmentId,
                  threadId,
                  onMaximize: () => {
                    navigation.push("ThreadReview", { environmentId, threadId });
                  },
                }}
              />
            ),
          },
          {
            key: "terminal",
            title: m(msg({ context: "screen title" })`Terminal`),
            render: () => (
              <ThreadTerminalScreen
                inspector={{
                  environmentId,
                  threadId,
                  terminalId: inspectorTerminalId,
                  onSelectTerminalId: setInspectorTerminalId,
                  onMaximize: (activeTerminalId) => {
                    navigation.push("ThreadTerminal", {
                      environmentId,
                      threadId,
                      terminalId: activeTerminalId,
                    });
                  },
                  onClose: () => split?.hideInspector(),
                }}
              />
            ),
          },
          {
            key: "agents",
            title: m(msg("Agents")),
            render: () => (
              <ThreadInspectorPreviewContext.Provider
                value={canUseInspectorColumn ? openInspectorPreview : null}
              >
                <ThreadAgentsScreen
                  key={`${environmentId}:${threadId}`}
                  inspector={{ environmentId, threadId }}
                />
              </ThreadInspectorPreviewContext.Provider>
            ),
          },
          {
            key: "browser",
            title: m(msg({ context: "screen title" })`Browser`),
            headerShown: false,
            render: () => (
              <BrowserPreviewScreen
                inspector={{
                  environmentId,
                  threadId,
                  onClose: () => split?.hideInspector(),
                  onMaximize: (tabId) => {
                    navigation.push("ThreadBrowserPreview", {
                      environmentId,
                      threadId,
                      ...(tabId === null ? {} : { tabId }),
                    });
                  },
                }}
              />
            ),
          },
          {
            key: "device",
            title: m(msg({ context: "screen title" })`Devices`),
            headerShown: false,
            render: () => (
              <DevicePreviewScreen
                inspector={{
                  environmentId,
                  threadId,
                  onClose: () => split?.hideInspector(),
                  onMaximize: (deviceKey) => {
                    navigation.push("ThreadDevicePreview", {
                      environmentId,
                      threadId,
                      ...(deviceKey === null ? {} : { deviceKey }),
                    });
                  },
                }}
              />
            ),
          },
          ...(previewTarget === null
            ? []
            : [
                {
                  key: "preview",
                  title:
                    previewTarget.type === "localPreview"
                      ? m(msg({ context: "screen title" })`Browser`)
                      : (previewTarget.title ?? m(msg("Thread"))),
                  headerShown: previewTarget.type !== "localPreview",
                  render: () => {
                    if (previewTarget.type === "localPreview") {
                      return (
                        <LocalPreviewScreen
                          key={`${previewTarget.environmentId}:${previewTarget.url}`}
                          inspector={{
                            environmentId: previewTarget.environmentId,
                            url: previewTarget.url,
                            onClose: () => split?.hideInspector(),
                            onMaximize: (url) => {
                              navigation.push("ThreadLocalPreview", {
                                environmentId: previewTarget.environmentId,
                                url,
                              });
                            },
                          }}
                        />
                      );
                    }
                    if (previewTarget.type === "linkedThread") {
                      return (
                        <LinkedThreadScreen
                          key={`${previewTarget.viaEnvironmentId}:${previewTarget.environmentId}:${previewTarget.threadId}`}
                          inspector={{
                            viaEnvironmentId: previewTarget.viaEnvironmentId,
                            environmentId: previewTarget.environmentId,
                            threadId: previewTarget.threadId,
                            label: previewTarget.label,
                            ...(previewTarget.title === undefined
                              ? {}
                              : { title: previewTarget.title }),
                            ...(previewTarget.fromAgents
                              ? { onBackToAgents: () => openInspectorMode("agents") }
                              : {}),
                            onMaximize: () => {
                              navigation.push("LinkedThread", {
                                viaEnvironmentId: previewTarget.viaEnvironmentId,
                                environmentId: previewTarget.environmentId,
                                threadId: previewTarget.threadId,
                                label: previewTarget.label,
                                ...(previewTarget.title === undefined
                                  ? {}
                                  : { title: previewTarget.title }),
                              });
                            },
                          }}
                        />
                      );
                    }
                    return (
                      <ThreadScreen
                        key={`${previewTarget.environmentId}:${previewTarget.threadId}`}
                        inspectorPreview={{
                          environmentId: previewTarget.environmentId,
                          threadId: previewTarget.threadId,
                          title: previewTarget.title,
                          subtitle: "",
                          ...(previewTarget.fromAgents
                            ? { onBackToAgents: () => openInspectorMode("agents") }
                            : {}),
                          onMaximize: () => {
                            navigation.push("Thread", {
                              environmentId: previewTarget.environmentId,
                              threadId: previewTarget.threadId,
                              title: previewTarget.title,
                              subtitle: "",
                            });
                          },
                        }}
                      />
                    );
                  },
                },
              ]),
        ],
      };

  // apps/mobile shows these beside its floating working control; here they are header buttons.
  const headerActions = [
    ...(inspectorPreview === undefined
      ? [
          {
            id: "history",
            title: m(msg({ context: "button that lists recently opened threads" })`History`),
            systemImage: "clock.arrow.circlepath",
          },
        ]
      : []),
    ...(inspectorPreview?.onBackToAgents === undefined
      ? []
      : [
          {
            id: "back-to-agents",
            title: m(msg("Agents")),
            systemImage: "chevron.left",
          },
        ]),
    ...(inspectorPreview === undefined
      ? []
      : [
          {
            id: "maximize",
            title: m(msg("Expand")),
            systemImage: "arrow.up.left.and.arrow.down.right",
          },
        ]),
    ...(hostPressure === null
      ? []
      : [
          {
            id: "host-pressure",
            title: hostPressure.title,
            systemImage: "exclamationmark.triangle",
          },
        ]),
    ...(devicePreviewCount > 0 && inspectorPreview === undefined
      ? [
          {
            id: "devices",
            title: m(
              msg`${plural({ count: devicePreviewCount }, { "=1": "View device", other: part`View ${{ count: devicePreviewCount }} devices` })}`,
            ),
            systemImage: "iphone",
          },
        ]
      : []),
    ...(browserTabCount > 0 && inspectorPreview === undefined
      ? [
          {
            id: "browser",
            title: m(
              msg`${plural({ count: browserTabCount }, { "=1": "View browser", other: part`View ${{ count: browserTabCount }} browser tabs` })}`,
            ),
            systemImage: "globe",
          },
        ]
      : []),
    ...(cwd === null || inspectorPreview !== undefined
      ? []
      : [
          { id: "files", title: m(msg("Files")), systemImage: "folder" },
          ...(Platform.OS === "android"
            ? [
                {
                  id: "git",
                  title: m(msg({ context: "screen title" })`Git`),
                  systemImage: "arrow.triangle.branch",
                },
                {
                  id: "terminal",
                  title: m(msg({ context: "screen title" })`Terminal`),
                  systemImage: "terminal",
                },
              ]
            : []),
        ]),
    ...(canUseInspectorColumn && cwd === null
      ? [{ id: "inspector", title: m(msg("Toggle inspector")), systemImage: "sidebar.right" }]
      : []),
  ];

  // Held while equal, so a tool call's start and finish renders the timeline pane alone.
  const selectActivity = useMemo(
    () => (projection: ThreadStructure | null) => {
      if (projection === null) {
        return {
          latestRun: null,
          runlessWorkStartedAt: null,
          activeWorkStartedAt: null,
          providerSubagentStatus: null,
        };
      }
      const latestRun = deriveThreadActivityRun(projection, providers ?? undefined);
      const runtime = deriveThreadStructureRuntime(projection);
      const runlessWorkStartedAt = deriveRunlessWorkStartedAt(projection);
      return {
        latestRun,
        runlessWorkStartedAt,
        activeWorkStartedAt:
          resolveThreadWorkingStartedAt({ latestRun, runtime }) ?? runlessWorkStartedAt,
        providerSubagentStatus: deriveProviderSubagentStatus(projection),
      };
    },
    [providers],
  );
  const { latestRun, runlessWorkStartedAt, activeWorkStartedAt, providerSubagentStatus } =
    useAtomValue(environmentThreadDetails.structureValueAtom(threadRef, selectActivity));

  const providerSubagentProvider =
    isProviderSubagent && shell
      ? (providers?.find((candidate) => candidate.instanceId === shell.modelSelection.instanceId) ??
        null)
      : null;
  const providerSubagentModel =
    providerSubagentProvider && shell
      ? (providerSubagentProvider.models.find(
          (candidate) => candidate.slug === shell.modelSelection.model,
        ) ?? null)
      : null;

  const title = shell?.title ?? params.title;
  // A running git action shows here, like apps/mobile's progress toast.
  const subtitle =
    gitMenu.busy ??
    (syncingMessages
      ? m(msg("Syncing messages…"))
      : environmentLabel !== undefined
        ? `${projectTitle} · ${environmentLabel}`
        : projectTitle);
  const header = { title, subtitle };

  const sideChatsShown = accessory === "side-chats" ? sideChats : pendingSideChats;
  const openThreadReview = useCallback(() => {
    if (inspectorPreview === undefined) recordNitroClientViewGesture();
    if (canUseInspectorColumn) {
      openInspectorMode("review");
      return;
    }
    navigation.push("ThreadReview", { environmentId, threadId });
  }, [
    canUseInspectorColumn,
    environmentId,
    inspectorPreview,
    navigation,
    openInspectorMode,
    threadId,
  ]);
  const openThread = useCallback(
    (target: ScopedThreadRef, targetTitle: string) => {
      recordNitroClientViewGesture();
      const state = navigation.getState();
      if (
        inspectorPreview === undefined &&
        threadLinkStep(state.routes, state.index, target) === "pop"
      ) {
        navigation.goBack();
        return;
      }
      navigation.push("Thread", { ...target, title: targetTitle, subtitle: "" });
    },
    [inspectorPreview, navigation],
  );
  const toggleAgentsInspector = useCallback(() => {
    if (inspectorPreview === undefined) recordNitroClientViewGesture();
    toggleInspectorMode("agents");
  }, [inspectorPreview, toggleInspectorMode]);
  const runHandlersRef = useRef({ stop, resume });
  useLayoutEffect(() => {
    runHandlersRef.current = { stop, resume };
  });
  const stableStop = useCallback(() => runHandlersRef.current.stop(), []);
  const stableResume = useCallback(() => runHandlersRef.current.resume(), []);
  const composerApprovals =
    userInput === null ? (requests?.approvals ?? NO_APPROVALS) : NO_APPROVALS;
  const composerRun = useMemo(
    () => ({
      controls: runControls,
      userInput: approval === null ? userInput : null,
      approvals: composerApprovals,
      promptSuggestion: approval === null && userInput === null ? promptSuggestion : null,
      onStop: stableStop,
      onResume: stableResume,
      onBackgroundWorkRefusal: showBackgroundWork,
    }),
    [
      approval,
      composerApprovals,
      promptSuggestion,
      runControls,
      showBackgroundWork,
      stableResume,
      stableStop,
      userInput,
    ],
  );
  const statusPillsTraversal = useMemo(
    () => ({
      showLastRead: traversalControls.lastReadTarget !== null,
      onJumpToLastRead: handleJumpToLastRead,
      showStepButtons: traversalControls.showStepButtons,
      canStepPrevious: traversalControls.canStepPrevious,
      canStepNext: traversalControls.canStepNext,
      onStepPrevious: handleStepPrevious,
      onStepNext: handleStepNext,
      trailingAction: traversalControls.trailingAction,
      onScrollToEnd: handleScrollToEnd,
      onReturnToOrigin: handleReturnToOrigin,
    }),
    [
      handleJumpToLastRead,
      handleReturnToOrigin,
      handleScrollToEnd,
      handleStepNext,
      handleStepPrevious,
      traversalControls.canStepNext,
      traversalControls.canStepPrevious,
      traversalControls.lastReadTarget,
      traversalControls.showStepButtons,
      traversalControls.trailingAction,
    ],
  );
  const threadStatusPills = useMemo(
    () => (
      <ThreadStatusPills
        threadRef={threadRef}
        queuedCount={runControls.queuedCount}
        hasSubagents={hasSubagents}
        onOpenAgents={canUseInspectorColumn ? toggleAgentsInspector : undefined}
        traversal={statusPillsTraversal}
      />
    ),
    [
      canUseInspectorColumn,
      hasSubagents,
      runControls.queuedCount,
      statusPillsTraversal,
      threadRef,
      toggleAgentsInspector,
    ],
  );
  const composerBodyAccessory = useMemo(
    () => (
      <>
        {shell && missingWorkspace ? (
          <MissingWorkspaceCard thread={shell} workspace={missingWorkspace} />
        ) : null}
        {shell ? (
          <GoldStandardStatusCard
            threadRef={threadRef}
            shellInteractionMode={shell.interactionMode}
            isRunning={runControls.busy}
            hasAssistantReply={
              projection?.messages.some((message) => message.role === "assistant") ?? false
            }
          />
        ) : null}
        {shell ? <ThreadHandoffCard thread={shell} /> : null}
        {shell ? (
          <UsageLimitRecoveryCard
            key={shell.latestRun?.runId}
            thread={shell}
            environmentId={environmentId}
          />
        ) : null}
        {guestShare !== null ? (
          <ThreadGuestShareBar threadRef={threadRef} canOperateThread={canOperate} />
        ) : null}
        {sideChatsShown.length > 0 ? (
          <ThreadSideChatsRow
            sideChats={sideChatsShown}
            onClose={accessory === "side-chats" ? hideAccessory : null}
          />
        ) : null}
        {backgroundTasks.length > 0 ? (
          <BackgroundWorkLines
            threadRef={threadRef}
            canOperate={canOperate}
            showBackground={accessory === "background"}
            onClose={accessory === "background" ? hideAccessory : null}
          />
        ) : null}
        <ThreadInlineWorkflowCards threadRef={threadRef} />
        <PendingReviewComments threadRef={threadRef} onOpenReview={openThreadReview} />
        {inspectorPreview === undefined ? (
          <ThreadAutoReadReplies threadRef={threadRef} active={isViewingThread} />
        ) : null}
        <ReadAloudBar environmentId={environmentId} threadId={threadId} />
        {runningCaptain !== null && shell ? (
          <CaptainWorkerBar
            captainTitle={runningCaptain.title}
            onRemove={
              canOperate && canRemoveFromCaptain(shell.source, runningCaptain.id)
                ? () => void moveThreadToCaptain(threadRef, { from: runningCaptain.id })
                : undefined
            }
            onOpenCaptain={() =>
              openThread(
                { environmentId: runningCaptain.environmentId, threadId: runningCaptain.id },
                runningCaptain.title,
              )
            }
          />
        ) : null}
      </>
    ),
    [
      accessory,
      backgroundTasks.length,
      canOperate,
      openThread,
      runningCaptain,
      environmentId,
      guestShare,
      hideAccessory,
      inspectorPreview,
      isViewingThread,
      missingWorkspace,
      openThreadReview,
      runControls.busy,
      projection?.messages,
      shell,
      sideChatsShown,
      threadId,
      threadRef,
    ],
  );

  return (
    <ThreadInspectorPreviewContext.Provider
      value={canUseInspectorColumn ? openInspectorPreview : null}
    >
      {shouldMountInspector ? <SplitInspector config={inspectorConfig} /> : null}
      {/* Native keyboard avoidance: the composer (last child) rides the keyboard, the list gains inset. */}
      <KeyboardInset
        anchorsToEnd
        showsNativeScrollToEnd={false}
        onAttach={handleKeyboardInsetAttach}
        onScrollStateChange={handleScrollStateChange}
        layout={{ flex: 1 }}
        style={{ background: theme.screen }}
      >
        <NavigationBar
          minimization="automatic"
          title={{
            text: header.title,
            subtitle: header.subtitle,
            ...(titleMenu ? { menu: titleMenu } : {}),
          }}
          {...(inspectorPreview !== undefined
            ? { menu: { title: m(msg("More actions")), items: activityMenuItems } }
            : {
                menus: [
                  {
                    id: "git",
                    title: gitMenu.title,
                    icon: "point.topleft.down.curvedto.point.bottomright.up",
                    items: [...gitMenu.items, ...threadMenuItems],
                  },
                  ...(terminalMenuItems.length === 0
                    ? []
                    : [
                        {
                          id: "terminal",
                          title: m(msg("Terminal")),
                          icon: "terminal",
                          items: terminalMenuItems,
                        },
                      ]),
                ],
              })}
          {...(headerActions.length === 0
            ? {}
            : {
                actions: {
                  items: headerActions,
                  onSelect: (id) => {
                    if (inspectorPreview === undefined) recordNitroClientViewGesture();
                    if (id === "history") {
                      navigation.push("ThreadHistory", { environmentId, threadId });
                    } else if (id === "back-to-agents") {
                      inspectorPreview?.onBackToAgents?.();
                    } else if (id === "maximize") {
                      inspectorPreview?.onMaximize();
                    } else if (id === "host-pressure" && hostPressure !== null) {
                      showThreadHostPressureNote(hostPressure);
                    } else if (id === "devices") {
                      openDevicePreview();
                    } else if (id === "browser") {
                      openBrowserPreview();
                    } else if (id === "git") {
                      if (canUseInspector) toggleInspectorMode("git");
                      else navigation.push("GitOverview", { environmentId, threadId });
                    } else if (id === "terminal") {
                      if (canUseInspectorColumn) toggleInspectorMode("terminal");
                      else navigation.push("ThreadTerminal", { environmentId, threadId });
                    } else if (id === "inspector") {
                      toggleInspectorMode(activeInspectorMode);
                    } else if (id === "files") {
                      if (canUseInspector) toggleInspectorMode("files");
                      else navigation.push("ThreadFiles", { environmentId, threadId });
                    }
                  },
                },
              })}
        />
        <ThreadTimelinePane
          threadRef={threadRef}
          guestShare={guestShare}
          shellPreparing={shell?.runtime?.status === "preparing"}
          hasWorktree={shell?.worktreePath != null}
          syncingMessages={syncingMessages}
          latestRun={latestRun}
          runlessWorkStartedAt={runlessWorkStartedAt}
          activeWorkStartedAt={activeWorkStartedAt}
          workingThreads={counts.working}
          threadsNeedingYou={counts.needsYou}
          captainAsks={counts.asks}
          unreadWatermarkMs={traversalState.unreadWatermarkMs}
          hasSubagents={hasSubagents}
          cwd={cwd}
          canQuoteBase={hasComposer && canOperate}
          openAgents={openAgents}
          contentSidesLeft={contentSides.left}
          contentSidesRight={contentSides.right}
          keyboardInsetRef={keyboardInsetRef}
          scrollStateRef={scrollStateRef}
          traversalBridgeRef={timelineBridgeRef}
          onTraversalSnapshotChange={setTimelineSnapshot}
        />
        {inspectorPreview === undefined && serverBrowserEnabled ? (
          <ThreadBrowserFloat
            environmentId={environmentId}
            threadId={threadId}
            enabled={serverBrowserEnabled}
            onOpen={openBrowserPreview}
          />
        ) : null}
        {isProviderSubagent && shell ? (
          <ThreadProviderSubagentDock
            threadRef={threadRef}
            shell={shell}
            contentSides={contentSides}
            bottomInset={bottomInset}
            threadStatusPills={threadStatusPills}
            queuedCount={runControls.queuedCount}
            hasSubagents={hasSubagents}
            statusPillsTraversal={statusPillsTraversal}
            provider={providerSubagentProvider}
            modelLabel={
              providerSubagentModel?.name ?? formatModelSlugName(shell.modelSelection.model)
            }
            effortLabel={formatModelSelectionEffort(
              shell.modelSelection,
              providerSubagentProvider?.models,
            )}
            status={providerSubagentStatus}
            inspect={
              providerSubagentProvider?.driver === "antigravity"
                ? { environmentId, threadId }
                : null
            }
            onOpenParent={
              shell.lineage.parentThreadId === null
                ? null
                : () => openThread({ environmentId, threadId: shell.lineage.parentThreadId! }, "")
            }
          />
        ) : handoffClosesComposer && shell ? (
          <View
            layout={{
              position: "absolute",
              left: contentSides.left + 12,
              right: contentSides.right + 12,
              bottom: bottomInset + 8,
              gap: 6,
            }}
          >
            {threadStatusPills}
            <ThreadHandoffCard thread={shell} />
          </View>
        ) : (
          <ThreadComposerDock
            threadRef={threadRef}
            bottomInset={bottomInset}
            hasMessages={(projection?.messages.length ?? 0) > 0}
            workspaceMissing={missingWorkspace !== null}
            isCaptain={isCaptain}
            canOperate={canOperate}
            approval={approval}
            userInput={userInput}
            run={composerRun}
            threadStatusPills={threadStatusPills}
            queuedCount={runControls.queuedCount}
            hasSubagents={hasSubagents}
            statusPillsTraversal={statusPillsTraversal}
            bodyAccessory={composerBodyAccessory}
            onOpenThread={openThread}
          />
        )}
      </KeyboardInset>
    </ThreadInspectorPreviewContext.Provider>
  );
}

/**
 * Mounted inside `KeyboardInset` so live keyboard height and safe-area reads drive
 * `resolveMobileRequestDockPresentation` without re-rendering normal threads.
 */
function ThreadComposerDock(props: {
  readonly threadRef: ScopedThreadRef;
  readonly bottomInset: number;
  readonly hasMessages: boolean;
  readonly workspaceMissing: boolean;
  readonly isCaptain: boolean;
  readonly canOperate: boolean;
  readonly approval: Parameters<typeof PendingApprovalCard>[0]["approval"] | null;
  readonly userInput: NonNullable<Parameters<typeof Composer>[0]["run"]>["userInput"];
  readonly run: NonNullable<Parameters<typeof Composer>[0]["run"]>;
  readonly threadStatusPills: React.ReactNode;
  readonly queuedCount: number;
  readonly hasSubagents: boolean;
  readonly statusPillsTraversal: ThreadStatusPillsTraversalProps;
  readonly bodyAccessory: React.ReactNode;
  readonly onOpenThread: (threadRef: ScopedThreadRef, title: string) => void;
}) {
  const { threadRef, approval, userInput, isCaptain } = props;
  const shownCaptainRequest = useAtomValue(
    isCaptain && userInput === null
      ? shownCaptainRequestAtom(threadRef)
      : NO_SHOWN_CAPTAIN_REQUEST_ATOM,
  );
  const childApprovals = useAtomValue(childThreadApprovalsAtom(isCaptain ? null : threadRef));
  const [collapsedUserInput, setCollapsedUserInput] = useState<DockedUserInputCollapseState | null>(
    null,
  );
  const activeUserInputId = userInput?.requestId ?? null;
  const isPendingUserInputCollapsed = isDockedUserInputCollapsed(
    activeUserInputId,
    collapsedUserInput,
  );
  const hasCaptainRequest = shownCaptainRequest.request !== undefined;
  const hasChildApprovals = childApprovals.length > 0;
  const hasAnyPendingRequest =
    approval !== null || activeUserInputId !== null || hasCaptainRequest || hasChildApprovals;

  const { height: screenHeight } = useScreenSize();
  const topSafeInset = useSafeArea(
    ...(hasAnyPendingRequest ? DOCK_TOP_SAFE_EDGE : DOCK_NO_SAFE_EDGES),
  ).top;
  const keyboardHeight = useKeyboardInsetHeight(hasAnyPendingRequest);

  const dockPresentation = resolveMobileRequestDockPresentation({
    hasPendingApproval: approval !== null,
    hasPendingUserInput: activeUserInputId !== null,
    isPendingUserInputCollapsed,
    hasCaptainRequest,
    isCaptainRequestFolded: shownCaptainRequest.folded,
    hasChildApprovals,
    isComposerFullscreen: false,
    viewportHeight: screenHeight,
    topInset: topSafeInset,
    keyboardHeight,
  });
  const showTraversalPills = !dockPresentation.tuckTraversalControls;
  const statusPillsVisible = useHasVisibleThreadStatusPills({
    threadRef,
    queuedCount: props.queuedCount,
    hasSubagents: props.hasSubagents,
    traversal: props.statusPillsTraversal,
    enabled: hasAnyPendingRequest && showTraversalPills,
  });
  const hasVisibleTraversalAbove = showTraversalPills && statusPillsVisible;
  const handleUserInputCollapsedChange = useCallback(
    (collapsed: boolean) => {
      if (activeUserInputId === null) return;
      setCollapsedUserInput({ requestId: activeUserInputId, collapsed });
    },
    [activeUserInputId],
  );
  const accessory = useMemo(
    () => (
      <>
        {showTraversalPills ? props.threadStatusPills : null}
        {isCaptain ? (
          // The captain's own question takes the composer's place, so its threads' wait.
          userInput === null ? (
            <CaptainRequests
              threadRef={threadRef}
              hasTraversalAbove={hasVisibleTraversalAbove}
              onOpenThread={props.onOpenThread}
            />
          ) : null
        ) : (
          <ChildThreadApprovals
            threadRef={threadRef}
            hasTraversalAbove={hasVisibleTraversalAbove}
          />
        )}
        {props.bodyAccessory}
        {approval ? (
          <ScreenBoundScrollContainer aboveCardChrome={hasVisibleTraversalAbove ? 52 : 0}>
            <PendingApprovalCard
              key={approval.requestId}
              threadRef={threadRef}
              approval={approval}
              canOperate={props.canOperate}
            />
          </ScreenBoundScrollContainer>
        ) : null}
      </>
    ),
    [
      approval,
      hasVisibleTraversalAbove,
      isCaptain,
      props.bodyAccessory,
      props.canOperate,
      props.onOpenThread,
      props.threadStatusPills,
      showTraversalPills,
      threadRef,
      userInput,
    ],
  );

  return (
    <Composer
      threadRef={threadRef}
      bottomInset={props.bottomInset}
      hasMessages={props.hasMessages}
      workspaceMissing={props.workspaceMissing}
      run={props.run}
      accessory={accessory}
      hasBlockingAccessory={
        approval !== null || props.workspaceMissing || hasCaptainRequest || hasChildApprovals
      }
      hasDockedRequest={hasAnyPendingRequest}
      showOpaqueTrayBackdrop={dockPresentation.showOpaqueTrayBackdrop}
      userInputCollapsed={isPendingUserInputCollapsed}
      onUserInputCollapsedChange={handleUserInputCollapsedChange}
    />
  );
}

function ThreadProviderSubagentDock(props: {
  readonly threadRef: ScopedThreadRef;
  readonly shell: EnvironmentThreadShell;
  readonly contentSides: { readonly left: number; readonly right: number };
  readonly bottomInset: number;
  readonly threadStatusPills: React.ReactNode;
  readonly queuedCount: number;
  readonly hasSubagents: boolean;
  readonly statusPillsTraversal: ThreadStatusPillsTraversalProps;
  readonly provider: Parameters<typeof ProviderSubagentBar>[0]["provider"];
  readonly modelLabel: string;
  readonly effortLabel: string | null;
  readonly status: Parameters<typeof ProviderSubagentBar>[0]["status"];
  readonly inspect: Parameters<typeof ProviderSubagentBar>[0]["inspect"];
  readonly onOpenParent: (() => void) | null;
}) {
  const approvals = useAtomValue(childThreadApprovalsAtom(props.threadRef));
  const hasApprovals = approvals.length > 0;
  const subagentBarRef = useRef<ViewRef | null>(null);
  const [measuredBarHeight, setMeasuredBarHeight] = useState(0);
  const { height: screenHeight } = useScreenSize();
  const topSafeInset = useSafeArea(...(hasApprovals ? DOCK_TOP_SAFE_EDGE : DOCK_NO_SAFE_EDGES)).top;
  const keyboardHeight = useKeyboardInsetHeight(hasApprovals);
  const dockPresentation = resolveMobileRequestDockPresentation({
    hasPendingApproval: false,
    hasPendingUserInput: false,
    isPendingUserInputCollapsed: false,
    hasCaptainRequest: false,
    isCaptainRequestFolded: false,
    hasChildApprovals: hasApprovals,
    isComposerFullscreen: false,
    viewportHeight: screenHeight,
    topInset: topSafeInset,
    keyboardHeight,
  });
  const showTraversalPills = !dockPresentation.tuckTraversalControls;
  const statusPillsVisible = useHasVisibleThreadStatusPills({
    threadRef: props.threadRef,
    queuedCount: props.queuedCount,
    hasSubagents: props.hasSubagents,
    traversal: props.statusPillsTraversal,
    enabled: hasApprovals && showTraversalPills,
  });
  const hasVisibleTraversalAbove = showTraversalPills && statusPillsVisible;
  useEffect(() => {
    if (!hasApprovals) return;
    const frame = requestAnimationFrame(() => {
      const measured = subagentBarRef.current?.getFrame().height ?? 0;
      if (measured <= 0) return;
      const rounded = Math.ceil(measured);
      setMeasuredBarHeight((current) => (Math.abs(current - rounded) < 1 ? current : rounded));
    });
    return () => cancelAnimationFrame(frame);
  }, [hasApprovals, props.modelLabel, props.effortLabel, props.status, props.bottomInset]);
  const belowCardChromeHeight = hasApprovals
    ? props.bottomInset + 8 + (measuredBarHeight > 0 ? measuredBarHeight : 64) + 6
    : 0;
  const trayInnerLayout = useMemo(
    () => ({
      paddingLeft: props.contentSides.left + 12,
      paddingRight: props.contentSides.right + 12,
      paddingTop: 8,
      paddingBottom: Platform.OS === "android" && keyboardHeight > 0 ? 8 : props.bottomInset + 8,
      gap: 6,
    }),
    [props.contentSides.left, props.contentSides.right, keyboardHeight, props.bottomInset],
  );
  const floatingLayout = useMemo(
    () => ({
      position: "absolute" as const,
      left: props.contentSides.left + 12,
      right: props.contentSides.right + 12,
      bottom: props.bottomInset + 8,
    }),
    [props.contentSides.left, props.contentSides.right, props.bottomInset],
  );
  const opaqueTray = dockPresentation.showOpaqueTrayBackdrop;
  return (
    <DockedComposerBelowChromeContext value={belowCardChromeHeight}>
      <RequestDockTray
        opaque={opaqueTray}
        outerLayout={opaqueTray ? DOCK_OPAQUE_OUTER_LAYOUT : floatingLayout}
        innerLayout={opaqueTray ? trayInnerLayout : DOCK_FLOATING_INNER_LAYOUT}
      >
        {showTraversalPills ? props.threadStatusPills : null}
        <ThreadHandoffCard thread={props.shell} />
        <ChildThreadApprovals
          threadRef={props.threadRef}
          hasTraversalAbove={hasVisibleTraversalAbove}
        />
        <View ref={subagentBarRef}>
          <ProviderSubagentBar
            provider={props.provider}
            modelLabel={props.modelLabel}
            effortLabel={props.effortLabel}
            environmentId={props.threadRef.environmentId}
            status={props.status}
            inspect={props.inspect}
            onOpenParent={props.onOpenParent}
          />
        </View>
      </RequestDockTray>
    </DockedComposerBelowChromeContext>
  );
}

interface ThreadTimelinePaneProps {
  readonly threadRef: ScopedThreadRef;
  readonly guestShare: ReturnType<typeof useThreadGuestShare>;
  readonly shellPreparing: boolean;
  readonly hasWorktree: boolean;
  readonly syncingMessages: boolean;
  readonly latestRun: ThreadFeedLatestRun | null;
  readonly runlessWorkStartedAt: string | null;
  readonly activeWorkStartedAt: string | null;
  /** Threads this one runs that are at work now. */
  readonly workingThreads: number;
  /** Threads this captain runs that wait for the user. */
  readonly threadsNeedingYou: number;
  readonly captainAsks: boolean;
  readonly unreadWatermarkMs: number | null;
  readonly hasSubagents: boolean;
  readonly cwd: string | null;
  readonly canQuoteBase: boolean;
  readonly openAgents: () => void;
  readonly contentSidesLeft: number;
  readonly contentSidesRight: number;
  readonly keyboardInsetRef: React.RefObject<KeyboardInsetHandle | null>;
  readonly scrollStateRef: React.RefObject<KeyboardInsetScrollState>;
  readonly traversalBridgeRef: React.RefObject<NitroTimelineTraversalBridge | null>;
  readonly onTraversalSnapshotChange: (snapshot: NitroTimelineTraversalSnapshot) => void;
}

/**
 * Isolated timeline sibling so tool updates and fold/row toggles never re-render
 * ThreadScreen's NavigationBar, inspector pane closures, or Composer. Streamed assistant
 * and reasoning deltas stay inside their individual rows via assistantMessageTextAtom
 * and reasoningTextAtom.
 */
const ThreadTimelinePane = memo(function ThreadTimelinePane(props: ThreadTimelinePaneProps) {
  const {
    threadRef,
    guestShare,
    shellPreparing,
    hasWorktree,
    syncingMessages,
    latestRun,
    runlessWorkStartedAt,
    activeWorkStartedAt,
    workingThreads,
    threadsNeedingYou,
    captainAsks,
    unreadWatermarkMs,
    hasSubagents,
    cwd,
    canQuoteBase,
    openAgents,
    contentSidesLeft,
    contentSidesRight,
    keyboardInsetRef,
    scrollStateRef,
    traversalBridgeRef,
    onTraversalSnapshotChange,
  } = props;
  const projection =
    useAtomValue(environmentThreadDetails.quietThreadAtom(threadRef))?.projection ?? null;
  const { environmentId, threadId } = threadRef;
  const theme = useTheme();
  const m = useMessages();
  const locale = useLocale();
  const embedWidth = useTimelineEmbedWidth();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();

  const items = useAtomValue(
    environmentThreadDetails.isolatedTimelineVisibleTurnItemsAtom(threadRef),
  );
  const windowsHost =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment.platform.os ===
    "windows";
  const windowsDrivePaths = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.windowsDrivePaths,
  );
  const {
    hasMoreHistory,
    loading: historyLoading,
    error: historyError,
  } = useAtomValue(environmentThreadDetails.historyAtom(threadRef));
  const threadError = useAtomValue(environmentThreadDetails.errorAtom(threadRef));
  const loadError =
    projection === null && threadError !== null ? threadErrorText(threadError, m) : null;
  const toolCallVisibility = useAtomValue(preferencesAtom, (p) => p.toolCallVisibility);
  const foldBackgroundUpdates = useAtomValue(preferencesAtom, (p) => p.foldBackgroundUpdates);
  const openAtLastUserMessage = useAtomValue(
    preferencesAtom,
    (p) => p.openThreadsAtLastUserMessage,
  );
  const childThreadInputs = useAtomValue(environmentThreadShells.childThreadInputsAtom(threadRef));
  const pendingGuestMessages = useMemo(
    () => guestShare?.messages.filter((message) => message.status === "pending") ?? [],
    [guestShare],
  );
  const lifecycle = useThreadLifecycle(threadRef);
  const [feedCache] = useState(() => acquireThreadFeedCache(threadRef));
  const [foldExpansionState, setFoldExpansionState] = useState(INITIAL_RUN_FOLD_EXPANSION_STATE);
  const [foldExpansion] = useState(() =>
    createRunFoldExpansionController({
      loadAnchor: async (workAnchorId) => {
        const result = await runAtomCommand(
          appAtomRegistry,
          threadEnvironment.loadEarlierHistory,
          {
            environmentId: threadRef.environmentId,
            input: { threadId: threadRef.threadId, workAnchorId },
          },
          { reportFailure: false },
        );
        return result._tag === "Success" && result.value._tag !== "error";
      },
      onStateChange: setFoldExpansionState,
    }),
  );
  useEffect(() => {
    foldExpansion.activate();
    return () => foldExpansion.dispose();
  }, [foldExpansion]);
  const [previousLatestRun, setPreviousLatestRun] = useState(latestRun);
  if (previousLatestRun !== latestRun) {
    setPreviousLatestRun(latestRun);
    if (latestRun && previousLatestRun) {
      foldExpansion.latestRunChanged(previousLatestRun, latestRun);
    }
  }
  const { expandedRuns, failedAnchorsByRun } = foldExpansionState;
  const threadKey = scopedThreadKey(threadRef);
  const jump = useSyncExternalStore(subscribeThreadMessageJump, () =>
    pendingThreadMessageJump(threadKey),
  );
  const jumpId = jump?.messageId ?? null;
  const [localTraversalJump, setLocalTraversalJump] = useState<{
    readonly messageId: MessageId;
    readonly from: number;
  } | null>(null);
  const activeJumpId = jumpId ?? localTraversalJump?.messageId ?? null;
  const [jumpAnchor, setJumpAnchor] = useState<JumpAnchor | null>(null);
  const revealedMessageId = activeJumpId ?? jumpAnchor?.sourceId ?? null;
  const rowSummariesRef = useRef<ReadonlyArray<NitroTimelineRowSummary>>([]);
  const lastSnapshotRef = useRef<NitroTimelineTraversalSnapshot | null>(null);
  const landedStepRowKeyRef = useRef<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(new Set());
  const [expandedRows, setExpandedRows] = useState<ReadonlySet<string>>(new Set());
  // Latched from the first rows: the user message the thread opens at, or null for its end.
  const [openAnchorKey, setOpenAnchorKey] = useState<string | null | undefined>(() =>
    openAtLastUserMessage ? undefined : null,
  );
  const [rows] = useState(
    () =>
      new ListDataSource<Rows>({
        isContentEqualByType: {
          ...(Object.fromEntries(ENTRY_CELL_TYPES.map((type) => [type, sameEntryRow])) as Record<
            EntryCellType,
            typeof sameEntryRow
          >),
          history: sameHistoryRow,
          worktreeSetup: sameWorktreeSetupRow,
          pendingGuest: samePendingGuestRow,
          captainStatus: sameCaptainStatusRow,
          mergeBack: () => true,
          lifecycle: (left, right) => left.data.lifecycle === right.data.lifecycle,
        },
      }),
  );

  const pendingMessage = useAtomValue(threadPendingMessageAtom(scopedThreadKey(threadRef)));
  const queuedCount = useAtomValue(environmentThreadDetails.queuedCountAtom(threadRef));
  // A message on its way is already taking the merged context along.
  const sendsInFlight = useAtomValue(threadSendsInFlightAtom(scopedThreadKey(threadRef)));
  const mergeBackPending =
    queuedCount === 0 &&
    pendingMessage === null &&
    sendsInFlight === 0 &&
    hasPendingMergeBack(threadId, projection?.contextTransfers);
  const outboxEntry = useMemo(
    () => (pendingMessage === null ? null : pendingMessageEntry(pendingMessage)),
    [pendingMessage],
  );
  const userMessages = useMemo(
    () =>
      items.flatMap((row) =>
        row.item.type === "user_message"
          ? [
              {
                id: row.item.messageId,
                createdAt: DateTime.formatIso(row.item.startedAt ?? row.item.updatedAt),
              },
            ]
          : [],
      ),
    [items],
  );
  // The outbox retires its stand-in once the thread list counts the message, which lands before
  // this thread's own detail does; keep showing it until the detail lists a message too.
  const listsMessage = userMessages.length > 0;
  const [heldEntry, setHeldEntry] = useState(outboxEntry);
  if (listsMessage ? heldEntry !== null : outboxEntry !== null && heldEntry !== outboxEntry) {
    setHeldEntry(listsMessage ? null : outboxEntry);
  }
  const pendingEntry = listsMessage ? null : (outboxEntry ?? heldEntry);
  const retryablePreparation = useMemo(
    () =>
      projection !== null &&
      workspacePreparationRetryRunIds(projection.runs, projection.turnItems).size > 0,
    [projection],
  );
  const { visible: worktreeSetupSnapshot } = useWorktreeSetup({
    environmentId,
    threadId,
    preparing: latestRun?.status === "preparing" || shellPreparing,
    hasWorktree,
    retryablePreparation,
    runs: projection?.runs ?? [],
    userMessages,
  });
  const setupTurnStarted = latestRun?.startedAt != null;
  const worktreeSetupProps = useMemo<WorktreeSetupCardProps | null>(
    () =>
      worktreeSetupSnapshot === null
        ? null
        : {
            environmentId,
            snapshot: worktreeSetupSnapshot,
            turnStarted: setupTurnStarted,
            onCancel: () =>
              void runAtomCommand(
                appAtomRegistry,
                vcsEnvironment.cancelWorktreeSetup,
                { environmentId, input: { threadId } },
                { reportFailure: false },
              ),
            onWorkLocally: null,
          },
    [worktreeSetupSnapshot, setupTurnStarted, environmentId, threadId],
  );
  const preparingWorktree =
    worktreeSetupProps === null && (latestRun?.status === "preparing" || shellPreparing);

  useEffect(() => {
    syncWorktreeSetupDetails(worktreeSetupProps);
  }, [worktreeSetupProps]);

  const prewarmedEntriesRef = useRef<{
    readonly environmentId: string;
    readonly threadId: string;
    readonly embedWidth: number;
    readonly theme: Theme;
    readonly m: MessageResolver;
    readonly typographyKey: string;
    readonly windowsDrivePaths: boolean | undefined;
    readonly entries: ReadonlyMap<string, string>;
  } | null>(null);

  // The native List owns its rows outside React; the feed builder reuses its unchanged prefix.
  useEffect(() => {
    const captain = projection?.thread.captain ?? null;
    const shownItems = selectCaptainConversation(items, captain);
    const working = activeWorkStartedAt !== null || threadFeedRunIsUnsettled(latestRun);
    const captainLine =
      captain === null
        ? null
        : captainStatus(
            {
              rows: items,
              shown: shownItems,
              sending: false,
              working,
              counts: { asks: captainAsks, needsYou: threadsNeedingYou, working: workingThreads },
            },
            m,
          );
    const feed = buildThreadFeed(shownItems, {
      ...(projection ? { attempts: projection.attempts, nodes: projection.nodes } : {}),
      cache: feedCache,
      resolve: m,
      locale,
    });
    const runlessWorkActive = runlessWorkStartedAt !== null;
    const presented = deriveThreadFeedPresentation(
      feed,
      latestRun,
      expandedRuns,
      expandedGroups,
      // A captain's turns are hidden, so its status row stands in for the feed's working row.
      captain !== null || (worktreeSetupProps !== null && !setupTurnStarted)
        ? null
        : activeWorkStartedAt,
      captain === null && runlessWorkActive,
      feedCache,
      {
        toolCallVisibility,
        foldBackgroundUpdates,
        revealedMessageId,
        windowsHost,
        cutOffRun: cutOffRun(hasMoreHistory ? items[0]?.item : undefined, projection?.runs ?? []),
        hasSubagents,
        environmentId,
        childThreadInputs,
      },
      m,
      locale,
    );
    foldExpansion.syncPresentedFolds(presented);
    const unsettledRunId = threadFeedRunIsUnsettled(latestRun) ? latestRun.runId : null;
    const failedRunIds = failedFeedRunIds(feed, latestRun, feedCache);
    const terminalAnswers = terminalAnswerIds(feed);
    const captainMessageSeparators = deriveCaptainMessageSeparators({
      isCaptain: captain !== null,
      rows: presented,
      unreadWatermarkMs,
    });
    const showSetupFoldChip =
      worktreeSetupProps !== null &&
      worktreeSetupHandedOff(worktreeSetupProps) &&
      worktreeSetupProps.snapshot.phase === "running";
    const setupFoldRowId = showSetupFoldChip
      ? presented.find((entry) => entry.type === "run-fold" && entry.workingSince !== undefined)?.id
      : undefined;
    const setupAnchorIndex = resolveWorktreeSetupAnchorIndex(
      presented,
      worktreeSetupProps !== null && worktreeSetupHandedOff(worktreeSetupProps)
        ? worktreeSetupProps.snapshot
        : null,
    );

    const toRow = (
      entry: ThreadFeedEntry,
      previous: ThreadFeedEntry | undefined,
    ): ListItem<Rows> => {
      const message = entry.type === "message" ? entry.message : null;
      const continuesSteer =
        message !== null &&
        message.role === "user" &&
        previous?.type === "message" &&
        resolveUserMessageGrouping(message, previous.message, undefined).continuesSteer;
      const showAssistantMeta =
        message !== null &&
        message.role === "assistant" &&
        terminalAnswers.has(message.id) &&
        !feedReplyIsInProgress(message, { unsettledRunId, runlessWorkActive }) &&
        !(message.runId !== null && failedRunIds.has(message.runId));
      const compactionActive =
        entry.type === "activity-group" &&
        isContextCompactionActivityGroup(entry) &&
        unsettledRunId !== null &&
        entry.runId === unsettledRunId &&
        entry.activities[0]?.projectedItem.item.status === "running";
      const captainSeparator = captainMessageSeparators.get(entry.id);
      return {
        type: entryCellType(entry),
        key: entry.id,
        data: {
          entry,
          expandedRowIds: expandedIdsForEntry(entry, expandedRows),
          showAssistantMeta,
          ...(continuesSteer ? { continuesSteer } : {}),
          ...(captainSeparator !== undefined ? { captainSeparator } : {}),
          compactionActive,
          foldLoadFailed: isRunFoldLoadFailed(entry, failedAnchorsByRun),
          dimmed: syncingMessages,
          ...(entry.id === setupFoldRowId ? { worktreeSetupFold: worktreeSetupProps } : {}),
        },
      };
    };

    const listed: Array<ListItem<Rows>> = [];
    for (let index = 0; index < presented.length; index += 1) {
      // The worktree setup card sits between two messages, so the second starts a group of its own.
      listed.push(
        toRow(presented[index]!, index - 1 === setupAnchorIndex ? undefined : presented[index - 1]),
      );
      if (index === setupAnchorIndex && (worktreeSetupProps !== null || preparingWorktree)) {
        listed.push({
          type: "worktreeSetup",
          key: `worktree-setup:${threadId}`,
          data: { setup: worktreeSetupProps, chipCarried: setupFoldRowId !== undefined },
        });
      }
    }
    if (setupAnchorIndex < 0 && (worktreeSetupProps !== null || preparingWorktree)) {
      listed.push({
        type: "worktreeSetup",
        key: `worktree-setup:${threadId}`,
        data: { setup: worktreeSetupProps, chipCarried: setupFoldRowId !== undefined },
      });
    }
    if (pendingEntry !== null && presented.length === 0) {
      listed.unshift({
        type: "user-message",
        key: pendingEntry.id,
        data: {
          entry: pendingEntry,
          expandedRowIds: NO_EXPANDED_ROWS,
          showAssistantMeta: false,
          compactionActive: false,
        },
      });
      if (loadError !== null) {
        listed.splice(1, 0, {
          type: "history",
          key: "load-error",
          data: {
            loading: false,
            error: `${m(msg("Could not load conversation"))}\n${loadError}`,
            hasMore: false,
          },
        });
      }
    }
    if (hasMoreHistory || historyError !== null) {
      listed.unshift({
        type: "history",
        key: "history",
        data: {
          loading: historyLoading,
          error: historyError === null ? null : threadErrorText(historyError, m),
          hasMore: hasMoreHistory,
        },
      });
    }
    if (mergeBackPending) {
      listed.push({ type: "mergeBack", key: `merge-back:${threadId}`, data: null });
    }
    for (const pending of pendingGuestMessages) {
      listed.push({
        type: "pendingGuest",
        key: `pending-guest:${pending.id}`,
        data: {
          guestName: guestShare?.guestName ?? m(msg("Guest")),
          message: pending,
        },
      });
    }
    if (captainLine !== null) {
      listed.push({
        type: "captainStatus",
        key: `captain-status:${threadId}`,
        data: {
          kind: captainLine.kind,
          needsYou: captainLine.kind === "threads" && captainLine.needsYou,
          text: captainStatusText(captainLine, m),
        },
      });
    }
    if (lifecycle !== null && projection !== null) {
      listed.push({
        type: "lifecycle",
        key: `lifecycle:${threadId}`,
        data: { threadRef, lifecycle },
      });
    }

    const rowSummaries: NitroTimelineRowSummary[] = listed.map((item, index) => {
      if (item.data !== null && typeof item.data === "object" && "entry" in item.data) {
        const entry = (item.data as TimelineRow).entry;
        const traversable = extractTraversableThreadItemSummary(entry);
        const itemId =
          traversable?.itemId ??
          (entry.type === "message"
            ? entry.message.id
            : entry.type === "sent-message" ||
                entry.type === "mcp-app" ||
                entry.type === "html-render"
              ? entry.itemId
              : null);
        return { index, key: item.key, itemId, traversable };
      }
      return { index, key: item.key, itemId: null, traversable: null };
    });
    rowSummariesRef.current = rowSummaries;
    const nextTraversableItems = collectTraversableThreadItems(presented);
    const prevSnapshot = lastSnapshotRef.current;
    const hasHistoryError = historyError !== null;
    if (
      prevSnapshot === null ||
      prevSnapshot.hasMoreHistory !== hasMoreHistory ||
      prevSnapshot.historyLoading !== historyLoading ||
      prevSnapshot.hasHistoryError !== hasHistoryError ||
      prevSnapshot.rowSummaries.length !== rowSummaries.length ||
      prevSnapshot.rowSummaries.some(
        (row, idx) =>
          row.key !== rowSummaries[idx]?.key || row.itemId !== rowSummaries[idx]?.itemId,
      ) ||
      prevSnapshot.traversableItems.length !== nextTraversableItems.length ||
      prevSnapshot.traversableItems.some(
        (item, idx) =>
          item.itemId !== nextTraversableItems[idx]?.itemId ||
          item.rowId !== nextTraversableItems[idx]?.rowId ||
          item.createdAtMs !== nextTraversableItems[idx]?.createdAtMs,
      )
    ) {
      const nextSnapshot: NitroTimelineTraversalSnapshot = {
        rowSummaries,
        traversableItems: nextTraversableItems,
        hasMoreHistory,
        historyLoading,
        hasHistoryError,
      };
      lastSnapshotRef.current = nextSnapshot;
      onTraversalSnapshotChange(nextSnapshot);
    }

    const lastUserMessage = listed.findLast((item) => item.type === "user-message");
    // Setup and pending rows can arrive before the feed; only its own rows decide the anchor.
    if (openAnchorKey === undefined && presented.length > 0) {
      const anchor = openAtLastUserMessage ? lastUserMessage : undefined;
      // oxlint-disable-next-line react/set-state-in-effect -- The feed is built here for the native List; its first rows decide the opening anchor once.
      setOpenAnchorKey(anchor?.key ?? null);
      // The anchor reaches the list before its first rows, so it never paints the end first.
      if (anchor) return;
    } else if (
      typeof openAnchorKey === "string" &&
      lastUserMessage !== undefined &&
      lastUserMessage.key !== openAnchorKey
    ) {
      // A message sent after opening takes the anchor, so its turn comes into view.
      setOpenAnchorKey(lastUserMessage.key);
    }
    if (activeJumpId !== null) {
      const step = threadMessageJumpStep({
        sourceId: activeJumpId,
        feed,
        presented,
        latestRun,
        display: { toolCallVisibility, foldBackgroundUpdates, hasSubagents },
      });
      if (step._tag === "show") {
        const { id: key } = step.entry;
        setOpenAnchorKey(null);
        if (jumpId === null && localTraversalJump !== null) {
          const targetIndex = listed.findIndex((item) => item.key === key);
          const targetFrom = localTraversalJump.from;
          setJumpAnchor(null);
          setLocalTraversalJump(null);
          queueMicrotask(() => {
            keyboardInsetRef.current?.scrollToItem(targetIndex, key, targetFrom, false);
          });
        } else {
          setJumpAnchor((previous) => ({
            type: entryCellType(step.entry),
            key,
            // The list only moves for a changed anchor, so a repeated jump to one row must differ.
            alignment: previous?.key === key && previous.alignment === 0 ? 0.001 : 0,
            sourceId: activeJumpId,
            lastUserMessageKey: lastUserMessage?.key,
          }));
          finishThreadMessageJump(threadKey);
        }
      } else if (step._tag === "unfold") {
        foldExpansion.toggle(step.fold.runId, step.fold.deferredWorkItemIds);
      } else if (step._tag === "load" && (projection === null || historyLoading)) {
        // The rows that arrive run this again.
      } else if (
        step._tag === "load" &&
        historyError === null &&
        (hasMoreHistory || items.some((row) => row.item.deferredWork?.deferredTurn === true))
      ) {
        void runAtomCommand(appAtomRegistry, threadEnvironment.loadEarlierHistory, {
          environmentId,
          input: { threadId, throughEntryId: activeJumpId },
        });
      } else if (jumpId !== null) {
        finishThreadMessageJump(threadKey);
      } else {
        setLocalTraversalJump(null);
      }
    } else if (jumpAnchor !== null && lastUserMessage?.key !== jumpAnchor.lastUserMessageKey) {
      // A sent message takes the view back from the jump.
      setJumpAnchor(null);
      if (openAtLastUserMessage && lastUserMessage) setOpenAnchorKey(lastUserMessage.key);
    }
    // Retaining row versions alone still queues a UIKit snapshot.
    let cancelled = false;
    let prewarmTimer: ReturnType<typeof setTimeout> | undefined;
    const schedulePrewarm = () => {
      if (embedWidth <= 0) return;
      // Defer markdown prewarm past the push animation so JS link scans don't compete with open.
      prewarmTimer = setTimeout(() => {
        if (cancelled) return;
        const typographyKey = appAtomRegistry.get(appearanceTypographyAtom).key;
        const previous = prewarmedEntriesRef.current;
        const previousEntries =
          previous !== null &&
          previous.environmentId === environmentId &&
          previous.threadId === threadId &&
          previous.embedWidth === embedWidth &&
          previous.theme === theme &&
          previous.m === m &&
          previous.typographyKey === typographyKey &&
          previous.windowsDrivePaths === windowsDrivePaths
            ? previous.entries
            : null;
        const nextEntries = new Map<string, string>();
        let prewarmed = 0;
        for (let index = presented.length - 1; index >= 0 && prewarmed < 32; index -= 1) {
          const entry = presented[index]!;
          const text =
            entry.type === "message" &&
            entry.message.role === "assistant" &&
            !entry.message.streaming
              ? entry.message.text
              : entry.type === "sent-message"
                ? entry.text
                : null;
          if (text === null || text.trim().length === 0) continue;
          nextEntries.set(entry.id, text);
          prewarmed += 1;
          if (previousEntries?.get(entry.id) !== text) {
            prewarmMarkdown(markdownWithCodexArtifactTemplateNames(text, m), theme, m, {
              splitImages: true,
              width: embedWidth,
              windowsDrivePaths,
            });
          }
        }
        prewarmedEntriesRef.current = {
          environmentId,
          threadId,
          embedWidth,
          theme,
          m,
          typographyKey,
          windowsDrivePaths,
          entries: nextEntries,
        };
      }, 450);
    };
    if (
      rows.itemCount !== listed.length ||
      listed.some((item, index) => {
        const previous = rows.getItem(index);
        if (previous.type !== item.type || previous.key !== item.key) return true;
        if (previous.type === "history" || item.type === "history") {
          return (
            previous.type !== "history" ||
            item.type !== "history" ||
            !sameHistoryRow(previous, item)
          );
        }
        if (previous.type === "worktreeSetup" || item.type === "worktreeSetup") {
          return (
            previous.type !== "worktreeSetup" ||
            item.type !== "worktreeSetup" ||
            !sameWorktreeSetupRow(previous, item)
          );
        }
        if (previous.type === "pendingGuest" || item.type === "pendingGuest") {
          return (
            previous.type !== "pendingGuest" ||
            item.type !== "pendingGuest" ||
            !samePendingGuestRow(previous, item)
          );
        }
        if (previous.type === "captainStatus" || item.type === "captainStatus") {
          return (
            previous.type !== "captainStatus" ||
            item.type !== "captainStatus" ||
            !sameCaptainStatusRow(previous, item)
          );
        }
        if (previous.type === "mergeBack" || item.type === "mergeBack") return false;
        if (previous.type === "lifecycle" || item.type === "lifecycle") {
          return (
            previous.type !== "lifecycle" ||
            item.type !== "lifecycle" ||
            previous.data.lifecycle !== item.data.lifecycle
          );
        }
        return !sameEntryRow(previous, item);
      })
    ) {
      if (rows.itemCount > 0 && isListScrolling()) {
        void waitForScrollIdle().then(() => {
          if (!cancelled) {
            rows.replaceData(listed);
            schedulePrewarm();
          }
        });
        return () => {
          cancelled = true;
          if (prewarmTimer !== undefined) clearTimeout(prewarmTimer);
        };
      }
      rows.replaceData(listed);
    }
    schedulePrewarm();
    return () => {
      cancelled = true;
      if (prewarmTimer !== undefined) clearTimeout(prewarmTimer);
    };
  }, [
    activeWorkStartedAt,
    workingThreads,
    threadsNeedingYou,
    captainAsks,
    unreadWatermarkMs,
    embedWidth,
    environmentId,
    expandedGroups,
    expandedRows,
    expandedRuns,
    failedAnchorsByRun,
    feedCache,
    foldExpansion,
    guestShare?.guestName,
    hasMoreHistory,
    childThreadInputs,
    hasSubagents,
    historyError,
    historyLoading,
    items,
    jumpAnchor,
    jumpId,
    activeJumpId,
    localTraversalJump,
    keyboardInsetRef,
    onTraversalSnapshotChange,
    openAnchorKey,
    openAtLastUserMessage,
    latestRun,
    lifecycle,
    loadError,
    locale,
    m,
    mergeBackPending,
    pendingEntry,
    pendingGuestMessages,
    preparingWorktree,
    projection,
    revealedMessageId,
    rows,
    runlessWorkStartedAt,
    setupTurnStarted,
    syncingMessages,
    theme,
    threadId,
    threadKey,
    threadRef,
    toolCallVisibility,
    foldBackgroundUpdates,
    windowsDrivePaths,
    windowsHost,
    worktreeSetupProps,
  ]);

  useLayoutEffect(() => {
    const loadEarlier = () => {
      if (historyLoading || !hasMoreHistory) return;
      void runAtomCommand(appAtomRegistry, threadEnvironment.loadEarlierHistory, {
        environmentId,
        input: { threadId },
      });
    };
    const bridge: NitroTimelineTraversalBridge = {
      readRows: () => rowSummariesRef.current,
      clearLandedStep: () => {
        landedStepRowKeyRef.current = null;
      },
      loadEarlier,
      jumpToItem: (itemId, from) => {
        landedStepRowKeyRef.current = null;
        const found = rowSummariesRef.current.find(
          (row) => row.itemId === itemId || row.key === itemId,
        );
        if (found) {
          setOpenAnchorKey(null);
          setJumpAnchor(null);
          keyboardInsetRef.current?.scrollToItem(found.index, found.key, from, false);
          return;
        }
        setLocalTraversalJump({ messageId: MessageId.make(itemId), from });
      },
      step: (direction) => {
        const currentRows = rowSummariesRef.current;
        const candidates = currentRows.filter((row) => row.traversable !== null);
        if (candidates.length === 0) return;
        const currentScroll = scrollStateRef.current;
        const landedKey = landedStepRowKeyRef.current;
        const landedIndex =
          landedKey !== null ? currentRows.findIndex((row) => row.key === landedKey) : -1;
        const topIndex =
          currentScroll.topVisibleKey.length > 0
            ? currentRows.findIndex((row) => row.key === currentScroll.topVisibleKey)
            : Math.trunc(currentScroll.topVisibleIndex);

        if (direction === "previous") {
          let target: NitroTimelineRowSummary | undefined;
          if (landedIndex >= 0) {
            target = candidates.findLast((row) => row.index < landedIndex);
          } else if (
            topIndex >= 0 &&
            currentScroll.topVisibleFrom > 0 &&
            currentRows[topIndex]?.traversable !== null
          ) {
            target = currentRows[topIndex];
          } else if (topIndex >= 0) {
            target = candidates.findLast((row) => row.index < topIndex);
          } else if (currentScroll.atEnd) {
            target = candidates.at(-1);
          }
          if (target) {
            landedStepRowKeyRef.current = target.key;
            setOpenAnchorKey(null);
            setJumpAnchor(null);
            keyboardInsetRef.current?.scrollToItem(target.index, target.key, 0, true);
          } else if (hasMoreHistory && !historyLoading) {
            loadEarlier();
          } else if (!hasMoreHistory && !currentScroll.atStart && currentRows.length > 0) {
            landedStepRowKeyRef.current = null;
            setOpenAnchorKey(null);
            setJumpAnchor(null);
            keyboardInsetRef.current?.scrollToItem(0, currentRows[0]?.key ?? "", 0, true);
          }
          return;
        }

        if (currentScroll.atEnd) return;
        const baselineIndex = landedIndex >= 0 ? landedIndex : topIndex;
        const nextTarget =
          baselineIndex >= 0 ? candidates.find((row) => row.index > baselineIndex) : undefined;
        if (nextTarget) {
          landedStepRowKeyRef.current = nextTarget.key;
          setOpenAnchorKey(null);
          setJumpAnchor(null);
          keyboardInsetRef.current?.scrollToItem(nextTarget.index, nextTarget.key, 0, true);
        } else {
          landedStepRowKeyRef.current = null;
          setOpenAnchorKey(null);
          setJumpAnchor(null);
          keyboardInsetRef.current?.scrollToEnd(true);
        }
      },
    };
    traversalBridgeRef.current = bridge;
    return () => {
      if (traversalBridgeRef.current === bridge) {
        traversalBridgeRef.current = null;
      }
    };
  }, [
    environmentId,
    hasMoreHistory,
    historyLoading,
    keyboardInsetRef,
    scrollStateRef,
    threadId,
    traversalBridgeRef,
  ]);

  const workRowCopyRef = useRef<WorkRowCopyCoordinator | null>(null);
  useEffect(() => () => workRowCopyRef.current?.cancel(), []);
  useEffect(
    () => navigation.addListener("blur", () => workRowCopyRef.current?.cancel()),
    [navigation],
  );
  useEffect(() => subscribeClipboardWriteStart(() => workRowCopyRef.current?.cancel()), []);

  const quoteLocked = useComposerQuoteLocked(threadRef);
  const canQuote = canQuoteBase && !quoteLocked;

  const actions = useMemo<TimelineActions>(
    () => ({
      threadRef,
      workspaceRoot: cwd,
      windowsDrivePaths,
      canQuote,
      canQuoteBase,
      onQuote: (citation) => {
        recordNitroClientViewGesture();
        insertComposerCitation(threadRef, citation);
      },
      copyWorkRow: (request, onCopied) => {
        recordNitroClientViewGesture();
        let coordinator = workRowCopyRef.current;
        if (coordinator === null) {
          coordinator = createWorkRowCopyCoordinator({ onCopyStart: notifyClipboardWriteStart });
          workRowCopyRef.current = coordinator;
        }
        void coordinator.copy({
          ...request,
          resolve: mNow,
          fetchTurnItem: async (input, signal) => {
            const atom = orchestrationEnvironment.turnItem({ environmentId, input });
            const result = await executeAtomQuery(appAtomRegistry, atom, {
              label: atom.label?.[0] ?? "turn-item",
              reportFailure: false,
              signal,
            });
            return result._tag === "Success" ? result.value.item : null;
          },
          onCopy: (rowId, value) => {
            copyText(value);
            onCopied?.(rowId);
          },
        });
      },
      toggleRow: (rowId, groupId) => {
        recordNitroClientViewGesture();
        setExpandedRows((current) => toggled(current, rowId));
        // A lone call stands in for its group: they open and close together.
        if (groupId !== undefined) setExpandedGroups((current) => toggled(current, groupId));
      },
      toggleGroup: (groupId) => {
        recordNitroClientViewGesture();
        setExpandedGroups((current) => toggled(current, groupId));
      },
      openAgents,
      toggleFold: (runId, deferredWorkItemIds) => {
        recordNitroClientViewGesture();
        foldExpansion.toggle(runId, deferredWorkItemIds);
      },
      loadEarlier: () => {
        recordNitroClientViewGesture();
        void runAtomCommand(appAtomRegistry, threadEnvironment.loadEarlierHistory, {
          environmentId,
          input: { threadId },
        });
      },
    }),
    [
      canQuote,
      canQuoteBase,
      cwd,
      environmentId,
      foldExpansion,
      openAgents,
      threadId,
      threadRef,
      windowsDrivePaths,
    ],
  );

  const timeline = useMemo(
    () => (
      <List
        dataSource={rows}
        renderers={renderers}
        estimatedItemSize={140}
        {...(jumpAnchor
          ? { anchorItem: jumpAnchor }
          : openAnchorKey
            ? { anchorItem: { type: "user-message" as const, key: openAnchorKey } }
            : {})}
        // UIKit insets top/bottom safe area; KeyboardInset covers the composer up to its top edge.
        contentPadding={{
          left: contentSidesLeft,
          right: contentSidesRight,
          top: 8,
          bottom: 12,
        }}
        layout={{ flex: 1 }}
      />
    ),
    [rows, jumpAnchor, openAnchorKey, contentSidesLeft, contentSidesRight],
  );

  const showEmptyPlaceholder =
    projection !== null &&
    items.length === 0 &&
    !preparingWorktree &&
    worktreeSetupProps === null &&
    activeWorkStartedAt === null &&
    pendingGuestMessages.length === 0 &&
    pendingEntry === null &&
    !historyLoading &&
    !hasMoreHistory;

  return (
    <MessageMomentsProvider threadRef={threadRef}>
      <TimelineContext.Provider value={actions}>
        {timeline}
        {loadError !== null && pendingEntry === null ? (
          <ThreadPlaceholder
            title={m(msg("Could not load conversation"))}
            detail={loadError}
            left={contentSidesLeft}
            right={contentSidesRight}
          />
        ) : null}
        {showEmptyPlaceholder ? (
          <ThreadPlaceholder
            title={m(msg("No conversation yet"))}
            detail={m(
              msg(
                "Ask the agent to inspect the repo, run a command, or continue the active thread.",
              ),
            )}
            left={contentSidesLeft}
            right={contentSidesRight}
          />
        ) : null}
      </TimelineContext.Provider>
    </MessageMomentsProvider>
  );
});

/** Mounted only when the thread has no messages to show, so reading top safe area never runs during timeline scroll. */
function ThreadPlaceholder(props: {
  readonly title: string;
  readonly detail: string;
  readonly left: number;
  readonly right: number;
}) {
  const theme = useTheme();
  const vertical = useSafeArea("top");
  const bottomInset = useBottomInset();
  return (
    <View
      layout={{
        position: "absolute",
        top: vertical.top,
        left: props.left + 24,
        right: props.right + 24,
        bottom: bottomInset + 84,
        justifyContent: "center",
        alignItems: "center",
        gap: 6,
      }}
    >
      <Text
        fontSize={18}
        fontWeight="bold"
        color={theme.foreground}
        textAlign="center"
        numberOfLines={0}
      >
        {props.title}
      </Text>
      <Text
        fontSize={14}
        color={theme.secondary}
        textAlign="center"
        numberOfLines={0}
        layout={{ maxWidth: 320 }}
      >
        {props.detail}
      </Text>
    </View>
  );
}
