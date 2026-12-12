import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  EMPTY_THREAD_NAVIGATION_HISTORY,
  mergeThreadNavigationHistories,
  resolveThreadHistoryRows,
} from "@t3tools/client-runtime/state/thread-navigation-history";
import {
  EnvironmentId,
  ThreadId,
  type OrchestrationV2ThreadHistoryPreview,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react-native";

import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import { useProjects, useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useMobileThreadNavigationHistory } from "../../state/thread-navigation-history";
import { environmentThreadShells } from "../../state/threads";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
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

function useThreadHistoryData(currentThread: ScopedThreadRef | null) {
  const localHistory = useMobileThreadNavigationHistory();
  const shells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const serverConfigs = useServerConfigs();
  const hiddenThreadKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const hidingAnywhere = useAtomValue(environmentThreadShells.anyEnvironmentHidingAtom);
  const projects = useProjects();
  const { savedConnectionsById } = useSavedRemoteConnections();

  const history = mergeThreadNavigationHistories([
    localHistory,
    ...Array.from(
      serverConfigs.values(),
      (config) => config.settings.threadNavigationHistory ?? EMPTY_THREAD_NAVIGATION_HISTORY,
    ),
  ]);

  const visibleRows = resolveThreadHistoryRows({
    history,
    shells,
    hiddenThreadKeys,
    hidingAnywhere,
    currentThread,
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

  return {
    history,
    shells,
    hiddenThreadKeys,
    hidingAnywhere,
    projects,
    environmentLabelsById,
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
    accessibilityLabel: gt("History", { $context: "button that lists recently opened threads" }),
    icon: "clock.arrow.circlepath",
    visibilityPriority: "high",
    separateBackground: false,
    onPress: openHistory,
  };
}

export function useThreadHistoryMenu(currentThread: ScopedThreadRef | null = null): AppBarMenu {
  const gt = useGT();
  const messages = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
  const openHistory = useOpenThreadHistorySheet(currentThread);
  const data = useThreadHistoryData(currentThread);

  const items = buildThreadHistoryMenuItems(
    {
      ...data,
      currentThread,
      onOpenFullHistory: openHistory,
      onSelectThread: (ref) => {
        selectDetail({
          name: "Thread",
          params: {
            environmentId: String(ref.environmentId),
            threadId: String(ref.threadId),
          },
        });
      },
    },
    messages,
  );

  return {
    title: gt("History", { $context: "button that lists recently opened threads" }),
    icon: "clock.arrow.circlepath",
    items,
  };
}
