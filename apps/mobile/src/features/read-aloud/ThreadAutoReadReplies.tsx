import {
  createAutoReadRepliesTracker,
  type AutoReadReplyCandidate,
} from "@t3tools/client-runtime/read-aloud";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";
import { useEffect, useRef } from "react";

import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import { readAloudController } from "./playback";
import { alertReadAloudError } from "./ReadAloudButton";
import { useReadAloudSettings } from "./useReadAloudSettings";

/** Automatically speaks newly completed assistant replies when `autoReadReplies` is enabled. */
export function ThreadAutoReadReplies(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly detailRef: ScopedThreadRef | null;
  readonly active: boolean;
  readonly syncing: boolean;
  readonly windowsDrivePaths: boolean | undefined;
}) {
  const gt = useGT();
  const settings = useReadAloudSettings();
  const structure = useQuietThreadStructure(props.detailRef);
  const { isBusy: isDictating } = useGlobalVoiceInput();
  const trackerRef = useRef<ReturnType<typeof createAutoReadRepliesTracker> | null>(null);

  const threadKey = `${props.environmentId}:${props.threadId}`;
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
  const hydrated = !props.syncing && structure !== null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Starts or stops read-aloud playback when newly completed assistant replies arrive or thread/dictation state changes.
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
          windowsDrivePaths: props.windowsDrivePaths,
        })
        .then(() => alertReadAloudError(decision.id, gt`Could not read aloud`));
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
    props.windowsDrivePaths,
    gt,
  ]);

  return null;
}
