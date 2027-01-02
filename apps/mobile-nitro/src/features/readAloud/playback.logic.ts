import type {
  createEnvironmentReadAloud,
  SpeechPlayback,
} from "@t3tools/client-runtime/read-aloud";
import type { ReadAloudSettings, SpeechSynthesisCatalog } from "@t3tools/contracts/readAloud";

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
  setOnStatus(listener: ((status: NitroAudioPlayerStatus) => void) | undefined): void;
}

/** Picks the best installed local model from a synthesis catalog, or null if none is installed. */
export function pickInstalledLocalSynthesisModel(catalog: SpeechSynthesisCatalog): string | null {
  const installed = catalog.models.filter((entry) => entry.install?.state === "installed");
  if (installed.length === 0) return null;
  return (
    installed.find((entry) => entry.id === catalog.defaultModel)?.id ??
    installed.find((entry) => entry.recommended === true)?.id ??
    installed[0]!.id
  );
}

function pauseInBackground(
  settings: ReadAloudSettings,
  pauseController: () => void,
  readAppState: () => string,
): boolean {
  const shouldPause = !settings.backgroundPlayback && readAppState() !== "active";
  if (shouldPause) pauseController();
  return shouldPause;
}

/** Wraps one environment synthesis stream in Nitro's native `AudioPlayer`. */
export async function createNitroSpeechPlayback(input: {
  readonly text: string;
  readonly settings: ReadAloudSettings;
  readonly signal: AbortSignal;
  readonly from?: number | undefined;
  readonly startEnvironmentSpeech: ReturnType<typeof createEnvironmentReadAloud>["start"];
  readonly makePlayer: () => NitroAudioPlayerLike;
  readonly pauseController: () => void;
  readonly readAppState: () => string;
  readonly watchAppState: (listener: (state: string) => void) => () => void;
  readonly isAndroid: boolean;
}): Promise<SpeechPlayback> {
  const speech = await input.startEnvironmentSpeech(
    input.text,
    input.settings,
    input.signal,
    input.from,
  );
  input.signal.throwIfAborted();

  const player = input.makePlayer();
  let opensAt = 0;
  let isLoaded = false;
  let wantPlay = false;
  let playing = false;
  let currentTime = 0;
  let duration = 0;
  let stopped = false;

  const stopWatching = input.watchAppState((appState) => {
    if (!input.settings.backgroundPlayback && appState !== "active") {
      input.pauseController();
    }
  });

  let timed: ReturnType<typeof speech.timedWords> | null = null;
  const timedWords = () =>
    (timed ??= speech.timedWords(
      () => ({
        seconds: opensAt + currentTime,
        rate: speech.rate(input.settings.speed),
        playing,
      }),
      true,
    ));

  let done: () => void = () => {};
  const finished = new Promise<void>((resolve, reject) => {
    done = resolve;
    player.setOnStatus((status) => {
      if (stopped) return;
      isLoaded = status.isLoaded;
      playing = status.playing;
      currentTime = status.currentTime;
      duration = status.duration;
      timed?.refresh();
      if (status.didJustFinish) {
        resolve();
        return;
      }
      if (status.error) {
        wantPlay = false;
        reject(new Error("Could not play the generated speech."));
        return;
      }
      if (status.isLoaded && wantPlay) {
        wantPlay = false;
        player.play();
      }
    });
  });

  player.load(speech.url);

  return {
    play: async () => {
      if (stopped) return;
      if (pauseInBackground(input.settings, input.pauseController, input.readAppState)) return;
      if (isLoaded) player.play();
      else wantPlay = true;
    },
    pause: () => {
      wantPlay = false;
      player.pause();
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      wantPlay = false;
      timed?.stop();
      stopWatching();
      player.setOnStatus(undefined);
      player.pause();
      player.release();
      done();
    },
    finished,
    words: (listener) => timedWords().subscribe(listener),
    seek: (at) => {
      const seconds = timed?.secondsAt(at);
      if (seconds === undefined) return false;
      if (input.isAndroid && duration <= 0) {
        opensAt = seconds;
        isLoaded = false;
        wantPlay = playing;
        player.load(speech.urlAt(seconds));
      } else {
        player.seek(Math.max(0, seconds - opensAt));
      }
      timed?.refresh();
      return true;
    },
    levels: (listener) => timedWords().followLevels(listener),
  };
}
