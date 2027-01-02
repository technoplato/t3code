import { useAtomValue } from "@effect/atom-react";
import {
  createAutoReadRepliesTracker,
  type AutoReadReplyCandidate,
} from "@t3tools/client-runtime/read-aloud";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { useEffect, useRef } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentThreadDetails } from "../../state/threads.ts";
import { useGlobalVoiceInput } from "../voice/voiceSession.ts";
import { readAloudController } from "./playback.ts";
import { alertReadAloudError } from "./ReadAloudButton.tsx";
import { useNitroReadAloudSettings } from "./readAloudSync.ts";

/**
 * Stops thread-scoped playback on thread change/unmount and automatically reads newly completed
 * assistant replies when `autoReadReplies` is enabled.
 */
export function ThreadAutoReadReplies(props: {
  readonly threadRef: ScopedThreadRef;
  readonly active: boolean;
}) {
  const m = useMessages();
  const settings = useNitroReadAloudSettings();
  const structure = useAtomValue(environmentThreadDetails.quietThreadAtom(props.threadRef));
  const status = useAtomValue(environmentThreadDetails.statusAtom(props.threadRef));
  const windowsDrivePaths = useAtomValue(
    serverEnvironment.configValueAtom(props.threadRef.environmentId),
    (config) => config?.environment.capabilities.windowsDrivePaths,
  );
  const { isBusy: isDictating } = useGlobalVoiceInput();
  const trackerRef = useRef<ReturnType<typeof createAutoReadRepliesTracker> | null>(null);

  const threadKey = `${props.threadRef.environmentId}:${props.threadRef.threadId}`;

  useEffect(() => {
    if (
      readAloudController.getSnapshot().id &&
      !readAloudController.getSnapshot().id?.startsWith(`${threadKey}:`)
    ) {
      readAloudController.stop();
    }
    return () => {
      if (readAloudController.getSnapshot().id?.startsWith(`${threadKey}:`)) {
        readAloudController.stop();
      }
    };
  }, [threadKey]);

  const messages = structure?.projection.messages;
  let latestAssistantReply: AutoReadReplyCandidate | null = null;
  if (messages) {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message?.role === "assistant") {
        latestAssistantReply = {
          id: message.id,
          text: message.text,
          completed: !message.streaming,
        };
        break;
      }
    }
  }
  const latestReplyId = latestAssistantReply?.id ?? null;
  const latestReplyText = latestAssistantReply?.text ?? "";
  const latestReplyCompleted = latestAssistantReply?.completed ?? false;
  const hydrated = structure !== null && status !== "synchronizing" && status !== "empty";

  useEffect(() => {
    if (trackerRef.current === null) {
      trackerRef.current = createAutoReadRepliesTracker();
    }
    const decision = trackerRef.current.evaluate({
      threadKey,
      hydrated,
      active: props.active,
      settings,
      isDictating,
      latestAssistantReply:
        latestReplyId === null
          ? null
          : {
              id: latestReplyId,
              text: latestReplyText,
              completed: latestReplyCompleted,
            },
    });
    if (decision.action === "stop") {
      if (readAloudController.getSnapshot().id?.startsWith(`${threadKey}:`)) {
        readAloudController.stop();
      }
      return;
    }
    if (decision.action === "speak") {
      void readAloudController
        .start(decision.id, decision.text, settings, undefined, false, undefined, {
          windowsDrivePaths,
        })
        .then(() => alertReadAloudError(decision.id, m(msg("Could not read aloud"))));
    }
  }, [
    threadKey,
    hydrated,
    props.active,
    settings,
    isDictating,
    latestReplyId,
    latestReplyText,
    latestReplyCompleted,
    windowsDrivePaths,
    m,
  ]);

  return null;
}
