import {
  effectiveThreadInteractionMode,
  isGoldStandardFeatureEnabled,
} from "@t3tools/client-runtime/interaction-mode";
import type { DesktopAppControlRequest } from "@t3tools/contracts/desktopAppActivation";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRouter } from "@tanstack/react-router";

import { handleDesktopAppControlRequest } from "../desktopAppControl";
import { getClientSettings, updateClientSettings } from "./useSettings";
import { getDesktopChatControl, getDesktopSidebarControl } from "../lib/desktopControlBridge";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProjects, readThreadShells } from "../state/entities";
import { environmentServerConfigsAtom } from "../state/server";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { newMessageId } from "../lib/utils";

function readLatestAssistantMessageForThread(ref: ScopedThreadRef): {
  readonly text: string;
  readonly itemId: string;
} | null {
  const detail = appAtomRegistry.get(environmentThreadDetails.threadAtom(ref));
  if (detail === null) return null;
  const items = detail.projection.visibleTurnItems;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const projected = items[index];
    if (!projected || projected.item.type !== "assistant_message") continue;
    const text = projected.item.text.trim();
    if (text.length === 0) continue;
    return { text, itemId: projected.sourceItemId };
  }
  return null;
}

export function useDesktopControlHandler() {
  const router = useRouter();
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });

  const handle = (request: DesktopAppControlRequest) =>
    handleDesktopAppControlRequest(request, {
      getPathname: () => router.state.location.pathname,
      navigateToRoute: async (to) => {
        await router.navigate({ to });
      },
      navigateToThread: async (ref) => {
        await router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(ref),
        });
      },
      goBack: () => {
        router.history.back();
      },
      goForward: () => {
        router.history.forward();
      },
      readThreads: readThreadShells,
      readProjects,
      readLatestAssistantMessage: readLatestAssistantMessageForThread,
      sendMessageToThread: async (ref, text, mode) => {
        const thread = readThreadShells().find(
          (candidate) =>
            candidate.id === ref.threadId && candidate.environmentId === ref.environmentId,
        );
        const result = await startThreadTurn({
          environmentId: ref.environmentId,
          input: {
            threadId: ref.threadId,
            message: {
              messageId: newMessageId(),
              role: "user",
              text,
              attachments: [],
            },
            ...(thread?.modelSelection ? { modelSelection: thread.modelSelection } : {}),
            runtimeMode: thread?.runtimeMode ?? "approval-required",
            interactionMode: effectiveThreadInteractionMode(
              thread?.interactionMode,
              isGoldStandardFeatureEnabled(
                appAtomRegistry.get(environmentServerConfigsAtom).get(ref.environmentId)?.settings,
              ),
            ),
            dispatchMode: mode,
            createdAt: new Date().toISOString(),
          },
        });
        return result._tag === "Success";
      },
      getSettings: () => {
        const settings = getClientSettings();
        return {
          thinkingVisibility: settings.thinkingVisibility,
          expandThinkingByDefault: settings.expandThinkingByDefault,
          expandToolCallsByDefault: settings.expandToolCallsByDefault,
          workLogScrollHeight: settings.workLogScrollHeight,
        };
      },
      updateSettings: async (patch) => {
        await updateClientSettings(patch);
      },
      getChatControl: getDesktopChatControl,
      getSidebarControl: getDesktopSidebarControl,
    });

  return { handle };
}
