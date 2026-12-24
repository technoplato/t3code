import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigation } from "@react-navigation/native";
import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { markMobileThreadOpenIntent } from "../../observability/perfTelemetry";
import { startOpeningEnvironmentThread } from "../../../state/threads";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";
import { workspaceTabOf } from "./workspace-tabs-state";
import {
  selectWorkspaceDetail,
  type WorkspaceDetail,
  type WorkspaceDetailSheet,
} from "./workspace-detail-selection";

const first = (value: string | readonly string[] | undefined) =>
  typeof value === "string" ? value : value?.[0];

/** Starts loading a selected thread before navigation commits; see `startOpeningEnvironmentThread`. */
export function startOpeningDetail(detail: WorkspaceDetail) {
  if (detail.name !== "Thread") return;
  const environmentId = first(detail.params?.environmentId);
  const threadId = first(detail.params?.threadId);
  if (environmentId && threadId) {
    markMobileThreadOpenIntent(`${environmentId}:${threadId}`, "workspace-select");
    startOpeningEnvironmentThread(EnvironmentId.make(environmentId), ThreadId.make(threadId));
  }
}

/**
 * Shows a page in the detail column the way selecting its list row does. Inside the workspace
 * layout this also settles its panes; outside it, the root stack's router still does the rest.
 */
export function useSelectWorkspaceDetail() {
  const navigation = useNavigation();
  const { selectDetail } = useAdaptiveWorkspaceLayout();
  const workspaceTabs = useWorkspaceTabs();
  return (detail: WorkspaceDetail, sheet?: WorkspaceDetailSheet) => {
    // On iOS WorkspaceTabsProvider sits inside the workspace stack below AdaptiveWorkspaceLayout,
    // so callers inside the stack (such as ThreadHistorySheet) sync the active tab here too.
    workspaceTabs?.dispatch({ type: "select", tab: workspaceTabOf(detail.name) });
    if (selectDetail) {
      selectDetail(detail, sheet);
      return;
    }
    startOpeningDetail(detail);
    navigation.dispatch(selectWorkspaceDetail(detail, sheet));
  };
}
