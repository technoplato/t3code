import {
  createAutoReadRepliesTracker,
  selectSpeakableReplies,
} from "@t3tools/client-runtime/read-aloud-replies";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { use, useEffect, useState, useSyncExternalStore } from "react";

import { useReadAloudSettings } from "../../hooks/useReadAloudSettings";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { readAloudController } from "../../speech/readAloud";
import { useAnyVoiceInputActive } from "../../speech/voiceInputSession";
import { useThreadStatus, useThreadStructureValue } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { BackgroundThreadContext, HiddenThreadContext } from "./backgroundThread";
import { threadLinkOrigins } from "./MarkdownThreadLink";
import { toastReadAloudError } from "./ReadAloudButton";

/** Whether the window that shows this component is on screen: a thread can have its own. */
function useWindowVisible(): boolean {
  const doc = useOwnerWindow().document;
  return useSyncExternalStore(
    (listener) => {
      doc.addEventListener("visibilitychange", listener);
      return () => doc.removeEventListener("visibilitychange", listener);
    },
    () => doc.visibilityState === "visible",
  );
}

/** Reads each reply that finishes while its thread is in view, when `autoReadReplies` is on. */
export function ThreadAutoReadReplies(props: {
  readonly threadKey: string;
  readonly environmentId: EnvironmentId;
  /** Null until the thread's detail may load. */
  readonly threadDetailRef: ScopedThreadRef | null;
}) {
  const { threadKey, environmentId } = props;
  const gt = useGT();
  const settings = useReadAloudSettings();
  const replies = useThreadStructureValue(props.threadDetailRef, selectSpeakableReplies);
  const hydrated = useThreadStatus(props.threadDetailRef) === "live";
  const background = use(BackgroundThreadContext);
  const hidden = use(HiddenThreadContext);
  const windowVisible = useWindowVisible();
  const active = windowVisible && !background && !hidden;
  const isDictating = useAnyVoiceInputActive();
  const windowsDrivePaths = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.windowsDrivePaths,
  );
  const [decide] = useState(createAutoReadRepliesTracker);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Starts or stops the speech player when a run finishes, the thread leaves view, or dictation starts.
  useEffect(() => {
    const decision = decide({ threadKey, hydrated, active, settings, isDictating, replies });
    if (decision.action === "stop") readAloudController.stop();
    if (decision.action !== "speak") return;
    void readAloudController
      .start(decision.id, decision.text, settings, undefined, false, undefined, {
        windowsDrivePaths,
        appOrigins: threadLinkOrigins(environmentId),
      })
      .then(() => toastReadAloudError(decision.id, gt`Could not read aloud`));
  }, [
    decide,
    threadKey,
    hydrated,
    active,
    settings,
    isDictating,
    replies,
    windowsDrivePaths,
    environmentId,
    gt,
  ]);

  return null;
}
