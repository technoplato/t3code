import { isReadAloudActive } from "@t3tools/client-runtime/read-aloud";
import { selectSpeakableReplies } from "@t3tools/client-runtime/read-aloud-replies";
import { canShareWithGuest } from "@t3tools/client-runtime/state/guest-share";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import { threadCanChangeProject } from "@t3tools/client-runtime/state/peerLinks";
import { homeProjectGroupOrder } from "@t3tools/client-runtime/state/home-project-scopes";
import {
  deriveProjectGroupLabel,
  pickableProjectGroups,
  sameProjectGroupOrder,
  sortProjectsByGroupOrder,
} from "@t3tools/client-runtime/state/project-grouping";
import { projectGroupThemeState } from "@t3tools/client-runtime/state/project-theme";
import { quietThreadShellList } from "@t3tools/client-runtime/state/threads";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  claimThreadOpen,
  filterSearchableThreads,
  leadFor,
  nextShownOrder,
  threadSearchSubject,
  type EnvironmentThreadSearchMatch,
  type ShownOrder,
} from "@t3tools/client-runtime/state/thread-search";
import { pickTriageEnvironment } from "@t3tools/client-runtime/state/triage-target";
import {
  buildOpenOnDeviceSubmenu,
  buildReadAloudPaletteActions,
  type CurrentThreadPaletteIcon,
} from "@t3tools/client-runtime/state/thread-command-palette-actions";
import { unreadNotificationCountSubtitle } from "@t3tools/client-runtime/state/unread-notifications";
import {
  IDLE_KEYBINDING_REBIND_STATE,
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
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  THREAD_JUMP_KEYBINDING_COMMANDS,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts/keybindings";
import { mergeWithDefaultKeybindings } from "@t3tools/shared/keybindings";
import { MOBILE_THEME_OPTIONS } from "@t3tools/shared/mobileTheme";
import {
  foldSearchQuery,
  isMessageWordMatch,
  PALETTE_MESSAGE_LIMIT,
  pickedQuery,
  projectSearchPathTerm,
  rankMessageMatches,
  threadRecentUse,
} from "@t3tools/shared/paletteSearch";
import { searchMatchHintLabel } from "@t3tools/shared/paletteSearchCopy";
import { POP_DIRECTIONAL_ISOLATE, textDirectionIsolate } from "@t3tools/shared/textDirection";
import { T3UIKit } from "app-t3uikit";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Platform } from "nitro-ui-core";
import {
  ListDataSource,
  List,
  type ListRenderers,
  renderRoot,
  Text,
  TextInput,
  type TextInputRef,
  View,
  ViewController,
} from "nitro-ui-renderer";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import {
  activeNavigationRouteAtom,
  canToggleActiveInspector,
  canToggleActiveSidebar,
  openAppLink,
  openNewChatWithDraft,
  openTabDetail,
} from "../../navigation/rootNavigation.ts";
import { useCanFoldCaptain } from "../../state/captainFold.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { beginNewChat, newChatDraftAtom, selectNewChatProject } from "../../state/newChat.ts";
import { readNewThreadProject } from "../../state/newThreadProject.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { projectEnvironment, projectGroupsAtom } from "../../state/projects.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { remoteOpenEnvironment, useRemoteOpenDevices } from "../../state/remoteOpen.ts";
import { tandemListenEnvironment, useTandemListenState } from "../../state/tandemListen.ts";
import { currentNitroClientId } from "../../connection/backgroundActivity.ts";
import { readEnvironmentScope, serverEnvironment } from "../../state/server.ts";
import { useThreadSearch } from "../../state/threadList.ts";
import {
  environmentProjects,
  environmentThreadDetails,
  environmentThreadShells,
  steadyNavigationThreadShellsAtom,
  threadEnvironment,
} from "../../state/threads.ts";
import { launchingChatsAtom, withLaunchingThreads } from "../../state/threadOutbox.ts";
import { unreadNotificationCountAtom } from "../../state/unreadNotifications.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ProjectFavicon } from "../../ui/ProjectFavicon.tsx";
import { usePublishedEnvironmentThemes } from "../../ui/ProjectThemeProvider.tsx";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { alert, setHardwareKeyboardCapture } from "../../ui/uikit.ts";
import { nitroThemeDisplayName } from "../settings/AppearanceScreen.tsx";
import { readAloudController } from "../readAloud/playback.ts";
import { alertReadAloudError } from "../readAloud/ReadAloudButton.tsx";
import {
  enableNitroReadAloud,
  toggleNitroReadAloud,
  useNitroReadAloudSettings,
} from "../readAloud/readAloudSync.ts";
import { useCanMoveThreadWorkspace } from "../thread/useThreadWorkspace.ts";
import { startTriage } from "../triage/useStartTriage.ts";
import {
  type CommandPaletteItem,
  type CommandPaletteResult,
  filterCommandPaletteItems,
  filterCommandPaletteSubmenuItems,
  nextPaletteIndex,
} from "./commandPaletteItems.ts";
import {
  getRegisteredHardwareKeyboardCommands,
  type HardwareKeyboardCommand,
  subscribeToHardwareKeyboardCommandRegistrations,
  threadJumpIndex,
} from "./hardwareKeyboardCommands.ts";

export const PALETTE_HARDWARE_COMMANDS: ReadonlyArray<HardwareKeyboardCommand> = [
  "commandPalette",
  "paletteDismiss",
  "paletteNext",
  "palettePrevious",
  "paletteSubmit",
  ...THREAD_JUMP_KEYBINDING_COMMANDS,
];

export const commandPaletteOpenAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:command-palette-open"),
);

const queryAtom = Atom.make("").pipe(Atom.keepAlive);
const openedAtAtom = Atom.make(0).pipe(Atom.keepAlive);
const selectionAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive);
const submenuStackAtom = Atom.make<
  ReadonlyArray<{ readonly key: string; readonly title: string; readonly parentQuery: string }>
>([]).pipe(Atom.keepAlive);

const ACTION_ICONS: Readonly<Record<string, string>> = {
  newTask: "square.and.pencil",
  newThread: "square.and.pencil",
  newWindow: "macwindow.badge.plus",
  addProject: "folder.badge.plus",
  unreadNotifications: "bell.badge",
  settings: "gearshape",
  appearance: "paintbrush",
  toggleBoringSidebar: "folder",
  threadRows: "text.alignleft",
  environments: "desktopcomputer",
  scheduledTasks: "clock",
  usage: "chart.bar.xaxis",
  wrapped: "star",
  archive: "archivebox",
  triage: "stethoscope",
  agents: "person.2",
  files: "doc.text",
  terminal: "terminal",
  review: "doc.plaintext",
  copyThreadReference: "link",
  shareWithGuest: "person.badge.plus",
  moveWorkspace: "folder",
  toggleSidebar: "sidebar.left",
  toggleInspector: "sidebar.right",
  toggleFullscreenComposer: "arrow.up.left.and.arrow.down.right",
  toggleCaptainThreads: "person.2",
  toggleTandemListen: "waveform",
  previousMessage: "chevron.up",
  nextMessage: "chevron.down",
  jumpToLastRead: "bookmark.fill",
  returnToOrigin: "arrow.uturn.backward",
  scrollToEnd: "arrow.down.to.line",
};

const ROW_MIN_HEIGHT = 50;

function nitroDeviceIcon(icon: CurrentThreadPaletteIcon): string {
  switch (icon) {
    case "device-phone":
      return "iphone";
    case "device-tablet":
      return "ipad";
    case "device-laptop":
      return "laptopcomputer";
    case "device-desktop":
      return "desktopcomputer";
    case "device-vision":
      return "eye";
    case "device-web":
      return "globe";
    case "read-aloud":
      return Platform.OS === "ios" ? "speaker.wave.2" : "waveform";
    case "read-aloud-off":
      return "slash.circle";
    case "read-aloud-stop":
      return "stop.fill";
    case "tandem-listen":
      return "waveform";
    case "tandem-listen-stop":
      return "stop.fill";
    default:
      return "square.and.arrow.up";
  }
}

function itemIcon(item: CommandPaletteItem): string {
  if (item.icon) return item.icon;
  if (item.kind === "thread") return "text.bubble";
  return ACTION_ICONS[item.key] ?? "ellipsis";
}

function scopedKey(environmentId: EnvironmentId, id: string): string {
  return `${environmentId}:${id}`;
}

type PaletteListRow = {
  section: { readonly title: string };
  item: {
    readonly item: CommandPaletteResult;
    readonly index: number;
    readonly selected: boolean;
    readonly shortcutLabel: string | null;
    readonly detail: string | null;
  };
  /** `footer` is the note under results that more may still arrive. */
  status: { readonly text: string; readonly footer: boolean };
};

type PaletteHandlers = {
  readonly select: (item: CommandPaletteResult) => void;
};

const PaletteHandlersContext = createContext<React.RefObject<PaletteHandlers> | null>(null);

function PaletteRowView(props: PaletteListRow["item"]) {
  const theme = useTheme();
  const handlers = useContext(PaletteHandlersContext);
  const { item, index, selected, shortcutLabel, detail } = props;
  const fg = theme.foreground;
  const muted = theme.muted;

  return (
    <View layout={{ paddingLeft: 8, paddingRight: 8 }}>
      <Pressable
        onPress={() => handlers?.current.select(item)}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          minHeight: ROW_MIN_HEIGHT,
          paddingLeft: 12,
          paddingRight: 12,
          paddingTop: 4,
          paddingBottom: 4,
        }}
        style={{
          // apps/mobile's thread-selected reads as grey on its glass card, but is the sheet's own
          // color here.
          background: selected ? theme.splitSelection : theme.screenClear,
          cornerRadius: 12,
          cornerCurve: "continuous",
        }}
      >
        <View layout={{ flex: 1 }}>
          <View layout={{ flexDirection: "row", alignItems: "center" }}>
            <View layout={{ width: 40, paddingRight: 12, alignItems: "center" }}>
              {item.project ? (
                <ProjectFavicon
                  environmentId={item.project.environmentId}
                  faviconPath={item.project.faviconPath}
                  projectIcon={item.project.projectIcon}
                  projectTitle={item.project.title}
                  size={20}
                  workspaceRoot={item.project.workspaceRoot}
                />
              ) : (
                <Icon name={itemIcon(item)} size={20} color={theme.icon} />
              )}
            </View>
            <Text
              fontSize={16}
              color={fg}
              numberOfLines={1}
              iosRenderer="label"
              ellipsizeMode="tail"
              layout={{ flex: 1 }}
            >
              {item.title}
            </Text>
          </View>
          {detail ? (
            <View layout={{ paddingLeft: 40 }}>
              <Text
                fontSize={14}
                color={muted}
                numberOfLines={1}
                iosRenderer="label"
                ellipsizeMode="tail"
              >
                {detail}
              </Text>
            </View>
          ) : null}
        </View>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {item.checked ? <Icon name="checkmark" size={14} color={theme.primaryText} /> : null}
          {item.kind === "submenu" ? <Icon name="chevron.right" size={13} color={muted} /> : null}
          {shortcutLabel ? (
            <Text fontSize={14} color={muted} textAlign="end">
              {shortcutLabel}
            </Text>
          ) : index < 9 ? (
            <Text fontSize={14} color={muted} textAlign="end" layout={{ minWidth: 32 }}>
              {Platform.OS === "ios" ? `⌘${index + 1}` : `Ctrl+${index + 1}`}
            </Text>
          ) : null}
        </View>
      </Pressable>
    </View>
  );
}

const renderers: ListRenderers<PaletteListRow> = {
  section: ({ item }) => <PaletteSectionHeader title={item.data.title} />,
  item: ({ item }) => <PaletteRowView {...item.data} />,
  status: ({ item }) => <PaletteStatusRow {...item.data} />,
};

function PaletteSectionHeader(props: { readonly title: string }) {
  const theme = useTheme();
  return (
    <View layout={{ paddingLeft: 20, paddingRight: 20, paddingTop: 8, minHeight: 26 }}>
      <Text fontSize={13} color={theme.muted}>
        {props.title}
      </Text>
    </View>
  );
}

function PaletteStatusRow(props: PaletteListRow["status"]) {
  const theme = useTheme();
  return props.footer ? (
    <View layout={{ paddingLeft: 20, paddingRight: 20, paddingTop: 8 }}>
      <Text fontSize={13} color={theme.muted}>
        {props.text}
      </Text>
    </View>
  ) : (
    <View layout={{ padding: 20, alignItems: "center" }}>
      <Text fontSize={16} color={theme.muted}>
        {props.text}
      </Text>
    </View>
  );
}

let paletteKeyDispatcher: ((command: HardwareKeyboardCommand) => void) | null = null;
let paletteCommandRunner: ((command: HardwareKeyboardCommand) => void) | null = null;
let pendingAfterDismiss: (() => void) | null = null;

function closeWithAction(action?: () => void) {
  pendingAfterDismiss = action ?? null;
  dismissCommandPalette();
}

/** The sheet's root outlives a dismissal; its content mounts only while open, so nothing subscribes after. */
function CommandPaletteContent() {
  return useAtomValue(commandPaletteOpenAtom) ? <OpenCommandPaletteContent /> : null;
}

function OpenCommandPaletteContent() {
  const theme = useTheme();
  const m = useMessages();
  const projectOrder = useAtomValue(projectOrderFamily(m));
  const insets = useSafeArea("left", "right");
  const bottomInset = useBottomInset();
  const query = useAtomValue(queryAtom);
  const submenuStack = useAtomValue(submenuStackAtom);
  const now = useAtomValue(openedAtAtom);
  const activeRoute = useAtomValue(activeNavigationRouteAtom);
  const presentationById = useAtomValue(environmentPresentations.presentationsAtom);
  // The items and results derive from this; a new array would filter them again on every key press.
  const presentations = useMemo(() => [...presentationById.values()], [presentationById]);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const projectGroups = useAtomValue(projectGroupsAtom);
  const publishedThemes = usePublishedEnvironmentThemes();
  const unreadCount = useAtomValue(unreadNotificationCountAtom);
  const threads = useAtomValue(paletteThreadShellsAtom);
  const draft = useAtomValue(newChatDraftAtom);
  const boringSidebarEnabled = useAtomValue(preferencesAtom, (prefs) => prefs.boringSidebarEnabled);
  const projectThemesEnabled = useAtomValue(preferencesAtom, (prefs) => prefs.projectThemesEnabled);

  const selection = useAtomValue(selectionAtom);
  const inputRef = useRef<TextInputRef | null>(null);
  const [rebindState, setRebindState] = useState<KeybindingRebindState>(
    IDLE_KEYBINDING_REBIND_STATE,
  );
  const [conflictOptionIndex, setConflictOptionIndex] = useState(0);
  const [isSavingRebind, setIsSavingRebind] = useState(false);
  const [rebindNotice, setRebindNotice] = useState<string | null>(null);
  const rebindNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isApplePlatform = Platform.OS === "ios";
  const keybindingPlatform = isApplePlatform ? "MacIntel" : "Linux";
  const keybindingsSource = useMemo(
    () =>
      selectPrimaryKeybindingsSource(
        presentations.map((entry) => ({
          environmentId: entry.entry.target.environmentId,
          connected: entry.connection.phase === "connected",
          serverConfig: entry.serverConfig,
        })),
      ),
    [presentations],
  );
  const mergedKeybindings = useMemo<ResolvedKeybindingsConfig>(
    () => mergeWithDefaultKeybindings(keybindingsSource?.serverConfig?.keybindings ?? []),
    [keybindingsSource],
  );
  const sourceSupportsCaptainKeybindings =
    keybindingsSource?.serverConfig?.captainKeybindings === true;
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
  useEffect(
    () => () => {
      if (rebindNoticeTimerRef.current !== null) {
        clearTimeout(rebindNoticeTimerRef.current);
      }
      setHardwareKeyboardCapture(false, undefined);
    },
    [],
  );

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 60);
    return () => clearTimeout(timer);
  }, []);

  const activeThreadRef: ScopedThreadRef | null = activeRoute.threadRef;
  const canFoldCaptain = useCanFoldCaptain(activeThreadRef);
  const registeredCommands = useSyncExternalStore(
    subscribeToHardwareKeyboardCommandRegistrations,
    getRegisteredHardwareKeyboardCommands,
    getRegisteredHardwareKeyboardCommands,
  );
  const activeThread = useAtomValue(
    activeThreadRef
      ? environmentThreadShells.quietThreadShellAtom(activeThreadRef)
      : NO_THREAD_SHELL,
  );
  const activeThreadProjection = useAtomValue(
    activeThreadRef
      ? environmentThreadDetails.quietThreadAtom(activeThreadRef)
      : NO_THREAD_PROJECTION,
  );
  const readAloudSettings = useNitroReadAloudSettings();
  const readAloudState = useSyncExternalStore(
    readAloudController.subscribe,
    readAloudController.getSnapshot,
    readAloudController.getSnapshot,
  );
  const connectedEnvironments = useMemo(
    () => presentations.filter((entry) => entry.connection.phase === "connected"),
    [presentations],
  );
  const searchEnvironmentIds = useMemo(
    () => connectedEnvironments.map((entry) => entry.entry.target.environmentId),
    [connectedEnvironments],
  );
  const labelByEnvironmentId = useMemo(
    () =>
      new Map(
        presentations.map(
          (entry) => [entry.entry.target.environmentId, entry.entry.target.label] as const,
        ),
      ),
    [presentations],
  );
  const environmentLabels = useMemo(
    () =>
      presentations.length > 1
        ? Object.fromEntries(
            searchEnvironmentIds.flatMap((id) => {
              const label = labelByEnvironmentId.get(id);
              return label ? [[id, label] as const] : [];
            }),
          )
        : undefined,
    [labelByEnvironmentId, presentations.length, searchEnvironmentIds],
  );

  const search = useThreadSearch(
    searchEnvironmentIds,
    query.startsWith(">") ? "" : query,
    environmentLabels ? { environmentLabels } : {},
  );

  const draftEnvironmentId = activeRoute.name === "NewChat" ? (draft?.environmentId ?? null) : null;
  const triageEnvironmentId = pickTriageEnvironment({
    onScreen: activeThreadRef?.environmentId ?? draftEnvironmentId,
    connected: searchEnvironmentIds,
    supportsTriage: (environmentId) =>
      appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.environment
        .capabilities.triage === true,
  });
  const triagePermitted = useAtomValue(
    serverEnvironment.prepareTriage.permissionAtom(triageEnvironmentId),
  );
  const triageCapable =
    triageEnvironmentId !== null &&
    appAtomRegistry.get(serverEnvironment.configValueAtom(triageEnvironmentId))?.environment
      .capabilities.triage === true;
  const canTriage = triagePermitted && triageCapable;
  const guestSharePermitted = useAtomValue(
    serverEnvironment.createGuestShare.permissionAtom(activeThreadRef?.environmentId ?? null),
  );
  // Selected, so a provider status push that replaces the config leaves the palette alone.
  const shareWithGuestAllowed = useAtomValue(
    serverEnvironment.configValueAtom(activeThreadRef?.environmentId ?? null),
    (config) => canShareWithGuest(guestSharePermitted, config ?? undefined),
  );
  const canMoveWorkspace = useCanMoveThreadWorkspace(activeThreadRef?.environmentId ?? null);
  const remoteOpenPermitted = useAtomValue(
    remoteOpenEnvironment.openThread.permissionAtom(activeThreadRef?.environmentId ?? null),
  );
  const remoteOpenDevices = useRemoteOpenDevices(activeThreadRef?.environmentId ?? null);
  const tandemListenPermitted = useAtomValue(
    tandemListenEnvironment.start.permissionAtom(activeThreadRef?.environmentId ?? null),
  );
  const { state: tandemListenState, autoSend: tandemListenAutoSend } = useTandemListenState(
    activeThreadRef?.environmentId ?? null,
    activeThreadRef?.threadId ?? null,
  );

  const contentMatchByKey = useMemo(
    () =>
      new Map(
        search.matches
          .filter((match) => match.source === "user" || match.source === "assistant")
          .map((match) => [scopedKey(match.environmentId, match.threadId), match] as const),
      ),
    [search.matches],
  );

  const items = useMemo((): CommandPaletteItem[] => {
    const runCommand = (cmd: HardwareKeyboardCommand) => paletteCommandRunner?.(cmd);
    const actions: CommandPaletteItem[] = [
      {
        key: "newTask",
        kind: "action",
        title: m(msg("New thread in…")),
        searchTerms: ["new task", "chat", "create", "project"],
        run: () => runCommand("newTask"),
      },
      {
        key: "addProject",
        kind: "action",
        title: m(msg("Add project")),
        searchTerms: ["folder", "clone", "repository", "git"],
        run: () => openTabDetail("Chats", "AddProject"),
      },
      {
        key: "unreadNotifications",
        kind: "action",
        title: m(msg("Show unread notifications")),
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
        run: () => openAppLink({ kind: "settings", screen: { name: "UnreadNotifications" } }),
      },
      {
        key: "settings",
        kind: "action",
        title: m(msg("Open settings")),
        searchTerms: ["preferences", "configuration"],
        run: () => openAppLink({ kind: "settings", screen: { name: "Settings" } }),
      },
      {
        key: "appearance",
        kind: "action",
        title: m(msg("Appearance")),
        searchTerms: ["theme", "colors", "dark", "light"],
        run: () => openAppLink({ kind: "settings", screen: { name: "Appearance" } }),
      },
      {
        key: "threadRows",
        kind: "action",
        title: m(msg("Thread rows")),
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
        run: () => openAppLink({ kind: "settings", screen: { name: "ThreadRows" } }),
      },
      {
        key: "environments",
        kind: "action",
        title: m(msg("Manage environments")),
        searchTerms: ["connections", "server", "remote"],
        run: () => openAppLink({ kind: "settings", screen: { name: "Environments" } }),
      },
      {
        key: "scheduledTasks",
        kind: "action",
        title: m(msg("Scheduled tasks")),
        searchTerms: ["schedule", "automations", "recurring"],
        run: () => openAppLink({ kind: "settings", screen: { name: "ScheduledTasks" } }),
      },
      {
        key: "tools",
        kind: "action",
        title: m(msg("MCP servers")),
        searchTerms: ["tools", "mcp", "sign in", "oauth"],
        run: () => openAppLink({ kind: "settings", screen: { name: "Tools" } }),
      },
      {
        key: "homeWidgets",
        kind: "action",
        title: m(msg("Home Screen widgets")),
        searchTerms: ["widget"],
        run: () => openAppLink({ kind: "settings", screen: { name: "HomeWidgets" } }),
      },
      {
        key: "wrapped",
        kind: "action",
        title: m(msg("Open Wrapped 2026")),
        searchTerms: ["wrapped", "year", "recap", "review", "stats", "share"],
        run: () => openAppLink({ kind: "wrapped" }),
      },
      {
        key: "usage",
        kind: "action",
        title: m(msg({ context: "command, opens usage settings" })`Usage`),
        searchTerms: ["limits", "accounts", "quota"],
        run: () => openAppLink({ kind: "usage" }),
      },
      {
        key: "archive",
        kind: "action",
        title: m(msg("Archived threads")),
        searchTerms: ["restore", "history"],
        run: () => openAppLink({ kind: "settings", screen: { name: "Archive" } }),
      },
    ];

    if (canToggleActiveInspector()) {
      actions.push({
        key: "toggleInspector",
        kind: "action",
        title: m(msg("Toggle inspector")),
        searchTerms: ["inspector", "pane", "sidebar", "right", "files", "git", "panel"],
        run: () => runCommand("toggleInspector"),
      });
    }
    if (canToggleActiveSidebar()) {
      actions.push({
        key: "toggleSidebar",
        kind: "action",
        title: m(msg("Toggle sidebar")),
        searchTerms: ["sidebar", "pane", "left", "split", "list"],
        run: () => runCommand("toggleSidebar"),
      });
    }

    actions.push({
      key: "toggleBoringSidebar",
      kind: "action",
      title: boringSidebarEnabled
        ? m(msg("Turn off boring sidebar"))
        : m(msg("Turn on boring sidebar")),
      searchTerms: [
        "toggle boring sidebar",
        "group by project",
        "project folders",
        m(msg("Boring sidebar (group by project)")),
      ],
      run: () => void savePreferences({ boringSidebarEnabled: !boringSidebarEnabled }),
    });

    if (canTriage && triageEnvironmentId !== null) {
      const label = labelByEnvironmentId.get(triageEnvironmentId);
      actions.push({
        key: "triage",
        kind: "action",
        title: m(msg("Triage an issue")),
        detail: label ? m(msg`On ${{ environment: label }}`) : m(msg("On this machine")),
        searchTerms: ["triage", "bug", "issue", "report", "broken", "debug", "help", "support"],
        run: () => void startTriage(triageEnvironmentId),
      });
    }

    const projectByKey = new Map(
      projects.map((project) => [scopedKey(project.environmentId, project.id), project] as const),
    );
    const activeProject = activeThread
      ? (projectByKey.get(scopedKey(activeThread.environmentId, activeThread.projectId)) ?? null)
      : activeRoute.name === "NewChat" && draft?.environmentId && draft?.projectId
        ? (projectByKey.get(scopedKey(draft.environmentId, draft.projectId)) ?? null)
        : null;

    const themeOptions: ReadonlyArray<{
      readonly id: string;
      readonly label: string;
      readonly searchTerms: ReadonlyArray<string>;
    }> = [
      ...MOBILE_THEME_OPTIONS.filter((option) => option.id !== "material-you").map((option) => ({
        id: option.id,
        label: nitroThemeDisplayName(option, m),
        searchTerms:
          option.id === "black-flag"
            ? ["black-flag", "black flag", "obsidian", "noir"]
            : option.id === "scribe"
              ? ["tandem", "scribe", "gilded plum", "plum", "gold", "purple"]
              : [option.id],
      })),
      ...publishedThemes.map((entry) => ({
        id: entry.id,
        label: entry.label,
        searchTerms: [entry.id],
      })),
    ];
    const applyGroupTheme = (
      members: ReadonlyArray<(typeof projects)[number]>,
      themeId: string | null,
    ) => {
      void (async () => {
        for (const member of members) {
          const result = await runAtomCommand(
            appAtomRegistry,
            projectEnvironment.update,
            { environmentId: member.environmentId, input: { projectId: member.id, themeId } },
            { reportFailure: false },
          );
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
          title: m(msg("App theme")),
          ...(includeNestedTitle ? { nestedTitle: m(msg("Project theme: App theme")) } : {}),
          checked: state.kind === "default",
          searchTerms: ["app default", "reset", "inherit", "clear", "none"],
          run: () => applyGroupTheme(groupMembers, null),
        },
        ...themeOptions.map((option) => ({
          key: `projectTheme:${groupKey}:${option.id}`,
          kind: "action" as const,
          icon: "paintbrush",
          title: option.label,
          ...(includeNestedTitle
            ? { nestedTitle: m(msg`Project theme: ${{ theme: option.label }}`) }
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
          presentationById.get(member.environmentId)?.serverConfig?.environment.capabilities
            .projectThemes === true &&
          readEnvironmentScope(member.environmentId, AuthOrchestrationOperateScope),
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
          title: m(msg`Project theme: ${{ project: activeLabel }}`),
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
            title: m(msg`Reset ${{ project: activeLabel }} to app theme`),
            searchTerms: ["reset project theme", "clear project theme", "app default", activeLabel],
            run: () => applyGroupTheme(activeMembers, null),
          });
        }
      }
    }
    const themeableGroups = pickableProjectGroups(projectGroups).filter((group) =>
      canThemeMembers(group.members.map((member) => member.project)),
    );
    if (themeableGroups.length > 0) {
      actions.push({
        key: "projectThemeAny",
        kind: "submenu",
        icon: "paintbrush",
        title: m(msg("Set theme for a project…")),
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
              ? m(msg("Mixed"))
              : state.kind === "default"
                ? m(msg("App theme"))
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
      title: projectThemesEnabled
        ? m(msg("Turn off project themes"))
        : m(msg("Turn on project themes")),
      searchTerms: ["project themes", "window themes", "toggle project themes", "theme"],
      run: () => void savePreferences({ projectThemesEnabled: !projectThemesEnabled }),
    });

    if (activeProject) {
      actions.unshift({
        key: "newThread",
        kind: "action",
        title: m(msg`New thread in ${{ project: activeProject.title }}`),
        searchTerms: ["new task", "chat", "create"],
        run: () => {
          const project = readNewThreadProject(activeProject);
          beginNewChat();
          selectNewChatProject(project.environmentId, project.id);
          openNewChatWithDraft();
        },
      });
    }

    if (registeredCommands.has("toggleFullscreenComposer")) {
      actions.push({
        key: "toggleFullscreenComposer",
        kind: "action",
        icon: "arrow.up.left.and.arrow.down.right",
        title: m(msg("Toggle full-screen composer")),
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
        title: m(msg("Toggle live threads on the captain card")),
        searchTerms: ["captain", "live threads", "fold", "unfold", "expand", "collapse", "list"],
        run: () => runCommand("toggleCaptainThreads"),
      });
    }

    if (activeThreadRef && tandemListenPermitted && tandemListenState.visible) {
      actions.push({
        key: "toggleTandemListen",
        kind: "action",
        icon: tandemListenState.listeningHere ? "stop.fill" : "waveform",
        title: tandemListenState.listeningHere
          ? m(msg("Stop Tandem Listen"))
          : m(msg("Start Tandem Listen")),
        detail: tandemListenState.listeningHere
          ? tandemListenState.lineCount > 0
            ? m(msg("Send captured speech"))
            : m(msg("Listening"))
          : m(msg("Capture live Tandem speech in this thread")),
        searchTerms: [
          "tandem",
          "listen",
          "start listen",
          "stop listen",
          "voice",
          "speech",
          "hands free",
        ],
        run: () => {
          const clientId = currentNitroClientId();
          if (tandemListenState.listeningHere) {
            void runAtomCommand(
              appAtomRegistry,
              tandemListenEnvironment.stop,
              {
                environmentId: activeThreadRef.environmentId,
                input: {
                  threadId: activeThreadRef.threadId,
                  ...(clientId ? { clientId } : {}),
                  send: tandemListenState.autoSend,
                },
              },
              { reportFailure: false },
            ).then((result) => {
              if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                alert(
                  m(msg("Failed to stop Tandem Listen")),
                  atomCommandFailureMessage(result, m) ?? m(msg("Please try again.")),
                );
              }
            });
          } else {
            void runAtomCommand(
              appAtomRegistry,
              tandemListenEnvironment.start,
              {
                environmentId: activeThreadRef.environmentId,
                input: {
                  threadId: activeThreadRef.threadId,
                  ...(clientId ? { clientId } : {}),
                  autoSend: tandemListenAutoSend,
                },
              },
              { reportFailure: false },
            ).then((result) => {
              if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                alert(
                  m(msg("Failed to start Tandem Listen")),
                  atomCommandFailureMessage(result, m) ?? m(msg("Please try again.")),
                );
              }
            });
          }
        },
      });
      if (tandemListenState.listeningHere) {
        actions.push({
          key: "current-thread:tandem-listen:cancel",
          kind: "action",
          icon: "stop.fill",
          title: m(msg("Cancel Tandem Listen")),
          detail: m(msg("Discard captured lines")),
          searchTerms: ["tandem", "listen", "cancel", "discard", "voice"],
          run: () => {
            void runAtomCommand(
              appAtomRegistry,
              tandemListenEnvironment.cancel,
              {
                environmentId: activeThreadRef.environmentId,
                input: { threadId: activeThreadRef.threadId },
              },
              { reportFailure: false },
            ).then((result) => {
              if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                alert(
                  m(msg("Failed to cancel Tandem Listen")),
                  atomCommandFailureMessage(result, m) ?? m(msg("Please try again.")),
                );
              }
            });
          },
        });
      }
    }

    const latestReply = selectSpeakableReplies(activeThreadProjection?.projection ?? null).latest;
    const readAloudDescriptors = buildReadAloudPaletteActions(
      {
        enabled: readAloudSettings.provider !== "off",
        isReading: isReadAloudActive(readAloudState),
        hasAssistantReply: latestReply !== null,
      },
      m,
    );
    for (const descriptor of readAloudDescriptors) {
      actions.push({
        key: `current-thread:${descriptor.id}`,
        kind: "action",
        icon: nitroDeviceIcon(descriptor.icon),
        title: descriptor.title,
        ...(descriptor.detail ? { detail: descriptor.detail } : {}),
        searchTerms: descriptor.searchTerms,
        run: () => {
          if (descriptor.id === "read-aloud:toggle") {
            toggleNitroReadAloud();
          } else if (descriptor.id === "read-aloud:stop") {
            readAloudController.stop();
          } else if (
            descriptor.id === "read-aloud:read-last" &&
            activeThreadRef !== null &&
            latestReply !== null
          ) {
            const activeSettings = enableNitroReadAloud();
            const id = `${activeThreadRef.environmentId}:${activeThreadRef.threadId}:${latestReply.id}`;
            const windowsDrivePaths = appAtomRegistry.get(
              serverEnvironment.configValueAtom(activeThreadRef.environmentId),
            )?.environment.capabilities.windowsDrivePaths;
            void readAloudController
              .start(id, latestReply.text, activeSettings, undefined, false, undefined, {
                windowsDrivePaths,
              })
              .then((hasWords) => {
                if (hasWords) alertReadAloudError(id, m(msg("Could not read aloud")));
                else alert(m(msg("The last reply has no text to read")), "");
              });
          }
        },
      });
    }

    if (activeThreadRef) {
      const messageTraversalActions = [
        [
          "jumpToLastRead",
          m(msg("Jump to last-read message")),
          ["last read", "unread", "bookmark", "zoom", "jump", "catch up", "message"],
        ],
        [
          "returnToOrigin",
          m(msg("Back to previous message")),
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
          m(msg("Previous message")),
          ["previous message", "previous", "up", "navigate", "scroll", "turn"],
        ],
        [
          "nextMessage",
          m(msg("Next message")),
          ["next message", "next", "down", "navigate", "scroll", "turn"],
        ],
        [
          "scrollToEnd",
          m(msg("Scroll to end")),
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
        ["agents", m(msg("Agents")), ["agents", "subagents", "workers"]],
        ["files", m(msg("Go to file")), ["open", "files", "browse", "search"]],
        ["terminal", m(msg("Open terminal")), ["shell", "console"]],
        ["review", m(msg("Review changes")), ["diff", "git", "pull request", "merge request"]],
        ["copyThreadReference", m(msg("Copy PR link or thread")), ["mr", "reference", "clipboard"]],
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
      if (remoteOpenPermitted && remoteOpenDevices.length > 0) {
        const submenu = buildOpenOnDeviceSubmenu(remoteOpenDevices, m);
        if (submenu !== null) {
          actions.push({
            key: `current-thread:${submenu.id}`,
            kind: "submenu",
            icon: nitroDeviceIcon(submenu.icon),
            title: submenu.title,
            ...(submenu.detail ? { detail: submenu.detail } : {}),
            searchTerms: submenu.searchTerms,
            submenuItems: submenu.groups.flatMap((group) =>
              group.items.map((item) => ({
                key: `current-thread:${item.id}`,
                kind: "action" as const,
                icon: nitroDeviceIcon(item.icon),
                title: item.title,
                ...(item.nestedTitle ? { nestedTitle: item.nestedTitle } : {}),
                ...(item.nestedSearchTerms ? { nestedSearchTerms: item.nestedSearchTerms } : {}),
                ...(item.detail ? { detail: item.detail } : {}),
                searchTerms: item.searchTerms,
                run: () => {
                  const deviceId = item.id.slice("open-on-device:".length);
                  void runAtomCommand(
                    appAtomRegistry,
                    remoteOpenEnvironment.openThread,
                    {
                      environmentId: activeThreadRef.environmentId,
                      input: {
                        deviceId,
                        threadId: activeThreadRef.threadId,
                        environmentId: activeThreadRef.environmentId,
                      },
                    },
                    { reportFailure: false },
                  );
                },
              })),
            ),
            run: () => {},
          });
        }
      }
      if (shareWithGuestAllowed) {
        actions.push({
          key: "shareWithGuest",
          kind: "action",
          title: m(msg("Share with guest")),
          searchTerms: ["share", "guest", "invite", "link", "teammate"],
          run: () => openTabDetail("Chats", "ThreadGuestShare", activeThreadRef),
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
          title: m(msg("Move to project…")),
          searchTerms: ["move", "project", "workspace", "folder"],
          run: () =>
            openTabDetail("Chats", "ThreadWorkspace", { ...activeThreadRef, mode: "project" }),
        });
      }
    }

    const projectItems: CommandPaletteItem[] = sortProjectsByGroupOrder(projects, projectOrder)
      .filter((project) => project.archivedAt == null)
      .map((project) => {
        const pathTerm = projectSearchPathTerm(project.workspaceRoot);
        return {
          key: `project:${scopedKey(project.environmentId, project.id)}`,
          kind: "project",
          project,
          title: project.title,
          detail: m(
            msg`New thread · ${{ environment: labelByEnvironmentId.get(project.environmentId) ?? project.environmentId }}`,
          ),
          searchTerms: [...(pathTerm ? [pathTerm] : []), "new thread", "project"],
          run: () => {
            beginNewChat();
            selectNewChatProject(project.environmentId, project.id);
            openNewChatWithDraft();
          },
        };
      });

    const threadItems: CommandPaletteItem[] = filterSearchableThreads(threads).map((thread) => {
      const project = projectByKey.get(scopedKey(thread.environmentId, thread.projectId));
      const environment =
        labelByEnvironmentId.get(thread.environmentId) ?? String(thread.environmentId);
      const captainKind = thread.captain != null ? (thread.captain.kind ?? "project") : undefined;
      const captainShortcutCommand =
        captainKind !== undefined ? captainOpenCommandForThreadId(thread.id) : null;
      return {
        key: scopedKey(thread.environmentId, thread.id),
        kind: "thread",
        title: thread.title || m(msg("Untitled thread")),
        // First-strong isolates keep right-to-left names from reordering across the dot.
        detail: [project?.title, environment]
          .filter(Boolean)
          .map((label) => `\u2068${label}\u2069`)
          .join(" · "),
        searchTerms: [],
        threadSearch: threadSearchSubject(
          thread,
          project?.isScratch ? null : project?.title,
          presentations.length > 1 ? environment : null,
        ),
        ...(captainKind !== undefined ? { captainKind, icon: "square.stack.3d.up" } : {}),
        ...(captainShortcutCommand !== null ? { shortcutCommand: captainShortcutCommand } : {}),
        ...(thread.environmentId === activeThread?.environmentId && thread.id === activeThread.id
          ? { secondary: true }
          : {}),
        run: () =>
          openAppLink({
            kind: "thread",
            environmentId: thread.environmentId,
            threadId: thread.id,
          }),
      };
    });

    threadItems.sort(
      (left, right) =>
        (right.threadSearch ? threadRecentUse(right.threadSearch) : 0) -
        (left.threadSearch ? threadRecentUse(left.threadSearch) : 0),
    );
    return [...actions, ...projectItems, ...threadItems];
  }, [
    activeRoute.name,
    activeThread,
    activeThreadProjection,
    activeThreadRef,
    boringSidebarEnabled,
    canFoldCaptain,
    canMoveWorkspace,
    draft?.environmentId,
    draft?.projectId,
    readAloudSettings.provider,
    readAloudState,
    remoteOpenDevices,
    remoteOpenPermitted,
    shareWithGuestAllowed,
    canTriage,
    labelByEnvironmentId,
    m,
    presentationById,
    presentations.length,
    projectGroups,
    projectOrder,
    projectThemesEnabled,
    projects,
    publishedThemes,
    registeredCommands,
    tandemListenAutoSend,
    tandemListenPermitted,
    tandemListenState.autoSend,
    tandemListenState.lineCount,
    tandemListenState.listeningHere,
    tandemListenState.visible,
    threads,
    triageEnvironmentId,
    unreadCount,
  ]);

  const rankedMessageKeys = useMemo(() => {
    const subjectByKey = new Map(
      items.flatMap((item) => (item.threadSearch ? [[item.key, item.threadSearch] as const] : [])),
    );
    const keyOf = (match: EnvironmentThreadSearchMatch) =>
      scopedKey(match.environmentId, match.threadId);
    return rankMessageMatches(
      search.matches,
      (match) => subjectByKey.get(keyOf(match)),
      foldSearchQuery(query),
      now,
      { withoutTitleMatches: true },
    ).map(keyOf);
  }, [items, now, query, search.matches]);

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
        (activeThread == null || key !== scopedKey(activeThread.environmentId, activeThread.id)),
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
    const activeKey = activeThread ? scopedKey(activeThread.environmentId, activeThread.id) : null;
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
    const stack = appAtomRegistry.get(submenuStackAtom);
    const popped = stack.at(-1);
    if (!popped) return;
    appAtomRegistry.set(submenuStackAtom, stack.slice(0, -1));
    appAtomRegistry.set(queryAtom, popped.parentQuery);
    appAtomRegistry.set(selectionAtom, null);
  };

  const activateResult = (item: CommandPaletteResult) => {
    if (item.disabled) return;
    if (item.kind === "submenu" && item.submenuItems) {
      appAtomRegistry.set(submenuStackAtom, [
        ...appAtomRegistry.get(submenuStackAtom),
        { key: item.key, title: item.title, parentQuery: query },
      ]);
      appAtomRegistry.set(queryAtom, "");
      appAtomRegistry.set(selectionAtom, null);
      return;
    }
    closeWithAction(() => runResult(item));
  };

  const selectedIndex = Math.max(
    0,
    results.findIndex((item) => item.key === selection),
  );

  const runResult = (item: CommandPaletteResult) => {
    const thread =
      item.kind === "thread" && query.trim() && !query.startsWith(">")
        ? threads.find((candidate) => scopedKey(candidate.environmentId, candidate.id) === item.key)
        : undefined;
    if (thread && !item.secondary) {
      claimThreadOpen(thread.environmentId, thread.id, Date.now());
    }
    if (thread && thread.lastVisitedAt !== undefined && !item.secondary) {
      void runAtomCommand(
        appAtomRegistry,
        threadEnvironment.visit,
        {
          environmentId: thread.environmentId,
          input: {
            threadId: thread.id,
            // The palette's rows hold `updatedAt` through streaming ticks.
            visitedAt:
              appAtomRegistry.get(
                environmentThreadShells.threadShellAtom({
                  environmentId: thread.environmentId,
                  threadId: thread.id,
                }),
              )?.updatedAt ?? thread.updatedAt,
            opened: true,
            searchQuery: pickedQuery(query),
          },
        },
        { reportFailure: false },
      );
    }
    item.run();
  };

  const writableKeybindingEnvironmentIds = useMemo(
    () =>
      searchEnvironmentIds.filter((environmentId) =>
        readEnvironmentScope(environmentId, AuthSettingsWriteScope),
      ),
    [searchEnvironmentIds],
  );
  const canWriteKeybindings = writableKeybindingEnvironmentIds.length > 0;

  const applyKeybindingOps = async (ops: ReadonlyArray<KeybindingMutationOp>): Promise<boolean> => {
    if (ops.length === 0) return true;
    if (writableKeybindingEnvironmentIds.length === 0) {
      showRebindNotice(m(msg("This connection can view keybindings but cannot change them.")));
      return false;
    }
    const includesCaptain = keybindingOpsIncludeCaptainCommand(ops);
    const captainEnvironmentIds = writableKeybindingEnvironmentIds.filter(
      (environmentId) =>
        presentationById.get(environmentId)?.serverConfig?.captainKeybindings === true,
    );
    if (
      includesCaptain &&
      (!sourceSupportsCaptainKeybindings || captainEnvironmentIds.length === 0)
    ) {
      showRebindNotice(m(msg("Update server to map captain shortcuts.")));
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
            ? runAtomCommand(
                appAtomRegistry,
                serverEnvironment.upsertKeybinding,
                { environmentId, input: op.input },
                { reportFailure: false },
              )
            : runAtomCommand(
                appAtomRegistry,
                serverEnvironment.removeKeybinding,
                { environmentId, input: op.input },
                { reportFailure: false },
              ),
        ),
      );
      if (results.some((result) => result._tag === "Failure")) {
        failed = true;
        break;
      }
    }
    setIsSavingRebind(false);
    if (failed) {
      showRebindNotice(m(msg("Unable to save keybinding")));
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
      showRebindNotice(m(msg("Select a command or captain to change its shortcut.")));
      return;
    }
    if (!canWriteKeybindings) {
      showRebindNotice(m(msg("This connection can view keybindings but cannot change them.")));
      return;
    }
    if (isCaptainOpenKeybindingCommand(canonical) && !sourceSupportsCaptainKeybindings) {
      showRebindNotice(m(msg("Update server to map captain shortcuts.")));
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

  const handleCapturedShortcutRef = useRef<(shortcut: string) => void>(() => {});
  useLayoutEffect(() => {
    handleCapturedShortcutRef.current = (shortcut: string) => {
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
  });

  useEffect(() => {
    if (rebindState.phase !== "capturing") {
      setHardwareKeyboardCapture(false, undefined);
      return;
    }
    setHardwareKeyboardCapture(true, (shortcut) => handleCapturedShortcutRef.current(shortcut));
    return () => setHardwareKeyboardCapture(false, undefined);
  }, [rebindState.phase]);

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

  const handlersRef = useRef<PaletteHandlers>({ select: () => {} });
  useLayoutEffect(() => {
    handlersRef.current = {
      select: activateResult,
    };
    paletteKeyDispatcher = (command) => {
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
        return;
      }
      if (command === "paletteDismiss") {
        if (appAtomRegistry.get(submenuStackAtom).length > 0) {
          popSubmenu();
        } else {
          closeWithAction();
        }
        return;
      }
      if (command === "paletteSubmit") {
        const chosen = results[selectedIndex];
        if (chosen) activateResult(chosen);
        return;
      }
      if (command === "paletteNext" || command === "palettePrevious") {
        const nextIdx = nextPaletteIndex(
          selectedIndex,
          command === "paletteNext" ? 1 : -1,
          results.length,
        );
        appAtomRegistry.set(selectionAtom, results[nextIdx]?.key ?? null);
        return;
      }
      const jump = threadJumpIndex(command);
      if (jump >= 0) {
        const picked = results[jump];
        if (picked) activateResult(picked);
      }
    };
  });

  // The dispatcher closes over this mount's results.
  useEffect(
    () => () => {
      paletteKeyDispatcher = null;
    },
    [],
  );

  const [dataSource] = useState(
    () =>
      new ListDataSource<PaletteListRow>({
        isContentEqualByType: {
          section: (left, right) => left.data.title === right.data.title,
          status: (left, right) =>
            left.data.text === right.data.text && left.data.footer === right.data.footer,
          item: (left, right) =>
            left.data.item.key === right.data.item.key &&
            left.data.item.kind === right.data.item.kind &&
            left.data.item.title === right.data.item.title &&
            left.data.item.checked === right.data.item.checked &&
            left.data.index === right.data.index &&
            left.data.selected === right.data.selected &&
            left.data.shortcutLabel === right.data.shortcutLabel &&
            left.data.detail === right.data.detail,
        },
      }),
  );

  const listItems = useMemo(() => {
    const rows: Array<
      | { readonly type: "section"; readonly key: string; readonly data: PaletteListRow["section"] }
      | { readonly type: "item"; readonly key: string; readonly data: PaletteListRow["item"] }
      | { readonly type: "status"; readonly key: string; readonly data: PaletteListRow["status"] }
    > = [];
    if (results.length === 0) {
      rows.push({
        type: "status",
        key: "empty",
        data: {
          text: search.isPending
            ? m(msg("Searching…"))
            : search.failed
              ? m(msg("Couldn't search messages"))
              : m(msg("No results")),
          footer: false,
        },
      });
    } else {
      results.forEach((item, index) => {
        const isLeadingCaptain = item.captainKind !== undefined && !item.fromMessages;
        const prev = index > 0 ? results[index - 1] : undefined;
        const prevIsLeadingCaptain =
          prev !== undefined && prev.captainKind !== undefined && !prev.fromMessages;
        const showMessagesHeader = item.fromMessages && !item.leads && !prev?.fromMessages;
        if (isLeadingCaptain && index === 0) {
          rows.push({
            type: "section",
            key: `section:captains:${item.key}`,
            data: { title: m(msg("Captains")) },
          });
        }
        if (prevIsLeadingCaptain && !isLeadingCaptain && !showMessagesHeader) {
          rows.push({
            type: "section",
            key: `section:after-captains:${item.key}`,
            data: {
              title:
                item.kind === "thread"
                  ? m(msg("Threads"))
                  : item.kind === "project"
                    ? m(msg("Projects"))
                    : m(msg("Actions")),
            },
          });
        }
        if (showMessagesHeader) {
          rows.push({
            type: "section",
            key: `section:messages:${item.key}`,
            data: { title: m(msg("In messages")) },
          });
        }
        const match = item.fromMessages ? contentMatchByKey.get(item.key) : undefined;
        const detail = match
          ? match.snippet
          : item.matchHint
            ? `${searchMatchHintLabel(item.matchHint.field, m)}: ${textDirectionIsolate(item.matchHint.text)}${item.matchHint.text}${POP_DIRECTIONAL_ISOLATE}`
            : (item.detail ?? null);
        const shortcutKey = item.shortcutCommand ?? (item.kind === "action" ? item.key : null);
        rows.push({
          type: "item",
          key: item.key,
          data: {
            item,
            index,
            selected: index === selectedIndex,
            shortcutLabel: shortcutKey
              ? mobileShortcutLabelForPaletteItem(shortcutKey, mergedKeybindings, isApplePlatform)
              : null,
            detail,
          },
        });
      });
      if (search.isPending && !query.startsWith(">")) {
        rows.push({
          type: "status",
          key: "searching-messages",
          data: { text: m(msg("Searching messages…")), footer: true },
        });
      }
    }
    return rows;
  }, [
    contentMatchByKey,
    isApplePlatform,
    m,
    mergedKeybindings,
    query,
    results,
    search.failed,
    search.isPending,
    selectedIndex,
  ]);

  useEffect(() => {
    dataSource.replaceData(listItems);
  }, [dataSource, listItems]);

  const selectedItem = results[selectedIndex];
  const canRebindSelectedItem = canWriteKeybindings && rebindCommandForItem(selectedItem) !== null;

  return (
    <PaletteHandlersContext.Provider value={handlersRef}>
      <View
        layout={{
          flex: 1,
          paddingLeft: insets.left,
          paddingRight: insets.right,
          paddingBottom: bottomInset,
        }}
        style={{ background: theme.variables["--color-sheet-solid"] }}
      >
        {rebindState.phase === "capturing" ? (
          <View layout={{ flex: 1, justifyContent: "space-between", padding: 20 }}>
            <View layout={{ gap: 16 }}>
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                }}
              >
                <View layout={{ flex: 1, gap: 4 }}>
                  <Text fontSize={12} color={theme.muted}>
                    {rebindState.target.displaced
                      ? m(
                          msg`Rebind conflict ${{ step: rebindState.target.displaced.index + 1 }} of ${{ total: rebindState.target.displaced.total }}`,
                        )
                      : m(msg("Change keyboard shortcut"))}
                  </Text>
                  <Text
                    fontSize={16}
                    fontWeight="semibold"
                    color={theme.foreground}
                    numberOfLines={1}
                  >
                    {rebindState.target.title}
                  </Text>
                </View>
                <Text fontSize={14} color={theme.muted}>
                  {rebindState.target.currentRule &&
                  !isTombstoneKeybindingRule(rebindState.target.currentRule)
                    ? formatShortcutForDisplay(
                        rebindState.target.currentRule.shortcut,
                        isApplePlatform,
                      )
                    : m(msg({ context: "keyboard shortcut with no key assigned" })`Unassigned`)}
                </Text>
              </View>
              <View
                layout={{ alignItems: "center", justifyContent: "center", padding: 28, gap: 6 }}
                style={{ background: theme.subtle, cornerRadius: 12 }}
              >
                <Text fontSize={16} fontWeight="medium" color={theme.foreground}>
                  {isSavingRebind ? m(msg("Saving shortcut…")) : m(msg("Press new shortcut…"))}
                </Text>
                <Text fontSize={13} color={theme.muted} textAlign="center">
                  {m(msg("Press the key combination you want to assign, or press Esc to cancel."))}
                </Text>
              </View>
              {rebindNotice ? (
                <Text fontSize={12} color={theme.danger}>
                  {rebindNotice}
                </Text>
              ) : null}
            </View>
            <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
              {rebindState.target.currentRule &&
              !isTombstoneKeybindingRule(rebindState.target.currentRule) ? (
                <Pressable
                  onPress={handleRemoveShortcut}
                  layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 8, paddingBottom: 8 }}
                  style={{ background: theme.subtle, cornerRadius: 8 }}
                >
                  <Text fontSize={14} color={theme.foreground}>
                    {m(msg("Remove shortcut"))}
                  </Text>
                </Pressable>
              ) : null}
              {defaultRulesForCommand(rebindState.target.command).length > 0 &&
              isCommandCustomized(mergedKeybindings, rebindState.target.command) ? (
                <Pressable
                  onPress={handleResetShortcut}
                  layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 8, paddingBottom: 8 }}
                  style={{ background: theme.subtle, cornerRadius: 8 }}
                >
                  <Text fontSize={14} color={theme.foreground}>
                    {m(msg("Reset to default"))}
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                onPress={() => setRebindState((current) => cancelKeybindingRebind(current))}
                layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 8, paddingBottom: 8 }}
              >
                <Text fontSize={14} color={theme.muted}>
                  {rebindState.target.displaced ? m(msg("Skip")) : m(msg("Cancel"))}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : rebindState.phase === "resolvingConflict" ? (
          <View layout={{ flex: 1, padding: 20, gap: 12 }}>
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <View layout={{ flex: 1, gap: 4 }}>
                <Text fontSize={16} fontWeight="semibold" color={theme.foreground}>
                  {m(msg("Shortcut already assigned"))}
                </Text>
                <Text fontSize={13} color={theme.muted}>
                  {m(
                    msg`Already used by ${{ commands: rebindState.conflicts.map((c) => titleForCommand(c.command)).join(", ") }}.`,
                  )}
                </Text>
              </View>
              <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
                {formatShortcutForDisplay(rebindState.proposedShortcut, isApplePlatform)}
              </Text>
            </View>
            <View layout={{ gap: 8 }}>
              <Pressable
                onPress={() => handleResolveConflictRebind()}
                layout={{ padding: 12 }}
                style={{
                  background: conflictOptionIndex === 0 ? theme.splitSelection : theme.subtle,
                  cornerRadius: 12,
                }}
              >
                <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
                  {rebindState.conflicts.length === 1
                    ? m(msg("Change conflicting shortcut"))
                    : m(msg("Change conflicting shortcuts"))}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => handleResolveConflictRemove()}
                layout={{ padding: 12 }}
                style={{
                  background: conflictOptionIndex === 1 ? theme.splitSelection : theme.subtle,
                  cornerRadius: 12,
                }}
              >
                <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
                  {rebindState.conflicts.length === 1
                    ? m(msg("Remove conflicting shortcut"))
                    : m(msg("Remove conflicting shortcuts"))}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setRebindState((current) => cancelKeybindingRebind(current))}
                layout={{ padding: 12 }}
                style={{
                  background: conflictOptionIndex === 2 ? theme.splitSelection : theme.subtle,
                  cornerRadius: 12,
                }}
              >
                <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
                  {m(msg("Cancel"))}
                </Text>
              </Pressable>
            </View>
            {rebindNotice ? (
              <Text fontSize={12} color={theme.danger}>
                {rebindNotice}
              </Text>
            ) : null}
          </View>
        ) : (
          <>
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                // Clears the sheet's grabber: the palette has no title bar, like apps/mobile's.
                marginTop: 18,
                marginBottom: 10,
                paddingLeft: 23,
                paddingRight: 22,
                minHeight: 38,
              }}
            >
              {activeSubmenuEntry ? (
                <Pressable
                  onPress={popSubmenu}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingLeft: 8,
                    paddingRight: 8,
                    paddingTop: 4,
                    paddingBottom: 4,
                  }}
                  style={{ background: theme.subtle, cornerRadius: 8 }}
                >
                  <Icon name="chevron.left" size={12} color={theme.secondary} />
                  <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
                    {activeSubmenuEntry.title}
                  </Text>
                </Pressable>
              ) : (
                <Icon name="magnifyingglass" size={15} color={theme.muted} />
              )}
              <TextInput
                key={
                  activeSubmenuEntry
                    ? `submenu:${submenuStack.length}:${activeSubmenuEntry.key}`
                    : "root"
                }
                ref={inputRef}
                defaultValue={query}
                placeholder={
                  activeSubmenuEntry
                    ? m(msg("Filter options…"))
                    : m(msg("Search commands, projects, and threads…"))
                }
                onTextChanged={(change) => {
                  appAtomRegistry.set(queryAtom, change.text);
                  appAtomRegistry.set(selectionAtom, null);
                }}
                layout={{ flex: 1, height: 34 }}
              />
            </View>
            <List
              dataSource={dataSource}
              renderers={renderers}
              estimatedItemSize={ROW_MIN_HEIGHT}
              contentPadding={{ top: 0, bottom: 8, left: 0, right: 0 }}
              layout={{ flex: 1 }}
            />
            {rebindNotice || canRebindSelectedItem ? (
              <View layout={{ paddingLeft: 20, paddingRight: 20, paddingTop: 8, paddingBottom: 8 }}>
                <Text fontSize={12} color={theme.muted}>
                  {rebindNotice ??
                    (isApplePlatform
                      ? m(msg("⌘K Rebind shortcut"))
                      : m(msg("Ctrl+K Rebind shortcut")))}
                </Text>
              </View>
            ) : null}
          </>
        )}
      </View>
    </PaletteHandlersContext.Provider>
  );
}

const NO_THREAD_SHELL = Atom.make(null);
const NO_THREAD_PROJECTION = Atom.make(null);
// Read only while the palette is open, so it reseeds from live rows on each open. The palette
// ranks Recent Threads by recorded opens, so it follows them.
// Home's project order, from the rows Home lists. Shells change on every agent tick but the order
// rarely does; the equality check keeps the open palette from rebuilding its items on each tick.
export const projectOrderFamily = Atom.family((m: MessageResolver) =>
  Atom.make((get) =>
    homeProjectGroupOrder(
      {
        projects: get(environmentProjects.projectsAtom),
        threads: withLaunchingThreads(
          get(steadyNavigationThreadShellsAtom),
          get(launchingChatsAtom),
        ),
        projectGroupingMode: get(preferencesAtom).projectGroupingMode,
      },
      m,
    ),
  ).pipe(Atom.withEquality(sameProjectGroupOrder)),
);

const paletteThreadShellsAtom = quietThreadShellList(
  environmentThreadShells.visibleThreadShellsAtom,
  { followOpens: true },
);

let nativeUIKit: T3UIKit | undefined;
const uikit = () => (nativeUIKit ??= new T3UIKit());
let paletteController: ViewController | undefined;

export function registerCommandPaletteCommandRunner(
  runner: ((command: HardwareKeyboardCommand) => void) | null,
): void {
  paletteCommandRunner = runner;
}

export function handleCommandPaletteKey(command: HardwareKeyboardCommand): boolean {
  if (!appAtomRegistry.get(commandPaletteOpenAtom)) return false;
  paletteKeyDispatcher?.(command);
  return true;
}

export function openCommandPalette(): void {
  if (appAtomRegistry.get(commandPaletteOpenAtom)) return;
  appAtomRegistry.set(queryAtom, "");
  appAtomRegistry.set(submenuStackAtom, []);
  appAtomRegistry.set(selectionAtom, null);
  appAtomRegistry.set(openedAtAtom, Date.now());
  appAtomRegistry.set(commandPaletteOpenAtom, true);
  if (paletteController === undefined) {
    paletteController = new ViewController();
    renderRoot(
      <RegistryContext.Provider value={appAtomRegistry}>
        <CommandPaletteContent />
      </RegistryContext.Provider>,
      paletteController,
    );
  }
  uikit().presentSheet(
    paletteController,
    "",
    "",
    () => {},
    () => {
      appAtomRegistry.set(commandPaletteOpenAtom, false);
      appAtomRegistry.set(queryAtom, "");
      appAtomRegistry.set(submenuStackAtom, []);
      const next = pendingAfterDismiss;
      pendingAfterDismiss = null;
      next?.();
    },
  );
}

export function dismissCommandPalette(): void {
  if (!appAtomRegistry.get(commandPaletteOpenAtom)) return;
  uikit().dismissSheet();
}
