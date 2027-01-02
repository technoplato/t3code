import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import { resolveProjectDisplayTitle } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  countThreadHistoryFilterMatches,
  DEFAULT_THREAD_HISTORY_SORT_ORDER,
  EMPTY_THREAD_HISTORY_FILTERS,
  EMPTY_THREAD_NAVIGATION_HISTORY,
  filterThreadHistoryItems,
  isExcludedFromThreadHistoryShell,
  mergeThreadNavigationHistories,
  resolveThreadHistoryRows,
  shellOpensToThreadVisits,
  toggleThreadHistoryFilter,
  type ThreadHistoryFilterKey,
  type ThreadHistoryFilterSelection,
  type ThreadHistorySortOrder,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import { canMarkThreadUnread } from "@t3tools/client-runtime/state/thread-selection";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadHistoryPreview } from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";
import { useMemo, useState } from "react";
import { Platform } from "nitro-ui-core";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import {
  recordNitroThreadVisit,
  useNitroThreadNavigationHistory,
} from "../../state/threadNavigationHistory.ts";
import { environmentProjects, environmentThreadShells, warmThread } from "../../state/threads.ts";
import { ContextMenu, type MenuEntry } from "../../ui/ContextMenu.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { ButtonChip, ChipRow, FilterMenuChip } from "../../ui/MenuChips.tsx";
import { NavigationBar, useSearchField } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ProjectFavicon } from "../../ui/ProjectFavicon.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { type Theme, useTheme } from "../../ui/theme.ts";
import { useTextRoles } from "../../ui/typography.ts";
import { impactHaptic } from "../../ui/uikit.ts";
import * as Actions from "../home/threadListActions.ts";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";
import {
  buildNitroHistoryProjectOptions,
  buildNitroThreadHistoryRows,
  matchesNitroHistorySearch,
  nitroHistoryFilterSubject,
  nitroHistoryProjectKey,
  type NitroThreadHistoryRow,
  type NitroThreadHistoryStatusKind,
} from "./threadHistory.logic.ts";

const HISTORY_PREVIEW_LIMIT = 40;

const PreviewTargetsSchema = Schema.fromJsonString(
  Schema.Array(Schema.Tuple([EnvironmentId, Schema.Array(ThreadId)])),
);
const encodePreviewTargets = Schema.encodeSync(PreviewTargetsSchema);
const decodePreviewTargets = Schema.decodeUnknownSync(PreviewTargetsSchema);

const nitroThreadHistoryPreviewsByTargetsAtom = Atom.family((targetsKey: string) =>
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

const FILTER_OPTIONS = [
  {
    key: "done" as const,
    label: msg({ context: "thread status" })`Done`,
    icon: "checkmark.circle",
  },
  {
    key: "unread" as const,
    label: msg({ context: "thread history read status" })`Unread`,
    icon: "circle.fill",
  },
  {
    key: "working" as const,
    label: msg({ context: "thread status" })`Working`,
    icon: "clock",
  },
  {
    key: "snoozed" as const,
    label: msg({ context: "thread state" })`Snoozed`,
    icon: "alarm",
  },
] as const;

function statusColor(theme: Theme, kind: NitroThreadHistoryStatusKind): string {
  switch (kind) {
    case "working":
    case "waiting":
      return theme.working;
    case "approval":
    case "limited":
      return theme.warning;
    case "input":
    case "action":
      return theme.input;
    case "request":
      return theme.request;
    case "failed":
      return theme.danger;
    case "done":
      return theme.done;
    case "stopped":
      return theme.muted;
  }
}

function statusIcon(kind: NitroThreadHistoryStatusKind, isUnread: boolean): string {
  switch (kind) {
    case "working":
    case "waiting":
      return "clock";
    case "approval":
      return "exclamationmark.shield";
    case "input":
      return "questionmark.bubble";
    case "action":
      return "person.crop.circle.badge.exclamationmark.fill";
    case "request":
      return "person.crop.circle";
    case "limited":
    case "failed":
      return "exclamationmark.circle";
    case "stopped":
      return "stop.circle";
    case "done":
      return isUnread ? "checkmark.circle.fill" : "checkmark.circle";
  }
}

function HistoryRowCard(props: {
  readonly row: NitroThreadHistoryRow;
  readonly shell: EnvironmentThreadShell | null;
  readonly sortOrder: ThreadHistorySortOrder;
  readonly onSelect: (row: NitroThreadHistoryRow) => void;
}) {
  const { row, shell, sortOrder } = props;
  const theme = useTheme();
  const m = useMessages();
  const size = useTextRoles();
  const isUnread = row.readState === "unread";
  const timeLabel =
    sortOrder === "last_user_message"
      ? (row.lastUserMessageTimeLabel ?? row.activityTimeLabel ?? row.visitedTimeLabel)
      : sortOrder === "created_at"
        ? (row.createdTimeLabel ?? row.activityTimeLabel ?? row.visitedTimeLabel)
        : (row.visitedTimeLabel ?? row.activityTimeLabel);
  const metadataParts = [row.context, row.branch].filter((part): part is string => Boolean(part));
  const previewText =
    row.activeActivity ?? row.summary ?? row.latestAssistantText ?? row.latestUserText;

  const menuEntries = (): ReadonlyArray<MenuEntry> => {
    if (shell === null) return [];
    const items: MenuEntry[] = [];
    if (canMarkThreadUnread(shell)) {
      items.push({
        id: "mark-unread",
        title: m(msg({ context: "verb, thread action" })`Mark unread`),
        systemImage: "envelope.badge",
      });
    }
    if (row.isSnoozed) {
      items.push({
        id: "wake",
        title: m(msg({ context: "verb, wake a snoozed thread" })`Wake`),
        systemImage: "alarm",
      });
    }
    items.push(
      row.isSettled
        ? {
            id: "unsettle",
            title: m(msg({ context: "verb, return a settled thread to active" })`Un-settle`),
            systemImage: "arrow.uturn.backward",
          }
        : {
            id: "settle",
            title: m(msg({ context: "verb, thread action" })`Settle`),
            systemImage: "checkmark",
          },
    );
    items.push({
      id: "rename",
      title: m(msg({ context: "verb, thread action" })`Rename`),
      systemImage: "pencil",
    });
    if (threadRuntimeCanArchive(shell.runtime)) {
      items.push({
        id: "archive",
        title: m(msg({ context: "verb, thread action" })`Archive`),
        systemImage: "archivebox",
      });
    }
    items.push({
      id: "delete",
      title: m(msg({ context: "verb, thread action" })`Delete`),
      systemImage: "trash",
      destructive: true,
    });
    return items;
  };

  const handleMenuSelect = (id: string) => {
    if (shell === null) return;
    switch (id) {
      case "mark-unread":
        void Actions.markThreadUnread(shell);
        break;
      case "wake":
        void Actions.unsnoozeThread(shell);
        break;
      case "settle":
        void Actions.settleThread(shell);
        break;
      case "unsettle":
        void Actions.unsettleThread(shell);
        break;
      case "rename":
        void Actions.renameThread(shell);
        break;
      case "archive":
        void Actions.archiveThread(shell);
        break;
      case "delete":
        void Actions.confirmDeleteThread(shell);
        break;
    }
  };

  const card = (
    <Pressable
      onPress={() => props.onSelect(row)}
      layout={{
        paddingLeft: 14,
        paddingRight: 14,
        paddingTop: 12,
        paddingBottom: 12,
        gap: 6,
        borderWidth: 1,
      }}
      style={{
        background: row.isCurrent ? theme.subtle : theme.groupedCard,
        borderColor: row.isCurrent ? theme.border : theme.borderSubtle,
        cornerRadius: 14,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {row.project !== null ? (
          <ProjectFavicon
            environmentId={row.project.environmentId}
            projectTitle={row.project.title}
            workspaceRoot={row.project.workspaceRoot}
            faviconPath={row.project.faviconPath}
            projectIcon={row.project.projectIcon}
            size={18}
          />
        ) : null}
        <Text
          fontSize={size("body")}
          fontWeight={isUnread || row.isCurrent ? "semibold" : "medium"}
          color={theme.foreground}
          numberOfLines={1}
          ellipsizeMode="tail"
          layout={{ flex: 1 }}
        >
          {row.title}
        </Text>
        {isUnread ? (
          <View
            layout={{ width: 7, height: 7 }}
            style={{ background: theme.primary, cornerRadius: 3.5 }}
          />
        ) : null}
        {timeLabel !== null ? (
          <Text fontSize={size("caption")} color={theme.muted} numberOfLines={1}>
            {timeLabel}
          </Text>
        ) : null}
      </View>

      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 6,
        }}
      >
        {row.isCurrent ? (
          <View
            layout={{ paddingLeft: 7, paddingRight: 7, paddingTop: 2, paddingBottom: 2 }}
            style={{ background: theme.primary, cornerRadius: 6 }}
          >
            <Text fontSize={11} fontWeight="semibold" color={theme.primaryForeground}>
              {m(msg({ context: "the thread you are on now" })`Current`)}
            </Text>
          </View>
        ) : null}
        {row.status !== null ? (
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Icon
              name={statusIcon(row.status.kind, isUnread)}
              size={12}
              color={statusColor(theme, row.status.kind)}
            />
            <Text
              fontSize={size("caption")}
              fontWeight="medium"
              color={statusColor(theme, row.status.kind)}
              numberOfLines={1}
            >
              {row.status.label}
            </Text>
          </View>
        ) : null}
        {row.isSnoozed ? (
          <Text fontSize={size("caption")} color={theme.muted} numberOfLines={1}>
            {m(msg({ context: "thread state" })`Snoozed`)}
          </Text>
        ) : null}
        {row.isSettled ? (
          <Text fontSize={size("caption")} color={theme.muted} numberOfLines={1}>
            {m(msg({ context: "thread state" })`Settled`)}
          </Text>
        ) : null}
        {metadataParts.length > 0 ? (
          <Text
            fontSize={size("caption")}
            color={theme.muted}
            numberOfLines={1}
            ellipsizeMode="tail"
            layout={{ flex: 1 }}
          >
            {metadataParts.join(" · ")}
          </Text>
        ) : null}
      </View>

      {previewText !== null ? (
        <Text
          fontSize={size("footnote")}
          color={theme.secondary}
          numberOfLines={2}
          ellipsizeMode="tail"
        >
          {previewText}
        </Text>
      ) : null}
    </Pressable>
  );

  if (shell === null) return card;
  return (
    <ContextMenu items={menuEntries} title={row.title} onSelect={handleMenuSelect}>
      {card}
    </ContextMenu>
  );
}

/**
 * apps/mobile's ThreadHistorySheet: cross-device synced recently opened threads with search,
 * sort order, faceted status filters, and project filtering.
 */
export function ThreadHistoryScreen() {
  const theme = useTheme();
  const m = useMessages();
  const size = useTextRoles();
  const navigation = useNavigation();
  const params = useRoute().params as DetailRoutes["ThreadHistory"];
  const nowMs = useNowMinuteMs();

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedFilters, setSelectedFilters] = useState<ThreadHistoryFilterSelection>(
    EMPTY_THREAD_HISTORY_FILTERS,
  );
  const [selectedProjectKey, setSelectedProjectKey] = useState<string | null>(null);
  const [sortOrder, setSortOrder] = useState<ThreadHistorySortOrder>(
    DEFAULT_THREAD_HISTORY_SORT_ORDER,
  );
  const searchField = useSearchField();

  const currentThread: ScopedThreadRef | null =
    params?.environmentId !== undefined && params?.threadId !== undefined
      ? { environmentId: params.environmentId, threadId: params.threadId }
      : null;

  const localHistory = useNitroThreadNavigationHistory();
  const shells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const hiddenThreadKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const hidingAnywhere = useAtomValue(environmentThreadShells.anyEnvironmentHidingAtom);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const projectGroupingMode = useAtomValue(preferencesAtom, (prefs) => prefs.projectGroupingMode);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);

  const mergedHistory = useMemo(
    () =>
      mergeThreadNavigationHistories(
        [
          localHistory,
          ...Array.from(
            serverConfigs.values(),
            (config) => config.settings.threadNavigationHistory ?? EMPTY_THREAD_NAVIGATION_HISTORY,
          ),
          shellOpensToThreadVisits(shells, { hiddenThreadKeys, limit: null }),
        ],
        { limit: null },
      ),
    [hiddenThreadKeys, localHistory, serverConfigs, shells],
  );

  const resolvedRows = useMemo(
    () =>
      resolveThreadHistoryRows({
        history: mergedHistory,
        shells,
        hiddenThreadKeys,
        hidingAnywhere,
        currentThread,
        sortOrder,
      }),
    [currentThread, hiddenThreadKeys, hidingAnywhere, mergedHistory, shells, sortOrder],
  );

  const previewTargetsKey = useMemo(() => {
    const byEnv = new Map<EnvironmentId, ThreadId[]>();
    for (const row of resolvedRows.slice(0, HISTORY_PREVIEW_LIMIT)) {
      const list = byEnv.get(row.environmentId);
      if (list) list.push(row.threadId);
      else byEnv.set(row.environmentId, [row.threadId]);
    }
    return encodePreviewTargets(
      Array.from(byEnv.entries())
        .map(([environmentId, ids]) => [environmentId, [...new Set(ids)].sort()] as const)
        .sort(([left], [right]) => left.localeCompare(right)),
    );
  }, [resolvedRows]);

  const previewsByThreadKey = useAtomValue(
    nitroThreadHistoryPreviewsByTargetsAtom(previewTargetsKey),
  );

  const shellsByKey = useMemo(() => {
    const map = new Map<string, EnvironmentThreadShell>();
    for (const shell of shells) {
      map.set(threadKey({ environmentId: shell.environmentId, threadId: shell.id }), shell);
    }
    return map;
  }, [shells]);

  const projectDisplayTitlesByKey = useMemo(() => {
    const map = new Map<string, string>();
    const groupingSettings = {
      sidebarProjectGroupingMode: projectGroupingMode,
      sidebarProjectGroupingOverrides: {},
    };
    for (const project of projects) {
      map.set(
        `${project.environmentId}:${project.id}`,
        resolveProjectDisplayTitle(project, projects, groupingSettings),
      );
    }
    return map;
  }, [projectGroupingMode, projects]);

  const environmentLabelsById = useMemo(() => {
    const map = new Map<EnvironmentId, string>();
    for (const [environmentId, presentation] of presentations) {
      if (presentation.entry.target.label) {
        map.set(environmentId, presentation.entry.target.label);
      }
    }
    return map;
  }, [presentations]);

  const providersByEnvironmentId = useMemo(() => {
    const map = new Map<EnvironmentId, ReadonlyArray<ServerProvider>>();
    for (const [environmentId, config] of serverConfigs) {
      map.set(environmentId, config.providers);
    }
    return map;
  }, [serverConfigs]);

  const rows = useMemo(
    () =>
      buildNitroThreadHistoryRows(
        {
          history: mergedHistory,
          shells,
          hiddenThreadKeys,
          hidingAnywhere,
          currentThread,
          projects,
          projectDisplayTitlesByKey,
          environmentLabelsById,
          providersByEnvironmentId,
          previewsByThreadKey,
          sortOrder,
          nowMs,
        },
        m,
      ),
    [
      currentThread,
      environmentLabelsById,
      hiddenThreadKeys,
      hidingAnywhere,
      m,
      mergedHistory,
      nowMs,
      previewsByThreadKey,
      projectDisplayTitlesByKey,
      projects,
      providersByEnvironmentId,
      shells,
      sortOrder,
    ],
  );

  const projectOptions = useMemo(() => buildNitroHistoryProjectOptions(rows), [rows]);
  const activeProjectKey =
    selectedProjectKey !== null &&
    projectOptions.some((option) => option.key === selectedProjectKey)
      ? selectedProjectKey
      : null;

  const projectAndSearchRows = useMemo(
    () =>
      rows.filter(
        (row) =>
          (activeProjectKey === null || nitroHistoryProjectKey(row) === activeProjectKey) &&
          matchesNitroHistorySearch(row, searchQuery),
      ),
    [activeProjectKey, rows, searchQuery],
  );

  const counts = useMemo(
    () =>
      countThreadHistoryFilterMatches(
        projectAndSearchRows,
        selectedFilters,
        nitroHistoryFilterSubject,
      ),
    [projectAndSearchRows, selectedFilters],
  );

  const filteredRows = useMemo(
    () =>
      filterThreadHistoryItems(projectAndSearchRows, selectedFilters, nitroHistoryFilterSubject),
    [projectAndSearchRows, selectedFilters],
  );

  const hasActiveFilter =
    selectedFilters.length > 0 ||
    activeProjectKey !== null ||
    searchQuery.trim().length > 0 ||
    sortOrder !== DEFAULT_THREAD_HISTORY_SORT_ORDER;

  const handleResetFilters = () => {
    impactHaptic();
    setSelectedFilters(EMPTY_THREAD_HISTORY_FILTERS);
    setSelectedProjectKey(null);
    setSortOrder(DEFAULT_THREAD_HISTORY_SORT_ORDER);
    setSearchQuery("");
    searchField.setText("");
  };

  const handleSelectRow = (row: NitroThreadHistoryRow) => {
    if (row.isCurrent) {
      navigation.goBack();
      return;
    }
    impactHaptic();
    const shell = shellsByKey.get(row.key);
    if (shell !== undefined && !isExcludedFromThreadHistoryShell(shell)) {
      recordNitroThreadVisit(
        {
          environmentId: shell.environmentId,
          threadId: shell.id,
          projectId: shell.projectId,
          title: shell.title,
        },
        { refreshTimestamp: true },
      );
    } else if (shell === undefined) {
      recordNitroThreadVisit(
        {
          environmentId: row.environmentId,
          threadId: row.threadId,
          projectId: row.projectId,
          title: row.title,
        },
        { refreshTimestamp: true },
      );
    }
    warmThread({ environmentId: row.environmentId, threadId: row.threadId });
    if (navigation.canGoBack()) {
      navigation.goBack();
    }
    openAppLink({
      kind: "thread",
      environmentId: row.environmentId,
      threadId: row.threadId,
    });
  };

  const sortLabel =
    sortOrder === "last_user_message"
      ? m(msg("My last message"))
      : sortOrder === "created_at"
        ? m(msg("Created"))
        : m(msg("Visited"));

  const sortItems = [
    {
      id: "visited",
      title: m(msg("Recently visited")),
      group: m(msg("Sort thread history")),
      on: sortOrder === "visited",
    },
    {
      id: "last_user_message",
      title: m(msg("My last message")),
      group: m(msg("Sort thread history")),
      on: sortOrder === "last_user_message",
    },
    {
      id: "created_at",
      title: m(msg("Created")),
      group: m(msg("Sort thread history")),
      on: sortOrder === "created_at",
    },
  ] as const;

  const headerSubtitle =
    rows.length > 0
      ? hasActiveFilter
        ? `${filteredRows.length} / ${rows.length}`
        : String(rows.length)
      : undefined;

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{
          text: m(msg({ context: "button that lists recently opened threads" })`History`),
          ...(headerSubtitle === undefined ? {} : { subtitle: headerSubtitle }),
        }}
        search={{
          placeholder: m(msg("Search threads or projects…")),
          onChange: setSearchQuery,
          field: searchField,
        }}
        {...(Platform.OS === "android"
          ? {
              actions: {
                items: [{ id: "close", title: m(msg("Close")), systemImage: "xmark" }],
                onSelect: () => navigation.goBack(),
              },
            }
          : {})}
      />
      <ScrollPage lazy gap={10} paddingHorizontal={16} paddingTop={6} paddingBottom={28}>
        {rows.length > 0 ? (
          <View key="filters" layout={{ marginLeft: -16, marginRight: -16 }}>
            <ChipRow inset={16}>
              <FilterMenuChip
                key="sort"
                label={sortLabel}
                accessibilityTitle={m(msg("Sort thread history"))}
                active={sortOrder !== "visited"}
                items={sortItems}
                onSelect={(id) => {
                  if (id === "visited" || id === "last_user_message" || id === "created_at") {
                    impactHaptic();
                    setSortOrder(id);
                  }
                }}
              />
              <ButtonChip
                key="all"
                chip={{
                  id: "all",
                  label: `${m(msg({ context: "thread history filter" })`All`)} ${counts.total}`,
                  active: selectedFilters.length === 0,
                  ...(selectedFilters.length === 0 ? { icon: "checkmark" } : {}),
                  onPress: () => {
                    impactHaptic();
                    setSelectedFilters(EMPTY_THREAD_HISTORY_FILTERS);
                  },
                }}
              />
              {FILTER_OPTIONS.map((option) => {
                const active = selectedFilters.includes(option.key);
                return (
                  <ButtonChip
                    key={option.key}
                    chip={{
                      id: option.key,
                      label: `${m(option.label)} ${counts[option.key]}`,
                      active,
                      icon: active ? "checkmark" : option.icon,
                      onPress: () => {
                        impactHaptic();
                        setSelectedFilters((current) =>
                          toggleThreadHistoryFilter(current, option.key as ThreadHistoryFilterKey),
                        );
                      },
                    }}
                  />
                );
              })}
              {hasActiveFilter ? (
                <ButtonChip
                  key="reset"
                  chip={{
                    id: "reset",
                    label: m(msg({ context: "verb, clear active filters" })`Reset`),
                    dismisses: true,
                    onPress: handleResetFilters,
                  }}
                />
              ) : null}
            </ChipRow>
            {projectOptions.length > 1 || activeProjectKey !== null ? (
              <ChipRow inset={16}>
                <ButtonChip
                  key="all-projects"
                  chip={{
                    id: "all-projects",
                    label: m(
                      msg({ context: "project filter option showing all projects" })`All projects`,
                    ),
                    active: activeProjectKey === null,
                    ...(activeProjectKey === null ? { icon: "checkmark" } : {}),
                    onPress: () => {
                      impactHaptic();
                      setSelectedProjectKey(null);
                    },
                  }}
                />
                {projectOptions.map((option) => {
                  const active = activeProjectKey === option.key;
                  return (
                    <ButtonChip
                      key={`project:${option.key}`}
                      chip={{
                        id: `project:${option.key}`,
                        label: `${option.title} ${option.count}`,
                        active,
                        icon: active ? "checkmark" : "folder",
                        onPress: () => {
                          impactHaptic();
                          setSelectedProjectKey((current) =>
                            current === option.key ? null : option.key,
                          );
                        },
                      }}
                    />
                  );
                })}
              </ChipRow>
            ) : null}
          </View>
        ) : null}

        {filteredRows.length === 0 ? (
          <View
            key="empty"
            layout={{
              alignItems: "center",
              justifyContent: "center",
              gap: 12,
              paddingTop: 48,
              paddingBottom: 24,
              paddingLeft: 16,
              paddingRight: 16,
            }}
          >
            <Text fontSize={size("footnote")} color={theme.muted} textAlign="center">
              {rows.length === 0
                ? m(msg("No thread history yet"))
                : m(msg("No threads match these filters"))}
            </Text>
            {rows.length > 0 ? (
              <Pressable
                onPress={handleResetFilters}
                layout={{
                  paddingLeft: 16,
                  paddingRight: 16,
                  paddingTop: 8,
                  paddingBottom: 8,
                  borderWidth: 1,
                }}
                style={{
                  background: theme.groupedCard,
                  borderColor: theme.border,
                  cornerRadius: 16,
                }}
              >
                <Text fontSize={size("caption")} fontWeight="medium" color={theme.foreground}>
                  {m(msg("Show all"))}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : (
          filteredRows.map((row) => (
            <HistoryRowCard
              key={row.key}
              row={row}
              shell={shellsByKey.get(row.key) ?? null}
              sortOrder={sortOrder}
              onSelect={handleSelectRow}
            />
          ))
        )}
      </ScrollPage>
    </View>
  );
}
