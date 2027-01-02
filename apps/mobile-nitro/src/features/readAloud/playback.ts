import { translatableError } from "@t3tools/client-runtime/errors";
import {
  createEnvironmentReadAloud,
  createReadAloudController,
  type SpeechPlayback,
} from "@t3tools/client-runtime/read-aloud";
import { getSpeechSynthesisModels, speakSpeechMath } from "@t3tools/client-runtime/voice-input";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { SPEECH_SYNTHESIS_MAX_TEXT, type ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { markdownMathRanges } from "@t3tools/shared/markdownMath";
import { splitReadAloudSpans, type SpeakMath } from "@t3tools/shared/read-aloud";
import * as Option from "effect/Option";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";

import { currentFormattingLocale, m } from "../../i18n/messages.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { readPreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession } from "../../state/server.ts";
import { runSpeech } from "../../state/voice.ts";
import { createAudioPlayer } from "../../ui/AudioPlayer.ts";
import { createNitroSpeechPlayback, pickInstalledLocalSynthesisModel } from "./playback.logic.ts";

const connection = (environmentId: EnvironmentId) =>
  Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
  );

const environmentReadAloud = createEnvironmentReadAloud({ connection, run: runSpeech });

export const warmReadAloud = environmentReadAloud.warm;

function preferredEnvironmentIdFromPlaybackId(playbackId: string | null): EnvironmentId | null {
  if (!playbackId) return null;
  const separator = playbackId.indexOf(":");
  if (separator <= 0) return null;
  const prefix = playbackId.slice(0, separator);
  return prefix.length > 0 ? EnvironmentId.make(prefix) : null;
}

async function resolveSystemVoiceFallback(
  preferredEnvironmentId: EnvironmentId | null,
  signal: AbortSignal,
): Promise<{ readonly environmentId: EnvironmentId; readonly model: string } | null> {
  const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  const connectedIds: EnvironmentId[] = [];
  if (preferredEnvironmentId) {
    const preferred = presentations.get(preferredEnvironmentId);
    if (preferred?.connection.phase === "connected") {
      connectedIds.push(preferredEnvironmentId);
    }
  }
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase !== "connected") continue;
    if (environmentId === preferredEnvironmentId) continue;
    connectedIds.push(environmentId);
  }
  for (const environmentId of connectedIds) {
    const prepared = connection(environmentId);
    if (!prepared) continue;
    try {
      const catalog = await runSpeech(getSpeechSynthesisModels(prepared, "local"), signal);
      signal.throwIfAborted();
      const model = pickInstalledLocalSynthesisModel(catalog);
      if (model !== null) return { environmentId, model };
    } catch {
      if (signal.aborted) throw signal.reason;
    }
  }
  return null;
}

/**
 * Plays multiple spans sequentially when `system` fallback delegates an arbitrarily long reply to a
 * local environment synthesis endpoint (whose single-request ceiling is `SPEECH_SYNTHESIS_MAX_TEXT`).
 */
function createSequentialPlayback(
  spans: ReadonlyArray<string>,
  makeSpanPlayback: (text: string, signal: AbortSignal) => Promise<SpeechPlayback>,
  signal: AbortSignal,
): SpeechPlayback {
  const finished = Promise.withResolvers<void>();
  let current: SpeechPlayback | null = null;
  let paused = false;
  let stopped = false;
  let started = false;
  let resumeWait: (() => void) | null = null;

  const waitUntilResumed = () =>
    paused
      ? new Promise<void>((resolve) => {
          resumeWait = resolve;
        })
      : Promise.resolve();

  const run = async () => {
    try {
      for (const span of spans) {
        await waitUntilResumed();
        if (stopped || signal.aborted) break;
        const playback = await makeSpanPlayback(span, signal);
        if (stopped || signal.aborted) {
          playback.stop();
          break;
        }
        current = playback;
        if (!paused) await playback.play();
        await playback.finished;
        if (current === playback) {
          playback.stop();
          current = null;
        }
      }
      finished.resolve();
    } catch (error) {
      if (stopped) finished.resolve();
      else finished.reject(error);
    }
  };

  return {
    play: async () => {
      paused = false;
      const wake = resumeWait;
      resumeWait = null;
      wake?.();
      if (!started) {
        started = true;
        void run();
        return;
      }
      await current?.play();
    },
    pause: () => {
      paused = true;
      current?.pause();
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      paused = false;
      const wake = resumeWait;
      resumeWait = null;
      wake?.();
      current?.stop();
      current = null;
      finished.resolve();
    },
    finished: finished.promise,
  };
}

function prepareReadAloudMath(markdown: string): Promise<SpeakMath> | undefined {
  const environmentId = readPreferences().readAloud?.environmentId;
  const prepared = environmentId ? connection(environmentId) : null;
  const formulas = markdownMathRanges(markdown);
  if (!prepared || formulas.length === 0) return undefined;
  return runSpeech(speakSpeechMath(prepared, formulas, currentFormattingLocale())).then(
    ({ words }) => {
      const spoken = new Map(formulas.map((formula, index) => [formula.tex, words[index]]));
      return (tex: string) => spoken.get(tex) ?? undefined;
    },
    () => () => undefined,
  );
}

export const readAloudController = createReadAloudController(
  async (text, settings, signal, from) => {
    const startPlayback = (
      spanText: string,
      spanSettings: ReadAloudSettings,
      spanSignal: AbortSignal,
      spanFrom?: number,
    ) =>
      createNitroSpeechPlayback({
        text: spanText,
        settings: spanSettings,
        signal: spanSignal,
        from: spanFrom,
        startEnvironmentSpeech: environmentReadAloud.start,
        makePlayer: createAudioPlayer,
        pauseController: () => readAloudController.pause(),
        readAppState: currentAppState,
        watchAppState: onAppStateChange,
        isAndroid: Platform.OS === "android",
      });

    if (settings.provider === "system") {
      const preferredEnvironmentId = preferredEnvironmentIdFromPlaybackId(
        readAloudController.getSnapshot().id,
      );
      const fallback = await resolveSystemVoiceFallback(preferredEnvironmentId, signal);
      if (fallback === null) {
        throw translatableError(
          msg(
            "System voices are not yet available in this mobile client. Download a local speech model on a connected environment or choose a cloud provider in Settings → Voice.",
          ),
        );
      }
      const fallbackSettings: ReadAloudSettings = {
        ...settings,
        provider: "local",
        environmentId: fallback.environmentId,
        model: fallback.model,
        voice: "",
      };
      if (text.length <= SPEECH_SYNTHESIS_MAX_TEXT) {
        return startPlayback(text, fallbackSettings, signal, from);
      }
      const spans = splitReadAloudSpans(text, SPEECH_SYNTHESIS_MAX_TEXT).map((span) => span.text);
      return createSequentialPlayback(
        spans,
        (spanText, spanSignal) => startPlayback(spanText, fallbackSettings, spanSignal),
        signal,
      );
    }

    return startPlayback(text, settings, signal, from);
  },
  async () => m,
  prepareReadAloudMath,
);
