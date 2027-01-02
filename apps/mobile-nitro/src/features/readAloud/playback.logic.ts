import { translatableError } from "@t3tools/client-runtime/errors";
import {
  appleSystemSpeechRate,
  createSystemSpeech,
  type createEnvironmentReadAloud,
  type SpeechPlayback,
} from "@t3tools/client-runtime/read-aloud";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { msg } from "gt-i18n";

export interface NitroAudioPlayerStatus {
  readonly isLoaded: boolean;
  readonly playing: boolean;
  readonly currentTime: number;
  readonly duration: number;
  readonly didJustFinish: boolean;
  readonly error?: string | undefined;
}

export interface NitroAudioPlayerLike {
  load(url: string): void;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  release(): void;
  setRate(rate: number): void;
  setBackgroundPlayback(title: string, artist: string): void;
  setOnSystemControl(listener: ((playing: boolean) => void) | undefined): void;
  setOnStatus(listener: ((status: NitroAudioPlayerStatus) => void) | undefined): void;
}

export interface NitroSpeechProgress {
  readonly utterance: number;
  readonly charIndex: number;
  readonly ended: boolean;
  readonly error: string;
}

export interface NitroSpeechSynthesizerLike {
  speak(utterance: number, text: string, voice: string, language: string, rate: number): void;
  pause(): void;
  resume(): void;
  stop(): void;
  setOnProgress(listener: ((progress: NitroSpeechProgress) => void) | undefined): void;
  setOnInterrupted(listener: (() => void) | undefined): void;
}

/** What a playback needs of the app around it. */
export interface NitroPlaybackHost {
  readonly pauseController: () => void;
  readonly resumeController: () => void;
  readonly readAppState: () => string;
  readonly watchAppState: (listener: (state: string) => void) => () => void;
  readonly isAndroid: boolean;
}

function pauseInBackground(settings: ReadAloudSettings, host: NitroPlaybackHost): boolean {
  const shouldPause = !settings.backgroundPlayback && host.readAppState() !== "active";
  if (shouldPause) host.pauseController();
  return shouldPause;
}

function watchForeground(settings: ReadAloudSettings, host: NitroPlaybackHost) {
  return host.watchAppState((state) => {
    if (!settings.backgroundPlayback && state !== "active") host.pauseController();
  });
}

// Counted across playbacks, so what the engine still reports of an earlier one is not taken for
// this one's.
let utterances = 0;

/** Speaks with the device's own voices, which needs neither an environment nor a network. */
export function createNitroSystemPlayback(input: {
  readonly text: string;
  readonly settings: ReadAloudSettings;
  readonly synthesizer: NitroSpeechSynthesizerLike;
  readonly host: NitroPlaybackHost;
}): SpeechPlayback {
  const { settings, synthesizer, host } = input;
  const pieces = new Map<
    number,
    Parameters<Parameters<typeof createSystemSpeech>[0]["speakPiece"]>[1]
  >();
  const speech = createSystemSpeech({
    text: input.text,
    voice: JSON.stringify([settings.voice, settings.language]),
    speakPiece: (piece, events) => {
      utterances += 1;
      pieces.set(utterances, events);
      synthesizer.speak(
        utterances,
        piece,
        settings.voice,
        settings.language === "auto" ? "" : settings.language,
        host.isAndroid ? settings.speed : appleSystemSpeechRate(settings.speed),
      );
    },
  });
  synthesizer.setOnProgress(({ utterance, charIndex, ended, error }) => {
    const events = pieces.get(utterance);
    if (!events) return;
    if (!ended) {
      events.onWord(charIndex);
      return;
    }
    pieces.delete(utterance);
    if (error) events.onError(translatableError(msg("Could not read this response.")));
    else events.onDone();
  });
  synthesizer.setOnInterrupted(host.pauseController);
  const stopWatching = watchForeground(settings, host);
  let started = false;
  return {
    play: async () => {
      if (pauseInBackground(settings, host)) return;
      if (started && !host.isAndroid) {
        synthesizer.resume();
        return;
      }
      started = true;
      speech.speak();
    },
    pause: () => {
      if (host.isAndroid) speech.interrupt();
      synthesizer.pause();
    },
    stop: () => {
      stopWatching();
      speech.interrupt();
      synthesizer.setOnProgress(undefined);
      synthesizer.setOnInterrupted(undefined);
      synthesizer.stop();
      speech.finish();
    },
    finished: speech.finished,
    position: speech.position,
    words: speech.words,
  };
}

/** Wraps one environment synthesis stream in Nitro's native `AudioPlayer`. */
export async function createNitroSpeechPlayback(input: {
  readonly text: string;
  readonly settings: ReadAloudSettings;
  readonly signal: AbortSignal;
  readonly from?: number | undefined;
  readonly startEnvironmentSpeech: ReturnType<typeof createEnvironmentReadAloud>["start"];
  readonly makePlayer: () => NitroAudioPlayerLike;
  readonly host: NitroPlaybackHost;
}): Promise<SpeechPlayback> {
  const { settings, host } = input;
  const speech = await input.startEnvironmentSpeech(
    input.text,
    settings,
    input.signal,
    input.from,
  );
  input.signal.throwIfAborted();

  const player = input.makePlayer();
  let rate = speech.rate(settings.speed);
  // iOS plays a stream at normal speed only, and made a file of this one if it is not at that.
  const changesSpeed = host.isAndroid || rate !== 1;
  // Where in the speech the player's audio starts: Android opens it again to seek.
  let opensAt = 0;
  let requested = false;
  let playing = false;
  let currentTime = 0;
  let duration = 0;
  let stopped = false;

  const stopWatching = watchForeground(settings, host);

  let timed: ReturnType<typeof speech.timedWords> | null = null;
  const timedWords = () =>
    (timed ??= speech.timedWords(
      () => ({ seconds: opensAt + currentTime, rate, playing }),
      true,
    ));

  const loaded = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  player.setOnStatus((status) => {
    if (stopped) return;
    playing = status.playing;
    currentTime = status.currentTime;
    duration = status.duration;
    timed?.refresh();
    if (status.didJustFinish) finished.resolve();
    else if (status.error) finished.reject(new Error("Could not play the generated speech."));
    if (status.isLoaded || status.error) loaded.resolve();
  });
  player.setOnSystemControl((resumed) => {
    if (resumed) host.resumeController();
    else host.pauseController();
  });
  player.setRate(rate);
  if (settings.backgroundPlayback) player.setBackgroundPlayback("T3 Code", "Read aloud");
  player.load(speech.url);

  return {
    play: async () => {
      requested = true;
      await loaded.promise;
      if (stopped || !requested || pauseInBackground(settings, host)) return;
      player.play();
    },
    pause: () => {
      requested = false;
      player.pause();
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      timed?.stop();
      stopWatching();
      player.setOnStatus(undefined);
      player.setOnSystemControl(undefined);
      player.pause();
      player.release();
      loaded.resolve();
      finished.resolve();
    },
    finished: finished.promise,
    words: (listener) => timedWords().subscribe(listener),
    seek: (at) => {
      const seconds = timed?.secondsAt(at);
      if (seconds === undefined) return false;
      if (host.isAndroid && duration <= 0) {
        opensAt = seconds;
        currentTime = 0;
        player.load(speech.urlAt(seconds));
        if (requested) player.play();
      } else {
        player.seek(Math.max(0, seconds - opensAt));
      }
      timed?.refresh();
      return true;
    },
    ...(changesSpeed
      ? {
          setSpeed: (speed: number) => {
            rate = speech.rate(speed);
            player.setRate(rate);
            timed?.refresh();
          },
        }
      : {}),
    levels: (listener) => timedWords().followLevels(listener),
  };
}
