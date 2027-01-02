import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/SpeechSynthesizer";

export interface SystemVoice {
  readonly identifier: string;
  /** What people call it, with its language. */
  readonly name: string;
  /** BCP 47. */
  readonly language: string;
}

/** Progress of one `speak`: the word it reached, or how it ended. */
export interface SpeechProgress {
  readonly utterance: number;
  /** UTF-16 offset of the word being spoken, or -1 once ended. */
  readonly charIndex: number;
  readonly ended: boolean;
  /** Why it ended early, or empty. */
  readonly error: string;
}

/** The device's own speech (AVSpeechSynthesizer on iOS, TextToSpeech on Android); works offline. */
@iOS({ language: "swift", implementation: { className: "HybridSpeechSynthesizer" } })
@Android({ language: "kotlin", implementation: { className: "HybridSpeechSynthesizer" } })
export declare class SpeechSynthesizer extends HybridObject {
  public constructor();
  /** The installed voices that need no network. */
  getVoices(): Promise<SystemVoice[]>;
  /**
   * Queues `text`. A `voice` or `language` this device does not have, or an empty one, falls back
   * to its default.
   */
  speak(utterance: number, text: string, voice: string, language: string, rate: number): void;
  /** Android's engine cannot pause, so there this stops and `resume` does nothing. */
  pause(): void;
  resume(): void;
  /** Drops everything queued without reporting it. */
  stop(): void;
  setOnProgress(listener: ((progress: SpeechProgress) => void) | undefined): void;
  /** Called when the system silences speech: a call, Siri, another app, headphones that went away. */
  setOnInterrupted(listener: (() => void) | undefined): void;
}
