import { useAtomValue } from "@effect/atom-react";
import {
  createAutoReadRepliesTracker,
  selectSpeakableReplies,
} from "@t3tools/client-runtime/read-aloud-replies";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";

import { unconfirmedEnvironmentAtom } from "../../state/threads";
import { useThreadStatus, useThreadStructureValue } from "../../state/use-thread-detail";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import { readAloudController } from "./playback";
import { alertReadAloudError } from "./ReadAloudButton";
import { useReadAloudSettings } from "./useReadAloudSettings";

/** Reads each reply that finishes while its thread is in view, when `autoReadReplies` is on. */
export function ThreadAutoReadReplies(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly detailRef: ScopedThreadRef | null;
  readonly active: boolean;
  readonly windowsDrivePaths: boolean | undefined;
}) {
  const { active, windowsDrivePaths } = props;
  const gt = useGT();
  const settings = useReadAloudSettings();
  const replies = useThreadStructureValue(props.detailRef, selectSpeakableReplies);
  // Not the screen's sync label, which waits before it shows. A status kept from before the app
  // slept reads live until the socket answers.
  const live = useThreadStatus(props.detailRef) === "live";
  const unconfirmed = useAtomValue(unconfirmedEnvironmentAtom(props.environmentId));
  const hydrated = live && !unconfirmed;
  const { isBusy: isDictating } = useGlobalVoiceInput();
  const [decide] = useState(createAutoReadRepliesTracker);
  const threadKey = `${props.environmentId}:${props.threadId}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Starts or stops the speech player when a run finishes, the thread leaves view, or dictation starts.
  useEffect(() => {
    const decision = decide({ threadKey, hydrated, active, settings, isDictating, replies });
    if (decision.action === "stop") readAloudController.stop();
    if (decision.action !== "speak") return;
    void readAloudController
      .start(decision.id, decision.text, settings, undefined, false, undefined, {
        windowsDrivePaths,
      })
      .then(() => alertReadAloudError(decision.id, gt`Could not read aloud`));
  }, [
    decide,
    threadKey,
    hydrated,
    active,
    settings,
    isDictating,
    replies,
    windowsDrivePaths,
    gt,
  ]);

  return null;
}
