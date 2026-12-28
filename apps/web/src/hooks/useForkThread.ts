import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { resolveLatestThreadForkTarget } from "@t3tools/client-runtime/state/thread-workflows";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { msg, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { openRenameThreadPalette } from "../commandPaletteBus";
import { newThreadId } from "../lib/utils";
import { readThreadShell, useThreadProjection, waitForThreadShell } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import type { SidebarThreadSummary } from "../types";

export function useForkThread(
  thread: Pick<SidebarThreadSummary, "environmentId" | "id" | "title" | "forkedFrom"> | null,
  options?: { readonly onFailure?: () => void },
) {
  const m = useMessages();
  const navigate = useNavigate();
  const [isForking, setIsForking] = useState(false);
  const isForkingRef = useRef(false);
  const threadRef: ScopedThreadRef | null =
    thread === null ? null : scopeThreadRef(thread.environmentId, thread.id);
  const threadProjection = useThreadProjection(threadRef);
  const forkThreadFromRun = useAtomCommand(threadEnvironment.forkFromRun, {
    reportFailure: false,
  });

  const forkTarget =
    thread === null
      ? null
      : threadProjection !== null
        ? resolveLatestThreadForkTarget(threadProjection.projection)
        : thread.forkedFrom?.type === "run"
          ? {
              sourceThreadId: thread.forkedFrom.threadId,
              runId: thread.forkedFrom.runId,
            }
          : null;

  const forkThread = async (): Promise<boolean> => {
    if (thread === null || threadRef === null || forkTarget === null || isForkingRef.current) {
      return false;
    }
    isForkingRef.current = true;
    setIsForking(true);
    try {
      const targetThreadId = newThreadId();
      const targetThreadRef = scopeThreadRef(threadRef.environmentId, targetThreadId);
      const defaultTitle = `${thread.title} fork`;
      const result = await forkThreadFromRun({
        environmentId: threadRef.environmentId,
        input: {
          sourceThreadId: forkTarget.sourceThreadId,
          targetThreadId,
          runId: forkTarget.runId,
          title: defaultTitle,
        },
      });
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: m(msg("Failed to fork thread")),
              description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
            }),
          );
        }
        options?.onFailure?.();
        return false;
      }
      const targetThreadReady = await waitForThreadShell(targetThreadRef);
      if (!targetThreadReady) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Failed to open forked thread")),
            description: m(
              msg(
                "The fork was created, but its thread data did not reach this client. Reconnect and try opening it from the sidebar.",
              ),
            ),
          }),
        );
        options?.onFailure?.();
        return false;
      }
      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(targetThreadRef),
      });
      const forkedTitle = readThreadShell(targetThreadRef)?.title ?? defaultTitle;
      openRenameThreadPalette({
        environmentId: targetThreadRef.environmentId,
        threadId: targetThreadRef.threadId,
        title: forkedTitle,
      });
      return true;
    } finally {
      isForkingRef.current = false;
      setIsForking(false);
    }
  };

  return {
    canFork: forkTarget !== null,
    isForking,
    forkThread,
  };
}
