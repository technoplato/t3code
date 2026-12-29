import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { resolveProjectDisplayTitle } from "@t3tools/client-runtime/state/project-grouping";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  filterSearchableThreads,
  threadSearchMatchKey,
  threadSearchSubject,
  type EnvironmentThreadSearchMatch,
} from "@t3tools/client-runtime/state/thread-search";
import { foldSearchQuery, scoreThreadSearch, threadRecentUse } from "@t3tools/shared/paletteSearch";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages } from "gt-react-native";
import { useMemo, useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import { useProjects } from "../../state/entities";
import { useMobileProjectGroupingSettings } from "../../state/project-grouping";
import { searchThreadShellsAtom } from "../../state/threads";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { useWorkspaceState } from "../../state/workspace";
import { useRememberThreadSearch, useThreadSearchHistory } from "../home/useThreadSearchHistory";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import {
  startOpeningDetail,
  useSelectWorkspaceDetail,
} from "../layout/workspace/useSelectWorkspaceDetail";
import { requestThreadMessageJump } from "./threadMessageJump";
import { ThreadSearchMatchExcerpt } from "./thread-search-match";
import { useThreadListSearchMatches } from "./useThreadListSearchMatches";

export type ThreadSearchSheetParams = {
  readonly environmentId?: string;
  readonly projectId?: string;
  readonly threadId?: string;
};

interface SearchResultEntry {
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
  readonly project: EnvironmentProject | null;
  readonly projectTitle: string | null;
  readonly environmentLabel: string | null;
  readonly messageMatch: EnvironmentThreadSearchMatch | undefined;
  readonly activityTimestamp: string;
}

const MAX_RECENT_RESULTS = 30;
const MAX_SEARCH_RESULTS = 60;

export function ThreadSearchSheet({
  route,
}: StaticScreenProps<ThreadSearchSheetParams | undefined>) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const selectDetail = useSelectWorkspaceDetail();
  const { startNewTask } = useAdaptiveWorkspaceLayout();

  const [query, setQuery] = useState("");
  const [now] = useState(() => Date.now());
  const rememberQuery = useRememberThreadSearch();
  const { queries: recentQueries } = useThreadSearchHistory();

  const allThreads = useAtomValue(searchThreadShellsAtom);
  const projects = useProjects();
  const groupingSettings = useMobileProjectGroupingSettings();
  const environmentLabelsById = useSavedEnvironmentLabels();
  const { environments } = useWorkspaceState();

  const connectedEnvironmentIds = environments
    .filter((env) => env.connectionState === "connected")
    .map((env) => env.environmentId);

  const searchableThreads = filterSearchableThreads(allThreads);
  const selectedThreadKey =
    route.params?.environmentId && route.params?.threadId
      ? `${route.params.environmentId}:${route.params.threadId}`
      : null;
  const projectDisplayNameByKey = useMemo(
    () =>
      new Map(
        projects.map((project) => [
          scopedProjectKey(project.environmentId, project.id),
          resolveProjectDisplayTitle(project, projects, groupingSettings),
        ]),
      ),
    [projects, groupingSettings],
  );
  const { search, searchMatches, projectTitleByKey, environmentLabelById } =
    useThreadListSearchMatches({
      threads: searchableThreads,
      projects,
      projectDisplayNameByKey,
      environmentLabelsById,
      environmentIds: connectedEnvironmentIds,
      projectRefs: null,
      query,
      selectedThreadKey,
    });

  const projectByKey = new Map<string, EnvironmentProject>();
  for (const project of projects) {
    projectByKey.set(scopedProjectKey(project.environmentId, project.id), project);
  }

  const trimmedQuery = query.trim();
  const normalizedQuery = foldSearchQuery(trimmedQuery);
  const isSearching = normalizedQuery.length > 0;

  const toEntry = (
    thread: EnvironmentThreadShell,
    messageMatch: EnvironmentThreadSearchMatch | undefined,
  ): SearchResultEntry => {
    const projectKey = scopedProjectKey(thread.environmentId, thread.projectId);
    const project = projectByKey.get(projectKey) ?? null;
    const projectTitle = project
      ? resolveProjectDisplayTitle(project, projects, groupingSettings)
      : null;
    return {
      key: scopedThreadKey(thread.environmentId, thread.id),
      thread,
      project,
      projectTitle,
      environmentLabel: environmentLabelById?.get(thread.environmentId) ?? null,
      messageMatch,
      activityTimestamp:
        thread.latestRun?.completedAt ??
        thread.latestUserMessageAt ??
        thread.updatedAt ??
        thread.createdAt,
    };
  };

  const results: ReadonlyArray<SearchResultEntry> = (() => {
    if (!isSearching) {
      return [...searchableThreads]
        .sort((left, right) => {
          const leftSubject = threadSearchSubject(left, null, null);
          const rightSubject = threadSearchSubject(right, null, null);
          return threadRecentUse(rightSubject) - threadRecentUse(leftSubject);
        })
        .slice(0, MAX_RECENT_RESULTS)
        .map((thread) => toEntry(thread, undefined));
    }

    const threadByMatchKey = new Map<string, EnvironmentThreadShell>();
    const titleMatches: Array<{ readonly thread: EnvironmentThreadShell; readonly score: number }> =
      [];
    for (const thread of searchableThreads) {
      const matchKey = threadSearchMatchKey({
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      threadByMatchKey.set(matchKey, thread);
      const subject = threadSearchSubject(
        thread,
        projectTitleByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ?? null,
        environmentLabelById?.get(thread.environmentId) ?? null,
      );
      const match = scoreThreadSearch(normalizedQuery, subject, now, { picks: false });
      if (match) {
        titleMatches.push({ thread, score: match.score });
      }
    }
    titleMatches.sort((left, right) => right.score - left.score);

    const ordered: SearchResultEntry[] = [];
    const seen = new Set<string>();
    for (const { thread } of titleMatches) {
      const matchKey = threadSearchMatchKey({
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      if (seen.has(matchKey)) continue;
      seen.add(matchKey);
      ordered.push(toEntry(thread, undefined));
      if (ordered.length >= MAX_SEARCH_RESULTS) return ordered;
    }
    for (const [matchKey, match] of searchMatches) {
      if (seen.has(matchKey)) continue;
      const thread = threadByMatchKey.get(matchKey);
      if (!thread) continue;
      seen.add(matchKey);
      ordered.push(toEntry(thread, match));
      if (ordered.length >= MAX_SEARCH_RESULTS) break;
    }
    return ordered;
  })();

  const handleNewThread = () => {
    void Haptics.selectionAsync();
    const envId = route.params?.environmentId;
    const projId = route.params?.projectId;
    if (envId && projId) {
      selectDetail({
        name: "Thread",
        params: {
          draft: {
            requestId: uuidv4(),
            environmentId: envId,
            projectId: projId,
          },
        },
      });
      return;
    }
    navigation.goBack();
    startNewTask();
  };

  const handleSelectResult = (entry: SearchResultEntry) => {
    void Haptics.selectionAsync();
    if (trimmedQuery.length > 0) rememberQuery(trimmedQuery);
    if (entry.messageMatch?.messageId) {
      requestThreadMessageJump(
        scopedThreadKey(entry.thread.environmentId, entry.thread.id),
        entry.messageMatch.messageId,
      );
    }
    const targetParams = {
      environmentId: String(entry.thread.environmentId),
      threadId: String(entry.thread.id),
    };
    const fromThread = Boolean(route.params?.environmentId && route.params?.threadId);
    if (
      fromThread &&
      route.params?.environmentId === targetParams.environmentId &&
      route.params?.threadId === targetParams.threadId
    ) {
      navigation.goBack();
      return;
    }
    // Stack directly over the active thread on iOS so Back / swipe-back returns to the first chat.
    if (fromThread && Platform.OS === "ios") {
      startOpeningDetail({ name: "Thread", params: targetParams });
      navigation.dispatch(StackActions.replace("Thread", targetParams));
      return;
    }
    selectDetail({
      name: "Thread",
      params: targetParams,
    });
  };

  return (
    <ScreenContent>
      <SheetHeader
        title={gt`Search threads`}
        onClose={() => navigation.goBack()}
        actions={[
          {
            identifier: "search-new-thread",
            accessibilityLabel: gt`New thread`,
            icon: "square.and.pencil",
            onPress: handleNewThread,
          },
        ]}
      />
      <View className="flex-1 bg-sheet" style={{ paddingTop: barOverlap }}>
        {/* Search input */}
        <View className="border-b border-border px-4 pt-2 pb-3">
          <View className="min-h-11 flex-row items-center gap-2 rounded-xl border border-border bg-card px-3">
            <SymbolView
              name="magnifyingglass"
              size={15}
              tintColorClassName="accent-foreground-muted"
              type="monochrome"
            />
            <AppTextInput
              autoFocus
              accessibilityLabel={gt`Search threads`}
              className="min-h-10 min-w-0 flex-1 text-base text-foreground"
              placeholder={gt`Search titles, projects, or messages…`}
              value={query}
              onChangeText={setQuery}
              returnKeyType="search"
              autoCapitalize="none"
              autoCorrect={false}
            />
            {isSearching && search.isPending ? (
              <AppActivityIndicator size="small" colorClassName="accent-foreground-muted" />
            ) : null}
            {query.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Clear search`}
                onPress={() => setQuery("")}
                className="size-7 items-center justify-center rounded-full active:opacity-60"
              >
                <SymbolView
                  name="xmark.circle.fill"
                  size={16}
                  tintColorClassName="accent-foreground-muted"
                  type="monochrome"
                />
              </Pressable>
            ) : null}
          </View>

          {!isSearching && recentQueries.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerClassName="mt-2.5 flex-row items-center gap-1.5"
            >
              {recentQueries.slice(0, 6).map((recent) => (
                <Pressable
                  key={recent}
                  accessibilityRole="button"
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setQuery(recent);
                  }}
                  className="min-h-8 flex-row items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 active:opacity-75"
                >
                  <SymbolView
                    name="clock"
                    size={11}
                    tintColorClassName="accent-foreground-muted"
                    type="monochrome"
                  />
                  <Text className="text-xs text-foreground-secondary" numberOfLines={1}>
                    {recent}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}
        </View>

        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="never"
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="gap-2 px-4 pt-3"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 16 }}
        >
          {/* Quick New Thread row */}
          <Pressable
            accessibilityRole="button"
            onPress={handleNewThread}
            className="flex-row items-center gap-2.5 rounded-2xl border border-border bg-card px-3.5 py-3 active:opacity-75"
          >
            <View className="size-8 items-center justify-center rounded-xl bg-primary/15">
              <SymbolView
                name="square.and.pencil"
                size={15}
                tintColorClassName="accent-primary"
                type="monochrome"
              />
            </View>
            <Text className="flex-1 text-sm font-t3-semibold text-foreground">
              <T>New thread</T>
            </Text>
            <SymbolView
              name="chevron.right"
              size={12}
              tintColorClassName="accent-foreground-muted"
              type="monochrome"
            />
          </Pressable>

          <Text className="px-1 pt-1 text-xs font-t3-medium text-foreground-muted">
            {isSearching ? gt`Matching threads` : gt`Recent threads`}
          </Text>

          {results.length === 0 ? (
            <View className="items-center justify-center py-10">
              <Text className="text-center text-sm text-foreground-muted">
                {isSearching && search.isPending
                  ? gt`Searching messages…`
                  : isSearching
                    ? gt`No threads match “${{ query: trimmedQuery }}”`
                    : gt`No threads yet`}
              </Text>
            </View>
          ) : (
            results.map((entry) => {
              const isCurrent =
                route.params?.environmentId === String(entry.thread.environmentId) &&
                route.params?.threadId === String(entry.thread.id);
              const context = [entry.projectTitle, entry.environmentLabel]
                .filter(Boolean)
                .join(" · ");
              const timeLabel = formatCompactRelativeTime(entry.activityTimestamp, m, now);
              return (
                <Pressable
                  key={entry.key}
                  accessibilityRole="button"
                  onPress={() => handleSelectResult(entry)}
                  className={cn(
                    "gap-1.5 rounded-2xl border px-3.5 py-3 active:opacity-75",
                    isCurrent ? "border-primary/50 bg-primary/10" : "border-border bg-card",
                  )}
                >
                  <View className="flex-row items-center gap-2">
                    {entry.project ? (
                      <ProjectFavicon
                        environmentId={entry.thread.environmentId}
                        size={18}
                        projectTitle={entry.project.title}
                        workspaceRoot={entry.project.workspaceRoot}
                        faviconPath={entry.project.faviconPath}
                        projectIcon={entry.project.projectIcon}
                      />
                    ) : (
                      <View className="size-[18px] items-center justify-center rounded-md bg-subtle">
                        <SymbolView
                          name="bubble.left"
                          size={10}
                          tintColorClassName="accent-foreground-muted"
                        />
                      </View>
                    )}
                    <Text
                      numberOfLines={1}
                      className="min-w-0 flex-1 text-xs font-t3-medium text-foreground-muted"
                    >
                      {context || gt`No project`}
                    </Text>
                    {timeLabel ? (
                      <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">
                        {timeLabel}
                      </Text>
                    ) : null}
                  </View>

                  <Text
                    numberOfLines={2}
                    className="text-[15px] font-t3-medium leading-[20px] text-foreground"
                  >
                    {entry.thread.title}
                  </Text>

                  {entry.messageMatch ? (
                    <ThreadSearchMatchExcerpt match={entry.messageMatch} query={search.query} />
                  ) : null}
                </Pressable>
              );
            })
          )}
        </ScrollView>
      </View>
    </ScreenContent>
  );
}
