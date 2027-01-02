import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import { useAtomValue } from "@effect/atom-react";
import { uuidv4 } from "../../lib/uuid";
import { StackActions, useNavigation } from "@react-navigation/native";
import {
  buildProjectGroups,
  deriveProjectGroupLabel,
  pickableProjectGroups,
} from "@t3tools/client-runtime/state/project-grouping";
import { projectGroupThemeState } from "@t3tools/client-runtime/state/project-theme";
import {
  filterSearchableThreads,
  leadFor,
  nextShownOrder,
  type EnvironmentThreadSearchMatch,
  type ShownOrder,
} from "@t3tools/client-runtime/state/thread-search";
import {
  IDLE_KEYBINDING_REBIND_STATE,
  buildMobileCustomShortcutOverrides,
  cancelKeybindingRebind,
  captainOpenCommandForThreadId,
  captainThreadIdFromCommand,
  defaultRulesForCommand,
  formatShortcutForDisplay,
  isCaptainOpenKeybindingCommand,
  isCommandCustomized,
  isTombstoneKeybindingRule,
  keybindingOpsIncludeCaptainCommand,
  mobilePaletteKeyToKeybindingCommand,
  mobileShortcutLabelForPaletteItem,
  receiveCapturedShortcut,
  resetCurrentRebindTarget,
  resolveCaptainShortcutTarget,
  resolveConflictWithRebind,
  resolveConflictWithRemove,
  selectPrimaryKeybindingsSource,
  startKeybindingCapture,
  unbindCurrentRebindTarget,
  type KeybindingMutationOp,
  type KeybindingRebindState,
} from "@t3tools/client-runtime/keybinding-rebind";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import {
  THREAD_JUMP_KEYBINDING_COMMANDS,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts/keybindings";
import { mergeWithDefaultKeybindings } from "@t3tools/shared/keybindings";
import {
  foldSearchQuery,
  isMessageWordMatch,
  PALETTE_MESSAGE_LIMIT,
  projectSearchPathTerm,
  rankMessageMatches,
  splitSearchText,
  pickedQuery,
  threadRecentUse,
} from "@t3tools/shared/paletteSearch";
import { searchMatchHintLabel } from "@t3tools/shared/paletteSearchCopy";
import { POP_DIRECTIONAL_ISOLATE, textDirectionIsolate } from "@t3tools/shared/textDirection";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  Text as NativeText,
  TextInput,
  useWindowDimensions,
  View,
  type TextInputInstance,
} from "react-native";

import { GestureHandlerRootView } from "react-native-gesture-handler";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { RowPressable } from "../../components/ui/RowPressable";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import { MOBILE_THEME_OPTIONS } from "../../lib/mobileTheme";
import { deriveBottomControlInsets } from "../../lib/reserved-regions";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { useNativeLayoutMetrics } from "../../native/native-layout-metrics";
import { openThreadInNewWindow, supportsMultipleWindows } from "../../native/multiWindow";
import { T3KeyboardCommands } from "../../native/T3KeyboardCommands";
import {
  readThreadShell,
  usePaletteThreadShells,
  useProjects,
  useQuietThreadShell,
} from "../../state/entities";
import { readNewThreadProject } from "../../state/new-thread-project";
import { environmentPresentations } from "../../state/presentation";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useMobileProjectGroupingSettings } from "../../state/project-grouping";
import { projectEnvironment } from "../../state/projects";
import { useThreadSearch } from "../../state/queries";
import { readEnvironmentScope } from "../../state/session";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { useCanShareWithGuest } from "../threads/useCanShareWithGuest";
import { useCanMoveThreads } from "../../state/threadHandoff";
import { useCanMoveThreadWorkspace } from "../threads/useThreadWorkspace";
import {
  threadCanChangeProject,
  threadCanStartHandoff,
} from "@t3tools/client-runtime/state/peerLinks";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import { pickTriageEnvironment } from "@t3tools/client-runtime/state/triage-target";
import { unreadNotificationCountSubtitle } from "@t3tools/client-runtime/state/unread-notifications";
import { foldableCaptainAtom, threadEnvironment } from "../../state/threads";
import { NO_FOLDABLE_CAPTAIN_ATOM } from "@t3tools/client-runtime/state/captain";
import { useAtomCommand } from "../../state/use-atom-command";
import { serverEnvironment } from "../../state/server";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import {
  useAppearancePreferences,
  usePublishedEnvironmentThemes,
} from "../settings/appearance/AppearancePreferencesProvider";
import { mobileThemeDisplayName } from "../settings/appearance/sections/ThemeAppearanceSection";
import { ThreadSearchMatchExcerpt } from "../threads/thread-search-match";
import { useStartTriage } from "../triage/useStartTriage";
import { useActiveNewTaskEnvironmentId } from "../../state/active-new-task";
import {
  filterCommandPaletteItems,
  filterCommandPaletteSubmenuItems,
  nextPaletteIndex,
  type CommandPaletteItem,
  type CommandPaletteResult,
} from "./commandPaletteItems";
import {
  useMobileCommandPaletteGlobalReadAloudActions,
  useMobileCommandPaletteThreadActions,
} from "./useMobileCommandPaletteThreadActions";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  getRegisteredHardwareKeyboardCommands,
  parseActiveThreadPath,
  subscribeToHardwareKeyboardCommandRegistrations,
  type HardwareKeyboardCommand,
} from "./hardwareKeyboardCommands";
import { threadJumpIndex } from "./threadKeyboardShortcuts";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { openSettings } from "../settings/settings-navigation";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import {
  startOpeningDetail,
  useSelectWorkspaceDetail,
} from "../layout/workspace/useSelectWorkspaceDetail";
import { useProjectsInSidebarOrder } from "../home/projects-in-sidebar-order";
import { useUnreadNotifications } from "../agent-awareness/unreadNotifications";
import { threadOpens } from "../../state/threadOpens";

const PALETTE_COMMANDS: ReadonlyArray<HardwareKeyboardCommand> = [
  "commandPalette",
  "paletteDismiss",
  "paletteNext",
  "palettePrevious",
  ...THREAD_JUMP_KEYBINDING_COMMANDS,
];
const ROW_MIN_HEIGHT = 50;

const ACTION_ICONS: Record<string, AppSymbolName> = {
  newTask: "square.and.pencil",
  newThread: "square.and.pencil",
  newWindow: { ios: "macwindow.badge.plus", android: "desktop_windows" },
  openThreadInNewWindow: { ios: "macwindow.badge.plus", android: "desktop_windows" },
  addProject: "folder.badge.plus",
  unreadNotifications: "bell.badge",
  settings: "gearshape",
  appearance: "paintbrush",
  toggleBoringSidebar: "folder",
  environments: "desktopcomputer",
  usage: "chart.bar.xaxis",
  wrapped: "star",
  archive: "archivebox",
  files: "doc.text",
  artifacts: "photo.on.rectangle.angled",
  terminal: "terminal",
  review: PullRequestGlyph.pullRequest,
  copyThreadReference: "link",
  shareLink: "square.and.arrow.up",
  toggleFullscreenComposer: "arrow.up.left.and.arrow.down.right",
  toggleTandemListen: "waveform",
  previousMessage: "chevron.up",
  nextMessage: "chevron.down",
  jumpToLastRead: "bookmark.fill",
  returnToOrigin: "arrow.uturn.backward",
  scrollToEnd: { ios: "arrow.down.to.line", android: "keyboard_arrow_down" },
};

function itemIcon(item: CommandPaletteItem): AppSymbolName {
  if (item.icon) return item.icon;
  if (item.kind === "thread") return "text.bubble";
  return ACTION_ICONS[item.key] ?? "ellipsis";
}

function PaletteRow(props: {
  readonly item: CommandPaletteResult;
  readonly index: number;
  readonly selected: boolean;
  readonly shortcutLabel: string | null;
  readonly searchMatch?: EnvironmentThreadSearchMatch;
  readonly searchQuery: string;
  readonly onSelect: () => void;
}) {
  const foregroundClassName = props.selected
    ? "text-thread-selected-foreground"
    : "text-foreground";
  const mutedForegroundClassName = props.selected
    ? "text-thread-selected-foreground-muted"
    : "text-foreground-muted";
  const m = useMessages();
  const detail = props.searchMatch ? (
    <ThreadSearchMatchExcerpt
      match={props.searchMatch}
      query={props.searchQuery}
      selected={props.selected}
      compact
    />
  ) : props.item.matchHint ? (
    <Text numberOfLines={1} className={cn("text-sm", mutedForegroundClassName)}>
      {searchMatchHintLabel(props.item.matchHint.field, m)}:{" "}
      {textDirectionIsolate(props.item.matchHint.text)}
      {splitSearchText(props.item.matchHint.text, props.item.matchHint.ranges).map((part) => (
        <Text key={part.start} className={cn("text-sm", part.highlighted && "font-t3-bold")}>
          {part.text}
        </Text>
      ))}
      {POP_DIRECTIONAL_ISOLATE}
    </Text>
  ) : props.item.detail ? (
    <Text numberOfLines={1} className={cn("text-sm", mutedForegroundClassName)}>
      {props.item.detail}
    </Text>
  ) : null;

  return (
    <RowPressable
      accessibilityRole="button"
      interactionOpacity={props.selected ? 0 : 1}
      accessibilityState={{
        selected: props.selected,
        ...(props.item.checked !== undefined ? { checked: props.item.checked } : {}),
        ...(props.item.disabled ? { disabled: true } : {}),
      }}
      disabled={props.item.disabled}
      onPress={props.onSelect}
      className={cn(
        "mx-2 flex-row items-center gap-3 rounded-xl border px-3",
        props.selected ? "border-primary/55 bg-primary/20" : "border-transparent",
        props.item.disabled && "opacity-50",
      )}
      style={{ minHeight: ROW_MIN_HEIGHT }}
    >
      <View className="min-w-0 flex-1">
        <View className="flex-row items-center">
          <View className="w-10 shrink-0 items-center pe-3">
            {props.item.project ? (
              <ProjectFavicon
                environmentId={props.item.project.environmentId}
                faviconPath={props.item.project.faviconPath}
                projectIcon={props.item.project.projectIcon}
                projectTitle={props.item.project.title}
                size={20}
                workspaceRoot={props.item.project.workspaceRoot}
              />
            ) : (
              <SymbolView
                name={itemIcon(props.item)}
                size={20}
                tintColorClassName={
                  props.selected ? "accent-thread-selected-foreground" : "accent-icon"
                }
              />
            )}
          </View>
          <View className="min-w-0 flex-1 flex-row items-baseline gap-2">
            <Text numberOfLines={1} className={cn("shrink text-base", foregroundClassName)}>
              {props.item.titleRanges?.length
                ? splitSearchText(props.item.title, props.item.titleRanges).map((part) => (
                    <Text
                      key={part.start}
                      className={cn("text-base", part.highlighted && "font-t3-bold")}
                    >
                      {part.text}
                    </Text>
                  ))
                : props.item.title}
            </Text>
            {/* The second line shows the snippet or hint, so keep where the thread
              lives, unless the hint already names it. */}
            {(props.searchMatch ||
              (props.item.matchHint &&
                props.item.matchHint.field !== "project" &&
                props.item.matchHint.field !== "environment")) &&
            props.item.detail ? (
              <Text
                numberOfLines={1}
                className={cn("max-w-[45%] shrink-0 text-sm", mutedForegroundClassName)}
              >
                {props.item.detail}
              </Text>
            ) : null}
          </View>
        </View>
        {detail ? <View className="ps-10">{detail}</View> : null}
      </View>
      <View className="shrink-0 flex-row items-center gap-1.5">
        {props.item.checked ? (
          <SymbolView
            name="checkmark"
            size={14}
            tintColorClassName={
              props.selected ? "accent-thread-selected-foreground" : "accent-primary"
            }
          />
        ) : null}
        {props.item.kind === "submenu" ? (
          <SymbolView
            name="chevron.right"
            size={13}
            tintColorClassName={
              props.selected ? "accent-thread-selected-foreground-muted" : "accent-foreground-muted"
            }
          />
        ) : null}
        {props.shortcutLabel ? (
          <NativeText
            className={cn("shrink-0 text-right text-sm tabular-nums", mutedForegroundClassName)}
          >
            {props.shortcutLabel}
          </NativeText>
        ) : props.index < 9 ? (
          <NativeText
            className={cn("w-8 shrink-0 text-right text-sm tabular-nums", mutedForegroundClassName)}
          >
            {Platform.OS === "ios" ? `⌘${props.index + 1}` : `Ctrl+${props.index + 1}`}
          </NativeText>
        ) : null}
      </View>
    </RowPressable>
  );
}

/** Mounted only while open, so the app root does not subscribe to the full thread catalog. */
export function CommandPalette(props: {
  readonly pathname: string;
  readonly onClose: () => void;
  readonly onCommand: (command: HardwareKeyboardCommand) => void;
  readonly onRequestCustomSnooze?: (thread: EnvironmentThreadShell) => void;
}) {
  const navigation = useNavigation();
  const gt = useGT();
  const m = useMessages();
  const selectTab = useSelectWorkspaceTab();
  const { projectThemesEnabled, setProjectThemesEnabled, themeVariables } =
    useAppearancePreferences();
  const publishedThemes = usePublishedEnvironmentThemes();
  const selectDetail = useSelectWorkspaceDetail();
  const runCommand = props.onCommand;
  const projects = useProjects();
  const projectGroupingSettings = useMobileProjectGroupingSettings();
  const sidebarOrderedProjects = useProjectsInSidebarOrder(projects);
  const unreadCount = useUnreadNotifications().length;
  const threads = usePaletteThreadShells();
  const activeThreadRef = parseActiveThreadPath(props.pathname);
  const activeThread = useQuietThreadShell(activeThreadRef);
  const canFoldCaptain = useAtomValue(
    activeThreadRef ? foldableCaptainAtom(activeThreadRef) : NO_FOLDABLE_CAPTAIN_ATOM,
    (captain) => captain !== null,
  );
  const registeredCommands = useSyncExternalStore(
    subscribeToHardwareKeyboardCommandRegistrations,
    getRegisteredHardwareKeyboardCommands,
    getRegisteredHardwareKeyboardCommands,
  );
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const updateProject = useAtomCommand(projectEnvironment.update, { reportFailure: false });
  const upsertKeybinding = useAtomCommand(serverEnvironment.upsertKeybinding, {
    reportFailure: false,
  });
  const removeKeybinding = useAtomCommand(serverEnvironment.removeKeybinding, {
    reportFailure: false,
  });
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const boringSidebarEnabled = useAtomValue(mobilePreferencesAtom, (prefs) =>
    AsyncResult.isSuccess(prefs) ? prefs.value.boringSidebarEnabled === true : null,
  );
  const environments = useWorkspaceEnvironments();
  const { savedConnectionsById } = useSavedRemoteConnections();
  const [query, setQuery] = useState("");
  const [submenuStack, setSubmenuStack] = useState<
    ReadonlyArray<{ readonly key: string; readonly title: string; readonly parentQuery: string }>
  >([]);
  // Ranking is relative to when the palette opened, so rows do not reorder as time passes.
  const [now] = useState(() => Date.now());
  const [selection, setSelection] = useState<string | null>(null);
  const [rebindState, setRebindState] = useState<KeybindingRebindState>(
    IDLE_KEYBINDING_REBIND_STATE,
  );
  const [conflictOptionIndex, setConflictOptionIndex] = useState(0);
  const [isSavingRebind, setIsSavingRebind] = useState(false);
  const [rebindNotice, setRebindNotice] = useState<string | null>(null);
  const rebindNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [visible, setVisible] = useState(true);
  const pendingAction = useRef<(() => void) | null>(null);
  const closing = useRef(false);
  const inputRef = useRef<TextInputInstance>(null);
  const listRef = useRef<LegendListRef>(null);
  const { width, height } = useWindowDimensions();
  // The palette floats above every column, so it keeps itself inside the window's side insets
  // and to one side of a book fold.
  const layout = useNativeLayoutMetrics();
  const bounds = deriveBottomControlInsets(layout);
  const searchEnvironmentIds = useMemo(
    () =>
      environments
        .filter((environment) => environment.connectionState === "connected")
        .map((environment) => environment.environmentId),
    [environments],
  );
  // The palette matches environment names when there are several; older rows must match the same.
  const environmentLabels = useMemo(
    () =>
      environments.length > 1
        ? Object.fromEntries(
            searchEnvironmentIds.flatMap((environmentId) => {
              const label = savedConnectionsById[environmentId]?.environmentLabel;
              return label === undefined ? [] : [[environmentId, label]];
            }),
          )
        : undefined,
    [environments.length, savedConnectionsById, searchEnvironmentIds],
  );
  const search = useThreadSearch(
    searchEnvironmentIds,
    query.startsWith(">") ? "" : query,
    environmentLabels === undefined ? {} : { environmentLabels },
  );
  // Without providers, so a provider status push leaves the palette alone.
  const serverConfigs = useAtomValue(environmentPresentations.serverConfigsAtom);
  const keybindingsSource = useMemo(
    () =>
      selectPrimaryKeybindingsSource(
        [...serverConfigs.entries()].map(([environmentId, serverConfig]) => ({
          environmentId,
          connected: searchEnvironmentIds.includes(environmentId),
          serverConfig,
        })),
      ),
    [searchEnvironmentIds, serverConfigs],
  );
  const mergedKeybindings = useMemo<ResolvedKeybindingsConfig>(
    () => mergeWithDefaultKeybindings(keybindingsSource?.serverConfig?.keybindings ?? []),
    [keybindingsSource],
  );
  const sourceSupportsCaptainKeybindings =
    keybindingsSource?.serverConfig?.captainKeybindings === true;
  const isApplePlatform = Platform.OS === "ios";
  const keybindingPlatform = isApplePlatform ? "MacIntel" : "Linux";
  const customBindingsJson = useMemo(
    () =>
      JSON.stringify(
        buildMobileCustomShortcutOverrides(mergedKeybindings, {
          platform: keybindingPlatform,
        }),
      ),
    [keybindingPlatform, mergedKeybindings],
  );
  const writableKeybindingEnvironmentIds = useMemo(
    () =>
      searchEnvironmentIds.filter((environmentId) =>
        readEnvironmentScope(environmentId, AuthSettingsWriteScope),
      ),
    [searchEnvironmentIds],
  );
  const canWriteKeybindings = writableKeybindingEnvironmentIds.length > 0;
  const showRebindNotice = (notice: string) => {
    setRebindNotice(notice);
    if (rebindNoticeTimerRef.current !== null) {
      clearTimeout(rebindNoticeTimerRef.current);
    }
    rebindNoticeTimerRef.current = setTimeout(() => {
      rebindNoticeTimerRef.current = null;
      setRebindNotice(null);
    }, 2500);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the temporary rebind hint timer on unmount
  useEffect(
    () => () => {
      if (rebindNoticeTimerRef.current !== null) {
        clearTimeout(rebindNoticeTimerRef.current);
      }
    },
    [],
  );
  const currentThreadActionItems = useMobileCommandPaletteThreadActions({
    activeThread,
    serverConfig: activeThreadRef ? serverConfigs.get(activeThreadRef.environmentId) : undefined,
    nowMs: now,
    ...(props.onRequestCustomSnooze ? { onRequestCustomSnooze: props.onRequestCustomSnooze } : {}),
  });
  const globalReadAloudActionItems = useMobileCommandPaletteGlobalReadAloudActions(
    activeThread === null,
  );
  const startTriage = useStartTriage();
  const draftEnvironmentId = useActiveNewTaskEnvironmentId();
  const triageEnvironmentId = pickTriageEnvironment({
    // The route names the machine even before the thread shell loads.
    onScreen: activeThreadRef?.environmentId ?? draftEnvironmentId,
    connected: searchEnvironmentIds,
    supportsTriage: (environmentId) =>
      serverConfigs.get(environmentId)?.environment.capabilities.triage === true,
  });
  const canTriage =
    useAtomValue(serverEnvironment.prepareTriage.permissionAtom(triageEnvironmentId)) &&
    triageEnvironmentId !== null &&
    serverConfigs.get(triageEnvironmentId)?.environment.capabilities.triage === true;
  const canShareWithGuest = useCanShareWithGuest(activeThreadRef?.environmentId ?? null);
  const canMoveThreads = useCanMoveThreads(activeThreadRef?.environmentId ?? null);
  const canMoveWorkspace = useCanMoveThreadWorkspace(activeThreadRef?.environmentId ?? null);
  const contentMatchByKey = useMemo(
    () =>
      new Map(
        search.matches.map((match) => [
          scopedThreadKey(match.environmentId, match.threadId),
          match,
        ]),
      ),
    [search.matches],
  );
  const items = useMemo(() => {
    const actions: CommandPaletteItem[] = [
      {
        key: "newTask",
        kind: "action",
        title: gt`New thread in…`,
        searchTerms: ["new task", "chat", "create", "project"],
        run: () => runCommand("newTask"),
      },
      ...(supportsMultipleWindows()
        ? [
            {
              key: "newWindow",
              kind: "action" as const,
              title: gt`New window`,
              searchTerms: ["window", "split", "multi", "open"],
              run: () => runCommand("newWindow"),
            },
          ]
        : []),
      {
        key: "addProject",
        kind: "action",
        title: gt`Add project`,
        searchTerms: ["folder", "clone", "repository", "git"],
        run: () => navigation.navigate("AddProject"),
      },
      {
        key: "unreadNotifications",
        kind: "action",
        title: gt`Show unread notifications`,
        detail: unreadNotificationCountSubtitle(unreadCount, m),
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
        run: () => openSettings(navigation, "SettingsUnreadNotifications"),
      },
      {
        key: "settings",
        kind: "action",
        title: gt`Open settings`,
        searchTerms: ["preferences", "configuration"],
        run: () => selectTab("settings"),
      },
      {
        key: "appearance",
        kind: "action",
        title: gt`Appearance`,
        searchTerms: ["theme", "colors", "dark", "light"],
        run: () => openSettings(navigation, "SettingsAppearance"),
      },
      {
        key: "threadRows",
        kind: "action",
        title: gt`Thread rows`,
        searchTerms: [
          "customize",
          "layout",
          "sidebar",
          "card",
          "branch",
          "worktree",
          "environment",
          "row height",
        ],
        run: () => openSettings(navigation, "SettingsThreadRows"),
      },
      {
        key: "environments",
        kind: "action",
        title: gt`Manage environments`,
        searchTerms: ["connections", "server", "remote"],
        run: () => openSettings(navigation, "SettingsEnvironments"),
      },
      {
        key: "scheduledTasks",
        kind: "action",
        title: gt`Scheduled tasks`,
        searchTerms: ["schedule", "automations", "recurring"],
        run: () => openSettings(navigation, "SettingsScheduledTasks"),
      },
      {
        key: "tools",
        kind: "action",
        title: gt`MCP servers`,
        searchTerms: ["tools", "mcp", "sign in", "oauth"],
        run: () => openSettings(navigation, "SettingsTools"),
      },
      {
        key: "wrapped",
        kind: "action",
        title: gt`Open Wrapped 2026`,
        searchTerms: ["wrapped", "year", "recap", "review", "stats", "share"],
        run: () => navigation.navigate("Wrapped"),
      },
      {
        key: "usage",
        kind: "action",
        title: gt({ context: "command, opens usage settings" })`Usage`,
        searchTerms: ["limits", "accounts", "quota"],
        run: () => openSettings(navigation, "SettingsUsage"),
      },
      {
        key: "archive",
        kind: "action",
        title: gt`Archived threads`,
        searchTerms: ["restore", "history"],
        run: () => openSettings(navigation, "SettingsArchive"),
      },
    ];
    if (boringSidebarEnabled !== null) {
      actions.push({
        key: "toggleBoringSidebar",
        kind: "action",
        title: boringSidebarEnabled ? gt`Turn off boring sidebar` : gt`Turn on boring sidebar`,
        searchTerms: [
          "toggle boring sidebar",
          "group by project",
          "project folders",
          gt`Boring sidebar (group by project)`,
        ],
        run: () => void savePreferences({ boringSidebarEnabled: !boringSidebarEnabled }),
      });
    }
    if (canTriage) {
      const triageEnvironmentLabel = savedConnectionsById[triageEnvironmentId]?.environmentLabel;
      actions.push({
        key: "triage",
        kind: "action",
        title: gt`Triage an issue`,
        // Mobile has no triage hero, so name the machine before it starts.
        detail:
          triageEnvironmentLabel !== undefined
            ? gt`On ${{ environment: triageEnvironmentLabel }}`
            : gt`On this machine`,
        searchTerms: ["triage", "bug", "issue", "report", "broken", "debug", "help", "support"],
        run: () => void startTriage(triageEnvironmentId),
      });
    }
    const projectByKey = new Map(
      projects.map((project) => [scopedProjectKey(project.environmentId, project.id), project]),
    );
    const activeProject = activeThread
      ? projectByKey.get(scopedProjectKey(activeThread.environmentId, activeThread.projectId))
      : null;

    const projectGroups = buildProjectGroups({ projects, settings: projectGroupingSettings }, m);
    const pickableGroups = pickableProjectGroups(projectGroups);
    const themeOptions: ReadonlyArray<{
      readonly id: string;
      readonly label: string;
      readonly searchTerms: ReadonlyArray<string>;
    }> = [
      ...MOBILE_THEME_OPTIONS.filter((option) => option.id !== "material-you").map((option) => ({
        id: option.id,
        label: mobileThemeDisplayName(option, m),
        searchTerms:
          option.id === "black-flag"
            ? ["black-flag", "black flag", "obsidian", "noir"]
            : option.id === "scribe"
              ? ["tandem", "scribe", "gilded plum", "plum", "gold", "purple"]
              : [option.id],
      })),
      ...publishedThemes.map((theme) => ({
        id: theme.id,
        label: theme.label,
        searchTerms: [theme.id],
      })),
    ];
    const applyGroupTheme = (
      members: ReadonlyArray<(typeof projects)[number]>,
      themeId: string | null,
    ) => {
      void (async () => {
        for (const member of members) {
          const result = await updateProject({
            environmentId: member.environmentId,
            input: { projectId: member.id, themeId },
          });
          if (result._tag === "Failure") return;
        }
      })();
    };
    const buildThemeChoicesForGroup = (
      groupKey: string,
      groupMembers: ReadonlyArray<(typeof projects)[number]>,
      includeNestedTitle: boolean,
    ): ReadonlyArray<CommandPaletteItem> => {
      const state = projectGroupThemeState(groupMembers);
      const currentThemeId = state.kind === "uniform" ? state.themeId : null;
      return [
        {
          key: `projectTheme:${groupKey}:default`,
          kind: "action",
          icon: "paintbrush",
          title: gt`App theme`,
          ...(includeNestedTitle ? { nestedTitle: gt`Project theme: App theme` } : {}),
          checked: state.kind === "default",
          searchTerms: ["app default", "reset", "inherit", "clear", "none"],
          run: () => applyGroupTheme(groupMembers, null),
        },
        ...themeOptions.map((option) => ({
          key: `projectTheme:${groupKey}:${option.id}`,
          kind: "action" as const,
          icon: "paintbrush" as const,
          title: option.label,
          ...(includeNestedTitle
            ? { nestedTitle: gt`Project theme: ${{ theme: option.label }}` }
            : {}),
          checked: currentThemeId === option.id,
          searchTerms: option.searchTerms,
          run: () => applyGroupTheme(groupMembers, option.id),
        })),
      ];
    };
    const canThemeMembers = (groupMembers: ReadonlyArray<(typeof projects)[number]>) =>
      groupMembers.length > 0 &&
      groupMembers.every(
        (member) =>
          serverConfigs.get(member.environmentId)?.environment.capabilities.projectThemes ===
            true && readEnvironmentScope(member.environmentId, AuthOrchestrationOperateScope),
      );
    const activeProjectGroup = activeProject
      ? (projectGroups.find((group) =>
          group.members.some(
            (member) =>
              member.project.environmentId === activeProject.environmentId &&
              member.project.id === activeProject.id,
          ),
        ) ?? null)
      : null;
    if (activeProject && activeProjectGroup) {
      const activeMembers = activeProjectGroup.members.map((member) => member.project);
      const activeLabel = deriveProjectGroupLabel({
        groupKey: activeProjectGroup.key,
        representative: activeProjectGroup.representative,
        members: activeMembers,
      });
      if (canThemeMembers(activeMembers)) {
        actions.push({
          key: "projectThemeCurrent",
          kind: "submenu",
          icon: "paintbrush",
          title: gt`Project theme: ${{ project: activeLabel }}`,
          searchTerms: ["project theme", "window theme", "theme", "colors", activeLabel],
          submenuItems: buildThemeChoicesForGroup(activeProjectGroup.key, activeMembers, true),
          run: () => {},
        });
        const activeThemeState = projectGroupThemeState(activeMembers);
        if (activeThemeState.kind !== "default") {
          actions.push({
            key: "projectThemeReset",
            kind: "action",
            icon: "arrow.uturn.backward",
            title: gt`Reset ${{ project: activeLabel }} to app theme`,
            searchTerms: ["reset project theme", "clear project theme", "app default", activeLabel],
            run: () => applyGroupTheme(activeMembers, null),
          });
        }
      }
    }
    const themeableGroups = pickableGroups.filter((group) =>
      canThemeMembers(group.members.map((member) => member.project)),
    );
    if (themeableGroups.length > 0) {
      actions.push({
        key: "projectThemeAny",
        kind: "submenu",
        icon: "paintbrush",
        title: gt`Set theme for a project…`,
        searchTerms: ["project theme", "window theme", "theme", "colors", "configure"],
        submenuItems: themeableGroups.map((group) => {
          const groupMembers = group.members.map((member) => member.project);
          const groupLabel = deriveProjectGroupLabel({
            groupKey: group.key,
            representative: group.representative,
            members: groupMembers,
          });
          const state = projectGroupThemeState(groupMembers);
          const currentLabel =
            state.kind === "mixed"
              ? gt`Mixed`
              : state.kind === "default"
                ? gt`App theme`
                : (themeOptions.find((option) => option.id === state.themeId)?.label ??
                  state.themeId);
          return {
            key: `projectThemePick:${group.key}`,
            kind: "submenu" as const,
            project: group.representative,
            title: groupLabel,
            detail: currentLabel,
            searchTerms: [groupLabel, currentLabel],
            submenuItems: buildThemeChoicesForGroup(group.key, groupMembers, false),
            run: () => {},
          };
        }),
        run: () => {},
      });
    }
    actions.push({
      key: "toggleProjectThemes",
      kind: "action",
      icon: "paintbrush",
      title: projectThemesEnabled ? gt`Turn off project themes` : gt`Turn on project themes`,
      searchTerms: ["project themes", "window themes", "toggle project themes", "theme"],
      run: () => setProjectThemesEnabled(!projectThemesEnabled),
    });
    if (activeProject) {
      actions.unshift({
        key: "newThread",
        kind: "action",
        title: gt`New thread in ${{ project: activeProject.title }}`,
        searchTerms: ["new task", "chat", "create"],
        run: () => {
          const project = readNewThreadProject(activeProject);
          selectDetail({
            name: "Thread",
            params: {
              draft: {
                requestId: uuidv4(),
                environmentId: project.environmentId,
                projectId: project.id,
                title: project.title,
              },
            },
          });
        },
      });
    }
    if (registeredCommands.has("toggleFullscreenComposer")) {
      actions.push({
        key: "toggleFullscreenComposer",
        kind: "action",
        icon: "arrow.up.left.and.arrow.down.right",
        title: gt`Toggle full-screen composer`,
        searchTerms: [
          "fullscreen",
          "full screen",
          "expand",
          "maximize",
          "collapse",
          "composer",
          "input",
          "editor",
          "toggle",
        ],
        run: () => runCommand("toggleFullscreenComposer"),
      });
    }
    if (canFoldCaptain) {
      actions.push({
        key: "toggleCaptainThreads",
        kind: "action",
        icon: "person.2",
        title: gt`Toggle live threads on the captain card`,
        searchTerms: ["captain", "live threads", "fold", "unfold", "expand", "collapse", "list"],
        run: () => runCommand("toggleCaptainThreads"),
      });
    }
    if (registeredCommands.has("toggleTandemListen")) {
      actions.push({
        key: "toggleTandemListen",
        kind: "action",
        icon: "waveform",
        title: gt`Toggle Tandem Listen`,
        searchTerms: ["tandem", "listen", "voice", "speech", "hands free"],
        run: () => runCommand("toggleTandemListen"),
      });
    }
    if (activeThread === null) {
      actions.push(...globalReadAloudActionItems);
    }
    if (activeThreadRef) {
      actions.push(...currentThreadActionItems);
      const messageTraversalActions = [
        [
          "jumpToLastRead",
          gt`Jump to last-read message`,
          ["last read", "unread", "bookmark", "zoom", "jump", "catch up", "message"],
        ],
        [
          "returnToOrigin",
          gt`Back to previous message`,
          [
            "back to previous message",
            "back to message",
            "return",
            "origin",
            "came from",
            "bounce",
          ],
        ],
        [
          "previousMessage",
          gt`Previous message`,
          ["previous message", "previous", "up", "navigate", "scroll", "turn"],
        ],
        [
          "nextMessage",
          gt`Next message`,
          ["next message", "next", "down", "navigate", "scroll", "turn"],
        ],
        [
          "scrollToEnd",
          gt`Scroll to end`,
          ["scroll to end", "bottom", "latest", "newest", "jump to bottom"],
        ],
      ] as const;
      actions.push(
        ...messageTraversalActions
          .filter(([command]) => registeredCommands.has(command))
          .map(([command, title, searchTerms]) => ({
            key: command,
            kind: "action" as const,
            title,
            searchTerms,
            run: () => runCommand(command),
          })),
      );
      const threadActions = [
        [
          "artifacts",
          gt`Artifacts & Media`,
          ["images", "gallery", "code", "diagrams", "markdown", "media", "browser"],
        ],
        ["files", gt`Go to file`, ["open", "files", "browse", "search"]],
        ["terminal", gt`Open terminal`, ["shell", "console"]],
        ["review", gt`Review changes`, ["diff", "git", "pull request", "merge request"]],
        ["copyThreadReference", gt`Copy PR link or thread`, ["mr", "reference", "clipboard"]],
      ] as const;
      actions.push(
        ...threadActions.map(([command, title, searchTerms]) => ({
          key: command,
          kind: "action" as const,
          title,
          searchTerms,
          run: () => runCommand(command),
        })),
      );
      actions.push({
        key: "shareLink",
        kind: "action",
        title: gt`Share link`,
        searchTerms: ["share", "link", "og", "public", "threads"],
        run: () => navigation.navigate("ThreadShare", activeThreadRef),
      });
      if (supportsMultipleWindows()) {
        actions.push({
          key: "openThreadInNewWindow",
          kind: "action",
          title: gt`Open in new window`,
          searchTerms: ["window", "pop out", "split", "multi"],
          run: () => void openThreadInNewWindow(activeThreadRef),
        });
      }
      if (canShareWithGuest) {
        actions.push({
          key: "shareWithGuest",
          kind: "action",
          title: gt`Share with guest`,
          searchTerms: ["share", "guest", "invite", "link", "teammate"],
          run: () => navigation.navigate("ThreadGuestShare", activeThreadRef),
        });
      }
      if (
        canMoveWorkspace &&
        activeThread != null &&
        threadCanChangeProject(activeThread) &&
        threadRuntimeCanArchive(activeThread.runtime)
      ) {
        actions.push({
          key: "moveWorkspace",
          kind: "action",
          title: gt`Move to project…`,
          searchTerms: ["move", "project", "workspace", "folder"],
          run: () =>
            navigation.navigate("ThreadWorkspace", { ...activeThreadRef, mode: "project" }),
        });
      }
      if (
        canMoveThreads &&
        activeThread != null &&
        threadCanStartHandoff(activeThread.handoff) &&
        threadRuntimeCanArchive(activeThread.runtime)
      ) {
        actions.push({
          key: "continueElsewhere",
          kind: "action",
          title: gt`Continue on another machine`,
          searchTerms: ["continue", "move", "hand off", "handoff", "machine", "environment"],
          run: () => navigation.navigate("ThreadHandoff", activeThreadRef),
        });
      }
    }
    const projectItems: CommandPaletteItem[] = sidebarOrderedProjects
      .filter((project) => project.archivedAt == null)
      .map((project) => {
        const pathTerm = projectSearchPathTerm(project.workspaceRoot);
        return {
          key: `project:${scopedProjectKey(project.environmentId, project.id)}`,
          kind: "project",
          project,
          title: project.title,
          detail: gt`New thread · ${{ environment: savedConnectionsById[project.environmentId]?.environmentLabel ?? project.environmentId }}`,
          searchTerms: [...(pathTerm ? [pathTerm] : []), "new thread", "project"],
          run: () =>
            selectDetail({
              name: "Thread",
              params: {
                draft: {
                  requestId: uuidv4(),
                  environmentId: project.environmentId,
                  projectId: project.id,
                  title: project.title,
                },
              },
            }),
        };
      });
    const threadItems: CommandPaletteItem[] = filterSearchableThreads(threads).map((thread) => {
      const project = projectByKey.get(scopedProjectKey(thread.environmentId, thread.projectId));
      const environment =
        savedConnectionsById[thread.environmentId]?.environmentLabel ?? thread.environmentId;
      const captainKind = thread.captain != null ? (thread.captain.kind ?? "project") : undefined;
      const captainShortcutCommand =
        captainKind !== undefined ? captainOpenCommandForThreadId(thread.id) : null;
      return {
        key: scopedThreadKey(thread.environmentId, thread.id),
        kind: "thread",
        title: thread.title || gt`Untitled thread`,
        // First-strong isolates keep right-to-left names from reordering across the dot.
        detail: [project?.title, environment]
          .filter(Boolean)
          .map((label) => `\u2068${label}\u2069`)
          .join(" · "),
        searchTerms: [],
        threadSearch: threadOpens.subject(
          thread,
          project?.isScratch ? null : project?.title,
          environments.length > 1 ? environment : null,
        ),
        ...(captainKind !== undefined ? { captainKind, icon: "square.stack.3d.up" as const } : {}),
        ...(captainShortcutCommand !== null ? { shortcutCommand: captainShortcutCommand } : {}),
        // Last among threads: picking the thread already open does nothing.
        ...(thread.environmentId === activeThread?.environmentId && thread.id === activeThread.id
          ? { secondary: true }
          : {}),
        run: () => {
          const targetParams = {
            environmentId: String(thread.environmentId),
            threadId: String(thread.id),
          };
          if (
            activeThreadRef !== null &&
            activeThreadRef.environmentId === thread.environmentId &&
            activeThreadRef.threadId === thread.id
          ) {
            return;
          }
          if (activeThreadRef !== null && Platform.OS === "ios") {
            startOpeningDetail({ name: "Thread", params: targetParams });
            navigation.dispatch(StackActions.push("Thread", targetParams));
            return;
          }
          selectDetail({
            name: "Thread",
            params: targetParams,
          });
        },
      };
    });
    // Recent means used recently: written in or opened, whichever is later.
    threadItems.sort(
      (left, right) =>
        (right.threadSearch ? threadRecentUse(right.threadSearch) : 0) -
        (left.threadSearch ? threadRecentUse(left.threadSearch) : 0),
    );
    return [...actions, ...projectItems, ...threadItems];
  }, [
    selectTab,
    activeThread,
    activeThreadRef,
    canFoldCaptain,
    boringSidebarEnabled,
    currentThreadActionItems,
    globalReadAloudActionItems,
    environments.length,
    canTriage,
    canShareWithGuest,
    canMoveThreads,
    canMoveWorkspace,
    navigation,
    projectGroupingSettings,
    projectThemesEnabled,
    projects,
    publishedThemes,
    registeredCommands,
    sidebarOrderedProjects,
    runCommand,
    savePreferences,
    savedConnectionsById,
    selectDetail,
    serverConfigs,
    setProjectThemesEnabled,
    startTriage,
    threads,
    triageEnvironmentId,
    unreadCount,
    updateProject,
    gt,
    m,
  ]);
  const rankedMessageKeys = useMemo(() => {
    const subjectByKey = new Map(
      items.flatMap((item) => (item.threadSearch ? [[item.key, item.threadSearch] as const] : [])),
    );
    const keyOf = (match: EnvironmentThreadSearchMatch) =>
      scopedThreadKey(match.environmentId, match.threadId);
    return rankMessageMatches(
      search.matches,
      (match) => subjectByKey.get(keyOf(match)),
      foldSearchQuery(query),
      now,
      { withoutTitleMatches: true },
    ).map(keyOf);
  }, [items, now, query, search.matches]);
  // Rows already shown keep their places when a slower environment answers.
  const [shownOrder, setShownOrder] = useState<ShownOrder | null>(null);
  const messageOrder = nextShownOrder(
    shownOrder,
    search.query,
    rankedMessageKeys,
    PALETTE_MESSAGE_LIMIT,
    {
      locked: selection !== null || search.isSettled,
      canLead: (key) =>
        isMessageWordMatch(contentMatchByKey.get(key)?.quality) &&
        (activeThread == null ||
          key !== scopedThreadKey(activeThread.environmentId, activeThread.id)),
    },
  );
  if (messageOrder !== shownOrder) setShownOrder(messageOrder);
  const leadKey = leadFor(messageOrder, query);
  const messageMatchKeys = useMemo(
    () => messageOrder.keys.slice(0, messageOrder.shown),
    [messageOrder.keys, messageOrder.shown],
  );
  const activeSubmenuEntry = submenuStack.at(-1) ?? null;
  const activeSubmenuItem = useMemo(() => {
    if (submenuStack.length === 0) return undefined;
    let level: ReadonlyArray<CommandPaletteItem> = items;
    let found: CommandPaletteItem | undefined;
    for (const entry of submenuStack) {
      found = level.find((item) => item.key === entry.key && item.kind === "submenu");
      if (!found?.submenuItems) return undefined;
      level = found.submenuItems;
    }
    return found;
  }, [items, submenuStack]);
  const results = useMemo(() => {
    if (activeSubmenuItem?.submenuItems) {
      return filterCommandPaletteSubmenuItems(activeSubmenuItem.submenuItems, query);
    }
    const ranked = filterCommandPaletteItems(
      items,
      query,
      messageMatchKeys,
      now,
      search.query === query.trim() ? contentMatchByKey : undefined,
      leadKey,
    );
    // Recent threads leave out the open one, which would always lead them;
    // keep the active captain visible so Cmd+K -> Cmd+K can map its shortcut.
    const activeKey = activeThread
      ? scopedThreadKey(activeThread.environmentId, activeThread.id)
      : null;
    return query.trim()
      ? ranked
      : ranked.filter((item) => item.captainKind !== undefined || item.key !== activeKey);
  }, [
    activeSubmenuItem,
    activeThread,
    contentMatchByKey,
    items,
    messageMatchKeys,
    leadKey,
    now,
    query,
    search.query,
  ]);
  const popSubmenu = () => {
    const popped = submenuStack.at(-1);
    if (!popped) return;
    setSubmenuStack((stack) => stack.slice(0, -1));
    setQuery(popped.parentQuery);
    setSelection(null);
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  };
  const activateResult = (item: CommandPaletteResult) => {
    if (item.disabled) return;
    if (item.kind === "submenu" && item.submenuItems) {
      setSubmenuStack((stack) => [
        ...stack,
        { key: item.key, title: item.title, parentQuery: query },
      ]);
      setQuery("");
      setSelection(null);
      listRef.current?.scrollToOffset({ offset: 0, animated: false });
      return;
    }
    close(() => runResult(item));
  };
  const runResult = (item: CommandPaletteResult) => {
    const thread =
      item.kind === "thread" && query.trim() && !query.startsWith(">")
        ? threads.find(
            (candidate) => scopedThreadKey(candidate.environmentId, candidate.id) === item.key,
          )
        : undefined;
    // A message result opens the thread at that message.
    const messageId = item.fromMessages ? contentMatchByKey.get(item.key)?.messageId : undefined;
    if (messageId) requestThreadMessageJump(item.key, messageId);
    // A pick sends its open with the query, always, so the server records it;
    // the thread screen then skips its own open. The open thread is no pick.
    if (thread && !item.secondary) threadOpens.claim(thread.environmentId, thread.id, Date.now());
    if (thread && thread.lastVisitedAt !== undefined && !item.secondary) {
      void visitThread({
        environmentId: thread.environmentId,
        input: {
          threadId: thread.id,
          // The palette's rows hold `updatedAt` through streaming ticks.
          visitedAt:
            readThreadShell({ environmentId: thread.environmentId, threadId: thread.id })
              ?.updatedAt ?? thread.updatedAt,
          opened: true,
          searchQuery: pickedQuery(query),
        },
      });
    }
    item.run();
  };
  const selectedIndex = Math.max(
    0,
    results.findIndex((item) => item.key === selection),
  );
  const selectedKey = results[selectedIndex]?.key;
  // The native list follows the highlighted row. Key presses move it, but so do
  // live thread updates and late message matches that reorder or drop the
  // selected row under a kept selection, so no single handler owns the scroll.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the native list to the highlighted row, which key presses and live result updates both move
  useEffect(() => {
    if (selectedIndex === 0) {
      // Centering before the list measures its height scrolls half the first row out of view.
      listRef.current?.scrollToOffset({ offset: 0, animated: false });
    } else if (selectedKey !== undefined) {
      listRef.current?.scrollToIndex({ index: selectedIndex, animated: false, viewPosition: 0.5 });
    }
  }, [selectedIndex, selectedKey]);

  const dismissed = useRef(false);
  const dismissFallback = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleDismissed = () => {
    if (dismissFallback.current !== null) clearTimeout(dismissFallback.current);
    dismissFallback.current = null;
    if (dismissed.current) return;
    dismissed.current = true;
    // Present navigation sheets only after UIKit has dismissed this modal.
    props.onClose();
    pendingAction.current?.();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the dismiss fallback timer on unmount
  useEffect(
    () => () => {
      if (dismissFallback.current !== null) clearTimeout(dismissFallback.current);
    },
    [],
  );

  function close(run?: () => void) {
    if (closing.current) return;
    closing.current = true;
    pendingAction.current = run ?? null;
    setRebindState(IDLE_KEYBINDING_REBIND_STATE);
    setVisible(false);
    // iOS may drop onDismiss during presentation or competing sheets; a fallback clears stale palette state.
    dismissFallback.current = setTimeout(handleDismissed, 400);
  }

  const applyKeybindingOps = async (ops: ReadonlyArray<KeybindingMutationOp>): Promise<boolean> => {
    if (ops.length === 0) return true;
    if (writableKeybindingEnvironmentIds.length === 0) {
      showRebindNotice(gt`This connection can view keybindings but cannot change them.`);
      return false;
    }
    const includesCaptain = keybindingOpsIncludeCaptainCommand(ops);
    const captainEnvironmentIds = writableKeybindingEnvironmentIds.filter(
      (environmentId) => serverConfigs.get(environmentId)?.captainKeybindings === true,
    );
    if (
      includesCaptain &&
      (!sourceSupportsCaptainKeybindings || captainEnvironmentIds.length === 0)
    ) {
      showRebindNotice(gt`Update server to map captain shortcuts.`);
      return false;
    }
    setIsSavingRebind(true);
    let failed = false;
    for (const op of ops) {
      const targetIds = isCaptainOpenKeybindingCommand(op.input.command)
        ? captainEnvironmentIds
        : writableKeybindingEnvironmentIds;
      const results = await Promise.all(
        targetIds.map((environmentId) =>
          op.kind === "upsert"
            ? upsertKeybinding({ environmentId, input: op.input })
            : removeKeybinding({ environmentId, input: op.input }),
        ),
      );
      if (results.some((result) => result._tag === "Failure")) {
        failed = true;
        break;
      }
    }
    setIsSavingRebind(false);
    if (failed) {
      showRebindNotice(gt`Unable to save keybinding`);
      return false;
    }
    return true;
  };

  const rebindCommandForItem = (item: CommandPaletteResult | undefined) =>
    item
      ? (item.shortcutCommand ??
        (item.kind === "action" ? mobilePaletteKeyToKeybindingCommand(item.key) : null))
      : null;

  const titleForCommand = (command: string): string => {
    const captainThreadId = captainThreadIdFromCommand(command);
    if (captainThreadId !== null) {
      const resolved = resolveCaptainShortcutTarget(
        filterSearchableThreads(threads),
        captainThreadId,
      );
      if (resolved.kind === "captain") {
        return m(msg`Open captain: ${{ captain: resolved.thread.title }}`);
      }
      if (resolved.kind === "unpromoted") {
        return m(msg`Open captain: ${{ captain: resolved.thread.title }} (no longer a captain)`);
      }
      const truncatedId =
        captainThreadId.length > 16 ? `${captainThreadId.slice(0, 12)}…` : captainThreadId;
      return m(msg`Open captain: ${{ id: truncatedId }} (unavailable)`);
    }
    const match = items.find((entry) => mobilePaletteKeyToKeybindingCommand(entry.key) === command);
    return match?.title ?? command;
  };

  const startRebindSelectedItem = () => {
    if (rebindState.phase !== "idle") return;
    const item = results[selectedIndex];
    const canonical = rebindCommandForItem(item);
    if (!canonical || !item) {
      showRebindNotice(gt`Select a command or captain to change its shortcut.`);
      return;
    }
    if (!canWriteKeybindings) {
      showRebindNotice(gt`This connection can view keybindings but cannot change them.`);
      return;
    }
    if (isCaptainOpenKeybindingCommand(canonical) && !sourceSupportsCaptainKeybindings) {
      showRebindNotice(gt`Update server to map captain shortcuts.`);
      return;
    }
    setRebindNotice(null);
    setConflictOptionIndex(0);
    setRebindState(
      startKeybindingCapture(mergedKeybindings, {
        command: canonical,
        title: isCaptainOpenKeybindingCommand(canonical)
          ? m(msg`Open captain: ${{ captain: item.title }}`)
          : item.title,
      }),
    );
  };

  const handleCapturedShortcut = (shortcut: string) => {
    if (rebindState.phase !== "capturing" || isSavingRebind) return;
    if (shortcut === "esc" || shortcut === "escape") {
      setRebindState((current) => cancelKeybindingRebind(current));
      return;
    }
    const transition = receiveCapturedShortcut(rebindState, mergedKeybindings, {
      key: shortcut,
      platform: keybindingPlatform,
    });
    if (transition.ops.length === 0) {
      setConflictOptionIndex(0);
      setRebindState(transition.state);
      return;
    }
    void (async () => {
      const saved = await applyKeybindingOps(transition.ops);
      if (saved) setRebindState(transition.state);
    })();
  };

  const handleRemoveShortcut = () => {
    if (rebindState.phase !== "capturing" || isSavingRebind) return;
    const transition = unbindCurrentRebindTarget(rebindState, mergedKeybindings);
    void (async () => {
      const saved = await applyKeybindingOps(transition.ops);
      if (saved) setRebindState(transition.state);
    })();
  };

  const handleResetShortcut = () => {
    if (rebindState.phase !== "capturing" || isSavingRebind) return;
    const transition = resetCurrentRebindTarget(rebindState, mergedKeybindings);
    void (async () => {
      const saved = await applyKeybindingOps(transition.ops);
      if (saved) setRebindState(transition.state);
    })();
  };

  const handleResolveConflictRebind = () => {
    if (rebindState.phase !== "resolvingConflict" || isSavingRebind) return;
    const transition = resolveConflictWithRebind(rebindState, mergedKeybindings, titleForCommand);
    void (async () => {
      const saved = await applyKeybindingOps(transition.ops);
      if (saved) setRebindState(transition.state);
    })();
  };

  const handleResolveConflictRemove = () => {
    if (rebindState.phase !== "resolvingConflict" || isSavingRebind) return;
    const transition = resolveConflictWithRemove(rebindState, mergedKeybindings);
    void (async () => {
      const saved = await applyKeybindingOps(transition.ops);
      if (saved) setRebindState(transition.state);
    })();
  };

  function onCommand(command: HardwareKeyboardCommand) {
    if (rebindState.phase === "resolvingConflict") {
      if (command === "paletteDismiss") {
        setRebindState((current) => cancelKeybindingRebind(current));
      } else if (command === "paletteNext") {
        setConflictOptionIndex((index) => (index + 1) % 3);
      } else if (command === "palettePrevious") {
        setConflictOptionIndex((index) => (index + 2) % 3);
      } else if (command === "paletteSubmit") {
        if (conflictOptionIndex === 0) handleResolveConflictRebind();
        else if (conflictOptionIndex === 1) handleResolveConflictRemove();
        else setRebindState((current) => cancelKeybindingRebind(current));
      }
      return;
    }
    if (rebindState.phase === "capturing") {
      if (command === "paletteDismiss") {
        setRebindState((current) => cancelKeybindingRebind(current));
      }
      return;
    }
    if (command === "commandPalette") {
      startRebindSelectedItem();
    } else if (command === "paletteDismiss") {
      if (submenuStack.length > 0) {
        popSubmenu();
      } else {
        close();
      }
    } else if (command === "paletteNext" || command === "palettePrevious") {
      setSelection(
        results[nextPaletteIndex(selectedIndex, command === "paletteNext" ? 1 : -1, results.length)]
          ?.key ?? null,
      );
    } else {
      const item = results[threadJumpIndex(command)];
      if (item) activateResult(item);
    }
  }

  const selectedItem = results[selectedIndex];
  const canRebindSelectedItem = canWriteKeybindings && rebindCommandForItem(selectedItem) !== null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onShow={() => inputRef.current?.focus()}
      onRequestClose={() => {
        if (rebindState.phase !== "idle") {
          setRebindState((current) => cancelKeybindingRebind(current));
          return;
        }
        close();
      }}
      onDismiss={handleDismissed}
    >
      <GestureHandlerRootView className="flex-1">
        <T3KeyboardCommands
          enabledCommands={
            rebindState.phase === "resolvingConflict"
              ? [...PALETTE_COMMANDS, "paletteSubmit"]
              : PALETTE_COMMANDS
          }
          customBindingsJson={customBindingsJson}
          captureNextKey={rebindState.phase === "capturing"}
          onCommand={onCommand}
          onCapturedShortcut={handleCapturedShortcut}
        >
          <KeyboardAvoidingView
            behavior="padding"
            className="flex-1 items-center justify-center py-4"
            style={{
              paddingTop: Math.max(16, layout?.safeArea.top ?? 0),
              paddingLeft: 16 + bounds.left,
              paddingRight: 16 + bounds.right,
            }}
          >
            <Pressable
              className="absolute inset-0 bg-backdrop"
              accessibilityLabel={gt`Close command palette`}
              onPress={() => close()}
            />
            <GlassSurface
              accessibilityViewIsModal
              className="bg-sheet"
              tintColorClassName="accent-sheet/20"
              fallbackColor={themeVariables["--color-sheet"]}
              style={{
                width: Math.min(600, width - 32 - bounds.left - bounds.right),
                height: Math.min(520, height - 80),
                flexShrink: 1,
                borderRadius: 20,
              }}
            >
              {rebindState.phase === "capturing" ? (
                <View className="flex-1 justify-between p-5">
                  <View className="gap-4">
                    <View className="flex-row items-center justify-between gap-3">
                      <View className="min-w-0 flex-1 gap-1">
                        <Text className="text-xs text-foreground-muted">
                          {rebindState.target.displaced
                            ? gt`Rebind conflict ${{ step: rebindState.target.displaced.index + 1 }} of ${{ total: rebindState.target.displaced.total }}`
                            : gt`Change keyboard shortcut`}
                        </Text>
                        <Text
                          numberOfLines={1}
                          className="text-base font-t3-semibold text-foreground"
                        >
                          {rebindState.target.title}
                        </Text>
                      </View>
                      <NativeText className="text-sm text-foreground-muted">
                        {rebindState.target.currentRule &&
                        !isTombstoneKeybindingRule(rebindState.target.currentRule)
                          ? formatShortcutForDisplay(
                              rebindState.target.currentRule.shortcut,
                              isApplePlatform,
                            )
                          : gt({ context: "keyboard shortcut with no key assigned" })`Unassigned`}
                      </NativeText>
                    </View>
                    <View className="items-center justify-center rounded-xl border border-dashed border-border bg-subtle px-4 py-8">
                      <Text className="text-base font-t3-medium text-foreground">
                        {isSavingRebind ? gt`Saving shortcut…` : gt`Press new shortcut…`}
                      </Text>
                      <Text className="mt-1 text-center text-xs text-foreground-muted">
                        <T>Press the key combination you want to assign, or press Esc to cancel.</T>
                      </Text>
                    </View>
                    {rebindNotice ? (
                      <Text className="text-xs text-danger-foreground">{rebindNotice}</Text>
                    ) : null}
                  </View>
                  <View className="flex-row flex-wrap justify-end gap-2">
                    {rebindState.target.currentRule &&
                    !isTombstoneKeybindingRule(rebindState.target.currentRule) ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={isSavingRebind}
                        onPress={handleRemoveShortcut}
                        className="rounded-lg border border-border px-3 py-2 active:opacity-75"
                      >
                        <Text className="text-sm text-foreground">
                          <T>Remove shortcut</T>
                        </Text>
                      </Pressable>
                    ) : null}
                    {defaultRulesForCommand(rebindState.target.command).length > 0 &&
                    isCommandCustomized(mergedKeybindings, rebindState.target.command) ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={isSavingRebind}
                        onPress={handleResetShortcut}
                        className="rounded-lg border border-border px-3 py-2 active:opacity-75"
                      >
                        <Text className="text-sm text-foreground">
                          <T>Reset to default</T>
                        </Text>
                      </Pressable>
                    ) : null}
                    <Pressable
                      accessibilityRole="button"
                      disabled={isSavingRebind}
                      onPress={() => setRebindState((current) => cancelKeybindingRebind(current))}
                      className="rounded-lg px-3 py-2 active:opacity-75"
                    >
                      <Text className="text-sm text-foreground-muted">
                        {rebindState.target.displaced ? <T>Skip</T> : <T>Cancel</T>}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              ) : rebindState.phase === "resolvingConflict" ? (
                <View className="flex-1 justify-between p-5">
                  <View className="gap-3">
                    <View className="flex-row items-center justify-between gap-3">
                      <View className="min-w-0 flex-1 gap-1">
                        <Text className="text-base font-t3-semibold text-foreground">
                          <T>Shortcut already assigned</T>
                        </Text>
                        <Text className="text-xs text-foreground-muted">
                          {gt`Already used by ${{ commands: rebindState.conflicts.map((c) => titleForCommand(c.command)).join(", ") }}.`}
                        </Text>
                      </View>
                      <NativeText className="text-sm font-t3-medium text-foreground">
                        {formatShortcutForDisplay(rebindState.proposedShortcut, isApplePlatform)}
                      </NativeText>
                    </View>
                    <View className="gap-2">
                      <Pressable
                        accessibilityRole="button"
                        disabled={isSavingRebind}
                        onPress={() => handleResolveConflictRebind()}
                        className={cn(
                          "rounded-xl border px-3 py-3 active:opacity-75",
                          conflictOptionIndex === 0
                            ? "border-primary/55 bg-primary/20"
                            : "border-border",
                        )}
                      >
                        <Text className="text-sm font-t3-medium text-foreground">
                          {rebindState.conflicts.length === 1
                            ? gt`Change conflicting shortcut`
                            : gt`Change conflicting shortcuts`}
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        disabled={isSavingRebind}
                        onPress={() => handleResolveConflictRemove()}
                        className={cn(
                          "rounded-xl border px-3 py-3 active:opacity-75",
                          conflictOptionIndex === 1
                            ? "border-primary/55 bg-primary/20"
                            : "border-border",
                        )}
                      >
                        <Text className="text-sm font-t3-medium text-foreground">
                          {rebindState.conflicts.length === 1
                            ? gt`Remove conflicting shortcut`
                            : gt`Remove conflicting shortcuts`}
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        disabled={isSavingRebind}
                        onPress={() => setRebindState((current) => cancelKeybindingRebind(current))}
                        className={cn(
                          "rounded-xl border px-3 py-3 active:opacity-75",
                          conflictOptionIndex === 2
                            ? "border-primary/55 bg-primary/20"
                            : "border-border",
                        )}
                      >
                        <Text className="text-sm font-t3-medium text-foreground">{gt`Cancel`}</Text>
                      </Pressable>
                    </View>
                    {rebindNotice ? (
                      <Text className="text-xs text-danger-foreground">{rebindNotice}</Text>
                    ) : null}
                  </View>
                </View>
              ) : (
                <>
                  <View className="px-3 pb-2.5 pt-3.5">
                    <View className="h-[38px] flex-row items-center gap-1.5 pr-2.5 pl-[11px]">
                      {activeSubmenuEntry ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={gt`Back`}
                          onPress={popSubmenu}
                          className="flex-row items-center gap-1 rounded-lg bg-subtle px-2 py-1 active:opacity-75"
                        >
                          <SymbolView
                            name="chevron.left"
                            size={12}
                            tintColorClassName="accent-foreground-secondary"
                          />
                          <Text className="text-xs font-t3-medium text-foreground-secondary">
                            {activeSubmenuEntry.title}
                          </Text>
                        </Pressable>
                      ) : (
                        <SymbolView
                          name="magnifyingglass"
                          size={15}
                          tintColorClassName="accent-foreground-muted"
                          type="monochrome"
                        />
                      )}
                      <TextInput
                        ref={inputRef}
                        accessibilityLabel={
                          activeSubmenuEntry
                            ? activeSubmenuEntry.title
                            : gt`Search commands, projects, and threads`
                        }
                        placeholder={
                          activeSubmenuEntry
                            ? gt`Filter options…`
                            : gt`Search commands, projects, and threads…`
                        }
                        placeholderTextColorClassName="accent-placeholder"
                        autoCorrect={false}
                        autoCapitalize="none"
                        clearButtonMode="while-editing"
                        className="min-h-[34px] flex-1 px-0 py-0 font-sans text-base text-foreground"
                        value={query}
                        onKeyPress={({ nativeEvent }) => {
                          if (
                            nativeEvent.key === "Backspace" &&
                            query.length === 0 &&
                            submenuStack.length > 0
                          ) {
                            popSubmenu();
                          }
                        }}
                        onChangeText={(value) => {
                          setQuery(value);
                          setSelection(null);
                          // The follow effect stays idle when the top row and its key are unchanged,
                          // so a touch-scrolled list would otherwise keep its old offset.
                          listRef.current?.scrollToOffset({ offset: 0, animated: false });
                        }}
                        returnKeyType="go"
                        submitBehavior="submit"
                        onSubmitEditing={() => {
                          const item = results[selectedIndex];
                          if (item) activateResult(item);
                        }}
                      />
                    </View>
                  </View>
                  {/* oxlint-disable-next-line t3code/require-registered-list-scroll -- The palette is a modal with no navigation header to register with. */}
                  <LegendList
                    ref={listRef}
                    data={results}
                    extraData={{
                      selectedKey,
                      contentMatchByKey,
                      query: search.query,
                      mergedKeybindings,
                    }}
                    keyboardShouldPersistTaps="handled"
                    keyExtractor={(item) => item.key}
                    estimatedItemSize={ROW_MIN_HEIGHT}
                    recycleItems
                    contentContainerStyle={{ paddingBottom: 8 }}
                    ListEmptyComponent={
                      <Text className="p-5 text-center text-foreground-muted">
                        {search.isPending
                          ? gt`Searching…`
                          : search.failed
                            ? gt`Couldn't search messages`
                            : gt`No results`}
                      </Text>
                    }
                    // Message results from slower environments may still arrive below.
                    ListFooterComponent={
                      results.length > 0 && search.isPending && !query.startsWith(">") ? (
                        <Text className="px-5 pt-2 text-xs text-foreground-muted">
                          <T>Searching messages…</T>
                        </Text>
                      ) : undefined
                    }
                    renderItem={({ item, index }) => {
                      const shortcutKey =
                        item.shortcutCommand ?? (item.kind === "action" ? item.key : null);
                      const isLeadingCaptain = item.captainKind !== undefined && !item.fromMessages;
                      const prev = index > 0 ? results[index - 1] : undefined;
                      const prevIsLeadingCaptain =
                        prev !== undefined && prev.captainKind !== undefined && !prev.fromMessages;
                      const showMessagesHeader =
                        item.fromMessages && !item.leads && !prev?.fromMessages;
                      const showAfterCaptainsHeader =
                        prevIsLeadingCaptain && !isLeadingCaptain && !showMessagesHeader;
                      return (
                        <>
                          {isLeadingCaptain && index === 0 ? (
                            <Text
                              className="px-5 pt-2 text-xs text-foreground-muted"
                              style={{ minHeight: 26 }}
                            >
                              <T>Captains</T>
                            </Text>
                          ) : null}
                          {showAfterCaptainsHeader ? (
                            <Text
                              className="px-5 pt-2 text-xs text-foreground-muted"
                              style={{ minHeight: 26 }}
                            >
                              {item.kind === "thread"
                                ? m(msg("Threads"))
                                : item.kind === "project"
                                  ? m(msg("Projects"))
                                  : m(msg("Actions"))}
                            </Text>
                          ) : null}
                          {showMessagesHeader ? (
                            <Text
                              className="px-5 pt-2 text-xs text-foreground-muted"
                              style={{ minHeight: 26 }}
                            >
                              <T>In messages</T>
                            </Text>
                          ) : null}
                          <PaletteRow
                            item={item}
                            index={index}
                            selected={item.key === selectedKey}
                            shortcutLabel={
                              shortcutKey
                                ? mobileShortcutLabelForPaletteItem(
                                    shortcutKey,
                                    mergedKeybindings,
                                    isApplePlatform,
                                  )
                                : null
                            }
                            searchMatch={
                              item.fromMessages ? contentMatchByKey.get(item.key) : undefined
                            }
                            searchQuery={search.query}
                            onSelect={() => activateResult(item)}
                          />
                        </>
                      );
                    }}
                  />
                  {rebindNotice || canRebindSelectedItem ? (
                    <View className="flex-row items-center justify-between border-t border-border px-4 py-2">
                      <Text className="text-xs text-foreground-muted">
                        {rebindNotice ??
                          (isApplePlatform ? gt`⌘K Rebind shortcut` : gt`Ctrl+K Rebind shortcut`)}
                      </Text>
                    </View>
                  ) : null}
                </>
              )}
            </GlassSurface>
          </KeyboardAvoidingView>
        </T3KeyboardCommands>
      </GestureHandlerRootView>
    </Modal>
  );
}
