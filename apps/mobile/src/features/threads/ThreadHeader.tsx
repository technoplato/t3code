import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { View } from "react-native";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  threadTitleSnoozes,
  threadTitleActions,
  threadTitleDeadline,
} from "@t3tools/client-runtime/state/thread-list";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "../../state/session";
import { useNowAfter } from "../../lib/clock";
import { uuidv4 } from "../../lib/uuid";
import { useThreadListActions } from "../home/useThreadListActions";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { useThreadListNow } from "./use-thread-list-now";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type {
  AppBarAction,
  AppBarMenu,
  AppBarMenuItem,
  AppBarTitleMenu,
} from "../../components/ui/AppBar.types";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";
import { useThreadHistoryAction, useThreadHistoryMenu } from "./useThreadHistoryMenu";

export function ThreadHeader(props: {
  readonly thread?: EnvironmentThreadShell;
  readonly title: string;
  readonly subtitle: string;
  readonly subtitleAccent?: boolean;
  readonly titleMenu?: AppBarTitleMenu | undefined;
  readonly gitControls: ThreadGitControlsProps;
  readonly activityMenu?: AppBarMenu | null;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd?: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane, startNewTask, selectDetail } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const thread = !denied && serverConfig ? props.thread : undefined;
  const triage = useThreadListActions();
  const [customFor, setCustomFor] = useState<string | null>(null);
  const listNow = useThreadListNow(thread ? [thread] : []);
  const gateNow = useNowAfter(threadTitleDeadline(thread ?? null));
  const now = new Date(Math.max(Date.parse(listNow), gateNow)).toISOString();
  const menu = thread && threadTitleActions(thread, now);
  const snoozeKey = thread && menu?.snooze ? `${environmentId}:${thread.id}` : null;
  if (customFor !== null && customFor !== snoozeKey) setCustomFor(null);
  const fallbackTitleMenuItems: AppBarMenuItem[] = [];
  if (!props.titleMenu && thread && menu && serverConfig) {
    const pin = menu.pin;
    fallbackTitleMenuItems.push({
      id: pin,
      ...(pin === "pinThread"
        ? { title: gt({ context: "verb, thread action" })`Pin`, icon: "pin" }
        : { title: gt({ context: "verb, thread action" })`Unpin`, icon: "pin.slash" }),
      onPress: () => void triage[pin](thread),
    });
    if (snoozeKey) {
      const date = new Date(now);
      const choices = threadTitleSnoozes(date, serverConfig.settings.snoozePresets, m);
      fallbackTitleMenuItems.push({
        id: `${snoozeKey}:${date.toDateString()}`,
        title: gt`Snooze until`,
        icon: "clock",
        items: [
          ...choices.map(({ pick, ...item }) => ({
            ...item,
            onPress: () => {
              const until = pick();
              if (until) void triage.snoozeThread(thread, until);
              else
                Dialog.alert(
                  gt`Could not snooze thread`,
                  gt`That snooze time has passed. Choose another time.`,
                );
            },
          })),
          {
            id: "custom",
            title: gt({ context: "custom snooze time" })`Custom…`,
            onPress: () => setCustomFor(snoozeKey),
          },
        ],
      });
    }
    const id = menu.primary;
    const action =
      id === "unsnoozeThread"
        ? { title: gt`Wake thread`, icon: "clock" }
        : id === "unsettleThread"
          ? {
              title: gt({ context: "verb, thread action" })`Un-settle`,
              icon: "arrow.uturn.backward",
            }
          : { title: gt({ context: "verb, thread action" })`Settle`, icon: "checkmark" };
    fallbackTitleMenuItems.push({ id, ...action, onPress: () => void triage[id](thread) });
  }
  const resolvedTitleMenu: AppBarTitleMenu | undefined = props.titleMenu
    ? { ...props.titleMenu, paneWidth: props.titleMenu.paneWidth ?? panes.contentPaneWidth }
    : fallbackTitleMenuItems.length > 0
      ? { items: fallbackTitleMenuItems, paneWidth: panes.contentPaneWidth }
      : undefined;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const currentThread =
    props.gitControls.hasThread !== false &&
    Boolean(props.gitControls.environmentId) &&
    Boolean(props.gitControls.threadId)
      ? {
          environmentId: EnvironmentId.make(props.gitControls.environmentId),
          threadId: ThreadId.make(props.gitControls.threadId),
        }
      : null;
  const historyAction = useThreadHistoryAction(currentThread);
  const historyMenu = useThreadHistoryMenu(currentThread);
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const actions: AppBarAction[] = [
    historyAction,
    {
      identifier: "thread-search",
      accessibilityLabel: gt`Search threads`,
      icon: "magnifyingglass" as const,
      overflowOnly: true,
      separateBackground: false,
      onPress: () => {
        navigation.navigate("ThreadSearch", {
          ...(currentThread
            ? {
                environmentId: String(currentThread.environmentId),
                threadId: String(currentThread.threadId),
              }
            : {}),
          ...(props.thread ? { projectId: String(props.thread.projectId) } : {}),
        });
      },
    },
    ...(!props.draft
      ? [
          {
            identifier: "thread-new",
            accessibilityLabel: gt`New thread`,
            icon: "square.and.pencil" as const,
            overflowOnly: true,
            separateBackground: false,
            onPress: () => {
              if (props.thread && selectDetail) {
                selectDetail({
                  name: "Thread",
                  params: {
                    draft: {
                      requestId: uuidv4(),
                      environmentId: String(props.thread.environmentId),
                      projectId: String(props.thread.projectId),
                    },
                  },
                });
                return;
              }
              startNewTask();
            },
          } satisfies AppBarAction,
        ]
      : []),
    ...(currentThread
      ? [
          {
            identifier: "thread-artifacts",
            accessibilityLabel: gt`Artifacts & Media`,
            icon: "photo.on.rectangle.angled" as const,
            separateBackground: false,
            onPress: () => {
              navigation.navigate("ThreadArtifacts", {
                environmentId: String(currentThread.environmentId),
                threadId: String(currentThread.threadId),
              });
            },
          },
        ]
      : []),
    ...(props.hasThreadCwd
      ? [
          {
            identifier: "thread-files",
            accessibilityLabel: filesVisible ? gt`Close files` : gt`Open files`,
            icon: "folder" as const,
            selected: filesVisible,
            disabled: !props.gitControls.canOpenFiles,
            separateBackground: false,
            onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
          },
        ]
      : []),
    ...(props.cwd && serverConfig?.availableEditors.includes("devin")
      ? [
          {
            accessibilityLabel: gt`Open in ${{ editor: "Devin" }}`,
            icon: "desktopcomputer" as const,
            subtitle: serverConfig.environment.label,
            overflowOnly: true,
            separateBackground: false,
            disabled: !canOperate,
            onPress: async () => {
              if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
                return;
              const result = await openInEditor({
                environmentId,
                input: { cwd: props.cwd, editor: "devin" },
              });
              if (AsyncResult.isFailure(result)) {
                Dialog.alert(
                  gt`Open in ${{ editor: "Devin" }}`,
                  atomCommandFailureMessage(result, m),
                );
              }
            },
          },
        ]
      : []),
  ];
  const threadMenu =
    gitMenu && props.activityMenu
      ? { ...gitMenu, items: [...props.activityMenu.items, ...gitMenu.items] }
      : (gitMenu ?? props.activityMenu);
  const menus = [threadMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu != null);

  const bar = (
    <AppBar
      title={props.title}
      titleMenu={resolvedTitleMenu}
      subtitle={props.subtitle}
      subtitleAccent={props.subtitleAccent}
      onBackToList={goBack}
      backMenu={historyMenu}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={actions}
      menus={menus}
      hideBottomBorder
    />
  );
  if (!thread || !customFor || customFor !== snoozeKey) return bar;
  return (
    <>
      {bar}
      <View style={{ position: "absolute", top: 0, left: 0, right: 0, height: 1 }}>
        <CustomSnoozeSheet
          onClose={() => setCustomFor(null)}
          onSnooze={(until) => void triage.snoozeThread(thread, until)}
        />
      </View>
    </>
  );
}
