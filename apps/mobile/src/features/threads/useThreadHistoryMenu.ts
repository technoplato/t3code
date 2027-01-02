import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { Platform } from "react-native";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { resolveProjectDisplayTitle } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  EMPTY_THREAD_NAVIGATION_HISTORY,
  isExcludedFromThreadHistoryShell,
  mergeThreadNavigationHistories,
  resolveThreadHistoryRows,
  shellOpensToThreadVisits,
  type ThreadHistorySortOrder,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadHistoryPreview } from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react-native";

import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import { useProjects, useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useMobileProjectGroupingSettings } from "../../state/project-grouping";
import {
  recordMobileThreadVisit,
  useMobileThreadNavigationHistory,
} from "../../state/thread-navigation-history";
import { environmentThreadShells } from "../../state/threads";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import {
  startOpeningDetail,
  useSelectWorkspaceDetail,
} from "../layout/workspace/useSelectWorkspaceDetail";
import { resolveIosHistoryThreadAction } from "../layout/workspace/workspace-detail-selection";
import {
  buildMobileThreadHistoryRows,
  buildThreadHistoryMenuItems,
  type MobileThreadHistoryRow,
} from "./threadHistoryMenu";

const MOBILE_HISTORY_PREVIEW_LIMIT = 40;

const MobilePreviewTargetsSchema = Schema.fromJsonString(
  Schema.Array(Schema.Tuple([EnvironmentId, Schema.Array(ThreadId)])),
);
const encodeMobilePreviewTargets = Schema.encodeSync(MobilePreviewTargetsSchema);
const decodeMobilePreviewTargets = Schema.decodeUnknownSync(MobilePreviewTargetsSchema);

const mobileThreadHistoryPreviewsByTargetsAtom = Atom.family((targetsKey: string) =>
  Atom.make((get) => {
    const merged = new Map<string, OrchestrationV2ThreadHistoryPreview>();
    const targets = decodeMobilePreviewTargets(targetsKey);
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

function useThreadHistoryData(
  currentThread: ScopedThreadRef | null,
  sortOrder?: ThreadHistorySortOrder,
) {
  const localHistory = useMobileThreadNavigationHistory();
  const shells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const serverConfigs = useServerConfigs();
  const hiddenThreadKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const hidingAnywhere = useAtomValue(environmentThreadShells.anyEnvironmentHidingAtom);
  const projects = useProjects();
  const groupingSettings = useMobileProjectGroupingSettings();
  const { savedConnectionsById } = useSavedRemoteConnections();

  const projectDisplayTitlesByKey = new Map<string, string>();
  for (const project of projects) {
    projectDisplayTitlesByKey.set(
      `${project.environmentId}:${project.id}`,
      resolveProjectDisplayTitle(project, projects, groupingSettings),
    );
  }

  const history = mergeThreadNavigationHistories(
    [
      localHistory,
      ...Array.from(
        serverConfigs.values(),
        (config) => config.settings.threadNavigationHistory ?? EMPTY_THREAD_NAVIGATION_HISTORY,
      ),
      shellOpensToThreadVisits(shells, { hiddenThreadKeys, limit: null }),
    ],
    { limit: null },
  );

  const visibleRows = resolveThreadHistoryRows({
    history,
    shells,
    hiddenThreadKeys,
    hidingAnywhere,
    currentThread,
    sortOrder,
  });

  const byEnv = new Map<EnvironmentId, ThreadId[]>();
  for (const row of visibleRows.slice(0, MOBILE_HISTORY_PREVIEW_LIMIT)) {
    const list = byEnv.get(row.environmentId);
    if (list) {
      list.push(row.threadId);
    } else {
      byEnv.set(row.environmentId, [row.threadId]);
    }
  }
  const previewTargetsKey = encodeMobilePreviewTargets(
    Array.from(byEnv.entries())
      .map(([environmentId, ids]) => [environmentId, [...new Set(ids)].sort()] as const)
      .sort(([left], [right]) => left.localeCompare(right)),
  );
  const previewsByThreadKey = useAtomValue(
    mobileThreadHistoryPreviewsByTargetsAtom(previewTargetsKey),
  );

  const environmentLabelsById = new Map<EnvironmentId, string>();
  for (const connection of Object.values(savedConnectionsById)) {
    if (connection.environmentLabel) {
      environmentLabelsById.set(connection.environmentId, connection.environmentLabel);
    }
  }

  const providersByEnvironmentId = new Map<EnvironmentId, ServerConfig["providers"]>();
  for (const [environmentId, config] of serverConfigs) {
    providersByEnvironmentId.set(environmentId, config.providers);
  }

  return {
    history,
    shells,
    serverConfigs,
    hiddenThreadKeys,
    hidingAnywhere,
    projects,
    projectDisplayTitlesByKey,
    environmentLabelsById,
    providersByEnvironmentId,
    previewsByThreadKey,
  };
}

export function useThreadHistoryRows(
  currentThread: ScopedThreadRef | null = null,
): ReadonlyArray<MobileThreadHistoryRow> {
  const messages = useMessages();
  const data = useThreadHistoryData(currentThread);
  return buildMobileThreadHistoryRows({ ...data, currentThread }, messages);
}

export function useThreadHistorySheetData(
  currentThread: ScopedThreadRef | null = null,
  sortOrder?: ThreadHistorySortOrder,
): {
  readonly rows: ReadonlyArray<MobileThreadHistoryRow>;
  readonly shellsByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, ServerConfig>;
} {
  const messages = useMessages();
  const data = useThreadHistoryData(currentThread, sortOrder);
  const rows = buildMobileThreadHistoryRows({ ...data, currentThread, sortOrder }, messages);
  const shellsByKey = new Map<string, EnvironmentThreadShell>();
  for (const shell of data.shells) {
    shellsByKey.set(threadKey({ environmentId: shell.environmentId, threadId: shell.id }), shell);
  }
  return { rows, shellsByKey, serverConfigs: data.serverConfigs };
}

export function useOpenThreadHistorySheet(
  currentThread: ScopedThreadRef | null = null,
): () => void {
  const navigation = useNavigation();
  return () => {
    navigation.navigate(
      "ThreadHistory",
      currentThread
        ? {
            environmentId: String(currentThread.environmentId),
            threadId: String(currentThread.threadId),
          }
        : undefined,
    );
  };
}

export function useThreadHistoryAction(currentThread: ScopedThreadRef | null = null): AppBarAction {
  const gt = useGT();
  const openHistory = useOpenThreadHistorySheet(currentThread);
  return {
    identifier: "thread-history",
    accessibilityLabel: gt({ context: "button that lists recently opened threads" })`History`,
    icon: "clock.arrow.circlepath",
    visibilityPriority: "high",
    separateBackground: false,
    onPress: openHistory,
  };
}

export function useThreadHistoryMenu(currentThread: ScopedThreadRef | null = null): AppBarMenu {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const openHistory = useOpenThreadHistorySheet(currentThread);
  const data = useThreadHistoryData(currentThread);

  const items = buildThreadHistoryMenuItems(
    {
      ...data,
      currentThread,
      onOpenFullHistory: openHistory,
      onSelectThread: (ref) => {
        if (
          currentThread !== null &&
          ref.environmentId === currentThread.environmentId &&
          ref.threadId === currentThread.threadId
        ) {
          return;
        }
        const selectedShell = data.shells.find(
          (candidate) =>
            candidate.environmentId === ref.environmentId && candidate.id === ref.threadId,
        );
        if (selectedShell && !isExcludedFromThreadHistoryShell(selectedShell)) {
          recordMobileThreadVisit(
            {
              environmentId: selectedShell.environmentId,
              threadId: selectedShell.id,
              projectId: selectedShell.projectId,
              title: selectedShell.title,
            },
            { refreshTimestamp: true },
          );
        } else if (!selectedShell) {
          const fallbackEntry = data.history.find(
            (candidate) =>
              candidate.environmentId === ref.environmentId && candidate.threadId === ref.threadId,
          );
          if (fallbackEntry) {
            recordMobileThreadVisit(
              {
                environmentId: fallbackEntry.environmentId,
                threadId: fallbackEntry.threadId,
                projectId: fallbackEntry.projectId,
                title: fallbackEntry.title,
              },
              { refreshTimestamp: true },
            );
          }
        }
        const targetParams = {
          environmentId: String(ref.environmentId),
          threadId: String(ref.threadId),
        };
        if (currentThread !== null && Platform.OS === "ios") {
          startOpeningDetail({ name: "Thread", params: targetParams });
          const action = resolveIosHistoryThreadAction(navigation.getState(), targetParams, "push");
          if (action !== null) {
            navigation.dispatch(action);
          }
          return;
        }
        selectDetail({
          name: "Thread",
          params: targetParams,
        });
      },
    },
    messages,
  );

  return {
    title: gt({ context: "button that lists recently opened threads" })`History`,
    icon: "clock.arrow.circlepath",
    items,
  };
}
