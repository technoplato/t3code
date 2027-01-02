import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/AudioPlayer";

export interface AudioPlayerStatus {
  readonly isLoaded: boolean;
  readonly playing: boolean;
  readonly currentTime: number;
  readonly duration: number;
  readonly didJustFinish: boolean;
  readonly error: string;
}

/** Lazy native audio player: AVPlayer on iOS, MediaPlayer on Android. */
@iOS({ language: "swift", implementation: { className: "HybridAudioPlayer" } })
@Android({ language: "kotlin", implementation: { className: "HybridAudioPlayer" } })
export declare class AudioPlayer extends HybridObject {
  public constructor();
  load(url: string): void;
  /** Starts once the audio has loaded, when called before that. */
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  release(): void;
  /**
   * Plays at `rate` times normal speed, now and when loaded later. AVPlayer plays only a complete
   * file at another speed, so iOS downloads audio loaded while the rate is not 1, and ignores a new
   * rate for audio it is already streaming.
   */
  setRate(rate: number): void;
  /**
   * Keeps playing under this title while the app is in the background: iOS shows it with controls
   * on the lock screen, Android stays awake. An empty title turns it off.
   */
  setBackgroundPlayback(title: string, artist: string): void;
  /**
   * Called with false when the system pauses playback, for a call, Siri, another app or headphones
   * that went away, and with true or false when the user plays or pauses from the lock screen.
   */
  setOnSystemControl(listener: ((playing: boolean) => void) | undefined): void;
  setOnStatus(listener: ((status: AudioPlayerStatus) => void) | undefined): void;
}
