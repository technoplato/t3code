import { useAtomValue } from "@effect/atom-react";
import {
  createAutoReadRepliesTracker,
  selectSpeakableReplies,
} from "@t3tools/client-runtime/read-aloud-replies";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentThreadDetails, unconfirmedEnvironmentAtom } from "../../state/threads.ts";
import { useGlobalVoiceInput } from "../voice/voiceSession.ts";
import { readAloudController } from "./playback.ts";
import { alertReadAloudError } from "./ReadAloudButton.tsx";
import { useNitroReadAloudSettings } from "./readAloudSync.ts";

/**
 * Reads each reply that finishes while its thread is in view, when `autoReadReplies` is on, and
 * keeps what is read to the thread in view: every open thread screen mounts its own.
 */
export function ThreadAutoReadReplies(props: {
  readonly threadRef: ScopedThreadRef;
  readonly active: boolean;
}) {
  const { active, threadRef } = props;
  const m = useMessages();
  const settings = useNitroReadAloudSettings();
  const replies = useAtomValue(
    environmentThreadDetails.structureValueAtom(threadRef, selectSpeakableReplies),
  );
  const live = useAtomValue(environmentThreadDetails.statusAtom(threadRef)) === "live";
  // A status kept from before the app slept reads live until the socket answers.
  const unconfirmed = useAtomValue(unconfirmedEnvironmentAtom(threadRef.environmentId));
  const hydrated = live && !unconfirmed;
  const windowsDrivePaths = useAtomValue(
    serverEnvironment.configValueAtom(threadRef.environmentId),
    (config) => config?.environment.capabilities.windowsDrivePaths,
  );
  const { isBusy: isDictating } = useGlobalVoiceInput();
  const [decide] = useState(createAutoReadRepliesTracker);
  const threadKey = `${threadRef.environmentId}:${threadRef.threadId}`;

  useEffect(
    () => () => {
      if (readAloudController.getSnapshot().id?.startsWith(`${threadKey}:`)) {
        readAloudController.stop();
      }
    },
    [threadKey],
  );

  useEffect(() => {
    if (active && !readAloudController.getSnapshot().id?.startsWith(`${threadKey}:`)) {
      readAloudController.stop();
    }
  }, [active, threadKey]);

  useEffect(() => {
    const decision = decide({ threadKey, hydrated, active, settings, isDictating, replies });
    if (decision.action === "stop") readAloudController.stop();
    if (decision.action !== "speak") return;
    void readAloudController
      .start(decision.id, decision.text, settings, undefined, false, undefined, {
        windowsDrivePaths,
      })
      .then(() => alertReadAloudError(decision.id, m(msg("Could not read aloud"))));
  }, [decide, threadKey, hydrated, active, settings, isDictating, replies, windowsDrivePaths, m]);

  return null;
}
