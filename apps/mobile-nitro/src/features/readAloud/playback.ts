import {
  createEnvironmentReadAloud,
  createReadAloudController,
} from "@t3tools/client-runtime/read-aloud";
import { speakSpeechMath } from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { markdownMathRanges } from "@t3tools/shared/markdownMath";
import type { SpeakMath } from "@t3tools/shared/read-aloud";
import * as Option from "effect/Option";
import { Platform } from "nitro-ui-core";

import { currentFormattingLocale, m } from "../../i18n/messages.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession } from "../../state/server.ts";
import { runSpeech } from "../../state/voice.ts";
import { createAudioPlayer } from "../../ui/AudioPlayer.ts";
import { systemSpeechSynthesizer } from "../../ui/SpeechSynthesizer.ts";
import {
  createNitroSpeechPlayback,
  createNitroSystemPlayback,
  type NitroPlaybackHost,
} from "./playback.logic.ts";

const connection = (environmentId: EnvironmentId) =>
  Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
  );

const environmentReadAloud = createEnvironmentReadAloud({ connection, run: runSpeech });

export const warmReadAloud = environmentReadAloud.warm;

function prepareReadAloudMath(
  markdown: string,
  { environmentId }: ReadAloudSettings,
): Promise<SpeakMath> | undefined {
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

const host: NitroPlaybackHost = {
  pauseController: () => readAloudController.pause(),
  resumeController: () => void readAloudController.resume(),
  readAppState: currentAppState,
  watchAppState: onAppStateChange,
  isAndroid: Platform.OS === "android",
};

export const readAloudController = createReadAloudController(
  async (text, settings, signal, from) =>
    settings.provider === "system"
      ? createNitroSystemPlayback({
          text,
          settings,
          synthesizer: systemSpeechSynthesizer(),
          host,
        })
      : createNitroSpeechPlayback({
          text,
          settings,
          signal,
          from,
          startEnvironmentSpeech: environmentReadAloud.start,
          makePlayer: createAudioPlayer,
          host,
        }),
  async () => m,
  prepareReadAloudMath,
  {
    reachesEnvironment: (environmentId) => connection(environmentId) !== null,
    bufferedChunkSize: async (settings, signal) =>
      !host.isAndroid && (await environmentReadAloud.usesPlayerSpeed(settings, signal))
        ? 200
        : undefined,
  },
);
