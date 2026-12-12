import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu, AppBarTitleMenu } from "../../components/ui/AppBar.types";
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
  readonly title: string;
  readonly subtitle: string;
  readonly titleMenu?: AppBarTitleMenu | undefined;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane, startNewTask } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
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
    ...(currentThread
      ? [
          {
            identifier: "thread-artifacts",
            accessibilityLabel: gt("Artifacts & Media"),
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
            accessibilityLabel: filesVisible ? gt("Close files") : gt("Open files"),
            icon: "folder" as const,
            selected: filesVisible,
            disabled: !props.gitControls.canOpenFiles,
            separateBackground: false,
            onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
          },
        ]
      : []),
  ];
  const menus = [gitMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu !== null);

  return (
    <AppBar
      title={props.title}
      subtitle={props.subtitle}
      titleMenu={props.titleMenu}
      onBackToList={goBack}
      backMenu={historyMenu}
      onCompose={props.draft ? undefined : startNewTask}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt("Return to chat"),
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
}
