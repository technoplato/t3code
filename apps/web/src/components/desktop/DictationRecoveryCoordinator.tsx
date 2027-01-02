import { useEffect } from "react";

import { flushComposerDraftStore } from "~/composerDraftStore";
import { recoverWebPendingDictations } from "~/speech/pendingDictations";
import { useVoiceTranscriptionDestination } from "~/speech/useEnvironmentSpeechInput";
import {
  checkpointActiveVoiceInputSessionsSync,
  flushActiveVoiceInputSessionsForQuit,
} from "~/speech/voiceInputSession";

/** Checkpoints active dictation on unload/quit and recovers surviving records on boot. */
export function DictationRecoveryCoordinator() {
  const destination = useVoiceTranscriptionDestination();
  const readyDestinationKey =
    destination.onDevice === true || destination.prepared !== null
      ? `${destination.grantId ?? ""}:${destination.onDevice ? "device" : "env"}`
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes window unload events and Desktop quit-flush IPC
  useEffect(() => {
    const onUnload = () => {
      checkpointActiveVoiceInputSessionsSync();
      flushComposerDraftStore();
    };
    window.addEventListener("pagehide", onUnload);
    window.addEventListener("beforeunload", onUnload);

    const flushBridge = window.desktopBridge?.dictationFlush;
    let detachRequest: (() => void) | undefined;
    if (flushBridge) {
      detachRequest = flushBridge.onRequest((requestId) => {
        void flushActiveVoiceInputSessionsForQuit()
          .catch(() => undefined)
          .then(() => {
            flushComposerDraftStore();
            return window.desktopBridge?.flushLocalStorage?.().catch(() => undefined);
          })
          .then(() => flushBridge.complete(requestId).catch(() => undefined));
      });
      void flushBridge.setReady(true).catch(() => undefined);
    }

    void recoverWebPendingDictations({ coldStart: true }).catch(() => undefined);

    return () => {
      window.removeEventListener("pagehide", onUnload);
      window.removeEventListener("beforeunload", onUnload);
      detachRequest?.();
      if (flushBridge) {
        void flushBridge.setReady(false).catch(() => undefined);
      }
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retries pending dictation recovery once a destination connects
  useEffect(() => {
    if (readyDestinationKey === null) return;
    void recoverWebPendingDictations({ coldStart: false }).catch(() => undefined);
  }, [readyDestinationKey]);

  return null;
}
