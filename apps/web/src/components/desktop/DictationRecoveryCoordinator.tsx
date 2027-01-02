import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentPresentation as BaseEnvironmentPresentation } from "@t3tools/client-runtime/connection";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";

import { flushComposerDraftStore } from "~/composerDraftStore";
import { requestWebDictationRecovery } from "~/speech/pendingDictations";
import { useVoiceTranscriptionDestination } from "~/speech/useEnvironmentSpeechInput";
import {
  checkpointActiveVoiceInputSessionsSync,
  flushActiveVoiceInputSessionsForQuit,
} from "~/speech/voiceInputSession";
import { environmentPresentations } from "~/state/presentation";

const NO_PRESENTATION_ATOM = Atom.make<BaseEnvironmentPresentation | null>(null);

/** Checkpoints active dictation on unload/quit and recovers surviving records on boot. */
export function DictationRecoveryCoordinator() {
  const destination = useVoiceTranscriptionDestination();
  const ready = destination.onDevice === true || destination.prepared !== null;
  const phase = useAtomValue(
    destination.environmentId === null
      ? NO_PRESENTATION_ATOM
      : environmentPresentations.presentationAtom(destination.environmentId),
    (presentation) => presentation?.connection.phase ?? null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes window unload events and Desktop quit-flush IPC
  useEffect(() => {
    // Not beforeunload: it also fires when the user then decides to stay on the page.
    const onPageHide = () => {
      checkpointActiveVoiceInputSessionsSync();
      flushComposerDraftStore();
    };
    window.addEventListener("pagehide", onPageHide);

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

    return () => {
      window.removeEventListener("pagehide", onPageHide);
      detachRequest?.();
      if (flushBridge) {
        void flushBridge.setReady(false).catch(() => undefined);
      }
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- recovers saved dictations on boot and again as the destination connects or drops
  useEffect(() => {
    void requestWebDictationRecovery();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A destination that connects or drops can settle dictations it could not before.
  }, [destination.grantId, ready, phase]);

  return null;
}
